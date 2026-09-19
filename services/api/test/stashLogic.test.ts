import { describe, it, expect } from "vitest";
import { haversineMeters } from "@rundown/shared";
import { findApproachRoute, isDetected } from "../src/stashLogic";

const TARGET = { lat: 50.6404, lng: 13.8245 }; // Teplice, CZ

describe("findApproachRoute", () => {
  it("spawns within [250, 400]m of the target and routes directly to it", async () => {
    const computeRoute = async (from: any, to: any) => ({ polyline: [from, to], lengthM: haversineMeters(from, to) });

    for (let i = 0; i < 20; i++) {
      const result = await findApproachRoute(TARGET, computeRoute);
      const spawn = result.polyline[0];
      const distanceM = haversineMeters(spawn, TARGET);
      expect(distanceM).toBeGreaterThanOrEqual(249); // small float tolerance
      expect(distanceM).toBeLessThanOrEqual(401);
      expect(result.polyline[result.polyline.length - 1]).toEqual(TARGET);
      expect(result.fallbackUsed).toBe(false);
    }
  });

  it("falls back to a guaranteed two-point line when routing fails", async () => {
    const result = await findApproachRoute(TARGET, async () => null);
    expect(result.fallbackUsed).toBe(true);
    expect(result.notice).toBeTruthy();
    expect(result.polyline).toHaveLength(2);
    expect(result.polyline[1]).toEqual(TARGET);
    const distanceM = haversineMeters(result.polyline[0], TARGET);
    expect(distanceM).toBeGreaterThanOrEqual(249);
    expect(distanceM).toBeLessThanOrEqual(401);
  });

  it("falls back when the computed route has fewer than 2 points", async () => {
    const result = await findApproachRoute(TARGET, async () => ({ polyline: [TARGET], lengthM: 0 }));
    expect(result.fallbackUsed).toBe(true);
  });
});

describe("isDetected — §6.2's own worked examples", () => {
  const AWARENESS_RADIUS_M = 90;
  const COMMIT_AWARENESS_M = 35;
  const CONCEAL_SIGNATURE_M = 40;
  const SHOOT_RADIUS_M = 45;
  const UNLIMITED = Number.MAX_SAFE_INTEGER;

  it("an unconcealed shooter at 45m is seen (base awareness 90m)", () => {
    expect(isDetected(SHOOT_RADIUS_M, AWARENESS_RADIUS_M, UNLIMITED)).toBe(true);
  });

  it("a concealed shooter at 45m is unseen — concealment's signature (40m) is the binding constraint", () => {
    expect(isDetected(SHOOT_RADIUS_M, AWARENESS_RADIUS_M, CONCEAL_SIGNATURE_M)).toBe(false);
  });

  it("once committed, awareness drops to 35m — even an unconcealed shooter at 45m is safe", () => {
    expect(isDetected(SHOOT_RADIUS_M, COMMIT_AWARENESS_M, UNLIMITED)).toBe(false);
  });

  it("is symmetric under the two radii (order doesn't matter, it's a min)", () => {
    expect(isDetected(50, 90, 40)).toBe(isDetected(50, 40, 90));
  });

  it("detects exactly at the boundary distance", () => {
    expect(isDetected(40, 90, 40)).toBe(true);
    expect(isDetected(40.01, 90, 40)).toBe(false);
  });
});
