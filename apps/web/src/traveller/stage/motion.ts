/**
 * How a body moves.
 *
 * Nothing is played back from a recording. Each foot is put down on the ground
 * that is really there and stays put until it is lifted; the legs are solved to
 * reach the feet, and hips, spine, arms and head follow the way they do in a
 * person. That is why a stride fits a stair, a slope or a sudden stop without
 * sliding. The server decides where the body is and what it is doing; this file
 * decides what that looks like.
 *
 * Headings are radians clockwise from north (-z). In the figure's own frame +z
 * is ahead and +x is its left.
 */
import * as THREE from "three";
import { BESIDE_CAR, FLIGHT, LIP_M, type Obstacle, type Pose } from "@rundown/traveller";
import { FEET, hips, SEAT_EDGE, SILL } from "./carseat";
import { ANKLE_H, FOREARM, HIP_H, JOINTS, SHIN, silhouette, THIGH, UPPER_ARM, type Human, type Silhouette } from "./human";
import type { Stair, Under } from "./surface";

/** Where the body is and what it is up to, as told by the server. */
export interface BodyState {
  x: number;
  y: number;
  z: number;
  h: number;
  v: number;
  pose: Pose | "scan" | "give";
  u: number;
  gy: number;
  gp: number;
}

/** Something in the way that the body is dealing with. */
export interface Thing {
  x: number;
  y: number;
  z: number;
  heading: number;
  width: number;
  depth: number;
  height: number;
  under?: number;
  gap?: number;
}

const HANDLING = new Set<BodyState["pose"]>(["step_over", "vault", "climb", "jump", "duck", "squeeze", "push_through", "wade", "stumble"]);
/** The thing he is dealing with right now, or a chain he is coming up to: his last steps before it are timed. */
export function handled(b: BodyState, list: readonly Obstacle[]): Thing | null {
  const walks = b.pose === "walk";
  if (!walks && !HANDLING.has(b.pose)) return null;
  let best: Obstacle | null = null;
  let d = 9;
  for (const o of list) {
    if (walks) {
      const ahead = (o.x - b.x) * Math.sin(b.h) - (o.z - b.z) * Math.cos(b.h);
      const beside = (o.x - b.x) * Math.cos(b.h) + (o.z - b.z) * Math.sin(b.h);
      if (o.kind !== "chain" || ahead < 0 || ahead > 2.4 || Math.abs(beside) > o.width / 2 || Math.abs(Math.cos(b.h - o.heading)) < 0.8) continue;
    }
    const dist = Math.hypot(o.x - b.x, o.z - b.z) - o.depth / 2;
    if (dist < d) [best, d] = [o, dist];
  }
  return best;
}

export type Ground = (x: number, z: number, near: number) => Under;

/** Small personal differences, so that a street does not march in step. */
export interface Gait {
  swing: number;
  sway: number;
  stride: number;
  lean: number;
  toesOut: number;
  seed: number;
}
export const MY_GAIT: Gait = { swing: 1, sway: 1, stride: 1, lean: 0, toesOut: 0.1, seed: 1 };
export function gaitOf(seed: number): Gait {
  const f = (k: number) => {
    const s = Math.sin(seed * 12.9898 + k * 78.233) * 43758.5453;
    return s - Math.floor(s);
  };
  return { swing: 0.55 + f(1) * 0.8, sway: 0.7 + f(2) * 0.8, stride: 0.93 + f(3) * 0.14, lean: (f(4) - 0.45) * 0.09, toesOut: 0.04 + f(5) * 0.16, seed: 1 + f(6) * 50 };
}

