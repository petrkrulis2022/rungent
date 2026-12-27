/**
 * The upright lines of a street: house corners, and the seams between two houses
 * that share a wall. They are on the map and in the camera picture, so they are
 * what somebody pulls into place to show the phone where it is.
 */
import type { Scene } from "@rundown/traveller";
import { RAD } from "./pose";

export interface Corner {
  x: number;
  z: number;
  /** the ground at its foot */
  y: number;
  /** where the wall ends and the roof begins, as far as the map knows */
  top: number;
  /** two houses in one line: only their colour or their height changes here */
  seam: boolean;
}

/** The open air round a corner, less than this off a straight wall, makes no corner. */
const SHARP = 25 * RAD;
const ROUND = 2 * Math.PI;
/** Two houses that share a wall are drawn point on point, or almost. */
const SAME_M = 0.4;

export function cornersOf(scene: Scene, ground: (x: number, z: number) => number): Corner[] {
  const cell = (x: number, z: number) => `${Math.round(x / SAME_M)},${Math.round(z / SAME_M)}`;
  /** `inside`: how much of the full circle each house takes up there. */
  const found = new Map<string, Omit<Corner, "seam"> & { inside: Map<number, number> }>();
  /** What is already there, also when it fell into the next square. */
  const near = (x: number, z: number) => {
    for (const dx of [0, -SAME_M, SAME_M]) for (const dz of [0, -SAME_M, SAME_M]) {
      const c = found.get(cell(x + dx, z + dz));
      if (c && Math.hypot(c.x - x, c.z - z) < SAME_M) return c;
    }
    return undefined;
  };
  scene.buildings.forEach((b, house) => {
    if (b.min > 1.5 || b.h < 2.5) return; // it begins high above the street, or is no more than a kiosk
    const top = b.y + b.h - Math.min(b.rh || 0, Math.max(0, b.h - 2));
    const n = b.o.length / 2;
    const at = (i: number) => [b.o[((i + n) % n) * 2], b.o[((i + n) % n) * 2 + 1]];
    let area = 0;
    for (let i = 0; i < n; i++) area += at(i)[0] * at(i + 1)[1] - at(i + 1)[0] * at(i)[1];
    for (let i = 0; i < n; i++) {
      const [x, z] = at(i);
      let [before, after] = [i - 1, i + 1];
      // Mapped twice, or a tiny step in the wall: what counts is where the walls lead.
      while (before > i - n && Math.hypot(at(before)[0] - x, at(before)[1] - z) < 0.6) before--;
      while (after < i + n && Math.hypot(at(after)[0] - x, at(after)[1] - z) < 0.6) after++;
      const [ax, az] = at(before);
      const [bx, bz] = at(after);
      const turn = Math.atan2(az - z, ax - x) - Math.atan2(bz - z, bx - x);
      const inside = (((area > 0 ? turn : -turn) % ROUND) + ROUND) % ROUND;
      let c = near(x, z);
      if (!c) found.set(cell(x, z), (c = { x, z, y: ground(x, z), top, inside: new Map() }));
      c.inside.set(house, Math.max(inside, c.inside.get(house) ?? 0));
      c.top = Math.max(c.top, top);
    }
  });
  const out: Corner[] = [];
  for (const { x, z, y, top, inside } of found.values()) {
    const open = ROUND - [...inside.values()].reduce((s, v) => s + v, 0);
    const straight = Math.abs(open - Math.PI) < SHARP;
    // Houses all round it: nobody ever sees that one.
    if (open < SHARP || (straight && inside.size === 1)) continue;
    out.push({ x, z, y, top: Math.max(top, y + 2.5), seam: straight });
  }
  return out;
}

/** Nearer ones hide under the finger, farther ones say little. */
const LEAST_M = 2.5;
const MOST_M = 120;

/** Those that somebody can see who holds a phone at `eye`. */
export function inSight(corners: readonly Corner[], eye: { x: number; y: number; z: number }, sight: (ax: number, ay: number, az: number, bx: number, by: number, bz: number) => number): Corner[] {
  return corners.filter((c) => {
    const d = Math.hypot(c.x - eye.x, c.z - eye.z);
    if (d < LEAST_M || d > MOST_M) return false;
    // The corner itself is part of a house, so the look stops just before it.
    const k = (d - 0.35) / d;
    const [x, z] = [eye.x + (c.x - eye.x) * k, eye.z + (c.z - eye.z) * k];
    return [2.2, (c.top - c.y) * 0.6].some((up) => sight(eye.x, eye.y, eye.z, x, c.y + up, z) > 0.995);
  });
}
