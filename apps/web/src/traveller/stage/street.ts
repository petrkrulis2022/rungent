/** Everything built in the street: stairs, bridges, garden walls, the river, lamps, benches and statues. */
import * as THREE from "three";
import { clipRing, type BBox, type FixtureKind, type Scene } from "@rundown/traveller";
import { NOISE_GLSL, noiseTexture } from "./ground";
import { seeded } from "./human";
import { BLOCKS, COBBLES, LEAVES, METAL, PLAIN, Shape, Shapes, shared, SLABS, solidMaterial, WOOD, type V3 } from "./shape";
import { inRing, type Surface } from "./surface";

const C = (c: string, k = 1) => new THREE.Color(c).multiplyScalar(k);
const STONE = C("#a79c8b");
const PALE = C("#b6ad9d");
const DARK_STONE = C("#6f665a");
const IRON = C("#23282a");
const TIMBER = C("#8a6a48");
const HEDGE = C("#5c7a3f");

/** Where streets cut through something long and thin: the pieces of a→b that stay solid. */
class Crossings {
  private readonly cells = new Map<number, Array<Scene["ways"][number]>>();
  constructor(scene: Pick<Scene, "ways">) {
    for (const w of scene.ways) {
      const [ax, , az, bx, , bz] = w.p;
      for (let i = Math.floor((Math.min(ax, bx) - 1) / 24); i <= Math.floor((Math.max(ax, bx) + 1) / 24); i++)
        for (let j = Math.floor((Math.min(az, bz) - 1) / 24); j <= Math.floor((Math.max(az, bz) + 1) / 24); j++) {
          const k = i * 100003 + j;
          const l = this.cells.get(k);
          if (l) l.push(w);
          else this.cells.set(k, [w]);
        }
    }
  }
  solid(ax: number, az: number, bx: number, bz: number, extra: number, level?: number): Array<[number, number]> {
    const len = Math.hypot(bx - ax, bz - az);
    if (len < 0.05) return [];
    const gaps: Array<[number, number]> = [];
    const seen = new Set<object>();
    for (let i = Math.floor(Math.min(ax, bx) / 24); i <= Math.floor(Math.max(ax, bx) / 24); i++)
      for (let j = Math.floor(Math.min(az, bz) / 24); j <= Math.floor(Math.max(az, bz) / 24); j++)
        for (const w of this.cells.get(i * 100003 + j) ?? []) {
          if (seen.has(w)) continue;
          seen.add(w);
          const [cx, cy, cz, dx, dy, dz] = w.p;
          const wl = Math.hypot(dx - cx, dz - cz) || 1;
          // A street counts as crossing up to a metre beyond its last point: maps rarely join up exactly.
          const ex = ((dx - cx) / wl) * 1;
          const ez = ((dz - cz) / wl) * 1;
          const px = cx - ex;
          const pz = cz - ez;
          const qx = dx + ex - px;
          const qz = dz + ez - pz;
          const den = (bx - ax) * qz - (bz - az) * qx;
          if (Math.abs(den) < 1e-6) continue;
          const s = ((px - ax) * qz - (pz - az) * qx) / den;
          const t = ((px - ax) * (bz - az) - (pz - az) * (bx - ax)) / den;
          if (s < -0.02 || s > 1.02 || t < 0 || t > 1) continue;
          if (level !== undefined && Math.abs(cy + (dy - cy) * t - level) > 2.2) continue;
          const slant = Math.max(0.3, Math.abs(den) / (len * Math.hypot(qx, qz)));
          const half = (w.w / 2 + extra) / slant;
          gaps.push([s * len - half, s * len + half]);
        }
    gaps.sort((a, b) => a[0] - b[0]);
    const out: Array<[number, number]> = [];
    let at = 0;
    for (const [g0, g1] of gaps) {
      if (g0 > at + 0.2) out.push([at, Math.min(g0, len)]);
      at = Math.max(at, g1);
      if (at >= len) break;
    }
    if (at < len - 0.2) out.push([at, len]);
    return out;
  }
}

