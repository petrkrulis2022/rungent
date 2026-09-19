import { haversineMeters, type LatLng } from "@rundown/shared";
import {
  SHOOT_RADIUS_M,
  LOCK_HOLD_MS,
  CATCH_RADIUS_M,
  COLLIDE_HOLD_MS,
  MAX_CLAIM_DRIFT_M,
  MAX_PLAUSIBLE_SPEED_MS,
} from "@rundown/shared";

/**
 * Pure validation rules for POST /engage, kept Supabase-free for unit
 * testing (same rationale as sessionPolicy.ts / takedownPolicy.ts). The
 * server never trusts a client-reported "I held lock" — these functions
 * only ever see server-derived numbers (true distance, server-accumulated
 * lock_ms/collide_ms).
 */

/** `shootRadiusM`/`lockHoldMs` default to Takedown's own constants — Stash passes SCOPE_SHOOT_RADIUS_M when scoped. */
export function validateShoot(
  distanceM: number,
  lockMs: number,
  shootRadiusM: number = SHOOT_RADIUS_M,
  lockHoldMs: number = LOCK_HOLD_MS
): boolean {
  return distanceM <= shootRadiusM && lockMs >= lockHoldMs;
}

/** `catchRadiusM`/`holdMs` default to Takedown's own collide constants — Stash passes its tighter body-block values. */
export function validateCollide(
  distanceM: number,
  collideMs: number,
  catchRadiusM: number = CATCH_RADIUS_M,
  holdMs: number = COLLIDE_HOLD_MS
): boolean {
  return distanceM <= catchRadiusM && collideMs >= holdMs;
}

export interface CheckResult {
  ok: boolean;
  reason?: string;
}

/** Anti-spoof: the claim's own position vs. the last observed hunter_track row. Mirrors adjudicate/index.ts's drift check. */
export function checkClaimDrift(claimed: LatLng, lastObserved: LatLng | null): CheckResult {
  if (!lastObserved) return { ok: true };
  const drift = haversineMeters(claimed, lastObserved);
  if (drift > MAX_CLAIM_DRIFT_M) {
    return { ok: false, reason: `claimed position ${drift.toFixed(0)}m from last observed` };
  }
  return { ok: true };
}

export interface TrackRow extends LatLng {
  recordedAtMs: number;
}

// Deliberately wider than GAP_THRESHOLD_MS: if they were equal, any two
// samples that both fall inside the lookback window would trivially be
// <=GAP_THRESHOLD_MS apart, making the internal gap check below unreachable.
const CONTINUITY_LOOKBACK_MS = 60_000;
const GAP_THRESHOLD_MS = 20_000; // §1.5: reject a gap >20s

/**
 * Anti-cheat baseline (§1.5): reject if the recent hunter_track history has
 * a gap >20s anywhere in it (including a stale tail with no recent sample
 * at all) or an implied speed above MAX_PLAUSIBLE_SPEED_MS between any two
 * consecutive samples.
 */
export function checkTrackContinuity(rows: TrackRow[], nowMs: number): CheckResult {
  const windowStart = nowMs - CONTINUITY_LOOKBACK_MS;
  const inWindow = rows.filter((r) => r.recordedAtMs >= windowStart).sort((a, b) => a.recordedAtMs - b.recordedAtMs);

  if (inWindow.length === 0) {
    return { ok: false, reason: "no recent position data" };
  }

  const last = inWindow[inWindow.length - 1];
  const staleS = (nowMs - last.recordedAtMs) / 1000;
  if (staleS * 1000 > GAP_THRESHOLD_MS) {
    return { ok: false, reason: `no position update for ${staleS.toFixed(0)}s` };
  }

  for (let i = 1; i < inWindow.length; i++) {
    const a = inWindow[i - 1];
    const b = inWindow[i];
    const dtS = (b.recordedAtMs - a.recordedAtMs) / 1000;
    if (dtS * 1000 > GAP_THRESHOLD_MS) {
      return { ok: false, reason: `${dtS.toFixed(0)}s gap in position tracking` };
    }
    if (dtS > 0) {
      const impliedSpeedMs = haversineMeters(a, b) / dtS;
      if (impliedSpeedMs > MAX_PLAUSIBLE_SPEED_MS) {
        return { ok: false, reason: `implausible speed ${impliedSpeedMs.toFixed(1)} m/s` };
      }
    }
  }

  return { ok: true };
}
