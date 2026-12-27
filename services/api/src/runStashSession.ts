import { createClient } from "@supabase/supabase-js";
import { buildRoute, sampleRoute, type SimState, type CommittedRoute } from "@rundown/rungent-ai/simulator";
import {
  haversineMeters,
  type LatLng,
  AWARENESS_RADIUS_M,
  CONCEAL_SIGNATURE_M,
  CONTEST_HOLD_MS,
  COMMIT_TRIGGER_M,
  PLAY_AREA_RADIUS_M,
  STASH_FLEE_DISTANCE_M,
  SHOOT_RADIUS_M,
  SCOPE_SHOOT_RADIUS_M,
  BODY_BLOCK_RANGE_M,
} from "@rundown/shared";
import { advanceIntercept, hasEscaped, tickLockState } from "./takedownPolicy.js";
import { findApproachRoute, isDetected } from "./stashLogic.js";
import { finalizeSession } from "./finalizeSession.js";
import { projectPoint, computeRouteGoogle, attachElevation, type RouteComputer } from "./spawnLogic.js";
import ws from "ws";

// Node < 22 has no native WebSocket; @supabase realtime needs one at client
// init even though this service never subscribes (same fix as runLeg.ts).
if (!(globalThis as any).WebSocket) (globalThis as any).WebSocket = ws as unknown as typeof WebSocket;

/**
 * Scenario 5's movement tick. Unlike Scenario 1/2, this session never emits
 * rungent_ping rows at all — the whole approach is deliberately "low
 * visibility" (§5's "no pings" requirement), not merely delayed.
 *
 * State machine over ar_item.contest_state:
 *   idle/approaching -> (decoy only: aborted -> re-approach on detection)
 *                     -> committed (reached the target, lift timer running)
 *                     -> resolved (stolen, once CONTEST_HOLD_MS elapses
 *                        uninterrupted) -> ar_item.state='in_transit', the
 *                        SAME session continues into a recovery chase.
 * A DEFENDED or RECOVERED resolution is written by POST /engage, never by
 * this loop — this loop only ever writes the automatic STOLEN transition and
 * ordinary movement/detection bookkeeping.
 */

const TICK_MS = 1000;

const supabase = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!);

const MAPS_KEY = process.env.GOOGLE_MAPS_SERVER_KEY ?? "";

function computeRouteViaEnv(): RouteComputer {
  if (!MAPS_KEY) return async () => null;
  return (from, to) => computeRouteGoogle(from, to, MAPS_KEY);
}

