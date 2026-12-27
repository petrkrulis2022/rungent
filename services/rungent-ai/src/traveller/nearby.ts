/**
 * Finding a way over a few metres of free ground, as anybody does without
 * thinking: round the end of a wall, between two vans, past the corner of a
 * house. Streets play no part here, only what stands where.
 */
import { bboxOf, clamp, closestOnSegment, dist2, lerp, type BBox, type Polygon, type Vec2, type Vec3 } from "./geo.js";
import { covered, type Obstacle } from "./moves.js";
import { groundAt, onDeck, type World } from "./world.js";

const CELL = 0.4;
/** Half a body and a hand's width. */
const BODY = 0.3;
/** Steeper than this and it is a wall, a drop or a bank nobody walks down: metres of height per metre. */
const STEEP = 0.4;

export interface Nearby {
  /** Things standing here today that the map does not know. */
  things: Array<Pick<Obstacle, "x" | "z" | "heading" | "width" | "depth">>;
  /** On a bridge there is nothing beside the deck. */
  bridge: boolean;
  /** Longer than this is not a way round but another way. */
  maxM: number;
}

export function wayAcross(w: World, from: Vec3, to: Vec3, { things, bridge, maxM }: Nearby): Vec3[] | null {
  const apart = dist2(from, to);
  if (apart > 24 || Math.abs(to.y - from.y) > STEEP * Math.max(1, apart)) return null;
  const pad = clamp((maxM - apart) / 2, 2, 10);
  const box: BBox = { minX: Math.min(from.x, to.x) - pad, minZ: Math.min(from.z, to.z) - pad, maxX: Math.max(from.x, to.x) + pad, maxZ: Math.max(from.z, to.z) + pad };
  const cols = Math.ceil((box.maxX - box.minX) / CELL) + 1;
  const rows = Math.ceil((box.maxZ - box.minZ) / CELL) + 1;
  const n = cols * rows;
  const at = (i: number): Vec2 => ({ x: box.minX + (i % cols) * CELL, z: box.minZ + Math.floor(i / cols) * CELL });
  const cellOf = (p: Vec2) => Math.round((p.z - box.minZ) / CELL) * cols + Math.round((p.x - box.minX) / CELL);

  // Draw everything that stands here into the grid once: 1 = too close to it for a body, 2 = inside it.
  const taken = new Uint8Array(n);
  const paint = (b: BBox, test: (p: Vec2) => number) => {
    const c1 = Math.min(cols - 1, Math.ceil((b.maxX - box.minX) / CELL));
    const r1 = Math.min(rows - 1, Math.ceil((b.maxZ - box.minZ) / CELL));
    for (let r = Math.max(0, Math.floor((b.minZ - box.minZ) / CELL)); r <= r1; r++)
      for (let c = Math.max(0, Math.floor((b.minX - box.minX) / CELL)); c <= c1; c++) {
        const i = r * cols + c;
        if (taken[i] < 2) taken[i] = Math.max(taken[i], test(at(i)));
      }
  };
  /** Row by row, because rivers come with thousands of corners. */
  const fill = (shape: Polygon) => {
    const rings = [shape.outer, ...shape.holes];
    for (let r = 0; r < rows; r++) {
      const z = box.minZ + r * CELL;
      const xs: number[] = [];
      for (const ring of rings)
        for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
          const a = ring[j];
          const b = ring[i];
          if (a.z > z !== b.z > z) xs.push(a.x + ((z - a.z) / (b.z - a.z)) * (b.x - a.x));
        }
      xs.sort((a, b) => a - b);
      for (let k = 0; k + 1 < xs.length; k += 2) {
        const c0 = Math.max(0, Math.ceil((xs[k] - box.minX) / CELL));
        const c1 = Math.min(cols - 1, Math.floor((xs[k + 1] - box.minX) / CELL));
        if (c0 <= c1) taken.fill(2, r * cols + c0, r * cols + c1 + 1);
      }
    }
  };
  const wall = (a: Vec2, b: Vec2) => paint(bboxOf([a, b], BODY), (p) => (closestOnSegment(p, a, b).d < BODY ? 1 : 0));
  for (const h of w.buildings.query(box)) {
    if (h.part || !h.blocks) continue;
    fill(h);
    for (const ring of [h.outer, ...h.holes]) for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) wall(ring[j], ring[i]);
  }
  for (const b of w.barriers.query(box)) wall(b.a, b.b);
  for (const f of w.solid.query(box)) paint(bboxOf([f], f.r + BODY), (p) => (dist2(p, f) < f.r + BODY ? 1 : 0));
  for (const o of things) paint(bboxOf([o], Math.hypot(o.width, o.depth) / 2 + BODY), (p) => (covered(o, p, p, 0) ? 2 : covered(o, p, p, BODY) ? 1 : 0));
  const level = (p: Vec2) => (bridge ? lerp(from.y, to.y, closestOnSegment(p, from, to).t) : groundAt(w, p));
  if (bridge) paint(box, (p) => (onDeck(w, p, level(p)) ? 0 : 2));
  else w.map.water.forEach(fill);

  // Where he stands and where he wants to go may be closer to a wall than a planned way should be.
  const near = (p: Vec2) => Math.min(dist2(p, from), dist2(p, to)) < 0.7;
  const free = (i: number): boolean => taken[i] === 0 || (taken[i] === 1 && near(at(i)));
  const ys = new Float32Array(n).fill(NaN);
  const yOf = (i: number) => (Number.isNaN(ys[i]) ? (ys[i] = level(at(i))) : ys[i]);

  const start = cellOf(from);
  const goal = cellOf(to);
  if (!free(start) || !free(goal)) return null;
  const cost = new Float32Array(n).fill(Infinity);
  const prev = new Int32Array(n).fill(-1);
  const done = new Uint8Array(n);
  const heap: Array<[f: number, i: number]> = [[0, start]];
  cost[start] = 0;
  while (heap.length) {
    const [, i] = pop(heap);
    if (done[i]) continue;
    done[i] = 1;
    if (i === goal) break;
    const c = i % cols;
    const r = Math.floor(i / cols);
    for (let dz = -1; dz <= 1; dz++)
      for (let dx = -1; dx <= 1; dx++) {
        if ((!dx && !dz) || c + dx < 0 || r + dz < 0 || c + dx >= cols || r + dz >= rows) continue;
        const j = i + dz * cols + dx;
        if (done[j] || !free(j) || (dx && dz && (!free(i + dx) || !free(i + dz * cols))) || Math.abs(yOf(j) - yOf(i)) > STEEP * CELL * (dx && dz ? Math.SQRT2 : 1)) continue;
        const g = cost[i] + CELL * (dx && dz ? Math.SQRT2 : 1);
        if (g >= cost[j] || g > maxM) continue;
        cost[j] = g;
        prev[j] = i;
        push(heap, [g + dist2(at(j), to), j]);
      }
  }
  if (!done[goal]) return null;

  const cells: Vec2[] = [];
  for (let i = goal; i !== -1; i = prev[i]) cells.push(at(i));
  cells.reverse();
  cells[0] = from;
  cells[cells.length - 1] = to;
  // Pull the string tight: from each point go straight to the furthest one that can be reached.
  const straight = (a: Vec2, b: Vec2) => {
    const k = Math.ceil(dist2(a, b) / 0.2);
    let last = cellOf(a);
    for (let j = 1; j <= k; j++) {
      const i = cellOf({ x: lerp(a.x, b.x, j / k), z: lerp(a.z, b.z, j / k) });
      if (i === last) continue;
      if (!free(i) || Math.abs(yOf(i) - yOf(last)) > STEEP * dist2(at(i), at(last))) return false;
      last = i;
    }
    return true;
  };
  const out: Vec2[] = [from];
  for (let i = 0; i < cells.length - 1; ) {
    let j = cells.length - 1;
    while (j > i + 1 && !straight(cells[i], cells[j])) j--;
    out.push(cells[j]);
    i = j;
  }
  return onGround(out, from, to, level);
}

