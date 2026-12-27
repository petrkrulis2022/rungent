/**
 * The houses of the open map: outlines, heights and roofs are real, the windows
 * and shopfronts are invented by the shader to fit each wall. Streets that run
 * through a house get a real opening and a vaulted passage behind it.
 */
import * as THREE from "three";
import { finish, type Scene, type Steps } from "@rundown/traveller";
import { seeded } from "./human";
import { inRing } from "./surface";

type P2 = [number, number];
type B = Scene["buildings"][number];

const PLASTER = ["#dccba8", "#e2d5b9", "#cfb894", "#c9a98a", "#d6baa3", "#bdbba9", "#c5cab9", "#dac5b6", "#c1b096", "#e5decd", "#c9a47e", "#aeaca2", "#d8cfba", "#cbb7a0", "#b7c0bb"];
const STONE = ["#a99c86", "#a19582", "#b0a48f", "#968b79"];
const TILES = ["#8f5442", "#874e3e", "#99604a", "#7d4a3d", "#915b4a", "#86564a", "#9a5b46"];
const CHUNK = 288;

/** A growing pile of triangles for one part of town and one material. */
class Pile {
  readonly pos: number[] = [];
  readonly nor: number[] = [];
  readonly uv: number[] = [];
  readonly col: number[] = [];
  readonly wall: number[] = [];
  vertex(x: number, y: number, z: number, n: readonly [number, number, number], u: number, v: number, c: THREE.Color, w?: readonly [number, number, number, number]) {
    this.pos.push(x, y, z);
    this.nor.push(n[0], n[1], n[2]);
    this.uv.push(u, v);
    this.col.push(c.r, c.g, c.b);
    if (w) this.wall.push(...w);
  }
  geometry(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute("normal", new THREE.Float32BufferAttribute(this.nor, 3));
    g.setAttribute("uv", new THREE.Float32BufferAttribute(this.uv, 2));
    g.setAttribute("color", new THREE.Float32BufferAttribute(this.col, 3));
    if (this.wall.length) g.setAttribute("aW", new THREE.Float32BufferAttribute(this.wall, 4));
    g.computeBoundingSphere();
    return g;
  }
}

const area2 = (r: P2[]) => r.reduce((s, p, i) => s + p[0] * r[(i + 1) % r.length][1] - r[(i + 1) % r.length][0] * p[1], 0) / 2;
const toRing = (o: number[], outer: boolean): P2[] => {
  const r: P2[] = [];
  for (let i = 0; i < o.length; i += 2) {
    const last = r[r.length - 1];
    if (last && Math.hypot(last[0] - o[i], last[1] - o[i + 1]) < 0.05) continue;
    r.push([o[i], o[i + 1]]);
  }
  if (r.length > 1 && Math.hypot(r[0][0] - r[r.length - 1][0], r[0][1] - r[r.length - 1][1]) < 0.05) r.pop();
  return area2(r) > 0 === outer ? r : r.reverse();
};

/** Fewer corners: roofs do not follow every bay window. */
function simplify(r: P2[], tol: number): P2[] {
  let out = r;
  for (let pass = 0; pass < 3 && out.length > 4; pass++) {
    out = out.filter((p, i) => {
      if (out.length <= 4) return true;
      const a = out[(i - 1 + out.length) % out.length];
      const b = out[(i + 1) % out.length];
      const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
      const d = Math.abs((p[0] - a[0]) * (b[1] - a[1]) - (p[1] - a[1]) * (b[0] - a[0])) / l;
      return d > tol || i % 2 === pass % 2;
    });
  }
  return out;
}

const cross = (a: P2, b: P2, c: P2, d: P2) => {
  const o = (p: P2, q: P2, r: P2) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  return o(a, b, c) * o(a, b, d) < 0 && o(c, d, a) * o(c, d, b) < 0;
};

/** Move every edge inwards by d; null when the shape would fold over itself. */
function inset(rings: P2[][], d: number): P2[][] | null {
  const out: P2[][] = [];
  for (const r of rings) {
    const n = r.length;
    const q: P2[] = [];
    for (let i = 0; i < n; i++) {
      const a = r[(i - 1 + n) % n];
      const b = r[i];
      const c = r[(i + 1) % n];
      const l1 = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
      const l2 = Math.hypot(c[0] - b[0], c[1] - b[1]) || 1;
      // Solid is on the side opposite to (dz, -dx).
      const n1: P2 = [-(b[1] - a[1]) / l1, (b[0] - a[0]) / l1];
      const n2: P2 = [-(c[1] - b[1]) / l2, (c[0] - b[0]) / l2];
      const k = 1 + n1[0] * n2[0] + n1[1] * n2[1];
      if (k < 0.25) return null;
      q.push([b[0] + ((n1[0] + n2[0]) * d) / k, b[1] + ((n1[1] + n2[1]) * d) / k]);
    }
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      if ((q[j][0] - q[i][0]) * (r[j][0] - r[i][0]) + (q[j][1] - q[i][1]) * (r[j][1] - r[i][1]) <= 0.01) return null;
    }
    out.push(q);
  }
  const edges = out.flatMap((r) => r.map((p, i) => [p, r[(i + 1) % r.length]] as const));
  if (edges.length > 220) return null;
  for (let i = 0; i < edges.length; i++) for (let j = i + 2; j < edges.length; j++) if (cross(edges[i][0], edges[i][1], edges[j][0], edges[j][1])) return null;
  return out;
}

/** Corners that have run into each other become one. */
function tidy(r: P2[], near: number): P2[] {
  const out: P2[] = [];
  for (const p of r) {
    const l = out[out.length - 1];
    if (l && Math.hypot(l[0] - p[0], l[1] - p[1]) < near) out[out.length - 1] = [(l[0] + p[0]) / 2, (l[1] + p[1]) / 2];
    else out.push([p[0], p[1]]);
  }
  if (out.length > 1 && Math.hypot(out[0][0] - out[out.length - 1][0], out[0][1] - out[out.length - 1][1]) < near) out.pop();
  // A corner on a straight line, or a spike, is no corner.
  return out.filter((p, i) => {
    const a = out[(i - 1 + out.length) % out.length];
    const b = out[(i + 1) % out.length];
    const l = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (l < near) return false;
    return Math.abs((p[0] - a[0]) * (b[1] - a[1]) - (p[1] - a[1]) * (b[0] - a[0])) / l > 0.04;
  });
}

