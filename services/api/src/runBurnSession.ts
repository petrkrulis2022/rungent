import { createClient } from "@supabase/supabase-js";
import { randomUUID } from "node:crypto";
import { buildRoute, sampleRoute, type SimState, type CommittedRoute } from "@rundown/rungent-ai/simulator";
import {
  haversineMeters,
  type LatLng,
  AWARENESS_RADIUS_M,
  SPEED_WALK_MS,
  SPEED_RUN_MS,
  BURN_BRAIN_INTERVAL_S,
  HIDE_DURATION_S,
  BURN_MIN_EXPOSURE_S,
  FEINT_DURATION_TICKS,
} from "@rundown/shared";
import { RUNGENT_AGENT_ID, RUNGENT_SKILL_VERSIONS } from "@rundown/shared";
import { advanceIntercept, hasEscaped, tickLockState } from "./takedownPolicy.js";
import { findBurnRoute, pickReemergeBearing, type BurnIntent } from "./burnLogic.js";
import { finalizeSession } from "./finalizeSession.js";
import { think } from "./burnBrain.js";
import { bearingDeg } from "./bearingMath.js";
import { projectPoint, computeRouteGoogle, routeBetween, attachElevation, type RouteComputer } from "./spawnLogic.js";
import ws from "ws";

// Node < 22 has no native WebSocket; @supabase realtime needs one at client
// init even though this service never subscribes (same fix as runLeg.ts).
if (!(globalThis as any).WebSocket) (globalThis as any).WebSocket = ws as unknown as typeof WebSocket;

/**
 * Scenario 3's movement tick — the only scenario whose behavior is genuinely
 * model-driven. The strategy layer (burnBrain.ts) only ever returns an
 * intent string; every intent, including a syntactically valid one, is
 * executed by the same deterministic primitives already proven not to leave
 * the route or exceed mode-capped speed (advanceIntercept). The LLM never
 * touches a coordinate.
 *
 * Intents are one-shot triggers, not continuous states: "deploy_decoy"
 * starts a decoy stream once when the intent first arrives, not on every
 * tick it happens to still be the last-known intent (the brain is only
 * re-consulted every BURN_BRAIN_INTERVAL_S, so the same value legitimately
 * persists across ~25 ticks in between).
 *
 * Hide is checked FIRST, before anything else this tick: while frozen, there
 * is no movement, no lock/collide accounting, no brain call, and no ping of
 * either kind — "no pings at all" means the player genuinely cannot find or
 * aim at it during that window, not just that it stops being announced.
 */

const TICK_MS = 1000;
const DECOY_LEG_M = 300;
const DECOY_BEARING_OFFSET_MIN_DEG = 90;
const DECOY_BEARING_OFFSET_SPAN_DEG = 90; // offset drawn from [90, 180) either side

const supabase = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!);
const MAPS_KEY = process.env.GOOGLE_MAPS_SERVER_KEY ?? "";

function computeRouteViaEnv(): RouteComputer {
  if (!MAPS_KEY) return async () => null;
  return (from, to) => computeRouteGoogle(from, to, MAPS_KEY);
}

function modeSpeed(mode: "walk" | "run"): number {
  return mode === "run" ? SPEED_RUN_MS : SPEED_WALK_MS;
}

function sampleAsState(route: CommittedRoute, progressM: number, mode: "idle" | "walk" | "run" = "walk"): SimState {
  const s = sampleRoute(route, progressM);
  return { progressM, mode, speedKmh: 0, headingDeg: s.headingDeg, lat: s.lat, lng: s.lng, alt: s.alt };
}

interface DecoyState {
  emitterId: string;
  route: CommittedRoute;
  state: SimState;
}

