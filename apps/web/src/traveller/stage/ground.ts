/**
 * The ground: streets, squares, lawns and crossings painted from the open map.
 *
 * Two layers. Every piece of town is painted once, coarsely. Around the traveller
 * a few tiles are painted finely enough to show kerbs and zebra stripes, and the
 * shader adds what no texture of a whole city could hold: single cobbles, paving
 * joints, grit and grass.
 */
import * as THREE from "three";
import type { BBox, Scene } from "@rundown/traveller";
import type { Surface, Terrain } from "./surface";
import { seeded } from "./human";

type Kind = "stone" | "mosaic" | "slab" | "soft" | "plain";

const SURFACES: Record<string, [colour: string, kind: Kind]> = {
  sett: ["#8d8780", "stone"],
  cobblestone: ["#857f77", "stone"],
  unhewn_cobblestone: ["#7f7870", "stone"],
  paving_stones: ["#a9a094", "slab"],
  concrete: ["#a5a29b", "slab"],
  "concrete:plates": ["#a5a29b", "slab"],
  asphalt: ["#66666a", "plain"],
  paved: ["#8b8884", "plain"],
  compacted: ["#b5a588", "plain"],
  fine_gravel: ["#bbad92", "plain"],
  gravel: ["#a79c88", "plain"],
  pebblestone: ["#a59a86", "stone"],
  dirt: ["#8a7658", "soft"],
  ground: ["#8a7658", "soft"],
  earth: ["#86704f", "soft"],
  mud: ["#7a6549", "soft"],
  grass: ["#71894f", "soft"],
  wood: ["#8f7150", "slab"],
  metal: ["#80858a", "slab"],
};
const MOSAIC: [string, Kind] = ["#a8a299", "mosaic"];
const GREEN: Record<string, string> = { wood: "#566f3d", forest: "#526b3b", scrub: "#64803f", park: "#78934f", garden: "#7b9552", grass: "#7f9a52", grassland: "#849a56", pitch: "#6f9b57", cemetery: "#75884f", playground: "#b39c74", flowerbed: "#7f8d4f", military: "#7d8659", meadow: "#8a9f58", orchard: "#748d4a" };

/** What the shader draws up close. Red and green together stand for the small mosaic of a pavement. */
const MASK: Record<Kind, string> = { stone: "rgb(255,0,0)", mosaic: "rgb(255,255,0)", slab: "rgb(0,255,0)", soft: "rgb(0,0,255)", plain: "rgb(0,0,0)" };

interface Item {
  x0: number;
  z0: number;
  x1: number;
  z1: number;
  layer: number;
  /** What lies on top within a layer: small areas on large ones, and the same way round on every tile. */
  over: number;
  paint(c: CanvasRenderingContext2D, mask: boolean, fine: boolean): void;
}
const upwards = (a: Item, b: Item) => a.layer - b.layer || a.over - b.over;

const CELL = 48;
const TILE = 48;
const RING = 1;
const TILES = (2 * RING + 1) ** 2 + 3;
/** The far ground is drawn with every fourth height; up close every one counts. */
const FAR_SKIP = 4;

export class GroundPainter {
  private readonly cells = new Map<number, Item[]>();
  private readonly all: Item[] = [];

