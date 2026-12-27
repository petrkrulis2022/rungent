/**
 * A puddle, and what his feet do to it: rings run out from them, drops fly.
 *
 * Seen from above, water is the dark ground under it; the flatter one looks, the
 * more it is a mirror. The nearest puddle really mirrors the street, and him in it.
 * The others only know where they have the sky before them and where a house.
 */
import * as THREE from "three";
import type { Obstacle } from "@rundown/traveller";
import { dice } from "./shape";

type Floor = (x: number, z: number) => number;
/** 0..1: how much of the way between two points is free of houses. */
export type Sight = (ax: number, ay: number, az: number, bx: number, by: number, bz: number) => number;

const TAU = Math.PI * 2;
const RINGS = 8;
const DROPS = 90;
/** In so many directions it is known whether a puddle has sky or houses before it. */
const WAYS = 12;
/** The water stands this far above the street. */
const LEVEL_M = 0.02;
/** An ankle below this has its shoe in the water. */
const WET_M = 0.135;

/** Rings on the water: where (x, z), for how many seconds, how strong. All puddles share them. */
const rings = { value: Array.from({ length: RINGS }, () => new THREE.Vector4(0, 0, 9, 0)) };
const clock = { value: 0 };

interface Pool {
  /** 1 = the mirror's picture is this one's */
  on: { value: number };
  sky: { value: readonly number[] };
}

/** The picture in the nearest puddle, and where in it a point of the water is. */
const picture = { value: null as THREE.Texture | null };
const lookup = { value: new THREE.Matrix4() };

function waterMaterial(pool: Pool): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial({ color: "#1f1c18", roughness: 0.04, transparent: true, vertexColors: true, depthWrite: false, envMapIntensity: 2 });
  m.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, { uRing: rings, uClock: clock, uSky: pool.sky, uOn: pool.on, uPicture: picture, uLookup: lookup });
    s.vertexShader = s.vertexShader.replace("#include <common>", "#include <common>\nvarying vec3 vAt;\nvarying vec4 vSeen;\nuniform mat4 uLookup;").replace("#include <project_vertex>", "#include <project_vertex>\nvAt = (modelMatrix * vec4(transformed, 1.0)).xyz;\nvSeen = uLookup * vec4(vAt, 1.0);");
    s.fragmentShader = s.fragmentShader
      .replace("#include <common>", `#include <common>\nvarying vec3 vAt;\nvarying vec4 vSeen;\nuniform sampler2D uPicture;\nuniform float uOn;\nuniform vec4 uRing[${RINGS}];\nuniform float uClock;\nuniform float uSky[${WAYS}];`)
      .replace(
        "#include <normal_fragment_maps>",
        `#include <normal_fragment_maps>
        vec2 tilt = 0.008 * vec2(sin(vAt.x * 7.0 + vAt.z * 3.0 + uClock * 1.3), sin(vAt.z * 9.0 - vAt.x * 2.0 - uClock * 1.1));
        float crest = 0.0;
        for (int i = 0; i < ${RINGS}; i++) {
          vec4 q = uRing[i];
          if (q.w <= 0.0) continue;
          vec2 to = vAt.xz - q.xy;
          float r = length(to);
          float back = r - 0.62 * q.z - 0.05;
          float w = q.w * exp(-1.9 * q.z) * exp(-pow(back * 6.5, 2.0));
          float c = cos(back * 46.0);
          tilt += to / max(r, 0.03) * w * c * 0.55;
          crest += w * max(0.0, c);
        }
        normal = normalize(normal + (viewMatrix * vec4(tilt.x, 0.0, tilt.y, 0.0)).xyz);`,
      )
      .replace(
        "#include <lights_fragment_end>",
        `#include <lights_fragment_end>
        // What the mirror shows is what stands over there: sky, or the walls.
        vec3 there = inverseTransformDirection(reflect(-normalize(vViewPosition), normal), viewMatrix);
        float way = fract(atan(there.x, -there.z) / 6.2831853) * float(${WAYS});
        int one = int(way) % ${WAYS};
        float sky = mix(uSky[one], uSky[(one + 1) % ${WAYS}], fract(way));
        sky = max(sky, smoothstep(0.75, 0.95, there.y));
        reflectedLight.indirectSpecular *= sky;
        float mirror = 0.13 + 0.87 * pow(1.0 - clamp(dot(normalize(vViewPosition), normal), 0.0, 1.0), 3.0);
        reflectedLight.indirectSpecular += vec3(0.32, 0.30, 0.26) * (0.75 + 0.5 * there.y) * mirror * (1.0 - sky);
        if (uOn > 0.5) reflectedLight.indirectSpecular = texture2D(uPicture, vSeen.xy / vSeen.w + tilt * 0.09).rgb * mirror;`,
      )
      .replace(
        "#include <opaque_fragment>",
        `outgoingLight += vec3(0.30, 0.32, 0.33) * crest;
        diffuseColor.a *= clamp(0.55 + mirror + crest * 0.5, 0.0, 0.97);
        #include <opaque_fragment>`,
      );
  };
  return m;
}