interface Opening {
  u: number;
  half: number;
  v: number;
  h: number;
}

/** A wall seen from above, for keeping the camera out of houses. */
interface Blocker {
  ax: number;
  az: number;
  bx: number;
  bz: number;
  top: number;
  open: Opening[];
  base: number;
}

export class Houses {
  readonly group = new THREE.Group();
  /** Only depth: hides what stands behind a house when a photo is the backdrop. */
  readonly walls: THREE.Mesh[] = [];
  private readonly piles = new Map<string, Pile>();
  private readonly blockers = new Map<number, Blocker[]>();
  private readonly footprints = new Map<number, B[]>();
  private readonly arches = new Map<number, Scene["ways"]>();

  /** Where they stand, all together. */
  readonly bounds = { x0: Infinity, z0: Infinity, x1: -Infinity, z1: -Infinity };

  constructor(scene?: Scene) {
    if (scene) finish(this.raise(scene));
  }

  /** Builds them a few at a time. What stands in the next piece of town is not ours. */
  *raise(scene: Scene): Steps<void> {
    for (const b of scene.buildings) {
      if (b.n || b.min > 3) continue;
      let x0 = Infinity;
      let z0 = Infinity;
      let x1 = -Infinity;
      let z1 = -Infinity;
      for (let i = 0; i < b.o.length; i += 2) {
        x0 = Math.min(x0, b.o[i]);
        x1 = Math.max(x1, b.o[i]);
        z0 = Math.min(z0, b.o[i + 1]);
        z1 = Math.max(z1, b.o[i + 1]);
      }
      for (let i = Math.floor(x0 / 32); i <= Math.floor(x1 / 32); i++) for (let j = Math.floor(z0 / 32); j <= Math.floor(z1 / 32); j++) push(this.footprints, i * 100003 + j, b);
    }
    const passages = scene.ways.filter((w) => w.t && !w.b);
    const passCells = this.arches;
    for (const w of passages) {
      const [ax, , az, bx, , bz] = w.p;
      for (let i = Math.floor((Math.min(ax, bx) - 2) / 64); i <= Math.floor((Math.max(ax, bx) + 2) / 64); i++) for (let j = Math.floor((Math.min(az, bz) - 2) / 64); j <= Math.floor((Math.max(az, bz) + 2) / 64); j++) push(passCells, i * 100003 + j, w);
    }
    for (const [i, b] of scene.buildings.entries()) {
      if (i % 6 === 5) yield;
      if (!b.n) this.house(b, i, passCells);
    }
    yield;
    for (const w of passages) this.tunnel(w);
    const facade = (plaster ??= facadeMaterial());
    const roof = (tiles ??= roofMaterial());
    for (const [key, p] of this.piles) {
      yield;
      const wall = key.startsWith("w");
      const m = new THREE.Mesh(p.geometry(), wall ? facade : roof);
      m.castShadow = m.receiveShadow = true;
      m.name = wall ? "walls" : "roofs";
      if (wall) this.walls.push(m);
      this.group.add(m);
    }
    this.piles.clear();
  }

  private pile(kind: "w" | "r", x: number, z: number): Pile {
    const key = `${kind}${Math.floor(x / CHUNK)},${Math.floor(z / CHUNK)}`;
    let p = this.piles.get(key);
    if (!p) this.piles.set(key, (p = new Pile()));
    return p;
  }

  private house(b: B, index: number, passCells: Map<number, Scene["ways"]>) {
    const outer = toRing(b.o, true);
    if (outer.length < 3) return;
    const holes = (b.holes ?? []).map((h) => toRing(h, false)).filter((h) => h.length >= 3);
    const seed = (index * 7.31 + outer[0][0] * 0.37) % 97;
    const r = seeded(index + 3);
    const size = Math.abs(area2(outer));
    // Slim and tall, or high up on something: a tower, whatever the map calls it.
    const stony = b.s === "stone" || (!b.s && (b.min > 6 || (b.h > 24 && b.h > 3.2 * Math.sqrt(size))));
    const small = b.h < 3.3 || size < 14;
    const style = b.s === "glass" ? 3 : stony ? 1 : small || b.s === "plain" ? 2 : 0;
    const colour = new THREE.Color(cssColour(b.c) ?? (stony ? STONE : PLASTER)[Math.floor(r() * (stony ? STONE : PLASTER).length)]);
    colour.multiplyScalar(0.94 + r() * 0.12);
    const guess = b.roof === "unknown";
    const rise = guess ? 0 : Math.min(b.rh || 0, Math.max(0, b.h - b.min - 1));
    const eaves = b.y + b.h - rise;
    const base = b.min > 0.5 ? b.y + b.min : b.y - 2.5;
    const cx = outer.reduce((s, p) => s + p[0], 0) / outer.length;
    const cz = outer.reduce((s, p) => s + p[1], 0) / outer.length;
    const wall = this.pile("w", cx, cz);
    for (const [x, z] of outer) {
      const q = this.bounds;
      [q.x0, q.z0, q.x1, q.z1] = [Math.min(q.x0, x), Math.min(q.z0, z), Math.max(q.x1, x), Math.max(q.z1, z)];
    }
    for (const ring of [outer, ...holes])
      ring.forEach((p, i) => {
        const q = ring[(i + 1) % ring.length];
        this.wall(wall, p, q, b, base, eaves, colour, seed + i * 0.13, style, passCells);
      });

    const tint = new THREE.Color(cssColour(b.rc) ?? (b.roof === "flat" || (guess && (size > 5200 || small)) ? ["#7c7771", "#86817a", "#6f6c69"][Math.floor(r() * 3)] : b.roof === "onion" || b.roof === "dome" ? "#6f8f80" : r() < 0.13 ? "#5b5d60" : TILES[Math.floor(r() * TILES.length)]));
    tint.multiplyScalar(0.92 + r() * 0.16);
    const roof = this.pile("r", cx, cz);
    const rings = [simplify(outer, 0.35), ...holes.map((h) => simplify(h, 0.35))];
    const kind = guess ? (size > 5200 || small ? "flat" : "tiled") : b.roof;
    if (kind === "pyramidal") this.spire(roof, outer, eaves, rise || 6, [[1, 0], [0, 1]], tint);
    else if (kind === "dome") this.spire(roof, outer, eaves, rise || 5, Array.from({ length: 9 }, (_, i): [number, number] => [Math.cos((i / 8) * Math.PI * 0.5), Math.sin((i / 8) * Math.PI * 0.5)]), tint);
    else if (kind === "onion") this.spire(roof, outer, eaves, rise || 6, [[1, 0], [1.13, 0.07], [1.17, 0.17], [1.05, 0.3], [0.74, 0.44], [0.42, 0.55], [0.24, 0.64], [0.2, 0.7], [0.1, 0.84], [0, 1]], tint);
    else if ((kind === "gabled" || kind === "skillion" || kind === "round") && !holes.length && rings[0].length <= 10) this.pitched(roof, wall, rings[0], eaves, rise || 3, kind, tint, colour, seed);
    else if (kind === "flat" || kind === "skillion") this.cap(roof, [outer, ...holes], eaves, tint);
    else this.tiled(roof, rings, [outer, ...holes], eaves, rise, kind, tint);
  }

