/** The way he means to go, drawn on the street, and a marker where it ends. */
import * as THREE from "three";
import type { Plan } from "@rundown/traveller";
import type { Footing } from "./surface";

/** The line is laid in lengths of so many steps, only where the street is there to lay it on. */
const LENGTH = 160;
const STEP_M = 1.2;
const SEEN_M = 1400;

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
  private surface: Footing | null = null;
  /** Every step of the way: where it is, how far along, and in what colour. */
  private pts: Array<[number, number, number]> = [];
  private cum: number[] = [];
  private colours: THREE.Color[] = [];
  /** Here a new leg begins, and the line starts afresh. */
  private breaks = new Set<number>();
  private readonly laid = new Map<number, THREE.Mesh>();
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

  set(plan: Plan | null, surface: Footing) {
    for (const k of [...this.laid.keys()]) this.lift(k);
    this.surface = surface;
    this.pts = [];
    this.cum = [];
    this.colours = [];
    this.breaks.clear();
    this.at = 0;
    this.hasGoal = false;
    this.pin.visible = false;
    let run = 0;
    for (const leg of plan?.legs ?? []) {
      const c = new THREE.Color(COLOUR[leg.mode] ?? COLOUR.foot);
      this.breaks.add(this.pts.length);
      leg.pts.forEach((p, k) => {
        const a = leg.pts[k - 1] ?? p;
        const d = Math.hypot(p[0] - a[0], p[2] - a[2]);
        const n = Math.max(1, Math.ceil(d / STEP_M));
        for (let i = k ? 1 : n; i <= n; i++) {
          this.pts.push([a[0] + ((p[0] - a[0]) * i) / n, a[1] + ((p[1] - a[1]) * i) / n, a[2] + ((p[2] - a[2]) * i) / n]);
          if (k) run += d / n;
          this.cum.push(run);
          this.colours.push(c);
        }
      });
    }
    if (this.pts.length < 2) return;
    this.goal.set(...this.pts[this.pts.length - 1]);
    this.pin.position.copy(this.goal);
    this.pin.visible = this.hasGoal = true;
  }

  private lift(k: number) {
    const m = this.laid.get(k)!;
    this.group.remove(m);
    m.geometry.dispose();
    this.laid.delete(k);
  }

  /** One length of the line, on the street he will walk on. False if that is not there yet. */
  private lay(k: number): boolean {
    const s = this.surface!;
    const from = k * LENGTH;
    const to = Math.min(this.pts.length - 1, from + LENGTH);
    for (let i = from; i <= to; i += 20) if (!s.has(this.pts[i][0], this.pts[i][2])) return false;
    if (!s.has(this.pts[to][0], this.pts[to][2])) return false;
    const pos: number[] = [];
    const run: number[] = [];
    const side: number[] = [];
    const out: number[] = [];
    const col: number[] = [];
    const idx: number[] = [];
    for (let i = from; i <= to; i++) {
      const p = this.pts[i];
      const a = i && !this.breaks.has(i) ? this.pts[i - 1] : p;
      const b = i + 1 < this.pts.length && !this.breaks.has(i + 1) ? this.pts[i + 1] : p;
      const [x, , z] = p;
      const l = Math.hypot(b[0] - a[0], b[2] - a[2]) || 1;
      const nx = -(b[2] - a[2]) / l;
      const nz = (b[0] - a[0]) / l;
      const y = Math.max(s.at(x, z, p[1]).y, s.at(x + nx * 0.1, z + nz * 0.1, p[1]).y, s.at(x - nx * 0.1, z - nz * 0.1, p[1]).y) + 0.035;
      const c = this.colours[i];
      for (const q of [-1, 1]) {
        pos.push(x, y, z);
        out.push(nx, nz);
        side.push(q);
        run.push(this.cum[i]);
        col.push(c.r, c.g, c.b);
      }
      const o = (i - from) * 2;
      if (i > from && !this.breaks.has(i)) idx.push(o - 2, o - 1, o, o - 1, o + 1, o);
      if (i === this.pts.length - 1) this.pin.position.copy(this.goal.setY(y));
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute("aS", new THREE.Float32BufferAttribute(run, 1));
    g.setAttribute("aSide", new THREE.Float32BufferAttribute(side, 1));
    g.setAttribute("aOut", new THREE.Float32BufferAttribute(out, 2));
    g.setAttribute("aColour", new THREE.Float32BufferAttribute(col, 3));
    g.setIndex(idx);
    const m = new THREE.Mesh(g, this.material);
    m.frustumCulled = false;
    m.renderOrder = 6;
    this.group.add(m);
    this.laid.set(k, m);
    return true;
  }

  /** Lays what comes into sight and takes up what is far behind, a little at a time. */
  private roll() {
    if (this.pts.length < 2) return;
    const here = this.cum[this.at];
    const last = Math.floor((this.pts.length - 2) / LENGTH);
    for (const k of [...this.laid.keys()]) if (Math.abs(this.cum[k * LENGTH] - here) > SEEN_M + 400) this.lift(k);
    let work = 3;
    const now = Math.floor(this.at / LENGTH);
    for (let k = Math.max(0, now - 1); k <= last && work && this.cum[k * LENGTH] - here < SEEN_M; k++) if (!this.laid.has(k) && this.lay(k)) work--;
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
    this.roll();
    const u = this.material.uniforms;
    u.uDone.value = this.cum[this.at] ?? 0;
    u.uTime.value = t;
    u.uWide.value = high;
    u.uStrong.value = strong;
    for (const m of this.laid.values()) m.visible = strong > 0;
    const near = Math.hypot(this.goal.x - x, this.goal.z - z);
    this.beam.scale.set(Math.max(1, high * 1.4), 1, Math.max(1, high * 1.4));
    (this.beam.material as THREE.ShaderMaterial).visible = near > 4;
    const ring = this.pin.getObjectByName("ring")!;
    ring.scale.setScalar((1 + 0.12 * Math.sin(t * 3)) * Math.max(1, high * 0.8));
  }

  dispose() {
    for (const k of [...this.laid.keys()]) this.lift(k);
    this.material.dispose();
  }
}
