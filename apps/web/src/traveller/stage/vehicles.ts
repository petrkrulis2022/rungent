/**
 * Cars and bikes. The models come from Polyfork (CC BY 4.0); if they cannot be
 * loaded, plain ones built here take their place, so nobody ever drives thin air.
 */
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import type { Vehicle, WireCar } from "@rundown/traveller";
import { PEDALS, WHEEL, type Door, type Mover } from "./motion";
import { METAL, Shape, solidMaterial } from "./shape";
import type { Surface } from "./surface";

const CDN = "https://polyfork.dev/cdn/";
const CAR = "small-hatchback-car-7e8ab3";
const BIKE = "city-bicycle-5b67d1";
export const VEHICLE_CREDITS = ["Small Hatchback Car by Polyfork (https://polyfork.dev/asset/small-hatchback-car-7e8ab3), CC BY 4.0", "City Bicycle by Polyfork (https://polyfork.dev/asset/city-bicycle-5b67d1), CC BY 4.0"];

const WHEEL_R = 0.31;
/** Where he sits: the middle of the driver's seat, and the top of the saddle. */
const CAR_SEAT = [0.36, 0.52, -0.16] as const;
const SADDLE = [0, 0.985, -0.29] as const;
/** Turns of the pedals for one turn of the wheel. */
const GEAR = 0.42;
const PAINT = ["#d9dadb", "#1c1e21", "#8b9095", "#5b6166", "#7c1f1c", "#1f3c5e", "#b9ab8f", "#e6e4de", "#2f4a3c"];
/** The hatchback's own blue, in the model's linear vertex colours. */
const MODEL_BLUE = [0.06, 0.17, 0.33] as const;
const MODEL_REAR_LAMP = [0.35, 0.09, 0.05] as const;
const MODEL_SPOKES = [0.08, 0.09, 0.1] as const;

interface CarParts {
  root: THREE.Group;
  steer: THREE.Object3D[];
  wheels: THREE.Object3D[];
  /** the one in his hands */
  helm: THREE.Object3D | null;
  door: THREE.Object3D | null;
  brake: THREE.Mesh | null;
}
/** The bike in his hands: whether he pedals, and how far it leans to its right. */
export interface InHand {
  id: string;
  pedals: boolean;
  lean: number;
}
interface BikeParts {
  root: THREE.Group;
  steer: THREE.Object3D | null;
  wheels: THREE.Object3D[];
  stand: THREE.Object3D | null;
  crank: THREE.Object3D | null;
  pedals: THREE.Object3D[];
}

const paint = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.34, metalness: 0.12, envMapIntensity: 1.1 });
const darkGlass = new THREE.MeshStandardMaterial({ color: "#11161a", roughness: 0.06, metalness: 0.2, envMapIntensity: 1.4 });
const clearGlass = new THREE.MeshStandardMaterial({ color: "#9fb4bd", roughness: 0.05, metalness: 0, transparent: true, opacity: 0.2, envMapIntensity: 1.6, depthWrite: false });
const rubber = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.8 });
const redLight = new THREE.MeshStandardMaterial({ color: "#3a0705", emissive: "#ff1c10", emissiveIntensity: 0, roughness: 0.4 });

const close = (r: number, g: number, b: number, c: readonly [number, number, number]) => Math.abs(r - c[0]) + Math.abs(g - c[1]) + Math.abs(b - c[2]) < 0.04;

function repaint(g: THREE.BufferGeometry, colour: string): THREE.BufferGeometry {
  const c = g.getAttribute("color");
  if (!c) return g;
  const out = g.clone();
  const a = out.getAttribute("color") as THREE.BufferAttribute;
  const to = new THREE.Color(colour);
  for (let i = 0; i < a.count; i++) if (close(a.getX(i), a.getY(i), a.getZ(i), MODEL_BLUE)) a.setXYZ(i, to.r, to.g, to.b);
  return out;
}

