import { describe, it, expect } from "vitest";
import { buildRoute, sampleRoute, type SimState } from "@rundown/rungent-ai/simulator";
import { SHOOT_RADIUS_M, CATCH_RADIUS_M, TAKEDOWN_TRACK_MAX_AGE_S, RETICLE_CONE_DEG } from "@rundown/shared";
import { advanceIntercept, hasEscaped, tickLockState, type TrackSample } from "../src/takedownPolicy";
import { bearingDeg, angularDiffDeg } from "../src/bearingMath";

function straightRoute() {
  return buildRoute([
    { lat: 50.64, lng: 13.8245, alt: 220 },
    { lat: 50.6418, lng: 13.8245, alt: 220 }, // ~200m north
  ]);
}

function stateAt(route: ReturnType<typeof straightRoute>, progressM: number): SimState {
  const s = sampleRoute(route, progressM);
  return { progressM, mode: "run", speedKmh: 0, headingDeg: s.headingDeg, lat: s.lat, lng: s.lng, alt: s.alt };
}

describe("advanceIntercept", () => {
  it("always advances forward, never reverses", () => {
    const route = straightRoute();
    let state = stateAt(route, 0);
    for (let i = 0; i < 50; i++) {
      const next = advanceIntercept(route, state, 1);
      expect(next.progressM).toBeGreaterThanOrEqual(state.progressM);
      state = next;
    }
  });

  it("clamps at the route's end instead of overshooting", () => {
    const route = straightRoute();
    const state = stateAt(route, route.totalLengthM - 1);
    const next = advanceIntercept(route, state, 60); // way more than enough to overshoot
    expect(next.progressM).toBe(route.totalLengthM);
  });
});

describe("hasEscaped", () => {
  it("is false mid-route and true once the end is reached", () => {
    const route = straightRoute();
    expect(hasEscaped(route, stateAt(route, route.totalLengthM / 2))).toBe(false);
    expect(hasEscaped(route, stateAt(route, route.totalLengthM))).toBe(true);
  });
});

describe("bearingDeg / angularDiffDeg", () => {
  it("computes 0deg due north and 180deg due south", () => {
    const a = { lat: 50.64, lng: 13.8245 };
    const north = { lat: 50.641, lng: 13.8245 };
    const south = { lat: 50.639, lng: 13.8245 };
    expect(bearingDeg(a, north)).toBeCloseTo(0, 0);
    expect(bearingDeg(a, south)).toBeCloseTo(180, 0);
  });

  it("angularDiffDeg wraps correctly at the 359/1 boundary", () => {
    expect(angularDiffDeg(359, 1)).toBeCloseTo(2, 5);
  });
});

