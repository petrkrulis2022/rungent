/** Small helpers for building solid things out of code: one growing pile of triangles, one stone shader. */
import * as THREE from "three";
import { BUMP_GLSL, DETAIL_M, detailTexture } from "./ground";

export type V3 = readonly [number, number, number];

/** How the surface looks up close. */
export const PLAIN = 0;
export const SLABS = 1;
export const COBBLES = 2;
export const BLOCKS = 3;
export const LEAVES = 4;
export const WOOD = 5;
export const METAL = 6;

/** Random numbers that are the same everywhere for one thing, and different for the next. */
export function dice(id: string): () => number {
  let a = 2166136261;
  for (let i = 0; i < id.length; i++) a = Math.imul(a ^ id.charCodeAt(i), 16777619);
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export class Shape {
  readonly pos: number[] = [];
  readonly nor: number[] = [];
  readonly uv: number[] = [];
  readonly col: number[] = [];
  readonly kind: number[] = [];

  get empty() {
    return this.pos.length === 0;
  }

  private put(p: V3, n: V3, u: number, v: number, c: THREE.Color, k: number) {
    this.pos.push(p[0], p[1], p[2]);
    this.nor.push(n[0], n[1], n[2]);
    this.uv.push(u, v);
    this.col.push(c.r, c.g, c.b);
    this.kind.push(k);
  }

  tri(a: V3, b: V3, c: V3, n: V3, uv: readonly [number, number, number, number, number, number], col: THREE.Color, k = PLAIN) {
    this.put(a, n, uv[0], uv[1], col, k);
    this.put(b, n, uv[2], uv[3], col, k);
    this.put(c, n, uv[4], uv[5], col, k);
  }

  /** Four corners counter-clockwise as seen from outside. */
  quad(a: V3, b: V3, c: V3, d: V3, col: THREE.Color, k = PLAIN, u0 = 0, v0 = 0) {
    const ux = b[0] - a[0];
    const uy = b[1] - a[1];
    const uz = b[2] - a[2];
    const wx = d[0] - a[0];
    const wy = d[1] - a[1];
    const wz = d[2] - a[2];
    let nx = uy * wz - uz * wy;
    let ny = uz * wx - ux * wz;
    let nz = ux * wy - uy * wx;
    const l = Math.hypot(nx, ny, nz);
    if (l < 1e-9) {
      // A quad with one side of zero length: take the other corner instead.
      const vx = c[0] - b[0];
      const vy = c[1] - b[1];
      const vz = c[2] - b[2];
      nx = uy * vz - uz * vy;
      ny = uz * vx - ux * vz;
      nz = ux * vy - uy * vx;
    }
    const m = Math.hypot(nx, ny, nz) || 1;
    const n: V3 = [nx / m, ny / m, nz / m];
    const lu = Math.hypot(ux, uy, uz);
    const lv = Math.hypot(wx, wy, wz);
    this.tri(a, b, c, n, [u0, v0, u0 + lu, v0, u0 + lu, v0 + lv], col, k);
    this.tri(a, c, d, n, [u0, v0, u0 + lu, v0 + lv, u0, v0 + lv], col, k);
  }

  /** A bar with its own heading: w across, h up, d along the heading, standing on y. */
  box(x: number, y: number, z: number, w: number, h: number, d: number, heading: number, col: THREE.Color, k = PLAIN, taper = 1) {
    const s = Math.sin(heading);
    const c = Math.cos(heading);
    const p = (a: number, b: number, e: number): V3 => [x + c * a + s * e, y + b, z + s * a - c * e];
    const w0 = w / 2;
    const d0 = d / 2;
    const w1 = w0 * taper;
    const d1 = d0 * taper;
    this.quad(p(-w0, 0, -d0), p(w0, 0, -d0), p(w1, h, -d1), p(-w1, h, -d1), col, k);
    this.quad(p(w0, 0, d0), p(-w0, 0, d0), p(-w1, h, d1), p(w1, h, d1), col, k);
    this.quad(p(w0, 0, -d0), p(w0, 0, d0), p(w1, h, d1), p(w1, h, -d1), col, k);
    this.quad(p(-w0, 0, d0), p(-w0, 0, -d0), p(-w1, h, -d1), p(-w1, h, d1), col, k);
    this.quad(p(-w1, h, -d1), p(w1, h, -d1), p(w1, h, d1), p(-w1, h, d1), col, k);
    this.quad(p(-w0, 0, d0), p(w0, 0, d0), p(w0, 0, -d0), p(-w0, 0, -d0), col, k);
  }

  /** Something turned on a lathe: pairs of radius and height, bottom to top. */
  lathe(x: number, y: number, z: number, profile: ReadonlyArray<readonly [number, number]>, sides: number, col: THREE.Color, k = PLAIN, squash = 1) {
    for (let i = 0; i < sides; i++) {
      const a0 = (i / sides) * Math.PI * 2;
      const a1 = ((i + 1) / sides) * Math.PI * 2;
      for (let j = 0; j + 1 < profile.length; j++) {
        const [r0, h0] = profile[j];
        const [r1, h1] = profile[j + 1];
        const l = Math.hypot(r1 - r0, h1 - h0) || 1;
        const ny = (r0 - r1) / l;
        const nr = (h1 - h0) / l;
        const at = (a: number, r: number, h: number): V3 => [x + Math.sin(a) * r, y + h, z + Math.cos(a) * r * squash];
        const n = (a: number): V3 => [Math.sin(a) * nr, ny, Math.cos(a) * nr];
        const c0 = i * 0.2;
        this.put(at(a0, r0, h0), n(a0), c0, h0, col, k);
        this.put(at(a1, r0, h0), n(a1), c0 + 0.2, h0, col, k);
        this.put(at(a1, r1, h1), n(a1), c0 + 0.2, h1, col, k);
        this.put(at(a0, r0, h0), n(a0), c0, h0, col, k);
        this.put(at(a1, r1, h1), n(a1), c0 + 0.2, h1, col, k);
        this.put(at(a0, r1, h1), n(a0), c0, h1, col, k);
      }
    }
  }

  geometry(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute("normal", new THREE.Float32BufferAttribute(this.nor, 3));
    g.setAttribute("uv", new THREE.Float32BufferAttribute(this.uv, 2));
    g.setAttribute("color", new THREE.Float32BufferAttribute(this.col, 3));
    g.setAttribute("aKind", new THREE.Float32BufferAttribute(this.kind, 1));
    g.computeBoundingSphere();
    return g;
  }
}

/** One shape for the whole town: it stays when a piece of town goes. */
export function shared(g: THREE.BufferGeometry): THREE.BufferGeometry {
  g.userData.shared = true;
  return g;
}

/** Give back the memory of everything in here. */
export function discard(group: THREE.Object3D) {
  group.traverse((o) => {
    if (!(o instanceof THREE.Mesh)) return;
    if (!o.geometry.userData.shared) o.geometry.dispose();
    if (o instanceof THREE.InstancedMesh) o.dispose();
  });
}

/** One pile per piece of town, so what is behind you is not drawn. */
export class Shapes {
  private readonly map = new Map<string, Shape>();
  private readonly size: number;
  constructor(size = 320) {
    this.size = size;
  }
  at(x: number, z: number): Shape {
    const k = `${Math.floor(x / this.size)},${Math.floor(z / this.size)}`;
    let s = this.map.get(k);
    if (!s) this.map.set(k, (s = new Shape()));
    return s;
  }
  meshes(material: THREE.Material, name: string): THREE.Mesh[] {
    return [...this.map.values()]
      .filter((s) => !s.empty)
      .map((s) => {
        const m = new THREE.Mesh(s.geometry(), material);
        m.castShadow = m.receiveShadow = true;
        m.name = name;
        return m;
      });
  }
}

let solid: THREE.MeshStandardMaterial | null = null;
/** Stone, wood, metal and hedges in one material: the attribute `aKind` says which. */
export function solidMaterial(): THREE.MeshStandardMaterial {
  if (solid) return solid;
  const m = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.92, metalness: 0 });
  m.onBeforeCompile = (s) => {
    s.uniforms.uDetail = { value: detailTexture() };
    s.vertexShader = s.vertexShader.replace("#include <common>", "#include <common>\nattribute float aKind;\nflat varying float vK;\nvarying vec2 vM;").replace("#include <project_vertex>", "#include <project_vertex>\nvK = aKind; vM = uv;");
    s.fragmentShader = s.fragmentShader
      .replace("#include <common>", `#include <common>\nflat varying float vK;\nvarying vec2 vM;\nuniform sampler2D uDetail;\nfloat gH = 0.0;\n${BUMP_GLSL}\nfloat h1(float n) { return fract(sin(n * 12.9898) * 43758.5453); }`)
      .replace(
        "#include <color_fragment>",
        /* glsl */ `#include <color_fragment>
        {
          vec4 d = texture2D(uDetail, vM / ${DETAIL_M.toFixed(2)}) - 0.5;
          float big = texture2D(uDetail, vM * 0.09 + 0.3).b - 0.5;
          float near = 1.0 - smoothstep(16.0, 70.0, length(vViewPosition));
          float amp = 0.75;
          if (vK < 0.5) { gH = d.b * 0.5; }
          else if (vK < 1.5) { gH = d.g * 0.9; }
          else if (vK < 2.5) { gH = d.r * 1.2; amp = 0.95; }
          else if (vK < 3.5) {
            float row = floor(vM.y / 0.38);
            vec2 b = vec2(mod(vM.x + row * 0.37, 0.84), mod(vM.y, 0.38));
            float j = smoothstep(0.0, 0.035, min(min(b.x, 0.84 - b.x), min(b.y, 0.38 - b.y)));
            gH = (j - 1.0) * 0.6 + d.b * 0.45 + (h1(floor((vM.x + row * 0.37) / 0.84) + row * 17.0) - 0.5) * 0.35;
            amp = 0.9;
          }
          else if (vK < 4.5) { gH = d.a * 0.9 + d.b * 1.1; amp = 1.35; }
          else if (vK < 5.5) { gH = texture2D(uDetail, vM * vec2(0.2, 2.6)).b - 0.5; amp = 0.8; }
          else { gH = 0.0; roughnessFactorHint = 0.45; }
          diffuseColor.rgb *= (1.0 + big * 0.35) * (1.0 + gH * amp * (0.4 + 0.6 * near));
          gH *= near;
        }`,
      )
      .replace("float gH = 0.0;", "float gH = 0.0;\nfloat roughnessFactorHint = 1.0;")
      .replace("#include <roughnessmap_fragment>", "#include <roughnessmap_fragment>\nroughnessFactor *= roughnessFactorHint;")
      .replace("#include <normal_fragment_maps>", "#include <normal_fragment_maps>\nnormal = bumpBy(-vViewPosition, normal, gH * 0.02, faceDirection);");
  };
  solid = m;
  return m;
}