/** `own`: only those with their middle in here. */
export function buildStairs(surface: Surface, own?: BBox): THREE.Mesh[] {
  const shapes = new Shapes();
  const riser = C("#8f8676");
  for (const s of surface.stairs) {
    const [x, z] = [s.ax + (s.dx * s.len) / 2, s.az + (s.dz * s.len) / 2];
    if (own && !(x >= own.minX && x < own.maxX && z >= own.minZ && z < own.maxZ)) continue;
    const shape = shapes.at(s.ax, s.az);
    const td = s.len / s.n;
    const rise = (s.high - s.low) / s.n;
    const rx = -s.dz * s.half;
    const rz = s.dx * s.half;
    for (let i = 0; i < s.n; i++) {
      const y0 = s.low + rise * i;
      const y1 = y0 + rise;
      const x0 = s.ax + s.dx * td * i;
      const z0 = s.az + s.dz * td * i;
      const x1 = x0 + s.dx * td;
      const z1 = z0 + s.dz * td;
      const u = (i * 0.77) % 3;
      shape.quad([x0 - rx, y1, z0 - rz], [x0 + rx, y1, z0 + rz], [x1 + rx, y1, z1 + rz], [x1 - rx, y1, z1 - rz], PALE, SLABS, u, i * 0.13);
      shape.quad([x0 - rx, y0 - 0.02, z0 - rz], [x0 + rx, y0 - 0.02, z0 + rz], [x0 + rx, y1, z0 + rz], [x0 - rx, y1, z0 - rz], riser, PLAIN, u, 0);
      const deep = Math.min(y0, s.low + 0.4) - 0.9;
      shape.quad([x0 + rx, deep, z0 + rz], [x1 + rx, deep, z1 + rz], [x1 + rx, y1, z1 + rz], [x0 + rx, y1, z0 + rz], STONE, BLOCKS, td * i, 0);
      shape.quad([x1 - rx, deep, z1 - rz], [x0 - rx, deep, z0 - rz], [x0 - rx, y1, z0 - rz], [x1 - rx, y1, z1 - rz], STONE, BLOCKS, td * i, 0);
    }
  }
  return shapes.meshes(solidMaterial(), "stairs");
}

