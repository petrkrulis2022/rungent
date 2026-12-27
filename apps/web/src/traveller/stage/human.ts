/**
 * A human figure made in code: one continuous skin over a skeleton, dressed.
 *
 * It grew out of the running-man rig (rungent-rig/), whose separate stiff pieces
 * became limbs that bend. Rungent and everybody on the street come from this one
 * builder, so there is no character file to license, download or keep in sync.
 *
 * The figure faces +z, its left is +x, and it stands on y = 0.
 */
import * as THREE from "three";
import type { OutfitId, Role } from "@rundown/traveller";

export const BONE_NAMES = [
  "pelvis", "spine", "chest", "neck", "head",
  "clavL", "armL", "foreL", "handL", "fingL1", "fingL2", "thumbL",
  "clavR", "armR", "foreR", "handR", "fingR1", "fingR2", "thumbR",
  "thighL", "shinL", "footL", "toeL",
  "thighR", "shinR", "footR", "toeR",
] as const;
export type BoneName = (typeof BONE_NAMES)[number];
const B = Object.fromEntries(BONE_NAMES.map((n, i) => [n, i])) as Record<BoneName, number>;

/** Joint positions of the standing figure, metres. */
export const JOINTS: Record<BoneName, [BoneName | null, number, number, number]> = {
  pelvis: [null, 0, 0.965, 0],
  spine: ["pelvis", 0, 1.075, -0.005],
  chest: ["spine", 0, 1.245, -0.008],
  neck: ["chest", 0, 1.5, -0.018],
  head: ["neck", 0, 1.6, 0.002],
  clavL: ["chest", 0.03, 1.445, 0],
  armL: ["clavL", 0.178, 1.435, -0.008],
  foreL: ["armL", 0.178, 1.158, -0.008],
  handL: ["foreL", 0.178, 0.912, -0.008],
  fingL1: ["handL", 0.178, 0.826, -0.006],
  fingL2: ["fingL1", 0.178, 0.784, -0.006],
  thumbL: ["handL", 0.172, 0.884, 0.022],
  clavR: ["chest", -0.03, 1.445, 0],
  armR: ["clavR", -0.178, 1.435, -0.008],
  foreR: ["armR", -0.178, 1.158, -0.008],
  handR: ["foreR", -0.178, 0.912, -0.008],
  fingR1: ["handR", -0.178, 0.826, -0.006],
  fingR2: ["fingR1", -0.178, 0.784, -0.006],
  thumbR: ["handR", -0.172, 0.884, 0.022],
  thighL: ["pelvis", 0.09, 0.93, 0],
  shinL: ["thighL", 0.09, 0.5, 0.004],
  footL: ["shinL", 0.09, 0.09, -0.004],
  toeL: ["footL", 0.09, 0.024, 0.112],
  thighR: ["pelvis", -0.09, 0.93, 0],
  shinR: ["thighR", -0.09, 0.5, 0.004],
  footR: ["shinR", -0.09, 0.09, -0.004],
  toeR: ["footR", -0.09, 0.024, 0.112],
};
export const THIGH = 0.43;
export const SHIN = 0.41;
export const UPPER_ARM = 0.277;
export const FOREARM = 0.246;
export const ANKLE_H = 0.09;
export const HIP_H = 0.93;

export type Part =
  | "skin" | "hair" | "top" | "top2" | "bottom" | "belt" | "shoe" | "sole" | "lace"
  | "white" | "iris" | "lip" | "hat" | "bag" | "strap" | "metal" | "glass";

export interface Look {
  scale: number;
  girth: number;
  female: boolean;
  hairStyle: "short" | "long" | "bun" | "bald" | "curly" | "swept";
  beard: boolean;
  hat: "none" | "cap" | "beanie" | "sunhat" | "helmet" | "band";
  top: "tee" | "tank" | "shirt" | "hoodie" | "jacket" | "coat" | "suit" | "vest";
  bottom: "trousers" | "shorts" | "skirt";
  bag: "none" | "backpack" | "courier" | "satchel" | "camera";
  glasses: boolean;
  stripes: boolean;
  colours: Record<Part, string>;
  /** 0 far away, 1 on the street, 2 the star */
  detail: 0 | 1 | 2;
}

const BASE_COLOURS: Record<Part, string> = {
  skin: "#c98f6b", hair: "#2a1d14", top: "#2b2e33", top2: "#1d1f22", bottom: "#4a4f43", belt: "#1b1714", shoe: "#ecebe6", sole: "#d8d6cf", lace: "#c9c7c0",
  white: "#f4f1ec", iris: "#3b2a1c", lip: "#a8604f", hat: "#1d1f21", bag: "#23262a", strap: "#17191b", metal: "#8d9196", glass: "#101418",
};

/** Rungent's wardrobe. */
export function outfitLook(id: OutfitId): Look {
  const me: Look = { scale: 1, girth: 1, female: false, hairStyle: "swept", beard: false, hat: "none", top: "hoodie", bottom: "trousers", bag: "backpack", glasses: false, stripes: false, colours: { ...BASE_COLOURS }, detail: 2 };
  const wear = (over: Partial<Omit<Look, "colours">>, colours: Partial<Record<Part, string>>): Look => ({ ...me, ...over, colours: { ...me.colours, ...colours } });
  switch (id) {
    case "street":
      return wear({}, { top: "#31353b", top2: "#24272c", bottom: "#535a49", bag: "#1e2124", hat: "#00c853" });
    case "courier":
      return wear({ top: "jacket", bag: "courier", hat: "cap" }, { top: "#0f9d8c", top2: "#e8f2ef", bottom: "#24272c", bag: "#0b7f72", hat: "#0b6f64", shoe: "#2b2d31", sole: "#eceae4" });
    case "tourist":
      return wear({ top: "shirt", bottom: "shorts", bag: "camera", hat: "sunhat", glasses: true }, { top: "#dfe7ec", top2: "#9fc2d6", bottom: "#b59b74", hat: "#d9c79c", shoe: "#8a6a4a", sole: "#d9d2c4", bag: "#1b1c1e" });
    case "sport":
      return wear({ top: "tank", bottom: "trousers", bag: "none", hat: "band", stripes: true }, { top: "#e4521f", top2: "#ffffff", bottom: "#17284a", hat: "#f2f2f2", shoe: "#ff8c1a", sole: "#f2f2ee" });
    case "office":
      return wear({ top: "suit", bag: "satchel" }, { top: "#27303f", top2: "#f1f1ee", bottom: "#27303f", belt: "#3b2416", shoe: "#4a2c1a", sole: "#1a1512", lace: "#2c1a10", bag: "#5b3a22", strap: "#4a2e1a" });
    case "tactical":
      return wear({ top: "vest", bag: "backpack", hat: "cap" }, { top: "#5b6548", top2: "#2f342b", bottom: "#232427", hat: "#2c2f28", shoe: "#4d3f30", sole: "#2a241d", bag: "#3a4032" });
  }
}