const TAU = Math.PI * 2;
const clamp = (v: number, a: number, b: number) => (v < a ? a : v > b ? b : v);
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const sm = (a: number, b: number, v: number) => {
  const t = clamp((v - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};
/** rises, stays, falls: 0 → 1 → 0 */
const hump = (u: number, a: number, b: number, c: number, d: number) => sm(a, b, u) * (1 - sm(c, d, u));
const wrap = (a: number) => {
  a = (a + Math.PI) % TAU;
  return a < 0 ? a + Math.PI : a - Math.PI;
};
const ease = (dt: number, tau: number) => 1 - Math.exp(-dt / tau);
const STRIDING = new Set<BodyState["pose"]>(["walk", "run", "upstairs", "downstairs", "push_bike"]);
/** After a longer gap than this (s) between two pictures a body is placed anew: the steps in between are lost. */
export const GAP = 0.9;

/** Over the lowest part of the frame, seen from the saddle: that is where his ankle goes from one side to the other. */
const STEP_THROUGH = { y: -0.46, z: 0.31 };
/** Middle of the cranks, seen from the saddle, and how long they are. The bike model is built around the same numbers. */
export const PEDALS = { y: -0.705, z: 0.205, r: 0.165 };

/** A grip of the handlebar, seen from the saddle. */
const grip = (m: number, steer: number, out: THREE.Vector3) => {
  const s = -steer * 0.8;
  return out.set(m * 0.265 * Math.cos(s) - 0.165 * Math.sin(s), 0.065, 0.697 - m * 0.265 * Math.sin(s) - 0.165 * Math.cos(s));
};

/** Where a saddle or a car seat is, and how it leans. */
export interface Seat {
  x: number;
  y: number;
  z: number;
  h: number;
  /** the middle of the car or bike, on the ground */
  mid: { x: number; y: number; z: number };
  kind: "car" | "bike";
  /** 0 = he stands outside, 1 = he sits */
  w: number;
  crank: number;
  steer: number;
  roll: number;
  pitch: number;
}

/** A car door he opens or shuts. The points on it are in the world. */
export interface Door {
  /** how far he is in getting out; getting in, it runs backwards */
  u: number;
  /** 0 = shut, 1 = wide open */
  open: number;
  /** inside, to push it open */
  handle: THREE.Vector3;
  /** under the window, to lean on */
  ledge: THREE.Vector3;
  /** its free end, to pull it from outside */
  edge: THREE.Vector3;
}

/** Middle of the steering wheel, seen from the driver's seat. */
export const WHEEL = { y: 0.325, z: 0.455, r: 0.18, tilt: 0.42 };

/** Ball of the foot and heel, measured from the ankle. */
const BALL_Z = 0.116;
const BALL_Y = ANKLE_H - 0.024;
const HEEL_Z = -0.07;
const REACH = THIGH + SHIN;
/** The stone on top of a wall sticks out this far. */
/** How far a neck bends back, and forward. */
const NECK_BACK = 1.1;
const NECK_DOWN = 0.9;

interface Foot {
  side: 1 | -1;
  down: boolean;
  /** the spot under the ankle while the sole is flat */
  x: number;
  y: number;
  z: number;
  yaw: number;
  stair: Stair | null;
  step: number;
  /** swing progress, what part of a whole swing there is time for, and where it started */
  s: number;
  share: number;
  fx: number;
  fy: number;
  fz: number;
  fyaw: number;
  fpitch: number;
  /** where it will land */
  tx: number;
  ty: number;
  tz: number;
  tyaw: number;
  /** 1 = this step goes over the thing in his way, -1 = it ends in front of it, 0 = not settled */
  goes: -1 | 0 | 1;
  /** height to get over it: rising from the first of these points of the step to the second, falling from the third to the last */
  over: number;
  arc: [number, number, number, number];
  /** straight up first, forward only after this part of the step */
  wait: number;
  /** 0..1: the knee goes out to the side, because what he steps over is already between his legs */
  out: number;
  /** the ankle, solved */
  ax: number;
  ay: number;
  az: number;
  /** heel up is positive */
  pitch: number;
  toe: number;
}

/** Where the ankle is above a shoe that stands on its ball (heel up is positive) or on its heel: metres ahead of the flat one's, and up. */
function ankle(pitch: number): [ahead: number, up: number] {
  const c = Math.cos(pitch);
  const s = Math.sin(pitch);
  return pitch > 0 ? [BALL_Z - BALL_Z * c + BALL_Y * s, ANKLE_H - BALL_Y + BALL_Y * c + BALL_Z * s] : [HEEL_Z - HEEL_Z * c + ANKLE_H * s, ANKLE_H * c + HEEL_Z * s];
}

const newFoot = (side: 1 | -1): Foot => ({ side, down: true, x: 0, y: 0, z: 0, yaw: 0, stair: null, step: -1, s: 0, share: 1, fx: 0, fy: 0, fz: 0, fyaw: 0, fpitch: 0, tx: 0, ty: 0, tz: 0, tyaw: 0, goes: 0, over: 0, arc: [0, 0.3, 0.6, 1], wait: 0, out: 0, ax: 0, ay: 0, az: 0, pitch: 0, toe: 0 });

/** This far before a chain he puts his foot down, metres. The higher it is, the more room his knee needs. */
const shortOf = (o: Thing) => o.depth / 2 + 0.2 + 0.16 * sm(0.25, 0.55, o.height);
/** And this far behind it he sets down the other one. */
const beyond = (o: Thing) => o.depth / 2 + 0.14 + 0.1 * sm(0.25, 0.5, o.height);

/** How far past the middle of it something is, metres; before it, less than nothing. */
const past = (at: { x: number; z: number }, o: Thing) => (at.x - o.x) * Math.sin(o.heading) - (at.z - o.z) * Math.cos(o.heading);

/** How far a foot in the air has come on its way, for `s` from 0 to 1. */
function swung(s: number, wait: number): number {
  const q = clamp((s - wait) / (1 - wait), 0, 1);
  return lerp(q, sm(0, 1, q), 0.8);
}

/** An arm either swings (angles) or reaches for a point. */
interface Arm {
  pitch: number;
  out: number;
  twist: number;
  elbow: number;
  curl: number;
}
interface Reach {
  /** in the figure's own frame, metres */
  p: THREE.Vector3;
  /** 0..1 */
  w: number;
  /** where the elbow points */
  pole: THREE.Vector3;
  /** forearm roll, and wrist bend */
  roll: number;
  bend: number;
  curl: number;
  /** the wrist stops this far short of the point: room for the hand itself */
  palm: number;
}

/** How he fits under something. */
interface Stoop {
  room: number;
  lean: number;
  crouch: number;
  /** where his shoulders are then, ahead of the spot he stands on */
  shoulders: number;
}

/** What an action asks of the upper body, on top of walking. */
interface Wish {
  w: number;
  crouch: number;
  lean: number;
  side: number;
  twist: number;
  headPitch: number;
  headYaw: number;
  yaw: number;
  armL: Partial<Arm> | null;
  armR: Partial<Arm> | null;
}

const calm = (): Wish => ({ w: 0, crouch: 0, lean: 0, side: 0, twist: 0, headPitch: 0, headYaw: 0, yaw: 0, armL: null, armR: null });

// scratch
const X = new THREE.Vector3(1, 0, 0);
const Y = new THREE.Vector3(0, 1, 0);
const v1 = new THREE.Vector3();
const v2 = new THREE.Vector3();
const v3 = new THREE.Vector3();
const bx = new THREE.Vector3();
const by = new THREE.Vector3();
const bz = new THREE.Vector3();
const q1 = new THREE.Quaternion();
const q2 = new THREE.Quaternion();
const q3 = new THREE.Quaternion();
const m1 = new THREE.Matrix4();
const e1 = new THREE.Euler();
const tilt = new THREE.Euler(0, 0, 0, "YXZ");

export class Mover {
  readonly human: Human;
  readonly gait: Gait;
  /** gait cycle, 0..1: the left heel lands at 0, the right one at 0.5 */
  phase = 0;
  speed = 0;
  /** Metres the body was moved away from the server's line to get over something. */
  readonly shift = new THREE.Vector3();
  /** Where its eyes are, in the world, and where they look. */
  readonly eye = new THREE.Vector3();
  eyeYaw = 0;
  eyePitch = 0;
  /** set by the stage: on a call, holding something */
  calling = false;
  /** the saddle or car seat, instead of standing */
  seat: Seat | null = null;
  /** the bike he pushes, and on which side of it he walks: 1 = left */
  bike: (Seat & { side: 1 | -1 }) | null = null;
  door: Door | null = null;
  /** 0..1: he waits on the saddle with one foot on the ground */
  rest = 0;

  private readonly feet: [Foot, Foot] = [newFoot(1), newFoot(-1)];
  /** the foot he puts down at a red light, and how long he has been waiting there */
  private readonly prop = newFoot(1);
  private waited = 0;
  /** how firmly he sat in the last picture */
  private sat = 0;
  /** how firmly he holds the bike he pushes */
  private hold = 0;
  /** the side of the bike he gets on and off */
  private off: 1 | -1 = 1;
  private t = 0;
  private yaw = 0;
  private turn = 0;
  private vx = 0;
  private vz = 0;
  /** last place the server gave, and last place shown */
  private lx = NaN;
  private lz = 0;
  private lh = 0;
  private sx = 0;
  private sz = 0;
  private ref = 0;
  private pelvisY = HIP_H;
  private moving = false;
  private amp = 0;
  private accel = 0;
  private slope = 0;
  private lastSpeed = 0;
  private wish: Wish = calm();
  private actionT = 0;
  private pose: BodyState["pose"] = "stand";
  /** what he did before that */
  private before: BodyState["pose"] = "stand";
  private lastU = 0;
  private started = { x: 0, z: 0, y: 0 };
  /** how high his hips were when he jumped off */
  private offY = 0;
  /** height of the street at the body, as the server knows it */
  private street = 0;
  private hands: [Reach, Reach] = [newReach(1), newReach(-1)];
  private air = 0;
  private airFeet: [THREE.Vector3, THREE.Vector3] = [new THREE.Vector3(), new THREE.Vector3()];
  private airPitch = [0, 0];
  /** 0 = he walks, 1 = he runs: how he holds his arms and back */
  private runs = 0;
  /** he has just come down from a jump */
  private landed = false;
  /** seconds since his feet left the ground, and where they left it */
  private airT = 0;
  private airFrom: [THREE.Vector3, THREE.Vector3] = [new THREE.Vector3(), new THREE.Vector3()];
  private airFromPitch = [0, 0];
  private lead: 0 | 1 = 0;
  /** how high his hips were when he lost his hold */
  private fallFrom = 0;
  /** how far his knees point outwards in the air */
  private knees = 0;
  private stepLen = 0.6;
  private outline: Silhouette | null = null;
  private low: Stoop | null = null;
  private headYaw = 0;
  private headPitch = 0;
  /** how far he bends forward to get through a car door */
  private bend = 0;
  private ground: Ground = () => ({ y: this.ref, stair: null });
  private readonly armOut: [Arm, Arm] = [
    { pitch: 0, out: 0.12, twist: 0, elbow: -0.25, curl: 0.3 },
    { pitch: 0, out: 0.12, twist: 0, elbow: -0.25, curl: 0.3 },
  ];

  /** Where his ankles are, the left one first. */
  get soles(): readonly { readonly ax: number; readonly ay: number; readonly az: number }[] {
    return this.feet;
  }

  /** Metres his hips are above or below the height they have when he walks. Ordinary steps do not count. */
  get lifted(): number {
    const off = this.pelvisY - HIP_H;
    return (off > 0 ? Math.max(0, off - 0.06) : Math.min(0, off + 0.12) * 0.6) * this.human.scale;
  }

  constructor(human: Human, gait: Gait = MY_GAIT) {
    this.human = human;
    this.gait = gait;
    human.root.rotation.order = "YXZ";
    for (const n of ["pelvis", "spine", "chest", "neck", "head"] as const) human.bones[n].rotation.order = "YXZ";
    for (const n of ["armL", "armR"] as const) human.bones[n].rotation.order = "ZXY";
  }

  /** Put it somewhere. Whoever is on the way there is already in full stride. */
  place(b: BodyState, ground: Ground) {
    if (b.v < 0.3 || !STRIDING.has(b.pose)) return this.stand(b, ground);
    const s = 0.5 + Math.random() * 0.6;
    const n = Math.ceil(s / 0.03);
    const dx = Math.sin(b.h) * b.v * s;
    const dz = -Math.cos(b.h) * b.v * s;
    this.stand({ ...b, x: b.x - dx, z: b.z - dz }, ground);
    for (let i = n - 1; i >= 0; i--) this.advance(s / n, { ...b, x: b.x - (dx * i) / n, z: b.z - (dz * i) / n }, ground, null);
    this.lh = b.h;
  }

  private stand(b: BodyState, ground: Ground) {
    this.yaw = this.lh = b.h;
    this.lx = this.sx = b.x;
    this.lz = this.sz = b.z;
    this.vx = this.vz = this.speed = this.lastSpeed = this.turn = this.runs = 0;
    const g = ground(b.x, b.z, b.y);
    this.street = b.y;
    this.ref = g.y;
    this.pelvisY = HIP_H - 0.012;
    this.moving = false;
    this.amp = 0;
    this.shift.set(0, 0, 0);
    this.air = 0;
    this.waited = this.rest = this.hold = 0;
    this.sat = this.seat?.w ?? 0;
    for (const f of this.feet) {
      this.home(f, b.x, b.z);
      this.plant(f, ground, g.y);
    }
  }

  /** Flat on the ground, right where it is meant to go. */
  private plant(f: Foot, ground: Ground, near: number) {
    const u = ground(f.tx, f.tz, near);
    Object.assign(f, { down: true, x: f.tx, z: f.tz, y: this.level(u), yaw: f.tyaw, stair: u.stair, s: 0, pitch: 0, toe: 0 });
    this.ankleFrom(f, Math.sin(f.yaw), -Math.cos(f.yaw), this.human.scale);
  }

  /** The drawn ground falls away beside a wall or a bank. A shoe stays on the street. */
  private level(u: Under): number {
    return u.stair ? u.y : clamp(u.y, this.street - 0.28, this.street + 0.28);
  }

  private home(f: Foot, x: number, z: number, yaw = this.yaw) {
    const k = this.human.scale;
    const lx = -Math.cos(yaw);
    const lz = -Math.sin(yaw);
    const wide = 0.1 * k * f.side;
    // One foot a little ahead: nobody stands to attention.
    const ahead = (f.side > 0 ? 0.03 : -0.02) * k;
    f.tx = x + lx * wide + Math.sin(yaw) * ahead;
    f.tz = z + lz * wide - Math.cos(yaw) * ahead;
    f.tyaw = yaw - f.side * (this.gait.toesOut + 0.06);
  }

  update(dt: number, b: BodyState, ground: Ground, thing: Thing | null = null) {
    if (!(dt > 0)) dt = 1e-4;
    this.ground = ground;
    if (Number.isNaN(this.lx) || Math.hypot(b.x - this.lx, b.z - this.lz) > 4 + b.v * dt * 3) {
      this.place(b, ground);
      dt = 1e-4;
    }
    // Fast-forward in small steps, or feet would skip whole strides.
    const n = clamp(Math.ceil(dt / 0.026), 1, 7);
    const from = { x: this.lx, z: this.lz };
    const h0 = this.lh;
    const dh = wrap(b.h - h0);
    for (let i = 1; i <= n; i++) {
      const k = i / n;
      this.advance(dt / n, { ...b, x: lerp(from.x, b.x, k), z: lerp(from.z, b.z, k), h: h0 + dh * k }, ground, thing);
    }
    this.lh = b.h;
    this.hold = clamp(this.hold + (this.bike ? dt : -dt) / 0.35, 0, 1);
    this.wait(dt, b, ground);
    this.solve(dt, b);
    this.sat = this.seat?.w ?? 0;
  }

  /** Nobody balances at a red light: after a moment one foot goes down beside the bike. */
  private wait(dt: number, b: BodyState, ground: Ground) {
    const seat = this.seat?.kind === "bike" ? this.seat : null;
    this.waited = seat && seat.w > 0.99 && Math.abs(b.v) < 0.12 ? this.waited + dt : 0;
    const leaves = seat !== null && seat.w < this.sat && this.off === this.prop.side;
    const rest = !seat ? 0 : clamp(this.rest + (leaves ? 0 : this.waited > 0.2 ? dt / 0.4 : -dt / 0.3), 0, 1);
    if (seat && rest > 0 && this.rest === 0) {
      const f = this.prop;
      this.fromSaddle(seat, v1.set(0.33 * this.human.scale, 0, 0.13));
      Object.assign(f, { tx: v1.x, tz: v1.z, tyaw: seat.h - 0.2 });
      this.plant(f, ground, b.y);
    }
    this.rest = rest;
  }

  // ================================================================ the walk

  private advance(dt: number, b: BodyState, ground: Ground, thing: Thing | null) {
    this.t += dt;
    const g = this.gait;
    const k = this.human.scale;

    // --- what is it doing
    if (b.pose !== this.pose || b.u < this.lastU - 0.5) {
      this.before = this.pose;
      this.pose = b.pose;
      this.started = { x: b.x, z: b.z, y: this.ref };
      this.actionT = 0;
      this.fallFrom = 0;
      if (b.pose === "stumble" && this.air > 0.5) {
        this.fallFrom = this.pelvisY;
        this.leave();
      }
    }
    this.lastU = b.u;
    this.actionT += dt;
    this.airT += dt;
    // It lies ahead of him, whichever way round it was put down.
    const from = STRIDING.has(b.pose) ? b : this.started;
    if (thing && (from.x - thing.x) * Math.sin(thing.heading) - (from.z - thing.z) * Math.cos(thing.heading) > 0) thing = { ...thing, heading: thing.heading + Math.PI };
    const target = calm();
    for (const h of this.hands) h.w = Math.max(0, h.w - dt * 4.5);
    this.act(b, target, thing, ground);
    this.blendWish(dt, target);

    // --- how fast and which way, felt rather than read
    const nx = b.x + this.shift.x;
    const nz = b.z + this.shift.z;
    const a = ease(dt, 0.09);
    this.vx = lerp(this.vx, (nx - this.sx) / dt, a);
    this.vz = lerp(this.vz, (nz - this.sz) / dt, a);
    this.sx = nx;
    this.sz = nz;
    this.lx = b.x;
    this.lz = b.z;
    this.street = b.y;
    this.speed = Math.hypot(this.vx, this.vz);
    const v = this.speed / k;
    this.accel = lerp(this.accel, clamp((this.speed - this.lastSpeed) / dt, -4, 4), ease(dt, 0.16));
    this.lastSpeed = this.speed;
    const facing = b.h + this.wish.yaw;
    const dyaw = wrap(facing - this.yaw);
    const step = dyaw * ease(dt, 0.11);
    this.yaw += step;
    this.turn = lerp(this.turn, step / dt, ease(dt, 0.1));

    if (this.seat || this.air > 0.5) {
      this.moving = false;
      this.amp = lerp(this.amp, 0, ease(dt, 0.15));
      for (const f of this.feet) f.down = true;
      if (this.air > 0.5) {
        this.landed = true;
        // Feet are wherever the move put them; when it ends they stand there.
        const go = this.away();
        this.feet.forEach((f, i) => {
          const p = this.toWorld(this.airFeet[i], b, v1).lerp(this.airFrom[i], 1 - go);
          f.ax = f.x = p.x;
          f.az = f.z = p.z;
          f.ay = p.y;
          f.y = p.y - ANKLE_H * k;
          f.pitch = lerp(this.airFromPitch[i], this.airPitch[i], go);
          f.yaw = this.yaw - f.side * g.toesOut;
        });
      }
      if (this.seat) {
        // He will stand up straight again, on the drawn street.
        this.pelvisY = lerp(this.pelvisY, HIP_H - 0.012, ease(dt, 0.1));
        this.ref = lerp(this.ref, clamp(ground(nx, nz, b.y).y, b.y - 0.28, b.y + 0.28), ease(dt, 0.1));
        // Getting on, his feet stay where they stand until he lifts them. Getting off, they come down where he will stand, unless one is on the ground already.
        if (this.seat.w <= this.sat)
          for (const f of this.feet) {
            if (this.rest > 0 && f.side === this.prop.side) Object.assign(f, { tx: this.prop.x, tz: this.prop.z, tyaw: this.prop.yaw });
            else if (this.seat.kind === "car") {
              const to = this.fromCar(this.seat, BESIDE_CAR.left, 0, BESIDE_CAR.ahead, v1);
              this.home(f, to.x, to.z, this.seat.h);
            } else this.home(f, nx, nz);
            this.plant(f, ground, this.ref);
          }
      }
      return;
    }

    // --- rhythm: fast as he still is when he lands, he walks on from there
    const landing = this.pose === "jump" ? b.u > 0.5 : this.pose === "stumble" && this.before === "jump";
    const run = landing ? 0 : sm(1.9, 2.5, v);
    const stair = this.stairUnder(ground, nx, nz);
    let stepLen = lerp(0.34 + 0.29 * v, 0.42 + 0.26 * v, run) * g.stride;
    if (stair) {
      const tread = stair.len / stair.n;
      const across = Math.abs(Math.sin(this.yaw) * stair.dx - Math.cos(this.yaw) * stair.dz);
      if (across > 0.6 && tread > 0.18) stepLen = (tread * (v / tread > 3.1 ? 2 : 1)) / k;
    }
    if (this.wish.crouch > 0.2) stepLen *= 0.75;
    if (Math.abs(this.wish.yaw) > 0.7) stepLen = 0.3;
    // Off balance he makes many small steps: his feet stay under him.
    if (this.pose === "stumble") stepLen *= 0.62;
    // Turning the bike round he walks round it with small steps.
    if (this.bike) stepLen = lerp(stepLen, 0.27, sm(0.4, 1.1, Math.abs(this.turn)));
    this.stepLen = stepLen;
    const beta = lerp(lerp(0.66, 0.595, sm(0.5, 1.4, v)), 0.36, run);
    let rate = v / (2 * stepLen);
    if (thing && (this.pose === "step_over" || this.pose === "walk")) rate *= this.timed(b, thing, stepLen * k);
    const go = v > (this.moving ? 0.1 : 0.16);
    if (go && !this.moving) {
      // Start with the foot that is further behind.
      const dx = this.vx / Math.max(0.01, this.speed);
      const dz = this.vz / Math.max(0.01, this.speed);
      const [l, r] = this.feet;
      const first = (l.x - r.x) * dx + (l.z - r.z) * dz < 0 ? 0 : 1;
      // Down from a jump he goes on at a walk: the foot in front carries him, and the other one is due.
      if (l.down && r.down) this.phase = ((this.landed ? 0.61 : beta) - (first === 0 ? 0 : 0.5) + 1) % 1;
      // One foot was just being put right: that is the first step already.
      else this.phase = (beta + (1 - beta) * Math.min(0.9, (l.down ? r : l).s) - (l.down ? 0.5 : 0) + 1) % 1;
    }
    this.moving = go;
    this.landed = false;
    if (go) this.phase = (this.phase + rate * dt) % 1;
    this.amp = lerp(this.amp, go ? Math.max(sm(0.05, 1.1, v), stair ? 0.62 : 0) : 0, ease(dt, go ? 0.22 : 0.16));

    for (let i = 0; i < 2; i++) {
      const f = this.feet[i];
      const other = this.feet[1 - i];
      const p = (this.phase + (i === 0 ? 0 : 0.5)) % 1;
      if (f.down) {
        if (go) {
          // Late off the ground, it hurries: it is still down in time for the next step.
          const due = thing && this.astride(f, other, thing) ? 0.52 : beta;
          if (p >= due && p < beta + (1 - beta) * 0.7 && (other.down || run > 0.3)) this.lift(f, (1 - p) / (1 - beta));
        } else if (other.down) {
          this.home(f, nx, nz);
          const far = Math.hypot(f.tx - f.x, f.tz - f.z) / k;
          const off = Math.abs(wrap(f.tyaw - f.yaw));
          const farOther = Math.hypot(this.otherHome(other, nx, nz)) / k;
          if ((far > 0.14 || off > 0.5) && far + off * 0.2 >= farOther) this.lift(f);
        }
      }
      if (!f.down) {
        const airT = go ? (f.share * (1 - beta)) / Math.max(rate, 0.2) : 0.34;
        const fresh = f.s === 0;
        f.s += dt / airT;
        if (f.s < 0.9) {
          const { tx, tz } = f;
          this.aim(f, other, (1 - Math.min(1, f.s)) * airT, go ? stepLen * k * lerp(0.5, 0.3, run) : 0, nx, nz, ground, thing);
          // Turning back in the middle of a step, the foot goes after him as fast as a leg swings.
          const off = Math.hypot(f.tx - tx, f.tz - tz) / (6 * dt);
          if (off > 1 && !fresh && !f.stair) {
            f.tx = tx + (f.tx - tx) / off;
            f.tz = tz + (f.tz - tz) / off;
          }
        }
        if (f.s >= 1) {
          f.down = true;
          f.x = f.tx;
          f.y = f.ty;
          f.z = f.tz;
          f.yaw = f.tyaw;
        }
      }
      // Down a moment before its turn: the step begins with the heel, not with the push that ends the last one.
      const early = f.down && p > beta + (1 - beta) * 0.7;
      this.placeFoot(dt, f, go ? (early ? 0 : p / beta) : -1, run, v);
    }

    // --- the height the body rides at: between its feet, never jumping
    const [l, r] = this.feet;
    const ly = l.down ? l.y : lerp(l.y, l.ty, sm(0, 1, l.s));
    const ry = r.down ? r.y : lerp(r.y, r.ty, sm(0, 1, r.s));
    this.ref = lerp(this.ref, (ly + ry) / 2, ease(dt, 0.13));
    const ahead = ground(nx + Math.sin(this.yaw) * 0.9, nz - Math.cos(this.yaw) * 0.9, this.ref).y;
    const behind = ground(nx - Math.sin(this.yaw) * 0.9, nz + Math.cos(this.yaw) * 0.9, this.ref).y;
    this.slope = lerp(this.slope, clamp((ahead - behind) / 1.8, -0.7, 0.7), ease(dt, 0.35));

    // --- hips: up over a straight leg, down when both feet are apart
    const mid = beta / 2;
    const beat = Math.cos(2 * TAU * (this.phase - mid));
    const bob = lerp(0.019 * this.amp, -0.034, run) * beat;
    const stride = lerp(0.031, 0.075, run) * this.amp;
    let want = HIP_H - lerp(0.0035, 0.011, this.amp) - stride + bob - this.wish.crouch - (stair ? 0.035 : 0);
    // Never further from a standing foot than the leg is long.
    for (const f of this.feet) {
      if (!f.down) continue;
      const q = go ? ((this.phase + (f.side > 0 ? 0 : 0.5)) % 1) / beta : 0;
      if (q > 0.62) continue; // that heel is already coming up
      const hx = nx - Math.cos(this.yaw) * 0.09 * k * f.side;
      const hz = nz - Math.sin(this.yaw) * 0.09 * k * f.side;
      const d = Math.hypot(f.ax - hx, f.az - hz) / k;
      const up = Math.sqrt(Math.max(0.05, (REACH * 0.997) ** 2 - d * d));
      want = Math.min(want, (f.ay - this.ref) / k + up);
    }
    this.pelvisY = lerp(this.pelvisY, want, ease(dt, 0.045));
  }

  /**
   * Coming up to a chain he times his steps, as people do: one foot comes down
   * just before it, the other one goes over, and the first one follows before
   * the chain gets to his knee. Returns how much faster or slower he steps.
   */
  private timed(b: BodyState, o: Thing, stepLen: number): number {
    const a = past(b, o);
    const step = -shortOf(o) - 0.2 * this.human.scale;
    const phase = (i: number) => (this.phase + (i === 0 ? 0 : 0.5)) % 1;
    if (a < step - 0.02) {
      // The foot that will stand before it has just come down when he gets to this point. Which one? The one that needs the smaller change.
      const usual = (step - a) / (2 * stepLen);
      let best = 1;
      let least = Infinity;
      for (const i of [0, 1]) {
        const f = this.feet[i];
        // Down already, or about to be, too far off: that is not the one, unless it takes another step.
        const settled = f.down ? phase(i) < 0.1 && past(f, o) : past({ x: f.tx, z: f.tz }, o);
        const late = settled !== false && settled < -shortOf(o) - 0.18 ? 1 : 0;
        for (let share = ((1.1 - phase(i)) % 1) + late; share < usual + 1; share += 1) {
          const off = Math.abs(Math.log(Math.max(share, 0.02) / usual));
          if (off < least) [best, least] = [share / usual, off];
        }
      }
      return clamp(best, 0.5, 2.4);
    }
    const near = this.feet.findIndex((f, i) => f.down && past(f, o) < 0 && !this.feet[1 - i].down);
    if (near < 0) return 1;
    const p = phase(near);
    const down = beyond(o) - 0.35 * this.human.scale;
    return p < 0.5 && a < down - 0.02 ? clamp(((0.5 - p) * 2 * stepLen) / (down - a), 0.6, 2.4) : 1;
  }

  /** The chain is between his feet, and this is the one that has to follow. */
  private astride(f: Foot, other: Foot, o: Thing): boolean {
    if (this.pose !== "step_over" && this.pose !== "walk") return false;
    return f.down && other.down && past(f, o) < 0 && past(other, o) > 0;
  }

  private otherHome(f: Foot, x: number, z: number): number {
    const keep = [f.tx, f.tz, f.tyaw] as const;
    this.home(f, x, z);
    const d = Math.hypot(f.tx - f.x, f.tz - f.z) + Math.abs(wrap(f.tyaw - f.yaw)) * 0.2 * this.human.scale;
    [f.tx, f.tz, f.tyaw] = keep;
    return d;
  }

  private stairUnder(ground: Ground, x: number, z: number): Stair | null {
    for (const d of [0.25, 0, -0.2]) {
      const s = ground(x + Math.sin(this.yaw) * d, z - Math.cos(this.yaw) * d, this.ref).stair;
      if (s) return s;
    }
    return null;
  }

  private lift(f: Foot, share = 1) {
    f.down = false;
    f.s = 0;
    f.share = share;
    f.fx = f.ax;
    f.fy = f.ay;
    f.fz = f.az;
    f.fyaw = f.yaw;
    f.fpitch = f.pitch;
    f.goes = 0;
    f.over = f.wait = f.out = 0;
  }

  /** Choose the spot where this foot will come down. */
  private aim(f: Foot, other: Foot, left: number, reach: number, x: number, z: number, ground: Ground, thing: Thing | null) {
    const k = this.human.scale;
    if (reach <= 0) this.home(f, x, z);
    else {
      const t = Math.min(left, 0.6);
      const bend = clamp(this.turn * t, -0.9, 0.9);
      const c = Math.cos(bend / 2);
      const s = Math.sin(bend / 2);
      const vx = this.vx * c - this.vz * s;
      const vz = this.vx * s + this.vz * c;
      const yaw = this.yaw + bend;
      const u = Math.max(0.01, this.speed);
      const dx = (this.vx * Math.cos(bend) - this.vz * Math.sin(bend)) / u;
      const dz = (this.vx * Math.sin(bend) + this.vz * Math.cos(bend)) / u;
      const run = sm(1.9, 2.5, u);
      const wide = lerp(0.066, 0.03, run) * k * f.side + (Math.abs(this.wish.yaw) > 0.7 ? 0.05 * f.side : 0);
      f.tx = x + vx * left + dx * reach - Math.cos(yaw) * wide;
      f.tz = z + vz * left + dz * reach - Math.sin(yaw) * wide;
      // Sideways in a narrow place, toes and heels need the least room when the feet are turned out.
      f.tyaw = yaw - f.side * (this.gait.toesOut * (1 - run * 0.7) + 0.6 * this.aside());
    }
    let g = ground(f.tx, f.tz, this.ref);
    f.stair = g.stair;
    f.step = -1;
    if (g.stair) {
      // Onto the middle of a real step, and never onto the one the other foot stands on.
      const st = g.stair;
      const tread = st.len / st.n;
      const along = (f.tx - st.ax) * st.dx + (f.tz - st.az) * st.dz;
      const up = Math.sin(this.yaw) * st.dx - Math.cos(this.yaw) * st.dz;
      let i = clamp(Math.floor(along / tread), 0, st.n - 1);
      if (reach > 0 && Math.abs(up) > 0.6 && other.stair === st && other.step === i) i = clamp(i + Math.sign(up), -1, st.n);
      if (i >= 0 && i < st.n) {
        const inTread = tread > 0.42 ? clamp(along / tread - i, 0.25, 0.75) : up > 0.4 ? 0.34 : up < -0.4 ? 0.64 : 0.5;
        const to = (i + inTread) * tread;
        f.tx += st.dx * (to - along);
        f.tz += st.dz * (to - along);
        f.step = i;
        g = { y: st.low + ((st.high - st.low) * (i + 1)) / st.n, stair: st };
      } else {
        const to = i < 0 ? -0.12 : st.len + 0.12;
        f.tx += st.dx * (to - along);
        f.tz += st.dz * (to - along);
        g = { y: i < 0 ? st.low : st.high, stair: null };
        f.stair = null;
      }
    }
    f.ty = this.level(g);
    const failed = this.pose === "stumble";
    const over = failed ? this.before : this.pose;
    if (thing && (over === "vault" || over === "climb" || (failed && over === "step_over"))) {
      // The run-up ends in front of it and the first step begins behind it, with no toe or heel in the stone. When it goes wrong, both feet stay on this side.
      const sx = Math.sin(thing.heading);
      const sz = -Math.cos(thing.heading);
      const a1 = (f.tx - thing.x) * sx + (f.tz - thing.z) * sz;
      const half = thing.depth / 2 + LIP_M;
      const short = over === "step_over" ? shortOf(thing) : half + 0.24;
      const to = failed || (f.fx - thing.x) * sx + (f.fz - thing.z) * sz < 0 ? Math.min(a1, -short) : Math.max(a1, half + 0.14);
      f.tx += sx * (to - a1);
      f.tz += sz * (to - a1);
    }
    // Something low lies between here and there: lift the foot over it, and do not land on it.
    if (thing && (this.pose === "step_over" || this.pose === "wade" || this.pose === "walk")) {
      const sx = Math.sin(thing.heading);
      const sz = -Math.cos(thing.heading);
      const a0 = (f.fx - thing.x) * sx + (f.fz - thing.z) * sz;
      let a1 = (f.tx - thing.x) * sx + (f.tz - thing.z) * sz;
      if (this.pose !== "wade" && a0 < 0) {
        // Once in the air the foot does not change its mind.
        if (f.goes === 0) f.goes = a1 > -0.04 ? 1 : -1;
        const to = f.goes > 0 ? Math.max(a1, beyond(thing)) : Math.min(a1, -shortOf(thing));
        f.tx += sx * (to - a1);
        f.tz += sz * (to - a1);
        a1 = to;
        if (f.goes > 0 && f.over === 0) {
          // High enough by the time the toes get there, and until the heel is past it. Close to it, it has to go up before it goes forward.
          const up = f.s + 0.28;
          const share = (a: number) => clamp((a - a0) / (a1 - a0), 0, 1);
          const when = (a: number) => {
            let s = f.s;
            while (s < 1 && swung(s, f.wait) < share(a)) s += 0.02;
            return s;
          };
          f.out = sm(-0.3, -0.05, (x - thing.x) * sx + (z - thing.z) * sz);
          f.wait = f.s < 0.1 ? Math.max(0.13 * f.out, 0.2 * (1 - clamp(share(-0.2) / 0.2, 0, 1))) : 0;
          const high = Math.max(up, when(-0.2));
          const past = Math.max(high, when(0.1));
          f.over = thing.height + 0.09;
          f.arc = [Math.max(f.s, high - 0.36), high, past, Math.min(1, past + 0.42)];
        }
      } else if (this.pose === "wade" && f.over === 0 && Math.abs(a1) < thing.depth / 2 + 0.6) {
        f.over = 0.11;
        f.arc = [f.s, f.s + 0.35, Math.max(f.s + 0.35, 0.6), 1];
      }
    }
  }

  /** The ankle, from what the sole is doing. */
  private placeFoot(dt: number, f: Foot, q: number, run: number, v: number) {
    const k = this.human.scale;
    const fx = Math.sin(f.yaw);
    const fz = -Math.cos(f.yaw);
    /** 1 = he walks the way his foot points, 0 = sideways, -1 = backwards */
    const way = clamp(((this.vx * fx + this.vz * fz) / Math.max(0.05, this.speed)) * 1.25, -1, 1);
    const pace = clamp(v / 1.35, 0, 1.15);
    const strong = pace * Math.max(0, way);
    const behind = pace * Math.max(0, -way);
    if (f.down) {
      let pitch = 0;
      if (q >= 0) {
        const flat = f.stair ? 0.4 : 1;
        // Heel first, then flat, then off the toes. Backwards it is the other way round.
        pitch = -0.33 * strong * flat * (1 - run * 0.75) * (1 - sm(0, 0.13, q)) + 0.3 * behind * (1 - sm(0, 0.2, q));
        pitch += lerp(1.02, 1.05, run) * strong ** 0.8 * clamp((q - 0.58) / 0.42, 0, 1) ** 2.1 * (f.stair ? 0.8 : 1) - 0.3 * behind * clamp((q - 0.65) / 0.35, 0, 1) ** 2;
      }
      // Low down the ankle cannot bend far enough: the heels come up.
      if (this.wish.crouch > 0.26) pitch = Math.max(pitch, Math.min(0.6, (this.wish.crouch - 0.26) * 2.4));
      // A heel comes up fast, but it does not snap.
      const most = lerp(12, 28, run) * dt;
      f.pitch = q >= 0 ? clamp(pitch, f.pitch - most, f.pitch + most) : lerp(f.pitch, pitch, ease(dt, 0.07));
      f.toe = Math.max(0, f.pitch);
      this.ankleFrom(f, fx, fz, k);
      if (q > 0.45 && way > 0) {
        // Late in the step the heel rises as far as the leg needs it to.
        const hx = this.sx - Math.cos(this.yaw) * 0.09 * k * f.side;
        const hz = this.sz - Math.sin(this.yaw) * 0.09 * k * f.side;
        const hy = this.ref + this.pelvisY * k;
        for (let i = 0; i < 7 && Math.hypot(f.ax - hx, f.ay - hy, f.az - hz) > REACH * 0.992 * k && f.pitch < 1.25; i++) {
          f.pitch += 0.09;
          f.toe = f.pitch;
          this.ankleFrom(f, fx, fz, k);
        }
      }
      return;
    }
    const s = clamp(f.s, 0, 1);
    const e = swung(s, f.wait);
    const landing = -0.33 * strong * (1 - run * 0.8) * (f.stair ? 0.1 : 1) + 0.3 * behind;
    const yaw = f.fyaw + wrap(f.tyaw - f.fyaw) * e;
    f.yaw = yaw;
    // Where the ankle will be when it touches the ground.
    const [tz, ty] = ankle(landing);
    const gx = f.tx + Math.sin(f.tyaw) * tz * k;
    const gz = f.tz - Math.cos(f.tyaw) * tz * k;
    const gy = f.ty + ty * k;
    const rise = f.ty - f.fy;
    const climb = rise > 0.02 ? sm(0, 0.62, s) : rise < -0.2 ? sm(0.3, 1, s) : e;
    let hop = lerp(0.062 * Math.max(0.35, strong), 0.2, run) + (f.stair || Math.abs(rise) > 0.12 ? 0.05 : 0);
    hop *= Math.sin(Math.PI * s ** lerp(0.8, 0.66, run));
    if (f.over > 0) hop = Math.max(hop, f.over * hump(s, ...f.arc));
    f.ax = lerp(f.fx, gx, e);
    f.az = lerp(f.fz, gz, e);
    f.ay = lerp(f.fy, gy, climb) + hop * k * (1 - s ** 6);
    f.pitch = lerp(f.fpitch, landing, sm(0, 0.8, s)) + run * 0.35 * Math.sin(Math.PI * Math.min(1, s * 1.6)) * (s < 0.63 ? 1 : 0);
    f.toe = f.fpitch > 0 ? f.fpitch * (1 - sm(0, 0.3, s)) : 0;
  }

  private ankleFrom(f: Foot, fx: number, fz: number, k: number) {
    const [z, y] = ankle(f.pitch);
    f.ax = f.x + fx * z * k;
    f.az = f.z + fz * z * k;
    f.ay = f.y + y * k;
  }

  // ============================================================= what it does

  private blendWish(dt: number, t: Wish) {
    const w = this.wish;
    const a = ease(dt, 0.11);
    for (const key of ["w", "crouch", "lean", "side", "twist", "headPitch", "headYaw"] as const) w[key] = lerp(w[key], t[key], a);
    w.yaw = lerp(w.yaw, t.yaw, ease(dt, 0.16));
    w.armL = t.armL ?? w.armL;
    w.armR = t.armR ?? w.armR;
    if (this.air > 0 && this.airWant === 0) this.air = Math.max(0, this.air - dt * 9);
    if (this.airWant === 0) this.shift.multiplyScalar(Math.exp(-dt / 0.13));
    this.airWant = 0;
    if (this.air === 0) this.knees = 0;
  }
  private airWant = 0;

  /** Reach for a point in the figure's own frame. side: 0 left, 1 right. */
  private hand(side: 0 | 1, x: number, y: number, z: number, w: number, o: Partial<Omit<Reach, "p" | "w" | "pole">> & { pole?: [number, number, number] } = {}) {
    const h = this.hands[side];
    const m = side === 0 ? 1 : -1;
    if (h.w < 0.02) h.p.set(x, y, z);
    else h.p.lerp(v1.set(x, y, z), 0.35);
    h.w = Math.max(h.w, Math.min(h.w + 0.13, w));
    h.pole.set(...(o.pole ?? [m * 0.5, -0.7, -0.6]));
    h.roll = o.roll ?? 0;
    h.bend = o.bend ?? 0;
    h.curl = o.curl ?? 0.35;
    h.palm = o.palm ?? 0;
  }

  private act(b: BodyState, w: Wish, thing: Thing | null, ground: Ground) {
    const t = this.t;
    const at = this.actionT;
    const u = b.u;
    const seed = this.gait.seed;
    const n = (f: number, k: number) => Math.sin(t * f + seed * 3 + k * 1.7) * 0.6 + Math.sin(t * f * 0.37 + seed + k) * 0.4;
    if (!this.between) this.human.press(0);
    switch (b.pose) {
      case "enter_car":
      case "exit_car": {
        const out = b.pose === "exit_car" ? u : 1 - u;
        // A look over his shoulder before the door opens, then down to where his feet go, and to the door.
        w.headYaw = b.pose === "exit_car" ? 0.95 * hump(out, 0, 0.05, 0.11, 0.2) : 0;
        w.headPitch = 0.3 * hump(out, 0.25, 0.35, 0.5, 0.66) + 0.22 * hump(out, 0.66, 0.76, 0.88, 0.98);
        // The door is wide open: he bends forward to reach it.
        w.lean = 0.3 * hump(out, 0.66, 0.77, 0.82, 0.94);
        break;
      }
      case "think": {
        // Chin on the hand, the other arm across the belly.
        const g = sm(0.25, 0.8, at);
        this.hand(1, -0.035, 1.515, 0.125, g, { pole: [-0.35, -1, 0.15], bend: -0.3, curl: 0.9 });
        this.hand(0, -0.09, 1.205, 0.19, g, { pole: [0.7, -0.5, 0.1], curl: 0.4 });
        w.headPitch = 0.1 + 0.05 * n(0.7, 1);
        w.headYaw = 0.16 * n(0.55, 2);
        w.side = 0.03;
        break;
      }
      case "phone":
        if (this.calling) {
          this.hand(1, -0.115, 1.6, 0.035, sm(0.1, 0.6, at), { pole: [-0.9, -0.6, 0.1], roll: 0.6, curl: 0.9 });
          w.headYaw = 0.1 * n(0.5, 1);
          w.headPitch = 0.06 + 0.05 * n(1.3, 4);
          w.armL = { pitch: -0.25 + 0.25 * n(0.9, 2), elbow: -0.9 + 0.4 * n(1.1, 3) };
          w.w = 1;
        } else {
          this.hand(1, -0.07, 1.265 + 0.006 * n(2, 1), 0.29, sm(0.1, 0.6, at), { pole: [-0.7, -1, -0.1], bend: -0.45, roll: -0.7, curl: 0.75 });
          w.headPitch = 0.46;
          w.headYaw = -0.1;
        }
        break;
      case "talk": {
        const beat = Math.max(0, n(2.3, 1));
        w.w = 1;
        w.armR = { pitch: -0.42 - 0.35 * beat, out: 0.22, elbow: -1.25 - 0.4 * n(3.1, 2), twist: 0.35, curl: 0.2 };
        w.armL = { pitch: -0.12, out: 0.13, elbow: -0.5 - 0.35 * Math.max(0, n(1.7, 6)), twist: 0.1, curl: 0.35 };
        w.headPitch = 0.05 * n(2.6, 3);
        w.headYaw = 0.07 * n(1.1, 4);
        w.twist = 0.05 * n(0.9, 5);
        break;
      }
      case "wave": {
        // The hand beside his head with the palm to whoever he greets. Only the forearm swings, and his face stays free.
        const beat = Math.sin(t * 8.5);
        this.hand(1, -0.36 - 0.09 * beat, 1.6 - 0.02 * beat * beat, 0.2, sm(0, 0.35, at), { pole: [-0.35, -1, -0.25], curl: 0.05 });
        break;
      }
      case "look_around":
        w.headYaw = 0.35 * Math.sin(t * 0.8 + seed);
        w.twist = 0.16 * Math.sin(t * 0.8 + seed - 0.3);
        break;
      case "scan":
        w.headYaw = 0.75 * Math.sin(t * 0.9 + seed);
        w.twist = 0.2 * Math.sin(t * 0.9 + seed - 0.35);
        this.hand(1, -0.075, 1.685, 0.12, 0.9 * sm(0.3, 0.9, Math.sin(t * 0.31 + seed) * 0.5 + 0.5), { pole: [-1, -0.25, 0.2], roll: 1.2, curl: 0.05 });
        break;
      case "give": {
        const out = sm(0.05, 0.5, at);
        this.hand(1, -0.12, 1.17, 0.3 + 0.27 * out, out, { curl: 0.6, roll: -1.1 });
        w.lean = 0.1 * out;
        break;
      }
      case "pick_up": {
        const down = hump(u, 0.05, 0.38, 0.52, 0.85);
        w.crouch = 0.44 * down;
        w.lean = 0.72 * down;
        w.headPitch = 0.25 * down;
        const y = lerp(1.0, 0.16, down);
        this.hand(1, -0.13, y, 0.3 + 0.18 * down, Math.min(1, down * 2 + sm(0.6, 0.75, u) * (1 - sm(0.92, 1, u))), { curl: u > 0.45 ? 1 : 0.15 });
        this.hand(0, 0.17, 0.62, 0.16, down, { curl: 0.5 });
        break;
      }
      case "hand_over": {
        const out = hump(u, 0.05, 0.35, 0.7, 0.95);
        this.hand(1, -0.12, 1.17, 0.3 + 0.27 * out, out, { curl: u < 0.6 ? 0.9 : 0.1, roll: -1.1 });
        w.lean = 0.12 * out;
        break;
      }
      case "eat": {
        // Up to the mouth, a bite, down again, and chewing in between.
        const bite = sm(0.15, 0.85, 0.5 - 0.5 * Math.cos(u * TAU * 3));
        const on = sm(0.1, 0.5, at) * (1 - sm(0.93, 1, u));
        this.hand(1, lerp(-0.12, -0.035, bite), lerp(1.2, 1.55, bite), lerp(0.29, 0.135, bite), on, { pole: [-0.9, -0.8, 0], roll: -0.5, curl: 0.8 });
        w.headPitch = 0.12 * bite + 0.02 * Math.sin(t * 7) * (1 - bite);
        break;
      }
      case "rest": {
        // Hands on the knees, getting its breath back.
        w.crouch = 0.13;
        w.lean = 0.6 + 0.045 * Math.sin(t * 3.1);
        const g = sm(0.1, 0.7, at);
        this.hand(0, 0.13, 0.6, 0.15, g, { pole: [1, 0, -0.4], curl: 0.4 });
        this.hand(1, -0.13, 0.6, 0.15, g, { pole: [-1, 0, -0.4], curl: 0.4 });
        break;
      }
      case "change": {
        const on = hump(u, 0.05, 0.25, 0.75, 0.95);
        const pull = Math.sin(u * TAU * 2);
        this.hand(0, -0.03 + 0.05 * pull, 1.38 + 0.12 * pull, 0.2, on, { pole: [1, 0, 0], curl: 1 });
        this.hand(1, 0.03 - 0.05 * pull, 1.38 - 0.12 * pull, 0.2, on, { pole: [-1, 0, 0], curl: 1 });
        w.twist = 0.18 * pull * on;
        w.headPitch = 0.3 * on;
        break;
      }
      case "stumble": {
        if (this.before === "jump") {
          // Down in the middle of the water: his knees give, his arms go out, and he looks at his shoes on the way out of it.
          const g = hump(at, 0, 0.1, 0.5, 1.1);
          w.w = g;
          w.crouch = 0.2 * hump(at, -0.04, 0.03, 0.1, 0.5);
          w.lean = 0.24 * hump(at, 0, 0.12, 0.25, 0.7);
          w.headPitch = 0.55 * hump(at, 0.15, 0.4, 0.8, 1.3);
          w.side = 0.08 * Math.sin(t * 8) * g;
          w.armL = { pitch: -0.45 + 0.4 * Math.sin(t * 9), out: 0.95, elbow: -0.6, curl: 0 };
          w.armR = { pitch: -0.45 + 0.4 * Math.sin(t * 9 + 2.2), out: 0.95, elbow: -0.6, curl: 0 };
          break;
        }
        const g = 1 - sm(0.6, 1.1, at);
        w.w = g;
        w.lean = -0.22 * g + 0.4 * hump(at, 0.4, 0.7, 0.9, 1.5);
        w.crouch = 0.1 * g + 0.13 * hump(at, 0.4, 0.7, 0.9, 1.5);
        w.side = 0.13 * Math.sin(t * 9) * g;
        // Arms out for balance, forwards only as far as there is room before the thing he has come off.
        const free = thing ? clamp((-past(b, thing) - thing.depth / 2 - 0.2) / 0.45, 0, 1) : 1;
        w.armL = { pitch: lerp(0.45, -0.9 + 0.7 * Math.sin(t * 13), free), out: 1.0, elbow: -0.6, curl: 0 };
        w.armR = { pitch: lerp(0.45, -0.9 + 0.7 * Math.sin(t * 13 + 2.2), free), out: 1.0, elbow: -0.6, curl: 0 };
        if (this.fallFrom > 0) {
          // He loses his hold and drops back onto his feet, hands off the wall.
          for (const h of this.hands) h.p.z = lerp(h.p.z, 0.05, 0.25);
          const p = this.fallFrom - 4.9 * at * at;
          if (p > HIP_H - 0.02) {
            this.airWant = 1;
            this.pelvisY = p;
            this.legs(0.12, Math.max(ANKLE_H, p - 0.8), 0.03, 0.35, -0.12, Math.max(ANKLE_H, p - 0.77), -0.07, 0.35);
          } else this.fallFrom = this.air = 0;
        }
        // He has bumped his head, but there is still no room to stand up.
        if (this.before === "duck" && thing) this.stoop(b, w, thing);
        if (this.before === "squeeze" && thing) this.sidle(b, w, thing);
        break;
      }
      case "squeeze":
        if (thing) this.sidle(b, w, thing);
        break;
      case "push_through": {
        const g = hump(u, 0, 0.14, 0.86, 1);
        const s = Math.sin(this.phase * TAU);
        this.hand(0, 0.13 + 0.05 * s, 1.27, 0.36 + 0.05 * s, 0.85 * g, { pole: [1, -0.5, -0.2], bend: -0.7, curl: 0.1 });
        this.hand(1, -0.13 + 0.05 * s, 1.24, 0.36 - 0.05 * s, 0.85 * g, { pole: [-1, -0.5, -0.2], bend: -0.7, curl: 0.1 });
        w.twist = 0.34 * s * g;
        w.lean = 0.09 * g;
        w.headYaw = 0.12 * n(1.2, 1);
        break;
      }
      case "push_bike": {
        // Leaning a little towards the bike, one arm ahead and one behind.
        const side = this.bike?.side ?? 1;
        w.lean = 0.12;
        w.twist = -0.2 * side;
        w.headPitch = 0.06;
        break;
      }
      case "wade":
        w.w = hump(u, 0, 0.12, 0.88, 1);
        w.armL = { pitch: -0.18, out: 0.62 + 0.08 * n(3, 1), elbow: -0.6, curl: 0.05 };
        w.armR = { pitch: -0.18, out: 0.62 + 0.08 * n(3, 2), elbow: -0.6, curl: 0.05 };
        w.headPitch = 0.38 * w.w;
        break;
      case "step_over":
        w.headPitch = 0.32 * hump(u, 0, 0.15, 0.6, 0.9);
        w.w = hump(u, 0, 0.2, 0.7, 1) * 0.8;
        w.armL = { pitch: -0.15, out: 0.42, elbow: -0.55, curl: 0.1 };
        w.armR = { pitch: -0.15, out: 0.42, elbow: -0.55, curl: 0.1 };
        w.lean = 0.1 * w.w;
        break;
      case "duck":
        if (thing) this.stoop(b, w, thing);
        break;
      case "jump":
        this.leap(b, w, thing, ground);
        break;
      case "vault":
        if (thing) this.vault(b, w, thing, ground);
        break;
      case "climb":
        if (thing) this.climb(b, w, thing, ground);
        break;
      default:
        break;
    }
    if (b.pose === "stand" && !this.moving) {
      // Weight drifts from one leg to the other.
      w.side = 0.035 * Math.sin(t * 0.42 + seed) + 0.012 * Math.sin(t * 1.1 + seed * 2);
      w.crouch = 0.006;
    }
  }

  /** In a narrow gap, or backing out of it. */
  private get between(): boolean {
    return this.pose === "squeeze" || (this.pose === "stumble" && this.before === "squeeze");
  }

  /** 0..1: how far he has turned to go through a gap sideways. Feet and knees point along the walls then. */
  private aside(): number {
    return this.between ? sm(0.4, 1.2, Math.abs(this.wish.yaw)) : 0;
  }

  /** Sideways through a gap: he turns in front of it, belly in, arms along the walls, and keeps as much of the backpack as there is room for. */
  private sidle(b: BodyState, w: Wish, o: Thing) {
    const k = this.human.scale;
    const { front, back, pack } = this.human.depth;
    const a = past(b, o);
    const half = o.depth / 2;
    // Stuck, he comes back out the way he went in, and turns when he is out of it.
    const g = b.pose === "squeeze" ? sm(0.05, 0.5, this.actionT) * (1 - sm(half + 0.2, half + 0.5, a)) : sm(-half - 0.44, -half - 0.3, a);
    w.yaw = 1.5 * g;
    w.w = g;
    const feel = Math.sin(this.phase * TAU);
    w.armL = { pitch: -0.08, out: 0.62 + 0.07 * feel, elbow: -0.22, twist: 1.1, curl: 0.08 };
    w.armR = { pitch: 0.06, out: 0.4 - 0.06 * feel, elbow: -0.2, twist: 1.1, curl: 0.12 };
    w.headYaw = 1.2 * g;
    w.lean = -0.03 * g;
    // His middle is not the middle of what has to fit through.
    const room = Math.max(0, (o.gap ?? 1) / k - 0.03 - (front - back));
    const keep = Math.min(pack, room);
    this.human.press(pack > 0 ? (1 - keep / pack) * g : 0);
    const ahead = ((-front - back + keep) / 2) * k * g;
    this.air = 0;
    this.airWant = 1;
    this.shift.set(Math.sin(b.h + w.yaw) * ahead, 0, -Math.cos(b.h + w.yaw) * ahead);
  }

  /** Bent down for as long as any part of him is under it. */
  private stoop(b: BodyState, w: Wish, o: Thing) {
    const room = (o.under ?? 1.3) / this.human.scale - 0.06;
    if (this.low?.room !== room) this.low = this.lowest(room);
    const { lean, crouch, shoulders } = this.low;
    const a = past(b, o);
    const half = o.depth / 2;
    const g = sm(-half - 0.8, -half - 0.5, a) * (1 - sm(half + 0.36, half + 0.8, a));
    w.lean = lerp(w.lean, lean, g);
    w.crouch = lerp(w.crouch, crouch, g);
    w.side *= 1 - g;
    w.headPitch = 0.15 * g;
    w.w *= 1 - g;
    if (lean < 1.25) return;
    // So low that he goes on his hands as well: each comes down with the foot on the other side.
    const down = 0.62;
    const travel = Math.min(0.5, 2 * this.stepLen * down);
    for (const side of [0, 1] as const) {
      const m = side === 0 ? 1 : -1;
      const p = (this.phase + (side === 0 ? 0.55 : 0.05)) % 1;
      const back = clamp((p - down) / (1 - down), 0, 1);
      const z = shoulders + travel * (p < down ? 0.5 - p / down : sm(0, 1, back) - 0.5);
      this.hand(side, m * 0.2, 0.15 + 0.08 * Math.sin(Math.PI * back) + this.slope * z, z, g, { pole: [m * 0.5, 0.3, -1], bend: -0.35, curl: 0.15 });
    }
  }

  /** The easiest way to fit under something `room` high: bending forward first, then going down in the knees. */
  private lowest(room: number): Stoop {
    this.outline ??= silhouette(this.human);
    for (let lean = 0.3; ; lean += 0.05) {
      let y = 0;
      let z = 0;
      let top = 0;
      let shoulders = 0;
      const chest = lean + 0.04;
      const nod = Math.max(0.15 + chest * 0.08, chest - NECK_BACK);
      const tilts = { pelvis: lean * 0.42 + 0.04, spine: lean * 0.71 + 0.04, chest, neck: lerp(chest, nod, 0.4), head: nod };
      let below = 0;
      for (const bone of ["pelvis", "spine", "chest", "neck", "head"] as const) {
        const [parent, , jy, jz] = JOINTS[bone];
        if (parent) {
          const up = jy - JOINTS[parent][2];
          const ahead = jz - JOINTS[parent][3];
          y += up * Math.cos(below) - ahead * Math.sin(below);
          z += up * Math.sin(below) + ahead * Math.cos(below);
        }
        const a = (below = tilts[bone]);
        for (const [up, ahead] of this.outline[bone]) top = Math.max(top, y + up * Math.cos(a) - ahead * Math.sin(a));
        if (bone === "chest") shoulders = z + 0.19 * Math.sin(a);
      }
      const crouch = HIP_H + 0.02 + top - room;
      if (crouch > 0.08 + 0.28 * lean && lean < 1.45) continue;
      const low = clamp(crouch, 0.04, 0.54);
      return { room, lean, crouch: low, shoulders: shoulders - Math.sin(lean) * 0.2 - low * 0.22 };
    }
  }

  /** A move of the whole body: his hips are this high, whatever his legs do. */
  private fly(pelvis: number) {
    this.airWant = 1;
    this.shift.set(0, 0, 0);
    this.pelvisY = pelvis;
  }

  /** Both ankles, in the figure's frame above `ref`. Heel up is positive. */
  private legs(lx: number, ly: number, lz: number, lp: number, rx: number, ry: number, rz: number, rp: number) {
    if (this.air === 0) this.leave();
    this.air = 1;
    this.airFeet[0].set(lx, ly, lz);
    this.airFeet[1].set(rx, ry, rz);
    this.airPitch[0] = lp;
    this.airPitch[1] = rp;
  }

  /** 0..1: from where his feet stood into the move, without a jump. */
  private away(): number {
    return sm(0, this.pose === "jump" ? 0.34 : 0.13, this.airT);
  }

  /** His feet set out from here on their way through the air. */
  private leave() {
    const [l, r] = this.feet;
    const ahead = (f: Foot) => f.ax * Math.sin(this.yaw) - f.az * Math.cos(this.yaw);
    // The one that is off the ground already goes first.
    this.lead = l.down === r.down ? (ahead(l) > ahead(r) ? 0 : 1) : l.down ? 1 : 0;
    this.airT = 0;
    this.feet.forEach((f, i) => {
      this.airFrom[i].set(f.ax, f.ay, f.az);
      this.airFromPitch[i] = f.pitch;
    });
  }

  /** Two quick steps, off one foot, across in a stride, down on the other. */
  private leap(b: BodyState, w: Wish, o: Thing | null, ground: Ground) {
    if (!o) return;
    const u = b.u;
    const [off, down] = FLIGHT.jump;
    const fly = clamp((u - off) / (down - off), 0, 1);
    const up = 1.2 * fly * (1 - fly);
    this.ref = lerp(this.started.y, ground(b.x, b.z, this.started.y).y, fly);
    w.lean = 0.2 * hump(u, 0.05, 0.3, 0.6, 0.9);
    w.headPitch = 0.35 * hump(u, 0, 0.12, 0.6, 0.85);
    // The arm on the other side goes forward with the leading leg.
    const swing = hump(u, 0.24, 0.44, 0.52, 0.78);
    w.w = swing;
    const back = { pitch: 0.75 * swing, out: 0.18 + 0.3 * swing, elbow: -0.6, curl: 0.3 };
    const front = { pitch: -1.25 * swing, out: 0.14 + 0.25 * swing, elbow: -0.7, curl: 0.3 };
    if (fly <= 0 || fly >= 1) {
      this.air = 0;
      this.airWant = 1;
      w.crouch = 0.1 * hump(u, 0.2, 0.3, 0.32, 0.36) + 0.17 * hump(u, 0.68, 0.73, 0.76, 0.94);
      return;
    }
    // Off from however low he is crouching.
    if (this.air === 0) this.offY = this.pelvisY;
    this.fly(lerp(this.offY, HIP_H - 0.05, sm(0, 0.6, fly)) + up);
    if (this.air === 0) {
      this.leave();
      this.air = 1;
    }
    [w.armL, w.armR] = this.lead === 0 ? [back, front] : [front, back];
    const reach = lerp(-0.05, 0.56, sm(0, 0.45, fly)) - 0.28 * sm(0.5, 1, fly);
    const drag = -0.4 - 0.2 * hump(fly, 0, 0.35, 0.5, 0.9);
    const first = [ANKLE_H + up + 0.16 * hump(fly, 0, 0.25, 0.5, 0.95), reach, -0.33 * sm(0.4, 0.9, fly)] as const;
    const second = [ANKLE_H + 0.07 + up + 0.2 * sm(0.1, 0.6, fly), drag, 0.9 + 0.3 * sm(0.1, 0.5, fly)] as const;
    const [l, r] = this.lead === 0 ? [first, second] : [second, first];
    this.legs(0.08, ...l, -0.08, ...r);
  }

  private vault(b: BodyState, w: Wish, o: Thing, ground: Ground) {
    const k = this.human.scale;
    const u = b.u;
    const a = past(b, o);
    const h = (o.height + (o.y - this.started.y)) / k;
    const face = o.depth / 2 + 0.34;
    // Two quick steps, hands down, legs through, land and walk on.
    const over = hump(u, 0.24, 0.44, 0.52, 0.74);
    const land = hump(u, 0.7, 0.78, 0.8, 0.96);
    this.ref = lerp(this.started.y, ground(b.x, b.z, this.started.y).y, sm(0.5, 0.8, u));
    const top = Math.max(HIP_H, h + 0.3);
    this.fly(lerp(HIP_H - 0.05 - 0.09 * hump(u, 0.1, 0.22, 0.24, 0.32), top, over) - 0.24 * land);
    this.yaw = this.yaw + wrap(o.heading - this.yaw) * 0.2;
    w.lean = 0.16 + 0.75 * hump(u, 0.2, 0.36, 0.5, 0.7) + 0.35 * land;
    // Eyes on his hands, then on where he will land.
    w.headPitch = 0.3 * hump(u, 0.12, 0.26, 0.4, 0.55) + 0.35 * hump(u, 0.45, 0.6, 0.72, 0.92);
    w.side = 0.16 * over;
    w.w = 1;
    w.armL = { pitch: -0.5, out: 0.35, elbow: -0.7, curl: 0.2 };
    w.armR = { pitch: 0.5 - 1.2 * land, out: 0.65, elbow: -0.5, curl: 0.1 };
    const g = hump(u, 0.14, 0.24, 0.56, 0.66);
    if (g > 0.02) {
      const gx = -a / k;
      // Up in front of it and down onto it from above, not through its edge.
      const on = sm(0.2, 0.28, u);
      const hy = h + 0.045 + 0.16 * (1 - on);
      const hz = lerp(Math.min(gx, (-o.depth / 2 - LIP_M - 0.14 - a) / k), gx, on);
      this.hand(0, 0.24, hy, hz, g, { pole: [1, 0.2, -0.5], bend: -1.2, curl: 0 });
      this.hand(1, -0.2, hy, hz, hump(u, 0.14, 0.24, 0.42, 0.52), { pole: [-1, 0.2, -0.5], bend: -1.2, curl: 0 });
    }
    if (u < 0.24) {
      // The run-up is ordinary walking.
      this.air = 0;
      return;
    }
    if (u > 0.9) {
      this.air = 0;
      return;
    }
    const start = (-face - 0.12 - a) / k;
    const end = (face + 0.3 - a) / k;
    const lead = sm(0.3, 0.72, u);
    const trail = sm(0.36, 0.78, u);
    const leadUp = (h + 0.16) * hump(u, 0.24, 0.45, 0.54, 0.73);
    const trailUp = (h + 0.2) * hump(u, 0.28, 0.5, 0.6, 0.79);
    this.legs(-0.02 - 0.16 * over, ANKLE_H + leadUp, lerp(start + 0.12, end + 0.2, lead), 0.9 * hump(u, 0.24, 0.32, 0.36, 0.5) - 0.3 * hump(u, 0.55, 0.68, 0.7, 0.74), -0.14 - 0.12 * over, ANKLE_H + trailUp, lerp(start - 0.18, end - 0.06, trail), 1.0 * hump(u, 0.22, 0.34, 0.6, 0.76));
  }

  private climb(b: BodyState, w: Wish, o: Thing, ground: Ground) {
    const k = this.human.scale;
    const u = b.u;
    const a = past(b, o);
    const face = o.depth / 2 + LIP_M;
    const h = (o.height + (o.y - this.started.y)) / k;
    this.yaw = this.yaw + wrap(o.heading - this.yaw) * 0.15;

    // step up · crouch · jump and grab · pull · foot on top · squat · drop · land
    const grab = sm(0.1, 0.16, u);
    const pull = sm(0.2, 0.46, u);
    const onTop = sm(0.47, 0.6, u);
    const drop = clamp((u - 0.68) / 0.11, 0, 1);
    const land = hump(u, 0.775, 0.82, 0.84, 0.95);
    let p = HIP_H - 0.04 - 0.24 * hump(u, 0.03, 0.09, 0.1, 0.14);
    p = lerp(p, Math.max(HIP_H, h - 0.86), grab);
    p = lerp(p, h + 0.08, pull);
    p = lerp(p, h + 0.5, onTop);
    p = lerp(p, HIP_H - 0.02, drop * drop);
    p -= 0.36 * land;
    this.ref = lerp(this.started.y, ground(b.x, b.z, this.started.y).y, sm(0.6, 0.8, u));
    this.fly(p);

    w.lean = 0.12 * grab + 0.55 * hump(u, 0.34, 0.48, 0.54, 0.62) + 0.62 * hump(u, 0.54, 0.62, 0.66, 0.74) + 0.5 * land;
    // Eyes on the edge he reaches for, and on the ground before he jumps down.
    w.headPitch = clamp(Math.atan2(1.6 - h, 0.6), -0.65, 0.5) * hump(u, 0.02, 0.1, 0.3, 0.44) + 0.45 * hump(u, 0.56, 0.64, 0.74, 0.82);
    w.w = 1;
    const fall = hump(u, 0.68, 0.72, 0.78, 0.86);
    w.armL = { pitch: -0.5 * fall, out: 0.25 + 0.75 * fall, elbow: -0.6, curl: 0.2 };
    w.armR = { pitch: -0.5 * fall, out: 0.25 + 0.75 * fall, elbow: -0.6, curl: 0.2 };
    const edge = (-face - a) / k;
    const hold = hump(u, 0.08, 0.13, 0.57, 0.67);
    if (hold > 0.02) {
      // Up in front of it, over the edge, and at last flat on top, to push himself up.
      const up = sm(0.085, 0.14, u);
      const over = sm(0.13, 0.165, u);
      const y = lerp(lerp(1.15, h + 0.08, up), h + 0.03, over);
      const z = edge + lerp(-0.13, lerp(-0.03, 0.1, pull), over);
      const bend = lerp(lerp(-0.1, 0.8, over), -1.2, pull);
      const curl = lerp(0.6, 0.05, pull);
      this.hand(0, 0.21, y, z, hold, { pole: [0.8, -0.8, -0.5], bend, curl });
      this.hand(1, -0.21, y, z, hold, { pole: [-0.8, -0.8, -0.5], bend, curl });
    }
    if (u < 0.09 || u > 0.95) {
      this.air = 0;
      return;
    }
    // Feet: walk up the face with the knees apart, then one after the other over the edge onto the top, then down.
    this.knees = 1.5 * hump(u, 0.14, 0.24, 0.6, 0.68);
    const wall = (-face - a) / k - 0.13;
    const steps = u * 26;
    const foot = (i: 0 | 1): [number, number, number] => {
      const m = i === 0 ? 1 : -1;
      const kick = Math.max(0, Math.sin(steps + i * Math.PI));
      const low = Math.max(ANKLE_H, p - 0.72 + 0.1 * Math.sin(steps + i * Math.PI) * pull);
      const y0 = lerp(ANKLE_H + 0.08 * hump(u, 0.09, 0.13, 0.14, 0.18), low, sm(0.12, 0.24, u));
      const z0 = lerp(0, wall - 0.05 * kick, sm(0.1, 0.18, u));
      const s = clamp((u - (i === 1 ? 0.43 : 0.51)) / 0.1, 0, 1);
      const y1 = lerp(y0, h + ANKLE_H, sm(0, 0.6, s)) + 0.1 * Math.sin(Math.PI * s);
      const z1 = lerp(z0 - 0.09 * hump(s, 0, 0.2, 0.45, 0.8), -a / k + (i === 1 ? 0.05 : -0.05), sm(0.45, 1, s));
      // Off the top: out first, then down.
      const d = clamp((u - 0.69 - i * 0.012) / 0.095, 0, 1);
      const zLand = (face + 0.47 - a) / k + (i === 1 ? 0.06 : -0.08);
      return [m * lerp(0.11, 0.17, pull), lerp(y1, ANKLE_H, sm(0.3, 1, d)), lerp(z1, zLand, sm(0, 0.62, d))];
    };
    const l = foot(0);
    const r = foot(1);
    const toes = 0.9 * hump(u, 0.12, 0.2, 0.42, 0.52);
    const air = 0.5 * hump(u, 0.69, 0.72, 0.76, 0.79);
    this.legs(l[0], l[1], l[2], toes + air, r[0], r[1], r[2], toes + air);
  }

  // ======================================================== bones from all that

  /** From the figure's frame (metres above `ref`) into the world. */
  private toWorld(p: THREE.Vector3, b: BodyState, out: THREE.Vector3): THREE.Vector3 {
    const k = this.human.scale;
    const s = Math.sin(this.yaw);
    const c = -Math.cos(this.yaw);
    return out.set(b.x + this.shift.x + (p.x * c + p.z * s) * k, this.ref + p.y * k, b.z + this.shift.z + (-p.x * s + p.z * c) * k);
  }

  private toLocal(x: number, y: number, z: number, out: THREE.Vector3): THREE.Vector3 {
    const { position, quaternion } = this.human.root;
    return out.set(x, y, z).sub(position).applyQuaternion(q6.copy(quaternion).invert()).divideScalar(this.human.scale);
  }

  /** From the frame of a saddle into the world: it leans and climbs with the bike. */
  private fromSaddle(s: Seat, p: THREE.Vector3): THREE.Vector3 {
    p.applyEuler(tilt.set(s.pitch, Math.PI - s.h, s.roll));
    return p.set(p.x + s.x, p.y + s.y, p.z + s.z);
  }

  /** From the frame of a car into the world: metres to its left, up from the street and ahead of its middle. */
  private fromCar({ mid, h }: Seat, left: number, up: number, ahead: number, out: THREE.Vector3): THREE.Vector3 {
    return out.set(mid.x - Math.cos(h) * left + Math.sin(h) * ahead, mid.y + up, mid.z - Math.sin(h) * left - Math.cos(h) * ahead);
  }

  /** Puts him on his way between the driver's seat and the street. Returns the height of his hips and how firmly he still sits. */
  private halfOut(b: BodyState, seat: Seat): { hipY: number; sits: number } {
    const out = 1 - seat.w;
    const at = hips(out);
    const inside = hips(0);
    const outside = hips(1);
    // In the seat he moves with the car, tilted as it is. On the street he stands where the server says.
    const held = 1 - sm(0, 0.4, out);
    const free = sm(0.8, 1, out);
    const p = this.fromCar(seat, at.left, 0, at.ahead, v1);
    const from = this.fromCar(seat, inside.left, inside.up, inside.ahead, v2);
    const to = this.fromCar(seat, outside.left, 0, outside.ahead, v3);
    const street = lerp(seat.mid.y, this.ref, sm(0.2, 0.7, out));
    this.yaw = seat.h - at.turned + wrap(b.h - seat.h) * free;
    this.bend = at.bent;
    this.human.root.position.set(p.x + (seat.x - from.x) * held + (b.x - to.x) * free, lerp(this.ref, seat.y, seat.w), p.z + (seat.z - from.z) * held + (b.z - to.z) * free);
    const up = at.up + ((this.pelvisY + 0.035) * this.human.scale - outside.up) * sm(0.6, 1, out);
    return { hipY: street + up + (seat.y - from.y) * held, sits: 1 - sm(0, 0.25, out) };
  }

  private solve(dt: number, b: BodyState) {
    const { bones, root } = this.human;
    const w = this.wish;
    const g = this.gait;
    const amp = this.amp;
    const v = this.speed / this.human.scale;
    const run = (this.runs = lerp(this.runs, sm(1.9, 2.5, v), ease(dt, 0.12)));
    const ph = this.phase * TAU;
    const t = this.t;
    const seat = this.seat;

    let px = 0;
    let pz = 0;
    let sits = seat?.w ?? 0;
    let hipY = 0;
    this.bend = 0;
    if (seat?.kind === "car") ({ hipY, sits } = this.halfOut(b, seat));
    else if (seat) {
      const rx = lerp(b.x, seat.x, seat.w);
      const rz = lerp(b.z, seat.z, seat.w);
      this.yaw = seat.w > 0.99 ? seat.h : this.yaw + wrap(seat.h - this.yaw) * ease(dt, 0.15);
      root.position.set(rx, lerp(this.ref, seat.y, seat.w), rz);
      const left = -(b.x - seat.mid.x) * Math.cos(seat.h) - (b.z - seat.mid.z) * Math.sin(seat.h);
      if (Math.abs(left) > 0.01) this.off = left > 0 ? 1 : -1;
    } else root.position.set(b.x + this.shift.x, this.ref, b.z + this.shift.z);
    // A rider leans with the bike, and sits level with the car on a slope.
    root.rotation.set(seat ? seat.pitch * seat.w : 0, Math.PI - this.yaw, seat ? seat.roll * seat.w : 0);

    // --- pelvis
    const mid = 0.3;
    const side = Math.cos(ph - mid * TAU) * amp;
    const swayM = 0.021 * g.sway * side * (1 - run * 0.5) + w.side;
    const hipYaw = -0.1 * amp * lerp(1, 1.3, run) * Math.cos(ph);
    const hipRoll = 0.052 * g.sway * Math.cos(ph - 0.24 * TAU) * amp + w.side * 1.3;
    const lean =
      0.028 * amp + 0.16 * run + clamp(this.accel * 0.045, -0.1, 0.12) + clamp(this.slope * 0.42, -0.1, 0.24) * Math.max(0.35, amp) + g.lean + w.lean + this.bend + (this.pose === "upstairs" ? 0.1 : 0);
    const bank = clamp((this.turn * this.speed) / 9.81, -0.3, 0.3) * 0.75;
    const breath = Math.sin(t * (1.5 + v * 0.6) + g.seed) * (0.008 + 0.006 * amp);
    // Leaning from the hips moves them back, or the figure would tip over.
    pz -= Math.sin(Math.max(0, w.lean)) * 0.2 + w.crouch * 0.22;
    px += swayM;
    let py = this.pelvisY + 0.035;
    if (seat) {
      py = seat.kind === "car" ? (hipY - root.position.y) / this.human.scale : lerp(py, 0.02, seat.w);
      px = lerp(px, 0, seat.w);
      pz = lerp(pz, 0, seat.w);
    }
    const pel = bones.pelvis;
    pel.position.set(px, py, pz);
    const pelLean = lean * 0.42 + 0.04 * amp;
    pel.rotation.set(seat ? lerp(pelLean, seat.kind === "car" ? -0.24 : 0.2, sits) : pelLean, hipYaw, hipRoll - bank * 0.5);

    // --- spine: shoulders turn against the hips
    const twist = 0.17 * amp * g.swing * lerp(1, 1.5, run) * Math.cos(ph) + w.twist;
    const spine = bones.spine;
    const chest = bones.chest;
    const up = seat ? lerp(lean * 0.58, seat.kind === "car" ? 0.1 : 0.3, sits) : lean * 0.58;
    spine.rotation.set(up * 0.5 + breath * 0.4, twist * 0.45 - hipYaw * 0.4, -hipRoll * 0.75 - bank * 0.2);
    chest.rotation.set(up * 0.5 + breath, twist * 0.55 - hipYaw * 0.2, -hipRoll * 0.5 - bank * 0.2);

    // --- head: looks where the eyes go and stays level
    const gazeYaw = -b.gy + w.headYaw;
    const gazePitch = -b.gp + w.headPitch;
    this.headYaw = lerp(this.headYaw, clamp(gazeYaw, -1.35, 1.35), ease(dt, 0.1));
    this.headPitch = lerp(this.headPitch, clamp(gazePitch, -0.75, 0.8), ease(dt, 0.1));
    const bodyPitch = pel.rotation.x + spine.rotation.x + chest.rotation.x;
    const bodyYaw = hipYaw + spine.rotation.y + chest.rotation.y;
    const bodyRoll = pel.rotation.z + spine.rotation.z + chest.rotation.z;
    const hy = this.headYaw - bodyYaw * 0.9;
    const hp = clamp(this.headPitch - bodyPitch * 0.92, -NECK_BACK, NECK_DOWN);
    bones.neck.rotation.set(hp * 0.4, hy * 0.42, -bodyRoll * 0.4);
    bones.head.rotation.set(hp * 0.6, hy * 0.58, -bodyRoll * 0.45);

    // --- legs
    for (let i = 0; i < 2; i++) this.leg(i as 0 | 1, seat);

    // --- arms
    for (let i = 0; i < 2; i++) this.arm(i as 0 | 1, dt, ph, run, amp, v, seat);

    root.updateMatrixWorld(true);
    // Eyes sit in front of the head joint.
    this.eye.set(0, 0.083, 0.088).applyMatrix4(bones.head.matrixWorld);
    this.eyeYaw = this.yaw - this.headYaw;
    // Bent low his head cannot come all the way up. The eyes do the rest, as far as they turn.
    const nod = bodyPitch + hp;
    this.eyePitch = -clamp(this.headPitch, nod - 0.35, nod + 0.35);
  }

  private leg(i: 0 | 1, seat: Mover["seat"]) {
    const { bones } = this.human;
    const f = this.feet[i];
    const m = f.side;
    const pel = bones.pelvis;
    const [thigh, shin, foot, toe] = i === 0 ? [bones.thighL, bones.shinL, bones.footL, bones.toeL] : [bones.thighR, bones.shinR, bones.footR, bones.toeR];
    const hip = v1.set(m * 0.09, -0.035, 0).applyQuaternion(pel.quaternion).add(pel.position);
    const target = v2;
    let pitch = f.pitch;
    let toeBend = f.toe;
    let yaw = -wrap(f.yaw - this.yaw);
    const pole = v3.set(Math.sin(yaw * 0.6) * 0.8 + m * this.wish.crouch * 0.5, 0, 1);
    if (seat?.kind === "car") {
      [pitch, yaw] = this.outOfCar(i, seat, target, pole);
      toeBend = 0;
    } else if (seat) {
      const a = seat.crank + (i === 0 ? 0 : Math.PI);
      // The ball of the foot is on the pedal, so the ankle is a little above and behind it.
      const p = 0.1 - 0.2 * Math.sin(a - 0.5);
      target.set(m * 0.125, PEDALS.y + PEDALS.r * Math.cos(a) + 0.085 + 0.1 * p, PEDALS.z + PEDALS.r * Math.sin(a) - 0.1);
      if (seat.w < 1) this.toLocal(...this.fromSaddle(seat, target).toArray(), target);
      // One foot stands on the ground while the other one passes over the low frame.
      const near = m === this.off;
      const on = near ? sm(0.4, 1, seat.w) : sm(0, 0.65, seat.w);
      pitch = lerp(pitch, p, on);
      yaw *= 1 - on;
      toeBend = 0;
      if (on < 1) {
        const from = this.toLocal(f.ax, f.ay, f.az, bx);
        if (near) target.lerp(from, 1 - on).y += 0.05 * Math.sin(Math.PI * on);
        else {
          // A curve from the ground to the pedal that leads over the frame half way.
          const via = this.toLocal(...this.fromSaddle(seat, by.set(0, STEP_THROUGH.y, STEP_THROUGH.z)).toArray(), by);
          via.multiplyScalar(2).addScaledVector(from, -0.5).addScaledVector(target, -0.5);
          target.multiplyScalar(on * on).addScaledVector(via, 2 * on * (1 - on)).addScaledVector(from, (1 - on) ** 2);
        }
      }
      const rest = m === this.prop.side ? this.rest : 0;
      if (rest > 0) {
        // On its toes, as far as the saddle is too high for a flat foot.
        const g = this.prop;
        for (g.pitch = 0; ; g.pitch += 0.07) {
          this.ankleFrom(g, Math.sin(g.yaw), -Math.cos(g.yaw), this.human.scale);
          this.toLocal(g.ax, g.ay, g.az, bx);
          if (g.pitch > 1.1 || bx.distanceTo(hip) < REACH * 0.985) break;
        }
        const up = 0.06 * Math.sin(Math.PI * rest);
        const s = sm(0, 1, rest);
        target.lerp(bx, s);
        target.y += up;
        pitch = lerp(pitch, g.pitch, s);
        toeBend = g.pitch * s;
        yaw = lerp(yaw, -wrap(g.yaw - this.yaw), s);
      }
    } else if (this.air > 0) {
      const go = this.away();
      const from = this.airFrom[i];
      target.copy(this.airFeet[i]);
      if (go < 1) target.lerp(this.toLocal(from.x, from.y, from.z, bx), 1 - go);
      pitch = lerp(this.airFromPitch[i], this.airPitch[i], go);
      pole.x += m * this.knees;
      yaw = -m * 0.08;
      toeBend = Math.max(0, pitch) * 0.5;
      if (this.air < 1) target.lerp(this.toLocal(f.ax, f.ay, f.az, bx), 1 - this.air);
    } else {
      this.toLocal(f.ax, f.ay, f.az, target);
      pole.x += m * (1.7 * this.aside() + (f.down ? 0 : 2 * f.out * hump(f.s, 0, 0.14, f.arc[2], Math.min(1, f.arc[2] + 0.3))));
    }
    twoBone(hip, target, THIGH, SHIN, pole, 1, q1, q2);
    thigh.quaternion.copy(q3.copy(pel.quaternion).invert()).multiply(q1);
    shin.quaternion.copy(q3.copy(q1).invert()).multiply(q2);
    const sole = q1.setFromAxisAngle(Y, yaw).multiply(q3.setFromAxisAngle(X, pitch));
    foot.quaternion.copy(q3.copy(q2).invert()).multiply(sole);
    // An ankle only bends so far.
    limit(foot.quaternion, 1.1);
    toe.quaternion.setFromAxisAngle(X, -Math.min(0.95, toeBend));
  }

  /** A leg on its way out of a car: from the pedals over the sill to the street, then one step back. Sets where the ankle is and where the knee points; returns how the foot is tipped and turned. */
  private outOfCar(i: 0 | 1, seat: Seat, ankle: THREE.Vector3, knee: THREE.Vector3): [pitch: number, yaw: number] {
    const f = this.feet[i];
    const step = FEET[i];
    const out = 1 - seat.w;
    const over = sm(step.over[0], step.over[1], out);
    const back = sm(step.back[0], step.back[1], out);
    this.fromSaddle(seat, ankle.set(f.side * 0.13, -0.27, 0.52));
    if (over > 0) {
      const to = this.fromCar(seat, step.left, 0, step.ahead, by);
      to.y = this.level(this.ground(to.x, to.z, this.ref)) + ANKLE_H * this.human.scale;
      const via = this.fromCar(seat, SILL.left, SILL.up, SILL.ahead, bx).multiplyScalar(2).addScaledVector(ankle, -0.5).addScaledVector(to, -0.5);
      ankle.multiplyScalar((1 - over) ** 2).addScaledVector(via, 2 * over * (1 - over)).addScaledVector(to, over * over);
    }
    if (back > 0) ankle.lerp(bx.set(f.ax, f.ay, f.az), back).y += 0.07 * Math.sin(Math.PI * back);
    this.toLocal(ankle.x, ankle.y, ankle.z, ankle);
    knee.set(f.side * 0.22, 1, 0.5).lerp(bx.set(f.side * 0.12, 0, 1), sm(0.1, 0.7, out));
    const yaw = seat.h - step.turned * over;
    return [lerp(-0.42, 0, over) + 0.3 * Math.sin(Math.PI * over), -wrap(yaw + wrap(f.yaw - yaw) * back - this.yaw)];
  }

  /** What a hand holds in and around a car: the wheel, the door, the edge of the seat. Returns how firmly. */
  private holdCar(i: 0 | 1, seat: Seat | null, h: Reach): number {
    const m = i === 0 ? 1 : -1;
    const door = this.door;
    const u = door?.u ?? 0;
    const out = seat ? 1 - seat.w : 1;
    let sum = 0;
    h.p.set(0, 0, 0);
    const hold = (w: number, p: () => THREE.Vector3) => {
      if (w <= 0) return;
      h.p.addScaledVector(p(), w);
      sum += w;
    };
    let wheel = 0;
    if (seat) {
      wheel = i === 0 ? 1 - sm(0, 0.06, u) : 1 - sm(0.2, 0.34, out);
      hold(wheel, () => {
        // On the rim at ten to two; they go round with it a little way.
        const at = m * 1.12 - clamp(seat.steer * 2.6, -0.8, 0.8);
        const up = Math.cos(at) * WHEEL.r;
        return this.fromSaddle(seat, v1.set(Math.sin(at) * WHEEL.r, WHEEL.y + up * Math.cos(WHEEL.tilt) - 0.015, WHEEL.z + up * Math.sin(WHEEL.tilt) - 0.075));
      });
      if (i === 0) hold(hump(out, 0.16, 0.28, 0.4, 0.52), () => this.fromCar(seat, SEAT_EDGE.left, SEAT_EDGE.up, SEAT_EDGE.ahead, v1));
    }
    if (door) {
      // The hand on the door's side leans on it. Outside the left one brings it round and the right one shuts it.
      if (i === 0) hold(hump(u, 0, 0.07, 0.19, 0.3), () => door.handle);
      else hold(hump(out, 0.3, 0.44, 0.58, 0.72), () => door.ledge);
      hold(i === 0 ? hump(u, 0.6, 0.72, 0.92, 1) * sm(0.25, 0.5, door.open) : hump(u, 0.72, 0.82, 0.93, 1) * (1 - sm(0.2, 0.55, door.open)), () => door.edge);
    }
    if (sum <= 0) return 0;
    this.toLocal(h.p.x / sum, h.p.y / sum, h.p.z / sum, h.p);
    h.pole.set(m * 0.8, -0.7, -0.4).lerp(v2.set(m * 0.7, -1, -0.1), wheel / sum);
    h.bend = -0.2;
    h.roll = 0;
    h.curl = lerp(0.6, 1, wheel / sum);
    h.palm = lerp(0.08, 0, wheel / sum);
    return Math.min(1, sum);
  }

  private arm(i: 0 | 1, dt: number, ph: number, run: number, amp: number, v: number, seat: Mover["seat"]) {
    const { bones } = this.human;
    const m = i === 0 ? 1 : -1;
    const [clav, arm, fore, hand, f1, f2, th] = i === 0 ? [bones.clavL, bones.armL, bones.foreL, bones.handL, bones.fingL1, bones.fingL2, bones.thumbL] : [bones.clavR, bones.armR, bones.foreR, bones.handR, bones.fingR1, bones.fingR2, bones.thumbR];
    const g = this.gait;
    const w = this.wish;
    // Opposite to the leg on the same side; the forearm trails a little.
    const swing = Math.cos(ph - 0.12) * m;
    const lag = Math.cos(ph - 0.75) * m;
    const reach = lerp(0.3 * g.swing * Math.min(1.15, 0.35 + v * 0.5), 0.72, run) * amp;
    const out = this.armOut[i];
    const base: Arm = {
      pitch: reach * swing - 0.05 * amp - 0.12 * run + 0.02 * Math.sin(this.t * 0.9 + m),
      out: 0.11 + 0.03 * run + 0.012 * Math.sin(this.t * 1.1 + m * 2),
      twist: lerp(0.12, 0.5, run),
      elbow: -lerp(0.2 + 0.2 * amp * g.swing * (0.5 - 0.5 * lag) + 0.06 * amp, 1.55 - 0.18 * lag, run * amp),
      curl: lerp(0.45, 0.85, run),
    };
    const over = i === 0 ? w.armL : w.armR;
    const a = ease(dt, 0.09);
    for (const key of ["pitch", "out", "twist", "elbow", "curl"] as const) {
      const want = over?.[key] ?? base[key];
      out[key] = lerp(out[key], want, a);
    }
    const mix = (key: keyof Arm) => lerp(base[key], out[key], w.w);
    clav.rotation.set(0, m * mix("pitch") * 0.1, m * Math.max(0, -mix("pitch") - 0.9) * 0.16);
    // The arm hangs from gravity, not from a leaning back.
    const hang = clamp(w.lean + this.bend, 0, 1.4) * (1 - w.w) * 0.9;
    arm.rotation.set(mix("pitch") - hang, m * -mix("twist"), m * mix("out"));
    fore.rotation.set(mix("elbow"), 0, 0);
    hand.rotation.set(-0.05, 0, m * -0.06);
    let curl = mix("curl");

    const h = this.hands[i];
    let weight = h.w;
    if (seat?.kind === "car" || this.door) weight = h.w = this.holdCar(i, seat, h);
    const bike = this.bike ?? (seat?.kind === "bike" ? seat : null);
    if (bike) {
      // Beside it one hand stays on the grip next to him, and the other one goes to the saddle.
      const far = this.bike !== null && m !== this.bike.side ? 1 - (seat?.w ?? 0) : 0;
      grip(m, bike.steer, v1).lerp(v2.set(m * -0.03, 0.05, 0.1), far);
      this.toLocal(...this.fromSaddle(bike, v1).toArray(), h.p);
      h.pole.set(m * 0.8, -0.7, -0.3).lerp(v2.set(m * 0.5, -0.2, -1), far);
      h.bend = lerp(-0.2, -0.6, far);
      h.roll = 0;
      h.curl = lerp(1, 0.3, far);
      h.palm = 0;
      // He takes hold of it first, and lets go of it last.
      weight = h.w = Math.max(sm(0, 0.35, seat?.w ?? 0), this.hold);
    }
    if (weight > 0.001) {
      curl = lerp(curl, h.curl, weight);
      const pel = bones.pelvis;
      // Shoulder position and the chest's orientation, down the chain.
      q3.copy(pel.quaternion);
      const s = v1.copy(bones.spine.position).applyQuaternion(q3).add(pel.position);
      q3.multiply(q1.setFromEuler(bones.spine.rotation));
      s.add(v2.copy(bones.chest.position).applyQuaternion(q3));
      q3.multiply(q1.setFromEuler(bones.chest.rotation));
      s.add(v2.copy(clav.position).applyQuaternion(q3));
      q3.multiply(q1.setFromEuler(clav.rotation));
      s.add(v2.copy(arm.position).applyQuaternion(q3));
      const chestQ = e2.copy(q3).invert();
      v3.copy(h.pole).negate();
      v2.copy(h.p);
      if (h.palm > 0) v2.add(by.subVectors(s, h.p).setLength(h.palm));
      twoBone(s, v2, UPPER_ARM, FOREARM, v3, -1, q1, q2);
      const armQ = q4.copy(chestQ).multiply(q1);
      const foreQ = q5.copy(q1).invert().multiply(q2);
      arm.quaternion.setFromEuler(arm.rotation).slerp(armQ, weight);
      fore.quaternion.setFromEuler(fore.rotation).slerp(foreQ, weight);
      hand.quaternion.setFromEuler(e1.set(lerp(-0.05, h.bend, weight), m * h.roll * weight, 0));
    }
    f1.rotation.set(0, 0, -m * curl * 0.95);
    f2.rotation.set(0, 0, -m * curl * 1.15);
    th.rotation.set(-0.25 + curl * 0.15, 0, -m * curl * 0.45);
  }
}

const q6 = new THREE.Quaternion();
const q4 = new THREE.Quaternion();
const q5 = new THREE.Quaternion();
const e2 = new THREE.Quaternion();

function newReach(side: 1 | -1): Reach {
  return { p: new THREE.Vector3(side * 0.2, 1, 0.2), w: 0, pole: new THREE.Vector3(side * 0.5, -0.7, -0.6), roll: 0, bend: 0, curl: 0.3, palm: 0 };
}

function limit(q: THREE.Quaternion, max: number) {
  const a = 2 * Math.acos(clamp(Math.abs(q.w), 0, 1));
  if (a > max) q.slerp(q3.identity(), 1 - max / a);
}

const dir = new THREE.Vector3();
const hintV = new THREE.Vector3();
const joint = new THREE.Vector3();

/**
 * Two bones that both hang along -y, from `from` towards `to`, bending so that the
 * joint points to `hint` (sign +1, a knee) or away from it (sign -1, an elbow).
 * Writes the orientation of both bones in the parent's space of `from`.
 */
export function twoBone(from: THREE.Vector3, to: THREE.Vector3, a: number, b: number, hint: THREE.Vector3, sign: 1 | -1, outA: THREE.Quaternion, outB: THREE.Quaternion) {
  dir.subVectors(to, from);
  const d = clamp(dir.length(), Math.abs(a - b) + 0.01, (a + b) * 0.9995);
  dir.normalize();
  hintV.copy(hint).addScaledVector(dir, -hint.dot(dir));
  if (hintV.lengthSq() < 1e-6) hintV.set(0, 0, 1).addScaledVector(dir, -dir.z);
  hintV.normalize();
  const cos = clamp((a * a + d * d - b * b) / (2 * a * d), -1, 1);
  const sin = Math.sqrt(1 - cos * cos) * sign;
  joint.copy(from).addScaledVector(dir, a * cos).addScaledVector(hintV, a * sin);
  // Hinge axis: up × forward.
  bx.crossVectors(dir, hintV).negate().normalize();
  by.subVectors(from, joint).normalize();
  bz.crossVectors(bx, by);
  outA.setFromRotationMatrix(m1.makeBasis(bx, by, bz));
  by.copy(from).addScaledVector(dir, d).sub(joint).negate().normalize();
  bz.crossVectors(bx, by);
  outB.setFromRotationMatrix(m1.makeBasis(bx, by, bz));
}

export const REST = JOINTS;
