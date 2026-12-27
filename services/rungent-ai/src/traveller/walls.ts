/**
 * The walls and fences around a place, for whoever has to ask thousands of times
 * whether something fits between them: a bike that is pushed past a car, a car
 * that turns round in the street.
 */
import { closestOnSegment, dist2, forward, crossingParam, lerp, rightOf, segmentsCross, type Vec2 } from "./geo.js";
import { gapTo, type Size } from "./traffic.js";
import type { World } from "./world.js";

interface Wall {
  a: Vec2;
  b: Vec2;
}

/** Walls are looked up by patches of this size, and nothing that is asked about reaches further than that from its middle. */
const PATCH_M = 2;
const REACH_M = 3.3;
/** A gate is at least as wide as this. */
const GATE_M = 1.8;

export class Walls {
  private readonly all: Wall[] = [];
  private readonly patches = new Map<number, Wall[]>();
  private readonly at: Vec2;
  private readonly reach: number;

  constructor(world: World, at: Vec2, reach: number) {
    this.at = { x: at.x, z: at.z };
    this.reach = reach;
    const box = { minX: at.x - reach, maxX: at.x + reach, minZ: at.z - reach, maxZ: at.z + reach };
    const walls: Wall[] = world.barriers.query(box).map(({ a, b }) => ({ a, b }));
    for (const h of world.buildings.query(box)) if (h.blocks && !h.part) for (const ring of [h.outer, ...h.holes]) ring.forEach((b, i) => walls.push({ a: ring[(i || ring.length) - 1], b }));
    // Where a street leads through a wall there is a gate, whether the map mentions it or not.
    const { nodes, index } = world.graph;
    const gates: Array<Vec2 & { r: number }> = [];
    for (const e of index.near(at, reach)) {
      if (e.underground) continue;
      const [p, q] = [nodes[e.a], nodes[e.b]];
      for (const { a, b } of walls) {
        if (Math.min(a.x, b.x) > Math.max(p.x, q.x) || Math.max(a.x, b.x) < Math.min(p.x, q.x) || Math.min(a.z, b.z) > Math.max(p.z, q.z) || Math.max(a.z, b.z) < Math.min(p.z, q.z)) continue;
        const t = crossingParam(a, b, p, q);
        if (t !== null) gates.push({ x: lerp(a.x, b.x, t), z: lerp(a.z, b.z, t), r: Math.max(GATE_M, e.width) / 2 + 0.1 });
      }
    }
    for (const w of walls) this.all.push(...(gates.length ? without(w, gates) : [w]));
  }

  /** Do they reach far enough for somebody at `p` who looks that far? */
  covers(p: Vec2, reach: number): boolean {
    return Math.abs(p.x - this.at.x) + reach <= this.reach && Math.abs(p.z - this.at.z) + reach <= this.reach;
  }

  private near(p: Vec2): Wall[] {
    const i = Math.floor(p.x / PATCH_M);
    const j = Math.floor(p.z / PATCH_M);
    const key = i * 65536 + j;
    let list = this.patches.get(key);
    if (!list) {
      const [x0, z0] = [i * PATCH_M - REACH_M, j * PATCH_M - REACH_M];
      const [x1, z1] = [x0 + PATCH_M + 2 * REACH_M, z0 + PATCH_M + 2 * REACH_M];
      list = this.all.filter(({ a, b }) => Math.min(a.x, b.x) < x1 && Math.max(a.x, b.x) > x0 && Math.min(a.z, b.z) < z1 && Math.max(a.z, b.z) > z0);
      this.patches.set(key, list);
    }
    return list;
  }

  /** Metres to the nearest one, if one is near. */
  gap(p: Vec2): number {
    return this.near(p).reduce((least, { a, b }) => Math.min(least, closestOnSegment(p, a, b).d), REACH_M);
  }