export async function runStashSession(sessionId: string): Promise<void> {
  const { data: item0, error: itemErr } = await supabase
    .from("ar_item")
    .select("*")
    .eq("session_id", sessionId)
    .single();
  if (itemErr || !item0) throw new Error(`ar_item not found for session ${sessionId}`);

  const { data: instance0, error: instanceErr } = await supabase
    .from("rungent_instance")
    .select("*")
    .eq("session_id", sessionId)
    .single();
  if (instanceErr || !instance0) throw new Error(`rungent_instance not found for session ${sessionId}`);

  const computeRoute = computeRouteViaEnv();

  let route: CommittedRoute = buildRoute(instance0.route_polyline);
  let state: SimState = sampleAsState(route, instance0.route_progress_m ?? 0);
  let contestState: string = item0.contest_state ?? "approaching";
  let contestMs = item0.contest_ms ?? 0;
  let commitStartedAt: string | null = item0.commit_started_at ?? null;
  let lockMs = instance0.lock_ms ?? 0;
  let collideMs = instance0.collide_ms ?? 0;

  console.log(`[api] stash session ${sessionId} starting — mode=${item0.mode}`);

  while (true) {
    const { data: session } = await supabase
      .from("demo_session")
      .select("state, ends_at")
      .eq("id", sessionId)
      .maybeSingle();
    if (!session || session.state !== "active") {
      console.log(`[api] stash session ${sessionId} no longer active — stopping`);
      break;
    }
    if (new Date(session.ends_at).getTime() <= Date.now()) {
      await supabase.from("demo_session").update({ state: "ended", end_reason: "timeout" }).eq("id", sessionId);
      break;
    }

    const { data: item } = await supabase.from("ar_item").select("*").eq("session_id", sessionId).single();
    if (!item || item.state === "resolved") {
      console.log(`[api] stash session ${sessionId} resolved externally — stopping tick`);
      break;
    }
    contestState = item.contest_state;
    contestMs = item.contest_ms;
    commitStartedAt = item.commit_started_at;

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

    const target: LatLng | null =
      item.mode === "carried" ? player : item.lat !== null ? { lat: item.lat, lng: item.lng } : null;

    // Play-area dormancy (placed/decoy only — carried is always "in area" by
    // construction, since the item's position IS the player's; an in-transit
    // fled item isn't gated by the original placement's play area either).
    const dormant =
      item.mode !== "carried" &&
      item.state !== "in_transit" &&
      player !== null &&
      target !== null &&
      haversineMeters(player, target) > PLAY_AREA_RADIUS_M;

    if (dormant) {
      if (contestState === "committed") {
        // Leaving mid-lift interrupts it, same as an explicit engage would.
        contestMs = 0;
        contestState = "approaching";
        commitStartedAt = null;
        lockMs = 0;
        collideMs = 0;
        await supabase
          .from("ar_item")
          .update({ contest_state: contestState, contest_ms: 0, commit_started_at: null, updated_at: new Date().toISOString() })
          .eq("session_id", sessionId);
        await supabase
          .from("rungent_instance")
          .update({ lock_ms: 0, collide_ms: 0, updated_at: new Date().toISOString() })
          .eq("session_id", sessionId);
      }
      await new Promise((r) => setTimeout(r, TICK_MS));
      continue;
    }

    if (contestState === "committed") {
      // No movement while lifting; only bookkeeping + the automatic steal on
      // timeout. Defense-phase radii: scope-aware shoot range, tight
      // body-block range (grappling for the object, not a Takedown-style chase).
      const tick = tickLockState({
        rungentTrue: { lat: state.lat, lng: state.lng },
        track,
        nowMs: Date.now(),
        prevLockMs: lockMs,
        prevCollideMs: collideMs,
        tickMs: TICK_MS,
        shootRadiusM: item.has_scope ? SCOPE_SHOOT_RADIUS_M : SHOOT_RADIUS_M,
        catchRadiusM: BODY_BLOCK_RANGE_M,
      });
      lockMs = tick.lockMs;
      collideMs = tick.collideMs;
      await supabase
        .from("rungent_instance")
        .update({ lock_ms: lockMs, collide_ms: collideMs, updated_at: new Date().toISOString() })
        .eq("session_id", sessionId);

      contestMs += TICK_MS;

      if (contestMs >= CONTEST_HOLD_MS) {
        await supabase
          .from("ar_item")
          .update({
            contest_state: "resolved",
            contest_ms: contestMs,
            state: "in_transit",
            result: "stolen",
            updated_at: new Date().toISOString(),
          })
          .eq("session_id", sessionId);

        // Begin the recovery chase: flee outward from the commit point.
        const fleeBearing = Math.random() * 360;
        const fleeTo = projectPoint({ lat: state.lat, lng: state.lng }, STASH_FLEE_DISTANCE_M, fleeBearing);
        const fled = await findApproachRoute(fleeTo, computeRoute).catch(() => null);
        route = buildRoute(await attachElevation(fled?.polyline ?? [{ lat: state.lat, lng: state.lng }, fleeTo], MAPS_KEY));
        state = sampleAsState(route, 0);
        contestState = "resolved"; // ar_item.state now drives the loop, not contest_state
        // Fresh chase, fresh lock/collide accounting — a defense-phase lock
        // on a stationary target shouldn't carry over to a moving one.
        lockMs = 0;
        collideMs = 0;
        await supabase
          .from("rungent_instance")
          .update({ lock_ms: 0, collide_ms: 0, updated_at: new Date().toISOString() })
          .eq("session_id", sessionId);
      } else {
        await supabase
          .from("ar_item")
          .update({ contest_ms: contestMs, updated_at: new Date().toISOString() })
          .eq("session_id", sessionId);
      }

      await new Promise((r) => setTimeout(r, TICK_MS));
      continue;
    }

    if (item.state === "in_transit") {
      // Recovery phase: keep fleeing. Never let the item be stranded
      // unrecoverable — re-flee on a fresh bearing once a leg completes.
      state = advanceIntercept(route, state, TICK_MS / 1000);
      if (hasEscaped(route, state)) {
        const bearing = Math.random() * 360;
        const to = projectPoint({ lat: state.lat, lng: state.lng }, STASH_FLEE_DISTANCE_M, bearing);
        const fled = await findApproachRoute(to, computeRoute).catch(() => null);
        route = buildRoute(await attachElevation(fled?.polyline ?? [{ lat: state.lat, lng: state.lng }, to], MAPS_KEY));
        state = sampleAsState(route, 0);
      }

      // "A recovery hunt opens using Scenario 2 rules" — default (Takedown's
      // own) shoot/catch radii, not the tighter defense-phase body-block range.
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

      await supabase
        .from("rungent_instance")
        .update({
          true_lat: state.lat,
          true_lng: state.lng,
          true_alt: state.alt,
          route_progress_m: state.progressM,
          heading_deg: state.headingDeg,
          mode: state.mode,
          lock_ms: lockMs,
          collide_ms: collideMs,
          updated_at: new Date().toISOString(),
        })
        .eq("session_id", sessionId);
      await new Promise((r) => setTimeout(r, TICK_MS));
      continue;
    }

    // idle / approaching / aborted: advance toward the target.
    if (!target) {
      // CARRIED with no hunter_track yet — nothing to chase; wait.
      await new Promise((r) => setTimeout(r, TICK_MS));
      continue;
    }

    state = advanceIntercept(route, state, TICK_MS / 1000);
    if (contestState === "idle") contestState = "approaching";

    // 5C only: detection can trigger an abort at any point during approach.
    if (item.mode === "decoy" && player) {
      const distToPlayer = haversineMeters(state, player);
      if (distToPlayer <= AWARENESS_RADIUS_M) {
        const signatureM = item.has_concealment ? CONCEAL_SIGNATURE_M : Number.MAX_SAFE_INTEGER;
        if (isDetected(distToPlayer, AWARENESS_RADIUS_M, signatureM)) {
          // Blown ambush: circle away and re-approach later rather than vanish.
          const awayBearing = Math.random() * 360;
          const reroute = projectPoint(target, STASH_FLEE_DISTANCE_M, awayBearing);
          const fresh = await findApproachRoute(reroute, computeRoute).catch(() => null);
          route = buildRoute(await attachElevation(fresh?.polyline ?? [{ lat: state.lat, lng: state.lng }, reroute], MAPS_KEY));
          state = sampleAsState(route, 0);
          contestState = "aborted";
        }
      }
    }

    const distToTarget = haversineMeters(state, target);
    if (distToTarget <= COMMIT_TRIGGER_M) {
      contestState = "committed";
      commitStartedAt = new Date().toISOString();
      contestMs = 0;
    } else if (hasEscaped(route, state)) {
      // Reached the end of the committed route without reaching the target
      // (it moved — CARRIED — or this was an abort reroute): plan a fresh
      // leg toward wherever the target is now.
      const fresh = await findApproachRoute(target, computeRoute).catch(() => null);
      route = buildRoute(await attachElevation(fresh?.polyline ?? [{ lat: state.lat, lng: state.lng }, target], MAPS_KEY));
      state = sampleAsState(route, 0);
      if (contestState === "aborted") contestState = "approaching";
    }

    await supabase
      .from("ar_item")
      .update({
        contest_state: contestState,
        contest_ms: contestMs,
        commit_started_at: commitStartedAt,
        updated_at: new Date().toISOString(),
      })
      .eq("session_id", sessionId);

    await supabase
      .from("rungent_instance")
      .update({
        true_lat: state.lat,
        true_lng: state.lng,
        true_alt: state.alt,
        route_progress_m: state.progressM,
        heading_deg: state.headingDeg,
        mode: state.mode,
        updated_at: new Date().toISOString(),
      })
      .eq("session_id", sessionId);

    await new Promise((r) => setTimeout(r, TICK_MS));
  }

  console.log(`[api] stash session ${sessionId} tick loop ended`);
  await finalizeSession(sessionId);
}

function sampleAsState(route: CommittedRoute, progressM: number): SimState {
  const s = sampleRoute(route, progressM);
  return { progressM, mode: "run", speedKmh: 0, headingDeg: s.headingDeg, lat: s.lat, lng: s.lng, alt: s.alt };
}