  constructor(scene: Scene) {
    const ring = (c: CanvasRenderingContext2D, o: number[]) => {
      c.moveTo(o[0], o[1]);
      for (let i = 2; i < o.length; i += 2) c.lineTo(o[i], o[i + 1]);
      c.closePath();
    };
    const area = (o: number[], holes: number[][] | undefined, layer: number, colour: string, kind: Kind) => {
      const b = bounds(o);
      this.add({
        ...b,
        layer,
        over: -Math.abs(sizeOf(o)),
        paint: (c, mask) => {
          c.beginPath();
          ring(c, o);
          for (const h of holes ?? []) ring(c, h);
          c.fillStyle = mask ? MASK[kind] : colour;
          c.fill("evenodd");
        },
      });
    };
    for (const g of scene.green) area(g.o, undefined, g.k === "wood" || g.k === "forest" ? 1 : g.k === "park" ? 0 : 2, GREEN[g.k] ?? "#7c9252", g.k === "playground" ? "plain" : "soft");
    for (const w of scene.water) area(w.o, w.holes, 3, "#4a5a55", "plain");
    for (const s of scene.squares) {
      const [colour, kind] = SURFACES[s.s] ?? SURFACES.paving_stones;
      area(s.o, s.holes, 4, colour, kind);
    }
    for (const [ax, az, bx, bz, wide] of scene.walks ?? []) {
      const [colour, kind] = SURFACES.paving_stones;
      const pad = wide / 2 + 1;
      this.add({
        x0: Math.min(ax, bx) - pad,
        z0: Math.min(az, bz) - pad,
        x1: Math.max(ax, bx) + pad,
        z1: Math.max(az, bz) + pad,
        layer: 5,
        paint: (c, mask) => {
          c.strokeStyle = mask ? MASK[kind] : colour;
          c.lineWidth = wide;
          c.lineCap = "round";
          c.beginPath();
          c.moveTo(ax, az);
          c.lineTo(bx, bz);
          c.stroke();
        },
      });
    }
    for (const w of scene.ways) {
      if (w.b || w.d) continue; // drawn on the bridge
      const [ax, , az, bx, , bz] = w.p;
      const onFoot = w.k === "sidewalk" || w.k === "footway" || w.k === "path" || w.k === "crossing";
      const [colour, kind] = onFoot && w.s === "sett" ? MOSAIC : (SURFACES[w.s] ?? SURFACES.asphalt);
      const car = w.k === "road" || w.k === "service" || w.k === "living";
      const pad = w.w / 2 + 1;
      const box = { x0: Math.min(ax, bx) - pad, z0: Math.min(az, bz) - pad, x1: Math.max(ax, bx) + pad, z1: Math.max(az, bz) + pad };
      const line = (c: CanvasRenderingContext2D, width: number, style: string) => {
        c.strokeStyle = style;
        c.lineWidth = width;
        c.lineCap = "round";
        c.beginPath();
        c.moveTo(ax, az);
        c.lineTo(bx, bz);
        c.stroke();
      };
      if (w.k === "crossing") {
        const len = Math.hypot(bx - ax, bz - az);
        this.add({
          ...box,
          layer: 12,
          paint: (c, mask, fine) => {
            if (mask || !fine || len < 2) return;
            const dx = (bx - ax) / len;
            const dz = (bz - az) / len;
            const half = Math.max(1.5, w.w / 2);
            c.fillStyle = "rgba(236,234,226,0.82)";
            for (let s = 0.35; s + 0.5 < len; s += 1) {
              c.beginPath();
              c.moveTo(ax + dx * s - dz * half, az + dz * s + dx * half);
              c.lineTo(ax + dx * (s + 0.5) - dz * half, az + dz * (s + 0.5) + dx * half);
              c.lineTo(ax + dx * (s + 0.5) + dz * half, az + dz * (s + 0.5) - dx * half);
              c.lineTo(ax + dx * s + dz * half, az + dz * s - dx * half);
              c.fill();
            }
          },
        });
        continue;
      }
      if (car)
        this.add({ ...box, layer: 6, paint: (c, mask) => (mask ? line(c, w.w + 0.44, MASK.slab) : (line(c, w.w + 0.62, "rgba(40,36,32,0.35)"), line(c, w.w + 0.44, "#b6b0a6"))) });
      this.add({ ...box, layer: car ? 7 : onFoot ? 5 : 8, paint: (c, mask) => line(c, w.w, mask ? MASK[kind] : colour) });
      if (w.k === "road" && w.w >= 6.4 && w.s === "asphalt") {
        const len = Math.hypot(bx - ax, bz - az);
        this.add({
          ...box,
          layer: 11,
          paint: (c, mask, fine) => {
            if (mask || !fine) return;
            c.setLineDash([3, 3]);
            c.lineDashOffset = -len / 2;
            c.lineCap = "butt";
            c.strokeStyle = "rgba(232,230,222,0.7)";
            c.lineWidth = 0.13;
            c.beginPath();
            c.moveTo(ax, az);
            c.lineTo(bx, bz);
            c.stroke();
            c.setLineDash([]);
          },
        });
      }
    }
    // Houses darken the ground at their foot: that is what makes them stand on it.
    for (const b of scene.buildings) {
      if (b.min > 2) continue;
      const q = bounds(b.o);
      this.add({
        x0: q.x0 - 2.4,
        z0: q.z0 - 2.4,
        x1: q.x1 + 2.4,
        z1: q.z1 + 2.4,
        layer: 14,
        paint: (c, mask, fine) => {
          if (mask) return;
          c.beginPath();
          ring(c, b.o);
          for (const h of b.holes ?? []) ring(c, h);
          c.lineJoin = "round";
          c.strokeStyle = "rgba(25,20,18,0.075)";
          for (const w of fine ? [3, 2.2, 1.5, 0.9, 0.4] : [2.4]) {
            c.lineWidth = w;
            c.stroke();
          }
        },
      });
    }
    this.all.sort(upwards);
  }