export function buildBridges(scene: Pick<Scene, "ways" | "decks" | "water">, surface: Surface): THREE.Mesh[] {
  const shapes = new Shapes();
  const ways = new Crossings(scene);
  const waterAt = (x: number, z: number) => scene.water.find((w) => inRing(x, z, w.o))?.y;
  for (const d of scene.decks) {
    const n = d.length / 3;
    if (n < 3) continue;
    let ring: V3[] = Array.from({ length: n }, (_, i) => [d[i * 3], d[i * 3 + 1], d[i * 3 + 2]] as V3);
    const area = ring.reduce((s, p, i) => s + p[0] * ring[(i + 1) % n][2] - ring[(i + 1) % n][0] * p[2], 0) / 2;
    if (area < 0) ring = ring.reverse();
    const shape = shapes.at(ring[0][0], ring[0][2]);
    const flat = ring.map((p) => new THREE.Vector2(p[0], p[2]));
    // Paved like the widest street that runs over it.
    const main = scene.ways.reduce<Scene["ways"][number] | null>((best, w) => (w.d && w.w > (best?.w ?? 0) && inRing((w.p[0] + w.p[3]) / 2, (w.p[2] + w.p[5]) / 2, d, 3) ? w : best), null);
    const [paving, kind] = main?.s === "asphalt" ? [C("#6b6b6e"), PLAIN] : [C("#8f8981"), COBBLES];
    const height = (x: number, z: number, or: number) => surface.deck(x, z, or, 14) ?? or;
    const surf = (a: V3, b: V3, c: V3, depth: number) => {
      const l = [Math.hypot(a[0] - b[0], a[2] - b[2]), Math.hypot(b[0] - c[0], b[2] - c[2]), Math.hypot(c[0] - a[0], c[2] - a[2])];
      const k = l.indexOf(Math.max(...l));
      if (l[k] > 4.5 && depth < 12) {
        const [p, q, o] = k === 0 ? [a, b, c] : k === 1 ? [b, c, a] : [c, a, b];
        const mx = (p[0] + q[0]) / 2;
        const mz = (p[2] + q[2]) / 2;
        const m: V3 = [mx, height(mx, mz, (p[1] + q[1]) / 2), mz];
        surf(p, m, o, depth + 1);
        surf(m, q, o, depth + 1);
        return;
      }
      const up = (b[2] - a[2]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[2] - a[2]) > 0;
      const [p, q] = up ? [b, c] : [c, b];
      shape.tri(a, p, q, [0, 1, 0], [a[0], a[2], p[0], p[2], q[0], q[2]], paving, kind);
      shape.tri([a[0], a[1] - 1.1, a[2]], [q[0], q[1] - 1.1, q[2]], [p[0], p[1] - 1.1, p[2]], [0, -1, 0], [a[0], a[2], q[0], q[2], p[0], p[2]], DARK_STONE, PLAIN);
    };
    ring = ring.map((p) => [p[0], height(p[0], p[2], p[1]), p[2]] as V3);
    for (const [i, j, k] of THREE.ShapeUtils.triangulateShape(flat, [])) surf(ring[i], ring[j], ring[k], 0);

    // Side walls all round; a parapet wherever no street comes onto the bridge.
    ring.forEach((a, i) => {
      const b = ring[(i + 1) % n];
      const len = Math.hypot(b[0] - a[0], b[2] - a[2]);
      if (len < 0.05) return;
      const m = Math.max(1, Math.ceil(len / 5));
      const at = (s: number): V3 => {
        const x = a[0] + ((b[0] - a[0]) * s) / len;
        const z = a[2] + ((b[2] - a[2]) * s) / len;
        return [x, height(x, z, a[1] + ((b[1] - a[1]) * s) / len), z];
      };
      for (let k = 0; k < m; k++) {
        const p = at((len * k) / m);
        const q = at((len * (k + 1)) / m);
        shape.quad([p[0], p[1] - 1.1, p[2]], [q[0], q[1] - 1.1, q[2]], q, p, STONE, BLOCKS, (len * k) / m, 0);
      }
      const h = Math.atan2(b[0] - a[0], -(b[2] - a[2]));
      for (const [s0, s1] of ways.solid(a[0], a[2], b[0], b[2], 0.25, (a[1] + b[1]) / 2)) {
        const parts = Math.max(1, Math.ceil((s1 - s0) / 5));
        for (let k = 0; k < parts; k++) {
          const p = at(s0 + ((s1 - s0) * k) / parts);
          const q = at(s0 + ((s1 - s0) * (k + 1)) / parts);
          parapet(shape, p, q, h);
        }
      }
    });

    // Arches down to the water, across the long axis of the deck.
    let far: [V3, V3] = [ring[0], ring[1]];
    let most = 0;
    for (const p of ring) for (const q of ring) {
      const l = (p[0] - q[0]) ** 2 + (p[2] - q[2]) ** 2;
      if (l > most) {
        most = l;
        far = [p, q];
      }
    }
    const L = Math.sqrt(most);
    if (L < 24) continue;
    const ux = (far[1][0] - far[0][0]) / L;
    const uz = (far[1][2] - far[0][2]) / L;
    const slices: Array<{ s: number; l: V3; r: V3; base: number } | null> = [];
    for (let s = 1; s < L - 1; s += 1.25) {
      const x = far[0][0] + ux * s;
      const z = far[0][2] + uz * s;
      let lo = -Infinity;
      let hi = Infinity;
      const cuts: number[] = [];
      ring.forEach((p, i) => {
        const q = ring[(i + 1) % n];
        const sp = (p[0] - x) * ux + (p[2] - z) * uz;
        const sq = (q[0] - x) * ux + (q[2] - z) * uz;
        if (sp > 0 === sq > 0) return;
        const t = sp / (sp - sq);
        cuts.push((p[0] + (q[0] - p[0]) * t - x) * -uz + (p[2] + (q[2] - p[2]) * t - z) * ux);
      });
      cuts.sort((p, q) => p - q);
      if (cuts.length < 2) {
        slices.push(null);
        continue;
      }
      lo = cuts[0];
      hi = cuts[cuts.length - 1];
      const cx = x - uz * ((lo + hi) / 2);
      const cz = z + ux * ((lo + hi) / 2);
      const y = height(cx, cz, ring[0][1]);
      const ground = Math.min(surface.ground(cx, cz), waterAt(cx, cz) ?? Infinity);
      slices.push(y - ground > 2.6 && hi - lo < 45 ? { s, l: [x - uz * lo, y - 1.05, z + ux * lo], r: [x - uz * hi, y - 1.05, z + ux * hi], base: ground - 0.6 } : null);
    }
    let from = 0;
    while (from < slices.length) {
      if (!slices[from]) {
        from++;
        continue;
      }
      let to = from;
      while (to + 1 < slices.length && slices[to + 1]) to++;
      const span = (to - from) * 1.25;
      const arches = Math.max(1, Math.round(span / 24));
      const width = span / arches;
      const low = (i: number) => {
        const c = slices[i]!;
        const q = (((i - from) * 1.25) % width) / width;
        const k = Math.min(1, Math.abs(q * 2 - 1) / 0.86);
        const top = Math.min(c.l[1], c.r[1]) - 0.5;
        return k >= 1 ? c.base - 1.5 : c.base + (top - c.base) * Math.sqrt(1 - k * k);
      };
      for (let i = from; i < to; i++) {
        const p = slices[i]!;
        const q = slices[i + 1]!;
        const y0 = low(i);
        const y1 = low(i + 1);
        shape.quad([q.l[0], y1, q.l[2]], [p.l[0], y0, p.l[2]], p.l, q.l, STONE, BLOCKS, p.s, 0);
        shape.quad([p.r[0], y0, p.r[2]], [q.r[0], y1, q.r[2]], q.r, p.r, STONE, BLOCKS, p.s, 0);
        shape.quad([p.l[0], y0, p.l[2]], [q.l[0], y1, q.l[2]], [q.r[0], y1, q.r[2]], [p.r[0], y0, p.r[2]], DARK_STONE, BLOCKS, 0, p.s);
      }
      from = to + 1;
    }
  }
  return shapes.meshes(solidMaterial(), "bridges");
}