  private wall(pile: Pile, p: P2, q: P2, b: B, base: number, eaves: number, c: THREE.Color, seed: number, style: number, passCells: Map<number, Scene["ways"]>) {
    const dx = q[0] - p[0];
    const dz = q[1] - p[1];
    const len = Math.hypot(dx, dz);
    if (len < 0.04) return;
    const n: [number, number, number] = [dz / len, 0, -dx / len];
    const H = eaves - b.y;
    const w: [number, number, number, number] = [len, H, seed, style];
    const v0 = base - b.y;
    const quad = (u0: number, u1: number, va0: number, va1: number, vb0: number, vb1: number) => {
      const at = (u: number, v: number) => pile.vertex(p[0] + (dx * u) / len, b.y + v, p[1] + (dz * u) / len, n, u, v, c, w);
      at(u0, va0);
      at(u1, vb1);
      at(u1, vb0);
      at(u0, va0);
      at(u0, va1);
      at(u1, vb1);
    };
    const open: Opening[] = [];
    if (b.min < 3) {
      const seen = new Set<Scene["ways"][number]>();
      for (const [x, z] of [p, q, [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2] as P2])
        for (const way of passCells.get(Math.floor(x / 64) * 100003 + Math.floor(z / 64)) ?? []) {
          if (seen.has(way)) continue;
          seen.add(way);
          const [ax, ay, az, bx, by, bz] = way.p;
          const den = dx * (bz - az) - dz * (bx - ax);
          if (Math.abs(den) < 1e-6) continue;
          const s = ((ax - p[0]) * (bz - az) - (az - p[1]) * (bx - ax)) / den;
          const t = ((ax - p[0]) * dz - (az - p[1]) * dx) / den;
          if (s < 0 || s > 1 || t < -0.02 || t > 1.02) continue;
          const slant = Math.max(0.45, Math.abs(den) / (len * Math.hypot(bx - ax, bz - az)));
          const half = Math.min(2.3, Math.max(0.9, way.w / 2 + 0.25)) / slant;
          const v = ay + (by - ay) * t - b.y;
          open.push({ u: s * len, half: Math.min(half, Math.max(s, 1 - s) * len), v, h: Math.min(3.5, Math.max(2.3, H - v - 0.4)) });
        }
    }
    const block: Blocker = { ax: p[0], az: p[1], bx: q[0], bz: q[1], top: eaves, base: b.y, open };
    if (b.min < 3) for (let i = Math.floor(Math.min(p[0], q[0]) / 16); i <= Math.floor(Math.max(p[0], q[0]) / 16); i++) for (let j = Math.floor(Math.min(p[1], q[1]) / 16); j <= Math.floor(Math.max(p[1], q[1]) / 16); j++) push(this.blockers, i * 100003 + j, block);
    if (!open.length) return quad(0, len, v0, H, v0, H);

    // Two paths through the same gate share one arch.
    open.sort((a, d) => a.u - d.u);
    for (let i = 0; i + 1 < open.length; ) {
      const a = open[i];
      const d = open[i + 1];
      const l = Math.min(a.u - a.half, d.u - d.half);
      const e = Math.max(a.u + a.half, d.u + d.half);
      const half = (e - l) / 2;
      if (d.u - a.u > a.half + d.half + 0.5 || half > 3.1) {
        // Side by side there is a pillar between them.
        const between = (a.u + a.half + d.u - d.half) / 2;
        const right = Math.min(a.u + a.half, between - 0.2);
        const left = Math.max(d.u - d.half, between + 0.2);
        const from = a.u - a.half;
        const to = d.u + d.half;
        if (right - from > 1 && to - left > 1) {
          open[i] = { ...a, u: (from + right) / 2, half: (right - from) / 2 };
          open[i + 1] = { ...d, u: (left + to) / 2, half: (to - left) / 2 };
        }
        i++;
        continue;
      }
      open.splice(i, 2, { u: (l + e) / 2, half, v: Math.min(a.v, d.v), h: Math.max(a.h, d.h) });
    }
    let u = 0;
    for (let i = 0; i < open.length; i++) {
      const o = open[i];
      const l = Math.max(u, o.u - o.half);
      const right = Math.min(len, o.u + o.half);
      if (right <= l + 0.05) continue;
      if (l > u) quad(u, l, v0, H, v0, H);
      quad(l, right, v0, o.v, v0, o.v);
      // The outline often has a corner right in the gateway: then each wall draws its half of the same arch.
      const spring = o.h - Math.min(o.half, 1.1);
      const arch = (x: number) => o.v + spring + Math.min(o.half, 1.1) * Math.sqrt(Math.max(0, 1 - ((x - o.u) / o.half) ** 2));
      for (let k = 0; k < 10; k++) {
        const a = l + ((right - l) * k) / 10;
        const d = l + ((right - l) * (k + 1)) / 10;
        quad(a, d, arch(a), H, arch(d), H);
      }
      u = right;
    }
    if (u < len) quad(u, len, v0, H, v0, H);
  }

