/** Trees: the ones on the map one by one, and woods filled in where the map only says "wood". */
import * as THREE from "three";
import { clipRing, type BBox, type Scene } from "@rundown/traveller";
import { seeded } from "./human";
import { shared } from "./shape";
import { inRing, type Surface } from "./surface";

/** Trees close by are drawn leaf by leaf, those further off with a handful of cards. */
const NEAR_M = 70;
const CELL = 96;
const FAR_CELL = 192;
/** Further off than this a wood looks as thick with a third of its trees. */
const THIN_M = 520;
const eye = { value: new THREE.Vector2() };
/** metres from the camera at which branches begin to show, and at which they are all there */
const give = { value: new THREE.Vector2(0.4, 1.1) };
/** No more trees than this in the woods of one piece of town. */
const WOODS = 700;
const PIECE_M2 = 384 ** 2;
const time = { value: 0 };

/** A few hundred painted leaves; the cards of a crown are cut out of it. */
function leafTexture(): THREE.CanvasTexture {
  const n = 512;
  const c = document.createElement("canvas");
  c.width = c.height = n;
  const g = c.getContext("2d")!;
  const r = seeded(5);
  g.clearRect(0, 0, n, n);
  for (let i = 0; i < 1150; i++) {
    const a = r() * Math.PI * 2;
    const d = r() ** 0.62 * n * 0.47;
    const x = n / 2 + Math.cos(a) * d;
    const y = n / 2 + Math.sin(a) * d;
    const l = 8 + r() * 8;
    const light = 27 + r() * 25;
    g.save();
    g.translate(x, y);
    g.rotate(r() * Math.PI * 2);
    g.fillStyle = `hsl(${66 + r() * 30}, ${20 + r() * 15}%, ${light}%)`;
    g.beginPath();
    g.moveTo(-l, 0);
    g.quadraticCurveTo(0, -l * 0.62, l, 0);
    g.quadraticCurveTo(0, l * 0.62, -l, 0);
    g.fill();
    g.strokeStyle = `hsla(80, 30%, ${light - 12}%, 0.6)`;
    g.lineWidth = 1;
    g.beginPath();
    g.moveTo(-l, 0);
    g.lineTo(l, 0);
    g.stroke();
    g.restore();
  }
  // A solid corner for the bark.
  g.fillStyle = "#ffffff";
  g.fillRect(0, 0, 26, 26);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.generateMipmaps = true;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.anisotropy = 4;
  return t;
}