/** Chest-high stone wall with a rounded cap, standing on the edge from a to b. */
function parapet(shape: Shape, a: V3, b: V3, heading: number) {
  const ix = -Math.cos(heading) * 0.4;
  const iz = -Math.sin(heading) * 0.4;
  const H = 1.02;
  const up = (p: V3, h: number, k: number): V3 => [p[0] + ix * k, p[1] + h, p[2] + iz * k];
  shape.quad(up(a, 0, 0), up(b, 0, 0), up(b, H, 0), up(a, H, 0), STONE, BLOCKS);
  shape.quad(up(b, 0, 1), up(a, 0, 1), up(a, H, 1), up(b, H, 1), STONE, BLOCKS);
  shape.quad(up(a, H, -0.12), up(b, H, -0.12), up(b, H + 0.14, 0.1), up(a, H + 0.14, 0.1), PALE, PLAIN);
  shape.quad(up(b, H, 1.12), up(a, H, 1.12), up(a, H + 0.14, 0.9), up(b, H + 0.14, 0.9), PALE, PLAIN);
  shape.quad(up(a, H + 0.14, 0.1), up(b, H + 0.14, 0.1), up(b, H + 0.14, 0.9), up(a, H + 0.14, 0.9), PALE, SLABS);
  shape.quad(up(a, 0, 1), up(a, 0, 0), up(a, H + 0.1, 0), up(a, H + 0.1, 1), PALE, PLAIN);
  shape.quad(up(b, 0, 0), up(b, 0, 1), up(b, H + 0.1, 1), up(b, H + 0.1, 0), PALE, PLAIN);
}

export function buildWalls(scene: Scene, surface: Surface): THREE.Mesh[] {
  const shapes = new Shapes();
  const fences = new Shapes();
  const ways = new Crossings(scene);
  const thick: Record<string, number> = { wall: 0.36, retaining_wall: 0.42, city_wall: 1.3, hedge: 0.75 };
  for (const w of scene.walls) {
    for (let i = 0; i + 3 < w.p.length; i += 2) {
      const [ax, az, bx, bz] = w.p.slice(i, i + 4);
      const len = Math.hypot(bx - ax, bz - az);
      if (len < 0.1) continue;
      const nx = (bz - az) / len;
      const nz = -(bx - ax) / len;
      for (const [s0, s1] of ways.solid(ax, az, bx, bz, 0.15)) {
        const parts = Math.max(1, Math.ceil((s1 - s0) / 3.5));
        for (let k = 0; k < parts; k++) {
          const e0 = s0 + ((s1 - s0) * k) / parts;
          const e1 = s0 + ((s1 - s0) * (k + 1)) / parts;
          const x0 = ax + ((bx - ax) * e0) / len;
          const z0 = az + ((bz - az) * e0) / len;
          const x1 = ax + ((bx - ax) * e1) / len;
          const z1 = az + ((bz - az) * e1) / len;
          const side = (x: number, z: number) => [surface.ground(x + nx * 0.9, z + nz * 0.9), surface.ground(x - nx * 0.9, z - nz * 0.9)];
          const g0 = side(x0, z0);
          const g1 = side(x1, z1);
          const lo0 = Math.min(...g0);
          const lo1 = Math.min(...g1);
          const keep = w.k === "retaining_wall";
          const hi0 = keep ? Math.max(Math.max(...g0) + 0.3, lo0 + 0.5) : surface.ground(x0, z0) + w.h;
          const hi1 = keep ? Math.max(Math.max(...g1) + 0.3, lo1 + 0.5) : surface.ground(x1, z1) + w.h;
          if (w.k === "fence" || w.k === "guard_rail") {
            const f = fences.at(x0, z0);
            f.quad([x0, lo0 - 0.1, z0], [x1, lo1 - 0.1, z1], [x1, hi1, z1], [x0, hi0, z0], IRON, METAL, e0, 0);
            continue;
          }
          const t = (thick[w.k] ?? 0.36) / 2;
          const col = w.k === "hedge" ? HEDGE : w.k === "city_wall" ? DARK_STONE : STONE;
          const kind = w.k === "hedge" ? LEAVES : BLOCKS;
          const shape = shapes.at(x0, z0);
          const P = (x: number, z: number, y: number, o: number): V3 => [x + nx * t * o, y, z + nz * t * o];
          shape.quad(P(x1, z1, lo1 - 0.5, -1), P(x0, z0, lo0 - 0.5, -1), P(x0, z0, hi0, -1), P(x1, z1, hi1, -1), col, kind, e0, 0);
          shape.quad(P(x0, z0, lo0 - 0.5, 1), P(x1, z1, lo1 - 0.5, 1), P(x1, z1, hi1, 1), P(x0, z0, hi0, 1), col, kind, e0, 0);
          shape.quad(P(x0, z0, hi0, 1), P(x1, z1, hi1, 1), P(x1, z1, hi1, -1), P(x0, z0, hi0, -1), w.k === "hedge" ? HEDGE : PALE, w.k === "hedge" ? LEAVES : SLABS, e0, 0);
          if (k === 0) shape.quad(P(x0, z0, lo0 - 0.5, -1), P(x0, z0, lo0 - 0.5, 1), P(x0, z0, hi0, 1), P(x0, z0, hi0, -1), col, kind);
          if (k === parts - 1) shape.quad(P(x1, z1, lo1 - 0.5, 1), P(x1, z1, lo1 - 0.5, -1), P(x1, z1, hi1, -1), P(x1, z1, hi1, 1), col, kind);
        }
      }
    }
  }
  return [...shapes.meshes(solidMaterial(), "garden walls"), ...fences.meshes(fenceMaterial(), "fences")];
}