export async function runBurnSession(sessionId: string): Promise<void> {
  const { data: instance0, error: instanceErr } = await supabase
    .from("rungent_instance")
    .select("*")
    .eq("session_id", sessionId)
    .single();
  if (instanceErr || !instance0) throw new Error(`rungent_instance not found for session ${sessionId}`);

  const computeRoute = computeRouteViaEnv();

  let route: CommittedRoute = buildRoute(instance0.route_polyline);
  let state: SimState = sampleAsState(route, instance0.route_progress_m ?? 0, "walk");
  let restingMode: "walk" | "run" = "walk";
  let glanced: boolean = instance0.glanced ?? false;
  // When this notice happened, for BURN_MIN_EXPOSURE_S gating below. Not
  // persisted across restarts — a session that resumes already-glanced (rare:
  // only on a mid-encounter server restart) gets treated as its exposure
  // window already having elapsed, rather than inventing a fresh one.
  let glancedAtMs: number | null = glanced ? 0 : null;
  let lockMs = instance0.lock_ms ?? 0;
  let collideMs = instance0.collide_ms ?? 0;
  const pingEmitterId: string = instance0.ping_emitter_id;

  // A ref object, not a bare `let`: intent.current is mutated asynchronously
  // by fireBrain's .then() callback, and TS's control-flow narrowing doesn't
  // account for that — after any synchronous `intent.current = "push"`
  // assignment a bare `let` would otherwise be (wrongly) treated as provably
  // "push" for the rest of the tick, flagging every later comparison against
  // another intent as an impossible literal type. A property access on a
  // stable object reference doesn't get that over-eager narrowing.
  const intent: { current: BurnIntent; lastExecuted: BurnIntent | null } = { current: "push", lastExecuted: null };
  let brainInFlight = false;
  let lastBrainAt = 0;

  let feintTicksRemaining = 0;
  let hideUntilMs: number | null = null;
  let decoy: DecoyState | null = null;

  console.log(`[api] burn session ${sessionId} starting`);

  function fireBrain(distanceToDestinationM: number, player: LatLng | null, playerHeadingDeg: number | null, justSpotted: boolean) {
    if (brainInFlight) return;
    brainInFlight = true;
    lastBrainAt = Date.now();
    const speedMs = modeSpeed(restingMode);
    const inputs = {
      distanceToDestinationM,
      etaSeconds: speedMs > 0 ? distanceToDestinationM / speedMs : null,
      nearbyHunter: player
        ? { distanceM: haversineMeters(state, player), headingDeg: playerHeadingDeg }
        : null,
      energy: 100,
      personality: "Cunning, but bounded by what a human could do.",
      justSpotted,
    };
    think(inputs)
      .then(async (result) => {
        intent.current = result.intent;
        await supabase.from("decision_log").insert({
          agent_id: RUNGENT_AGENT_ID,
          skill_versions: RUNGENT_SKILL_VERSIONS,
          session_id: sessionId,
          inputs,
          intent: result.intent,
          outcome:
            result.rawIntent != null && result.rawIntent !== result.intent
              ? `model said '${String(result.rawIntent)}', invalid — fell back to push`
              : "executed",
        });
      })
      .catch((e) => console.error(`[burn] strategy call failed for ${sessionId}`, e))
      .finally(() => {
        brainInFlight = false;
      });
  }

  while (true) {
    const { data: session } = await supabase
      .from("demo_session")
      .select("state, ends_at")
      .eq("id", sessionId)
      .maybeSingle();
    if (!session || session.state !== "active") {
      console.log(`[api] burn session ${sessionId} no longer active — stopping`);
      break;
    }
    if (new Date(session.ends_at).getTime() <= Date.now()) {
      await supabase.from("demo_session").update({ state: "ended", end_reason: "timeout" }).eq("id", sessionId);
      break;
    }

    const { data: trackRow } = await supabase
      .from("hunter_track")
      .select("lat, lng, heading_deg, recorded_at")
      .eq("session_id", sessionId)
      .order("recorded_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    const player: LatLng | null = trackRow ? { lat: trackRow.lat, lng: trackRow.lng } : null;
    const track = trackRow
      ? {
          lat: trackRow.lat,
          lng: trackRow.lng,
          headingDeg: trackRow.heading_deg,
          recordedAtMs: new Date(trackRow.recorded_at).getTime(),
        }
      : null;

    // Hide takes priority over everything else. While frozen: no movement,
    // no lock/collide accounting (nothing to aim at even if the player is
    // standing right where it's hiding), no brain call, no ping of either
    // kind. Only the re-emerge transition (once the window elapses) breaks
    // out of this and falls through to a normal tick below.
    if (hideUntilMs !== null && Date.now() < hideUntilMs) {
      await supabase
        .from("rungent_instance")
        .update({ mode: "hide", updated_at: new Date().toISOString() })
        .eq("session_id", sessionId);
      await new Promise((r) => setTimeout(r, TICK_MS));
      continue;
    }
    if (hideUntilMs !== null) {
      // Re-emerge: a bearing weighted away from the hunter, a fresh leg from
      // here, back to a normal approach.
      const hunterBearing = player ? bearingDeg({ lat: state.lat, lng: state.lng }, player) : Math.random() * 360;
      const reemergeBearing = pickReemergeBearing(hunterBearing);
      const reemergeDest = projectPoint({ lat: state.lat, lng: state.lng }, DECOY_LEG_M, reemergeBearing);
      const reemerged = await routeBetween({ lat: state.lat, lng: state.lng }, reemergeDest, computeRoute);
      route = buildRoute(await attachElevation(reemerged.polyline, MAPS_KEY));
      state = sampleAsState(route, 0, "walk");
      hideUntilMs = null;
      restingMode = "walk";
      decoy = null;
      intent.current = "push";
      intent.lastExecuted = "push";
    }

    // Notice event: fires exactly once, reusing the same one-shot
    // heading-snap pattern Scenario 1 already uses for its "glance" beat —
    // this is also the trigger for the strategy layer's first, immediate call.
    let headingOverride: number | null = null;
    let justSpotted = false;
    if (!glanced && player && haversineMeters(state, player) <= AWARENESS_RADIUS_M) {
      glanced = true;
      glancedAtMs = Date.now();
      justSpotted = true;
      headingOverride = bearingDeg(state, player);
    }

    // Mutual visibility begins at notice — lock/collide accounting (and so
    // /engage reachability, reusing Takedown's own default radii) is live
    // from here on, exactly the "resolve as Scenario 2" ending the spec asks for.
    if (glanced) {
      const tick = tickLockState({
        rungentTrue: { lat: state.lat, lng: state.lng },
        track,
        nowMs: Date.now(),
        prevLockMs: lockMs,
        prevCollideMs: collideMs,
        tickMs: TICK_MS,
      });
      lockMs = tick.lockMs;
      collideMs = tick.collideMs;

      const distanceToDestinationM = Math.max(0, route.totalLengthM - state.progressM);
      if (justSpotted || Date.now() - lastBrainAt >= BURN_BRAIN_INTERVAL_S * 1000) {
        fireBrain(distanceToDestinationM, player, track?.headingDeg ?? null, justSpotted);
      }
    }

    // One-shot intent triggers — only when the brain has actually produced a
    // NEW intent since the last one we acted on.
    if (intent.current !== intent.lastExecuted) {
      // BURN_MIN_EXPOSURE_S guarantees a fair first look: the strategy
      // layer's first decision fires on the very same tick as notice (see
      // justSpotted above), so an immediate "hide" could otherwise cut a
      // hunter's very first sighting down to a single poll tick. If the
      // window hasn't elapsed yet, veto a "hide" decision for now without
      // marking lastExecuted — the same pending "hide" is simply retried on
      // every subsequent tick until the gate opens, rather than being
      // dropped. Every other intent is unaffected by this gate.
      const sinceGlancedMs = glancedAtMs !== null ? Date.now() - glancedAtMs : Infinity;
      const hideVetoed = intent.current === "hide" && sinceGlancedMs < BURN_MIN_EXPOSURE_S * 1000;

      if (!hideVetoed) {
        if (intent.current === "hide") {
          hideUntilMs = Date.now() + HIDE_DURATION_S * 1000;
          decoy = null;
        } else if (intent.current === "feint") {
          feintTicksRemaining = FEINT_DURATION_TICKS;
        } else if (intent.current === "deploy_decoy" && !decoy) {
          const offset = DECOY_BEARING_OFFSET_MIN_DEG + Math.random() * DECOY_BEARING_OFFSET_SPAN_DEG;
          const sign = Math.random() < 0.5 ? 1 : -1;
          const decoyBearing = (state.headingDeg + sign * offset + 360) % 360;
          const decoyDest = projectPoint({ lat: state.lat, lng: state.lng }, DECOY_LEG_M, decoyBearing);
          const decoyRouted = await routeBetween({ lat: state.lat, lng: state.lng }, decoyDest, computeRoute);
          const decoyRoute = buildRoute(await attachElevation(decoyRouted.polyline, MAPS_KEY));
          decoy = { emitterId: randomUUID(), route: decoyRoute, state: sampleAsState(decoyRoute, 0, "walk") };
          restingMode = "run"; // the spec's own tell: the real one shows running once a decoy is out
        } else if (intent.current === "switch_mode") {
          restingMode = restingMode === "run" ? "walk" : "run";
        }
        intent.lastExecuted = intent.current;
      }
    }

    // Movement — skipped on the exact tick hide was just (re)triggered above.
    if (hideUntilMs !== null) {
      // Just entered hide this tick; freeze immediately rather than taking
      // one more step before the next iteration's early-exit kicks in.
    } else if (feintTicksRemaining > 0) {
      state = { ...state, mode: "idle", speedKmh: 0 };
      feintTicksRemaining--;
    } else {
      state = advanceIntercept(route, state, TICK_MS / 1000, modeSpeed(restingMode), restingMode);
      if (headingOverride !== null) state = { ...state, headingDeg: headingOverride };

      if (hasEscaped(route, state)) {
        await supabase.from("demo_session").update({ state: "ended", end_reason: "escaped" }).eq("id", sessionId);
        console.log(`[api] burn session ${sessionId} reached its destination uncaught`);
        break;
      }
    }

    if (hideUntilMs === null) {
      if (decoy) {
        decoy.state = advanceIntercept(decoy.route, decoy.state, TICK_MS / 1000, SPEED_WALK_MS, "walk");
        await supabase.from("rungent_ping").insert({
          session_id: sessionId,
          emitter_id: decoy.emitterId,
          lat: decoy.state.lat,
          lng: decoy.state.lng,
          mode: "walk",
          is_decoy: true,
        });
      }

      await supabase.from("rungent_ping").insert({
        session_id: sessionId,
        emitter_id: pingEmitterId,
        lat: state.lat,
        lng: state.lng,
        mode: state.mode,
        is_decoy: false,
      });
    }

    await supabase
      .from("rungent_instance")
      .update({
        true_lat: state.lat,
        true_lng: state.lng,
        true_alt: state.alt,
        route_progress_m: state.progressM,
        heading_deg: state.headingDeg,
        mode: hideUntilMs !== null ? "hide" : state.mode,
        glanced,
        lock_ms: lockMs,
        collide_ms: collideMs,
        updated_at: new Date().toISOString(),
      })
      .eq("session_id", sessionId);

    await new Promise((r) => setTimeout(r, TICK_MS));
  }

  console.log(`[api] burn session ${sessionId} tick loop ended`);
  await finalizeSession(sessionId);
}