const pick = <T>(r: () => number, list: readonly T[]): T => list[Math.floor(r() * list.length) % list.length];
export function seeded(seed: number): () => number {
  let a = (seed * 2654435761) >>> 0 || 1;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Somebody on the street. The same seed is always the same person. */
export function streetLook(seed: number, role: Role, detail: 0 | 1 | 2): Look {
  const r = seeded(seed + 17);
  const female = r() < 0.5;
  const skin = pick(r, ["#e3b393", "#d6a07b", "#c98f6b", "#b67a55", "#8d5a3b", "#6b4129", "#ecc4a6"]);
  const old = r() < 0.18;
  const hair = old ? pick(r, ["#a9a59e", "#8b8781", "#cfcbc4"]) : pick(r, ["#1c1410", "#2f2017", "#4b3220", "#6d4a2c", "#94683a", "#b98c55", "#5b2c1a"]);
  const top = pick(r, ["tee", "shirt", "hoodie", "jacket", "jacket", "coat", "suit"] as const);
  const topColour = pick(r, ["#38465a", "#6b2f33", "#4b5d49", "#7a6a55", "#a3a7a8", "#1f242b", "#c9bfae", "#2d5873", "#8a4b2d", "#55476b", "#d8d6cf", "#b08a3a"]);
  const look: Look = {
    scale: (female ? 0.915 : 0.975) + (r() - 0.5) * 0.1,
    girth: 0.94 + r() * r() * 0.3,
    female,
    hairStyle: female ? pick(r, ["long", "long", "bun", "curly", "short"] as const) : r() < 0.12 ? "bald" : pick(r, ["short", "swept", "curly"] as const),
    beard: !female && r() < 0.28,
    hat: pick(r, ["none", "none", "none", "none", "cap", "beanie"] as const),
    top,
    bottom: female && r() < 0.22 ? "skirt" : r() < 0.1 ? "shorts" : "trousers",
    bag: pick(r, ["none", "none", "backpack", "satchel", "satchel"] as const),
    glasses: r() < 0.16,
    stripes: false,
    colours: {
      ...BASE_COLOURS,
      skin,
      hair,
      top: topColour,
      top2: pick(r, ["#efece5", "#d7dbe0", "#22262b", "#c3b8a4"]),
      bottom: pick(r, ["#2b3547", "#1f2226", "#3b4a63", "#5a5348", "#77705f", "#33302d"]),
      shoe: pick(r, ["#efece6", "#23211f", "#5d3f29", "#8b8f94", "#b9b3a6"]),
      hat: pick(r, ["#22262b", "#6b2f33", "#c9bfae", "#2d5873"]),
      bag: pick(r, ["#2a2422", "#5b3a22", "#394a3c", "#7a2e2e", "#26303c"]),
    },
    detail,
  };
  if (role === "hunter")
    Object.assign(look, { top: "coat", bottom: "trousers", bag: "none", hat: r() < 0.5 ? "cap" : "none", glasses: true, scale: 1.01, girth: 1.06, female: false, beard: r() < 0.5, hairStyle: "short", colours: { ...look.colours, top: "#15171a", top2: "#24272b", bottom: "#16181b", shoe: "#121212", hat: "#121315" } });
  if (role === "agent") Object.assign(look, { top: "hoodie", bottom: "trousers", bag: "backpack", hat: "none", scale: 0.99, girth: 0.97, colours: { ...look.colours, top: pick(r, ["#3ec6d8", "#e2a33a", "#c85a8c", "#7fae4a", "#8c7ae0"]), top2: "#f1f1ee", bottom: "#2a2d33", bag: "#17191b", shoe: "#ecebe6" } });
  return look;
}

// ------------------------------------------------------------------ surfaces

type Weights = ReadonlyArray<readonly [number, number]>;

interface Ring {
  y: number;
  x?: number;
  z?: number;
  rx: number;
  /** front and back depth */
  rf: number;
  rb?: number;
  /** 2 is an ellipse, more is boxier */
  e?: number;
  w: Weights;
}

class Skin {
  readonly pos: number[] = [];
  readonly nor: number[] = [];
  readonly uv: number[] = [];
  readonly col: number[] = [];
  readonly si: number[] = [];
  readonly sw: number[] = [];
  readonly idx: number[] = [];
  /** The soft backpack: which points it has, and where his back is. */
  pack: { from: number; to: number; back: number } | null = null;
  private readonly colours: Record<Part, THREE.Color>;

  constructor(colours: Record<Part, string>) {
    this.colours = Object.fromEntries(Object.entries(colours).map(([k, v]) => [k, new THREE.Color(v)])) as Record<Part, THREE.Color>;
  }

  /** Any surface given by a grid of points. `cols` wraps round unless `open`. */
  sheet(part: Part, cols: number, rows: number, at: (i: number, j: number) => { p: THREE.Vector3; w: Weights; shade?: number }, o: { open?: boolean; fabric?: boolean; flip?: boolean } = {}) {
    const start = this.pos.length / 3;
    const n = cols + 1;
    const grid: Array<{ p: THREE.Vector3; w: Weights; shade?: number }> = [];
    for (let j = 0; j <= rows; j++) for (let i = 0; i <= cols; i++) grid.push(at(o.open ? i : i % cols, j));
    const c = this.colours[part];
    const du = new THREE.Vector3();
    const dv = new THREE.Vector3();
    let v = 0;
    for (let j = 0; j <= rows; j++) {
      let u = 0;
      if (j > 0) v += grid[j * n].p.distanceTo(grid[(j - 1) * n].p);
      for (let i = 0; i <= cols; i++) {
        const g = grid[j * n + i];
        const left = o.open ? Math.max(0, i - 1) : (i - 1 + cols) % cols;
        const right = o.open ? Math.min(cols, i + 1) : (i + 1) % cols;
        du.subVectors(grid[j * n + right].p, grid[j * n + left].p);
        dv.subVectors(grid[Math.min(rows, j + 1) * n + i].p, grid[Math.max(0, j - 1) * n + i].p);
        // At a tip the ring has no size; its neighbours still know which way is out.
        if (du.lengthSq() < 1e-10) {
          const k = j === 0 ? 1 : j - 1;
          du.subVectors(grid[k * n + right].p, grid[k * n + left].p);
        }
        du.cross(dv).normalize();
        if (o.flip) du.negate();
        if (i > 0) u += g.p.distanceTo(grid[j * n + i - 1].p);
        this.pos.push(g.p.x, g.p.y, g.p.z);
        this.nor.push(du.x, du.y, du.z);
        if (o.fabric) this.uv.push(u * 2.2 + start * 0.013, v * 2.2);
        else this.uv.push(0.5, 0.5);
        const s = g.shade ?? 1;
        this.col.push(c.r * s, c.g * s, c.b * s);
        const w = [...g.w].sort((a, b) => b[1] - a[1]).slice(0, 4);
        const sum = w.reduce((q, x) => q + x[1], 0) || 1;
        for (let k = 0; k < 4; k++) {
          this.si.push(w[k]?.[0] ?? 0);
          this.sw.push((w[k]?.[1] ?? 0) / sum);
        }
      }
    }
    for (let j = 0; j < rows; j++)
      for (let i = 0; i < cols; i++) {
        const a = start + j * n + i;
        const b = a + 1;
        const d = a + n;
        const e = d + 1;
        if (o.flip) this.idx.push(a, d, b, b, d, e);
        else this.idx.push(a, b, d, b, e, d);
      }
  }

  /** A limb or a trunk: rings from top to bottom. */
  tube(part: Part, cols: number, per: number, rings: Ring[], o: { fabric?: boolean; bump?: (angle: number, y: number) => number; shade?: (y: number, angle: number) => number } = {}) {
    const rows = (rings.length - 1) * per;
    const at = ringsAt(rings);
    this.sheet(
      part,
      cols,
      rows,
      (i, j) => {
        const q = at(j / per);
        // From the left side towards the front, so that "along × down" points outwards.
        const a = (i / cols) * Math.PI * 2;
        const [ux, uz] = squircle(a, q.e);
        const k = 1 + (o.bump ? o.bump(a, q.y) : 0);
        return { p: new THREE.Vector3(q.x + ux * q.rx * k, q.y, q.z + uz * (uz > 0 ? q.rf : q.rb) * k), w: q.w, shade: o.shade?.(q.y, a) };
      },
      { fabric: o.fabric, flip: rings[0].y < rings[rings.length - 1].y },
    );
  }

  ball(part: Part, bone: number, x: number, y: number, z: number, rx: number, ry: number, rz: number, seg = 8) {
    const w: Weights = [[bone, 1]];
    this.sheet(part, seg, Math.max(4, seg >> 1), (i, j) => {
      const a = (i / seg) * Math.PI * 2;
      const t = (j / Math.max(4, seg >> 1)) * Math.PI;
      return { p: new THREE.Vector3(x + Math.cos(a) * Math.sin(t) * rx, y + Math.cos(t) * ry, z + Math.sin(a) * Math.sin(t) * rz), w };
    });
  }

  /** A band or cord along a curve; `n` is the outward side. */
  strap(part: Part, pts: Array<[number, number, number]>, width: number, thick: number, w: (y: number) => Weights, steps = 14, fabric = true) {
    const curve = new THREE.CatmullRomCurve3(pts.map((p) => new THREE.Vector3(...p)));
    const ring = 8;
    const centre = new THREE.Vector3(0, 0, 0);
    this.sheet(
      part,
      ring,
      steps,
      (i, j) => {
        const t = j / steps;
        const p = curve.getPoint(t);
        const tan = curve.getTangent(t);
        centre.set(0, p.y, -0.005);
        const out = p.clone().sub(centre).setY(0.0001);
        if (Math.abs(tan.y) < 0.6) out.y = 0.12;
        out.addScaledVector(tan, -out.dot(tan)).normalize();
        const side = new THREE.Vector3().crossVectors(tan, out);
        const [a, b] = squircle(-(i / ring) * Math.PI * 2, 4);
        return { p: p.addScaledVector(side, (a * width) / 2).addScaledVector(out, (b * thick) / 2), w: w(p.y) };
      },
      { fabric },
    );
  }

  geometry(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute("normal", new THREE.Float32BufferAttribute(this.nor, 3));
    g.setAttribute("uv", new THREE.Float32BufferAttribute(this.uv, 2));
    g.setAttribute("color", new THREE.Float32BufferAttribute(this.col, 3));
    g.setAttribute("skinIndex", new THREE.Uint8BufferAttribute(this.si, 4));
    g.setAttribute("skinWeight", new THREE.Float32BufferAttribute(this.sw, 4));
    g.setIndex(this.idx);
    if (this.pack) {
      // Pressed against his back, nothing is left of it but the cloth.
      const flat = new Float32Array(this.pos.length);
      for (let i = this.pack.from; i < this.pack.to; i++) flat[i * 3 + 2] = Math.max(0, this.pack.back - this.pos[i * 3 + 2]) * 0.92;
      g.morphAttributes.position = [new THREE.BufferAttribute(flat, 3)];
      g.morphTargetsRelative = true;
    }
    g.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 1, 0), 2.2);
    return g;
  }
}

function squircle(a: number, e: number): [number, number] {
  const c = Math.cos(a);
  const s = Math.sin(a);
  if (e === 2) return [c, s];
  const p = 2 / e;
  return [Math.sign(c) * Math.abs(c) ** p, Math.sign(s) * Math.abs(s) ** p];
}

const cr = (a: number, b: number, c: number, d: number, t: number) => 0.5 * (2 * b + (c - a) * t + (2 * a - 5 * b + 4 * c - d) * t * t + (3 * b - a - 3 * c + d) * t * t * t);

function ringsAt(rings: Ring[]) {
  const n = rings.length;
  return (t: number) => {
    const i = Math.min(n - 2, Math.floor(t));
    const f = t - i;
    const a = rings[Math.max(0, i - 1)];
    const b = rings[i];
    const c = rings[i + 1];
    const d = rings[Math.min(n - 1, i + 2)];
    const q = (g: (r: Ring) => number) => cr(g(a), g(b), g(c), g(d), f);
    const w = new Map<number, number>();
    for (const [k, v] of b.w) w.set(k, (w.get(k) ?? 0) + v * (1 - f));
    for (const [k, v] of c.w) w.set(k, (w.get(k) ?? 0) + v * f);
    return {
      y: b.y + (c.y - b.y) * f,
      x: q((r) => r.x ?? 0),
      z: q((r) => r.z ?? 0),
      rx: Math.max(0, q((r) => r.rx)),
      rf: Math.max(0, q((r) => r.rf)),
      rb: Math.max(0, q((r) => r.rb ?? r.rf)),
      e: q((r) => r.e ?? 2),
      w: [...w] as Weights,
    };
  };
}