  private add(q: Omit<Item, "over"> & { over?: number }) {
    const it: Item = { ...q, over: q.over ?? this.all.length };
    this.all.push(it);
    for (let i = Math.floor(it.x0 / CELL); i <= Math.floor(it.x1 / CELL); i++)
      for (let j = Math.floor(it.z0 / CELL); j <= Math.floor(it.z1 / CELL); j++) {
        const k = i * 100003 + j;
        const list = this.cells.get(k);
        if (list) list.push(it);
        else this.cells.set(k, [it]);
      }
  }

  /** Paint one window of the map. World metres in, pixels out. */
  paint(canvas: HTMLCanvasElement, x: number, z: number, w: number, h: number, mask: boolean, fine: boolean) {
    const c = canvas.getContext("2d", { alpha: false, willReadFrequently: false })!;
    c.setTransform(1, 0, 0, 1, 0, 0);
    // Between streets and houses a town is paved, even where the map is silent.
    c.fillStyle = mask ? MASK.mosaic : "#a39c91";
    c.fillRect(0, 0, canvas.width, canvas.height);
    const k = canvas.width / w;
    c.setTransform(k, 0, 0, canvas.height / h, -x * k, -z * (canvas.height / h));
    let items: Iterable<Item> = this.all;
    if (fine) {
      const set = new Set<Item>();
      for (let i = Math.floor(x / CELL); i <= Math.floor((x + w) / CELL); i++) for (let j = Math.floor(z / CELL); j <= Math.floor((z + h) / CELL); j++) for (const it of this.cells.get(i * 100003 + j) ?? []) set.add(it);
      items = [...set].filter((i) => i.x1 > x && i.x0 < x + w && i.z1 > z && i.z0 < z + h).sort(upwards);
    }
    for (const it of items) it.paint(c, mask, fine);
  }
}

function sizeOf(o: number[]): number {
  let a = 0;
  for (let i = 0, j = o.length - 2; i < o.length; j = i, i += 2) a += o[j] * o[i + 1] - o[i] * o[j + 1];
  return a / 2;
}

function bounds(o: number[]) {
  let x0 = Infinity;
  let z0 = Infinity;
  let x1 = -Infinity;
  let z1 = -Infinity;
  for (let i = 0; i < o.length; i += 2) {
    x0 = Math.min(x0, o[i]);
    x1 = Math.max(x1, o[i]);
    z0 = Math.min(z0, o[i + 1]);
    z1 = Math.max(z1, o[i + 1]);
  }
  return { x0, z0, x1, z1 };
}

// ------------------------------------------------------------------ close up