const damp = new THREE.MeshBasicMaterial({ color: "#17130f", transparent: true, opacity: 0.42, vertexColors: true, depthWrite: false });

/** How far the water reaches from the middle, by direction: nothing about its edge is straight or even. */
export function shore(o: Obstacle): (a: number) => number {
  const rnd = dice(o.id);
  const p = Array.from({ length: 4 }, () => rnd() * TAU);
  const [rx, rz] = [o.width / 2, o.depth / 2];
  const most = Math.min(0.2, 0.3 * Math.min(rx, rz));
  return (a) => {
    const round = 1 / Math.hypot(Math.cos(a) / rx, Math.sin(a) / rz);
    const x = Math.cos(a) * round;
    const z = Math.sin(a) * round;
    // Waves in metres, not in degrees: along the edge of a wide one they would be drawn out to a straight line.
    const wave = 0.5 * Math.sin(x * 2.3 + z * 1.1 + p[0]) + 0.34 * Math.sin(x * 4.9 - z * 2.2 + p[1]) + 0.2 * Math.sin(x * 9.7 + z * 6.1 + p[2]) + 0.1 * Math.sin(x * 19 - z * 15 + p[3]);
    return round + most * (0.75 * wave - 0.35);
  };
}

export function puddle(o: Obstacle, floor: Floor, sight?: Sight): THREE.Group {
  const g = new THREE.Group();
  const edge = shore(o);
  const n = Math.round(Math.min(220, Math.max(48, (o.width + o.depth) * 14)));
  /** Rings of points from the middle outwards: how far out, and how solid the colour is there. */
  const sheet = (up: number, steps: readonly (readonly [far: number, plus: number, solid: number])[]) => {
    const pos: number[] = [0, floor(0, 0) + up, 0];
    const col: number[] = [1, 1, 1, steps[0][2]];
    const idx: number[] = [];
    steps.forEach(([far, plus, solid], k) => {
      for (let i = 0; i < n; i++) {
        // Points as dense along the long sides as at the ends.
        const a = Math.atan2(Math.sin((i / n) * TAU) * o.depth, Math.cos((i / n) * TAU) * o.width);
        const r = edge(a) * far + plus;
        const x = Math.cos(a) * r;
        const z = Math.sin(a) * r;
        pos.push(x, floor(x, z) + up, z);
        col.push(1, 1, 1, solid);
        const j = (i + 1) % n;
        const at = 1 + k * n;
        if (k === 0) idx.push(0, at + j, at + i);
        else idx.push(at - n + i, at - n + j, at + i, at - n + j, at + j, at + i);
      }
    });
    const b = new THREE.BufferGeometry();
    b.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
    b.setAttribute("color", new THREE.Float32BufferAttribute(col, 4));
    b.setIndex(idx);
    b.computeVertexNormals();
    return b;
  };
  const wet = new THREE.Mesh(sheet(LEVEL_M - 0.008, [[0.9, 0, 1], [1, 0.03, 0.95], [1, 0.16, 0]]), damp);
  const pool: Pool = { on: { value: 0 }, sky: { value: skyline(o, sight) } };
  const top = new THREE.Mesh(sheet(LEVEL_M, [[0.45, 0, 1], [0.86, 0, 0.92], [1, 0, 0.35]]), waterMaterial(pool));
  top.userData.pool = pool;
  wet.renderOrder = 1;
  top.renderOrder = 2;
  top.receiveShadow = true;
  top.name = "water";
  g.add(wet, top);
  return g;
}

/** Round the compass, whether the sky comes down low (1) or a house stands there (0). On a square it does everywhere, in a lane only along it. */
function skyline(o: Obstacle, sight?: Sight): number[] {
  return Array.from({ length: WAYS }, (_, i) => {
    const a = (i / WAYS) * TAU;
    return !sight || sight(o.x, o.y + 0.4, o.z, o.x + Math.sin(a) * 24, o.y + 12, o.z - Math.cos(a) * 24) > 0.97 ? 1 : 0;
  });
}

