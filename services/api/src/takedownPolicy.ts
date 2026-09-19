import { hasArrived, sampleRoute, type CommittedRoute, type SimState } from "@rundown/rungent-ai/simulator";
import {
  haversineMeters,
  type LatLng,
  SPEED_RUN_MS,
  SHOOT_RADIUS_M,
  CATCH_RADIUS_M,
  RETICLE_CONE_DEG,
  TAKEDOWN_TRACK_MAX_AGE_S,
} from "@rundown/shared";
import { bearingDeg, angularDiffDeg } from "./bearingMath.js";

/**
 * Movement and lock/aim accounting for Scenario 2 — kept pure and
 * Supabase-free (same reason sessionPolicy.ts was split out of runSession.ts
 * in increment 1: constructing a Supabase client at module scope throws in a
 * test environment with no env vars).
 */

/**
 * Advance one tick along a committed route: one direction only, clamped at
 * route end. Defaults to Scenario 2's own run-speed intercept (unchanged for
 * every existing caller); Scenario 3 passes SPEED_WALK_MS/"walk" so the same
 * clamped, can't-teleport-or-reverse primitive works for its variable-pace
 * approach too.
 */
export function advanceIntercept(
  route: CommittedRoute,
  state: SimState,
  dtSeconds: number,
  speedMs: number = SPEED_RUN_MS,
  mode: "walk" | "run" = "run"
): SimState {
  const maxStepM = speedMs * dtSeconds;
  const progressM = Math.min(state.progressM + maxStepM, route.totalLengthM);
  const sampled = sampleRoute(route, progressM);
  return {
    progressM,
    mode,
    speedKmh: (speedMs * 3600) / 1000,
    headingDeg: sampled.headingDeg,
    lat: sampled.lat,
    lng: sampled.lng,
    alt: sampled.alt,
  };
}

/** True once the intercept run has reached the end of its route with nothing resolved — the "escaped" outcome. */
export function hasEscaped(route: CommittedRoute, state: SimState): boolean {
  return hasArrived(route, state);
}

export interface TrackSample {
  lat: number;
  lng: number;
  headingDeg: number | null;
  recordedAtMs: number;
}

export interface LockTickInput {
  rungentTrue: LatLng;
  track: TrackSample | null;
  nowMs: number;
  prevLockMs: number;
  prevCollideMs: number;
  tickMs: number;
  /** Defaults to Takedown's own SHOOT_RADIUS_M — Stash passes SCOPE_SHOOT_RADIUS_M when scoped. */
  shootRadiusM?: number;
  /** Defaults to Takedown's own CATCH_RADIUS_M — Stash passes its much tighter BODY_BLOCK_RANGE_M. */
  catchRadiusM?: number;
}

export interface LockTickResult {
  lockMs: number;
  collideMs: number;
  distanceM: number | null;
}

/**
 * One tick's worth of server-side lock/collide accounting. Accumulates while
 * conditions hold, resets to 0 the instant they don't — this file is the
 * only source of truth /engage reads at resolution time, never a
 * client-reported "I held lock."
 */
export function tickLockState(input: LockTickInput): LockTickResult {
  const {
    rungentTrue,
    track,
    nowMs,
    prevLockMs,
    prevCollideMs,
    tickMs,
    shootRadiusM = SHOOT_RADIUS_M,
    catchRadiusM = CATCH_RADIUS_M,
  } = input;

  if (!track) {
    return { lockMs: 0, collideMs: 0, distanceM: null };
  }

  const distanceM = haversineMeters(rungentTrue, track);
  const freshEnough = (nowMs - track.recordedAtMs) / 1000 <= TAKEDOWN_TRACK_MAX_AGE_S;

  const lockOk =
    freshEnough &&
    track.headingDeg !== null &&
    distanceM <= shootRadiusM &&
    angularDiffDeg(track.headingDeg, bearingDeg(track, rungentTrue)) <= RETICLE_CONE_DEG;

  const collideOk = freshEnough && distanceM <= catchRadiusM;

  return {
    lockMs: lockOk ? prevLockMs + tickMs : 0,
    collideMs: collideOk ? prevCollideMs + tickMs : 0,
    distanceM,
  };
}
