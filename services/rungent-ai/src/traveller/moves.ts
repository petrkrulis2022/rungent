/**
 * What a body can do about something in its way, and how hard that really is.
 *
 * Two versions of the truth live here on purpose. `trueChance` is the physics:
 * what this body can do. The traveller never reads it; it only has beliefs
 * (memory.ts) that start out too confident and are corrected by trying.
 */
import { clamp, forward, rightOf, type Vec2 } from "./geo.js";
import type { OutfitId } from "./traveller.js";

export type MoveId = "step_over" | "vault" | "climb" | "jump" | "duck" | "squeeze" | "push_through" | "wade";

/** What the body is visibly doing. The renderer has an animation for each. */
export type Pose =
  | "stand"
  | "walk"
  | "run"
  | "upstairs"
  | "downstairs"
  | "step_over"
  | "vault"
  | "climb"
  | "jump"
  | "duck"
  | "squeeze"
  | "push_through"
  | "wade"
  | "stumble"
  | "think"
  | "look_around"
  | "phone"
  | "talk"
  | "wave"
  | "pick_up"
  | "hand_over"
  | "eat"
  | "rest"
  | "change"
  | "enter_car"
  | "drive"
  | "exit_car"
  | "mount"
  | "ride"
  | "push_bike"
  | "dismount";

