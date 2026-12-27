/**
 * Things that get in his way: a chain, a wall, a gate, roadworks, a scaffold, a
 * parked van. (A puddle is in water.ts, the people of a crowd are in crowd.ts.)
 *
 * Each is built to the size the server gives it, because that is what his body
 * reacts to: the chain he steps over is as high as he lifts his foot.
 *
 * Local frame: +x to the right of the way through, -z ahead, y up from o.y.
 */
import * as THREE from "three";
import { opening, type Obstacle } from "@rundown/traveller";
import { BLOCKS, dice, METAL, PLAIN, Shape, SLABS, solidMaterial, WOOD, type V3 } from "./shape";
import type { Surface } from "./surface";
import { puddle, type Sight } from "./water";

const C = (hex: string) => new THREE.Color(hex);
const STONE = C("#b3a68f");
const CAP = C("#c4bba9");
const IRON = C("#23262a");
const ZINC = C("#9aa0a4");
const RED = C("#c8281e");
const WHITE = C("#ece9e2");
const PLANK = C("#a9845a");
const EARTH = C("#5d4630");
const SAND = C("#b59c70");
const YELLOW = C("#e8b51b");
const TYRE = C("#17181a");
const PANE = C("#12171b");

/** Height of the street under a spot of the thing, against the thing's own height. */
type Floor = (x: number, z: number) => number;

/** A straight round bar between two points. */
function bar(s: Shape, a: V3, b: V3, r: number, col: THREE.Color, kind = METAL, sides = 6) {
  const d = new THREE.Vector3(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
  const len = d.length();
  if (len < 1e-4) return;
  d.divideScalar(len);
  const u = Math.abs(d.y) > 0.9 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0);
  const p = new THREE.Vector3().crossVectors(u, d).normalize();
  const q = new THREE.Vector3().crossVectors(d, p);
  const at = (o: V3, k: number): V3 => {
    const c = Math.cos((k / sides) * Math.PI * 2) * r;
    const e = Math.sin((k / sides) * Math.PI * 2) * r;
    return [o[0] + p.x * c + q.x * e, o[1] + p.y * c + q.y * e, o[2] + p.z * c + q.z * e];
  };
  for (let k = 0; k < sides; k++) s.quad(at(a, k), at(a, k + 1), at(b, k + 1), at(b, k), col, kind);
}

/** A low heap of something loose. */
function heap(s: Shape, x: number, y: number, z: number, r: number, h: number, col: THREE.Color, rnd: () => number) {
  const n = 11;
  const rim: number[] = [];
  for (let i = 0; i < n; i++) rim.push(r * (0.78 + rnd() * 0.4));
  const ring = (k: number, up: number): V3[] => rim.map((m, i) => [x + Math.sin((i / n) * Math.PI * 2) * m * k, y + up * (0.9 + ((i * 7) % 5) * 0.05), z + Math.cos((i / n) * Math.PI * 2) * m * k] as const);
  const rings = [ring(1, 0), ring(0.72, h * 0.5), ring(0.36, h * 0.88), ring(0.06, h)];
  for (let j = 0; j + 1 < rings.length; j++) for (let i = 0; i < n; i++) s.quad(rings[j][i], rings[j][(i + 1) % n], rings[j + 1][(i + 1) % n], rings[j + 1][i], col, PLAIN);
}

