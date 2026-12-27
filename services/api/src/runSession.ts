import { createClient } from "@supabase/supabase-js";
import { buildRoute, sampleRoute, type SimState, type CommittedRoute } from "@rundown/rungent-ai/simulator";
import {
  haversineMeters,
  ENGAGEMENT_RADIUS_M,
  SESSION_POST_ENGAGE_EXPIRE_M,
  SPEED_WALK_MS,
  SPEED_RUN_MS,
  POV_BRAIN_INTERVAL_S,
  POV_BRAIN_FIRST_CALL_DELAY_S,
  POV_ALERT_DURATION_TICKS,
} from "@rundown/shared";
import { RUNGENT_AGENT_ID, RUNGENT_SKILL_VERSIONS } from "@rundown/shared";
import { advancePingPong } from "./sessionPolicy.js";
import { finalizeSession } from "./finalizeSession.js";
import { think as povThink } from "./povBrain.js";
import ws from "ws";

// Node < 22 has no native WebSocket; @supabase realtime needs one at client
// init even though this service never subscribes (same fix as runLeg.ts).
if (!(globalThis as any).WebSocket) (globalThis as any).WebSocket = ws as unknown as typeof WebSocket;

/**
 * Scenario 1 and Scenario 6's movement tick (shared — through_its_eyes uses
 * the exact same ping-pong walker as first_contact). Position is still a
 * single progress scalar along a committed route (see sessionPolicy.ts —
 * cannot teleport or leave the route), but pacing uses SPEED_WALK_MS rather
 * than the old flow's step()/WALK_KMH. There's nothing to adjudicate in a
 * no-fail-state scenario, so runLeg.ts's LLM strategy layer isn't warranted
 * here for movement — but Scenario 6 (only) also runs its own standalone
 * narration layer (§7.5, povBrain.ts): first_contact sessions never touch
 * that branch and behave byte-for-byte as before.
 */

const TICK_MS = 1000;
const GLANCE_RADIUS_M = 15;

const supabase = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!);

function modeSpeed(mode: "walk" | "run"): number {
  return mode === "run" ? SPEED_RUN_MS : SPEED_WALK_MS;
}

