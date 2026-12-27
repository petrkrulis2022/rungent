/**
 * Where a phone in somebody's hand looks, from its motion sensors and from house
 * corners they have pulled to their place in the camera picture.
 *
 * The sensors know which way is down and how far the phone has turned. They do
 * not know where north is, where the phone stands or how wide its camera sees.
 * Every corner says a little about all of that, and `solve` weighs it against
 * what was believed before. One corner is enough to face the right way, three or
 * four also find the spot and the lens.
 *
 * Metres and axes are the map's own: x east, y up, z south.
 */
import * as THREE from "three";

export const RAD = Math.PI / 180;
const AXIS_X = new THREE.Vector3(1, 0, 0);
const AXIS_Y = new THREE.Vector3(0, 1, 0);
const AXIS_Z = new THREE.Vector3(0, 0, 1);
/** The sensors speak of "x east, y north, z up". */
const UPRIGHT = new THREE.Quaternion(-Math.SQRT1_2, 0, 0, Math.SQRT1_2);
const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

// ================================================================ sensors

/**
 * The camera's turn from the angles of a `deviceorientation` event, in degrees.
 * `screen` is how far the page is turned on the phone (portrait 0).
 */
export function fromSensors(alpha: number, beta: number, gamma: number, screen = 0, out = new THREE.Quaternion()): THREE.Quaternion {
  return out
    .setFromEuler(new THREE.Euler(beta * RAD, alpha * RAD, -gamma * RAD, "YXZ"))
    .multiply(UPRIGHT)
    .multiply(new THREE.Quaternion().setFromAxisAngle(AXIS_Z, -screen * RAD));
}

/** Which way it looks, clockwise from north, and how far up. */
export function facing(q: THREE.Quaternion): { bearing: number; up: number } {
  const d = new THREE.Vector3(0, 0, -1).applyQuaternion(q);
  return { bearing: Math.atan2(d.x, -d.z), up: Math.asin(Math.max(-1, Math.min(1, d.y))) };
}

/** All times here are milliseconds, on the clock of the page. */
const KEEP_MS = 1000;
/** Neighbours this close are averaged: a hand trembles faster than it turns. */
const BLUR_MS = 28;

/**
 * The last second of sensor readings. The camera picture arrives a little late,
 * so what belongs to it is how the phone was held a moment ago. That moment has
 * readings on both sides, which is why it can be smoothed without lagging.
 */
export class Track {
  private readonly past: Array<{ t: number; q: THREE.Quaternion }> = [];

  add(t: number, q: THREE.Quaternion) {
    const last = this.past[this.past.length - 1];
    if (last && t <= last.t) return;
    this.past.push({ t, q: q.clone() });
    while (this.past[0].t < t - KEEP_MS) this.past.shift();
  }

  clear() {
    this.past.length = 0;
  }

  get empty() {
    return !this.past.length;
  }

  /** There are readings before and after this moment. */
  covers(t: number): boolean {
    const n = this.past.length;
    return n > 1 && this.past[0].t <= t && this.past[n - 1].t >= t;
  }

  /** How it was held at that moment: a line through the readings around it, so that a turning phone is not dragged behind. */
  at(t: number, out = new THREE.Quaternion()): THREE.Quaternion | null {
    const last = this.past[this.past.length - 1];
    if (!last) return null;
    let near = last;
    for (const p of this.past) if (Math.abs(p.t - t) < Math.abs(near.t - t)) near = p;
    out.copy(near.q);
    // After a pause there is nothing around that moment: the nearest reading has to do.
    if (Math.abs(near.t - t) > 2 * BLUR_MS) return out;
    back.copy(near.q).invert();
    let [n, nt, ntt] = [0, 0, 0];
    sum.set(0, 0, 0);
    slope.set(0, 0, 0);
    for (const p of this.past) {
      const dt = p.t - t;
      const w = Math.exp(-((dt / BLUR_MS) ** 2) / 2);
      if (w < 0.01) continue;
      // So close together, a turn is its axis times its angle.
      from.copy(back).multiply(p.q);
      const k = from.w < 0 ? -w : w;
      [n, nt, ntt] = [n + w, nt + w * dt, ntt + w * dt * dt];
      sum.add(v.set(from.x, from.y, from.z).multiplyScalar(k));
      slope.add(v.multiplyScalar(dt));
    }
    const det = n * ntt - nt * nt;
    if (det > 1e-6 * n * n) sum.multiplyScalar(ntt / det).addScaledVector(slope, -nt / det);
    else sum.divideScalar(n);
    return out.multiply(from.set(sum.x, sum.y, sum.z, 1)).normalize();
  }
}
const back = new THREE.Quaternion();
const from = new THREE.Quaternion();
const sum = new THREE.Vector3();
const slope = new THREE.Vector3();
const v = new THREE.Vector3();