const rise = (a: number, b: number, v: number) => {
  const t = clamp((v - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};

/**
 * Getting out of a car, `u` from 0 to 1: the door opens, he climbs out and steps
 * back, and he shuts it. Getting in is the same backwards. The body and the door
 * both go by this.
 */
export const carDoor = (u: number): number => rise(0.07, 0.22, u) - rise(0.7, 0.95, u);
export const carExit = (u: number): number => clamp((u - 0.2) / 0.55, 0, 1);
/** Where he stands beside a car, metres from its middle. Further ahead the door would hit him. */
export const BESIDE_CAR = { left: 1.32, ahead: -0.38 };

export interface MoveSpec {
  id: MoveId;
  /** "Vault over it" */
  label: string;
  /** Half of all attempts fail at this difficulty, for this body when fresh. */
  trueLimit: number;
  trueSlope: number;
  /** What an untrained traveller assumes. */
  assumedLimit: number;
  assumedSlope: number;
  /** seconds, given difficulty in metres */
  seconds(difficulty: number, lengthM: number): number;
  /** energy points spent (of 100) */
  effort(difficulty: number): number;
  /** How it looks to people around: 0 normal, 1 frowned upon. */
  rude: number;
  /** How pleasant it is, -1..1. */
  joy?: number;
  /** How bad it is when it goes wrong: 1 is a real fall (the default), less is a stumble. */
  harm?: number;
  /** When it goes wrong, this part of it is done (0.42 if not given): his foot is at the chain, he is pulling himself up, or right at the edge he bumps his head on. A jump ends in the water. */
  failsAt?: number;
  /** Seconds he stands in front of it before he sets off. */
  readyS?: number;
  /** Metres a second as he comes to it, and as he walks on behind it. Nobody stops dead in front of a chain. */
  inV: number;
  outV: number;
}

/** Every move ends this far behind the thing, metres. */
export const BEYOND_M = 0.9;
/** The top of a wall sticks out this far. */
export const LIP_M = 0.05;

/** From a to b while t runs from 0 to 1, setting out at slope m0 and arriving at slope m1: where two movements meet nothing jerks. */
export function glide(a: number, b: number, m0: number, m1: number, t: number): number {
  const q = clamp(t, 0, 1);
  const r = 1 - q;
  // A slope beyond three times the way would send him back and forth.
  const most = 2.8 * Math.abs(b - a);
  return a * r * r * (1 + 2 * q) + b * q * q * (1 + 2 * r) + clamp(m0, -most, most) * q * r * r - clamp(m1, -most, most) * q * q * r;
}

/** Which parts of the time he runs up, is in the air or on top, and walks on. */
export const FLIGHT = { jump: [0.32, 0.7], vault: [0.26, 0.72] } as const;
/** When a jump is too short he comes down this far before the edge. */
const SHORT_M = 0.6;

/**
 * Where his body is on the way over, under or through something: metres past the
 * middle of it, for `u` from 0 to 1. He sets out at `from`; `half` is half its
 * depth. It is one movement, but not an even one: he runs up to a ditch, flies
 * over it and walks on. `inM` and `outM` are the metres he would make in the
 * whole time at the speed he comes with and at the speed he walks on with.
 * A jump that is too `short` looks the same until he comes down in the water.
 */
export function bodyAt(move: MoveId, u: number, from: number, half: number, inM: number, outM: number, short = false): number {
  const to = half + BEYOND_M;
  if (move === "jump" || move === "vault") {
    const [t0, t1] = FLIGHT[move];
    // Off at the very edge of a ditch, but an arm's length before a wall.
    const off = Math.max(from, -half - (move === "jump" ? 0.12 : 0.46));
    const down = half + (move === "vault" ? 0.54 : short ? -Math.min(SHORT_M, half) : 0.3);
    const v = (down - off) / (t1 - t0);
    if (u < t0) return glide(from, off, t0 * inM, t0 * v, u / t0);
    if (u < t1) return off + (u - t0) * v;
    return glide(down, to, (1 - t1) * v, (1 - t1) * outM, (u - t1) / (1 - t1));
  }
  if (move !== "climb") return glide(from, to, inM, outM, u);
  // A step up to it, hands on the edge, up close to it, onto the top, down on the other side.
  const face = half + LIP_M;
  let a = glide(from, -face - 0.44, 0.09 * inM, 0, u / 0.09);
  for (const [until, u0, u1] of [
    [-face - 0.3, 0.1, 0.16],
    [-face - 0.2, 0.3, 0.44],
    [0.02, 0.5, 0.61],
    [face + 0.47, 0.66, 0.79],
  ])
    a += (until - a) * rise(u0, u1, u);
  return u < 0.86 ? a : glide(a, to, 0, 0.14 * outM, (u - 0.86) / 0.14);
}

/** How far above the street he is meanwhile, metres, over something `height` high. */
export function bodyUp(move: MoveId, u: number, height: number): number {
  if (move === "climb") return height * rise(0.2, 0.5, u) * (1 - rise(0.68, 0.79, u));
  if (move === "vault") return height * 0.55 * rise(0.24, 0.44, u) * (1 - rise(0.52, 0.72, u));
  if (move !== "jump") return 0;
  const fly = clamp((u - FLIGHT.jump[0]) / (FLIGHT.jump[1] - FLIGHT.jump[0]), 0, 1);
  return 1.2 * fly * (1 - fly);
}

/**
 * Difficulty is one number in metres per move: height for getting over things,
 * distance for jumping, missing headroom for ducking, missing width for squeezing.
 */
export const MOVES: Record<MoveId, MoveSpec> = {
  step_over: { id: "step_over", label: "Step over it", trueLimit: 0.62, trueSlope: 0.05, assumedLimit: 0.75, assumedSlope: 0.12, seconds: () => 1.75, effort: () => 0.1, rude: 0, harm: 0.3, failsAt: 0.26, inV: 1.05, outV: 1.1 },
  vault: { id: "vault", label: "Vault over it", trueLimit: 1.12, trueSlope: 0.07, assumedLimit: 1.55, assumedSlope: 0.22, seconds: () => 1.5, effort: (h) => 1 + h, rude: 0.15, failsAt: 0.3, inV: 1.05, outV: 0.9 },
  climb: { id: "climb", label: "Climb over it", trueLimit: 2.35, trueSlope: 0.14, assumedLimit: 2.75, assumedSlope: 0.3, seconds: (h) => 2.6 + 2.3 * h, effort: (h) => 2 + 2.4 * h, rude: 0.55, failsAt: 0.3, inV: 0.45, outV: 0.35 },
  jump: { id: "jump", label: "Jump across", trueLimit: 2.1, trueSlope: 0.16, assumedLimit: 2.7, assumedSlope: 0.4, seconds: () => 1.3, effort: () => 1.2, rude: 0, failsAt: FLIGHT.jump[1], inV: 1.15, outV: 1.3 },
  duck: { id: "duck", label: "Duck under it", trueLimit: 0.95, trueSlope: 0.06, assumedLimit: 1.05, assumedSlope: 0.15, seconds: (_d, l) => 1 + l / 0.7, effort: () => 0.8, rude: 0, failsAt: 0.2, inV: 0.5, outV: 0.7 },
  squeeze: { id: "squeeze", label: "Squeeze past", trueLimit: 0.26, trueSlope: 0.03, assumedLimit: 0.36, assumedSlope: 0.08, seconds: (_d, l) => 1.2 + l / 0.6, effort: () => 0.5, rude: 0.05, failsAt: 0.12, readyS: 0.6, inV: 0, outV: 0.35 },
  push_through: { id: "push_through", label: "Say excuse me and go through", trueLimit: 1.5, trueSlope: 0.3, assumedLimit: 1.6, assumedSlope: 0.4, seconds: (_d, l) => 2 + l / 0.55, effort: () => 0.6, rude: 0.2, inV: 0.6, outV: 0.7 },
  wade: { id: "wade", label: "Walk straight through it", trueLimit: 9, trueSlope: 0.5, assumedLimit: 8, assumedSlope: 0.8, seconds: (_d, l) => 1 + l / 0.9, effort: () => 0.4, rude: 0, joy: -0.12, inV: 0.9, outV: 1.1 },
};

/** Difficulty put back into the size a person would name: "a gap of 0.34 m". */
export function inWords(move: MoveId, difficulty: number): { doing: string; size: string; further: "up to" | "down to" } {
  const m = (v: number, digits = 2) => `${Math.max(0, v).toFixed(digits)} m`;
  switch (move) {
    case "step_over":
      return { doing: "step over something", size: `${m(difficulty)} high`, further: "up to" };
    case "vault":
      return { doing: "vault over something", size: `${m(difficulty)} high`, further: "up to" };
    case "climb":
      return { doing: "climb over something", size: `${m(difficulty)} high`, further: "up to" };
    case "jump":
      return { doing: "jump across", size: m(difficulty), further: "up to" };
    case "duck":
      return { doing: "duck under something", size: `${m(1.8 - difficulty)} above the ground`, further: "down to" };
    case "squeeze":
      return { doing: "squeeze through a gap of", size: m(0.6 - difficulty), further: "down to" };
    case "push_through":
      return { doing: "get through a crowd", size: `${m(difficulty * 7, 0)} deep`, further: "up to" };
    case "wade":
      return { doing: "walk through water", size: `${m(difficulty)} across`, further: "up to" };
  }
}

/** A delivery box on his back does not bend: the least headroom and the narrowest gap he gets through with it. */
const BOX = { under: 1.15, gap: 0.62 };

/** Can he do this in these clothes at all? */
export function fitsIn(outfit: OutfitId, move: MoveId, o: Pick<Obstacle, "under" | "gap">): boolean {
  if (outfit !== "courier") return true;
  if (move === "duck") return (o.under ?? Infinity) >= BOX.under;
  return move !== "squeeze" || (o.gap ?? Infinity) >= BOX.gap;
}

const logistic = (x: number) => 1 / (1 + Math.exp(-clamp(x, -30, 30)));

/** The body's real chance of managing it. Tired legs lower every limit a little. */
export function trueChance(move: MoveId, difficulty: number, fatigue: number): number {
  const m = MOVES[move];
  return logistic((m.trueLimit * (1 - 0.14 * fatigue) - difficulty) / m.trueSlope);
}

export type ObstacleKind = "low_wall" | "high_wall" | "locked_gate" | "roadworks" | "scaffold" | "crowd" | "van" | "puddle" | "chain";

export interface Obstacle {
  id: string;
  kind: ObstacleKind;
  x: number;
  y: number;
  z: number;
  /** Direction of travel through it, radians from north. */
  heading: number;
  /** Across the path, metres. */
  width: number;
  /** Along the path, metres. */
  depth: number;
  height: number;
  /** Headroom underneath, when you can go under. */
  under?: number;
  /** Free width beside it, when you can go past. */
  gap?: number;
  /** Where the middle of that gap is, metres to the right (+) or left (-) of the obstacle's own middle. */
  gapAt?: number;
  edgeKey: string;
  source: "user" | "world";
  /** Simulation time after which it is gone. */
  until: number;
}

/**
 * The part of a→b (0..1) that lies on the ground this thing covers, or null.
 * One footprint for every question about it: does my path hit it, does this
 * street still get through, am I past it.
 */
export function covered(o: Pick<Obstacle, "x" | "z" | "heading" | "width" | "depth">, a: Vec2, b: Vec2, margin: number): [number, number] | null {
  const f = forward(o.heading);
  const r = rightOf(o.heading);
  let t0 = 0;
  let t1 = 1;
  for (const [axis, half] of [
    [r, o.width / 2 + margin],
    [f, o.depth / 2 + margin],
  ] as const) {
    const pa = (a.x - o.x) * axis.x + (a.z - o.z) * axis.z;
    const pb = (b.x - o.x) * axis.x + (b.z - o.z) * axis.z;
    const d = pb - pa;
    if (Math.abs(d) < 1e-9) {
      if (Math.abs(pa) > half) return null;
      continue;
    }
    const u = (-half - pa) / d;
    const v = (half - pa) / d;
    t0 = Math.max(t0, Math.min(u, v));
    t1 = Math.min(t1, Math.max(u, v));
    if (t0 > t1) return null;
  }
  return [t0, t1];
}

export interface ObstacleSpec {
  label: string;
  /** "a wall across the pavement" */
  phrase: string;
  /** the same, seen from a car or a bike */
  onRoad: string;
  make(rand: () => number): Pick<Obstacle, "width" | "depth" | "height" | "under" | "gap"> & { lastsS: number };
  /** Moves that make sense here, with their difficulty in metres. */
  moves(o: Obstacle): Array<{ move: MoveId; difficulty: number }>;
  /** Can it simply go away while you wait? Chance per minute. */
  clears: number;
}

/** "There is a wall across the road", "There are roadworks closing the road" */
export const thereIs = (phrase: string) => `There ${phrase.startsWith("roadworks") ? "are" : "is"} ${phrase}`;

const round = (v: number, step = 0.05) => Math.round(v / step) * step;

export const OBSTACLES: Record<ObstacleKind, ObstacleSpec> = {
  chain: {
    label: "Chain across the path",
    phrase: "a chain across the path",
    onRoad: "a chain across the road",
    make: (r) => ({ width: 6, depth: 0.2, height: round(0.35 + r() * 0.35), lastsS: 86400 }),
    moves: (o) => [
      { move: "step_over", difficulty: o.height },
      { move: "vault", difficulty: o.height },
    ],
    clears: 0,
  },
  low_wall: {
    label: "Low wall",
    phrase: "a low wall across the way",
    onRoad: "a wall across the road",
    make: (r) => ({ width: 7, depth: 0.3, height: round(0.8 + r() * 0.6), lastsS: 86400 * 30 }),
    moves: (o) => [
      { move: "vault", difficulty: o.height },
      { move: "climb", difficulty: o.height },
    ],
    clears: 0,
  },
  high_wall: {
    label: "High wall",
    phrase: "a high wall across the way",
    onRoad: "a high wall across the road",
    make: (r) => ({ width: 8, depth: 0.35, height: round(1.7 + r() * 1), lastsS: 86400 * 30 }),
    moves: (o) => [{ move: "climb", difficulty: o.height }],
    clears: 0,
  },
  locked_gate: {
    label: "Locked gate",
    phrase: "a locked gate",
    onRoad: "a locked gate across the road",
    make: (r) => ({ width: 6, depth: 0.15, height: round(1.6 + r() * 0.6), lastsS: 3600 * 10 }),
    moves: (o) => [{ move: "climb", difficulty: o.height }],
    clears: 0.05,
  },
  roadworks: {
    label: "Roadworks",
    phrase: "roadworks closing the way",
    onRoad: "roadworks closing the road",
    make: (r) => ({ width: 8, depth: 6, height: 1.1, gap: round(0.22 + r() * 0.3, 0.02), lastsS: 86400 * 9 }),
    moves: (o) => [{ move: "squeeze", difficulty: 0.6 - (o.gap ?? 0.3) }],
    clears: 0,
  },
  scaffold: {
    label: "Low scaffolding",
    phrase: "scaffolding I would have to duck under",
    onRoad: "scaffolding across the road",
    make: (r) => ({ width: 5, depth: 2.4, height: 3, under: round(0.95 + r() * 0.5), lastsS: 86400 * 12 }),
    moves: (o) => [{ move: "duck", difficulty: 1.8 - (o.under ?? 1.3) }],
    clears: 0,
  },
  crowd: {
    label: "Crowd",
    phrase: "a crowd filling the pavement",
    onRoad: "a crowd in the road",
    make: (r) => ({ width: 6, depth: round(4 + r() * 5, 1), height: 1.7, lastsS: 240 + r() * 500 }),
    moves: (o) => [{ move: "push_through", difficulty: o.depth / 7 }],
    clears: 0.3,
  },
  van: {
    label: "Van on the pavement",
    phrase: "a delivery van parked on the pavement",
    onRoad: "a delivery van blocking the road",
    make: (r) => ({ width: 2.2, depth: 5, height: 2.4, gap: round(0.24 + r() * 0.3, 0.02), lastsS: 600 + r() * 900 }),
    moves: (o) => [{ move: "squeeze", difficulty: 0.6 - (o.gap ?? 0.4) }],
    clears: 0.12,
  },
  puddle: {
    label: "Big puddle",
    phrase: "a wide puddle",
    onRoad: "a wide puddle",
    make: (r) => ({ width: 5, depth: round(1 + r() * 1.6), height: 0.02, lastsS: 3600 * 5 }),
    moves: (o) => [
      { move: "jump", difficulty: o.depth },
      { move: "wade", difficulty: o.depth },
    ],
    clears: 0,
  },
};

/** Where people go over or under it: metres to either side of its middle. Beyond that stand its posts, or the houses. */
export function opening(o: Pick<Obstacle, "kind" | "width">): number {
  const half = o.width / 2;
  if (o.kind === "chain") return Math.max(0.65, half * 0.25);
  if (o.kind === "locked_gate") return half - 0.44;
  if (o.kind !== "scaffold") return half;
  const bay = Math.max(0.95, half * 0.36);
  return bay < half - 0.3 ? bay : half - 0.07;
}

/** How this body really moves when nothing is in the way. Hidden from the traveller, like `trueChance`. */
export interface TrueBody {
  /** comfortable speed on level ground, m/s */
  pace: number;
  /** how much worse than the textbook it is uphill */
  uphill: number;
  stairsUp: number;
  stairsDown: number;
}

export const HUMAN_BODY: TrueBody = { pace: 1.36, uphill: 0.88, stairsUp: 0.47, stairsDown: 0.58 };
