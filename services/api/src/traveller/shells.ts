/**
 * Which of the mapped house shapes to draw. The map often has a whole house and
 * pieces of the same house with the same walls. Drawn as they are, two walls
 * fight for every pixel and the front of the house flickers.
 */
import { pointInRing, ringArea, type Building, type Polygon, type Steps, type Vec2 } from "@rundown/rungent-ai/traveller";

export interface Shell extends Polygon {
  b: Building;
}

/** Two walls closer than this are the same wall, m. */
const SAME = 0.05;
/** How far the front one is moved out, m. */
const PROUD = 0.04;
const CELL = 40;

interface Wall {
  a: Vec2;
  /** along the wall, with the house on its left or right for all walls alike */
  ux: number;
  uz: number;
  len: number;
}

interface Item extends Shell {
  low: number;
  /** top of its walls, and of its roof */
  eaves: number;
  top: number;
  area: number;
  walls: Wall[];
  rank: number;
}

/** `base` says how high the foot of a house stands. */
export function* shells(all: readonly Building[], base: (b: Building) => number): Steps<Shell[]> {
  const items = all
    .filter((b) => !b.hasParts && b.height > 0.5)
    .map((b): Item => {
      const y = base(b);
      const walls = [...wallsOf(b.outer, 1), ...b.holes.flatMap((h) => wallsOf(h, -1))];
      return { b, outer: b.outer, holes: b.holes, low: y + b.minH, eaves: y + b.height - b.roofH, top: y + b.height, area: Math.abs(ringArea(b.outer)), walls, rank: 0 };
    });
  const hidden = new Set<Item>();
  yield;
  const touching = neighbours(items);
  yield;
  for (const [p, others] of touching) if (others.some((q) => !hidden.has(q) && within(p, q))) hidden.add(p);

  // The taller wall goes in front, so that it is one front from the street to its roof; of two equal ones the smaller piece.
  const drawn = items.filter((i) => !hidden.has(i));
  for (const i of [...drawn].sort((p, q) => p.eaves - q.eaves || q.area - p.area)) {
    const behind = touching.get(i)!.filter((o) => !hidden.has(o) && (o.eaves < i.eaves || (o.eaves === i.eaves && (o.area > i.area || (o.area === i.area && items.indexOf(o) < items.indexOf(i))))));
    for (const o of behind) if (o.rank >= i.rank && share(i, o)) i.rank = Math.min(4, o.rank + 1);
  }
  return drawn.map((i) => (i.rank ? { b: i.b, outer: grow(i.outer, i.rank * PROUD), holes: i.holes.map((h) => grow(h, -i.rank * PROUD)) } : { b: i.b, outer: i.outer, holes: i.holes }));
}

function neighbours(items: Item[]): Map<Item, Item[]> {
  const cells = new Map<string, Item[]>();
  for (const i of items) {
    const { minX, maxX, minZ, maxZ } = i.b.box;
    for (let x = Math.floor(minX / CELL); x <= Math.floor(maxX / CELL); x++)
      for (let z = Math.floor(minZ / CELL); z <= Math.floor(maxZ / CELL); z++) {
        const k = `${x}:${z}`;
        const l = cells.get(k);
        if (l) l.push(i);
        else cells.set(k, [i]);
      }
  }
  const out = new Map<Item, Item[]>(items.map((i) => [i, []]));
  for (const l of cells.values())
    for (const i of l)
      for (const o of l) {
        const [a, b] = [i.b.box, o.b.box];
        if (i !== o && a.minX < b.maxX + SAME && b.minX < a.maxX + SAME && a.minZ < b.maxZ + SAME && b.minZ < a.maxZ + SAME && !out.get(i)!.includes(o)) out.get(i)!.push(o);
      }
  return out;
}

function wallsOf(ring: readonly Vec2[], solid: 1 | -1): Wall[] {
  const turn = ringArea(ring) * solid > 0 ? 1 : -1;
  return ring.flatMap((p, i) => {
    const q = ring[(i + 1) % ring.length];
    const len = Math.hypot(q.x - p.x, q.z - p.z);
    if (len < 0.05) return [];
    const [a, b] = turn > 0 ? [p, q] : [q, p];
    return [{ a, ux: (b.x - a.x) / len, uz: (b.z - a.z) / len, len }];
  });
}

/** How far a point is from the walls of a house. */
function offWall(p: Vec2, walls: readonly Wall[]): number {
  let best = Infinity;
  for (const w of walls) {
    const t = Math.max(0, Math.min(w.len, (p.x - w.a.x) * w.ux + (p.z - w.a.z) * w.uz));
    best = Math.min(best, Math.hypot(p.x - w.a.x - w.ux * t, p.z - w.a.z - w.uz * t));
  }
  return best;
}

/** Can nobody see p, because q stands all around it? */
function within(p: Item, q: Item): boolean {
  if (p.low < q.low - 0.05 || p.eaves > q.eaves + 0.05 || p.top > q.eaves + (q.top - q.eaves) * 0.6 + 0.05 || p.area > q.area * 1.01) return false;
  const { outer } = p;
  return outer.every((a, i) => {
    const b = outer[(i + 1) % outer.length];
    return [a, { x: (a.x + b.x) / 2, z: (a.z + b.z) / 2 }].every((v) => offWall(v, q.walls) < SAME || (pointInRing(v, q.outer) && !q.holes.some((h) => pointInRing(v, h))));
  });
}

/** How far the spot `d` along wall f is from the line of wall e. */
const off = (e: Wall, f: Wall, d: number) => Math.abs((f.a.x + f.ux * d - e.a.x) * e.uz - (f.a.z + f.uz * d - e.a.z) * e.ux);

/** Do two houses have a piece of wall in the same place, looking the same way? */
function share(p: Item, q: Item): boolean {
  if (Math.min(p.eaves, q.eaves) - Math.max(p.low, q.low) < 0.3) return false;
  return p.walls.some((e) =>
    q.walls.some((f) => {
      if (e.ux * f.ux + e.uz * f.uz < 0.98) return false;
      if (off(e, f, 0) > SAME || off(e, f, f.len) > SAME) return false;
      const t = (f.a.x - e.a.x) * e.ux + (f.a.z - e.a.z) * e.uz;
      return Math.min(e.len, t + f.len) - Math.max(0, t) > 0.3;
    }),
  );
}

/** Move every wall of a ring outwards by d. */
function grow(ring: readonly Vec2[], d: number): Vec2[] {
  const turn = ringArea(ring) > 0 ? 1 : -1;
  const n = ring.length;
  const normal = (from: number, step: 1 | -1): Vec2 | null => {
    for (let k = 1; k < n; k++) {
      const p = ring[from];
      const q = ring[(from + step * k + n * k) % n];
      const len = Math.hypot(q.x - p.x, q.z - p.z);
      if (len > 0.01) return { x: ((q.z - p.z) / len) * turn * step, z: (-(q.x - p.x) / len) * turn * step };
    }
    return null;
  };
  return ring.map((p, i) => {
    const a = normal(i, -1);
    const b = normal(i, 1);
    if (!a || !b) return p;
    const k = d / Math.max(0.5, 1 + a.x * b.x + a.z * b.z);
    return { x: p.x + (a.x + b.x) * k, z: p.z + (a.z + b.z) * k };
  });
}
