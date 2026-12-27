/**
 * Corners the way somebody on wheels takes them: out a little, in past the kerb,
 * and out again, with the width of both streets to use. A line drawn from lane to
 * lane is often too sharp for a car to follow. This eases it until the wheels
 * can, on the road and clear of the walls.
 */
import { closestOnSegment, dist2, lerp, type Vec2 } from "./geo.js";
import type { GEdge } from "./navgraph.js";
import type { World } from "./world.js";

interface LinePoint extends Vec2 {
  y: number;
  edge: GEdge;
}

export interface Wheels {
  /** the sharpest circle it can drive */
  radius: number;
  /** metres between the points the line is worked on with */
  step: number;
  /** half its width */
  wide: number;
}

/** So many points before and after a sharp bend may move for it. */
const REACH = 12;
const ROUNDS = 320;
/** After so many rounds the points are spread out evenly again. */
const RESPACE = 20;

/** The same line with a point every `step` metres. */
function evenly<T extends LinePoint>(line: readonly T[], step: number): T[] {
  const out: T[] = [{ ...line[0] }];
  let left = step;
  for (let i = 0; i + 1 < line.length; i++) {
    const a = line[i];
    const b = line[i + 1];
    const len = dist2(a, b);
    let at = left;
    for (; at < len; at += step) out.push({ ...(at < len / 2 ? a : b), x: lerp(a.x, b.x, at / len), y: lerp(a.y, b.y, at / len), z: lerp(a.z, b.z, at / len) });
    left = at - len;
  }
  const last = line[line.length - 1];
  if (dist2(out[out.length - 1], last) > step * 0.4 || out.length === 1) out.push({ ...last });
  else out[out.length - 1] = { ...last };
  return out;
}

/** Which way the line bends at a point, and how much: a vector to the inside, one over the radius long. */
function bendAt(a: Vec2, p: Vec2, b: Vec2): Vec2 {
  const l0 = Math.max(1e-6, dist2(a, p));
  const l1 = Math.max(1e-6, dist2(p, b));
  const mean = (l0 + l1) / 2;
  return { x: ((b.x - p.x) / l1 - (p.x - a.x) / l0) / mean, z: ((b.z - p.z) / l1 - (p.z - a.z) / l0) / mean };
}

/** How far a spot is from being a bad one: off the road, or closer to a wall than the vehicle is wide. Negative when it is one. */
function slackAround(w: World, centre: LinePoint, reach: number, wide: number): (p: Vec2) => number {
  const { nodes, index } = w.graph;
  const roads = index.near(centre, reach).filter((e) => (e.car || e.bike) && !e.underground && Math.abs((nodes[e.a].y + nodes[e.b].y) / 2 - centre.y) < 6);
  const walls: Array<[Vec2, Vec2]> = [];
  for (const h of w.buildings.query({ minX: centre.x - reach, maxX: centre.x + reach, minZ: centre.z - reach, maxZ: centre.z + reach })) {
    if (!h.blocks || h.part) continue;
    for (const ring of [h.outer, ...h.holes]) ring.forEach((b, i) => walls.push([ring[(i || ring.length) - 1], b]));
  }
  const near = walls.filter(([a, b]) => closestOnSegment(centre, a, b).d < reach);
  return (p) => {
    let slack = -Infinity;
    // Its side may reach over the kerb by a hand, its wheels may not.
    for (const e of roads) slack = Math.max(slack, Math.max(0.3, e.width / 2 - wide * 0.85) - closestOnSegment(p, nodes[e.a], nodes[e.b]).d);
    for (const [a, b] of near) if (slack > -1) slack = Math.min(slack, closestOnSegment(p, a, b).d - wide - 0.25);
    return slack;
  };
}

/** Ease every bend of a line that is too sharp for these wheels, as far as the street allows. */
export function drivable<T extends LinePoint>(w: World, line: T[], { radius, step, wide }: Wheels): T[] {
  if (line.length < 3) return line;
  const pts = evenly(line, step);
  const most = 1 / radius;
  const groups: Array<{ a: number; b: number }> = [];
  for (let i = 1; i + 1 < pts.length; i++) {
    const c = bendAt(pts[i - 1], pts[i], pts[i + 1]);
    if (Math.hypot(c.x, c.z) <= most * 1.02) continue;
    const a = Math.max(1, i - REACH);
    const b = Math.min(pts.length - 2, i + REACH);
    const last = groups[groups.length - 1];
    if (last && a <= last.b + 1) last.b = b;
    else groups.push({ a, b });
  }
  if (!groups.length) return line;
  // From the last one back, so that the numbers of those before it stay right.
  for (const { a, b } of groups.reverse()) {
    const slack = slackAround(w, pts[(a + b) >> 1], ((b - a) / 2) * step + 6, wide);
    let bit = pts.slice(a - 1, b + 2);
    let free = bit.map(slack);
    for (let k = 0; k < ROUNDS; k++) {
      // Round a hairpin the points crowd together at the tip, and a crowd has no direction.
      if (k && k % RESPACE === 0) {
        bit = evenly(bit, step);
        free = bit.map(slack);
      }
      const end = bit.length - 1;
      const push: Vec2[] = [{ x: 0, z: 0 }];
      let worst = 0;
      for (let i = 1; i < end; i++) {
        const c = bendAt(bit[i - 1], bit[i], bit[i + 1]);
        const size = Math.hypot(c.x, c.z);
        const over = size > most ? ((size - most) / size) * step * step : 0;
        worst = Math.max(worst, size - most);
        push.push({ x: c.x * over, z: c.z * over });
      }
      if (worst < most * 0.03) break;
      push.push({ x: 0, z: 0 });
      bit = bit.map((p, i) => {
        if (i === 0 || i === end) return p;
        // The sharpest point goes in, the ones before and after it out.
        const [l, m, r] = [push[i - 1], push[i], push[i + 1]];
        let dx = 0.15 * m.x + 0.1 * (2 * m.x - l.x - r.x);
        let dz = 0.15 * m.z + 0.1 * (2 * m.z - l.z - r.z);
        const far = Math.hypot(dx, dz);
        if (far < 1e-5) return p;
        if (far > 0.12) [dx, dz] = [(dx * 0.12) / far, (dz * 0.12) / far];
        const q = { ...p, x: p.x + dx, z: p.z + dz };
        const s = slack(q);
        if (s < 0 && s < free[i] - 1e-6) return p;
        free[i] = s;
        return q;
      });
    }
    pts.splice(a - 1, b + 3 - a, ...evenly(bit, step));
  }
  return pts;
}
