import { describe, it, expect } from "vitest";
import { buildRoute, sampleRoute, type SimState } from "@rundown/rungent-ai/simulator";
import { atEitherEnd, advancePingPong } from "../src/sessionPolicy";

// A short ~200m straight route so the walker (1.4 m/s equivalent via WALK_KMH)
// reaches an end within a handful of ticks in these tests.
function shortRoute() {
  return buildRoute([
    { lat: 50.64, lng: 13.8245, alt: 220 },
    { lat: 50.6418, lng: 13.8245, alt: 220 },
  ]);
}

function stateAt(route: ReturnType<typeof shortRoute>, progressM: number): SimState {
  const s = sampleRoute(route, progressM);
  return { progressM, mode: "walk", speedKmh: 0, headingDeg: s.headingDeg, lat: s.lat, lng: s.lng, alt: s.alt };
}

describe("atEitherEnd", () => {
  it("is false in the middle of the route", () => {
    const route = shortRoute();
    expect(atEitherEnd(route, stateAt(route, route.totalLengthM / 2))).toBe(false);
  });

  it("is true at the start", () => {
    const route = shortRoute();
    expect(atEitherEnd(route, stateAt(route, 0))).toBe(true);
  });

  it("is true at the end", () => {
    const route = shortRoute();
    expect(atEitherEnd(route, stateAt(route, route.totalLengthM))).toBe(true);
  });
});

describe("advancePingPong", () => {
  it("keeps walking forward while short of the end", () => {
    const route = shortRoute();
    let state = stateAt(route, 0);
    const { state: next, direction } = advancePingPong(route, state, 1, 1);
    expect(next.progressM).toBeGreaterThan(state.progressM);
    expect(direction).toBe(1);
  });

  it("flips direction to -1 once it reaches the far end", () => {
    const route = shortRoute();
    let state = stateAt(route, 0);
    let direction: 1 | -1 = 1;
    // Large dt guarantees arrival in one step regardless of walk speed.
    for (let i = 0; i < 500; i++) {
      const advanced = advancePingPong(route, state, direction, 60);
      state = advanced.state;
      direction = advanced.direction;
      if (direction === -1) break;
    }
    expect(direction).toBe(-1);
    expect(state.progressM).toBeCloseTo(route.totalLengthM, 0);
  });

  it("flips direction back to 1 once it returns to the start", () => {
    const route = shortRoute();
    let state = stateAt(route, route.totalLengthM);
    let direction: 1 | -1 = -1;
    for (let i = 0; i < 500; i++) {
      const advanced = advancePingPong(route, state, direction, 60);
      state = advanced.state;
      direction = advanced.direction;
      if (direction === 1) break;
    }
    expect(direction).toBe(1);
    expect(state.progressM).toBeCloseTo(0, 0);
  });

  it("never exceeds route bounds across many ping-pong cycles", () => {
    const route = shortRoute();
    let state = stateAt(route, 0);
    let direction: 1 | -1 = 1;
    for (let i = 0; i < 2000; i++) {
      const advanced = advancePingPong(route, state, direction, 5);
      state = advanced.state;
      direction = advanced.direction;
      expect(state.progressM).toBeGreaterThanOrEqual(0);
      expect(state.progressM).toBeLessThanOrEqual(route.totalLengthM);
    }
  });
});
