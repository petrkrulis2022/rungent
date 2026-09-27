import { describe, it, expect } from "vitest";
import { haversineMeters } from "@rundown/shared";
import { projectPoint, closestDistanceToPolyline, findSpawnRoute, findDirectRoute } from "../src/spawnLogic";

const ORIGIN = { lat: 50.6404, lng: 13.8245 }; // Teplice, CZ

describe("projectPoint", () => {
  it("round-trips distance via haversine for every compass direction", () => {
    for (const bearing of [0, 45, 90, 135, 180, 225, 270, 315]) {
      const p = projectPoint(ORIGIN, 120, bearing);
      expect(haversineMeters(ORIGIN, p)).toBeCloseTo(120, 0);
    }
  });

  it("places bearing 0 due north and bearing 180 due south", () => {
    const north = projectPoint(ORIGIN, 100, 0);
    const south = projectPoint(ORIGIN, 100, 180);
    expect(north.lat).toBeGreaterThan(ORIGIN.lat);
    expect(south.lat).toBeLessThan(ORIGIN.lat);
  });
});

describe("closestDistanceToPolyline", () => {
  it("is ~0 for a point that lies exactly on a segment", () => {
    const a = { lat: 50.64, lng: 13.82 };
    const b = { lat: 50.641, lng: 13.82 };
    const mid = { lat: (a.lat + b.lat) / 2, lng: a.lng };
    expect(closestDistanceToPolyline([a, b], mid)).toBeLessThan(0.5);
  });

  it("matches the straight-line fallback shape [spawn, origin, destination]", () => {
    const spawn = projectPoint(ORIGIN, 120, 30);
    const destination = projectPoint(ORIGIN, 300, 210);
    const d = closestDistanceToPolyline([spawn, ORIGIN, destination], ORIGIN);
    expect(d).toBeLessThan(0.01);
  });

  it("grows for a point far from every segment", () => {
    const a = { lat: 50.64, lng: 13.82 };
    const b = { lat: 50.641, lng: 13.82 };
    const far = { lat: 50.6405, lng: 13.83 }; // ~700m east
    expect(closestDistanceToPolyline([a, b], far)).toBeGreaterThan(500);
  });
});

describe("findSpawnRoute", () => {
  it("accepts the first candidate whose route passes near the user", async () => {
    const result = await findSpawnRoute(ORIGIN, async (from, to) => ({
      polyline: [from, ORIGIN, to], // a route that always loops back through the user
      lengthM: 400,
    }));
    expect(result.fallbackUsed).toBe(false);
    expect(closestDistanceToPolyline(result.polyline, ORIGIN)).toBeLessThan(30);
  });

  it("falls back to a guaranteed straight line when every candidate fails", async () => {
    const result = await findSpawnRoute(ORIGIN, async () => null);
    expect(result.fallbackUsed).toBe(true);
    expect(result.notice).toBeTruthy();
    expect(result.polyline.length).toBe(3);
    expect(closestDistanceToPolyline(result.polyline, ORIGIN)).toBeLessThan(0.01);
  });

  it("falls back when candidates resolve but never pass close enough to the user", async () => {
    // S and D are colinear through ORIGIN by construction (opposite bearings
    // from the same point), so a route that just connects them would
    // accidentally pass near the user too — return a route well off to the
    // side instead, to genuinely exercise the "no candidate close enough" path.
    const result = await findSpawnRoute(ORIGIN, async () => ({
      polyline: [
        { lat: ORIGIN.lat + 0.01, lng: ORIGIN.lng + 0.01 },
        { lat: ORIGIN.lat + 0.011, lng: ORIGIN.lng + 0.011 },
      ],
      lengthM: 400,
    }));
    expect(result.fallbackUsed).toBe(true);
  });
});

describe("findDirectRoute", () => {
  const START = { lat: 50.64, lng: 13.82 };
  const END = { lat: 50.645, lng: 13.83 };

  it("uses the computed route directly, with no proximity check", async () => {
    const computed = { polyline: [START, { lat: 50.6425, lng: 13.825 }, END], lengthM: 900 };
    const result = await findDirectRoute(START, END, async () => computed);
    expect(result.fallbackUsed).toBe(false);
    expect(result.polyline).toEqual(computed.polyline);
  });

  it("falls back to a straight line between exactly start and end when routing fails", async () => {
    const result = await findDirectRoute(START, END, async () => null);
    expect(result.fallbackUsed).toBe(true);
    expect(result.notice).toBeTruthy();
    expect(result.polyline).toEqual([START, END]);
  });
});
