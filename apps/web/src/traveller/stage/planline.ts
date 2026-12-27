/** The way he means to go, drawn on the street, and a marker where it ends. */
import * as THREE from "three";
import type { Plan } from "@rundown/traveller";
import type { Surface } from "./surface";

const COLOUR: Record<string, string> = { foot: "#00c96b", bike: "#ffb020", car: "#2f9bff" };

export class PlanLine {
  readonly group = new THREE.Group();
  private readonly material = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    uniforms: { uDone: { value: 0 }, uTime: { value: 0 }, uStrong: { value: 1 }, uWide: { value: 1 } },
    vertexShader: /* glsl */ `
      attribute float aS; attribute float aSide; attribute vec3 aColour; attribute vec2 aOut;
      uniform float uWide; varying float vS; varying float vSide; varying vec3 vC; varying float vD;
      void main() {
        vS = aS; vSide = aSide; vC = aColour;
        vec3 p = position + vec3(aOut.x, 0.0, aOut.y) * aSide * 0.11 * uWide;
        vec4 e = modelViewMatrix * vec4(p, 1.0); vD = length(e.xyz);
        gl_Position = projectionMatrix * e; gl_Position.z -= 0.0006 * gl_Position.w;
      }`,
    fragmentShader: /* glsl */ `
      uniform float uDone; uniform float uTime; uniform float uStrong; uniform float uWide;
      varying float vS; varying float vSide; varying vec3 vC; varying float vD;
      void main() {
        float ahead = vS - uDone;
        if (ahead < 1.1) discard;
        float gap = 1.6 * uWide;
        float dash = smoothstep(0.0, 0.05, 0.62 - fract((vS - uTime * 0.8) / gap));
        float edge = 1.0 - smoothstep(0.72, 1.0, abs(vSide));
        float a = dash * edge * smoothstep(1.1, 3.0, ahead) * uStrong;
        a *= mix(1.0, 0.35, smoothstep(60.0, 260.0, vD) * step(uWide, 1.5));
        if (a < 0.01) discard;
        gl_FragColor = vec4(vC, a * 0.9);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
  private readonly pin = new THREE.Group();
  private readonly beam: THREE.Mesh;
  private mesh: THREE.Mesh | null = null;
  private pts: Array<[number, number, number]> = [];
  private cum: number[] = [];
  private at = 0;
  readonly goal = new THREE.Vector3();
  hasGoal = false;

  constructor() {
    this.beam = new THREE.Mesh(
      new THREE.CylinderGeometry(0.35, 0.35, 60, 20, 1, true).translate(0, 30, 0),
      new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending,
        vertexShader: "varying float vH; void main() { vH = position.y / 60.0; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }",
        fragmentShader: "varying float vH; void main() { gl_FragColor = vec4(0.05, 0.9, 0.45, 0.34 * pow(1.0 - vH, 1.6)); }",
      }),
    );
    const ring = new THREE.Mesh(new THREE.RingGeometry(0.75, 0.95, 40).rotateX(-Math.PI / 2).translate(0, 0.06, 0), new THREE.MeshBasicMaterial({ color: "#00d873", transparent: true, opacity: 0.85, depthWrite: false }));
    ring.name = "ring";
    this.pin.add(this.beam, ring);
    this.pin.visible = false;
    this.group.add(this.pin);
  }

  set(plan: Plan | null, surface: Surface) {
    if (this.mesh) {
      this.group.remove(this.mesh);
      this.mesh.geometry.dispose();
      this.mesh = null;
    }
    this.pts = [];
    this.cum = [];
    this.at = 0;
    this.hasGoal = false;
    this.pin.visible = false;
    if (!plan?.legs.length) return;
    const pos: number[] = [];
    const s: number[] = [];
    const side: number[] = [];
    const out: number[] = [];
    const col: number[] = [];
    const idx: number[] = [];
    let run = 0;
    for (const leg of plan.legs) {
      const c = new THREE.Color(COLOUR[leg.mode] ?? COLOUR.foot);
      let prev: [number, number, number] | null = null;
      const lay: Array<[number, number, number]> = [];
      for (const p of leg.pts) {
        if (prev) {
          const d = Math.hypot(p[0] - prev[0], p[2] - prev[2]);
          const n = Math.max(1, Math.ceil(d / 1.2));
          for (let i = 1; i <= n; i++) lay.push([prev[0] + ((p[0] - prev[0]) * i) / n, prev[1] + ((p[1] - prev[1]) * i) / n, prev[2] + ((p[2] - prev[2]) * i) / n]);
        } else lay.push([p[0], p[1], p[2]]);
        prev = p;
      }
      const base = pos.length / 3;
      for (let i = 0; i < lay.length; i++) {
        const [x, y, z] = lay[i];
        if (i) run += Math.hypot(x - lay[i - 1][0], z - lay[i - 1][2]);
        const a = lay[Math.max(0, i - 1)];
        const b = lay[Math.min(lay.length - 1, i + 1)];
        const l = Math.hypot(b[0] - a[0], b[2] - a[2]) || 1;
        const nx = -(b[2] - a[2]) / l;
        const nz = (b[0] - a[0]) / l;
        const g = Math.max(surface.at(x, z, y).y, surface.at(x + nx * 0.1, z + nz * 0.1, y).y, surface.at(x - nx * 0.1, z - nz * 0.1, y).y) + 0.035;
        for (const k of [-1, 1]) {
          pos.push(x, g, z);
          out.push(nx, nz);
          side.push(k);
          s.push(run);
          col.push(c.r, c.g, c.b);
        }
        if (i) {
          const o = base + i * 2;
          idx.push(o - 2, o - 1, o, o - 1, o + 1, o);
        }
        this.pts.push([x, g, z]);
        this.cum.push(run);
      }
    }
    if (!idx.length) return;
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute("aS", new THREE.Float32BufferAttribute(s, 1));
    g.setAttribute("aSide", new THREE.Float32BufferAttribute(side, 1));
    g.setAttribute("aOut", new THREE.Float32BufferAttribute(out, 2));
    g.setAttribute("aColour", new THREE.Float32BufferAttribute(col, 3));
    g.setIndex(idx);
    this.mesh = new THREE.Mesh(g, this.material);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 6;
    this.group.add(this.mesh);
    const end = this.pts[this.pts.length - 1];
    this.goal.set(end[0], end[1], end[2]);
    this.pin.position.copy(this.goal);
    this.pin.visible = this.hasGoal = true;
  }

  /** `high` = seen from far above, where a thin line would vanish. */
  update(t: number, x: number, z: number, high: number, strong: number) {
    // Where along it he is: a little ahead of the last answer, or anywhere if we came in the middle of a trip.
    let best = Infinity;
    let k = this.at;
    const look = (from: number, to: number) => {
      for (let i = from; i < Math.min(this.pts.length, to); i++) {
        const d = Math.hypot(this.pts[i][0] - x, this.pts[i][2] - z);
        if (d < best) {
          best = d;
          k = i;
        }
      }
    };
    look(this.at, this.at + 60);
    if (best > 6) look(0, this.pts.length);
    this.at = k;
    const u = this.material.uniforms;
    u.uDone.value = this.cum[this.at] ?? 0;
    u.uTime.value = t;
    u.uWide.value = high;
    u.uStrong.value = strong;
    if (this.mesh) this.mesh.visible = strong > 0;
    const near = Math.hypot(this.goal.x - x, this.goal.z - z);
    this.beam.scale.set(Math.max(1, high * 1.4), 1, Math.max(1, high * 1.4));
    (this.beam.material as THREE.ShaderMaterial).visible = near > 4;
    const ring = this.pin.getObjectByName("ring")!;
    ring.scale.setScalar((1 + 0.12 * Math.sin(t * 3)) * Math.max(1, high * 0.8));
  }

  dispose() {
    this.mesh?.geometry.dispose();
    this.material.dispose();
  }
}