/** Split off the triangles of one colour, so that they can shine or turn on their own. */
function takeOut(g: THREE.BufferGeometry, wanted: (tri: number, pos: THREE.BufferAttribute, col: THREE.BufferAttribute) => boolean): [THREE.BufferGeometry, THREE.BufferGeometry | null] {
  if (!g.getAttribute("color")) return [g, null];
  const flat = g.index ? g.toNonIndexed() : g;
  const pos = flat.getAttribute("position") as THREE.BufferAttribute;
  const col = flat.getAttribute("color") as THREE.BufferAttribute;
  const yes: number[] = [];
  const no: number[] = [];
  for (let i = 0; i + 2 < pos.count; i += 3) (wanted(i, pos, col) ? yes : no).push(i, i + 1, i + 2);
  if (!yes.length) return [g, null];
  const only = (list: number[]) => {
    const out = new THREE.BufferGeometry();
    for (const [name, a] of Object.entries(flat.attributes)) {
      const data = new Float32Array(list.length * a.itemSize);
      for (let k = 0; k < list.length; k++) for (let j = 0; j < a.itemSize; j++) data[k * a.itemSize + j] = a.getComponent(list[k], j);
      out.setAttribute(name, new THREE.BufferAttribute(data, a.itemSize));
    }
    return out;
  };
  return [only(no), only(yes)];
}
const coloured = (c: readonly [number, number, number]) => (i: number, _p: THREE.BufferAttribute, col: THREE.BufferAttribute) => close(col.getX(i), col.getY(i), col.getZ(i), c);

const isGlass = (m: THREE.Mesh) => /glass|glazing/.test(m.name) || /glass|glazing/.test(m.parent?.name ?? "") || (m.material as THREE.MeshStandardMaterial).roughness < 0.6;

/** Pieces of a mesh that touch each other belong together: which piece is each triangle part of? */
function pieces(g: THREE.BufferGeometry): { of: Int32Array; boxes: Map<number, THREE.Box3> } {
  const pos = g.getAttribute("position") as THREE.BufferAttribute;
  const parent = new Int32Array(pos.count / 3).map((_, i) => i);
  const root = (i: number): number => {
    while (parent[i] !== i) i = parent[i] = parent[parent[i]];
    return i;
  };
  const corner = new Map<string, number>();
  for (let i = 0; i < pos.count; i++) {
    const k = `${pos.getX(i).toFixed(3)},${pos.getY(i).toFixed(3)},${pos.getZ(i).toFixed(3)}`;
    const t = Math.floor(i / 3);
    const had = corner.get(k);
    if (had === undefined) corner.set(k, t);
    else parent[root(t)] = root(had);
  }
  const of = parent.map((_, i) => root(i));
  const boxes = new Map<number, THREE.Box3>();
  const v = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    const r = of[Math.floor(i / 3)];
    let b = boxes.get(r);
    if (!b) boxes.set(r, (b = new THREE.Box3()));
    b.expandByPoint(v.fromBufferAttribute(pos, i));
  }
  return { of, boxes };
}

/** Thin steel spokes in place of the dark disc of the model. */
function spokes(): THREE.BufferGeometry {
  const s = new Shape();
  const c = new THREE.Color("#b9bdc0");
  const n = 24;
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2;
    const b = a + (i % 2 ? 0.42 : -0.42);
    const x = i % 4 < 2 ? 0.028 : -0.028;
    const from = [x, Math.cos(b) * 0.03, Math.sin(b) * 0.03] as const;
    const to = [0, Math.cos(a) * 0.268, Math.sin(a) * 0.268] as const;
    const w = 0.0016;
    s.quad([from[0] - w, from[1], from[2]], [from[0] + w, from[1], from[2]], [to[0] + w, to[1], to[2]], [to[0] - w, to[1], to[2]], c, METAL);
    s.quad([from[0] + w, from[1], from[2]], [from[0] - w, from[1], from[2]], [to[0] - w, to[1], to[2]], [to[0] + w, to[1], to[2]], c, METAL);
    s.quad([from[0], from[1] - w, from[2] - w], [from[0], from[1] + w, from[2] + w], [to[0], to[1] + w, to[2] + w], [to[0], to[1] - w, to[2] - w], c, METAL);
    s.quad([from[0], from[1] + w, from[2] + w], [from[0], from[1] - w, from[2] - w], [to[0], to[1] - w, to[2] - w], [to[0], to[1] + w, to[2] + w], c, METAL);
  }
  return s.geometry();
}