function chain(s: Shape, o: Obstacle, floor: Floor) {
  const half = o.width / 2;
  // No post in the middle: that is where people step over it.
  const way = opening(o);
  const at = [-half, -way, way, half];
  for (const x of at) {
    const y = floor(x, 0);
    s.lathe(x, y, 0, [[0.07, 0], [0.07, 0.05], [0.045, 0.08], [0.04, o.height - 0.02], [0.065, o.height + 0.02], [0.055, o.height + 0.09], [0, o.height + 0.13]], 10, IRON, METAL);
  }
  for (let i = 0; i + 1 < at.length; i++) {
    const len = at[i + 1] - at[i];
    const n = Math.max(6, Math.round(len / 0.075));
    const y0 = floor(at[i], 0);
    const y1 = floor(at[i + 1], 0);
    const spot = (k: number): V3 => {
      const u = k / n;
      return [at[i] + len * u, y0 + (y1 - y0) * u + o.height - 0.035 * len * 4 * u * (1 - u) + 0.02, 0];
    };
    // Links, alternately lying and standing.
    for (let k = 0; k < n; k++) {
      const a = spot(k);
      const b = spot(k + 1);
      const mid: V3 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2 - 0.012, 0];
      if (k % 2) s.box(mid[0], mid[1], mid[2], (len / n) * 1.25, 0.024, 0.05, 0, ZINC, METAL);
      else s.box(mid[0], mid[1] - 0.013, mid[2], (len / n) * 1.25, 0.05, 0.022, 0, ZINC, METAL);
    }
  }
}

function wall(s: Shape, o: Obstacle, floor: Floor) {
  const n = Math.max(2, Math.round(o.width / 1.6));
  const w = o.width / n;
  for (let i = 0; i < n; i++) {
    const x = -o.width / 2 + w * (i + 0.5);
    const y = Math.min(floor(x - w / 2, 0), floor(x + w / 2, 0));
    const top = floor(x, 0) + o.height;
    s.box(x, y - 0.4, 0, w + 0.002, top - y + 0.4 - 0.09, o.depth, 0, STONE, BLOCKS);
    s.box(x, top - 0.09, 0, w + 0.004, 0.09, o.depth + 0.1, 0, CAP, SLABS);
  }
}

function gate(s: Shape, o: Obstacle, floor: Floor) {
  const half = o.width / 2;
  for (const x of [-half + 0.2, half - 0.2]) {
    const y = floor(x, 0);
    s.box(x, y - 0.3, 0, 0.42, o.height + 0.45, 0.42, 0, STONE, BLOCKS);
    s.box(x, y + o.height + 0.15, 0, 0.54, 0.1, 0.54, 0, CAP, SLABS);
    s.lathe(x, y + o.height + 0.25, 0, [[0.1, 0], [0.07, 0.05], [0.13, 0.13], [0.12, 0.22], [0, 0.29]], 12, CAP, PLAIN);
  }
  const y = Math.max(floor(-half + 0.4, 0), floor(half - 0.4, 0), floor(0, 0)) + 0.07;
  const top = floor(0, 0) + o.height;
  const inner = opening(o);
  for (const h of [y + 0.05, y + (top - y) * 0.55, top - 0.16]) s.box(0, h, 0, inner * 2, 0.045, 0.03, 0, IRON, METAL);
  const n = Math.round((inner * 2) / 0.13);
  for (let i = 0; i <= n; i++) {
    const x = -inner + (inner * 2 * i) / n;
    const mid = Math.abs(x) < 0.05;
    s.box(x, y, 0, mid ? 0.06 : 0.022, top - y - (mid ? 0.02 : 0.05), mid ? 0.05 : 0.022, 0, IRON, METAL);
    // Spear heads.
    if (!mid) s.box(x, top - 0.05, 0, 0.034, 0.075, 0.034, 0, IRON, METAL, 0.05);
  }
  s.box(0, y + (top - y) * 0.5, 0.035, 0.18, 0.2, 0.05, 0, IRON, METAL);
  s.box(0, y + (top - y) * 0.5 - 0.02, 0.085, 0.085, 0.09, 0.035, 0, YELLOW, METAL);
}