export async function runSession(sessionId: string): Promise<void> {
  const { data: session0 } = await supabase.from("demo_session").select("scenario").eq("id", sessionId).maybeSingle();
  const isPov = session0?.scenario === "through_its_eyes";

  const { data: instance, error } = await supabase
    .from("rungent_instance")
    .select("*")
    .eq("session_id", sessionId)
    .single();
  if (error || !instance) throw new Error(`rungent_instance not found for session ${sessionId}`);

  const route: CommittedRoute = buildRoute(instance.route_polyline);
  const startSample = sampleRoute(route, instance.route_progress_m ?? 0);
  let state: SimState = {
    progressM: instance.route_progress_m ?? 0,
    mode: "walk",
    speedKmh: 0,
    headingDeg: startSample.headingDeg,
    lat: startSample.lat,
    lng: startSample.lng,
    alt: startSample.alt,
  };
  let direction: 1 | -1 = (instance.route_direction ?? 1) === -1 ? -1 : 1;
  let glanced: boolean = instance.glanced ?? false;
  let engagementState: "roaming" | "engaged" | "lost" = instance.state ?? "roaming";
  let firstEngagedAt: string | null = instance.first_engaged_at ?? null;

  // Scenario 6 only (isPov false for first_contact -> these are simply never
  // touched, same as the rest of this file's behavior for that scenario).
  let restingMode: "walk" | "run" = "walk";
  let alertTicksRemaining = 0;
  let povBrainInFlight = false;
  let lastPovBrainAt = 0;
  const sessionStartMs = Date.now();

  function firePovBrain(distanceRemainingM: number, nearbyHunter: { distanceM: number; headingDeg: number | null } | null) {
    if (povBrainInFlight) return;
    povBrainInFlight = true;
    lastPovBrainAt = Date.now();
    const elapsedS = (Date.now() - sessionStartMs) / 1000;
    const speedMs = modeSpeed(restingMode);
    const inputs = {
      distanceRemainingM,
      etaSeconds: speedMs > 0 ? distanceRemainingM / speedMs : null,
      elapsedS,
      nearbyHunter,
    };
    povThink(inputs)
      .then(async (result) => {
        await supabase.from("decision_log").insert({
          agent_id: RUNGENT_AGENT_ID,
          skill_versions: RUNGENT_SKILL_VERSIONS,
          session_id: sessionId,
          inputs,
          intent: result.intent,
          outcome: result.rationale,
        });
        await supabase
          .from("rungent_instance")
          .update({ pov_narration: result.rationale, updated_at: new Date().toISOString() })
          .eq("session_id", sessionId);

        if (result.intent === "hurry") restingMode = "run";
        else if (result.intent === "push") restingMode = "walk";
        else if (result.intent === "alert") alertTicksRemaining = POV_ALERT_DURATION_TICKS;
      })
      .catch((e) => console.error(`[pov-brain] call failed for ${sessionId}`, e))
      .finally(() => {
        povBrainInFlight = false;
      });
  }

  console.log(`[api] session ${sessionId} starting — ${route.totalLengthM.toFixed(0)}m route`);

  while (true) {
    const { data: session } = await supabase
      .from("demo_session")
      .select("state, ends_at")
      .eq("id", sessionId)
      .maybeSingle();
    if (!session || session.state !== "active") {
      console.log(`[api] session ${sessionId} no longer active — stopping`);
      break;
    }
    if (new Date(session.ends_at).getTime() <= Date.now()) {
      await supabase.from("demo_session").update({ state: "ended", end_reason: "timeout" }).eq("id", sessionId);
      break;
    }

    const { data: track } = await supabase
      .from("hunter_track")
      .select("lat, lng, heading_deg")
      .eq("session_id", sessionId)
      .order("recorded_at", { ascending: false })
      .limit(1)
      .maybeSingle();

    const distanceM = track
      ? haversineMeters({ lat: state.lat, lng: state.lng }, { lat: track.lat, lng: track.lng })
      : null;

    if (isPov) {
      const elapsedS = (Date.now() - sessionStartMs) / 1000;
      // Distance to whichever end it's currently walking toward, not a
      // fixed one-way destination — this is a ping-pong route.
      const distanceRemainingM = direction === 1 ? route.totalLengthM - state.progressM : state.progressM;
      if (elapsedS >= POV_BRAIN_FIRST_CALL_DELAY_S && Date.now() - lastPovBrainAt >= POV_BRAIN_INTERVAL_S * 1000) {
        const nearbyHunter = track && distanceM !== null ? { distanceM, headingDeg: track.heading_deg ?? null } : null;
        firePovBrain(distanceRemainingM, nearbyHunter);
      }
    }

    // movement: ping-pong walker — advance, flip direction at either end.
    // Scenario 6's narration layer can pause it briefly ("alert") or bump
    // its pace ("hurry"/"push", via restingMode) — first_contact's isPov
    // is always false, so this is the exact same call as before for it.
    let advanced;
    if (isPov && alertTicksRemaining > 0) {
      alertTicksRemaining--;
      advanced = { state: { ...state, mode: "idle" as const, speedKmh: 0 }, direction };
    } else if (isPov) {
      advanced = advancePingPong(route, state, direction, TICK_MS / 1000, modeSpeed(restingMode), restingMode);
    } else {
      advanced = advancePingPong(route, state, direction, TICK_MS / 1000);
    }
    state = advanced.state;
    direction = advanced.direction;

    // glance beat: face the hunter once, on closest approach.
    let headingDeg = state.headingDeg;
    if (!glanced && distanceM !== null && distanceM <= GLANCE_RADIUS_M && track) {
      glanced = true;
      const latRad = (state.lat * Math.PI) / 180;
      const east = (track.lng - state.lng) * Math.cos(latRad);
      const north = track.lat - state.lat;
      headingDeg = ((Math.atan2(east, north) * 180) / Math.PI + 360) % 360;
    }

    // engagement bookkeeping.
    if (!firstEngagedAt && distanceM !== null && distanceM <= ENGAGEMENT_RADIUS_M) {
      firstEngagedAt = new Date().toISOString();
      engagementState = "engaged";
    }
    if (firstEngagedAt && distanceM !== null && distanceM > SESSION_POST_ENGAGE_EXPIRE_M) {
      await supabase
        .from("demo_session")
        .update({ state: "ended", end_reason: "contact_lost" })
        .eq("id", sessionId);
      break;
    }

    await supabase
      .from("rungent_instance")
      .update({
        true_lat: state.lat,
        true_lng: state.lng,
        true_alt: state.alt,
        route_progress_m: state.progressM,
        route_direction: direction,
        heading_deg: headingDeg,
        mode: state.mode,
        state: engagementState,
        first_engaged_at: firstEngagedAt,
        glanced,
        updated_at: new Date().toISOString(),
      })
      .eq("session_id", sessionId);

    // Emitted every tick, deliberately unthrottled — the client-visible RPC
    // only ever surfaces the newest ping older than PING_DELAY_S, so writing
    // every tick keeps the *visible* breadcrumb smoothly advancing rather
    // than jumping if pings were throttled. Row volume is trivial at demo
    // scale (<=600 rows for a 10-minute session).
    await supabase.from("rungent_ping").insert({
      session_id: sessionId,
      // Must be the instance's stable emitter id. Omitting it let the column
      // default to a fresh gen_random_uuid() per row, which defeated the
      // reader's `distinct on (emitter_id)` — instead of the newest
      // breadcrumb it returned EVERY ping past the delay window, growing by
      // a row a second for the whole session. runBurnSession already passes
      // this; only this path was missing it.
      emitter_id: instance.ping_emitter_id,
      lat: state.lat,
      lng: state.lng,
      mode: state.mode,
    });

    await new Promise((r) => setTimeout(r, TICK_MS));
  }

  console.log(`[api] session ${sessionId} tick loop ended`);
  await finalizeSession(sessionId);
}