const smooth = (a: number, b: number, v: number) => {
  const t = Math.min(1, Math.max(0, (v - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** How the trunk hangs together: hips, waist, ribcage. */
function trunk(y: number): Weights {
  const p = 1 - smooth(1.0, 1.12, y);
  const c = smooth(1.12, 1.3, y);
  return [[B.pelvis, p], [B.spine, Math.max(0, 1 - p - c)], [B.chest, c]];
}

// --------------------------------------------------------------------- pieces

function headRings(f: boolean): Ring[] {
  const w: Weights = [[B.head, 1]];
  const j = f ? 0.9 : 1;
  const y = 1.6;
  return [
    { y: y + 0.196, z: -0.006, rx: 0, rf: 0, w },
    { y: y + 0.19, z: -0.005, rx: 0.03, rf: 0.032, rb: 0.036, w },
    { y: y + 0.172, z: -0.002, rx: 0.055, rf: 0.058, rb: 0.068, w },
    { y: y + 0.145, z: 0.002, rx: 0.0705, rf: 0.076, rb: 0.09, w },
    { y: y + 0.112, z: 0.006, rx: 0.0755, rf: 0.084, rb: 0.102, w },
    { y: y + 0.082, z: 0.008, rx: 0.0745, rf: 0.086, rb: 0.103, e: 2.1, w },
    { y: y + 0.055, z: 0.01, rx: 0.072, rf: 0.081, rb: 0.096, e: 2.15, w },
    { y: y + 0.028, z: 0.012, rx: 0.067 * j, rf: 0.08, rb: 0.08, e: 2.15, w },
    { y: y + 0.0, z: 0.014, rx: 0.06 * j, rf: 0.077, rb: 0.062, e: 2.2, w },
    { y: y - 0.024, z: 0.018, rx: 0.048 * j, rf: 0.071, rb: 0.05, e: 2.2, w },
    { y: y - 0.04, z: 0.026, rx: 0.031 * j, rf: 0.054, rb: 0.04, w },
    { y: y - 0.047, z: 0.03, rx: 0, rf: 0, w },
  ];
}

/** Distance of the head's surface from its axis, for hair and hats that sit on it. */
function headSurface(f: boolean) {
  const rings = headRings(f);
  const at = ringsAt(rings);
  return (y: number, a: number, extra: number) => {
    let i = 0;
    while (i < rings.length - 2 && rings[i + 1].y > y) i++;
    const t = i + Math.min(1, Math.max(0, (rings[i].y - y) / (rings[i].y - rings[i + 1].y)));
    const q = at(t);
    const c = Math.cos(a);
    const s = Math.sin(a);
    return new THREE.Vector3(q.x + c * (q.rx + extra), y, q.z + s * ((s > 0 ? q.rf : q.rb) + extra));
  };
}

function addHead(s: Skin, look: Look) {
  const d = look.detail;
  const seg = d === 2 ? 40 : d === 1 ? 18 : 10;
  const per = d === 2 ? 4 : d === 1 ? 2 : 1;
  const H = B.head;
  // Neck first, blending from the shoulders into the skull.
  const g = look.female ? 0.86 : 1;
  s.tube("skin", d === 2 ? 24 : 10, d === 2 ? 3 : 1, [
    { y: 1.625, z: -0.006, rx: 0.05 * g, rf: 0.05, rb: 0.058, w: [[H, 1]] },
    { y: 1.585, z: -0.01, rx: 0.053 * g, rf: 0.05, rb: 0.056, w: [[H, 0.6], [B.neck, 0.4]] },
    { y: 1.54, z: -0.018, rx: 0.056 * g, rf: 0.05, rb: 0.055, w: [[B.neck, 0.85], [B.chest, 0.15]] },
    { y: 1.495, z: -0.022, rx: 0.07 * g, rf: 0.055, rb: 0.062, w: [[B.neck, 0.35], [B.chest, 0.65]] },
    { y: 1.45, z: -0.02, rx: 0.1, rf: 0.06, rb: 0.07, w: [[B.chest, 1]] },
  ]);
  s.tube("skin", seg, per, headRings(look.female), {
    // eye sockets, cheekbones and a hint of jaw
    bump: d === 0 ? undefined : (a, y) => {
      const front = Math.sin(a);
      if (front < 0.2) return 0;
      const x = Math.cos(a);
      const h = y - 1.6;
      const eye = Math.exp(-(((Math.abs(x) - 0.42) / 0.2) ** 2) - ((h - 0.083) / 0.014) ** 2);
      const cheek = Math.exp(-(((Math.abs(x) - 0.55) / 0.22) ** 2) - ((h - 0.05) / 0.018) ** 2);
      return -0.085 * eye + 0.028 * cheek;
    },
  });
  const surf = headSurface(look.female);
  if (d > 0) {
    // nose, ears
    const nose = look.female ? 0.85 : 1;
    s.tube("skin", 8, 2, [
      { y: 1.688, z: 0.088, rx: 0.004, rf: 0.004, w: [[H, 1]] },
      { y: 1.67, z: 0.09, rx: 0.0075 * nose, rf: 0.012, rb: 0.01, w: [[H, 1]] },
      { y: 1.65, z: 0.092, rx: 0.0115 * nose, rf: 0.021 * nose, rb: 0.012, w: [[H, 1]] },
      { y: 1.641, z: 0.092, rx: 0.013 * nose, rf: 0.019 * nose, rb: 0.012, w: [[H, 1]] },
      { y: 1.634, z: 0.088, rx: 0.006, rf: 0.006, w: [[H, 1]] },
    ]);
    for (const m of [-1, 1]) {
      s.ball("skin", H, m * 0.0765, 1.664, -0.004, 0.0075, 0.03, 0.018, d === 2 ? 12 : 6);
      s.ball("white", H, m * 0.0315, 1.682, 0.0775, 0.0115, 0.0068, 0.0088, d === 2 ? 14 : 6);
      s.ball("iris", H, m * 0.0315, 1.6825, 0.0832, 0.0056, 0.0058, 0.0042, d === 2 ? 12 : 6);
      if (d === 2) s.ball("skin", H, m * 0.0315, 1.6885, 0.0778, 0.0136, 0.0058, 0.0104, 14);
      s.ball("hair", H, m * 0.034, 1.7015, 0.0868, 0.0175, 0.0031, 0.006, d === 2 ? 10 : 6);
    }
    s.ball("lip", H, 0, 1.6165, 0.0875, 0.0215, 0.0062, 0.0062, d === 2 ? 14 : 6);
  }
  if (look.glasses && d > 0) for (const m of [-1, 1]) s.ball("glass", H, m * 0.033, 1.682, 0.0935, 0.023, 0.016, 0.005, 10);

  // Hair is a second surface over the skull that stops at the hairline.
  const st = look.hairStyle;
  const covered = look.hat === "cap" || look.hat === "beanie" || look.hat === "helmet" || look.hat === "sunhat";
  if (st !== "bald") {
    const cols = d === 2 ? 48 : d === 1 ? 20 : 10;
    const rows = d === 2 ? 14 : d === 1 ? 7 : 4;
    const long = st === "long";
    const thick = covered ? 0.006 : st === "curly" ? 0.028 : st === "swept" ? 0.017 : st === "long" ? 0.018 : 0.012;
    s.sheet("hair", cols, rows, (i, j) => {
      const a = (i / cols) * Math.PI * 2;
      const front = Math.sin(a);
      const t = j / rows;
      const back = smooth(-0.1, -0.75, front);
      const face = smooth(0.35, 0.8, front);
      // front hairline, above the ears, nape
      const edge = 1.6 + (long ? 0.03 : 0.07) + face * 0.075 - back * (long ? 0.2 : 0.07) - (long ? (1 - face) * (1 - back) * 0.12 : 0);
      const crown = covered ? Math.max(edge + 0.004, 1.6 + 0.118 - 0.02 * back) : 1.797;
      const y = crown - (crown - edge) * t ** 0.8;
      const tuft = st === "curly" ? 0.0075 * Math.sin(a * 9 + t * 14) * Math.sin(a * 5 - t * 21) : 0.0024 * Math.sin(a * 23 + t * 7) + 0.0018 * Math.sin(a * 41 - t * 4);
      const quiff = st === "swept" ? 0.02 * smooth(0.2, 0.95, front) * smooth(0.95, 0.45, t) : 0;
      const taper = 1 - 0.75 * smooth(0.72, 1, t) * (long ? 0.3 : 1);
      const p = surf(Math.max(1.5, y), a, ((thick + tuft + (covered ? 0 : quiff)) * taper + 0.001) * (covered ? 1 : smooth(-0.001, 0.1, t)));
      p.y = y + (covered ? 0 : (thick * 0.75 + quiff * 0.7) * (1 - t) ** 1.6);
      if (long && y < 1.6) {
        // falls onto the shoulders instead of following the jaw
        const drop = smooth(1.6, 1.42, y);
        p.x = Math.cos(a) * (0.082 + drop * 0.02);
        p.z = 0.0 + front * (0.088 + drop * 0.012) - drop * 0.028;
      }
      return { p, w: long && y < 1.56 ? [[H, 0.55], [B.neck, 0.45]] : [[H, 1]], shade: 0.86 + 0.26 * (0.5 + 0.5 * Math.sin(a * 31 + t * 9)) * (1 - t * 0.4) };
    });
    if (st === "bun" && !covered) s.ball("hair", H, 0, 1.73, -0.125, 0.04, 0.038, 0.036, d === 2 ? 16 : 8);
  }
  if (look.beard && d > 0)
    s.sheet("hair", 16, 4, (i, j) => {
      const a = Math.PI * (0.5 + 0.78 * (i / 16 - 0.5));
      const y = 1.622 - (j / 4) * 0.066 + 0.03 * Math.abs(i / 8 - 1) ** 2;
      return { p: surf(Math.max(1.557, y), a, 0.0065), w: [[H, 1]] };
    }, { open: true });

  const hat = look.hat;
  if (hat === "band")
    s.sheet("hat", 28, 4, (i, j) => surfPoint(surf, 1.735 - (j / 4) * 0.026, (i / 28) * Math.PI * 2, 0.0125 + 0.003 * Math.sin((j / 4) * Math.PI), H));
  if (hat === "cap" || hat === "beanie" || hat === "helmet") {
    const cols = d === 0 ? 10 : 28;
    const bulk = hat === "helmet" ? 0.026 : hat === "beanie" ? 0.017 : 0.014;
    s.sheet("hat", cols, 8, (i, j) => {
      const a = (i / cols) * Math.PI * 2;
      const t = j / 8;
      const edge = 1.6 + (hat === "beanie" ? 0.088 : 0.108) + 0.012 * Math.sin(a) - (hat === "beanie" ? 0.025 * smooth(0, -1, Math.sin(a)) : 0.02 * smooth(0, -1, Math.sin(a)));
      const y = 1.8 - (1.8 - edge) * t ** 0.75;
      const p = surf(Math.min(1.795, y), a, bulk * smooth(0, 0.25, t) + 0.002);
      p.y = y + bulk * (1 - t) * 1.1;
      return { p, w: [[H, 1]], shade: 0.94 + 0.1 * (hat === "beanie" ? Math.sin(a * 24) * 0.5 : 0) };
    }, { fabric: hat !== "helmet" });
  }
  if (hat === "cap")
    for (const under of [false, true])
      s.sheet("hat", 14, 5, (i, j) => {
        const a = Math.PI * (0.5 + 0.62 * (i / 14 - 0.5));
        const out = 0.012 + (j / 5) * 0.075 * Math.cos((i / 14 - 0.5) * 2.2);
        const p = surf(1.7, a, out);
        p.y = 1.713 - (j / 5) * 0.014 - Math.abs(i / 7 - 1) ** 2 * 0.02 - (under ? 0.004 * (1 - j / 5) : 0);
        return { p, w: [[H, 1]], shade: under ? 0.7 : 1 };
      }, { open: true, flip: under });
  if (hat === "sunhat")
    for (const under of [false, true])
    s.sheet("hat", 32, 14, (i, j) => {
      const a = (i / 32) * Math.PI * 2;
      const t = under ? 0.55 + 0.45 * (j / 14) : j / 14;
      let p: THREE.Vector3;
      if (t < 0.6) {
        const k = t / 0.6;
        p = surf(Math.min(1.795, 1.8 - 0.085 * k ** 0.8), a, 0.018 * smooth(0, 0.4, k));
        p.y = 1.822 - 0.098 * k ** 1.4;
      } else {
        const k = (t - 0.6) / 0.4;
        p = surf(1.715, a, 0.018 + 0.085 * k);
        p.y = 1.724 - 0.014 * k + 0.008 * Math.sin(a * 2 + 0.6) * k;
      }
      if (under) p.y -= 0.004;
      return { p, w: [[H, 1]], shade: under ? 0.72 : 0.95 + 0.05 * Math.sin(t * 60) };
    }, { fabric: true, flip: under });
}

const surfPoint = (surf: ReturnType<typeof headSurface>, y: number, a: number, extra: number, bone: number) => ({ p: surf(y, a, extra), w: [[bone, 1]] as Weights });

/** Creases where cloth bends and bunches up. */
const creases = (centre: number, spread: number, depth: number, waves: number) => (a: number, y: number) =>
  depth * 0.62 * Math.exp(-(((y - centre) / spread) ** 2)) * Math.sin((y - centre) * waves * 0.8 + Math.sin(a * 2 + centre * 9) * 2.1 + Math.sin(a + centre * 31) * 1.7) * (0.55 + 0.45 * Math.sin(a * 1 + centre * 17));

function addLegs(s: Skin, look: Look) {
  const d = look.detail;
  const cols = d === 2 ? 28 : d === 1 ? 12 : 7;
  const per = d === 2 ? 7 : d === 1 ? 2 : 1;
  const g = look.girth;
  const f = look.female;
  const hips = f ? 1.05 : 1;
  const bare = look.bottom !== "trousers";
  for (const m of [1, -1]) {
    const x = m * 0.09;
    const T = m > 0 ? B.thighL : B.thighR;
    const S = m > 0 ? B.shinL : B.shinR;
    const F = m > 0 ? B.footL : B.footR;
    const top: Weights = [[B.pelvis, 0.85], [T, 0.15]];
    const mid: Weights = [[B.pelvis, 0.4], [T, 0.6]];
    const skirt = look.bottom === "skirt";
    if (!skirt) {
      const slack = look.bottom === "shorts" ? 1.1 : 1;
      const upper: Ring[] = [
        { y: 1.0, x: m * 0.078, z: -0.004, rx: 0.082 * g * hips, rf: 0.096 * g, rb: 0.112 * g * hips, w: top },
        { y: 0.935, x: m * 0.084, z: -0.004, rx: 0.088 * g * hips, rf: 0.098 * g, rb: 0.116 * g * hips, w: mid },
        { y: 0.865, x: x * 0.97, rx: 0.0885 * g * hips * slack, rf: 0.097 * g * slack, rb: 0.107 * g * slack, w: [[T, 0.95], [B.pelvis, 0.05]] },
        { y: 0.8, x: x * 0.98, rx: 0.0855 * g * slack, rf: 0.092 * g * slack, rb: 0.099 * g * slack, w: [[T, 1]] },
        { y: 0.73, x, rx: 0.078 * g * slack, rf: 0.086 * g * slack, rb: 0.09 * g * slack, w: [[T, 1]] },
        { y: 0.62, x, rx: 0.068 * g * slack, rf: 0.076 * g * slack, rb: 0.077 * g * slack, w: [[T, 1]] },
      ];
      const lower: Ring[] = [
        { y: 0.555, x, z: 0.002, rx: 0.063, rf: 0.07, rb: 0.068, w: [[T, 0.86], [S, 0.14]] },
        { y: 0.5, x, z: 0.004, rx: 0.0605, rf: 0.067, rb: 0.063, w: [[T, 0.5], [S, 0.5]] },
        { y: 0.445, x, z: 0.002, rx: 0.059, rf: 0.06, rb: 0.066, w: [[T, 0.14], [S, 0.86]] },
        { y: 0.36, x, rx: 0.0575, rf: 0.056, rb: 0.069, w: [[S, 1]] },
        { y: 0.25, x, rx: 0.053, rf: 0.053, rb: 0.061, w: [[S, 1]] },
        { y: 0.15, x, z: -0.002, rx: 0.05, rf: 0.054, rb: 0.055, w: [[S, 1]] },
        { y: 0.088, x, z: 0.0, rx: 0.052, rf: 0.062, rb: 0.057, w: [[S, 0.8], [F, 0.2]] },
      ];
      if (look.bottom === "shorts") {
        const hem = upper.slice(0, 5).concat([{ y: 0.6, x, rx: 0.081 * g, rf: 0.09 * g, rb: 0.092 * g, w: [[T, 1]] }, { y: 0.553, x, rx: 0.083 * g, rf: 0.092 * g, rb: 0.094 * g, w: [[T, 0.95], [S, 0.05]] }]);
        s.tube("bottom", cols, per, hem, { fabric: true, bump: d ? creases(0.62, 0.12, 0.02, 60) : undefined });
      } else {
        const knee = creases(0.5, 0.075, 0.034, 95);
        const hem = creases(0.115, 0.06, 0.055, 120);
        const lap = creases(0.9, 0.05, 0.02, 80);
        s.tube("bottom", cols, per, [...upper, ...lower], { fabric: true, bump: d ? (a, y) => knee(a, y) + hem(a, y) + lap(a, y) : undefined, shade: (y, a) => 1 - 0.18 * smooth(0.9, 0.98, y) * (Math.cos(a) * m < 0 ? 1 : 0.2) });
        if (look.stripes)
          s.sheet("top2", 2, 18, (i, j) => {
            const y = 0.98 - (j / 18) * 0.88;
            const r = 0.092 - 0.04 * smooth(0.95, 0.25, y);
            return { p: new THREE.Vector3(x + m * (r + 0.002), y, (i / 2 - 0.5) * 0.026), w: y > 0.9 ? mid : y > 0.56 ? [[T, 1]] : y < 0.44 ? [[S, 1]] : [[T, (y - 0.44) / 0.12], [S, 1 - (y - 0.44) / 0.12]] };
          }, { open: true, flip: m < 0 });
      }
    }
    if (bare)
      s.tube("skin", cols, Math.min(per, 4), [
        { y: 0.62, x, rx: 0.062 * g, rf: 0.07 * g, rb: 0.068 * g, w: [[T, 1]] },
        { y: 0.555, x, z: 0.002, rx: 0.052, rf: 0.056, rb: 0.055, w: [[T, 0.86], [S, 0.14]] },
        { y: 0.5, x, z: 0.004, rx: 0.049, rf: 0.056, rb: 0.049, w: [[T, 0.5], [S, 0.5]] },
        { y: 0.445, x, rx: 0.046, rf: 0.047, rb: 0.052, w: [[T, 0.14], [S, 0.86]] },
        { y: 0.35, x, rx: 0.047, rf: 0.043, rb: 0.061, w: [[S, 1]] },
        { y: 0.24, x, rx: 0.037, rf: 0.037, rb: 0.045, w: [[S, 1]] },
        { y: 0.14, x, rx: 0.03, rf: 0.033, rb: 0.036, w: [[S, 1]] },
        { y: 0.07, x, rx: 0.034, rf: 0.045, rb: 0.038, w: [[F, 1]] },
      ]);
    addShoe(s, look, m, F, m > 0 ? B.toeL : B.toeR);
  }
  // Seat of the trousers, joining both legs.
  s.tube("bottom", cols, d === 2 ? 4 : d === 1 ? 2 : 1, [
    { y: 1.075, z: -0.004, rx: 0.149 * g, rf: 0.106 * g, rb: 0.104 * g, w: trunk(1.075) },
    { y: 1.03, z: -0.004, rx: 0.16 * g * hips, rf: 0.107 * g, rb: 0.116 * g * hips, w: [[B.pelvis, 1]] },
    { y: 0.97, z: -0.004, rx: 0.168 * g * hips, rf: 0.106 * g, rb: 0.126 * g * hips, w: [[B.pelvis, 1]] },
    { y: 0.91, z: -0.006, rx: 0.14 * g * hips, rf: 0.088 * g, rb: 0.112 * g * hips, w: [[B.pelvis, 1]] },
    { y: 0.855, z: -0.008, rx: 0.06, rf: 0.066, rb: 0.084, w: [[B.pelvis, 1]] },
    { y: 0.825, z: -0.008, rx: 0.03, rf: 0.045, rb: 0.055, w: [[B.pelvis, 1]] },
    { y: 0.818, z: -0.008, rx: 0, rf: 0, w: [[B.pelvis, 1]] },
  ], { fabric: true });
  if (look.bottom === "skirt")
    s.tube("bottom", d === 2 ? 36 : 18, 3, [
      { y: 1.07, z: -0.004, rx: 0.152 * g, rf: 0.11 * g, rb: 0.108 * g, w: trunk(1.07) },
      { y: 0.96, z: -0.004, rx: 0.178 * g, rf: 0.12 * g, rb: 0.135 * g, w: [[B.pelvis, 1]] },
      { y: 0.8, rx: 0.205, rf: 0.145, rb: 0.155, w: [[B.pelvis, 0.6], [B.thighL, 0.2], [B.thighR, 0.2]] },
      { y: 0.62, rx: 0.225, rf: 0.17, rb: 0.175, w: [[B.pelvis, 0.4], [B.thighL, 0.3], [B.thighR, 0.3]] },
      { y: 0.5, rx: 0.232, rf: 0.18, rb: 0.185, w: [[B.pelvis, 0.36], [B.thighL, 0.32], [B.thighR, 0.32]] },
    ], { fabric: true, bump: (a, y) => 0.05 * Math.sin(a * 11) * smooth(1.0, 0.55, y) });
}

function addShoe(s: Skin, look: Look, m: number, foot: number, toe: number) {
  const d = look.detail;
  const cx = m * 0.09;
  const cols = d === 2 ? 20 : d === 1 ? 10 : 6;
  const rows: Array<[z: number, rx: number, top: number, bottom: number, out: number]> = [
    [-0.082, 0, 0.045, 0.045, 0],
    [-0.077, 0.022, 0.074, 0.018, 0],
    [-0.055, 0.034, 0.102, 0.01, 0],
    [-0.015, 0.0385, 0.118, 0.01, 0],
    [0.025, 0.04, 0.108, 0.01, 0.002],
    [0.065, 0.0435, 0.084, 0.01, 0.004],
    [0.11, 0.0485, 0.066, 0.01, 0.006],
    [0.15, 0.047, 0.055, 0.011, 0.004],
    [0.183, 0.036, 0.045, 0.013, 0],
    [0.2, 0.018, 0.034, 0.018, -0.003],
    [0.204, 0, 0.026, 0.026, -0.004],
  ];
  const per = d === 2 ? 3 : 1;
  const w = (z: number): Weights => {
    const t = smooth(0.085, 0.14, z);
    return [[foot, 1 - t], [toe, t]];
  };
  const slab = (part: Part, grow: number, topY: number | null, botY: number | null, e: number, fabric: boolean) =>
    s.sheet(part, cols, (rows.length - 1) * per, (i, j) => {
      const t = j / per;
      const k = Math.min(rows.length - 2, Math.floor(t));
      const f = t - k;
      const q = (n: 0 | 1 | 2 | 3 | 4) => cr(rows[Math.max(0, k - 1)][n], rows[k][n], rows[k + 1][n], rows[Math.min(rows.length - 1, k + 2)][n], f);
      const z = q(0) * (1 + (grow - 1) * 0.35);
      const top = topY ?? q(2);
      const bot = botY ?? q(3);
      const [a, b] = squircle((i / cols) * Math.PI * 2, e);
      return { p: new THREE.Vector3(cx + m * q(4) + a * Math.max(0, q(1)) * grow, (top + bot) / 2 + (b * (top - bot)) / 2, z - 0.004), w: w(z) };
    }, { fabric });
  slab("shoe", 1, null, null, 2.5, false);
  slab("sole", 1.09, 0.028, 0, 6, false);
  if (d === 2) for (let i = 0; i < 4; i++) s.ball("lace", foot, cx + m * 0.002, 0.107 - i * 0.0115, 0.03 + i * 0.021, 0.021 + i * 0.002, 0.0032, 0.0042, 8);
}

function addTorso(s: Skin, look: Look) {
  const d = look.detail;
  const g = look.girth;
  const f = look.female;
  const cols = d === 2 ? 40 : d === 1 ? 18 : 10;
  const per = d === 2 ? 5 : d === 1 ? 2 : 1;
  const loose = { tee: 0.008, tank: 0.005, shirt: 0.009, hoodie: 0.02, jacket: 0.018, coat: 0.022, suit: 0.014, vest: 0.009 }[look.top];
  // Below the waist a top has to clear the trousers under it.
  const over = Math.max(loose, 0.012);
  const sh = f ? 0.93 : 1;
  const bust = f ? 0.018 : 0;
  const hem = { tee: 0.95, tank: 0.955, shirt: 0.95, hoodie: 0.945, jacket: 0.94, coat: 0.62, suit: 0.84, vest: 1.0 }[look.top];
  const L = loose;
  const rings: Ring[] = [
    { y: 1.528, z: -0.022, rx: 0.058, rf: 0.052, rb: 0.055, w: [[B.chest, 0.6], [B.neck, 0.4]] },
    { y: 1.515, z: -0.02, rx: 0.08, rf: 0.059, rb: 0.066, w: [[B.chest, 0.85], [B.neck, 0.15]] },
    { y: 1.493, z: -0.016, rx: 0.121 * sh + L * 0.3, rf: 0.07, rb: 0.084 + L * 0.3, w: [[B.chest, 1]] },
    { y: 1.462, z: -0.012, rx: 0.156 * sh + L * 0.35, rf: 0.086 + L * 0.4, rb: 0.1 + L * 0.5, e: 2.15, w: [[B.chest, 1]] },
    { y: 1.425, z: -0.009, rx: 0.168 * sh + L * 0.4, rf: 0.1 + L * 0.7, rb: 0.11 + L * 0.7, e: 2.25, w: [[B.chest, 1]] },
    { y: 1.375, z: -0.006, rx: 0.176 * sh * g + L, rf: 0.114 * g + L + bust * 0.6, rb: 0.115 * g + L, e: 2.3, w: trunk(1.375) },
    { y: 1.3, z: -0.004, rx: 0.166 * sh * g + L, rf: 0.115 * g + L + bust, rb: 0.108 * g + L, e: 2.25, w: trunk(1.3) },
    { y: 1.2, z: -0.004, rx: (f ? 0.14 : 0.153) * g + L, rf: 0.106 * g + L, rb: 0.098 * g + L, w: trunk(1.2) },
    { y: 1.11, z: -0.004, rx: (f ? 0.135 : 0.149) * g + L * 1.1, rf: 0.104 * g + L * 1.1, rb: 0.098 * g + L * 1.1, w: trunk(1.11) },
    { y: 1.03, z: -0.004, rx: (f ? 0.168 : 0.163) * g + over, rf: 0.109 * g + over, rb: 0.12 * g + over, w: trunk(1.03) },
  ];
  if (hem < 1.0) rings.push({ y: Math.max(hem, 0.95), z: -0.004, rx: (f ? 0.18 : 0.172) * g + over, rf: 0.11 * g + over, rb: 0.13 * g + over, w: [[B.pelvis, 1]] });
  if (hem < 0.9) rings.push({ y: 0.85, z: -0.004, rx: 0.176 * g + L, rf: 0.118 * g + L, rb: 0.128 * g + L, w: [[B.pelvis, 0.8], [B.thighL, 0.1], [B.thighR, 0.1]] });
  if (hem < 0.8) rings.push({ y: 0.73, rx: 0.184 * g + L, rf: 0.128 + L, rb: 0.137 + L, w: [[B.pelvis, 0.56], [B.thighL, 0.22], [B.thighR, 0.22]] }, { y: hem, rx: 0.192 * g + L, rf: 0.14 + L, rb: 0.148 + L, w: [[B.pelvis, 0.44], [B.thighL, 0.28], [B.thighR, 0.28]] });
  // The edge folds inwards so that no hem looks like cut paper.
  const last = rings[rings.length - 1];
  rings.push({ ...last, y: last.y - 0.006, rx: last.rx * 0.94, rf: last.rf * 0.92, rb: (last.rb ?? last.rf) * 0.92 });
  const waist = creases(1.1, 0.075, 0.03, 85);
  const under = creases(1.33, 0.05, 0.012, 70);
  s.tube("top", cols, per, rings, { fabric: true, bump: d ? (a, y) => waist(a, y) + under(a, y) : undefined, shade: (y, a) => 1 - 0.14 * smooth(1.28, 1.4, y) * smooth(0.75, 1, Math.abs(Math.cos(a))) });

  const front = (y: number) => {
    const at = ringsAt(rings);
    let i = 0;
    while (i < rings.length - 2 && rings[i + 1].y > y) i++;
    const q = at(i + Math.min(1, Math.max(0, (rings[i].y - y) / Math.max(1e-4, rings[i].y - rings[i + 1].y))));
    return q;
  };
  const chestW = (y: number): Weights => trunk(Math.max(1.05, y));

  if (look.top === "hoodie" || look.top === "jacket" || look.top === "coat") {
    // Collar or lowered hood round the neck.
    const hood = look.top === "hoodie";
    const n = d === 2 ? 28 : 12;
    const ring = d === 2 ? 12 : 6;
    s.sheet("top", ring, n, (i, j) => {
      const a = Math.PI * (0.5 + 0.12) + (j / n) * Math.PI * (2 - 0.24);
      const back = smooth(0.1, -0.9, Math.sin(a));
      const r = hood ? 0.017 + 0.027 * back : 0.012;
      const c = new THREE.Vector3(Math.cos(a) * (0.072 + 0.012 * back), 1.5 + (hood ? 0.018 * back : 0.018) - 0.02 * (1 - back), -0.016 + Math.sin(a) * (0.068 + (hood ? 0.026 * back : 0)));
      const out = new THREE.Vector3(Math.cos(a), 0, Math.sin(a));
      const t = (i / ring) * Math.PI * 2;
      return { p: c.addScaledVector(out, Math.cos(t) * r).add(new THREE.Vector3(0, Math.sin(t) * r * (hood ? 1.15 : 1.9), 0)), w: [[B.chest, 0.75], [B.neck, 0.25]] };
    }, { fabric: true });
    if (hood) {
      s.tube("top", d === 2 ? 22 : 10, d === 2 ? 4 : 1, [
        { y: 1.525, z: -0.092, rx: 0, rf: 0, w: [[B.chest, 1]] },
        { y: 1.515, z: -0.095, rx: 0.062, rf: 0.026, rb: 0.026, w: [[B.chest, 1]] },
        { y: 1.47, z: -0.112, rx: 0.098, rf: 0.036, rb: 0.038, w: [[B.chest, 1]] },
        { y: 1.42, z: -0.118, rx: 0.09, rf: 0.03, rb: 0.036, w: [[B.chest, 1]] },
        { y: 1.375, z: -0.114, rx: 0.055, rf: 0.02, rb: 0.024, w: [[B.chest, 1]] },
        { y: 1.355, z: -0.108, rx: 0, rf: 0, w: [[B.chest, 1]] },
      ], { fabric: true, bump: d ? creases(1.44, 0.06, 0.09, 70) : undefined });
      if (d === 2) {
        for (const m of [-1, 1]) s.strap("lace", [[m * 0.03, 1.482, 0.07], [m * 0.036, 1.43, 0.112], [m * 0.038, 1.365, 0.142]], 0.007, 0.007, chestW, 8, false);
        // front pocket
        s.sheet("top2", 14, 5, (i, j) => {
          const y = 1.135 - (j / 5) * 0.13;
          const a = Math.PI * (0.5 + (0.5 + 0.2 * smooth(0, 0.5, j / 5)) * 0.72 * (i / 14 - 0.5));
          const q = front(y);
          return { p: new THREE.Vector3(q.x + Math.cos(a) * (q.rx + 0.007), y, q.z + Math.sin(a) * (q.rf + 0.007)), w: chestW(y) };
        }, { open: true, fabric: true });
      }
    } else if (d > 0) {
      // zip
      s.sheet("metal", 1, 14, (i, j) => {
        const y = 1.49 - (j / 14) * (1.49 - Math.max(hem + 0.02, 0.66));
        const q = front(y);
        return { p: new THREE.Vector3((i - 0.5) * 0.012, y, q.z + q.rf + 0.0025), w: y > 1 ? chestW(y) : [[B.pelvis, 1]] };
      }, { open: true, flip: true });
    }
    if (look.top === "jacket" && look.bag === "courier")
      s.sheet("top2", cols, 2, (i, j) => {
        const q = front(1.245 - j * 0.02);
        const a = (i / cols) * Math.PI * 2;
        return { p: new THREE.Vector3(q.x + Math.cos(a) * (q.rx + 0.004), 1.245 - j * 0.02, q.z + Math.sin(a) * ((Math.sin(a) > 0 ? q.rf : q.rb) + 0.004)), w: chestW(1.23) };
      });
  }
  if ((look.top === "suit" || look.top === "shirt") && d > 0) {
    // shirt front, collar and tie
    const open = look.top === "suit";
    s.sheet(open ? "top2" : "top", 8, 8, (i, j) => {
      const t = j / 8;
      const y = 1.495 - t * (open ? 0.2 : 0.02);
      const q = front(y);
      const half = open ? 0.05 * (1 - t) + 0.002 : 0.05;
      const x = (i / 8 - 0.5) * 2 * half;
      return { p: new THREE.Vector3(x, y, q.z + q.rf * Math.sqrt(Math.max(0, 1 - (x / q.rx) ** 2)) + 0.004), w: chestW(y) };
    }, { open: true, flip: true, fabric: true });
    s.sheet("top2", 20, 3, (i, j) => {
      const a = Math.PI * 0.6 + (i / 20) * Math.PI * 1.8;
      const t = j / 3;
      return { p: new THREE.Vector3(Math.cos(a) * (0.062 + 0.012 * t), 1.535 - 0.035 * t, -0.018 + Math.sin(a) * (0.06 + 0.014 * t)), w: [[B.neck, 0.5], [B.chest, 0.5]] };
    }, { open: true, fabric: true });
    if (open) {
      s.sheet("lip", 2, 6, (i, j) => {
        const y = 1.485 - (j / 6) * 0.16;
        const q = front(y);
        return { p: new THREE.Vector3((i / 2 - 0.5) * (0.016 + 0.014 * (j / 6)), y, q.z + q.rf + 0.008), w: chestW(y) };
      }, { open: true, flip: true });
      for (const m of [-1, 1])
        s.sheet("top", 3, 7, (i, j) => {
          const t = j / 7;
          const y = 1.5 - t * 0.21;
          const q = front(y);
          const x = m * (0.05 * (1 - t) + 0.003 + (i / 3) * 0.045 * Math.sin(Math.PI * Math.min(1, t * 1.15)) ** 0.7);
          return { p: new THREE.Vector3(x, y, q.z + q.rf * Math.sqrt(Math.max(0, 1 - (x / q.rx) ** 2)) + 0.009), w: chestW(y), shade: 1.12 };
        }, { open: true, flip: m > 0, fabric: true });
    }
  }
  if (look.top === "vest") {
    s.tube("top2", cols, 3, [
      { y: 1.455, z: -0.01, rx: 0.135, rf: 0.1, rb: 0.112, e: 2.4, w: [[B.chest, 1]] },
      { y: 1.4, z: -0.006, rx: 0.17, rf: 0.132, rb: 0.136, e: 2.7, w: [[B.chest, 1]] },
      { y: 1.3, z: -0.004, rx: 0.183, rf: 0.142, rb: 0.136, e: 2.8, w: trunk(1.3) },
      { y: 1.2, z: -0.004, rx: 0.178, rf: 0.136, rb: 0.128, e: 2.7, w: trunk(1.2) },
      { y: 1.11, z: -0.004, rx: 0.172, rf: 0.128, rb: 0.122, e: 2.6, w: trunk(1.11) },
    ], { fabric: true });
    for (const [x, y] of [[-0.085, 1.21], [0, 1.21], [0.085, 1.21], [-0.075, 1.345], [0.075, 1.345]]) box(s, "bag", chestW(y), x, y, 0.148, 0.068, 0.085, 0.034);
    if (hem >= 1) s.tube("top", cols, 2, [{ y: 1.12, z: -0.004, rx: 0.16, rf: 0.115, rb: 0.108, w: trunk(1.12) }, { y: 1.03, z: -0.004, rx: 0.172, rf: 0.118, rb: 0.127, w: [[B.pelvis, 1]] }, { y: 0.96, z: -0.004, rx: 0.178, rf: 0.118, rb: 0.136, w: [[B.pelvis, 1]] }], { fabric: true });
  }
}

function addArms(s: Skin, look: Look) {
  const d = look.detail;
  const g = 0.9 + 0.1 * look.girth;
  const cols = d === 2 ? 22 : d === 1 ? 10 : 6;
  const per = d === 2 ? 5 : d === 1 ? 2 : 1;
  const slim = look.female ? 0.86 : 1;
  const cut = { tee: 1.25, tank: 2, shirt: look.detail === 2 ? 1.22 : 0.93, hoodie: 0.915, jacket: 0.92, coat: 0.915, suit: 0.93, vest: 1.2 }[look.top];
  const L = { tee: 0.007, tank: 0, shirt: 0.006, hoodie: 0.013, jacket: 0.011, coat: 0.014, suit: 0.009, vest: 0.007 }[look.top];
  for (const m of [1, -1]) {
    const x = m * 0.178;
    const C = m > 0 ? B.clavL : B.clavR;
    const A = m > 0 ? B.armL : B.armR;
    const E = m > 0 ? B.foreL : B.foreR;
    const z = -0.008;
    const joint: Weights = [[C, 0.45], [A, 0.55]];
    const arm: Ring[] = [
      { y: 1.482, x: m * 0.128, z, rx: 0, rf: 0, w: [[C, 0.9], [A, 0.1]] },
      { y: 1.478, x: m * 0.134, z, rx: 0.024, rf: 0.03, w: [[C, 0.8], [A, 0.2]] },
      { y: 1.462, x: m * 0.15, z, rx: 0.042 * slim, rf: 0.047, w: joint },
      { y: 1.432, x: m * 0.168, z, rx: 0.05 * slim * g, rf: 0.057 * slim, w: [[C, 0.3], [A, 0.7]] },
      { y: 1.385, x: x * 0.99, z, rx: 0.051 * slim * g, rf: 0.059 * slim, w: [[C, 0.06], [A, 0.94]] },
      { y: 1.32, x, z, rx: 0.048 * slim * g, rf: 0.055 * slim, w: [[A, 1]] },
      { y: 1.26, x, z, rx: 0.045 * slim * g, rf: 0.049 * slim, w: [[A, 1]] },
      { y: 1.205, x, z, rx: 0.043 * slim, rf: 0.046 * slim, w: [[A, 0.85], [E, 0.15]] },
      { y: 1.158, x, z, rx: 0.041 * slim, rf: 0.043 * slim, w: [[A, 0.5], [E, 0.5]] },
      { y: 1.11, x, z, rx: 0.041 * slim, rf: 0.044 * slim, w: [[A, 0.12], [E, 0.88]] },
      { y: 1.04, x, z, rx: 0.037 * slim, rf: 0.04 * slim, w: [[E, 1]] },
      { y: 0.97, x, z, rx: 0.029 * slim, rf: 0.032 * slim, w: [[E, 1]] },
      { y: 0.915, x, z, rx: 0.0235 * slim, rf: 0.029 * slim, w: [[E, 1]] },
    ];
    if (cut < 1.5) {
      const sleeve = arm.filter((r) => r.y > cut + 0.02).map((r) => ({ ...r, rx: r.rx + (r.rx ? L : 0), rf: r.rf + (r.rf ? L : 0) }));
      const end = arm.reduce((a, b) => (Math.abs(b.y - cut) < Math.abs(a.y - cut) ? b : a));
      const cuff = cut < 1 ? Math.max(0.036, end.rx + L * 0.8) : end.rx + L * 1.6;
      sleeve.push({ ...end, y: cut, rx: cuff, rf: cuff * 1.06 }, { ...end, y: cut - 0.005, rx: cuff * 0.86, rf: cuff * 0.92 });
      const elbow = creases(1.158, 0.06, 0.06, 105);
      const wrist = creases(0.95, 0.045, 0.05, 130);
      const pit = creases(1.4, 0.05, 0.03, 80);
      s.tube("top", cols, per, sleeve, { fabric: true, bump: d ? (a, y) => elbow(a, y) + wrist(a, y) + pit(a, y) : undefined, shade: (y, a) => 1 - 0.2 * smooth(1.45, 1.38, y) * smooth(1.2, 1.36, y) * (Math.cos(a) * m < -0.3 ? 1 : 0) });
      if (look.top === "suit" && d > 0) s.tube("top2", cols, 1, [{ y: 0.94, x, z, rx: 0.032, rf: 0.036, w: [[E, 1]] }, { y: 0.917, x, z, rx: 0.031, rf: 0.036, w: [[E, 1]] }]);
      if (look.bag === "courier") s.tube("top2", cols, 1, [{ y: 1.3, x, z, rx: 0.069, rf: 0.072, w: [[A, 1]] }, { y: 1.28, x, z, rx: 0.068, rf: 0.071, w: [[A, 1]] }]);
    }
    if (cut > 1) s.tube("skin", cols, Math.min(per, 4), cut > 1.5 ? arm : arm.filter((r) => r.y < cut + 0.05));
    addHand(s, look, m);
  }
  if (look.top === "tank" && look.detail === 2)
    for (const m of [-1, 1]) s.strap("top", [[m * 0.115, 1.4, 0.105], [m * 0.128, 1.485, 0.02], [m * 0.12, 1.42, -0.105]], 0.075, 0.012, () => [[B.chest, 0.8], [m > 0 ? B.clavL : B.clavR, 0.2]], 14);
}

function addHand(s: Skin, look: Look, m: number) {
  const d = look.detail;
  const x = m * 0.178;
  const H = m > 0 ? B.handL : B.handR;
  const F1 = m > 0 ? B.fingL1 : B.fingR1;
  const F2 = m > 0 ? B.fingL2 : B.fingR2;
  const T = m > 0 ? B.thumbL : B.thumbR;
  const E = m > 0 ? B.foreL : B.foreR;
  const k = look.female ? 0.88 : 1;
  s.tube("skin", d === 2 ? 18 : 8, d === 2 ? 3 : 1, [
    { y: 0.925, x, z: -0.008, rx: 0.021 * k, rf: 0.028 * k, w: [[E, 0.6], [H, 0.4]] },
    { y: 0.9, x, z: -0.006, rx: 0.0195 * k, rf: 0.03 * k, w: [[H, 1]] },
    { y: 0.865, x, z: -0.004, rx: 0.0185 * k, rf: 0.04 * k, rb: 0.038 * k, e: 2.4, w: [[H, 1]] },
    { y: 0.83, x, z: -0.005, rx: 0.0165 * k, rf: 0.0405 * k, rb: 0.0385 * k, e: 2.6, w: [[H, 0.75], [F1, 0.25]] },
    { y: 0.813, x, z: -0.005, rx: 0.011 * k, rf: 0.036 * k, w: [[F1, 1]] },
    { y: 0.806, x, z: -0.005, rx: 0, rf: 0, w: [[F1, 1]] },
  ]);
  if (d === 2) {
    const fingers: Array<[number, number, number]> = [[0.0245, 0.074, 0.0088], [0.0045, 0.082, 0.0092], [-0.0155, 0.076, 0.0086], [-0.0345, 0.06, 0.0076]];
    for (const [z, len, r] of fingers) {
      const top = 0.828;
      s.tube("skin", 9, 3, [
        { y: top, x, z: z - 0.004, rx: r * 1.02, rf: r * 1.05, w: [[F1, 1]] },
        { y: top - len * 0.45, x, z: z - 0.004, rx: r, rf: r, w: [[F1, 0.6], [F2, 0.4]] },
        { y: top - len * 0.58, x, z: z - 0.004, rx: r * 0.96, rf: r * 0.98, w: [[F1, 0.2], [F2, 0.8]] },
        { y: top - len * 0.93, x, z: z - 0.004, rx: r * 0.86, rf: r * 0.86, w: [[F2, 1]] },
        { y: top - len, x, z: z - 0.004, rx: 0, rf: 0, w: [[F2, 1]] },
      ]);
    }
  } else
    s.tube("skin", 7, 1, [
      { y: 0.83, x, z: -0.005, rx: 0.0125 * k, rf: 0.037 * k, e: 2.6, w: [[F1, 1]] },
      { y: 0.79, x, z: -0.004, rx: 0.0115 * k, rf: 0.035 * k, e: 2.6, w: [[F1, 0.5], [F2, 0.5]] },
      { y: 0.755, x, z: -0.004, rx: 0.009 * k, rf: 0.028 * k, w: [[F2, 1]] },
      { y: 0.748, x, z: -0.004, rx: 0, rf: 0, w: [[F2, 1]] },
    ]);
  if (d > 0)
    s.tube("skin", 8, d === 2 ? 3 : 1, [
      { y: 0.898, x: x - m * 0.004, z: 0.016, rx: 0.011, rf: 0.012, w: [[H, 0.7], [T, 0.3]] },
      { y: 0.872, x: x - m * 0.007, z: 0.033, rx: 0.0118, rf: 0.0118, w: [[T, 1]] },
      { y: 0.845, x: x - m * 0.009, z: 0.043, rx: 0.0102, rf: 0.0102, w: [[T, 1]] },
      { y: 0.82, x: x - m * 0.01, z: 0.048, rx: 0.0088, rf: 0.0088, w: [[T, 1]] },
      { y: 0.812, x: x - m * 0.01, z: 0.049, rx: 0, rf: 0, w: [[T, 1]] },
    ]);
}

function box(s: Skin, part: Part, w: Weights, x: number, y: number, z: number, sx: number, sy: number, sz: number, e = 7, seg = 16) {
  s.tube(part, seg, 2, [
    { y: y + sy / 2, x, z, rx: 0, rf: 0, w },
    { y: y + sy / 2 - 0.001, x, z, rx: sx * 0.44, rf: sz * 0.42, e, w },
    { y: y + sy / 2 - Math.min(sy, sz) * 0.16, x, z, rx: sx / 2, rf: sz / 2, e, w },
    { y: y - sy / 2 + Math.min(sy, sz) * 0.16, x, z, rx: sx / 2, rf: sz / 2, e, w },
    { y: y - sy / 2 + 0.001, x, z, rx: sx * 0.44, rf: sz * 0.42, e, w },
    { y: y - sy / 2, x, z, rx: 0, rf: 0, w },
  ], { fabric: true });
}

function addBag(s: Skin, look: Look) {
  const d = look.detail;
  const upper = (y: number): Weights => trunk(Math.max(1.12, y));
  if (look.bag === "backpack") {
    const thick = look.top === "hoodie" ? 0.02 : 0.008;
    const from = s.pos.length / 3;
    s.tube("bag", d === 2 ? 28 : 12, d === 2 ? 4 : 2, [
      { y: 1.47, z: -0.17 - thick, rx: 0, rf: 0, w: [[B.chest, 1]] },
      { y: 1.462, z: -0.17 - thick, rx: 0.085, rf: 0.03, rb: 0.03, e: 3, w: [[B.chest, 1]] },
      { y: 1.41, z: -0.178 - thick, rx: 0.132, rf: 0.055, rb: 0.058, e: 3.4, w: [[B.chest, 1]] },
      { y: 1.28, z: -0.183 - thick, rx: 0.146, rf: 0.064, rb: 0.072, e: 3.6, w: upper(1.3) },
      { y: 1.13, z: -0.18 - thick, rx: 0.146, rf: 0.064, rb: 0.077, e: 3.6, w: upper(1.2) },
      { y: 1.055, z: -0.176 - thick, rx: 0.13, rf: 0.056, rb: 0.06, e: 3.2, w: upper(1.16) },
      { y: 1.04, z: -0.176 - thick, rx: 0, rf: 0, w: upper(1.16) },
    ], { fabric: true });
    if (d > 0) {
      box(s, "strap", upper(1.19), 0, 1.165, -0.262 - thick, 0.2, 0.15, 0.036, 5, 20);
      if (d === 2) {
        box(s, "metal", upper(1.24), 0.072, 1.232, -0.283 - thick, 0.02, 0.006, 0.004, 4, 8);
        s.strap("hat", [[-0.052, 1.335, -0.256 - thick], [0, 1.332, -0.26 - thick], [0.052, 1.335, -0.256 - thick]], 0.016, 0.004, () => [[B.chest, 1]], 8, false);
        s.pack = { from, to: s.pos.length / 3, back: -0.118 - thick };
      }
      for (const m of [-1, 1])
        s.strap("strap", [[m * 0.085, 1.44, -0.13 - thick], [m * 0.1, 1.503 + thick * 0.4, -0.05], [m * 0.108, 1.487 + thick * 0.4, 0.035], [m * 0.115, 1.4, 0.112 + thick], [m * 0.13, 1.3, 0.112 + thick], [m * 0.17, 1.19, 0.045], [m * 0.158, 1.12, -0.07], [m * 0.13, 1.09, -0.13 - thick]], 0.042, 0.012, (y) => (y > 1.42 ? [[B.chest, 0.85], [m > 0 ? B.clavL : B.clavR, 0.15]] : upper(y)), d === 2 ? 34 : 14);
    }
  }
  if (look.bag === "courier") {
    box(s, "bag", [[B.chest, 0.8], [B.spine, 0.2]], 0, 1.285, -0.33, 0.38, 0.42, 0.33, 14, 32);
    s.sheet("top2", 2, 2, (i, j) => ({ p: new THREE.Vector3((i / 2 - 0.5) * 0.24, 1.36 - (j / 2) * 0.13, -0.4968), w: [[B.chest, 0.8], [B.spine, 0.2]] }), { open: true });
    s.tube("top2", 32, 1, [{ y: 1.14, z: -0.33, rx: 0.1915, rf: 0.1665, e: 14, w: [[B.chest, 0.8], [B.spine, 0.2]] }, { y: 1.115, z: -0.33, rx: 0.1915, rf: 0.1665, e: 14, w: [[B.chest, 0.8], [B.spine, 0.2]] }]);
    for (const m of [-1, 1])
      s.strap("strap", [[m * 0.1, 1.44, -0.15], [m * 0.108, 1.507, -0.05], [m * 0.112, 1.492, 0.035], [m * 0.118, 1.4, 0.126], [m * 0.135, 1.3, 0.125], [m * 0.176, 1.18, 0.045], [m * 0.16, 1.12, -0.09], [m * 0.13, 1.1, -0.15]], 0.05, 0.014, (y) => (y > 1.42 ? [[B.chest, 0.85], [m > 0 ? B.clavL : B.clavR, 0.15]] : upper(y)), 30);
  }
  if (look.bag === "satchel") {
    const hip: Weights = [[B.pelvis, 0.8], [B.spine, 0.2]];
    const bulk = look.top === "coat" || look.top === "hoodie" ? 0.028 : 0.014;
    box(s, "bag", hip, -0.225 - bulk, 0.985, -0.02, 0.075, 0.23, 0.3, 6, 18);
    if (d > 0) {
      s.strap("strap", [[-0.215 - bulk, 1.09, 0.09], [-0.12, 1.24, 0.118 + bulk], [0.03, 1.385, 0.125 + bulk], [0.115, 1.488 + bulk * 0.4, 0.02], [0.09, 1.42, -0.118 - bulk], [-0.04, 1.27, -0.118 - bulk], [-0.17, 1.13, -0.1 - bulk], [-0.215 - bulk, 1.09, -0.09]], 0.034, 0.009, (y) => (y < 1.12 ? hip : trunk(y)), d === 2 ? 34 : 16);
    }
  }
  if (look.bag === "camera") {
    const w = trunk(1.2);
    box(s, "bag", w, 0, 1.205, 0.155, 0.13, 0.082, 0.05, 6, 16);
    const lens: Array<[number, number]> = [[0.17, 0.03], [0.205, 0.03], [0.212, 0.027], [0.21, 0.02], [0.2, 0]];
    s.sheet("strap", 18, lens.length - 1, (i, j) => {
      const a = (i / 18) * Math.PI * 2;
      return { p: new THREE.Vector3(Math.cos(a) * lens[j][1], 1.202 + Math.sin(a) * lens[j][1], lens[j][0]), w };
    });
    s.strap("strap", [[-0.06, 1.23, 0.14], [-0.075, 1.36, 0.122], [-0.075, 1.475, 0.045], [-0.05, 1.525, -0.055], [0, 1.535, -0.09], [0.05, 1.525, -0.055], [0.075, 1.475, 0.045], [0.075, 1.36, 0.122], [0.06, 1.23, 0.14]], 0.022, 0.006, (y) => trunk(y), 34);
  }
}

// ------------------------------------------------------------------ the figure

let cloth: THREE.DataTexture | null = null;
/** Cloth is never flat: soft folds with a fine weave on top. */
function clothBump(): THREE.DataTexture {
  if (cloth) return cloth;
  const n = 256;
  const data = new Uint8Array(n * n * 4);
  const r = seeded(5);
  const waves = Array.from({ length: 22 }, () => ({ fx: Math.round((r() - 0.5) * 9), fy: Math.round(1 + r() * 6), p: r() * 7, a: 0.5 + r() * 0.5 }));
  for (let y = 0; y < n; y++)
    for (let x = 0; x < n; x++) {
      const u = (x / n) * Math.PI * 2;
      const v = (y / n) * Math.PI * 2;
      let f = 0;
      let sum = 0;
      for (const w of waves) {
        const a = w.a / (1 + Math.hypot(w.fx, w.fy) * 0.35);
        // Sharp on top, wide in the valley: that is what a fold looks like.
        f += a * (1 - Math.abs(Math.sin(0.5 * (u * w.fx + v * w.fy + w.p + 0.8 * Math.sin(v * 2 + u + w.p)))));
        sum += a;
      }
      data.fill(Math.round(Math.min(1, (f / sum) * 1.35) * 255), (y * n + x) * 4, (y * n + x) * 4 + 3);
      data[(y * n + x) * 4 + 3] = 255;
    }
  cloth = new THREE.DataTexture(data, n, n, THREE.RGBAFormat);
  cloth.wrapS = cloth.wrapT = THREE.RepeatWrapping;
  cloth.magFilter = THREE.LinearFilter;
  cloth.minFilter = THREE.LinearMipmapLinearFilter;
  cloth.generateMipmaps = true;
  cloth.anisotropy = 4;
  cloth.needsUpdate = true;
  return cloth;
}

let material: THREE.MeshStandardMaterial | null = null;
export function humanMaterial(): THREE.MeshStandardMaterial {
  material ??= new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.8, metalness: 0, bumpMap: clothBump(), bumpScale: 3.4 });
  return material;
}

export interface Human {
  root: THREE.Group;
  bones: Record<BoneName, THREE.Bone>;
  /** separate, so the view through its own eyes can leave it out */
  head: THREE.SkinnedMesh | null;
  body: THREE.SkinnedMesh;
  scale: number;
  /** How far his trunk reaches to the front and to the back without a bag, and how much a backpack adds. */
  depth: { front: number; back: number; pack: number };
  /** Press the backpack flat: 0 = as it is, 1 = nothing left of it. */
  press(k: number): void;
  dispose(): void;
}

const TRUNK = ["pelvis", "spine", "chest", "neck", "head"] as const;
/** The outermost points of his trunk, his head and what he carries on them, seen from the side: metres up from each joint and ahead of it. */
export type Silhouette = Record<(typeof TRUNK)[number], Array<[up: number, ahead: number]>>;

export function silhouette({ body, head }: Human): Silhouette {
  const out: Silhouette = { pelvis: [], spine: [], chest: [], neck: [], head: [] };
  const far: Partial<Record<string, number>> = {};
  const N = 24;
  for (const { geometry: g } of head ? [body, head] : [body]) {
    const [at, bone, share] = [g.attributes.position, g.attributes.skinIndex, g.attributes.skinWeight];
    for (let i = 0; i < at.count; i++) {
      let most = 0;
      for (let k = 1; k < 4; k++) if (share.getComponent(i, k) > share.getComponent(i, most)) most = k;
      const name = BONE_NAMES[bone.getComponent(i, most)].replace(/^clav.$/, "chest") as keyof Silhouette;
      if (!out[name]) continue;
      const [, , y, z] = JOINTS[name];
      const [up, ahead] = [at.getY(i) - y, at.getZ(i) - z];
      for (let n = 0; n < N; n++) {
        const d = up * Math.cos((n / N) * Math.PI * 2) + ahead * Math.sin((n / N) * Math.PI * 2);
        if (d <= (far[name + n] ?? -Infinity)) continue;
        far[name + n] = d;
        out[name][n] = [up, ahead];
      }
    }
  }
  return out;
}

/** How much room his trunk takes from front to back. */
function depthOf({ pos, si, pack }: Skin): Human["depth"] {
  let front = 0;
  let back = 0;
  let far = 0;
  for (let i = 0; i < pos.length / 3; i++) {
    const z = pos[i * 3 + 2];
    if (pack && i >= pack.from && i < pack.to) far = Math.min(far, z);
    else if (si[i * 4] <= B.chest) {
      front = Math.max(front, z);
      back = Math.min(back, z);
    }
  }
  return { front, back, pack: Math.max(0, back - far) };
}

/** Builds the figure. With `splitHead` the head is its own mesh. */
export function buildHuman(look: Look, splitHead = false): Human {
  const bones = {} as Record<BoneName, THREE.Bone>;
  const list: THREE.Bone[] = [];
  const root = new THREE.Group();
  for (const n of BONE_NAMES) {
    const [parent, x, y, z] = JOINTS[n];
    const b = new THREE.Bone();
    b.name = n;
    const o = parent ? JOINTS[parent] : null;
    b.position.set(x - (o?.[1] ?? 0), y - (o?.[2] ?? 0), z - (o?.[3] ?? 0));
    (parent ? bones[parent] : root).add(b);
    bones[n] = b;
    list.push(b);
  }
  root.updateMatrixWorld(true);
  const skeleton = new THREE.Skeleton(list);
  const skin = new Skin(look.colours);
  addLegs(skin, look);
  addTorso(skin, look);
  addArms(skin, look);
  addBag(skin, look);
  let head: THREE.SkinnedMesh | null = null;
  const mesh = (s: Skin) => {
    const m = new THREE.SkinnedMesh(s.geometry(), humanMaterial());
    m.bind(skeleton, new THREE.Matrix4());
    m.castShadow = true;
    m.receiveShadow = true;
    m.frustumCulled = false;
    root.add(m);
    return m;
  };
  if (splitHead) {
    const h = new Skin(look.colours);
    addHead(h, look);
    head = mesh(h);
  } else addHead(skin, look);
  const body = mesh(skin);
  root.scale.setScalar(look.scale);
  return {
    root,
    bones,
    head,
    body,
    scale: look.scale,
    depth: depthOf(skin),
    press(k) {
      if (body.morphTargetInfluences) body.morphTargetInfluences[0] = k;
    },
    dispose() {
      body.geometry.dispose();
      head?.geometry.dispose();
      skeleton.dispose();
    },
  };
}
