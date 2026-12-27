/**
 * The cameras: over his shoulder, out of his own eyes, from the side, from above.
 *
 * The one behind him is held on a soft arm: it swings after him when he turns,
 * comes closer when a wall gets between them, and never sinks into the ground.
 */
import * as THREE from "three";
import type { WireMe } from "@rundown/traveller";
import type { Mover } from "./motion";

export type View = "behind" | "eyes" | "side" | "drone";

export interface RigWorld {
  sight(ax: number, ay: number, az: number, bx: number, by: number, bz: number): number;
  ground(x: number, z: number, near: number): number;
  /** How far from a towards b the bridge reaches that a stands on: 0..1, and 1 where there is no bridge. */
  deck(ax: number, ay: number, az: number, bx: number, bz: number): number;
}

interface Arm {
  /** metres from him, and how that stretches with the wheel */
  far: number;
  /** radians above the horizon */
  up: number;
  /** what it looks at: height on him, and how far ahead of him */
  height: number;
  ahead: number;
  /** a little to one side, so he does not hide where he is going */
  aside: number;
  fov: number;
  /** seconds to swing round after him */
  lag: number;
}

const ARMS: Record<Exclude<View, "eyes">, Arm> = {
  behind: { far: 3.95, up: 0.17, height: 1.22, ahead: 1.6, aside: 0.36, fov: 58, lag: 0.55 },
  side: { far: 4.1, up: 0.08, height: 1.02, ahead: 0, aside: 0, fov: 46, lag: 0.4 },
  drone: { far: 52, up: 0.95, height: 0, ahead: 6, aside: 0, fov: 46, lag: 2.6 },
};

/** Moves that take his whole body up or down. */
const MOVED: ReadonlySet<WireMe["pose"]> = new Set<WireMe["pose"]>(["vault", "climb", "jump", "duck", "stumble"]);