/** One red and white barrier from a to b, on rubber feet. */
function barrier(s: Shape, ax: number, az: number, bx: number, bz: number, h: number, floor: Floor) {
  const len = Math.hypot(bx - ax, bz - az);
  if (len < 0.15) return;
  const head = Math.atan2(bx - ax, -(bz - az));
  const n = Math.max(1, Math.round(len / 2));
  for (let i = 0; i < n; i++) {
    const u = (i + 0.5) / n;
    const x = ax + (bx - ax) * u;
    const z = az + (bz - az) * u;
    const y = floor(x, z);
    const w = len / n;
    const dx = (bx - ax) / len;
    const dz = (bz - az) / len;
    for (const [low, tall] of [[h - 0.2, 0.2], [h * 0.42, 0.16]] as const) {
      const k = Math.max(3, Math.round(w / 0.42) | 1);
      for (let j = 0; j < k; j++) {
        const t = ((j + 0.5) / k - 0.5) * (w - 0.04);
        s.box(x + dx * t, y + low, z + dz * t, 0.035, tall, (w - 0.04) / k, head, j % 2 ? WHITE : RED, PLAIN);
      }
    }
    for (const t of [-w / 2 + 0.12, w / 2 - 0.12]) {
      const px = x + dx * t;
      const pz = z + dz * t;
      s.box(px, y, pz, 0.05, h - 0.02, 0.045, head, WHITE, PLAIN);
      s.box(px, y, pz, 0.42, 0.07, 0.17, head, TYRE, PLAIN);
    }
  }
}

function lamp(s: Shape, x: number, y: number, z: number) {
  s.box(x, y, z, 0.14, 0.1, 0.08, 0, YELLOW, PLAIN);
  s.lathe(x, y + 0.1, z, [[0.075, 0], [0.08, 0.05], [0.06, 0.13], [0, 0.16]], 10, C("#ffb52e"), METAL, 0.6);
}

function roadworks(s: Shape, o: Obstacle, floor: Floor, rnd: () => number) {
  const hx = o.width / 2;
  const hz = o.depth / 2;
  const at = o.gapAt ?? 0;
  const g = (o.gap ?? 0.4) / 2;
  const sides = [
    [-hx, at - g],
    [at + g, hx],
  ] as const;
  for (const [x0, x1] of sides) {
    if (x1 - x0 < 0.4) continue;
    barrier(s, x0, hz, x1, hz, o.height, floor);
    barrier(s, x1, -hz, x0, -hz, o.height, floor);
    barrier(s, x0 + 0.02, -hz, x0 + 0.02, hz, o.height, floor);
    barrier(s, x1 - 0.02, hz, x1 - 0.02, -hz, o.height, floor);
    lamp(s, x0 + 0.1, floor(x0 + 0.1, hz) + o.height, hz);
    lamp(s, x1 - 0.1, floor(x1 - 0.1, -hz) + o.height, -hz);
    const w = x1 - x0 - 0.5;
    if (w < 0.5) continue;
    const mx = (x0 + x1) / 2;
    // The street is open here: bare earth, a pipe, what was dug out of it.
    for (let i = 0; i < 6; i++) {
      const z0 = -hz + 0.35 + ((o.depth - 0.7) * i) / 6;
      const z1 = z0 + (o.depth - 0.7) / 6;
      s.quad([mx - w / 2, floor(mx - w / 2, z1) + 0.03, z1], [mx + w / 2, floor(mx + w / 2, z1) + 0.03, z1], [mx + w / 2, floor(mx + w / 2, z0) + 0.03, z0], [mx - w / 2, floor(mx - w / 2, z0) + 0.03, z0], EARTH, PLAIN);
    }
    bar(s, [mx - w * 0.18, floor(mx, -hz + 0.4) + 0.14, -hz + 0.4], [mx - w * 0.18, floor(mx, hz - 0.4) + 0.14, hz - 0.4], 0.11, C("#b4532a"), PLAIN, 10);
    if (w > 1.2) heap(s, mx + w * 0.22, floor(mx + w * 0.22, hz * 0.35) + 0.02, hz * 0.35, Math.min(0.85, w * 0.26), 0.55, rnd() < 0.5 ? SAND : EARTH, rnd);
    // Cobbles stacked for putting back.
    for (let i = 0; i < 26; i++) {
      const a = i % 7;
      const b = Math.floor(i / 7);
      s.box(mx + w * 0.16 + (a % 4) * 0.13 + rnd() * 0.02, floor(mx, -hz * 0.4) + 0.03 + (i > 13 ? 0.11 : 0), -hz * 0.4 + b * 0.13 + rnd() * 0.02, 0.115, 0.105, 0.115, rnd() * 0.25, C(["#6e6c68", "#7d7a75", "#8a8780"][i % 3]), PLAIN, 0.9);
    }
    // A shovel stuck in the heap.
    if (w > 1.2) {
      const x = mx + w * 0.2;
      const y = floor(x, hz * 0.3) + 0.4;
      bar(s, [x, y, hz * 0.3], [x + 0.28, y + 1.05, hz * 0.3 + 0.18], 0.017, PLANK, WOOD);
    }
  }
  // "Men at work", facing whoever comes.
  for (const [z, back] of [[hz + 0.02, 1], [-hz - 0.02, -1]] as const) {
    const x = (sides[0][1] - sides[0][0] > sides[1][1] - sides[1][0] ? sides[0][0] : sides[1][1] - 0.5) + 0.25;
    const y = floor(x, z) + o.height + 0.05;
    const tri = (k: number, off: number, col: THREE.Color) => {
      const a: V3 = [x - 0.36 * k * back, y + 0.2 - 0.2 * k, z + off * back];
      const b: V3 = [x + 0.36 * k * back, y + 0.2 - 0.2 * k, z + off * back];
      const c: V3 = [x, y + 0.2 + 0.42 * k, z + off * back];
      s.tri(a, b, c, [0, 0, back], [0, 0, 1, 0, 0.5, 1], col, PLAIN);
    };
    tri(1, 0.03, RED);
    tri(0.68, 0.036, YELLOW);
    s.box(x - 0.03 * back, y + 0.1, z + 0.045 * back, 0.05, 0.17, 0.004, 0, IRON, PLAIN);
    s.box(x + 0.07 * back, y + 0.09, z + 0.045 * back, 0.15, 0.05, 0.004, 0, IRON, PLAIN);
  }
}