/** What the driver has in front of and around him; the model is empty inside. */
function cabin(): { root: THREE.Group; wheel: THREE.Object3D } {
  const s = new Shape();
  const dark = new THREE.Color("#1d1f22");
  const seat = new THREE.Color("#2c2f34");
  const mid = new THREE.Color("#33373c");
  // Dashboard, sloping away under the windscreen.
  s.box(0, 0.62, 0.66, 1.3, 0.27, 0.34, 0, dark);
  s.box(0, 0.86, 0.78, 1.24, 0.04, 0.42, 0, mid);
  s.box(0.36, 0.87, 0.6, 0.36, 0.09, 0.12, 0, dark, 0, 0.8);
  s.box(0, 0.42, 0.42, 0.24, 0.26, 0.6, 0, mid);
  s.box(0, 0.78, 0.5, 0.26, 0.13, 0.03, 0, new THREE.Color("#0c1a22"), METAL);
  for (const x of [0.36, -0.36]) {
    s.box(x, 0.26, -0.12, 0.5, 0.17, 0.52, 0, seat, 0, 0.94);
    s.box(x, 0.4, -0.47, 0.48, 0.62, 0.13, 0, seat, 0, 0.9);
    s.box(x, 1.05, -0.5, 0.25, 0.16, 0.09, 0, seat, 0, 0.85);
  }
  s.box(0, 0.26, -1.0, 1.24, 0.17, 0.46, 0, seat);
  s.box(0, 0.4, -1.28, 1.2, 0.5, 0.13, 0, seat, 0, 0.94);
  s.box(0, 0.2, -0.2, 1.4, 0.05, 2.3, 0, dark);
  const root = new THREE.Group();
  const inside = new THREE.Mesh(s.geometry(), solidMaterial());
  inside.receiveShadow = true;
  root.add(inside);
  const wheel = new THREE.Group();
  wheel.position.set(CAR_SEAT[0], CAR_SEAT[1] + WHEEL.y, CAR_SEAT[2] + WHEEL.z);
  wheel.rotation.x = WHEEL.tilt;
  const turning = new THREE.Group();
  const leather = new THREE.MeshStandardMaterial({ color: "#121314", roughness: 0.7 });
  turning.add(new THREE.Mesh(new THREE.TorusGeometry(WHEEL.r, 0.014, 8, 30), leather), new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.035, 0.018), leather), new THREE.Mesh(new THREE.BoxGeometry(0.035, 0.17, 0.018).translate(0, -0.085, 0), leather), new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.055, 0.035, 14).rotateX(Math.PI / 2), leather));
  wheel.add(turning);
  root.add(wheel);
  return { root, wheel: turning };
}

/** Used until, or instead of, the real models. */
function plainCar(): THREE.Group {
  const root = new THREE.Group();
  const s = new Shape();
  const body = new THREE.Color().setRGB(...MODEL_BLUE);
  const dark = new THREE.Color("#15181a");
  s.box(0, 0.3, 0, 1.72, 0.58, 3.85, 0, body, METAL);
  s.box(0, 0.88, 0.25, 1.5, 0.56, 2.05, 0, dark, METAL, 0.84);
  const m = new THREE.Mesh(s.geometry(), solidMaterial());
  m.name = "body-shell";
  root.add(m);
  for (const [n, x, z] of [["fl", 0.692, 1.21], ["fr", -0.692, 1.21], ["rl", 0.692, -1.21], ["rr", -0.692, -1.21]] as const) {
    const w = new THREE.Group();
    w.name = `wheel-${n}`;
    const t = new Shape();
    t.lathe(0, 0, 0, [[0, -0.1], [WHEEL_R, -0.1], [WHEEL_R, 0.1], [0, 0.1]], 16, dark, METAL);
    const tyre = new THREE.Mesh(t.geometry(), solidMaterial());
    tyre.rotation.z = Math.PI / 2;
    w.add(tyre);
    const holder = new THREE.Group();
    holder.name = n[0] === "f" ? `steer-${n}` : "";
    holder.position.set(x, WHEEL_R, z);
    holder.add(w);
    root.add(holder);
  }
  return root;
}

