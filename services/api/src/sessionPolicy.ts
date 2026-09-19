import { sampleRoute, hasArrived, type CommittedRoute, type SimState } from "@rundown/rungent-ai/simulator";
import { SPEED_WALK_MS } from "@rundown/shared";

/**
 * Pulled out of runSession.ts specifically so this policy is unit-testable
 * without constructing a Supabase client (which throws on missing env vars
 * at import time) — same separation-for-testability rationale as
 * spawnLogic.ts being split from server.ts.
 *
 * Deliberately does NOT call simulator.ts's `step()`. `step()` bakes in the
 * old flow's WALK_KMH/RUN_KMH, which are doubled from real-world pace "so a
 * demo does not spend minutes waiting" — the opposite of what Scenario 1
 * needs: real 1.4 m/s pacing is one of the things it's meant to prove. This
 * reuses `sampleRoute` (the actually-generic geometry primitive: position as
 * a clamped progress scalar, so off-route/teleporting states are still
 * unrepresentable) with SPEED_WALK_MS instead.
 */

export interface PingPongResult {
  state: SimState;
  direction: 1 | -1;
}

/** True once progress has clamped at either end of the route. */
export function atEitherEnd(route: CommittedRoute, state: SimState): boolean {
  return hasArrived(route, state) || state.progressM <= 0.5;
}

/**
 * Advance one tick of the "ping-pong walker" policy: walk in the current
 * direction, then flip direction once either end of the route is reached. A
 * policy layered on top of the route's committed geometry — the old flow's
 * "arrive once and stop" doesn't fit a no-fail, ten-minute session.
 *
 * Defaults to SPEED_WALK_MS/"walk" (unchanged for every existing caller —
 * both First Contact and the plain ping-pong path of Through Its Eyes use
 * only the first four positional args). Scenario 6's own standalone
 * narration layer (§7.5) passes SPEED_RUN_MS/"run" for its "hurry" intent —
 * the only other consumer of this function, and the reason it takes an
 * override at all rather than staying hardcoded.
 */
export function advancePingPong(
  route: CommittedRoute,
  state: SimState,
  direction: 1 | -1,
  dtSeconds: number,
  speedMs: number = SPEED_WALK_MS,
  mode: "walk" | "run" = "walk"
): PingPongResult {
  const maxStepM = speedMs * dtSeconds;
  const progressM = Math.max(0, Math.min(state.progressM + direction * maxStepM, route.totalLengthM));
  const sampled = sampleRoute(route, progressM);

  const nextState: SimState = {
    progressM,
    mode,
    speedKmh: (speedMs * 3600) / 1000,
    headingDeg: direction === -1 ? (sampled.headingDeg + 180) % 360 : sampled.headingDeg,
    lat: sampled.lat,
    lng: sampled.lng,
    alt: sampled.alt,
  };
  const nextDirection: 1 | -1 = atEitherEnd(route, nextState) ? (direction === 1 ? -1 : 1) : direction;
  return { state: nextState, direction: nextDirection };
}