function scaffold(s: Shape, o: Obstacle, floor: Floor) {
  const hx = o.width / 2;
  const hz = o.depth / 2;
  const under = o.under ?? 1.3;
  // Room for a person between the two in the middle, however narrow the street is.
  const mid = opening(o);
  const cols = [-hx + 0.06, -mid, mid, hx - 0.06];
  const top = o.height + 0.9;
  for (const x of cols)
    for (const z of [-hz + 0.06, hz - 0.06]) {
      const y = floor(x, z);
      s.box(x, y, z, 0.17, 0.02, 0.17, 0, ZINC, METAL);
      bar(s, [x, y, z], [x, y + top, z], 0.026, ZINC, METAL, 8);
    }
  for (const z of [-hz + 0.06, hz - 0.06])
    for (const h of [under + 0.05, under + 1.0, o.height - 0.35, top - 0.05]) bar(s, [-hx, floor(0, z) + h, z], [hx, floor(0, z) + h, z], 0.022, ZINC, METAL, 6);
  for (const x of cols) for (const h of [under + 0.05, o.height - 0.35]) bar(s, [x, floor(x, 0) + h, -hz], [x, floor(x, 0) + h, hz], 0.022, ZINC, METAL, 6);
  // Braces only outside the way through.
  bar(s, [cols[0], floor(cols[0], hz), hz - 0.03], [cols[1], floor(cols[1], hz) + o.height - 0.35, hz - 0.03], 0.02, ZINC, METAL, 6);
  bar(s, [cols[3], floor(cols[3], -hz), -hz + 0.03], [cols[2], floor(cols[2], -hz) + o.height - 0.35, -hz + 0.03], 0.02, ZINC, METAL, 6);
  for (const h of [under, o.height - 0.4]) {
    const n = Math.floor((o.depth - 0.1) / 0.28);
    for (let i = 0; i < n; i++) s.box(0, floor(0, 0) + h + 0.002 * (i % 2), -hz + 0.2 + i * 0.28, o.width - 0.05, 0.045, 0.262, 0, i % 3 === 1 ? C("#96754f") : PLANK, WOOD);
  }
  // Red tape on the edge people hit their heads on.
  for (const z of [-hz + 0.05, hz - 0.05]) for (let i = 0; i < 12; i++) s.box(-hx + 0.25 + ((o.width - 0.5) * (i + 0.5)) / 12, floor(0, z) + under - 0.012, z + Math.sign(z) * 0.01, (o.width - 0.5) / 12, 0.075, 0.02, 0, i % 2 ? WHITE : RED, PLAIN);
  // A bucket and a bag of plaster on top.
  s.lathe(hx * 0.6, floor(0, 0) + under + 0.05, 0.2, [[0.1, 0], [0.14, 0.24], [0.13, 0.24], [0.1, 0.03]], 12, C("#3c4043"), PLAIN);
  s.box(-hx * 0.62, floor(0, 0) + under + 0.05, -0.25, 0.42, 0.13, 0.62, 0.3, C("#cfc7b6"), PLAIN, 0.94);
}