  private inHouse(x: number, z: number): B | null {
    for (const b of this.footprints.get(Math.floor(x / 32) * 100003 + Math.floor(z / 32)) ?? []) if (inRing(x, z, b.o) && !(b.holes ?? []).some((h) => inRing(x, z, h))) return b;
    return null;
  }

  /** Walls and a vault along the part of a street that runs inside a house. */
  private tunnel(w: Scene["ways"][number]) {
    const [ax, ay, az, bx, by, bz] = w.p;
    const len = Math.hypot(bx - ax, bz - az);
    if (len < 0.3) return;
    const n = Math.max(1, Math.round(len / 0.8));
    const half = Math.min(2.3, Math.max(0.9, w.w / 2 + 0.25));
    const h = 3.5;
    const spring = h - Math.min(half, 1.1);
    const sx = -(bz - az) / len;
    const sz = (bx - ax) / len;
    const pile = this.pile("w", (ax + bx) / 2, (az + bz) / 2);
    const c = new THREE.Color("#8f8472").multiplyScalar(0.62);
    // Cross-section from the left foot over the vault to the right foot.
    const ring: Array<[number, number]> = [[-half, -0.3], [-half, spring]];
    for (let i = 1; i < 8; i++) ring.push([-half * Math.cos((i / 8) * Math.PI), spring + Math.min(half, 1.1) * Math.sin((i / 8) * Math.PI)]);
    ring.push([half, spring], [half, -0.3]);
    for (let i = 0; i < n; i++) {
      const t0 = i / n;
      const t1 = (i + 1) / n;
      const m = (t0 + t1) / 2;
      if (!this.inHouse(ax + (bx - ax) * m, az + (bz - az) * m)) continue;
      for (let k = 0; k + 1 < ring.length; k++) {
        const [o0, v0] = ring[k];
        const [o1, v1] = ring[k + 1];
        const l = Math.hypot(o1 - o0, v1 - v0) || 1;
        const nn: [number, number, number] = [(sx * (v1 - v0)) / l, -(o1 - o0) / l, (sz * (v1 - v0)) / l];
        const at = (o: number, v: number, t: number) => pile.vertex(ax + (bx - ax) * t + sx * o, ay + (by - ay) * t + v, az + (bz - az) * t + sz * o, nn, t * len, v, c, [len, 3, 0, 2]);
        at(o0, v0, t0);
        at(o1, v1, t1);
        at(o1, v1, t0);
        at(o0, v0, t0);
        at(o0, v0, t1);
        at(o1, v1, t1);
      }
    }
  }

  // ---------------------------------------------------------------- roofs

  private tri(p: Pile, a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, col: THREE.Color): void {
    const n = new THREE.Vector3().subVectors(b, a).cross(new THREE.Vector3().subVectors(c, a));
    if (n.lengthSq() < 1e-9) return;
    n.normalize();
    if (n.y < 0) return this.tri(p, a, c, b, col);
    const t = Math.abs(n.y) > 0.999 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(n.z, 0, -n.x).normalize();
    const s = new THREE.Vector3().crossVectors(n, t);
    const nn: [number, number, number] = [n.x, n.y, n.z];
    for (const v of [a, b, c]) p.vertex(v.x, v.y, v.z, nn, v.dot(t), v.dot(s), col);
  }

  private cap(p: Pile, rings: P2[][], y: number | ((x: number, z: number) => number), col: THREE.Color) {
    const v2 = rings.map((r) => r.map((q) => new THREE.Vector2(q[0], q[1])));
    const flat = rings.flat();
    const at = typeof y === "number" ? () => y : y;
    for (const [a, b, c] of THREE.ShapeUtils.triangulateShape(v2[0], v2.slice(1))) {
      const v = [a, b, c].map((i) => new THREE.Vector3(flat[i][0], at(flat[i][0], flat[i][1]), flat[i][1]));
      this.tri(p, v[0], v[1], v[2], col);
    }
  }

  private spire(p: Pile, ring: P2[], y: number, rise: number, profile: Array<[number, number]>, col: THREE.Color) {
    const cx = ring.reduce((s, q) => s + q[0], 0) / ring.length;
    const cz = ring.reduce((s, q) => s + q[1], 0) / ring.length;
    const at = (q: P2, k: number) => new THREE.Vector3(cx + (q[0] - cx) * profile[k][0], y + rise * profile[k][1], cz + (q[1] - cz) * profile[k][0]);
    ring.forEach((a, i) => {
      const b = ring[(i + 1) % ring.length];
      for (let k = 0; k + 1 < profile.length; k++) {
        this.tri(p, at(a, k), at(b, k), at(b, k + 1), col);
        this.tri(p, at(a, k), at(b, k + 1), at(a, k + 1), col);
      }
    });
  }