let iron: THREE.Material | null = null;
function fenceMaterial(): THREE.Material {
  if (iron) return iron;
  const m = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.6, metalness: 0.2, side: THREE.DoubleSide, transparent: true, depthWrite: false });
  m.onBeforeCompile = (s) => {
    s.vertexShader = s.vertexShader.replace("#include <common>", "#include <common>\nvarying vec2 vM;").replace("#include <project_vertex>", "#include <project_vertex>\nvM = uv;");
    s.fragmentShader = s.fragmentShader.replace("#include <common>", "#include <common>\nvarying vec2 vM;").replace(
      "#include <color_fragment>",
      /* glsl */ `#include <color_fragment>
      { // How much of this pixel the iron covers. Far away single bars cannot be told apart and the fence becomes a thin veil.
        vec2 px = max(fwidth(vM), vec2(1e-4));
        float bar = abs(mod(vM.x, 0.13) - 0.065);
        float rail = min(abs(vM.y - 0.28), abs(vM.y - 1.28));
        float bars = mix(clamp((0.011 - bar) / px.x + 0.5, 0.0, 1.0) * min(1.0, 0.022 / px.x + 0.35), 0.022 / 0.13, smoothstep(0.03, 0.09, px.x));
        float rails = clamp((0.022 - rail) / px.y + 0.5, 0.0, 1.0) * min(1.0, 0.044 / px.y);
        diffuseColor.a *= 1.0 - (1.0 - bars) * (1.0 - rails);
        if (diffuseColor.a < 0.01) discard; }`,
    );
  };
  return (iron = m);
}

/** Bars of a fence throw no solid shadow. */
export function softenShadows(meshes: THREE.Mesh[]) {
  for (const m of meshes) if (m.name === "fences") m.castShadow = false;
}

/** Seconds, for the waves. */
export const waterTime = { value: 0 };
let water: THREE.MeshStandardMaterial | null = null;
function waterMaterial(): THREE.MeshStandardMaterial {
  if (water) return water;
  const m = new THREE.MeshStandardMaterial({ color: "#3c4b45", roughness: 0.07, metalness: 0, envMapIntensity: 1.25 });
  m.onBeforeCompile = (s) => {
    s.uniforms.uT = waterTime;
    s.uniforms.uNoise = { value: noiseTexture() };
    s.vertexShader = s.vertexShader.replace("#include <common>", "#include <common>\nvarying vec3 vW;").replace("#include <project_vertex>", "#include <project_vertex>\nvW = (modelMatrix * vec4(transformed, 1.0)).xyz;");
    s.fragmentShader = s.fragmentShader
      .replace(
        "#include <common>",
        /* glsl */ `#include <common>
        varying vec3 vW; uniform float uT;
        ${NOISE_GLSL}
        vec2 wn(vec2 p) { float h = vnoise(p); return vec2(vnoise(p + vec2(0.12, 0.0)) - h, vnoise(p + vec2(0.0, 0.12)) - h) / 0.12; }`,
      )
      .replace(
        "#include <normal_fragment_maps>",
        /* glsl */ `{ vec2 p = vW.xz; float far = length(vViewPosition);
          vec2 g = wn(p * 0.35 + vec2(uT * 0.25, uT * 0.1)) * 0.05 + wn(p * 1.1 - vec2(uT * 0.5, -uT * 0.35)) * 0.045 + wn(p * 3.3 + vec2(uT * 0.8, uT * 1.1)) * 0.03 * (1.0 - smoothstep(20.0, 90.0, far));
          normal = normalize(mat3(viewMatrix) * normalize(vec3(-g.x, 1.0, -g.y))); }`,
      )
      .replace("#include <roughnessmap_fragment>", "#include <roughnessmap_fragment>\nroughnessFactor += 0.16 * smoothstep(40.0, 400.0, length(vViewPosition));");
  };
  return (water = m);
}