/** A delivery van, nose towards -z. The side view is drawn once and pulled across the width. */
function van(s: Shape, o: Obstacle, floor: Floor, rnd: () => number) {
  const L = o.depth;
  const W = o.width;
  const H = o.height;
  const body = C(["#e9e8e4", "#dfe3e6", "#e7e2d3", "#d9dde0"][Math.floor(rnd() * 4)]);
  const stripe = C(["#1f5fa8", "#c2551c", "#2d7a4c", "#7a2f6b"][Math.floor(rnd() * 4)]);
  const base = (floor(0, -L * 0.32) + floor(0, L * 0.3)) / 2;
  const pitch = (floor(0, -L * 0.32) - floor(0, L * 0.3)) / (L * 0.62);
  const lift = (z: number) => base - z * pitch;
  const z = (u: number) => -L / 2 + u * L;
  // (along, up) from the front bumper over the roof to the back.
  const side: Array<[number, number]> = [
    [0.012, 0.32], [0, 0.42], [0.0, 0.72], [0.03, 0.93], [0.13, 1.06], [0.19, 1.14], [0.335, 0.86 * H], [0.38, 0.955 * H], [0.45, H], [0.965, H], [0.992, 0.965 * H], [1, 0.72], [1, 0.36], [0.985, 0.3],
  ];
  const inset = (h: number) => (h > 1 ? ((h - 1) / (H - 1)) * 0.07 : 0);
  const P = (i: number, left: boolean): V3 => [(left ? -1 : 1) * (W / 2 - inset(side[i][1])), side[i][1] + lift(z(side[i][0])), z(side[i][0])];
  for (let i = 0; i + 1 < side.length; i++) s.quad(P(i, false), P(i, true), P(i + 1, true), P(i + 1, false), i === 0 || i === 12 ? C("#2b2e31") : body, METAL);
  // Sides, as a fan from the middle of the sill.
  for (const left of [true, false]) {
    const x = left ? -1 : 1;
    const c: V3 = [x * W * 0.5, 0.31 + lift(0), 0];
    for (let i = 0; i + 1 < side.length; i++) {
      const a = P(i, left);
      const b = P(i + 1, left);
      const n: V3 = [x, 0.05, 0];
      if (left) s.tri(c, b, a, n, [0, 0, 1, 0, 1, 1], body, METAL);
      else s.tri(c, a, b, n, [0, 0, 1, 0, 1, 1], body, METAL);
    }
    const face = (u0: number, h0: number, u1: number, h1: number, u2: number, h2: number, u3: number, h3: number, col: THREE.Color, out = 0.008) => {
      const q = (u: number, h: number): V3 => [x * (W / 2 - inset(h) + out), h + lift(z(u)), z(u)];
      // corners go front-bottom, back-bottom, back-top, front-top
      if (left) s.quad(q(u0, h0), q(u1, h1), q(u2, h2), q(u3, h3), col, METAL);
      else s.quad(q(u1, h1), q(u0, h0), q(u3, h3), q(u2, h2), col, METAL);
    };
    face(0.232, 1.17, 0.405, 1.17, 0.405, 0.9 * H, 0.345, 0.88 * H, PANE);
    face(0.43, 0.8, 1, 0.8, 1, 0.98, 0.43, 0.98, stripe);
    for (const u of [0.42, 0.7]) face(u, 0.42, u + 0.004, 0.42, u + 0.004, 0.93 * H, u, 0.93 * H, C("#8c8f91"), 0.01);
    face(0.375, 1.02, 0.408, 1.02, 0.408, 1.06, 0.375, 1.06, IRON, 0.02);
    // mirror
    s.box(x * (W / 2 + 0.09), 1.2 + lift(z(0.23)), z(0.23), 0.14, 0.24, 0.09, 0, IRON, PLAIN);
    // wheels in their arches
    for (const u of [0.19, 0.79]) {
      const r = 0.34;
      const y = lift(z(u)) + r;
      const n = 16;
      const wx = x * (W / 2 + 0.012);
      const ring = (rr: number, k: number, off: number): V3 => [wx + x * off, y + Math.cos((k / n) * Math.PI * 2) * rr, z(u) + Math.sin((k / n) * Math.PI * 2) * rr];
      for (let k = 0; k < n; k++) {
        const f = (a: V3, b: V3, c2: V3, d: V3, col: THREE.Color) => (x > 0 ? s.quad(b, a, d, c2, col, METAL) : s.quad(a, b, c2, d, col, METAL));
        f(ring(r + 0.07, k, -0.004), ring(r + 0.07, k + 1, -0.004), ring(r - 0.02, k + 1, -0.004), ring(r - 0.02, k, -0.004), C("#1d1f21"));
        f(ring(r, k, 0.008), ring(r, k + 1, 0.008), ring(0.2, k + 1, 0.014), ring(0.2, k, 0.014), TYRE);
        f(ring(0.2, k, 0.012), ring(0.2, k + 1, 0.012), ring(0.02, k + 1, 0.03), ring(0.02, k, 0.03), k % 2 ? ZINC : C("#7d8286"));
        // the tread, seen from ahead and behind
        const inn = (kk: number): V3 => [x * (W / 2 - 0.22), y + Math.cos((kk / n) * Math.PI * 2) * r, z(u) + Math.sin((kk / n) * Math.PI * 2) * r];
        s.quad(ring(r, k, 0.008), inn(k), inn(k + 1), ring(r, k + 1, 0.008), TYRE, PLAIN);
        s.quad(ring(r, k + 1, 0.008), inn(k + 1), inn(k), ring(r, k, 0.008), TYRE, PLAIN);
      }
    }
  }
  // Windscreen, lights, bumper, number plate, back doors.
  const across = (u0: number, h0: number, u1: number, h1: number, w0: number, w1: number, col: THREE.Color, out: number) => {
    const zz = (u: number, h: number, k: number): V3 => [k, h + lift(z(u)) + out * 0.7, z(u) - out];
    s.quad(zz(u0, h0, w0), zz(u0, h0, -w0), zz(u1, h1, -w1), zz(u1, h1, w1), col, METAL);
  };
  across(0.203, 1.185, 0.325, 0.845 * H, W / 2 - 0.09, W / 2 - 0.15, PANE, 0.012);
  for (const x of [-1, 1]) {
    s.box(x * (W / 2 - 0.23), 0.7 + lift(z(0)), z(0.008), 0.34, 0.2, 0.06, 0, C("#e6ecef"), METAL, 0.92);
    s.box(x * (W / 2 - 0.09), 0.85 + lift(z(1)), z(1), 0.13, 0.55, 0.04, 0, C("#a01812"), METAL);
  }
  s.box(0, 0.47 + lift(z(0)), z(0) - 0.005, W * 0.62, 0.2, 0.03, 0, C("#2b2e31"), PLAIN);
  s.box(0, 0.36 + lift(z(0)), z(0) - 0.036, 0.5, 0.11, 0.02, 0, WHITE, PLAIN);
  s.box(0, 0.36 + lift(z(1)), z(1) + 0.012, W * 0.98, 0.14, 0.08, 0, C("#2b2e31"), PLAIN);
  s.box(0, 0.56 + lift(z(1)), z(1) + 0.045, 0.5, 0.11, 0.03, 0, WHITE, PLAIN);
  s.box(0, 0.5 + lift(z(1)), z(1), 0.012, H - 0.65, 0.012, 0, C("#8c8f91"), PLAIN);
  for (const x of [-1, 1]) s.box(x * W * 0.23, 1.35 + lift(z(1)), z(1) - 0.0, W * 0.36, H * 0.24, 0.014, 0, PANE, METAL);
  // dark under it
  s.box(0, 0.16 + lift(0), 0, W * 0.86, 0.16, L * 0.94, 0, C("#101112"), PLAIN);
}

