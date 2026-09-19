import { describe, it, expect } from "vitest";
import { SHOOT_RADIUS_M, LOCK_HOLD_MS, CATCH_RADIUS_M, COLLIDE_HOLD_MS, MAX_CLAIM_DRIFT_M, MAX_PLAUSIBLE_SPEED_MS } from "@rundown/shared";
import { validateShoot, validateCollide, checkClaimDrift, checkTrackContinuity, type TrackRow } from "../src/engageValidation";

describe("validateShoot", () => {
  it("passes exactly at the distance and lock-time boundaries", () => {
    expect(validateShoot(SHOOT_RADIUS_M, LOCK_HOLD_MS)).toBe(true);
  });
  it("fails just past the distance boundary", () => {
    expect(validateShoot(SHOOT_RADIUS_M + 0.01, LOCK_HOLD_MS)).toBe(false);
  });
  it("fails just short of the lock-time boundary", () => {
    expect(validateShoot(SHOOT_RADIUS_M, LOCK_HOLD_MS - 1)).toBe(false);
  });
});

describe("validateCollide", () => {
  it("passes exactly at the distance and hold-time boundaries", () => {
    expect(validateCollide(CATCH_RADIUS_M, COLLIDE_HOLD_MS)).toBe(true);
  });
  it("fails just past the distance boundary", () => {
    expect(validateCollide(CATCH_RADIUS_M + 0.01, COLLIDE_HOLD_MS)).toBe(false);
  });
  it("fails just short of the hold-time boundary", () => {
    expect(validateCollide(CATCH_RADIUS_M, COLLIDE_HOLD_MS - 1)).toBe(false);
  });
});

describe("checkClaimDrift", () => {
  const claimed = { lat: 50.64, lng: 13.8245 };

  it("passes when there is nothing to compare against yet", () => {
    expect(checkClaimDrift(claimed, null).ok).toBe(true);
  });

  it("passes when the claim matches the last observed position", () => {
    expect(checkClaimDrift(claimed, { lat: 50.64, lng: 13.8245 }).ok).toBe(true);
  });

  it("rejects when the claim drifts beyond MAX_CLAIM_DRIFT_M", () => {
    // ~1000m north — well past the drift threshold.
    const farAway = { lat: 50.649, lng: 13.8245 };
    const result = checkClaimDrift(claimed, farAway);
    expect(result.ok).toBe(false);
    expect(result.reason).toContain("m from last observed");
  });

  it("passes just under MAX_CLAIM_DRIFT_M", () => {
    // ~0.0004 deg lat ~= 44m, under a 60m threshold.
    const nearby = { lat: 50.6404, lng: 13.8245 };
    expect(checkClaimDrift(claimed, nearby).ok).toBe(true);
    void MAX_CLAIM_DRIFT_M; // documents the assumption this test relies on
  });
});

describe("checkTrackContinuity", () => {
  const now = Date.now();

  function row(offsetMsFromNow: number, lat = 50.64, lng = 13.8245): TrackRow {
    return { lat, lng, recordedAtMs: now - offsetMsFromNow };
  }

  it("rejects when there is no recent position data at all", () => {
    const result = checkTrackContinuity([], now);
    expect(result.ok).toBe(false);
  });

  it("rejects when the most recent sample is itself stale", () => {
    const result = checkTrackContinuity([row(25_000)], now);
    expect(result.ok).toBe(false);
    expect(result.reason).toContain("no position update");
  });

  it("accepts a steady stream of nearby samples with no gaps", () => {
    const rows = [row(15_000), row(10_000), row(5_000), row(0)];
    expect(checkTrackContinuity(rows, now).ok).toBe(true);
  });

  it("accepts two samples 19s apart (just under the gap threshold)", () => {
    const rows = [row(19_000), row(0)];
    expect(checkTrackContinuity(rows, now).ok).toBe(true);
  });

  it("rejects an internal gap greater than 20s between two otherwise-recent samples", () => {
    // Both samples are within the lookback window (so the stale-tail check
    // alone wouldn't catch this), but 25s apart from each other.
    const rows = [row(30_000), row(5_000)];
    const result = checkTrackContinuity(rows, now);
    expect(result.ok).toBe(false);
    expect(result.reason).toContain("gap in position tracking");
  });

  it("rejects an implausible implied speed between consecutive samples", () => {
    // ~1000m apart, 1s apart => ~1000 m/s, far above MAX_PLAUSIBLE_SPEED_MS.
    const rows: TrackRow[] = [
      { lat: 50.64, lng: 13.8245, recordedAtMs: now - 1000 },
      { lat: 50.649, lng: 13.8245, recordedAtMs: now },
    ];
    const result = checkTrackContinuity(rows, now);
    expect(result.ok).toBe(false);
    expect(result.reason).toContain("implausible speed");
    void MAX_PLAUSIBLE_SPEED_MS; // documents the assumption this test relies on
  });
});