/** `own`: what lies outside belongs to the next piece of town. A river comes in tilted a little, the way it falls. */
export function buildWater(scene: Pick<Scene, "water">, own?: BBox): THREE.Mesh[] {
  return scene.water.flatMap((w) => {
    const ring = (o: number[]) => {
      const all = Array.from({ length: o.length / 2 }, (_, i) => ({ x: o[i * 2], z: o[i * 2 + 1] }));
      return (own ? clipRing(all, own) : all).map((p) => new THREE.Vector2(p.x, -p.z));
    };
    const outer = ring(w.o);
    if (outer.length < 3) return [];
    const shape = new THREE.Shape(outer);
    for (const h of w.holes ?? []) {
      const hole = ring(h);
      if (hole.length > 2) shape.holes.push(new THREE.Path(hole));
    }
    const g = new THREE.ShapeGeometry(shape);
    g.rotateX(-Math.PI / 2);
    if (own && w.at) {
      const [nw, ne, sw, se] = w.at;
      const p = g.getAttribute("position");
      for (let i = 0; i < p.count; i++) {
        const u = (p.getX(i) - own.minX) / (own.maxX - own.minX);
        const v = (p.getZ(i) - own.minZ) / (own.maxZ - own.minZ);
        p.setY(i, (nw * (1 - u) + ne * u) * (1 - v) + (sw * (1 - u) + se * u) * v);
      }
    } else g.translate(0, w.y, 0);
    g.computeBoundingSphere();
    const mesh = new THREE.Mesh(g, waterMaterial());
    mesh.receiveShadow = true;
    mesh.name = "water";
    return [mesh];
  });
}

// ------------------------------------------------------------- street furniture

type Drawn = Exclude<FixtureKind, "tree">;

