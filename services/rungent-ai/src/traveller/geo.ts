/**
 * Geometry for the Traveller.
 *
 * Everything runs in ONE local metre frame per area: +x east, +z south, +y up
 * (three.js axes, so north is -z). Headings are radians clockwise from north,
 * which makes the forward vector (sin h, -cos h).
 *
 * This file is pure maths with no I/O: the server, the tests and the browser
 * all import the same code.
 */

export interface LatLng {
  lat: number;
  lng: number;
}

export interface Vec2 {
  x: number;
  z: number;
}

export interface Vec3 extends Vec2 {
  y: number;
}

export interface BBox {
  minX: number;
  minZ: number;
  maxX: number;
  maxZ: number;
}

const EARTH_R = 6371008.8;
const RAD = Math.PI / 180;
export const TAU = Math.PI * 2;

/** Equirectangular projection around an origin. Under 5 km the error is centimetres. */
export class Frame {
  readonly origin: LatLng;
  private readonly kx: number;
  private readonly kz = RAD * EARTH_R;
  constructor(origin: LatLng) {
    this.origin = origin;
    this.kx = RAD * EARTH_R * Math.cos(origin.lat * RAD);
  }
  toLocal(p: LatLng): Vec2 {
    return { x: (p.lng - this.origin.lng) * this.kx, z: -(p.lat - this.origin.lat) * this.kz };
  }
  toLatLng(v: Vec2): LatLng {
    return { lat: this.origin.lat - v.z / this.kz, lng: this.origin.lng + v.x / this.kx };
  }
}

export const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
export const dist2 = (a: Vec2, b: Vec2) => Math.hypot(a.x - b.x, a.z - b.z);
export const headingOf = (dx: number, dz: number) => Math.atan2(dx, -dz);
export const forward = (h: number): Vec2 => ({ x: Math.sin(h), z: -Math.cos(h) });
/** The walker's right-hand side. */
export const rightOf = (h: number): Vec2 => ({ x: Math.cos(h), z: Math.sin(h) });

/** Smallest signed turn from a to b, in (-pi, pi]. */
export function angleDelta(a: number, b: number): number {
  let d = (b - a) % TAU;
  if (d > Math.PI) d -= TAU;
  if (d <= -Math.PI) d += TAU;
  return d;
}

/** Move `cur` toward `target` by at most `maxStep`. */
export function approach(cur: number, target: number, maxStep: number): number {
  return cur < target ? Math.min(target, cur + maxStep) : Math.max(target, cur - maxStep);
}

/** Seeded RNG (mulberry32): the same seed always replays the same trip. */
export function makeRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function hashString(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

export function bboxOf(pts: readonly Vec2[], pad = 0): BBox {
  let minX = Infinity,
    minZ = Infinity,
    maxX = -Infinity,
    maxZ = -Infinity;
  for (const p of pts) {
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.z < minZ) minZ = p.z;
    if (p.z > maxZ) maxZ = p.z;
  }
  return { minX: minX - pad, minZ: minZ - pad, maxX: maxX + pad, maxZ: maxZ + pad };
}

/** Even-odd test. The ring may or may not repeat its first point. */
export function pointInRing(p: Vec2, ring: readonly Vec2[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i];
    const b = ring[j];
    if (a.z > p.z !== b.z > p.z && p.x < ((b.x - a.x) * (p.z - a.z)) / (b.z - a.z) + a.x) inside = !inside;
  }
  return inside;
}

export interface Polygon {
  outer: Vec2[];
  holes: Vec2[][];
}

export function pointInPolygon(p: Vec2, poly: Polygon): boolean {
  if (!pointInRing(p, poly.outer)) return false;
  for (const h of poly.holes) if (pointInRing(p, h)) return false;
  return true;
}

/** Nobody who leans on a wall holds their phone closer to it than this. */
const LEANS_M = 0.3;

/**
 * A map and a phone rarely agree to half a metre: whoever leans on a wall may be inside
 * the house on the map. This is the nearest spot in front of the wall. `p` itself if it
 * is in the open, and also if the open is farther away than `max` metres.
 */
export function inTheOpen<T extends Vec2>(p: T, houses: readonly Polygon[], max = 4): T | Vec2 {
  const within = (q: Vec2) => houses.some((h) => pointInPolygon(q, h));
  let best: T | Vec2 = p;
  let least = within(p) ? max : LEANS_M;
  for (const h of houses)
    for (const ring of [h.outer, ...h.holes])
      for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const wall = closestOnSegment(p, ring[j], ring[i]);
        if (wall.d >= least) continue;
        const r = rightOf(headingOf(ring[i].x - ring[j].x, ring[i].z - ring[j].z));
        for (const off of [LEANS_M, -LEANS_M]) {
          const q = { x: wall.x + r.x * off, z: wall.z + r.z * off };
          if (!within(q)) [best, least] = [q, wall.d];
        }
      }
  return best;
}

/** Which side of the line p→q the point r lies on. */
function turn(p: Vec2, q: Vec2, r: Vec2): number {
  return (q.x - p.x) * (r.z - p.z) - (q.z - p.z) * (r.x - p.x);
}

export function segmentsCross(a: Vec2, b: Vec2, c: Vec2, d: Vec2): boolean {
  return turn(c, d, a) > 0 !== turn(c, d, b) > 0 && turn(a, b, c) > 0 !== turn(a, b, d) > 0;
}

/** Where along a→b the crossing with c→d lies (0..1), or null. */
export function crossingParam(a: Vec2, b: Vec2, c: Vec2, d: Vec2): number | null {
  const rx = b.x - a.x;
  const rz = b.z - a.z;
  const sx = d.x - c.x;
  const sz = d.z - c.z;
  const den = rx * sz - rz * sx;
  if (Math.abs(den) < 1e-9) return null;
  const t = ((c.x - a.x) * sz - (c.z - a.z) * sx) / den;
  const u = ((c.x - a.x) * rz - (c.z - a.z) * rx) / den;
  return t >= 0 && t <= 1 && u >= 0 && u <= 1 ? t : null;
}