// ================================================================ lens

/** The camera picture on the screen: it fills it, and what does not fit is cut off. */
export interface Picture {
  /** the screen, in pixels */
  w: number;
  h: number;
  /** the picture's long side, in the same pixels */
  long: number;
}

export function pictureOn(w: number, h: number, videoW: number, videoH: number): Picture {
  const k = Math.max(w / Math.max(1, videoW), h / Math.max(1, videoH));
  return { w, h, long: Math.max(videoW, videoH) * k };
}

/** Vertical angle of view in degrees, which is what three.js asks for. */
export const fovOf = (lens: number, p: Picture) => (2 * Math.atan(p.h / 2 / (lens * p.long))) / RAD;

/** A spot on the screen, measured from the middle to the right and up, in long sides of the picture. */
export const spotOn = (px: number, py: number, p: Picture) => ({ u: (px - p.w / 2) / p.long, v: (p.h / 2 - py) / p.long });

// ================================================================ lining up

/** What is believed about the phone. */
export interface Fix {
  /** where it stands */
  x: number;
  z: number;
  /** how high above the ground it is held, metres */
  high: number;
  /** radians to add to the sensors' idea of north, anticlockwise from above */
  yaw: number;
  /** radians the camera looks higher than the sensors say */
  tilt: number;
  /** focal length in long sides of the picture */
  lens: number;
}
/** How far each of these may be off, as one standard deviation. */
export type Trust = Record<"stand" | "high" | "yaw" | "tilt" | "lens", number>;

/** Most phones see about 63 degrees along the long side of a film picture. */
export const USUAL_LENS = 0.5 / Math.tan((63 / 2) * RAD);
/** Somebody pointed at a small map. The compass, if there is one, is good for a first guess only. */
export const ROUGHLY: Trust = { stand: 3, high: 0.12, yaw: 60, tilt: 0.6 * RAD, lens: USUAL_LENS * 0.07 };
/** Lined up once. What still creeps is the sensors' idea of north. */
export const SETTLED: Trust = { stand: 0.12, high: 0.03, yaw: 60, tilt: 0.12 * RAD, lens: USUAL_LENS * 0.006 };

/** A house corner that somebody has pulled to where it really is. */
export interface Pin {
  /** how the phone was held then, straight from the sensors */
  q: THREE.Quaternion;
  /** where in the picture; see `spotOn` */
  u: number;
  v: number;
  /** the point on the map that was held */
  x: number;
  y: number;
  z: number;
  /** it stands on the ground. The map is sure about the ground, not about how high a house is */
  foot: boolean;
}

/** The camera's turn for the renderer. */
export function turnOf(fix: Fix, q: THREE.Quaternion, out = new THREE.Quaternion()): THREE.Quaternion {
  return out.setFromAxisAngle(AXIS_Y, fix.yaw).multiply(q).multiply(nod.setFromAxisAngle(AXIS_X, fix.tilt));
}
const nod = new THREE.Quaternion();
const turn = new THREE.Quaternion();
const ray = new THREE.Vector3();

/** Where a point of the map appears on the screen, or null if it is behind the phone. */
export function project(fix: Fix, q: THREE.Quaternion, ground: number, at: { x: number; y: number; z: number }, p: Picture): { x: number; y: number } | null {
  const c = new THREE.Vector3(at.x - fix.x, at.y - ground - fix.high, at.z - fix.z).applyQuaternion(turnOf(fix, q).invert());
  if (c.z > -0.05) return null;
  const k = (fix.lens * p.long) / -c.z;
  return { x: p.w / 2 + c.x * k, y: p.h / 2 - c.y * k };
}

/** A finger is good for a third of a degree, and house corners on the open map for about 35 cm. */
const FINGER = 0.33 * RAD;
const MAP_M = 0.35;
/** The foot of a house is hidden by kerbs, steps and parked cars more often than its corner. */
const FOOT = 0.6 * RAD;

const KEYS = ["x", "z", "high", "yaw", "tilt", "lens"] as const;
const STEP: Record<(typeof KEYS)[number], number> = { x: 1e-3, z: 1e-3, high: 1e-3, yaw: 1e-5, tilt: 1e-5, lens: 1e-5 };