/** 2.56 m of cobbles (r), slabs (g), grit (b) and grass (a), as brightness and height at once. */
let details: THREE.DataTexture | null = null;
export const DETAIL_M = 2.56;
export function detailTexture(): THREE.DataTexture {
  if (details) return details;
  const n = 1024;
  const r = seeded(11);
  const data = new Uint8Array(n * n * 4);
  const noise = (size: number) => {
    const g = new Float32Array(size * size).map(() => r());
    return (x: number, y: number) => {
      const u = (x / n) * size;
      const v = (y / n) * size;
      const i = Math.floor(u);
      const j = Math.floor(v);
      const a = u - i;
      const b = v - j;
      const f = (p: number, q: number) => g[((q + size) % size) * size + ((p + size) % size)];
      const s = a * a * (3 - 2 * a);
      const t = b * b * (3 - 2 * b);
      return (f(i, j) * (1 - s) + f(i + 1, j) * s) * (1 - t) + (f(i, j + 1) * (1 - s) + f(i + 1, j + 1) * s) * t;
    };
  };
  const n8 = noise(8);
  const n32 = noise(32);
  const n128 = noise(128);
  const n400 = noise(400);
  const blade = noise(256);
  const S = 26;
  const px = n / S;
  const stones = Array.from({ length: S * S }, () => ({ x: (r() - 0.5) * 0.18, y: (r() - 0.5) * 0.18, w: 0.4 + r() * 0.055, h: 0.4 + r() * 0.055, l: 0.42 + r() * 0.34 }));
  const slabs = Array.from({ length: 64 }, () => 0.5 + (r() - 0.5) * 0.17);
  for (let y = 0; y < n; y++)
    for (let x = 0; x < n; x++) {
      const i = (y * n + x) * 4;
      const grit = n400(x, y) * 0.55 + n128(x, y) * 0.45;
      const soft = n8(x, y) * 0.5 + n32(x, y) * 0.5;
      // cobbles: every other row shifted, each stone a little different
      let best = -1;
      let lum = 0;
      const row = Math.floor(y / px);
      for (let q = -1; q <= 1; q++) {
        const rr = (row + q + S) % S;
        const off = rr % 2 ? 0.5 : 0;
        const cc = Math.floor(x / px - off);
        for (let p = -1; p <= 1; p++) {
          const s = stones[rr * S + ((cc + p + S) % S)];
          const dx = Math.abs(x / px - off - (cc + p + 0.5 + s.x)) / s.w;
          const dy = Math.abs(y / px - (row + q + 0.5 + s.y)) / s.h;
          const d = 1 - (dx ** 4 + dy ** 4) ** 0.25;
          if (d > best) {
            best = d;
            lum = s.l;
          }
        }
      }
      const dome = Math.min(1, Math.max(0, best * 5));
      data[i] = 255 * Math.min(1, Math.max(0, 0.1 + dome * (lum * 0.85 + 0.06) + (grit - 0.5) * 0.16 * dome));
      // slabs 0.64 × 0.32 in a running bond
      const sr = Math.floor(y / 128);
      const sx = (x + (sr % 2) * 128) % n;
      const sc = Math.floor(sx / 256);
      const ex = Math.min(sx % 256, 256 - (sx % 256));
      const ey = Math.min(y % 128, 128 - (y % 128));
      const joint = Math.min(1, Math.min(ex, ey) / 3.2);
      data[i + 1] = 255 * Math.min(1, Math.max(0, joint * (slabs[(sr * 4 + sc) % 64] + (grit - 0.5) * 0.2 + (soft - 0.5) * 0.14) + (1 - joint) * 0.2));
      data[i + 2] = 255 * Math.min(1, Math.max(0, 0.5 + (grit - 0.5) * 0.75 + (soft - 0.5) * 0.3));
      const b = blade(x * 3, y * 0.7) * 0.5 + blade(x * 0.8 + 90, y * 2.6) * 0.5;
      data[i + 3] = 255 * Math.min(1, Math.max(0.02, 0.5 + (b - 0.5) * 1.0 + (soft - 0.5) * 0.5));
    }
  details = new THREE.DataTexture(data, n, n, THREE.RGBAFormat);
  details.wrapS = details.wrapT = THREE.RepeatWrapping;
  details.magFilter = THREE.LinearFilter;
  details.minFilter = THREE.LinearMipmapLinearFilter;
  details.generateMipmaps = true;
  details.anisotropy = 8;
  details.needsUpdate = true;
  return details;
}