const MAKE: Record<Drawn, (s: Shape, glow: Shape, seed: number) => void> = {
  lamp(s, glow) {
    s.lathe(0, 0, 0, [[0.19, 0], [0.19, 0.16], [0.13, 0.24], [0.12, 0.7], [0.075, 0.82], [0.06, 1.6], [0.045, 3.15], [0.085, 3.2], [0.05, 3.27]], 10, IRON, METAL);
    s.box(0, 2.86, 0, 0.62, 0.03, 0.03, 0, IRON, METAL);
    lantern(s, glow, 3.27);
  },
  wall_lamp(s, glow) {
    s.box(0, 3.3, -0.05, 0.16, 0.42, 0.05, 0, IRON, METAL);
    s.box(0, 3.62, -0.42, 0.04, 0.04, 0.8, 0, IRON, METAL);
    const g = new Shape();
    const l = new Shape();
    lantern(g, l, 3.62);
    for (const [from, to] of [[g, s], [l, glow]] as const) {
      for (let i = 0; i < from.pos.length; i += 3) to.pos.push(from.pos[i], from.pos[i + 1], from.pos[i + 2] - 0.78);
      to.nor.push(...from.nor);
      to.uv.push(...from.uv);
      to.col.push(...from.col);
      to.kind.push(...from.kind);
    }
  },
  bench(s) {
    for (const x of [-0.72, 0.72]) {
      s.box(x, 0, 0.18, 0.05, 0.46, 0.05, 0, IRON, METAL);
      s.box(x, 0, -0.2, 0.05, 0.42, 0.05, 0, IRON, METAL);
      s.box(x, 0.4, 0, 0.05, 0.04, 0.46, 0, IRON, METAL);
      s.box(x, 0.42, 0.24, 0.05, 0.46, 0.04, 0, IRON, METAL);
    }
    for (let i = 0; i < 4; i++) s.box(0, 0.44, -0.2 + i * 0.115, 1.72, 0.035, 0.095, 0, TIMBER, WOOD);
    for (let i = 0; i < 3; i++) s.box(0, 0.56 + i * 0.13, 0.215 + i * 0.012, 1.72, 0.1, 0.03, 0, TIMBER, WOOD);
  },
  basket(s) {
    s.lathe(0, 0.06, 0, [[0.2, 0], [0.22, 0.66], [0.24, 0.7], [0.2, 0.72], [0.0, 0.66]], 12, C("#3a4442"), METAL);
    s.lathe(0, 0, 0, [[0.05, 0], [0.05, 0.1]], 6, IRON, METAL);
  },
  bollard(s) {
    s.lathe(0, 0, 0, [[0.1, 0], [0.1, 0.12], [0.07, 0.17], [0.065, 0.72], [0.09, 0.76], [0.09, 0.82], [0.055, 0.9], [0, 0.93]], 10, IRON, METAL);
  },
  fountain(s, glow, seed) {
    s.lathe(0, 0, 0, [[1.35, 0], [1.35, 0.12], [1.22, 0.16], [1.18, 0.5], [1.28, 0.56], [1.28, 0.62], [1.08, 0.62], [1.05, 0.4]], 16, PALE, PLAIN);
    s.lathe(0, 0, 0, [[0.34, 0], [0.24, 0.5], [0.18, 1.1], [0.42, 1.25], [0.46, 1.32], [0.1, 1.3], [0.1, 1.6], [0.16, 1.7], [0.12, 1.86], [0, 1.95]], 10, STONE, PLAIN);
    glow.lathe(0, 0.44, 0, [[1.06, 0], [0.2, 0.01]], 16, C("#5d6f6c"), METAL);
    void seed;
  },
  statue(s, _glow, seed) {
    const r = seeded(seed + 9);
    const h = 1.15 + r() * 0.6;
    s.box(0, 0, 0, 1.25, 0.16, 1.25, 0, PALE, PLAIN);
    s.box(0, 0.16, 0, 1.06, 0.14, 1.06, 0, STONE, PLAIN, 0.9);
    s.box(0, 0.3, 0, 0.86, h, 0.86, 0, STONE, PLAIN, 0.94);
    s.box(0, 0.3 + h, 0, 1.04, 0.12, 1.04, 0, PALE, PLAIN);
    figure(s, 0.42 + h, r);
  },
  signal(s, glow) {
    s.lathe(0, 0, 0, [[0.06, 0], [0.055, 3.1]], 8, C("#4a5052"), METAL);
    s.box(0, 2.2, -0.1, 0.28, 0.86, 0.16, 0, C("#1b1f20"), METAL);
    (["#ff4030", "#6b5010", "#174d25"] as const).forEach((c, i) => glow.box(0, 2.82 - i * 0.27, -0.185, 0.15, 0.15, 0.02, 0, C(c), METAL));
  },
  planter(s) {
    s.box(0, 0, 0, 0.95, 0.5, 0.95, 0, C("#8d8376"), PLAIN, 1.08);
    s.lathe(0, 0.45, 0, [[0.44, 0], [0.55, 0.25], [0.42, 0.6], [0.12, 0.8], [0, 0.82]], 9, HEDGE, LEAVES);
  },
  stop(s, glow) {
    s.lathe(0, 0, 0, [[0.045, 0], [0.045, 2.9]], 8, C("#7a8184"), METAL);
    s.box(0, 2.3, 0, 0.5, 0.52, 0.04, Math.PI / 2, C("#b7352c"), METAL);
    s.box(0, 1.35, 0, 0.42, 0.6, 0.03, Math.PI / 2, C("#e2e0d8"), METAL);
    void glow;
  },
  column(s, glow) {
    s.lathe(0, 0, 0, [[0.5, 0], [0.45, 0.4], [0.16, 0.6], [0.12, 3.2], [0.2, 3.3]], 12, IRON, METAL);
    s.box(0, 3.3, 0, 0.72, 0.72, 0.3, 0, IRON, METAL);
    glow.box(0, 3.38, 0, 0.56, 0.56, 0.33, 0, C("#f3efe0"), METAL);
  },
  sign(s) {
    s.lathe(0, 0, 0, [[0.04, 0], [0.04, 2.4]], 8, C("#7a8184"), METAL);
    s.box(0, 2.0, 0, 0.7, 0.35, 0.03, 0, C("#3f6f9a"), METAL);
  },
};

function lantern(s: Shape, glow: Shape, y: number) {
  s.lathe(0, y, 0, [[0.04, 0], [0.11, 0.05], [0.11, 0.08]], 6, IRON, METAL);
  glow.lathe(0, y + 0.08, 0, [[0.105, 0], [0.19, 0.36]], 6, C("#fff1cf"), METAL);
  s.lathe(0, y + 0.44, 0, [[0.21, 0], [0.22, 0.03], [0.12, 0.15], [0.05, 0.2], [0.05, 0.25], [0, 0.32]], 6, IRON, METAL);
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2;
    s.box(Math.sin(a) * 0.15, y + 0.08, Math.cos(a) * 0.15, 0.016, 0.37, 0.016, a, IRON, METAL);
  }
}