function plainBike(): THREE.Group {
  const root = new THREE.Group();
  const s = new Shape();
  const c = new THREE.Color("#2b3f5c");
  s.box(0, 0.55, -0.1, 0.04, 0.05, 0.9, 0, c, METAL);
  s.box(0, 0.3, -0.2, 0.04, 0.6, 0.05, 0, c, METAL);
  s.box(0, 0.9, -0.24, 0.16, 0.05, 0.26, 0, new THREE.Color("#1b1b1b"), METAL);
  s.box(0, 0.3, 0.42, 0.04, 0.72, 0.05, 0, c, METAL);
  s.box(0, 1.0, 0.36, 0.56, 0.03, 0.03, 0, new THREE.Color("#a9adb0"), METAL);
  root.add(new THREE.Mesh(s.geometry(), solidMaterial()));
  for (const [n, z] of [["wheel-front", 0.545], ["wheel-rear", -0.505]] as const) {
    const w = new THREE.Mesh(new THREE.TorusGeometry(0.29, 0.02, 8, 28).rotateY(Math.PI / 2), new THREE.MeshStandardMaterial({ color: "#1a1a1a", roughness: 0.8 }));
    w.name = n;
    w.position.set(0, 0.31, z);
    root.add(w);
  }
  return root;
}

export class Garage {
  readonly group = new THREE.Group();
  private car: THREE.Group = plainCar();
  private bike: THREE.Group = plainBike();
  /** Fully working ones: door, steering, see-through windows. */
  private readonly own = new Map<string, { kind: "car" | "bike"; car?: CarParts; bike?: BikeParts; spin: number; pedal: number; up: number; last: number; model: THREE.Group }>();
  private readonly traffic = new Map<string, CarParts & { spin: number }>();
  private readonly shells = new Map<string, [THREE.BufferGeometry, THREE.BufferGeometry | null, THREE.BufferGeometry | null]>();
  private readonly surface: Surface;

  constructor(surface: Surface) {
    this.surface = surface;
    const loader = new GLTFLoader();
    void loader
      .loadAsync(`${CDN}${CAR}.glb`)
      .then((g) => {
        this.car = g.scene;
        this.reset("car");
      })
      .catch(() => {});
    void loader
      .loadAsync(`${CDN}${BIKE}.glb`)
      .then((g) => {
        this.bike = g.scene;
        this.reset("bike");
      })
      .catch(() => {});
  }

  /** Better models have arrived: rebuild what is standing around. */
  private reset(kind: "car" | "bike") {
    for (const [id, v] of this.own)
      if (v.kind === kind) {
        this.group.remove(v.model);
        this.own.delete(id);
      }
    if (kind === "bike") return;
    for (const c of this.traffic.values()) this.group.remove(c.root);
    this.traffic.clear();
    this.shells.clear();
  }

  private buildCar(): CarParts {
    const root = this.car.clone(true);
    const steer: THREE.Object3D[] = [];
    const wheels: THREE.Object3D[] = [];
    let door: THREE.Object3D | null = null;
    let brake: THREE.Mesh | null = null;
    root.traverse((o) => {
      if (/^steer-f[lr]$/.test(o.name)) steer.push(o);
      else if (/^wheel-(fl|fr|rl|rr)$/.test(o.name)) wheels.push(o);
      else if (o.name === "door-fl") door = o;
      if (o instanceof THREE.Mesh) {
        const glass = isGlass(o);
        o.material = glass ? clearGlass : o.geometry.getAttribute("aKind") ? solidMaterial() : paint;
        o.castShadow = !glass;
        o.receiveShadow = true;
        if (o.name === "body-shell") {
          const [rest, lamps] = takeOut(o.geometry, coloured(MODEL_REAR_LAMP));
          if (lamps) {
            o.geometry = rest;
            brake = new THREE.Mesh(lamps, redLight.clone());
          }
        }
      }
    });
    if (brake) root.add(brake);
    const inside = cabin();
    root.add(inside.root);
    return { root, steer, wheels, door, brake, helm: inside.wheel };
  }