export class Props {
  readonly group = new THREE.Group();
  private readonly made = new Map<string, { key: string; root: THREE.Group }>();
  private readonly surface: Surface;
  private readonly sight?: Sight;

  constructor(surface: Surface, sight?: Sight) {
    this.surface = surface;
    this.sight = sight;
  }

  /** The water of every puddle. */
  get pools(): THREE.Mesh[] {
    const out: THREE.Mesh[] = [];
    for (const { root } of this.made.values()) root.traverse((x) => x instanceof THREE.Mesh && x.name === "water" && out.push(x));
    return out;
  }

  /** Bring the street in line with what the server says stands in it. */
  update(list: readonly Obstacle[]) {
    const seen = new Set<string>();
    for (const o of list) {
      if (o.kind === "crowd") continue;
      seen.add(o.id);
      const key = `${o.kind}|${o.x.toFixed(2)}|${o.z.toFixed(2)}|${o.width.toFixed(2)}|${o.height.toFixed(2)}`;
      const had = this.made.get(o.id);
      if (had?.key === key) continue;
      if (had) this.drop(o.id);
      const root = this.build(o);
      this.made.set(o.id, { key, root });
      this.group.add(root);
    }
    for (const id of [...this.made.keys()]) if (!seen.has(id)) this.drop(id);
  }