let grain: THREE.DataTexture | null = null;
/** 256² random values. Smooth noise read from here looks the same on every graphics card. */
export function noiseTexture(): THREE.DataTexture {
  if (grain) return grain;
  const r = seeded(23);
  grain = new THREE.DataTexture(new Uint8Array(256 * 256 * 4).map(() => r() * 256), 256, 256, THREE.RGBAFormat);
  grain.wrapS = grain.wrapT = THREE.RepeatWrapping;
  grain.magFilter = grain.minFilter = THREE.LinearFilter;
  grain.needsUpdate = true;
  return grain;
}
export const NOISE_GLSL = /* glsl */ `
uniform sampler2D uNoise;
float vnoise(vec2 p) { vec2 i = floor(p); vec2 f = fract(p); f = f * f * (3.0 - 2.0 * f); return texture2D(uNoise, (i + f + 0.5) / 256.0).r; }`;

/** Bends the normal by the slope of a height, without needing a bump texture. */
export const BUMP_GLSL = /* glsl */ `
vec3 bumpBy(vec3 pos, vec3 nrm, float h, float face) {
  vec3 sx = dFdx(pos);
  vec3 sy = dFdy(pos);
  vec3 r1 = cross(sy, nrm);
  vec3 r2 = cross(nrm, sx);
  float det = dot(sx, r1) * face;
  vec3 g = sign(det) * (dFdx(h) * r1 + dFdy(h) * r2);
  return normalize(abs(det) * nrm - g);
}`;

function groundMaterial(map: THREE.Texture, mask: THREE.Texture | null, holes?: Holes): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial({ map, roughness: 0.94, metalness: 0 });
  m.onBeforeCompile = (s) => {
    s.uniforms.uDetail = { value: detailTexture() };
    s.uniforms.uMask = { value: mask };
    if (holes) s.uniforms.uTiles = { value: holes };
    s.vertexShader = s.vertexShader.replace("#include <common>", "#include <common>\nvarying vec3 vW;\nvarying vec3 vWn;").replace("#include <project_vertex>", "#include <project_vertex>\nvW = (modelMatrix * vec4(transformed, 1.0)).xyz; vWn = normal;");
    s.fragmentShader = s.fragmentShader
      .replace("#include <common>", `#include <common>\nvarying vec3 vW;\nvarying vec3 vWn;\nuniform sampler2D uDetail;\nuniform sampler2D uMask;\nfloat gH = 0.0;\nfloat gFar = 0.0;\n${holes ? `uniform vec2 uTiles[${holes.length}];` : ""}\n${BUMP_GLSL}`)
      .replace(
        "#include <map_fragment>",
        /* glsl */ `#include <map_fragment>
        ${holes ? `for (int i = 0; i < ${holes.length}; i++) { vec2 q = vW.xz - uTiles[i]; if (q.x > 0.0 && q.y > 0.0 && q.x < ${TILE.toFixed(1)} && q.y < ${TILE.toFixed(1)}) discard; }` : ""}
        {
          vec2 w = vW.xz / ${DETAIL_M.toFixed(2)};
          float far = length(vViewPosition);
          float big = texture2D(uDetail, w * 0.043).b + texture2D(uDetail, w.yx * 0.0131).b - 1.0;
          diffuseColor.rgb *= 1.0 + big * 0.22;
          // Nobody paves a steep bank.
          float steep = 1.0 - smoothstep(0.90, 0.955, vWn.y + big * 0.03);
          diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.115, 0.15, 0.05) * (1.0 + big * 0.9), steep);
          ${
            mask
              ? /* glsl */ `
          vec4 k = texture2D(uMask, vMapUv);
          vec4 d = texture2D(uDetail, w) - 0.5;
          k = mix(k, vec4(0.0, 0.0, 1.0, 1.0), steep);
          float tiny = min(k.r, k.g);
          float plain = max(0.0, 1.0 - max(k.r, k.g) - k.b);
          float t = texture2D(uDetail, w * 1.9 + 0.37).r - 0.5;
          float h = (k.r - tiny) * d.r * 1.25 + (k.g - tiny) * d.g * 0.95 + tiny * t * 0.8 + k.b * d.a * 0.95 + plain * d.b * 0.6;
          gFar = 1.0 - smoothstep(14.0, 60.0, far);
          diffuseColor.rgb *= 1.0 + h * (0.35 + 0.65 * gFar);
          gH = h * gFar;`
              : ""
          }
        }`,
      )
      .replace("#include <normal_fragment_maps>", `#include <normal_fragment_maps>\n${mask ? "normal = bumpBy(-vViewPosition, normal, gH * 0.02, faceDirection);" : ""}`);
  };
  m.customProgramCacheKey = () => (mask ? "ground-fine" : "ground-coarse");
  return m;
}