  /** One ridge or one slope along the longer side, with proper gable ends. */
  private pitched(p: Pile, walls: Pile, ring: P2[], y: number, rise: number, kind: string, col: THREE.Color, wallCol: THREE.Color, seed: number) {
    let best = { area: Infinity, ux: 1, uz: 0, lo: 0, hi: 0 };
    ring.forEach((a, i) => {
      const b = ring[(i + 1) % ring.length];
      const l = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (l < 1) return;
      const ux = (b[0] - a[0]) / l;
      const uz = (b[1] - a[1]) / l;
      let u0 = Infinity;
      let u1 = -Infinity;
      let v0 = Infinity;
      let v1 = -Infinity;
      for (const q of ring) {
        const u = q[0] * ux + q[1] * uz;
        const v = -q[0] * uz + q[1] * ux;
        u0 = Math.min(u0, u);
        u1 = Math.max(u1, u);
        v0 = Math.min(v0, v);
        v1 = Math.max(v1, v);
      }
      const area = (u1 - u0) * (v1 - v0);
      if (area >= best.area - 0.01) return;
      best = u1 - u0 >= v1 - v0 ? { area, ux, uz, lo: v0, hi: v1 } : { area, ux: -uz, uz: ux, lo: -u1, hi: -u0 };
    });
    const { ux, uz, lo, hi } = best;
    const mid = (lo + hi) / 2;
    const half = Math.max(0.5, (hi - lo) / 2);
    const side = (q: P2) => -q[0] * uz + q[1] * ux - mid;
    const lift = (q: P2) => (kind === "skillion" ? (rise * (side(q) + half)) / (2 * half) : rise * Math.max(0, 1 - Math.abs(side(q)) / half));
    const height = (x: number, z: number) => y + lift([x, z]);
    const clip = (s: 1 | -1) => {
      const out: P2[] = [];
      ring.forEach((a, i) => {
        const b = ring[(i + 1) % ring.length];
        const da = side(a) * s;
        const db = side(b) * s;
        if (da >= 0) out.push(a);
        if (da * db < 0) {
          const t = da / (da - db);
          out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
        }
      });
      return out;
    };
    if (kind === "skillion") this.cap(p, [ring], height, col);
    else for (const s of [1, -1] as const) {
      const part = clip(s);
      if (part.length >= 3) this.cap(p, [part], height, col);
    }
    // Gable ends close the gap between wall and roof.
    ring.forEach((a, i) => {
      const b = ring[(i + 1) % ring.length];
      const pts: P2[] = [a];
      const da = side(a);
      const db = side(b);
      if (kind !== "skillion" && da * db < 0) pts.push([a[0] + ((b[0] - a[0]) * da) / (da - db), a[1] + ((b[1] - a[1]) * da) / (da - db)]);
      pts.push(b);
      const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
      const n: [number, number, number] = [(b[1] - a[1]) / l, 0, -(b[0] - a[0]) / l];
      for (let k = 0; k + 1 < pts.length; k++) {
        const h0 = lift(pts[k]);
        const h1 = lift(pts[k + 1]);
        if (h0 < 0.05 && h1 < 0.05) continue;
        const u = (q: P2) => Math.hypot(q[0] - a[0], q[1] - a[1]);
        const at = (q: P2, h: number) => walls.vertex(q[0], y + h, q[1], n, u(q), h, wallCol, [l, 3, seed, 2]);
        at(pts[k], 0);
        at(pts[k + 1], h1);
        at(pts[k + 1], 0);
        at(pts[k], 0);
        at(pts[k], h0);
        at(pts[k + 1], h1);
      }
    });
  }

  /**
   * The usual town roof: tiles rising from every wall until they meet in a ridge.
   * All walls move inwards together; where one runs out of length it drops out
   * and the rest go on, which is how a hipped roof finds its shape.
   */
  private tiled(p: Pile, rings: P2[][], exact: P2[][], y: number, rise: number, kind: string, col: THREE.Color) {
    const most = kind === "mansard" ? 2.2 : 9;
    const steps: Array<{ from: P2[][]; to: P2[][]; d: number; seal: boolean }> = [];
    let cur = rings;
    let total = 0;
    for (let k = 0; k < 14 && cur.length && total < most; k++) {
      const left = most - total;
      let good = inset(cur, left);
      let lo = 0;
      let hi = left;
      if (good) lo = left;
      else
        for (let i = 0; i < 8; i++) {
          const mid = (lo + hi) / 2;
          const t = inset(cur, mid);
          if (t) {
            lo = mid;
            good = t;
          } else hi = mid;
        }
      if (!good || lo < 0.02) break;
      total += lo;
      // Higher up a roof has fewer corners than the walls below it.
      const next = good.map((r) => simplify(tidy(r, 0.3 + total * 0.06), 0.12 + total * 0.05)).filter((r) => r.length >= 3 && Math.abs(area2(r)) > 0.4);
      steps.push({ from: cur, to: good, d: lo, seal: next.length > 0 && next.some((r, i) => r.length !== good![i]?.length) });
      cur = next;
    }
    if (!steps.length) return this.cap(p, exact, y, col);
    const pitch = kind === "mansard" ? 2.1 : rise > 0.4 ? Math.min(1.6, rise / total) : Math.min(0.84, 6.2 / total);
    // A small overhang covers the difference between the real and the simplified outline.
    const eave = inset(rings, -0.28);
    if (eave) steps[0] = { ...steps[0], from: eave };
    let y0 = y - (eave ? 0.12 : 0);
    let at = 0;
    for (const { from, to, d, seal } of steps) {
      at += d;
      const y1 = y + at * pitch;
      // Closes the hair-thin gaps where corners were dropped.
      if (seal) this.cap(p, to, y1 - 0.03, col);
      from.forEach((r, ri) =>
        r.forEach((a, i) => {
          const j = (i + 1) % r.length;
          const A = new THREE.Vector3(a[0], y0, a[1]);
          const BB = new THREE.Vector3(r[j][0], y0, r[j][1]);
          const C = new THREE.Vector3(to[ri][j][0], y1, to[ri][j][1]);
          const D = new THREE.Vector3(to[ri][i][0], y1, to[ri][i][1]);
          this.tri(p, A, BB, C, col);
          this.tri(p, A, C, D, col);
        }),
      );
      y0 = y1;
    }
    // Whatever is left on top: usually a sliver along the ridge.
    const top = steps[steps.length - 1].to;
    this.cap(p, top, y0, col);
  }