/** Beyond this a puddle is a bright streak, and nobody misses the picture in it. */
const MIRROR_M = 16;
const UP = new THREE.Vector3(0, 1, 0);

/** What the puddle nearest to one camera shows it: the street upside down, and him in it. */
export class Mirror {
  private readonly lookup = new THREE.Matrix4();
  private readonly target = new THREE.WebGLRenderTarget(16, 16, { type: THREE.HalfFloatType });
  private readonly cam = new THREE.PerspectiveCamera();
  private readonly ball = new THREE.Sphere();
  private readonly frustum = new THREE.Frustum();
  private readonly m = new THREE.Matrix4();
  private readonly plane = new THREE.Plane();
  private readonly clip = new THREE.Vector4();
  private readonly q = new THREE.Vector4();
  private of: Pool | null = null;

  /** Take the picture. `size` is that of the whole view, `hide` what lies on the street and must not be in it. */
  take(r: THREE.WebGLRenderer, scene: THREE.Scene, cam: THREE.PerspectiveCamera, size: THREE.Vector2, pools: readonly THREE.Mesh[], hide: readonly THREE.Object3D[]) {
    this.of = null;
    if (!pools.length) return;
    this.frustum.setFromProjectionMatrix(this.m.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse));
    let near: THREE.Mesh | null = null;
    let least = MIRROR_M;
    for (const p of pools) {
      if (!p.geometry.boundingSphere) p.geometry.computeBoundingSphere();
      this.ball.copy(p.geometry.boundingSphere!).applyMatrix4(p.matrixWorld);
      const d = this.ball.distanceToPoint(cam.position);
      if (d < least && this.frustum.intersectsSphere(this.ball)) [near, least] = [p, d];
    }
    if (!near) return;
    const level = near.getWorldPosition(new THREE.Vector3()).y + LEVEL_M;
    if (cam.position.y < level + 0.05) return;

    // The same camera, standing on its head under the street.
    const v = this.cam;
    const ahead = cam.getWorldDirection(new THREE.Vector3()).reflect(UP);
    v.position.set(cam.position.x, 2 * level - cam.position.y, cam.position.z);
    v.up.set(0, 1, 0).applyQuaternion(cam.quaternion).reflect(UP);
    v.lookAt(ahead.add(v.position));
    v.near = cam.near;
    v.far = cam.far;
    v.updateMatrixWorld();
    v.projectionMatrix.copy(cam.projectionMatrix);
    this.lookup.set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1).multiply(v.projectionMatrix).multiply(v.matrixWorldInverse);
    // Nothing under the water: its near plane is the water itself (Lengyel, "Oblique View Frustum Depth Projection and Clipping").
    this.plane.set(UP, -level).applyMatrix4(v.matrixWorldInverse);
    const e = v.projectionMatrix.elements;
    this.clip.set(this.plane.normal.x, this.plane.normal.y, this.plane.normal.z, this.plane.constant);
    this.q.set((Math.sign(this.clip.x) + e[8]) / e[0], (Math.sign(this.clip.y) + e[9]) / e[5], -1, (1 + e[10]) / e[14]);
    this.clip.multiplyScalar(2 / this.clip.dot(this.q));
    [e[2], e[6], e[10], e[14]] = [this.clip.x, this.clip.y, this.clip.z + 1, this.clip.w];
    v.projectionMatrixInverse.copy(v.projectionMatrix).invert();

    // Half as sharp as the street itself: water is never quite still.
    const [w, h] = [Math.max(16, Math.round(size.x / 2)), Math.max(16, Math.round(size.y / 2))];
    if (this.target.width !== w || this.target.height !== h) this.target.setSize(w, h);
    const kept = [...pools, ...hide].filter((o) => o.visible);
    for (const o of kept) o.visible = false;
    r.setRenderTarget(this.target);
    r.clear();
    r.render(scene, v);
    r.setRenderTarget(null);
    for (const o of kept) o.visible = true;
    this.of = near.userData.pool as Pool;
  }

  /** Put it into the water while this camera draws the street. It is no use to any other. */
  show(draw: () => void) {
    if (!this.of) return draw();
    picture.value = this.target.texture;
    lookup.value.copy(this.lookup);
    this.of.on.value = 1;
    draw();
    this.of.on.value = 0;
    picture.value = null;
  }

  dispose() {
    this.of = null;
    this.target.dispose();
  }
}