function groundPatch(t: Terrain, c0: number, r0: number, c1: number, r1: number, skip: number, drop: number, uv: { x: number; z: number; w: number; h: number }): THREE.BufferGeometry {
  const cols = Math.ceil((c1 - c0) / skip);
  const rows = Math.ceil((r1 - r0) / skip);
  const pos = new Float32Array((cols + 1) * (rows + 1) * 3);
  const nor = new Float32Array(pos.length);
  const tex = new Float32Array((cols + 1) * (rows + 1) * 2);
  const at = (c: number, r: number) => t.h[Math.min(t.rows - 1, Math.max(0, r)) * t.cols + Math.min(t.cols - 1, Math.max(0, c))];
  let i = 0;
  for (let r = 0; r <= rows; r++)
    for (let c = 0; c <= cols; c++, i++) {
      const gc = c0 + c * skip;
      const gr = r0 + r * skip;
      const x = t.minX + gc * t.step;
      const z = t.minZ + gr * t.step;
      pos.set([x, at(gc, gr) - drop, z], i * 3);
      const nx = at(gc - 1, gr) - at(gc + 1, gr);
      const nz = at(gc, gr - 1) - at(gc, gr + 1);
      const l = Math.hypot(nx, 2 * t.step, nz);
      nor.set([nx / l, (2 * t.step) / l, nz / l], i * 3);
      tex.set([(x - uv.x) / uv.w, 1 - (z - uv.z) / uv.h], i * 2);
    }
  const idx = new Uint32Array(cols * rows * 6);
  let k = 0;
  for (let r = 0; r < rows; r++)
    for (let c = 0; c < cols; c++) {
      const a = r * (cols + 1) + c;
      const b = a + 1;
      const d = a + cols + 1;
      // Same split as Surface.ground, so a shoe stands exactly on the drawn triangle.
      idx.set([a, d, b, b, d, d + 1], k);
      k += 6;
    }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  g.setAttribute("normal", new THREE.BufferAttribute(nor, 3));
  g.setAttribute("uv", new THREE.BufferAttribute(tex, 2));
  g.setIndex(new THREE.BufferAttribute(idx, 1));
  g.computeBoundingSphere();
  return g;
}

/** Where the fine tiles lie. The coarse ground is cut out there. */
export type Holes = THREE.Vector2[];
export const noHoles = (): Holes => Array.from({ length: TILES }, () => new THREE.Vector2(1e6, 1e6));

/** The ground of one piece of town, as seen from afar. `px` is the side of its picture. */
export function farGround(painter: GroundPainter, { terrain: t }: Surface, own: BBox, px: number, holes: Holes): THREE.Mesh {
  const w = (t.cols - 1) * t.step;
  const h = (t.rows - 1) * t.step;
  const canvas = document.createElement("canvas");
  const k = px / Math.max(w, h);
  canvas.width = Math.round(w * k);
  canvas.height = Math.round(h * k);
  painter.paint(canvas, t.minX, t.minZ, w, h, false, false);
  const at = (v: number, min: number) => Math.round((v - min) / t.step);
  const m = new THREE.Mesh(groundPatch(t, at(own.minX, t.minX), at(own.minZ, t.minZ), at(own.maxX, t.minX), at(own.maxZ, t.minZ), FAR_SKIP, 0.05, { x: t.minX, z: t.minZ, w, h }), groundMaterial(texture(canvas, true), null, holes));
  m.receiveShadow = true;
  m.name = "far ground";
  return m;
}

