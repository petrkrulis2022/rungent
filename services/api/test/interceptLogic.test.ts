import { describe, it, expect, vi } from "vitest";
import { haversineMeters } from "@rundown/shared";
import { projectPoint, closestDistanceToPolyline } from "../src/spawnLogic";
import { findInterceptRoute, progressAtDistanceFromPoint, truncatePolylineAtProgress } from "../src/interceptLogic";
import { bearingDeg, angularDiffDeg } from "../src/bearingMath";

const PLAYER = { lat: 50.6404, lng: 13.8245 }; // Teplice, CZ

describe("progressAtDistanceFromPoint", () => {
  it("returns 0 when the polyline already starts within the target distance", () => {
    const near = projectPoint(PLAYER, 10, 0);
    const polyline = [near, projectPoint(PLAYER, 200, 0)];
    expect(progressAtDistanceFromPoint(polyline, PLAYER, 40)).toBe(0);
  });

  it("finds the crossing point on a straight line toward the player", () => {
    const far = projectPoint(PLAYER, 200, 0);
    const beyond = projectPoint(PLAYER, 100, 180);
    const polyline = [far, PLAYER, beyond];
    const progress = progressAtDistanceFromPoint(polyline, PLAYER, 40);
    expect(progress).not.toBeNull();
    // At that cumulative distance, the interpolated point should be ~40m from the player.
    const truncated = truncatePolylineAtProgress(polyline, progress!);
    const endPoint = truncated[truncated.length - 1];
    expect(haversineMeters(endPoint, PLAYER)).toBeCloseTo(40, 0);
  });

  it("returns null when the polyline never gets that close", () => {
    const a = projectPoint(PLAYER, 500, 0);
    const b = projectPoint(PLAYER, 480, 10);
    expect(progressAtDistanceFromPoint([a, b], PLAYER, 40)).toBeNull();
  });
});

describe("truncatePolylineAtProgress", () => {
  it("keeps the total length matching the requested progress", () => {
    const polyline = [projectPoint(PLAYER, 200, 0), PLAYER, projectPoint(PLAYER, 100, 180)];
    const truncated = truncatePolylineAtProgress(polyline, 150);
    let len = 0;
    for (let i = 1; i < truncated.length; i++) len += haversineMeters(truncated[i - 1], truncated[i]);
    expect(len).toBeCloseTo(150, 0);
  });
});

describe("findInterceptRoute", () => {
  it("splices leg 1 and leg 2 into one continuous polyline that passes near the player twice", async () => {
    // A routing stub that always returns a straight line from `from` to `to`.
    const computeRoute = async (from: any, to: any) => ({
      polyline: [from, to],
      lengthM: haversineMeters(from, to),
    });

    const result = await findInterceptRoute(PLAYER, computeRoute);
    expect(result.polyline.length).toBeGreaterThanOrEqual(2);
    expect(result.detourTriggerProgressM).not.toBeNull();

    // Leg 1 is truncated exactly where it first reaches the 40m detour
    // trigger — its closest approach is that trigger distance itself, not
    // closer (closer would mean it should have been truncated even earlier).
    const truncated = truncatePolylineAtProgress(result.polyline, result.detourTriggerProgressM!);
    expect(closestDistanceToPolyline(truncated, PLAYER)).toBeCloseTo(40, 0);

    // The whole spliced route must also pass close to the player again (leg 2's reappearance).
    expect(closestDistanceToPolyline(result.polyline, PLAYER)).toBeLessThan(30);
  });

  it("falls back to a guaranteed route when every candidate fails", async () => {
    const result = await findInterceptRoute(PLAYER, async () => null);
    expect(result.fallbackUsed).toBe(true);
    expect(result.notice).toBeTruthy();
    expect(closestDistanceToPolyline(result.polyline, PLAYER)).toBeLessThan(1);
  });

  it("never even tries a leg-2 bearing within the exclusion arc of leg 1's bearing", async () => {
    // Pin randomness so leg 1's startBearing is 0deg and accepts on its very
    // first candidate (every candidate is accepted — the stub always routes
    // straight through the player).
    const randomSpy = vi.spyOn(Math, "random").mockReturnValue(0);

    const leg2AttemptedBearings: number[] = [];
    let callIndex = 0;
    const computeRoute = async (from: { lat: number; lng: number }, to: { lat: number; lng: number }) => {
      callIndex++;
      if (callIndex > 1) leg2AttemptedBearings.push(bearingDeg(PLAYER, to));
      return { polyline: [from, PLAYER, to], lengthM: haversineMeters(from, to) };
    };

    try {
      await findInterceptRoute(PLAYER, computeRoute);
    } finally {
      randomSpy.mockRestore();
    }

    expect(leg2AttemptedBearings.length).toBeGreaterThan(0);
    for (const bearing of leg2AttemptedBearings) {
      expect(angularDiffDeg(bearing, 0)).toBeGreaterThan(60);
    }
  });
});

describe("angularDiffDeg", () => {
  it("wraps around correctly near 0/360", () => {
    expect(angularDiffDeg(359, 1)).toBeCloseTo(2, 5);
    expect(angularDiffDeg(1, 359)).toBeCloseTo(2, 5);
  });

  it("is 0 for identical bearings and 180 for opposite ones", () => {
    expect(angularDiffDeg(45, 45)).toBe(0);
    expect(angularDiffDeg(0, 180)).toBe(180);
  });
});