  /** Traffic needs no opening doors: everything that does not turn becomes one mesh. */
  private buildTraffic(seed: number): CarParts {
    const colour = PAINT[seed % PAINT.length];
    let shell = this.shells.get(colour);
    if (!shell) {
      const body: THREE.BufferGeometry[] = [];
      const glass: THREE.BufferGeometry[] = [];
      this.car.updateMatrixWorld(true);
      const inv = this.car.matrixWorld.clone().invert();
      this.car.traverse((o) => {
        if (!(o instanceof THREE.Mesh)) return;
        let p: THREE.Object3D | null = o;
        while (p) {
          if (/^wheel-/.test(p.name)) return;
          p = p.parent;
        }
        const g = (isGlass(o) ? (o.geometry as THREE.BufferGeometry) : repaint(o.geometry, colour)).clone().applyMatrix4(new THREE.Matrix4().multiplyMatrices(inv, o.matrixWorld));
        (isGlass(o) ? glass : body).push(g);
      });
      const [hull, lamps] = takeOut(mergeGeometries(body)!, coloured(MODEL_REAR_LAMP));
      shell = [hull, glass.length ? mergeGeometries(glass) : null, lamps];
      this.shells.set(colour, shell);
    }
    const root = new THREE.Group();
    const hull = new THREE.Mesh(shell[0], shell[0].getAttribute("aKind") ? solidMaterial() : paint);
    hull.castShadow = hull.receiveShadow = true;
    root.add(hull);
    if (shell[1]) root.add(new THREE.Mesh(shell[1], darkGlass));
    const steer: THREE.Object3D[] = [];
    const wheels: THREE.Object3D[] = [];
    const proto = this.car.clone(true);
    proto.updateMatrixWorld(true);
    const found: THREE.Object3D[] = [];
    proto.traverse((o) => {
      if (/^wheel-(fl|fr|rl|rr)$/.test(o.name)) found.push(o);
    });
    for (const w of found) {
      const hub = new THREE.Group();
      hub.position.setFromMatrixPosition(w.matrixWorld);
      w.position.set(0, 0, 0);
      w.rotation.set(0, 0, 0);
      hub.add(w);
      w.traverse((o) => {
        if (o instanceof THREE.Mesh) {
          o.material = o.geometry.getAttribute("aKind") ? solidMaterial() : rubber;
          o.castShadow = false;
        }
      });
      if (/f[lr]$/.test(w.name)) steer.push(hub);
      wheels.push(w);
      root.add(hub);
    }
    const brake = shell[2] ? new THREE.Mesh(shell[2], redLight.clone()) : null;
    if (brake) root.add(brake);
    return { root, steer, wheels, door: null, brake, helm: null };
  }

  private buildBike(): BikeParts {
    const root = this.bike.clone(true);
    const wheels: THREE.Object3D[] = [];
    let steer: THREE.Object3D | null = null;
    let stand: THREE.Object3D | null = null;
    root.traverse((o) => {
      if (/^wheel-(front|rear)$/.test(o.name)) wheels.push(o);
      else if (o.name === "steer-front") steer = o;
      else if (o.name === "kickstand") stand = o;
      if (o instanceof THREE.Mesh) {
        if (!o.geometry.getAttribute("aKind") && o.geometry.getAttribute("color")) o.material = paint;
        o.castShadow = o.receiveShadow = true;
      }
    });
    for (const w of wheels)
      w.traverse((o) => {
        if (!(o instanceof THREE.Mesh)) return;
        const [rest, disc] = takeOut(o.geometry, coloured(MODEL_SPOKES));
        if (!disc) return;
        o.geometry = rest;
        const thin = new THREE.Mesh(spokes(), solidMaterial());
        o.parent!.add(thin);
      });
    const turning = this.cranks(root);
    return { root, steer, wheels, stand, ...turning };
  }