interface Tile {
  i: number;
  j: number;
  mesh: THREE.Mesh;
  colour: HTMLCanvasElement;
  mask: HTMLCanvasElement;
  tc: THREE.CanvasTexture;
  tm: THREE.CanvasTexture;
}

/** What a tile is painted from. */
export type Paintable = { painter: GroundPainter; surface: Surface };

/** The ground under his feet. */
export class Ground {
  readonly group = new THREE.Group();
  readonly holes = noHoles();
  private readonly minX: number;
  private readonly minZ: number;
  private readonly find: (x: number, z: number) => Paintable | null;
  private readonly tiles: Tile[] = [];
  private readonly tilePx: number;

  /** `find` says which piece of town lies somewhere, if it is there already. */
  constructor(minX: number, minZ: number, find: (x: number, z: number) => Paintable | null, tilePx = 1024) {
    this.minX = minX;
    this.minZ = minZ;
    this.find = find;
    this.tilePx = tilePx;
  }

  /** Keep the fine tiles around this spot. Paints at most one per call, so no frame stalls. */
  update(x: number, z: number, all = false) {
    const ci = Math.floor((x - this.minX) / TILE);
    const cj = Math.floor((z - this.minZ) / TILE);
    const need: Array<[number, number, number]> = [];
    for (let i = ci - RING; i <= ci + RING; i++) for (let j = cj - RING; j <= cj + RING; j++) if (!this.tiles.some((q) => q.i === i && q.j === j)) need.push([i, j, Math.hypot(this.minX + (i + 0.5) * TILE - x, this.minZ + (j + 0.5) * TILE - z)]);
    need.sort((a, b) => a[2] - b[2]);
    for (const [i, j] of need) if (this.make(i, j, ci, cj) && !all) return;
  }

  private make(i: number, j: number, ci: number, cj: number): boolean {
    const x = this.minX + i * TILE;
    const z = this.minZ + j * TILE;
    const from = this.find(x + TILE / 2, z + TILE / 2);
    const t = from?.surface.terrain;
    if (!from || !t) return false;
    const c = Math.round((x - t.minX) / t.step);
    const r = Math.round((z - t.minZ) / t.step);
    const n = TILE / t.step;
    if (c + n > t.cols - 1 || r + n > t.rows - 1) return false;
    // Reuse the tile that is furthest behind.
    let tile = this.tiles.length >= TILES ? this.tiles.reduce((a, b) => (Math.max(Math.abs(b.i - ci), Math.abs(b.j - cj)) > Math.max(Math.abs(a.i - ci), Math.abs(a.j - cj)) ? b : a)) : null;
    if (!tile) {
      const colour = document.createElement("canvas");
      const mask = document.createElement("canvas");
      colour.width = colour.height = this.tilePx;
      mask.width = mask.height = this.tilePx / 2;
      const tc = texture(colour, true);
      const tm = texture(mask, false);
      const mesh = new THREE.Mesh(new THREE.BufferGeometry(), groundMaterial(tc, tm));
      mesh.receiveShadow = true;
      this.group.add(mesh);
      tile = { i, j, mesh, colour, mask, tc, tm };
      this.tiles.push(tile);
    }
    tile.i = i;
    tile.j = j;
    this.holes[this.tiles.indexOf(tile)].set(x, z);
    from.painter.paint(tile.colour, x, z, TILE, TILE, false, true);
    from.painter.paint(tile.mask, x, z, TILE, TILE, true, true);
    tile.tc.needsUpdate = tile.tm.needsUpdate = true;
    tile.mesh.geometry.dispose();
    tile.mesh.geometry = groundPatch(t, c, r, c + n, r + n, 1, 0, { x, z, w: TILE, h: TILE });
    return true;
  }

  dispose() {
    for (const t of this.tiles) {
      t.mesh.geometry.dispose();
      (t.mesh.material as THREE.Material).dispose();
      t.tc.dispose();
      t.tm.dispose();
    }
  }
}

function texture(c: HTMLCanvasElement, colour: boolean): THREE.CanvasTexture {
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = colour ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  t.anisotropy = 8;
  t.generateMipmaps = true;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  return t;
}