export interface SegmentHit {
  /** 0..1 along the segment */
  t: number;
  x: number;
  z: number;
  d: number;
}

export function closestOnSegment(p: Vec2, a: Vec2, b: Vec2): SegmentHit {
  const dx = b.x - a.x;
  const dz = b.z - a.z;
  const l2 = dx * dx + dz * dz;
  const t = l2 === 0 ? 0 : clamp(((p.x - a.x) * dx + (p.z - a.z) * dz) / l2, 0, 1);
  const x = a.x + dx * t;
  const z = a.z + dz * t;
  return { t, x, z, d: Math.hypot(p.x - x, p.z - z) };
}

export function ringArea(ring: readonly Vec2[]): number {
  let s = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) s += ring[j].x * ring[i].z - ring[i].x * ring[j].z;
  return s / 2;
}

export function ringCentroid(ring: readonly Vec2[]): Vec2 {
  let x = 0;
  let z = 0;
  for (const p of ring) {
    x += p.x;
    z += p.z;
  }
  return { x: x / ring.length, z: z / ring.length };
}

/** Distance from a point to a ring's edge (not its interior). */
export function distToRing(p: Vec2, ring: readonly Vec2[]): number {
  let best = Infinity;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) best = Math.min(best, closestOnSegment(p, ring[j], ring[i]).d);
  return best;
}

/** Uniform-grid spatial index. Cheap to build, and queries stay local. */
export class GridIndex<T> {
  private readonly cells = new Map<number, number[]>();
  private readonly items: T[] = [];
  private readonly boxes: BBox[] = [];
  private readonly stamp: number[] = [];
  private tick = 0;
  private readonly cell: number;
  constructor(cell = 25) {
    this.cell = cell;
  }

  private key(ix: number, iz: number) {
    return (ix + 32768) * 65536 + (iz + 32768);
  }

  insert(item: T, box: BBox) {
    const id = this.items.push(item) - 1;
    this.boxes.push(box);
    this.stamp.push(0);
    const c = this.cell;
    for (let ix = Math.floor(box.minX / c); ix <= Math.floor(box.maxX / c); ix++)
      for (let iz = Math.floor(box.minZ / c); iz <= Math.floor(box.maxZ / c); iz++) {
        const k = this.key(ix, iz);
        const list = this.cells.get(k);
        if (list) list.push(id);
        else this.cells.set(k, [id]);
      }
  }

  query(box: BBox): T[] {
    const out: T[] = [];
    const c = this.cell;
    const tick = ++this.tick;
    for (let ix = Math.floor(box.minX / c); ix <= Math.floor(box.maxX / c); ix++)
      for (let iz = Math.floor(box.minZ / c); iz <= Math.floor(box.maxZ / c); iz++) {
        const list = this.cells.get(this.key(ix, iz));
        if (!list) continue;
        for (const id of list) {
          if (this.stamp[id] === tick) continue;
          this.stamp[id] = tick;
          const b = this.boxes[id];
          if (b.minX <= box.maxX && b.maxX >= box.minX && b.minZ <= box.maxZ && b.maxZ >= box.minZ) out.push(this.items[id]);
        }
      }
    return out;
  }

  near(p: Vec2, r: number): T[] {
    return this.query({ minX: p.x - r, minZ: p.z - r, maxX: p.x + r, maxZ: p.z + r });
  }
}

/** A polyline with heights, addressed by distance walked along it. */
export class Path {
  readonly pts: readonly Vec3[];
  readonly cum: number[];
  readonly length: number;
  constructor(pts: readonly Vec3[]) {
    this.pts = pts;
    this.cum = [0];
    for (let i = 1; i < pts.length; i++) this.cum.push(this.cum[i - 1] + dist2(pts[i - 1], pts[i]));
    this.length = this.cum[this.cum.length - 1] ?? 0;
  }

  /** Index of the segment containing s. */
  segment(s: number): number {
    const c = this.cum;
    let lo = 0;
    let hi = c.length - 2;
    if (hi < 0) return 0;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (c[mid] <= s) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  }

  at(s: number): Vec3 & { heading: number; grade: number } {
    const { pts, cum } = this;
    if (pts.length === 0) return { x: 0, y: 0, z: 0, heading: 0, grade: 0 };
    if (pts.length === 1) return { ...pts[0], heading: 0, grade: 0 };
    const cs = clamp(s, 0, this.length);
    const i = this.segment(cs);
    const a = pts[i];
    const b = pts[i + 1];
    const len = cum[i + 1] - cum[i] || 1e-6;
    const t = (cs - cum[i]) / len;
    return {
      x: lerp(a.x, b.x, t),
      y: lerp(a.y, b.y, t),
      z: lerp(a.z, b.z, t),
      heading: headingOf(b.x - a.x, b.z - a.z),
      grade: (b.y - a.y) / len,
    };
  }

  /** Closest point on the path, optionally only near a known position. */
  project(p: Vec2, from = 0, to = this.length): { s: number; d: number } {
    let best = { s: from, d: Infinity };
    const i0 = this.segment(clamp(from, 0, this.length));
    const i1 = this.segment(clamp(to, 0, this.length));
    for (let i = i0; i <= i1 && i + 1 < this.pts.length; i++) {
      const h = closestOnSegment(p, this.pts[i], this.pts[i + 1]);
      if (h.d < best.d) best = { s: this.cum[i] + h.t * (this.cum[i + 1] - this.cum[i]), d: h.d };
    }
    return best;
  }
}