describe("tickLockState", () => {
  const rungentTrue = { lat: 50.64, lng: 13.8245 };
  const nearbyHunterPos = { lat: 50.6403, lng: 13.8245 }; // ~33m away, within SHOOT_RADIUS_M

  function trackFacing(headingDeg: number | null, ageS = 0): TrackSample {
    return { lat: 50.6398, lng: 13.8245, headingDeg, recordedAtMs: Date.now() - ageS * 1000 };
  }

  it("accumulates lock_ms when in range, fresh, and aimed within the cone", () => {
    const track = trackFacing(0); // facing north, rungentTrue is north of the track point
    const r1 = tickLockState({ rungentTrue, track, nowMs: Date.now(), prevLockMs: 0, prevCollideMs: 0, tickMs: 1000 });
    expect(r1.lockMs).toBe(1000);
    const r2 = tickLockState({ rungentTrue, track, nowMs: Date.now(), prevLockMs: r1.lockMs, prevCollideMs: 0, tickMs: 1000 });
    expect(r2.lockMs).toBe(2000);
  });

  it("resets lock_ms to 0 the instant the bearing leaves the cone", () => {
    const trackOffAxis = trackFacing(90); // facing east, not toward the Rungent
    const result = tickLockState({ rungentTrue, track: trackOffAxis, nowMs: Date.now(), prevLockMs: 1500, prevCollideMs: 0, tickMs: 1000 });
    expect(result.lockMs).toBe(0);
  });

  it("resets lock_ms when the track sample is stale", () => {
    const staleTrack = trackFacing(0, TAKEDOWN_TRACK_MAX_AGE_S + 1);
    const result = tickLockState({ rungentTrue, track: staleTrack, nowMs: Date.now(), prevLockMs: 1500, prevCollideMs: 0, tickMs: 1000 });
    expect(result.lockMs).toBe(0);
  });

  it("resets lock_ms when no heading has ever been reported", () => {
    const noHeadingTrack = trackFacing(null);
    const result = tickLockState({ rungentTrue, track: noHeadingTrack, nowMs: Date.now(), prevLockMs: 1500, prevCollideMs: 0, tickMs: 1000 });
    expect(result.lockMs).toBe(0);
  });

  it("resets lock_ms when out of shoot range even if aimed correctly", () => {
    const farTrack: TrackSample = { lat: 50.63, lng: 13.8245, headingDeg: 0, recordedAtMs: Date.now() };
    const result = tickLockState({ rungentTrue, track: farTrack, nowMs: Date.now(), prevLockMs: 1500, prevCollideMs: 0, tickMs: 1000 });
    expect(result.lockMs).toBe(0);
    expect(result.distanceM).toBeGreaterThan(SHOOT_RADIUS_M);
  });

  it("accumulates collide_ms with no bearing requirement, within CATCH_RADIUS_M", () => {
    const closeNoHeading: TrackSample = { lat: 50.63999, lng: 13.8245, headingDeg: null, recordedAtMs: Date.now() };
    const result = tickLockState({ rungentTrue, track: closeNoHeading, nowMs: Date.now(), prevLockMs: 0, prevCollideMs: 500, tickMs: 500 });
    expect(result.distanceM).toBeLessThanOrEqual(CATCH_RADIUS_M);
    expect(result.collideMs).toBe(1000);
  });

  it("returns all-zero state when there is no track at all", () => {
    const result = tickLockState({ rungentTrue, track: null, nowMs: Date.now(), prevLockMs: 1500, prevCollideMs: 2000, tickMs: 1000 });
    expect(result).toEqual({ lockMs: 0, collideMs: 0, distanceM: null });
  });

  it("RETICLE_CONE_DEG is honored precisely at its boundary", () => {
    // A track exactly RETICLE_CONE_DEG off the true bearing should still lock;
    // just past it should not.
    const trueBearing = bearingDeg(nearbyHunterPos, rungentTrue);
    const atEdge: TrackSample = {
      ...nearbyHunterPos,
      headingDeg: (trueBearing + RETICLE_CONE_DEG) % 360,
      recordedAtMs: Date.now(),
    };
    const overEdge: TrackSample = {
      ...nearbyHunterPos,
      headingDeg: (trueBearing + RETICLE_CONE_DEG + 1) % 360,
      recordedAtMs: Date.now(),
    };

    expect(haversineDistanceOk(nearbyHunterPos, rungentTrue)).toBe(true);

    const edgeResult = tickLockState({ rungentTrue, track: atEdge, nowMs: Date.now(), prevLockMs: 0, prevCollideMs: 0, tickMs: 1000 });
    const overResult = tickLockState({ rungentTrue, track: overEdge, nowMs: Date.now(), prevLockMs: 0, prevCollideMs: 0, tickMs: 1000 });
    expect(edgeResult.lockMs).toBe(1000);
    expect(overResult.lockMs).toBe(0);
  });
});

function haversineDistanceOk(a: { lat: number; lng: number }, b: { lat: number; lng: number }): boolean {
  const R = 6371000;
  const p = Math.PI / 180;
  const dLat = (b.lat - a.lat) * p;
  const dLng = (b.lng - a.lng) * p;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * p) * Math.cos(b.lat * p) * Math.sin(dLng / 2) ** 2;
  const d = 2 * R * Math.asin(Math.sqrt(h));
  return d <= SHOOT_RADIUS_M;
}
