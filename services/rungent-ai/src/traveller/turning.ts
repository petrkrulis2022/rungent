/**
 * Turning a car round in the road, the way it is done where one sweep is not
 * enough: forwards on full lock, back on the other lock, and forwards again.
 * The whole manoeuvre is worked out beforehand, so nobody starts one that
 * cannot be finished.
 */
import { angleDelta, dist2, forward, lerp, type Vec2 } from "./geo.js";

/** Where a car stands and which way it points. */
export interface CarPose extends Vec2 {
  heading: number;
}

/** The car rolls one way with the wheels hard over, and stands still again. */
export interface Sweep {
  /** 1 = forwards, -1 = backwards */
  dir: 1 | -1;
  /** 1 = wheels to the right, -1 = to the left */
  steer: 1 | -1;
  /** where the car is every STEP metres, the start not included */
  poses: CarPose[];
}

const STEP = 0.1;
/** From the middle of the car to its rear axle. That is what goes round a point when the wheels are hard over ... */
const AXLE = 1.2;
/** ... at this distance: a small car needs some ten metres from kerb to kerb. */
const LOCK = 3.9;
const TURN = STEP / LOCK;
/** Shorter than this, a sweep is not worth changing gear for. */
const LEAST_M = 0.4;
/** The last bit is best driven forwards: that leads into the lane, and he sees where he goes. */
const LAST_BIT = 0.9;

export const lengthOf = (s: Sweep) => s.poses.length * STEP;

/** What it takes: rolling at walking pace, and stopping to turn the wheels between two sweeps. */
export const secondsOf = (sweeps: readonly Sweep[]) => sweeps.reduce((sum, s) => sum + 2 + lengthOf(s) / 1.2, 0);

/** Ten centimetres on. The car turns to one side, right (1) or left (-1), whether it rolls forwards or backwards. */
function roll(p: CarPose, dir: 1 | -1, side: 1 | -1): CarPose {
  const f = forward(p.heading);
  const way = forward(p.heading + (side * TURN) / 2);
  const heading = p.heading + side * TURN;
  const g = forward(heading);
  return { x: p.x - f.x * AXLE + way.x * dir * STEP + g.x * AXLE, z: p.z - f.z * AXLE + way.z * dir * STEP + g.z * AXLE, heading };
}

/**
 * The sweeps that turn a car from where it stands to the heading `to`: over the
 * side where there is room, out of the right-hand lane that is the left. `free`
 * says whether it could stand at a place. Null when the street is too narrow to
 * do it in `most` sweeps.
 */
export function turnInRoad(from: CarPose, to: number, free: (p: CarPose) => boolean, most = 5): Sweep[] | null {
  let best: Sweep[] | null = null;
  let least = Infinity;
  for (const side of [-1, 1] as const)
    for (const first of [1, -1] as const)
      for (const keep of [LAST_BIT, 0]) {
        const sweeps: Sweep[] = [];
        let p = from;
        let left = side * angleDelta(from.heading, to);
        if (left <= 0) left += 2 * Math.PI;
        let dir: 1 | -1 = first;
        for (let stuck = 0; left > TURN && stuck < 2 && sweeps.length < most && secondsOf(sweeps) < least; dir = dir === 1 ? -1 : 1) {
          const poses: CarPose[] = [];
          let q = p;
          for (let rest = left; rest > Math.max(TURN, dir < 0 ? keep : 0); rest -= TURN) {
            const next = roll(q, dir, side);
            if (!free(next)) break;
            poses.push(next);
            q = next;
          }
          if (poses.length * STEP < LEAST_M && poses.length * TURN < left - TURN) {
            stuck++;
            continue;
          }
          stuck = 0;
          sweeps.push({ dir, steer: dir === side ? 1 : -1, poses });
          p = q;
          left -= poses.length * TURN;
        }
        const cost = secondsOf(sweeps) + (sweeps[sweeps.length - 1]?.dir === -1 ? 4 : 0);
        if (left <= TURN && cost < least) [best, least] = [sweeps, cost];
      }
  return best;
}

/** The patch of road the middle of the car stays in while it turns. */
export function patchOf(from: CarPose, sweeps: readonly Sweep[]): Vec2 & { r: number } {
  const all = [from, ...sweeps.flatMap((s) => s.poses)];
  const mid = (v: number[]) => (Math.min(...v) + Math.max(...v)) / 2;
  const c = { x: mid(all.map((p) => p.x)), z: mid(all.map((p) => p.z)) };
  return { ...c, r: Math.max(...all.map((p) => dist2(p, c))) };
}

/** Where the car is after so many metres of a sweep that began at `from`. Further than its end it rolls straight on. */
export function rolled(from: CarPose, s: Sweep, metres: number): CarPose {
  const n = s.poses.length;
  const i = Math.floor(metres / STEP);
  if (i >= n) {
    const end = s.poses[n - 1] ?? from;
    const f = forward(end.heading);
    const over = (metres - n * STEP) * s.dir;
    return { x: end.x + f.x * over, z: end.z + f.z * over, heading: end.heading };
  }
  const a = i > 0 ? s.poses[i - 1] : from;
  const b = s.poses[i];
  const k = metres / STEP - i;
  return { x: lerp(a.x, b.x, k), z: lerp(a.z, b.z, k), heading: a.heading + angleDelta(a.heading, b.heading) * k };
}
