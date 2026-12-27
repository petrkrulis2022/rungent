/**
 * The soft dark patch where something touches the ground. Sunlight alone does
 * not make things stand on the street: this does, in the shade and on Google's
 * photographs alike.
 */
import * as THREE from "three";
import type { WireCar, WirePerson, Vehicle } from "@rundown/traveller";
import type { Human } from "./human";
import type { Footing } from "./surface";

const MOST = 160;

export class Contact {
  readonly mesh: THREE.InstancedMesh;
  private readonly surface: Footing;
  private readonly dark: THREE.InstancedBufferAttribute;
  private readonly m = new THREE.Matrix4();
  private readonly p = new THREE.Vector3();
  private readonly n = new THREE.Vector3();
  private readonly q = new THREE.Quaternion();
  private readonly turn = new THREE.Quaternion();
  private readonly s = new THREE.Vector3();
  /** how dark it gets around him, 0 to 1 */
  private readonly around: number;
  private i = 0;

  constructor(surface: Footing, around = 0.42) {
    this.surface = surface;
    this.around = around;
    const g = new THREE.PlaneGeometry(2, 2).rotateX(-Math.PI / 2);
    // how dark, and how square
    this.dark = new THREE.InstancedBufferAttribute(new Float32Array(MOST * 2), 2).setUsage(THREE.DynamicDrawUsage);
    g.setAttribute("dark", this.dark);
    const mat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -3,
      polygonOffsetUnits: -3,
      vertexShader: /* glsl */ `attribute vec2 dark; varying vec2 vP; varying vec2 vD;
        void main() { vP = position.xz; vD = dark; gl_Position = projectionMatrix * viewMatrix * instanceMatrix * vec4(position, 1.0); }`,
      fragmentShader: /* glsl */ `varying vec2 vP; varying vec2 vD;
        void main() {
          vec2 a = abs(vP);
          float round_ = length(a);
          float square = length(max(a - 0.62, 0.0)) / 0.38;
          float k = 1.0 - clamp(mix(round_, square, vD.y), 0.0, 1.0);
          gl_FragColor = vec4(0.03, 0.028, 0.03, vD.x * k * k * (3.0 - 2.0 * k));
        }`,
    });
    this.mesh = new THREE.InstancedMesh(g, mat, MOST);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 2;
    this.mesh.count = 0;
  }

  update(human: Human | null, sits: boolean, people: readonly WirePerson[], cars: readonly WireCar[], vehicles: readonly Vehicle[], me: { x: number; y: number; z: number; h: number }) {
    this.i = 0;
    if (human && !sits) {
      for (const b of [human.bones.footL, human.bones.footR]) {
        b.getWorldPosition(this.p);
        const under = this.surface.at(this.p.x, this.p.z, me.y).y;
        const up = this.p.y - under - 0.085;
        // The ankle sits over the heel, the sole reaches ahead of it.
        this.put(this.p.x + Math.sin(me.h) * 0.07, under, this.p.z - Math.cos(me.h) * 0.07, me.h, 0.17, 0.27, 0.85 * Math.max(0, 1 - Math.max(0, up) / 0.25), 0.25, false);
      }
      this.put(me.x, me.y, me.z, 0, 0.7, 0.7, this.around, 0);
    }
    for (const p of people) {
      const d = Math.hypot(p.x - me.x, p.z - me.z);
      if (d < 60) this.put(p.x, p.y, p.z, 0, 0.5, 0.5, 0.62 * Math.min(1, (60 - d) / 15), 0);
    }
    for (const c of cars) if (Math.hypot(c.x - me.x, c.z - me.z) < 90) this.put(c.x, c.y, c.z, c.h, 1.12, 2.35, 0.72, 1);
    for (const v of vehicles) {
      if (Math.hypot(v.x - me.x, v.z - me.z) > 90) continue;
      if (v.kind === "car") this.put(v.x, v.y, v.z, v.heading, 1.12, 2.35, 0.72, 1);
      else this.put(v.x, v.y, v.z, v.heading, 0.3, 0.95, 0.45, 0);
    }
    this.mesh.count = this.i;
    this.mesh.instanceMatrix.needsUpdate = true;
    this.dark.needsUpdate = true;
  }

  private put(x: number, near: number, z: number, h: number, w: number, l: number, dark: number, square: number, lean = true) {
    if (this.i >= MOST || dark < 0.02) return;
    const s = this.surface;
    const y = s.at(x, z, near).y;
    this.n.set(0, 1, 0);
    if (lean) {
      const r = Math.min(w, l);
      const dx = s.at(x + r, z, near).y - s.at(x - r, z, near).y;
      const dz = s.at(x, z + r, near).y - s.at(x, z - r, near).y;
      // Steps are not a slope.
      if (Math.abs(dx) < r * 0.5 && Math.abs(dz) < r * 0.5) this.n.set(-dx / (2 * r), 1, -dz / (2 * r)).normalize();
    }
    this.q.setFromUnitVectors(THREE.Object3D.DEFAULT_UP, this.n);
    this.turn.setFromAxisAngle(THREE.Object3D.DEFAULT_UP, -h);
    this.m.compose(this.p.set(x, y + 0.014, z), this.q.multiply(this.turn), this.s.set(w, 1, l));
    this.mesh.setMatrixAt(this.i, this.m);
    this.dark.setXY(this.i, dark, square);
    this.i++;
  }

  dispose() {
    this.mesh.geometry.dispose();
    (this.mesh.material as THREE.Material).dispose();
    this.mesh.dispose();
  }
}