  /** Metres of air around it, up to `most`. Less than nothing where a wall is in it: that deep. */
  air(p: Vec2 & Size & { heading: number }, most: number): number {
    const f = forward(p.heading);
    const far = p.long + p.wide + most;
    let least = most;
    for (const { a, b } of this.near(p)) {
      if (Math.min(a.x, b.x) > p.x + far || Math.max(a.x, b.x) < p.x - far || Math.min(a.z, b.z) > p.z + far || Math.max(a.z, b.z) < p.z - far) continue;
      const [ax, az, bx, bz] = [a.x - p.x, a.z - p.z, b.x - p.x, b.z - p.z];
      least = Math.min(least, wallGap(ax * f.x + az * f.z, az * f.x - ax * f.z, bx * f.x + bz * f.z, bz * f.x - bx * f.z, p));
    }
    return least;
  }

  /** Would it stand in a wall, or closer than `air` to one? */
  hits(p: Vec2 & Size & { heading: number }, air: number): boolean {
    const walls = this.near(p);
    if (!walls.length) return false;
    const f = forward(p.heading);
    const r = rightOf(p.heading);
    const l = p.long + air;
    const side = p.wide + air;
    const out = [[l, side], [l, -side], [-l, -side], [-l, side]].map(([a, b]) => ({ x: p.x + f.x * a + r.x * b, z: p.z + f.z * a + r.z * b }));
    const far = l + side;
    return walls.some(({ a, b }) => {
      if (Math.min(a.x, b.x) > p.x + far || Math.max(a.x, b.x) < p.x - far || Math.min(a.z, b.z) > p.z + far || Math.max(a.z, b.z) < p.z - far) return false;
      return gapTo(a, p) < air || out.some((q, i) => segmentsCross(q, out[(i + 1) % 4], a, b));
    });
  }
}

/** From a wall to the outline of a box, negative inside it. Both ends as the box sees them: so far ahead, and so far to its right. */
function wallGap(ax: number, ay: number, bx: number, by: number, { long, wide }: Size): number {
  const dx = bx - ax;
  const dy = by - ay;
  let least = Infinity;
  const look = (t: number) => {
    if (!(t >= 0 && t <= 1)) return;
    const along = Math.abs(ax + dx * t) - long;
    const across = Math.abs(ay + dy * t) - wide;
    least = Math.min(least, along > 0 && across > 0 ? Math.hypot(along, across) : Math.max(along, across));
  };
  // It is closest, or deepest, at one of its ends, next to a corner of the box, or where another side of the box becomes the nearest.
  look(0);
  look(1);
  look(-ax / dx);
  look(-ay / dy);
  for (const sx of [1, -1])
    for (const sy of [1, -1]) {
      look(((sx * long - ax) * dx + (sy * wide - ay) * dy) / (dx * dx + dy * dy));
      look((long - wide + sy * ay - sx * ax) / (sx * dx - sy * dy));
    }
  return least;
}

/** What is left of a wall beside the gates in it. */
function without(w: Wall, gates: ReadonlyArray<Vec2 & { r: number }>): Wall[] {
  const { a, b } = w;
  const len = dist2(a, b);
  if (len < 0.01) return [w];
  const open: Array<[number, number]> = [];
  for (const g of gates) {
    const { t } = closestOnSegment(g, a, b);
    // Seen from the line the wall lies on, not only from its end.
    const along = ((g.x - a.x) * (b.x - a.x) + (g.z - a.z) * (b.z - a.z)) / len;
    const off = dist2(g, { x: a.x + ((b.x - a.x) * along) / len, z: a.z + ((b.z - a.z) * along) / len });
    if (off >= g.r || dist2(g, { x: lerp(a.x, b.x, t), z: lerp(a.z, b.z, t) }) >= g.r) continue;
    const half = Math.sqrt(g.r * g.r - off * off);
    open.push([(along - half) / len, (along + half) / len]);
  }
  if (!open.length) return [w];
  const at = (t: number) => ({ x: lerp(a.x, b.x, t), z: lerp(a.z, b.z, t) });
  const left: Wall[] = [];
  let from = 0;
  for (const [t0, t1] of open.sort((p, q) => p[0] - q[0])) {
    if (t0 > from) left.push({ a: at(from), b: at(t0) });
    from = Math.max(from, t1);
  }
  if (from < 1) left.push({ a: at(from), b: at(1) });
  return left;
}
