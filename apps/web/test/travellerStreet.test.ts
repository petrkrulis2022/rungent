/** What the phone in the street works with: the sun, and the upright lines of the houses. */
import { describe, expect, it } from "vitest";
import type { Scene } from "@rundown/traveller";
import { cornersOf, inSight } from "../src/traveller/ar/corners";
import { sunAt } from "../src/traveller/ar/sun";
import { Houses } from "../src/traveller/stage/houses";

const DEG = 180 / Math.PI;

describe("the sun", () => {
  const prague = (when: string) => {
    const s = sunAt(new Date(when), 50.087, 14.42);
    return { bearing: (s.bearing * DEG + 360) % 360, up: s.up * DEG };
  };
  it("stands in the south at noon, low in winter and high in summer", () => {
    const winter = prague("2026-12-26T12:03:00+01:00");
    expect(winter.bearing).toBeCloseTo(180, 0);
    expect(winter.up).toBeCloseTo(16.5, 0);
    const summer = prague("2026-06-21T13:04:30+02:00");
    expect(summer.bearing).toBeCloseTo(180, -0.5);
    expect(summer.up).toBeCloseTo(63.4, 0);
  });
  it("rises in the east, sets in the west and is gone at night", () => {
    // Prague on the first day of spring: up at about 6:05, down at about 18:15.
    const up = prague("2026-03-20T06:08:00+01:00");
    expect(Math.abs(up.up)).toBeLessThan(1.5);
    expect(Math.abs(up.bearing - 90)).toBeLessThan(2);
    const down = prague("2026-03-20T18:14:00+01:00");
    expect(Math.abs(down.up)).toBeLessThan(1.5);
    expect(Math.abs(down.bearing - 270)).toBeLessThan(2);
    expect(prague("2026-12-26T17:30:00+01:00").up).toBeLessThan(-8);
  });
  it("stands in the north in the south of the world", () => {
    const sydney = sunAt(new Date("2026-12-26T13:00:00+11:00"), -33.87, 151.2);
    expect(Math.abs(sydney.bearing)).toBeLessThan(25 / DEG);
    expect(sydney.up * DEG).toBeGreaterThan(78);
  });
});

/** A row of two houses along a street, one of them with a bay in its front, and a third one behind them. */
const house = (o: number[], more: object = {}) => ({ o, y: 0, min: 0, h: 12, roof: "gabled", rh: 3, ...more });
const scene = {
  id: "x",
  origin: { lat: 50, lng: 14 },
  ground: { minX: -60, minZ: -60, step: 120, cols: 2, rows: 2, base: 0, data: btoa("\0".repeat(8)) },
  buildings: [
    house([0, -20, 15, -20, 15, -10, 8, -10, 0, -10]),
    house([15, -20, 30, -20, 30, -10, 15.2, -10.1, 15, -10], { h: 15 }),
    house([5, -45, 25, -45, 25, -30, 5, -30]),
    house([40, 0, 41, 0, 41, 1, 40, 1], { h: 2 }),
    house([-20, -20, -10, -20, -10, -10, -20, -10], { min: 5 }),
  ],
  ways: [],
  squares: [],
  decks: [],
  water: [],
  green: [],
  walls: [],
  trees: [],
  props: [],
  labels: [],
} as unknown as Scene;

describe("house corners", () => {
  const all = cornersOf(scene, () => 0);
  const at = (x: number, z: number) => all.filter((c) => Math.hypot(c.x - x, c.z - z) < 0.5);

  it("are where walls turn or two houses meet, and nowhere else", () => {
    expect(at(0, -10)).toMatchObject([{ seam: false, y: 0, top: 9 }]);
    // The two houses meet here in one line. The higher one says how far up it can be seen.
    expect(at(15, -10)).toMatchObject([{ seam: true, top: 12 }]);
    expect(at(8, -10)).toEqual([]);
    expect(at(30, -10)).toHaveLength(1);
    expect(at(40, 0)).toEqual([]); // a kiosk
    expect(at(-10, -10)).toEqual([]); // it begins on the second floor
  });

  it("are offered only if they can be seen from where the phone is", () => {
    const houses = new Houses(scene);
    const seen = inSight(all, { x: 12, y: 1.5, z: 0 }, (...a) => houses.sight(...a));
    const xs = seen.map((c) => `${c.x},${c.z}`).sort();
    expect(xs).toEqual(["0,-10", "15,-10", "30,-10"]);
    houses.dispose();
  });
});
