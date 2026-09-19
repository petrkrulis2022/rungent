import { describe, it, expect } from "vitest";
import { haversineMeters, BURN_SPAWN_DISTANCE_M } from "@rundown/shared";
import { validateIntent, findBurnRoute, pickReemergeBearing, isWithinAwayArc, BURN_INTENTS } from "../src/burnLogic";

const ORIGIN = { lat: 50.6404, lng: 13.8245 }; // Teplice, CZ

describe("validateIntent", () => {
  it("accepts exactly the five named intents", () => {
    for (const intent of BURN_INTENTS) {
      expect(validateIntent(intent)).toBe(intent);
    }
  });

  it("falls back to push on anything not in the enum", () => {
    expect(validateIntent("")).toBe("push");
    expect(validateIntent("Push")).toBe("push"); // wrong case
    expect(validateIntent("run_away")).toBe("push"); // not one of the five
    expect(validateIntent({ lat: 1, lng: 2 })).toBe("push"); // a coordinate, not a string
    expect(validateIntent(null)).toBe("push");
    expect(validateIntent(undefined)).toBe("push");
    expect(validateIntent(42)).toBe("push");
  });
});

describe("findBurnRoute", () => {
  it("spawns close to BURN_SPAWN_DISTANCE_M from the player", async () => {
    const result = await findBurnRoute(ORIGIN, async (from, to) => ({
      polyline: [from, to],
      lengthM: 500,
    }));
    const spawn = result.polyline[0];
    expect(haversineMeters(ORIGIN, spawn)).toBeCloseTo(BURN_SPAWN_DISTANCE_M, -1);
  });

  it("falls back to a guaranteed straight line when routing fails", async () => {
    const result = await findBurnRoute(ORIGIN, async () => null);
    expect(result.fallbackUsed).toBe(true);
    expect(result.notice).toBeTruthy();
    expect(result.polyline.length).toBe(2);
  });

  it("does not fall back when a real route with at least two points comes back", async () => {
    const result = await findBurnRoute(ORIGIN, async (from, to) => ({
      polyline: [from, to],
      lengthM: 500,
    }));
    expect(result.fallbackUsed).toBe(false);
  });
});

describe("pickReemergeBearing / isWithinAwayArc", () => {
  it("stays within the away-weighted 90deg-each-side arc across many random trials", () => {
    for (const hunterBearing of [0, 45, 90, 135, 180, 225, 270, 315]) {
      for (let i = 0; i < 200; i++) {
        const candidate = pickReemergeBearing(hunterBearing);
        expect(isWithinAwayArc(candidate, hunterBearing)).toBe(true);
      }
    }
  });

  it("never lands on the hunter's own side (within 90deg of the hunter's bearing)", () => {
    for (let i = 0; i < 200; i++) {
      const candidate = pickReemergeBearing(0);
      const diffFromHunter = Math.min(Math.abs(candidate - 0), 360 - Math.abs(candidate - 0));
      expect(diffFromHunter).toBeGreaterThanOrEqual(90);
    }
  });

  it("isWithinAwayArc rejects a candidate on the hunter's own side", () => {
    expect(isWithinAwayArc(0, 0)).toBe(false); // candidate == hunter bearing, opposite is 180
    expect(isWithinAwayArc(180, 0)).toBe(true); // candidate exactly opposite the hunter
  });
});