/** One tree, 1 unit tall: a trunk with a few limbs and a crown of leaf cards that light as one soft ball. */
function treeShape(kind: 0 | 1, cards: number, seed: number): THREE.BufferGeometry {
  const r = seeded(seed);
  const pos: number[] = [];
  const nor: number[] = [];
  const uv: number[] = [];
  const col: number[] = [];
  const bark = new THREE.Color(kind ? "#5b4a3b" : "#6a5b4b");
  const limb = (ax: number, ay: number, az: number, bx: number, by: number, bz: number, ra: number, rb: number, sides = 6) => {
    const d = new THREE.Vector3(bx - ax, by - ay, bz - az).normalize();
    const s = new THREE.Vector3().crossVectors(d, Math.abs(d.y) > 0.9 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0)).normalize();
    const t = new THREE.Vector3().crossVectors(s, d);
    for (let i = 0; i < sides; i++) {
      const p: number[][] = [];
      for (const [k, q] of [[i, 0], [i + 1, 0], [i + 1, 1], [i, 1]] as const) {
        const a = (k / sides) * Math.PI * 2;
        const n = [s.x * Math.cos(a) + t.x * Math.sin(a), s.y * Math.cos(a) + t.y * Math.sin(a), s.z * Math.cos(a) + t.z * Math.sin(a)];
        const w = q ? rb : ra;
        p.push([(q ? bx : ax) + n[0] * w, (q ? by : ay) + n[1] * w, (q ? bz : az) + n[2] * w, ...n]);
      }
      for (const j of [0, 2, 1, 0, 3, 2]) {
        pos.push(p[j][0], p[j][1], p[j][2]);
        nor.push(p[j][3], p[j][4], p[j][5]);
        uv.push(0.02, 0.98);
        col.push(bark.r, bark.g, bark.b);
      }
    }
  };
  const lo = kind ? 0.13 : 0.26;
  const crown = (y: number) => {
    const q = (y - lo) / (1 - lo);
    if (q < 0 || q > 1) return 0;
    return kind ? 0.2 * (1 - q) ** 0.8 + 0.012 : 0.31 * Math.sqrt(Math.max(0, 1 - (2 * q - 0.86) ** 2 * (q > 0.43 ? 0.78 : 1.35)));
  };
  limb(0, -0.03, 0, 0.004, lo + 0.1, 0.006, kind ? 0.017 : 0.021, kind ? 0.012 : 0.015, 8);
  limb(0.004, lo + 0.1, 0.006, 0, kind ? 0.96 : 0.72, 0, kind ? 0.012 : 0.014, 0.003);
  if (!kind)
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2 + r();
      const y = lo + 0.02 + r() * 0.2;
      const l = 0.16 + r() * 0.08;
      limb(0, y, 0, Math.cos(a) * l, y + 0.15 + r() * 0.12, Math.sin(a) * l, 0.009, 0.003, 5);
    }
  const c = new THREE.Vector3();
  const n = new THREE.Vector3();
  const s = new THREE.Vector3();
  const t = new THREE.Vector3();
  const size = (kind ? 0.085 : 0.12) * Math.sqrt(96 / cards) ** 0.75;
  for (let i = 0; i < cards; i++) {
    const y = lo + (1 - lo) * (kind ? 1 - Math.sqrt(1 - r() * 0.97) : r() * 0.97 + 0.02);
    const a = r() * Math.PI * 2;
    const w = crown(y) * (0.55 + 0.45 * Math.sqrt(r()));
    c.set(Math.cos(a) * w, y, Math.sin(a) * w);
    const mid = kind ? y - 0.05 : lo + (1 - lo) * 0.47;
    n.set(c.x, (y - mid) * (kind ? 0.6 : 0.75), c.z).normalize();
    // Cards lie roughly along the outside of the crown, each turned a little its own way.
    const face = n.clone().add(new THREE.Vector3(r() - 0.5, (r() - 0.5) * (kind ? 0.4 : 1), r() - 0.5).multiplyScalar(1.3)).normalize();
    s.crossVectors(face, new THREE.Vector3(0, 1, 0));
    if (s.lengthSq() < 0.01) s.set(1, 0, 0);
    s.normalize();
    t.crossVectors(s, face);
    const spin = r() * 6.28;
    const k = size * (0.75 + r() * 0.5);
    const e1 = s.clone().multiplyScalar(Math.cos(spin) * k).addScaledVector(t, Math.sin(spin) * k);
    const e2 = s.clone().multiplyScalar(-Math.sin(spin) * k).addScaledVector(t, Math.cos(spin) * k * (kind ? 0.7 : 1));
    // Darker inside and below, where little light gets in.
    const depth = 0.55 + 0.45 * (w / Math.max(0.02, crown(y)));
    const shade = depth * (0.72 + 0.36 * ((y - lo) / (1 - lo)));
    const tint = kind ? [0.5, 0.68, 0.52] : [0.96, 1, 0.86];
    const q = [
      [-1, -1, 0.06, 0.06],
      [1, -1, 0.94, 0.06],
      [1, 1, 0.94, 0.94],
      [-1, 1, 0.06, 0.94],
    ];
    for (const j of [0, 1, 2, 0, 2, 3]) {
      const [u, v, tu, tv] = q[j];
      const p = c.clone().addScaledVector(e1, u).addScaledVector(e2, v);
      pos.push(p.x, p.y, p.z);
      nor.push(n.x, n.y, n.z);
      uv.push(tu, tv);
      col.push(shade * tint[0], shade * tint[1], shade * tint[2]);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("normal", new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
  g.setAttribute("color", new THREE.Float32BufferAttribute(col, 3));
  return g;
}

function leafMaterial(map: THREE.Texture, near: boolean): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial({ map, vertexColors: true, alphaTest: 0.42, side: THREE.DoubleSide, roughness: 0.85, envMapIntensity: 0.6 });
  m.onBeforeCompile = (s) => {
    s.uniforms.uT = time;
    s.uniforms.uEye = eye;
    s.uniforms.uGive = give;
    s.vertexShader = s.vertexShader.replace("#include <common>", "#include <common>\nuniform float uT;\nuniform vec2 uEye;").replace(
      "#include <begin_vertex>",
      /* glsl */ `#include <begin_vertex>
      #ifdef USE_INSTANCING
      { float ph = instanceMatrix[3].x * 0.37 + instanceMatrix[3].z * 0.21;
        float k = max(0.0, position.y - 0.2);
        transformed.x += k * k * 0.022 * sin(uT * 0.9 + ph) + k * 0.004 * sin(uT * 3.1 + ph * 3.0 + position.z * 30.0);
        transformed.z += k * k * 0.016 * sin(uT * 0.7 + ph * 1.7) + k * 0.004 * sin(uT * 2.7 + position.x * 30.0);
        if (distance(instanceMatrix[3].xz, uEye) ${near ? ">" : "<="} ${NEAR_M.toFixed(1)}) transformed *= 0.0; }
      #endif`,
    );
    // Both faces of a leaf light like the outside of the crown.
    s.fragmentShader = s.fragmentShader
      .replace("#include <common>", "#include <common>\nuniform vec2 uGive;")
      .replace("#include <alphatest_fragment>", "#include <alphatest_fragment>\nif (fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) >= smoothstep(uGive.x, uGive.y, length(vViewPosition))) discard;")
      .replace("#include <normal_fragment_begin>", "#include <normal_fragment_begin>\nnormal = normalize(vNormal);\nnonPerturbedNormal = normal;");
  };
  m.customProgramCacheKey = () => (near ? "leaves-near" : "leaves-far");
  return m;
}

interface Kit {
  leaves: [near: THREE.Material, far: THREE.Material];
  close: THREE.BufferGeometry[];
  away: THREE.BufferGeometry[];
}
const kits = new Map<number, Kit>();
/** All the trees in town come out of the same few moulds. */
function kitFor(detail: number): Kit {
  let kit = kits.get(detail);
  if (!kit) {
    const map = leafTexture();
    kit = {
      leaves: [leafMaterial(map, true), leafMaterial(map, false)],
      close: [treeShape(0, Math.round(150 * detail), 1), treeShape(0, Math.round(130 * detail), 2), treeShape(1, Math.round(170 * detail), 3)].map(shared),
      away: [treeShape(0, 30, 4), treeShape(0, 26, 5), treeShape(1, 34, 6)].map(shared),
    };
    kits.set(detail, kit);
  }
  return kit;
}

/** Branches closer to the camera than this give way, so that a crown never hides him. */
export function partBranches(upTo: number) {
  give.value.set(upTo, upTo + 0.6 + upTo * 0.25);
}

/** For the wind, and for which trees are close: `x`, `z` is the camera. */
export function sway(t: number, x: number, z: number) {
  time.value = t;
  eye.value.set(x, z);
}

/** The trees of one piece of town. */
export class Plants {
  readonly group = new THREE.Group();
  private readonly near: THREE.InstancedMesh[] = [];
  private readonly far: Array<{ mesh: THREE.InstancedMesh; all: number }> = [];

  /** `own`: only what grows in here. */
  constructor(scene: Pick<Scene, "trees" | "ways" | "buildings" | "green">, surface: Surface, own: BBox, detail = 1) {
    const r = seeded(77);
    const spots: Array<[x: number, y: number, z: number, kind: 0 | 1, h: number]> = [];
    for (let i = 0; i < scene.trees.length; i += 4) spots.push([scene.trees[i], surface.ground(scene.trees[i], scene.trees[i + 2]), scene.trees[i + 2], scene.trees[i + 3] ? 1 : 0, 7 + r() * 6]);

    // Woods are only an outline on the map. Trees stay clear of every path through them.
    const paths = new Map<number, number[][]>();
    const key = (x: number, z: number) => Math.floor(x / 16) * 100003 + Math.floor(z / 16);
    for (const w of scene.ways) {
      const [ax, , az, bx, , bz] = w.p;
      for (let i = Math.floor((Math.min(ax, bx) - 5) / 16); i <= Math.floor((Math.max(ax, bx) + 5) / 16); i++)
        for (let j = Math.floor((Math.min(az, bz) - 5) / 16); j <= Math.floor((Math.max(az, bz) + 5) / 16); j++) {
          const k = i * 100003 + j;
          const l = paths.get(k);
          if (l) l.push([ax, az, bx, bz, w.w / 2 + 2.4]);
          else paths.set(k, [[ax, az, bx, bz, w.w / 2 + 2.4]]);
        }
    }
    const houses = new Map<number, number[][]>();
    for (const b of scene.buildings) {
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
      for (let i = Math.floor((x0 - 4) / 16); i <= Math.floor((x1 + 4) / 16); i++) for (let j = Math.floor((z0 - 4) / 16); j <= Math.floor((z1 + 4) / 16); j++) {
        const k = i * 100003 + j;
        const l = houses.get(k);
        if (l) l.push(b.o);
        else houses.set(k, [b.o]);
      }
    }
    const clear = (x: number, z: number) => {
      for (const [ax, az, bx, bz, m] of paths.get(key(x, z)) ?? []) {
        const dx = bx - ax;
        const dz = bz - az;
        const t = Math.min(1, Math.max(0, ((x - ax) * dx + (z - az) * dz) / Math.max(1e-6, dx * dx + dz * dz)));
        if (Math.hypot(x - ax - dx * t, z - az - dz * t) < m) return false;
      }
      for (const o of houses.get(key(x, z)) ?? []) if (inRing(x, z, o) || inRing(x + 3, z, o) || inRing(x - 3, z, o) || inRing(x, z + 3, o) || inRing(x, z - 3, o)) return false;
      return true;
    };
    const woods = scene.green.filter((g) => g.k === "wood" || g.k === "forest" || g.k === "scrub").map((g) => ({ g, area: Math.abs(ringArea(clipped(g.o, own))) }));
    const { minX, minZ, maxX, maxZ } = own;
    const size = (maxX - minX) * (maxZ - minZ);
    const total = Math.min(size, woods.reduce((sum, w) => sum + w.area, 0));
    const each = Math.max(60, total / (WOODS * detail * Math.max(1, size / PIECE_M2)));
    for (const { g } of woods) {
      const xs = g.o.filter((_, i) => i % 2 === 0);
      const zs = g.o.filter((_, i) => i % 2 === 1);
      const x0 = Math.max(minX, Math.min(...xs));
      const x1 = Math.min(maxX, Math.max(...xs));
      const z0 = Math.max(minZ, Math.min(...zs));
      const z1 = Math.min(maxZ, Math.max(...zs));
      // As thick on this side of the edge as on the other: so many throws per square metre, whatever they hit.
      const throws = Math.round(Math.max(0, x1 - x0) * Math.max(0, z1 - z0) / each);
      for (let i = 0; i < throws; i++) {
        const x = x0 + r() * (x1 - x0);
        const z = z0 + r() * (z1 - z0);
        if (!inRing(x, z, g.o) || !clear(x, z)) continue;
        spots.push([x, surface.ground(x, z), z, r() < 0.22 ? 1 : 0, g.k === "scrub" ? 2.4 + r() * 2.5 : 8 + r() * 8]);
      }
    }

    const { leaves, close, away } = kitFor(detail);
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const Y = new THREE.Vector3(0, 1, 0);
    const c = new THREE.Color();
    for (const [cell, shapes, near] of [[CELL, close, true], [FAR_CELL, away, false]] as const) {
      const cells = new Map<string, typeof spots>();
      for (const s of spots) {
        const kind = s[3] ? 2 : Math.abs(Math.round(s[0] * 7 + s[2] * 3)) % 2;
        const k = `${kind}|${Math.floor(s[0] / cell)},${Math.floor(s[2] / cell)}`;
        const l = cells.get(k);
        if (l) l.push(s);
        else cells.set(k, [s]);
      }
      for (const [k, list] of cells) {
        const im = new THREE.InstancedMesh(shapes[Number(k[0])], leaves[near ? 0 : 1], list.length);
        list.forEach(([x, y, z, , h], n) => {
          const a = Math.abs(Math.sin(x * 12.98 + z * 78.2)) * 6.28;
          const wide = 0.85 + 0.35 * Math.abs(Math.sin(x * 3.1 + z));
          m.compose(new THREE.Vector3(x, y, z), q.setFromAxisAngle(Y, a), new THREE.Vector3(h * wide, h, h * wide));
          im.setMatrixAt(n, m);
          im.setColorAt(n, c.setHSL(0.2 + 0.05 * Math.sin(x + z * 2), 0.12, 0.78 + 0.16 * Math.sin(x * 1.7 - z)));
        });
        im.castShadow = near;
        im.receiveShadow = true;
        im.computeBoundingSphere();
        im.name = near ? "trees" : "far trees";
        if (near) this.near.push(im);
        else this.far.push({ mesh: im, all: list.length });
        this.group.add(im);
      }
    }
  }

  /** `x`, `z` is the camera. */
  update(x: number, z: number) {
    const off = (m: THREE.InstancedMesh) => Math.hypot(m.boundingSphere!.center.x - x, m.boundingSphere!.center.z - z) - m.boundingSphere!.radius;
    for (const m of this.near) m.visible = off(m) < NEAR_M;
    for (const { mesh, all } of this.far) mesh.count = off(mesh) < THIN_M ? all : Math.ceil(all / 3);
  }
}

function ringArea(o: number[]): number {
  let s = 0;
  for (let i = 0, j = o.length - 2; i < o.length; j = i, i += 2) s += o[j] * o[i + 1] - o[i] * o[j + 1];
  return s / 2;
}

const clipped = (o: number[], b: BBox): number[] => clipRing(Array.from({ length: o.length / 2 }, (_, i) => ({ x: o[2 * i], z: o[2 * i + 1] })), b).flatMap((p) => [p.x, p.z]);