/** The two angles, in radians, by which a pinned corner is still beside its place: sideways and up. */
function miss(f: Fix, p: Pin, ground: Height): { side: number; up: number; far: number; flat: number } {
  ray.set(p.u, p.v, -f.lens).normalize().applyQuaternion(turnOf(f, p.q, turn));
  const dx = p.x - f.x;
  const dz = p.z - f.z;
  const far = Math.max(0.5, Math.hypot(dx, dz));
  const up = Math.asin(Math.max(-1, Math.min(1, ray.y)));
  // Looking steeply up, "sideways" shrinks to nothing.
  const flat = Math.max(0.05, Math.cos(up));
  return { side: wrap(Math.atan2(ray.x, -ray.z) - Math.atan2(dx, -dz)) * flat, up: up - Math.atan2(p.y - ground(f.x, f.z) - f.high, far), far, flat };
}

type Height = (x: number, z: number) => number;

/** Everything that speaks against a fix, each in its own standard deviations. */
function against(before: Fix, trust: Trust, pins: readonly Pin[], ground: Height): (f: Fix) => number[] {
  const sigma = { x: trust.stand, z: trust.stand, high: trust.high, yaw: trust.yaw, tilt: trust.tilt, lens: trust.lens };
  return (f) => {
    const r = KEYS.map((k) => (k === "yaw" ? wrap(f.yaw - before.yaw) : f[k] - before[k]) / sigma[k]);
    for (const p of pins) {
      const m = miss(f, p, ground);
      r.push(m.side / Math.hypot(FINGER, MAP_M / m.far));
      if (p.foot) r.push(m.up / FOOT);
    }
    return r;
  };
}

/** How all of that changes with each part of a fix, and how much is known about every part. */
function bend(residuals: (f: Fix) => number[], fix: Fix, r = residuals(fix)) {
  const slopes = KEYS.map((k) => {
    const moved = residuals({ ...fix, [k]: fix[k] + STEP[k] });
    return moved.map((v, j) => (v - r[j]) / STEP[k]);
  });
  return { slopes, known: KEYS.map((_, m) => KEYS.map((_, n) => slopes[m].reduce((s, v, j) => s + v * slopes[n][j], 0))) };
}

/** The most likely way the phone is held, given what was believed `before` and the corners pinned since. */
export function solve(before: Fix, trust: Trust, pins: readonly Pin[], ground: Height): Fix {
  const residuals = against(before, trust, pins, ground);
  const cost = (r: number[]) => r.reduce((s, v) => s + v * v, 0);
  let fix = { ...before };
  let r = residuals(fix);
  let c = cost(r);
  let damp = 1e-3;
  for (let i = 0; i < 40 && damp < 1e8; i++) {
    const { slopes, known: a } = bend(residuals, fix, r);
    const b = slopes.map((s) => -s.reduce((t, v, j) => t + v * r[j], 0));
    const step = linear(a.map((row, m) => row.map((v, n) => (m === n ? v * (1 + damp) + 1e-12 : v))), b);
    const next = { ...fix };
    KEYS.forEach((k, m) => (next[k] += step[m]));
    next.lens = Math.min(2, Math.max(0.3, next.lens));
    const nr = residuals(next);
    const nc = cost(nr);
    if (nc < c) {
      const done = c - nc < 1e-6;
      [fix, r, c] = [next, nr, nc];
      damp = Math.max(1e-7, damp / 4);
      if (done) break;
    } else damp *= 6;
  }
  fix.yaw = wrap(fix.yaw);
  return fix;
}

/** What is still open after `solve`: the covariance of x, z, height, yaw, tilt and lens. */
export function doubt(fix: Fix, before: Fix, trust: Trust, pins: readonly Pin[], ground: Height): number[][] {
  const { known } = bend(against(before, trust, pins, ground), fix);
  return KEYS.map((_, i) => linear(known, KEYS.map((_, j) => (i === j ? 1 : 0))));
}

/** The width of the street that matters here: he walks about this far from the phone. */
const STREET = 12;
/** How far beside his place he may be in the picture, in metres, `STREET` away: one standard deviation. */
export const offBy = (c: number[][]) => Math.sqrt((c[0][0] + c[1][1]) / 2 + c[3][3] * STREET * STREET);

/**
 * How far to the side a corner would jump in the picture with each part of a fix,
 * times what is still open about them. Turned towards it, the lens and the height
 * do not matter.
 */
function sway(c: number[][], fix: Fix, at: { x: number; z: number }) {
  const [dx, dz] = [at.x - fix.x, at.z - fix.z];
  const far = Math.max(0.5, Math.hypot(dx, dz));
  const j = [-dz / far ** 2, dx / far ** 2, 0, -1, 0, 0];
  const cj = c.map((row) => row.reduce((t, v, i) => t + v * j[i], 0));
  return { far, cj, all: Math.max(0, j.reduce((t, v, i) => t + v * cj[i], 0)) };
}