  /** Metres to the nearest archway, or street that runs through a house. Infinity if there is none around. */
  arch(x: number, z: number): number {
    let best = Infinity;
    for (let i = Math.floor((x - 8) / 64); i <= Math.floor((x + 8) / 64); i++)
      for (let j = Math.floor((z - 8) / 64); j <= Math.floor((z + 8) / 64); j++)
        for (const { p } of this.arches.get(i * 100003 + j) ?? []) {
          const dx = p[3] - p[0];
          const dz = p[5] - p[2];
          const t = Math.max(0, Math.min(1, ((x - p[0]) * dx + (z - p[2]) * dz) / (dx * dx + dz * dz || 1)));
          best = Math.min(best, Math.hypot(p[0] + dx * t - x, p[2] + dz * t - z));
        }
    return best;
  }

  /** How far a straight look from a to b gets before a wall stops it, 0..1. */
  sight(ax: number, ay: number, az: number, bx: number, by: number, bz: number): number {
    let best = 1;
    const seen = new Set<Blocker>();
    for (let i = Math.floor(Math.min(ax, bx) / 16); i <= Math.floor(Math.max(ax, bx) / 16); i++)
      for (let j = Math.floor(Math.min(az, bz) / 16); j <= Math.floor(Math.max(az, bz) / 16); j++)
        for (const w of this.blockers.get(i * 100003 + j) ?? []) {
          if (seen.has(w)) continue;
          seen.add(w);
          const dx = w.bx - w.ax;
          const dz = w.bz - w.az;
          const den = (bx - ax) * dz - (bz - az) * dx;
          if (Math.abs(den) < 1e-9) continue;
          const t = ((w.ax - ax) * dz - (w.az - az) * dx) / den;
          const s = ((w.ax - ax) * (bz - az) - (w.az - az) * (bx - ax)) / den;
          if (t < 0 || t >= best || s < -0.001 || s > 1.001) continue;
          const y = ay + (by - ay) * t;
          if (y > w.top) continue;
          const u = s * Math.hypot(dx, dz);
          if (w.open.some((o) => Math.abs(u - o.u) < o.half - 0.1 && y < w.base + o.v + o.h - 0.2)) continue;
          best = t;
        }
    return best;
  }

}

function push<T>(m: Map<number, T[]>, k: number, v: T) {
  const l = m.get(k);
  if (l) l.push(v);
  else m.set(k, [v]);
}