/** Feet on the ground all the way, and at both ends exactly as high as the lines he comes from and goes to. */
function onGround(way: Vec2[], from: Vec3, to: Vec3, height: (p: Vec2) => number): Vec3[] {
  const total = way.reduce((sum, p, i) => (i ? sum + dist2(way[i - 1], p) : 0), 0) || 1;
  const off0 = from.y - height(from);
  const off1 = to.y - height(to);
  const out: Vec3[] = [{ x: from.x, y: from.y, z: from.z }];
  let s = 0;
  for (let i = 1; i < way.length; i++) {
    const len = dist2(way[i - 1], way[i]);
    const parts = Math.max(1, Math.ceil(len / 1.2));
    for (let k = 1; k <= parts; k++) {
      const p = { x: lerp(way[i - 1].x, way[i].x, k / parts), z: lerp(way[i - 1].z, way[i].z, k / parts) };
      out.push({ ...p, y: height(p) + lerp(off0, off1, (s + (len * k) / parts) / total) });
    }
    s += len;
  }
  return out;
}

function push(h: Array<[number, number]>, v: [number, number]) {
  let i = h.push(v) - 1;
  while (i > 0) {
    const p = (i - 1) >> 1;
    if (h[p][0] <= h[i][0]) break;
    [h[p], h[i]] = [h[i], h[p]];
    i = p;
  }
}

function pop(h: Array<[number, number]>): [number, number] {
  const top = h[0];
  const last = h.pop()!;
  if (h.length) {
    h[0] = last;
    for (let i = 0; ; ) {
      const l = 2 * i + 1;
      let m = i;
      if (l < h.length && h[l][0] < h[m][0]) m = l;
      if (l + 1 < h.length && h[l + 1][0] < h[m][0]) m = l + 1;
      if (m === i) break;
      [h[m], h[i]] = [h[i], h[m]];
      i = m;
    }
  }
  return top;
}