/** A robed figure in sandstone; no two hold quite the same thing. */
function figure(s: Shape, y: number, r: () => number) {
  const c = C(r() < 0.35 ? "#4d5a50" : "#625a50");
  const h = 1.95 + r() * 0.35;
  const k = h / 1.8;
  s.lathe(0, y, 0, [[0.36, 0], [0.33, 0.12], [0.26, 0.55], [0.24, 0.9], [0.27, 1.15], [0.25, 1.36], [0.1, 1.46], [0.075, 1.5]].map(([a, b]) => [a * k, b * k] as const), 12, c, PLAIN, 0.74);
  s.lathe(0, y + 1.49 * k, 0, [[0.05, 0], [0.095, 0.06], [0.11, 0.14], [0.1, 0.22], [0.05, 0.28], [0, 0.29]].map(([a, b]) => [a * k, b * k] as const), 10, c, PLAIN);
  const arm = (side: number, lift: number) => {
    s.box(side * 0.27 * k, y + 0.98 * k, -0.04, 0.12, 0.42 * k, 0.13, 0, c, PLAIN, 0.8);
    s.box(side * 0.24 * k, y + (0.95 + lift * 0.3) * k, -0.2 * k, 0.1, 0.1, 0.4 * k, side * -0.35, c, PLAIN);
  };
  arm(1, r());
  arm(-1, r());
  const holds = r();
  if (holds < 0.35) {
    s.box(0.3 * k, y + 0.1, -0.36 * k, 0.04, 2.1 * k, 0.04, 0, c, PLAIN);
    s.box(0.3 * k, y + 1.7 * k, -0.36 * k, 0.4, 0.04, 0.04, 0, c, PLAIN);
  } else if (holds < 0.6) s.box(-0.16 * k, y + 1.0 * k, -0.4 * k, 0.24, 0.3, 0.07, 0.2, c, PLAIN);
}

export const glowUniform = { value: 0 };

const shapes = new Map<string, readonly [THREE.BufferGeometry, THREE.BufferGeometry | null]>();
/** Every lamp in town is the same lamp. */
function shapeOf(kind: string) {
  let pair = shapes.get(kind);
  if (!pair) {
    const s = new Shape();
    const g = new Shape();
    const [, name, version] = /^([a-z_]+)(\d*)$/.exec(kind)!;
    MAKE[name as Drawn](s, g, Number(version) || 0);
    pair = [shared(s.geometry()), g.empty ? null : shared(g.geometry())];
    shapes.set(kind, pair);
  }
  return pair;
}

let lit: THREE.MeshStandardMaterial | null = null;
function glowMaterial(): THREE.MeshStandardMaterial {
  if (lit) return lit;
  lit = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.25, emissive: "#ffffff", emissiveIntensity: 1 });
  lit.onBeforeCompile = (s) => {
    s.uniforms.uGlow = glowUniform;
    s.fragmentShader = s.fragmentShader.replace("#include <common>", "#include <common>\nuniform float uGlow;").replace("#include <emissivemap_fragment>", "totalEmissiveRadiance = diffuseColor.rgb * (0.18 + uGlow * 2.2);");
  };
  return lit;
}

export function buildFurniture(scene: Pick<Scene, "props">): THREE.Group {
  const group = new THREE.Group();
  const CELL = 192;
  const cells = new Map<string, Array<{ p: Scene["props"][number]; i: number }>>();
  scene.props.forEach((p, i) => {
    if (p.k === "tree") return;
    // Statues come in a few versions.
    const kind = p.k === "statue" ? `statue${i % 5}` : p.k;
    const k = `${kind}|${Math.floor(p.x / CELL)},${Math.floor(p.z / CELL)}`;
    const l = cells.get(k);
    if (l) l.push({ p, i });
    else cells.set(k, [{ p, i }]);
  });
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const one = new THREE.Vector3(1, 1, 1);
  const Y = new THREE.Vector3(0, 1, 0);
  for (const [k, list] of cells) {
    const kind = k.split("|")[0];
    const [solid, glow] = shapeOf(kind);
    for (const [geometry, material] of [[solid, solidMaterial()], [glow, glowMaterial()]] as const) {
      if (!geometry) continue;
      const im = new THREE.InstancedMesh(geometry, material, list.length);
      // Models face north (−z), like a heading of zero.
      list.forEach(({ p }, i) => im.setMatrixAt(i, m.compose(new THREE.Vector3(p.x, p.y, p.z), q.setFromAxisAngle(Y, -p.h), one)));
      im.castShadow = im.receiveShadow = true;
      im.computeBoundingSphere();
      im.name = kind;
      group.add(im);
    }
  }
  return group;
}