export interface Sole {
  readonly ax: number;
  readonly ay: number;
  readonly az: number;
}

interface Drop {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  floor: number;
  size: number;
}

/** Rings and drops wherever a shoe comes down in a puddle. */
export class Splash {
  readonly mesh: THREE.InstancedMesh;
  private readonly drops: Drop[] = [];
  private readonly was: { x: number; y: number; z: number; wet: boolean }[] = [];
  private readonly shores = new Map<string, (a: number) => number>();
  private next = 0;
  private readonly m = new THREE.Matrix4();

  constructor() {
    this.mesh = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(1, 0), new THREE.MeshStandardMaterial({ color: "#c3ccd0", roughness: 0.15, transparent: true, opacity: 0.75, envMapIntensity: 1.6 }), DROPS);
    this.mesh.frustumCulled = false;
    this.mesh.count = 0;
  }

  /** Is this spot in the water? */
  private over(o: Obstacle, x: number, z: number): boolean {
    const [dx, dz] = [x - o.x, z - o.z];
    const [c, n] = [Math.cos(o.heading), Math.sin(o.heading)];
    const [across, along] = [dx * c + dz * n, -dx * n + dz * c];
    let edge = this.shores.get(o.id);
    if (!edge) this.shores.set(o.id, (edge = shore(o)));
    return Math.hypot(across, along) < edge(Math.atan2(along, across));
  }

  update(dt: number, soles: readonly Sole[], obstacles: readonly Obstacle[], street: Floor) {
    clock.value += dt;
    for (const r of rings.value) if ((r.z += dt) > 2.4) r.w = 0;
    if (dt > 0) {
      const pools = obstacles.filter((o) => o.kind === "puddle");
      soles.forEach((s, i) => {
        const w = this.was[i];
        const wet = pools.some((o) => this.over(o, s.ax, s.az)) && s.ay - street(s.ax, s.az) < WET_M;
        if (wet && w && !w.wet) {
          // The harder a foot comes down, the higher it splashes.
          const fall = Math.max(0, (w.y - s.ay) / dt);
          const [vx, vz] = [(s.ax - w.x) / dt, (s.az - w.z) / dt];
          this.at(s.ax, street(s.ax, s.az) + LEVEL_M, s.az, Math.min(1, 0.25 + fall * 0.22 + Math.hypot(vx, vz) * 0.05), vx, vz);
        }
        this.was[i] = { x: s.ax, y: s.ay, z: s.az, wet };
      });
    }
    let n = 0;
    for (let i = this.drops.length - 1; i >= 0; i--) {
      const d = this.drops[i];
      d.vy -= 9.8 * dt;
      d.x += d.vx * dt;
      d.y += d.vy * dt;
      d.z += d.vz * dt;
      if (d.y < d.floor) this.drops.splice(i, 1);
    }
    for (const d of this.drops) {
      // Flying fast they are drawn out.
      const long = 1 + Math.min(1.6, Math.abs(d.vy) * 0.55);
      this.mesh.setMatrixAt(n++, this.m.makeScale(d.size, d.size * long, d.size).setPosition(d.x, d.y, d.z));
    }
    this.mesh.count = n;
    if (n) this.mesh.instanceMatrix.needsUpdate = true;
  }

  private at(x: number, y: number, z: number, force: number, vx: number, vz: number) {
    rings.value[this.next].set(x, z, 0, 0.4 + 0.6 * force);
    this.next = (this.next + 1) % RINGS;
    const many = Math.round(5 + 24 * force * force);
    for (let i = 0; i < many && this.drops.length < DROPS; i++) {
      const a = Math.random() * TAU;
      const out = (0.35 + 1.1 * Math.random()) * (0.4 + force);
      this.drops.push({ x: x + Math.cos(a) * 0.07, y: y + 0.01, z: z + Math.sin(a) * 0.07, vx: Math.cos(a) * out + vx * 0.12, vy: (0.7 + 1.5 * Math.random()) * (0.35 + force), vz: Math.sin(a) * out + vz * 0.12, floor: y, size: 0.005 + 0.007 * Math.random() });
    }
  }

  dispose() {
    this.mesh.geometry.dispose();
    (this.mesh.material as THREE.Material).dispose();
    this.mesh.dispose();
    for (const r of rings.value) r.w = 0;
  }
}