const NAMED = new Set(["white", "gray", "grey", "red", "brown", "yellow", "green", "blue", "beige", "orange", "pink", "black", "silver", "maroon", "tan", "ivory", "wheat", "sandybrown", "peru", "khaki", "salmon", "darkred", "firebrick", "indianred", "sienna", "chocolate", "lightgrey", "lightgray", "darkgrey", "darkgray", "lightyellow", "lightblue", "darkgreen", "teal", "gold", "cream"]);
/** Map colours come as names or hex; pure ones look like toys, so they are toned down. */
function cssColour(c: string | undefined): string | null {
  if (!c) return null;
  const v = c.trim().toLowerCase();
  if (v === "cream") return "#e8dcc0";
  if (!/^#([0-9a-f]{3}|[0-9a-f]{6})$/.test(v) && !NAMED.has(v)) return null;
  const k = new THREE.Color(v);
  const hsl = { h: 0, s: 0, l: 0 };
  k.getHSL(hsl);
  k.setHSL(hsl.h, Math.min(0.42, hsl.s), Math.min(0.78, Math.max(0.2, hsl.l)));
  return `#${k.getHexString()}`;
}

// ----------------------------------------------------------------- materials

const HASH = /* glsl */ `
float hh(float n) { return fract(sin(n * 12.9898) * 43758.5453); }
float bx(vec2 p, vec2 c, vec2 h, float a) { vec2 d = abs(p - c) - h; return (1.0 - smoothstep(-a, a, d.x)) * (1.0 - smoothstep(-a, a, d.y)); }
float ns(vec2 p) { vec2 i = floor(p); vec2 f = fract(p); f = f * f * (3.0 - 2.0 * f); float a = hh(i.x + i.y * 57.0); float b = hh(i.x + 1.0 + i.y * 57.0); float c = hh(i.x + (i.y + 1.0) * 57.0); float d = hh(i.x + 1.0 + (i.y + 1.0) * 57.0); return mix(mix(a, b, f.x), mix(c, d, f.x), f.y); }
`;

export const facadeUniforms = { uNight: { value: 0 } };

let plaster: THREE.MeshStandardMaterial | null = null;
let tiles: THREE.MeshStandardMaterial | null = null;

function facadeMaterial(): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.93, metalness: 0 });
  m.onBeforeCompile = (s) => {
    s.uniforms.uNight = facadeUniforms.uNight;
    s.vertexShader = s.vertexShader
      .replace("#include <common>", "#include <common>\nattribute vec4 aW;\nflat varying vec4 vWl;\nvarying vec2 vU;\nvarying vec3 vWp;\nvarying vec3 vWn;")
      .replace("#include <project_vertex>", "#include <project_vertex>\nvWl = aW; vU = uv; vWp = (modelMatrix * vec4(transformed, 1.0)).xyz; vWn = normal;");
    s.fragmentShader = s.fragmentShader
      .replace("#include <common>", `#include <common>\nuniform float uNight;\nflat varying vec4 vWl;\nvarying vec2 vU;\nvarying vec3 vWp;\nvarying vec3 vWn;\nfloat gGlass = 0.0;\nfloat gLit = 0.0;\n${HASH}`)
      .replace(
        "#include <color_fragment>",
        /* glsl */ `#include <color_fragment>
        {
          vec3 wall = diffuseColor.rgb;
          float L = vWl.x, H = vWl.y, sd = vWl.z, st = vWl.w;
          vec2 p = vU;
          float a = max(length(vec2(dFdx(p.x), dFdy(p.x))), length(vec2(dFdx(p.y), dFdy(p.y)))) * 0.6 + 0.002;
          float melt = smoothstep(0.35, 1.1, a);
          vec3 V = normalize(vWp - cameraPosition);
          vec2 par = vec2(dot(V, vec3(-vWn.z, 0.0, vWn.x)), V.y) / max(0.16, -dot(V, vWn));
          float grime = ns(vWp.xy * 0.7 + vWp.zz * 0.7) * 0.55 + ns(vec2(p.x * 2.3 + sd, p.y * 0.35)) * 0.45;
          vec3 col = wall * (0.86 + 0.24 * grime);
          vec3 trim = mix(wall, vec3(0.93, 0.9, 0.84), 0.55);
          if (st < 0.5) {
            float gh = 3.7 + hh(sd) * 0.7;
            bool one = H < gh + 2.6;
            float n = max(1.0, floor((H - gh - 0.5) / 3.2));
            float fh = (H - gh - 0.5) / n;
            float m = floor((L - 0.7) / (2.3 + hh(sd + 1.0) * 0.8));
            bool low = one || p.y < gh;
            float fl = low ? -1.0 : min(n - 1.0, floor((p.y - gh) / fh));
            float y = low ? p.y : p.y - gh - fl * fh;
            if (m >= 1.0 && p.y > -0.4 && p.y < H - 0.35) {
              float bw = L / m;
              float i = floor(p.x / bw);
              float x = p.x - (i + 0.5) * bw;
              float k = hh(sd * 3.1 + i * 7.7);
              vec2 hs = vec2(0.5 + 0.12 * hh(sd + 2.0), min(0.98, fh * 0.29));
              vec2 c = vec2(0.0, fh * 0.5);
              float shop = 0.0, door = 0.0;
              if (low) {
                if (one) { hs = vec2(0.5, 0.62); c.y = 1.6; }
                else if (k < 0.2) { door = 1.0; hs = vec2(0.66, 1.32); c.y = 1.3; }
                else if (k < 0.66 && hh(sd + 5.0) > 0.35) { shop = 1.0; hs = vec2(bw * 0.5 - 0.3, 1.22); c.y = 1.72; }
                else { hs = vec2(0.52, 0.78); c.y = 1.95; }
              }
              vec2 q = vec2(x, y);
              float frame = bx(q, c, hs + 0.15, a);
              float hole = bx(q, c, hs, a);
              float head = low ? 0.0 : bx(q, c + vec2(0.0, hs.y + 0.3), vec2(hs.x + 0.22, 0.055), a) * step(0.4, hh(sd + 8.0));
              float sill = low ? 0.0 : bx(q, c - vec2(0.0, hs.y + 0.19), vec2(hs.x + 0.2, 0.05), a);
              col = mix(col, trim * (0.9 + 0.14 * grime), max(frame, max(head, sill)) * 0.9);
              col *= 1.0 - 0.3 * bx(q, c - vec2(0.0, hs.y + 0.33), vec2(hs.x + 0.2, 0.08), a + 0.03) * (low ? 0.0 : 1.0);
              // The pane sits behind the wall; what the eye reaches there depends on where it looks from.
              float depth = door > 0.5 ? 0.22 : 0.17;
              vec2 g = q + par * depth;
              float pane = bx(g, c, hs, a);
              vec3 reveal = wall * (g.y > c.y + hs.y ? 0.34 : 0.6);
              float r = hh(sd + i * 3.7 + fl * 17.3);
              float cw = shop > 0.5 ? 1.4 : hs.x;
              float bar = max(1.0 - smoothstep(0.028, 0.028 + a, abs(mod(g.x + cw, cw * 2.0) - cw) < cw ? abs(abs(g.x) - (shop > 0.5 ? 1.4 : 0.0)) : 1.0), low ? 0.0 : 1.0 - smoothstep(0.025, 0.025 + a, abs(g.y - c.y - hs.y * 0.34)));
              bar = max(bar, 1.0 - bx(g, c, hs - 0.055, a));
              vec3 room = mix(vec3(0.05, 0.06, 0.07), vec3(0.16, 0.14, 0.12), smoothstep(c.y + hs.y, c.y - hs.y, g.y));
              if (r < 0.42 && shop < 0.5) room = mix(room, vec3(0.56, 0.54, 0.5), smoothstep(hs.x * 0.25, hs.x * 0.9, abs(g.x)) * 0.8);
              if (shop > 0.5) room = mix(vec3(0.12, 0.1, 0.085), vec3(0.42, 0.34, 0.24), ns(g * 3.0 + sd) * smoothstep(c.y + 0.6, c.y - 1.2, g.y));
              vec3 joinery = shop > 0.5 || door > 0.5 ? mix(vec3(0.16, 0.1, 0.07), vec3(0.08, 0.13, 0.12), step(0.5, hh(sd + 4.0))) : mix(vec3(0.86, 0.84, 0.79), vec3(0.32, 0.22, 0.15), step(0.72, hh(sd + 6.0)));
              vec3 inside = mix(room, joinery, clamp(bar, 0.0, 1.0));
              if (door > 0.5) { float pn = bx(vec2(abs(g.x), g.y), vec2(0.31, c.y - 0.45), vec2(0.2, 0.55), a) + bx(vec2(abs(g.x), g.y), vec2(0.31, c.y + 0.55), vec2(0.2, 0.3), a); inside = joinery * (1.0 + 0.35 * pn) * (abs(g.x) < 0.012 + a ? 0.4 : 1.0); bar = 1.0; }
              float shade = 1.0 - 0.45 * smoothstep(hs.y - 0.35, hs.y, g.y - c.y);
              vec3 seen = mix(reveal, inside * shade, pane);
              col = mix(col, seen, hole);
              gGlass = hole * pane * (1.0 - clamp(bar, 0.0, 1.0));
              gLit = gGlass * step(0.62, hh(r * 91.0 + sd)) * uNight;
              // signboard over the shops
              if (shop > 0.5) { float sg = bx(q, vec2(0.0, 3.22), vec2(bw * 0.5 - 0.22, 0.2), a); vec3 sc = 0.12 + 0.42 * vec3(hh(sd + i * 1.3), hh(sd + 2.7), hh(sd + 9.1)); col = mix(col, sc, sg * 0.92); }
            }
            if (!low) { float e = p.y - gh - fl * fh; col = mix(col, trim, (1.0 - smoothstep(0.1, 0.1 + a, e)) * (fl < 0.5 ? 0.85 : 0.4)); }
            col *= 1.0 - 0.35 * (1.0 - smoothstep(0.0, 0.16, abs(p.y - gh + 0.09))) * (one ? 0.0 : 1.0);
            float top = H - p.y;
            col = mix(col, trim * 1.02, 1.0 - smoothstep(0.42, 0.42 + a, top));
            col *= 1.0 - 0.42 * (1.0 - smoothstep(0.0, 0.3, abs(top - 0.6)));
            col = mix(col, vec3(0.45, 0.42, 0.38) * (0.85 + 0.3 * grime), (1.0 - smoothstep(0.62, 0.62 + a, p.y)) * 0.8);
          } else if (st < 1.5) {
            // Stone: courses of blocks and a few tall pointed windows.
            float row = floor(p.y / 0.46);
            vec2 b = vec2(mod(p.x + row * 0.41, 0.92), mod(p.y, 0.46));
            float joint = 1.0 - smoothstep(0.012, 0.018 + a, min(min(b.x, 0.92 - b.x), min(b.y, 0.46 - b.y)));
            col = wall * (0.72 + 0.4 * grime + 0.16 * (hh(floor((p.x + row * 0.41) / 0.92) + row * 31.0) - 0.5));
            col *= 1.0 - 0.3 * joint * (1.0 - melt);
            float m = floor((L - 1.2) / 4.4);
            if (m >= 1.0 && H > 7.0) {
              float bw = L / m;
              float x = p.x - (floor(p.x / bw) + 0.5) * bw;
              float per = H > 17.0 ? 8.5 : H;
              float y = mod(p.y, per) - per * 0.52;
              float tall = min(per * 0.3, 2.9);
              vec2 g = vec2(x, y) + par * 0.35;
              float arch = 0.62 * (1.0 - smoothstep(tall - 0.95, tall, y));
              float ha = 0.62 * (1.0 - smoothstep(tall - 0.95, tall, g.y));
              float hole = (1.0 - smoothstep(arch - a, arch + a, abs(x))) * (1.0 - smoothstep(tall - a, tall + a, abs(y)));
              float edge = (1.0 - smoothstep(arch + 0.2 - a, arch + 0.2 + a, abs(x))) * (1.0 - smoothstep(tall + 0.15 - a, tall + 0.15 + a, abs(y)));
              col = mix(col, wall * 1.12, edge * 0.7);
              float pane = (1.0 - smoothstep(ha - a, ha + a, abs(g.x))) * (1.0 - smoothstep(tall - a, tall + a, abs(g.y)));
              float lead = max(1.0 - smoothstep(0.02, 0.03 + a, abs(g.x)), 1.0 - smoothstep(0.02, 0.03 + a, abs(mod(g.y, 0.7) - 0.35)));
              col = mix(col, mix(wall * 0.45, mix(vec3(0.05, 0.06, 0.07), wall * 0.4, lead), pane), hole);
              gGlass = hole * pane * (1.0 - lead) * 0.8;
            }
          } else if (st > 2.5) {
            vec2 cell = vec2(mod(p.x, 1.2), mod(p.y, 1.5));
            float bar = max(1.0 - smoothstep(0.03, 0.035 + a, min(cell.x, 1.2 - cell.x)), 1.0 - smoothstep(0.03, 0.035 + a, min(cell.y, 1.5 - cell.y)));
            col = mix(vec3(0.16, 0.19, 0.2) + 0.05 * hh(floor(p.x / 1.2) + floor(p.y / 1.5) * 19.0 + sd), vec3(0.5, 0.52, 0.53), bar * (1.0 - melt));
            gGlass = 1.0 - bar;
          }
          // The street throws dust and shade on the lowest metre.
          col *= 0.8 + 0.2 * smoothstep(-0.2, 1.6, p.y);
          diffuseColor.rgb = col;
        }`,
      )
      .replace("#include <roughnessmap_fragment>", "#include <roughnessmap_fragment>\nroughnessFactor = mix(roughnessFactor, 0.09, gGlass);")
      .replace("#include <emissivemap_fragment>", "#include <emissivemap_fragment>\ntotalEmissiveRadiance += vec3(1.0, 0.72, 0.4) * gLit * 0.9;");
  };
  return m;
}