const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
const ease = (dt: number, tau: number) => 1 - Math.exp(-dt / tau);
const lerp = (a: number, b: number, k: number) => a + (b - a) * k;
const clamp01 = (v: number) => Math.min(1, Math.max(0.1, v));
const smooth = (a: number, b: number, v: number) => {
  const t = Math.min(1, Math.max(0, (v - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

export class Rig {
  readonly cam = new THREE.PerspectiveCamera(58, 1, 0.1, 6000);
  /** what the visitor has added by dragging and scrolling */
  readonly orbit = { yaw: 0, up: 0, zoom: 1 };
  private yaw = NaN;
  private free = 1;
  private y = NaN;
  private side = Math.PI / 2;
  private sideCheck = 0;
  /** radians the camera is held higher to look over a parapet */
  private over = 0;
  private overTo = 0;
  /** 0..1: it follows him under the boards of a scaffold, and for how many metres still */
  private low = 0;
  private lowFor = 0;
  /** radians the camera has stepped aside because a wall stands right behind him */
  private dodge = 0;
  private dodgeTo = 0;
  private dodgeCheck = 0;
  private raise = 0;
  private bob = 0;
  private look = { yaw: NaN, pitch: 0 };
  private last: View | null = null;
  private far = 0;
  /** How high on him it looks, how wide, and how much further back it stays from a car: he drops into the seat, the camera must not. */
  private height = NaN;
  private wide = NaN;
  private ride = NaN;
  private readonly focus = new THREE.Vector3();
  private readonly aim = new THREE.Vector3();

  resetOrbit() {
    this.orbit.yaw = 0;
    this.orbit.up = 0;
    this.orbit.zoom = 1;
  }

  update(view: View, dt: number, me: WireMe, mover: Mover, world: RigWorld) {
    if (view !== this.last) {
      this.last = view;
      this.free = 1;
      this.far = 0;
      this.dodge = this.dodgeTo = 0;
      this.look.yaw = NaN;
      this.height = this.wide = this.ride = NaN;
    }
    if (view === "eyes") return this.eyes(dt, me, mover);
    const arm = ARMS[view];
    const jump = Number.isNaN(this.yaw) || Math.abs(this.focus.x - me.x) + Math.abs(this.focus.z - me.z) > 12;
    // Stairs and kerbs reach the camera as one smooth slope. Over a wall and under a scaffold it goes with him.
    const y = MOVED.has(me.pose) && !mover.seat ? mover.human.root.position.y + mover.lifted : me.y;
    this.y = jump || Number.isNaN(this.y) ? me.y : lerp(this.y, y, ease(dt, 0.16));
    this.yaw = jump ? me.h : this.yaw + wrap(me.h - this.yaw) * ease(dt, arm.lag);
    // It comes up again when it is through itself, not when he is.
    if (jump) this.lowFor = 0;
    else if (me.pose === "duck") this.lowFor = this.far + 0.6;
    else this.lowFor = Math.max(0, this.lowFor - Math.hypot(me.x - this.focus.x, me.z - this.focus.z));
    this.low = jump ? 0 : lerp(this.low, view === "behind" && this.lowFor > 0 ? 1 : 0, ease(dt, 0.3));

    let swing = 0;
    if (view === "side") {
      // On whichever side of the street there is room.
      this.sideCheck -= dt;
      if (this.sideCheck <= 0 || jump) {
        this.sideCheck = 0.7;
        const to = (s: number) => [me.x - Math.sin(this.yaw + s) * 4.6, me.z + Math.cos(this.yaw + s) * 4.6] as const;
        const deck = (s: number) => world.deck(me.x, me.y, me.z, ...to(s));
        const room = (s: number) => Math.min(deck(s), world.sight(me.x, me.y + 1.2, me.z, to(s)[0], me.y + 1.3, to(s)[1]));
        const now = room(this.side);
        const other = room(-this.side);
        if (other > now + 0.25) {
          this.side = -this.side;
          this.dodge = this.dodgeTo = 0;
          this.dodgeCheck = 0;
        }
        // Out over the water on both sides: look at him over the parapet, not at its stones.
        this.overTo = deck(this.side) < 1 ? 0.34 : 0;
        if (jump) this.over = this.overTo;
      }
      swing = this.side;
    } else this.overTo = 0;
    this.over = lerp(this.over, this.overTo, ease(dt, 0.4));
    const ride = me.mode === "car" ? 1.75 : me.mode === "bike" ? 1.3 : 1;
    this.ride = jump || Number.isNaN(this.ride) ? ride : lerp(this.ride, ride, ease(dt, 0.45));
    const wanted = arm.far * this.orbit.zoom * (view === "drone" ? 1 : this.ride);
    this.far = this.far ? lerp(this.far, wanted, ease(dt, 0.25)) : wanted;
    const up = Math.max(-0.25, Math.min(1.5, arm.up + this.over - 0.22 * this.low + this.orbit.up));
    const height = me.mode === "car" ? 1.1 : arm.height - 0.3 * this.low;
    this.height = jump || Number.isNaN(this.height) ? height : lerp(this.height, height, ease(dt, 0.35));
    this.focus.set(me.x, this.y + this.height, me.z);
    // Seen from the side or from the front he belongs in the middle.
    const turned = Math.abs(wrap(this.orbit.yaw));
    const aside = arm.aside * Math.min(1, this.orbit.zoom) * (1 - smooth(0.4, 1.1, turned));
    const from = (yaw: number) => {
      const fx = Math.sin(yaw);
      const fz = -Math.cos(yaw);
      return { x: -fx * Math.cos(up) - fz * (aside / this.far), y: Math.sin(up), z: -fz * Math.cos(up) + fx * (aside / this.far) };
    };
    /** metres the camera can go back in this direction */
    const room = (c: { x: number; y: number; z: number }) => {
      const reach = this.far + 0.4;
      const f = this.focus;
      return world.sight(f.x, f.y, f.z, f.x + c.x * reach, f.y + c.y * reach, f.z + c.z * reach) * reach;
    };
    if (view !== "drone") {
      // Round a corner the wall may be right behind him, and an alley has no room beside him. Whoever films steps aside then, not into the wall.
      this.dodgeCheck -= dt;
      if (this.dodgeCheck <= 0 || jump) {
        this.dodgeCheck = 0.18;
        const base = this.yaw + swing + this.orbit.yaw;
        const wall = room(from(base));
        if (wall > (this.dodgeTo ? 3 : 2.1)) this.dodgeTo = 0;
        else {
          let best = -Infinity;
          for (const a of [0, 0.45, -0.45, 0.9, -0.9, 1.35, -1.35]) {
            const score = Math.min(room(from(base + a)), 3) - Math.abs(a) * 0.75 - Math.abs(a - this.dodgeTo) * 0.35;
            if (score <= best) continue;
            best = score;
            this.dodgeTo = a;
          }
        }
        if (jump) this.dodge = this.dodgeTo;
      }
      this.dodge = lerp(this.dodge, this.dodgeTo, ease(dt, 0.32));
    }
    const yaw = this.yaw + swing + this.orbit.yaw + this.dodge;
    const fx = Math.sin(yaw);
    const fz = -Math.cos(yaw);
    const { x: cx, y: cy, z: cz } = from(yaw);
    let d = this.far;
    if (view !== "drone") {
      const wall = room({ x: cx, y: cy, z: cz });
      const k = wall < d + 0.39 ? clamp01((wall - 0.4) / d) : 1;
      this.free = jump ? k : lerp(this.free, k, ease(dt, k < this.free ? 0.05 : 0.6));
      // However fast he turns: never on the other side of the plaster.
      d = Math.max(0.35, Math.min(d * this.free, wall - 0.16));
    }
    const cam = this.cam;
    cam.position.set(this.focus.x + cx * d, this.focus.y + cy * d, this.focus.z + cz * d);
    // No room to step back: hold the camera up and look down over his shoulder, rather than into his jacket.
    let raise = view === "drone" ? 0 : Math.max(0, 1.7 - d) * 0.85;
    if (raise && world.sight(this.focus.x, this.focus.y, this.focus.z, cam.position.x, cam.position.y + raise + 0.2, cam.position.z) < 0.99) raise = 0;
    this.raise = jump ? raise : lerp(this.raise, raise, ease(dt, 0.14));
    cam.position.y += this.raise;
    const floor = world.ground(cam.position.x, cam.position.z, me.y) + 0.32;
    if (cam.position.y < floor) cam.position.y = floor;
    const ahead = arm.ahead * Math.cos(Math.min(1.4, turned));
    this.aim.set(this.focus.x + fx * ahead, this.focus.y + (view === "behind" ? 0.06 : 0), this.focus.z + fz * ahead);
    cam.up.set(0, 1, 0);
    cam.lookAt(this.aim);
    const wide = view === "behind" && me.mode === "car" ? 62 : arm.fov;
    this.wide = jump || Number.isNaN(this.wide) ? wide : lerp(this.wide, wide, ease(dt, 0.5));
    this.lens(this.wide, 0.1);
  }

  /** What he sees. The head steadies the picture, as ours does: only a trace of each step is left. */
  private eyes(dt: number, me: WireMe, mover: Mover) {
    const first = Number.isNaN(this.look.yaw) || Math.abs(this.focus.x - me.x) + Math.abs(this.focus.z - me.z) > 12;
    this.focus.set(me.x, me.y, me.z);
    this.yaw = me.h;
    const lift = mover.eye.y - me.y;
    this.bob = first ? lift : lerp(this.bob, lift, ease(dt, 0.09));
    this.look.yaw = first ? mover.eyeYaw : this.look.yaw + wrap(mover.eyeYaw - this.look.yaw) * ease(dt, 0.13);
    this.look.pitch = first ? mover.eyePitch : lerp(this.look.pitch, mover.eyePitch, ease(dt, 0.16));
    const cam = this.cam;
    cam.position.set(mover.eye.x, me.y + this.bob, mover.eye.z);
    // The visitor may look round too, as far as a neck allows.
    const yaw = this.look.yaw + Math.max(-1.7, Math.min(1.7, this.orbit.yaw));
    const pitch = this.look.pitch - 0.05 - Math.max(-0.9, Math.min(0.9, this.orbit.up));
    cam.up.set(0, 1, 0);
    cam.lookAt(cam.position.x + Math.sin(yaw) * Math.cos(pitch), cam.position.y + Math.sin(pitch), cam.position.z - Math.cos(yaw) * Math.cos(pitch));
    this.lens(66 * Math.max(0.35, Math.min(1.15, this.orbit.zoom)), 0.07);
  }

  private lens(fov: number, near: number) {
    // On a tall phone screen the same angle has to fit across, not up.
    const tall = this.cam.aspect < 1 ? Math.min(1.35, 1 / Math.sqrt(this.cam.aspect)) : 1;
    const f = Math.min(80, fov * tall); // wider than this Google's map cannot follow
    if (Math.abs(this.cam.fov - f) > 0.01 || this.cam.near !== near) {
      this.cam.fov = f;
      this.cam.near = near;
      this.cam.updateProjectionMatrix();
    }
  }
}