  /** The model's pedals are fixed to the frame; cut them loose so that they turn under his feet. */
  private cranks(root: THREE.Group): { crank: THREE.Object3D | null; pedals: THREE.Object3D[] } {
    const frame = root.getObjectByName("body");
    if (!(frame instanceof THREE.Mesh)) return { crank: null, pedals: [] };
    const y = SADDLE[1] + PEDALS.y;
    const z = SADDLE[2] + PEDALS.z;
    const flat = frame.geometry.index ? frame.geometry.toNonIndexed() : frame.geometry;
    const { of, boxes } = pieces(flat);
    const mid = new THREE.Vector3();
    const size = new THREE.Vector3();
    const kind = new Map<number, "arm" | "left" | "right">();
    for (const [k, b] of boxes) {
      b.getCenter(mid);
      b.getSize(size);
      const off = Math.hypot(mid.y - y, mid.z - z);
      if (Math.abs(mid.z - z) > 0.1 || Math.abs(mid.x) < 0.03) continue;
      if (Math.abs(off - PEDALS.r) < 0.05 && size.y < 0.06) kind.set(k, mid.x > 0 ? "left" : "right");
      else if (off < 0.13 && size.y > 0.1 && size.z < 0.09) kind.set(k, "arm");
    }
    const crank = new THREE.Group();
    crank.position.set(0, y, z);
    const pedals: THREE.Object3D[] = [];
    let rest: THREE.BufferGeometry = flat;
    const loose = (want: "arm" | "left" | "right") => {
      const [, taken] = takeOut(flat, (i) => kind.get(of[i / 3]) === want);
      return taken;
    };
    const arms = loose("arm");
    if (arms) crank.add(new THREE.Mesh(arms.translate(0, -y, -z), paint));
    for (const side of ["left", "right"] as const) {
      const g = loose(side);
      if (!g) continue;
      g.computeBoundingBox();
      const c = g.boundingBox!.getCenter(new THREE.Vector3());
      const p = new THREE.Mesh(g.translate(-c.x, -c.y, -c.z), paint);
      p.position.set(c.x, c.y - y, c.z - z);
      p.castShadow = true;
      crank.add(p);
      pedals.push(p);
    }
    rest = takeOut(flat, (i) => kind.has(of[i / 3]))[0];
    frame.geometry = rest;
    // At rest the left pedal is on top, as in the way he pedals.
    const left = pedals[0];
    if (left && left.position.y < 0) crank.userData.half = Math.PI;
    frame.parent!.add(crank);
    return { crank, pedals };
  }

  /** Stand it on the road: nose up on a climb, tilted where the street is. */
  private lay(root: THREE.Object3D, x: number, y: number, z: number, h: number, axle: number, half: number) {
    const s = Math.sin(h);
    const c = Math.cos(h);
    const f = this.surface.at(x + s * axle, z - c * axle, y).y;
    const b = this.surface.at(x - s * axle, z + c * axle, y).y;
    const r = half ? this.surface.at(x + c * half, z + s * half, y).y : y;
    const l = half ? this.surface.at(x - c * half, z - s * half, y).y : y;
    root.position.set(x, (f + b) / 2, z);
    root.rotation.order = "YXZ";
    root.rotation.set(-Math.atan2(f - b, axle * 2), Math.PI - h, half ? Math.atan2(l - r, half * 2) * -1 : 0);
  }

