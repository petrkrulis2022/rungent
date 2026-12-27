import { createClient } from "@supabase/supabase-js";
import { buildRoute, sampleRoute, type SimState, type CommittedRoute } from "@rundown/rungent-ai/simulator";
import { ENGAGEMENT_RADIUS_M, INTERCEPT_OCCLUSION_WINDOW_S, INTERCEPT_DETOUR_TRIGGER_M } from "@rundown/shared";
import { advanceIntercept, hasEscaped, tickLockState } from "./takedownPolicy.js";
import { finalizeSession } from "./finalizeSession.js";
import { progressAtDistanceFromPoint } from "./interceptLogic.js";
import ws from "ws";

// Node < 22 has no native WebSocket; @supabase realtime needs one at client
// init even though this service never subscribes (same fix as runLeg.ts).
if (!(globalThis as any).WebSocket) (globalThis as any).WebSocket = ws as unknown as typeof WebSocket;

/**
 * Scenario 2's movement tick: one-directional intercept run (advanceIntercept,
 * takedownPolicy.ts) plus server-accumulated lock/collide accounting
 * (tickLockState) — the only source of truth POST /engage reads at
 * resolution time. Ends the session itself only on timeout or reaching the
 * route's end with nothing resolved ("escaped"); a hit/miss resolution is
 * always written by /engage, never by this loop.
 */

const TICK_MS = 1000;

const supabase = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!);

export async function runTakedownSession(sessionId: string): Promise<void> {
  const { data: session0, error: sessionErr } = await supabase
    .from("demo_session")
    .select("origin_lat, origin_lng")
    .eq("id", sessionId)
    .single();
  if (sessionErr || !session0) throw new Error(`demo_session not found for session ${sessionId}`);
  const player = { lat: session0.origin_lat, lng: session0.origin_lng };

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
    mode: "run",
    speedKmh: 0,
    headingDeg: startSample.headingDeg,
    lat: startSample.lat,
    lng: startSample.lng,
    alt: startSample.alt,
  };
  let firstEngagedAt: string | null = instance.first_engaged_at ?? null;
  let occludedUntil: string | null = instance.occluded_until ?? null;
  let lockMs = instance.lock_ms ?? 0;
  let collideMs = instance.collide_ms ?? 0;

  // Computed once, from the route committed at spawn time and the player's
  // spawn-time position — not persisted, since both already fully determine it.
  const detourTriggerProgressM = progressAtDistanceFromPoint(route.points, player, INTERCEPT_DETOUR_TRIGGER_M);

  console.log(`[api] takedown session ${sessionId} starting — ${route.totalLengthM.toFixed(0)}m route`);

  while (true) {
    const { data: session } = await supabase
      .from("demo_session")
      .select("state, ends_at")
      .eq("id", sessionId)
      .maybeSingle();
    if (!session || session.state !== "active") {
      console.log(`[api] takedown session ${sessionId} no longer active — stopping`);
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

    // movement: one-directional intercept run.
    state = advanceIntercept(route, state, TICK_MS / 1000);

    // detour trigger: once progress crosses the ~40m-from-player point,
    // suspend the live-position reveal for a fixed window ("cuts behind a
    // real building, disappears" — see get_rungent_instance_for_session).
    if (
      !occludedUntil &&
      detourTriggerProgressM !== null &&
      state.progressM >= detourTriggerProgressM
    ) {
      occludedUntil = new Date(Date.now() + INTERCEPT_OCCLUSION_WINDOW_S * 1000).toISOString();
    }

    // server-accumulated lock/collide accounting — POST /engage reads this,
    // never a client-reported "I held lock."
    const tick = tickLockState({
      rungentTrue: { lat: state.lat, lng: state.lng },
      track: trackRow
        ? {
            lat: trackRow.lat,
            lng: trackRow.lng,
            headingDeg: trackRow.heading_deg,
            recordedAtMs: new Date(trackRow.recorded_at).getTime(),
          }
        : null,
      nowMs: Date.now(),
      prevLockMs: lockMs,
      prevCollideMs: collideMs,
      tickMs: TICK_MS,
    });
    lockMs = tick.lockMs;
    collideMs = tick.collideMs;

    if (!firstEngagedAt && tick.distanceM !== null && tick.distanceM <= ENGAGEMENT_RADIUS_M) {
      firstEngagedAt = new Date().toISOString();
    }

    const occludedNow = occludedUntil !== null && new Date(occludedUntil).getTime() > Date.now();
    const rungentState = occludedNow ? "occluded" : firstEngagedAt ? "engaged" : "roaming";

    await supabase
      .from("rungent_instance")
      .update({
        true_lat: state.lat,
        true_lng: state.lng,
        true_alt: state.alt,
        route_progress_m: state.progressM,
        heading_deg: state.headingDeg,
        mode: state.mode,
        state: rungentState,
        first_engaged_at: firstEngagedAt,
        occluded_until: occludedUntil,
        lock_ms: lockMs,
        collide_ms: collideMs,
        updated_at: new Date().toISOString(),
      })
      .eq("session_id", sessionId);

    if (hasEscaped(route, state)) {
      await supabase.from("demo_session").update({ state: "ended", end_reason: "escaped" }).eq("id", sessionId);
      console.log(`[api] takedown session ${sessionId} reached route end uncaught`);
      break;
    }

    await new Promise((r) => setTimeout(r, TICK_MS));
  }

  console.log(`[api] takedown session ${sessionId} tick loop ended`);
  await finalizeSession(sessionId);
}