  private drop(id: string) {
    const m = this.made.get(id);
    if (!m) return;
    this.group.remove(m.root);
    m.root.traverse((x) => {
      if (!(x instanceof THREE.Mesh)) return;
      x.geometry.dispose();
      // Every puddle mirrors its own surroundings.
      if (x.name === "water") (x.material as THREE.Material).dispose();
    });
    this.made.delete(id);
  }

  private build(o: Obstacle): THREE.Group {
    const root = new THREE.Group();
    root.position.set(o.x, o.y, o.z);
    root.rotation.y = -o.heading;
    const c = Math.cos(o.heading);
    const n = Math.sin(o.heading);
    const floor: Floor = (x, z) => this.surface.at(o.x + c * x - n * z, o.z + n * x + c * z, o.y).y - o.y;
    const rnd = dice(o.id);
    if (o.kind === "puddle") {
      root.add(puddle(o, floor, this.sight));
      return root;
    }
    const s = new Shape();
    if (o.kind === "chain") chain(s, o, floor);
    else if (o.kind === "low_wall" || o.kind === "high_wall") wall(s, o, floor);
    else if (o.kind === "locked_gate") gate(s, o, floor);
    else if (o.kind === "roadworks") roadworks(s, o, floor, rnd);
    else if (o.kind === "scaffold") scaffold(s, o, floor);
    else if (o.kind === "van") van(s, o, floor, rnd);
    const m = new THREE.Mesh(s.geometry(), solidMaterial());
    m.castShadow = m.receiveShadow = true;
    root.add(m);
    return root;
  }

  dispose() {
    for (const id of [...this.made.keys()]) this.drop(id);
  }
}