  update(dt: number, vehicles: Vehicle[], cars: WireCar[], near: { x: number; z: number }, held: InHand | null = null) {
    const seen = new Set<string>();
    for (const v of vehicles) {
      seen.add(v.id);
      let o = this.own.get(v.id);
      if (!o) {
        const car = v.kind === "car" ? this.buildCar() : undefined;
        const bike = v.kind === "bike" ? this.buildBike() : undefined;
        o = { kind: v.kind, car, bike, spin: 0, pedal: 0, up: held?.id === v.id ? 1 : 0, last: 0, model: (car ?? bike)!.root as THREE.Group };
        this.own.set(v.id, o);
        this.group.add(o.model);
      }
      const rolled = (v.speed * dt) / WHEEL_R;
      o.spin += rolled;
      if (o.car) {
        this.lay(o.model, v.x, v.y, v.z, v.heading, 1.21, 0.69);
        for (const s of o.car.steer) s.rotation.y = -v.steer;
        for (const w of o.car.wheels) w.rotation.x = o.spin;
        if (o.car.door) o.car.door.rotation.y = -v.door * 1.15;
        if (o.car.helm) o.car.helm.rotation.z = v.steer * 2.6;
        if (o.car.brake) (o.car.brake.material as THREE.MeshStandardMaterial).emissiveIntensity = v.speed > 0.3 && o.last - v.speed > dt * 0.9 ? 2.6 : 0.12;
        o.last = v.speed;
      } else if (o.bike) {
        this.lay(o.model, v.x, v.y, v.z, v.heading, 0.5, 0);
        const mine = held?.id === v.id ? held : null;
        // Upright on its two-legged stand; into the bend when ridden, and towards him when he holds it.
        o.model.rotation.z = Math.max(-0.35, Math.min(0.35, v.steer * Math.max(0, v.speed) * 0.12)) + (mine?.lean ?? 0);
        if (o.bike.steer) o.bike.steer.rotation.y = -v.steer * 0.8;
        for (const w of o.bike.wheels) w.rotation.x = o.spin;
        o.up = mine ? Math.min(1, o.up + dt * 4) : Math.max(0, o.up - dt * 4);
        if (o.bike.stand) o.bike.stand.rotation.x = 1.35 * o.up;
        // The pedals turn under his feet. Pushed along they stay as they are, and backwards the chain takes them with it.
        if (mine?.pedals || rolled < 0) o.pedal += rolled * GEAR;
        if (o.bike.crank) {
          const a = o.pedal + (o.bike.crank.userData.half ?? 0);
          o.bike.crank.rotation.x = a;
          for (const p of o.bike.pedals) p.rotation.x = -a;
        }
      }
    }
    for (const [id, o] of this.own)
      if (!seen.has(id)) {
        this.group.remove(o.model);
        this.own.delete(id);
      }

    const here = new Set<string>();
    for (const c of cars) {
      here.add(c.id);
      let o = this.traffic.get(c.id);
      if (!o) {
        o = { ...this.buildTraffic(c.seed), spin: 0 };
        this.traffic.set(c.id, o);
        this.group.add(o.root);
      }
      o.spin += (c.v * dt) / WHEEL_R;
      this.lay(o.root, c.x, c.y, c.z, c.h, 1.21, 0.69);
      for (const s of o.steer) s.rotation.y = -c.steer;
      for (const w of o.wheels) w.rotation.x = o.spin;
      if (o.brake) (o.brake.material as THREE.MeshStandardMaterial).emissiveIntensity = c.braking ? 2.6 : 0.12;
      o.root.visible = Math.hypot(c.x - near.x, c.z - near.z) < 260;
    }
    for (const [id, o] of this.traffic)
      if (!here.has(id)) {
        this.group.remove(o.root);
        if (o.brake) (o.brake.material as THREE.Material).dispose();
        this.traffic.delete(id);
      }
  }

  /** Where he sits in it. `w` runs from 0 (outside) to 1 (seated). */
  seat(v: Vehicle, w: number): NonNullable<Mover["seat"]> | null {
    const o = this.own.get(v.id);
    if (!o || w <= 0) return null;
    const car = v.kind === "car";
    const p = new THREE.Vector3(...(car ? CAR_SEAT : SADDLE));
    o.model.updateMatrixWorld(true);
    p.applyMatrix4(o.model.matrixWorld);
    return { x: p.x, y: p.y, z: p.z, h: v.heading, mid: { x: v.x, y: o.model.position.y, z: v.z }, kind: v.kind, w, crank: o.pedal, steer: v.steer, roll: o.model.rotation.z, pitch: o.model.rotation.x };
  }

  /** The driver's door, for the hand that opens or shuts it. `u` is how far he is in getting out. */
  door(v: Vehicle, u: number): Door | null {
    const door = this.own.get(v.id)?.car?.door;
    if (!door) return null;
    door.updateWorldMatrix(true, false);
    const at = (x: number, y: number, z: number) => door.localToWorld(new THREE.Vector3(x, y, z));
    return { u, open: v.door, handle: at(-0.07, 0.12, -0.5), ledge: at(-0.08, 0.32, -0.6), edge: at(-0.02, 0.4, -0.97) };
  }

  dispose() {
    for (const list of this.shells.values()) for (const g of list) g?.dispose();
    this.group.clear();
  }
}