/** By how much `offBy` squared would shrink if this corner were pinned too. The best next one shrinks it most. */
export function helps(c: number[][], fix: Fix, at: { x: number; z: number }): number {
  const { far, cj, all } = sway(c, fix, at);
  return ((cj[0] ** 2 + cj[1] ** 2) / 2 + cj[3] ** 2 * STREET * STREET) / (FINGER ** 2 + (MAP_M / far) ** 2 + all);
}

/** How far a line may still be drawn beside its corner, as an angle: one standard deviation. */
export const astray = (c: number[][], fix: Fix, at: { x: number; z: number }) => Math.sqrt(sway(c, fix, at).all);

/** How badly everything fits that is known about a fix: the sum of squared standard deviations. */
export const misfit = (fix: Fix, before: Fix, trust: Trust, pins: readonly Pin[], ground: Height) => against(before, trust, pins, ground)(fix).reduce((s, v) => s + v * v, 0);

/** A corner that makes everything fit this many standard deviations worse is on the wrong line. */
const ODD = 3.5;
/** One way to tell right from wrong is believed when every other one fits so much worse. */
const CLEAR = 4;

/**
 * Which of the pinned corners can be right together, the likeliest group first. A
 * line on the neighbour's corner contradicts the others, but of three any two
 * agree. So whatever does not fit is only left out, not forgotten: with every
 * further corner all of them are weighed again, until one group stands out. Until
 * then there is more than one. `cost` says how badly some of them fit together.
 */
export function agreeing<P extends Pin>(pins: readonly P[], cost: (some: readonly P[]) => number): Array<readonly P[]> {
  const all: Array<{ some: readonly P[]; c: number }> = [];
  let least = Infinity;
  const weigh = (some: readonly P[], from: number, out: number) => {
    if (!out) {
      const c = cost(some) + (pins.length - some.length) * ODD ** 2;
      least = Math.min(least, c);
      all.push({ some, c });
    } else for (let i = from; i <= some.length - out; i++) weigh(some.filter((_, k) => k !== i), i, out - 1);
  };
  // Leaving out more costs more, so this ends soon when most of them agree.
  for (let out = 0; out < Math.max(1, pins.length) && out * ODD ** 2 < least + CLEAR; out++) weigh(pins, 0, out);
  return all.filter((a) => a.c === least || a.c < least + CLEAR).sort((a, b) => a.c - b.c).map((a) => a.some);
}

/** How far beside each other two fixes would show him, metres: the same measure as `offBy`. */
export const between = (a: Fix, b: Fix) => Math.sqrt(((a.x - b.x) ** 2 + (a.z - b.z) ** 2) / 2 + (wrap(a.yaw - b.yaw) * STREET) ** 2);

/** How differently two fixes show a corner, in standard deviations of a pull. */
export function differs(a: Fix, b: Fix, at: { x: number; z: number }): number {
  const way = (f: Fix) => Math.atan2(at.x - f.x, f.z - at.z) + f.yaw;
  return Math.abs(wrap(way(a) - way(b))) / Math.hypot(FINGER, MAP_M / Math.max(0.5, Math.hypot(at.x - a.x, at.z - a.z)));
}

/** How many degrees each pinned corner is still beside its place. */
export const misses = (f: Fix, pins: readonly Pin[], ground: Height) => pins.map((p) => Math.abs(miss(f, p, ground).side) / RAD);

/** Solves a · x = b by elimination. Small and well behaved, because every unknown has a belief of its own. */
function linear(a: number[][], b: number[]): number[] {
  const n = b.length;
  const m = a.map((row, i) => [...row, b[i]]);
  for (let i = 0; i < n; i++) {
    let best = i;
    for (let k = i + 1; k < n; k++) if (Math.abs(m[k][i]) > Math.abs(m[best][i])) best = k;
    [m[i], m[best]] = [m[best], m[i]];
    for (let k = i + 1; k < n; k++) {
      const f = m[k][i] / m[i][i];
      for (let j = i; j <= n; j++) m[k][j] -= f * m[i][j];
    }
  }
  const x = new Array<number>(n).fill(0);
  for (let i = n - 1; i >= 0; i--) x[i] = (m[i][n] - x.reduce((s, v, j) => (j > i ? s + m[i][j] * v : s), 0)) / m[i][i];
  return x;
}