function roofMaterial(): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.88, metalness: 0 });
  m.onBeforeCompile = (s) => {
    s.vertexShader = s.vertexShader.replace("#include <common>", "#include <common>\nvarying vec2 vU;\nvarying float vUp;").replace("#include <project_vertex>", "#include <project_vertex>\nvU = uv; vUp = normal.y;");
    s.fragmentShader = s.fragmentShader.replace("#include <common>", `#include <common>\nvarying vec2 vU;\nvarying float vUp;\n${HASH}`).replace(
      "#include <color_fragment>",
      /* glsl */ `#include <color_fragment>
      {
        float a = max(length(vec2(dFdx(vU.x), dFdy(vU.x))), length(vec2(dFdx(vU.y), dFdy(vU.y))));
        float near = 1.0 - smoothstep(0.06, 0.2, a);
        float row = floor(vU.y / 0.3);
        float tile = floor(vU.x / 0.2 + row * 0.5);
        float t = hh(tile + row * 71.0);
        float slope = 1.0 - smoothstep(0.97, 0.995, vUp);
        diffuseColor.rgb *= 0.86 + 0.28 * ns(vU * 0.35);
        diffuseColor.rgb *= 1.0 + slope * near * ((t - 0.5) * 0.3 - 0.3 * (1.0 - smoothstep(0.0, 0.07, mod(vU.y, 0.3))));
      }`,
    );
  };
  return m;
}
