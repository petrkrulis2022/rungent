/**
 * Manners on the road. Seen from above, drivers, riders and walkers are boxes
 * following lines, and nobody may drive or walk through anybody else. This file
 * answers what each of them needs to know: how much room is there, how far do I
 * move over, where do I stop, and who goes first.
 */
import { angleDelta, approach, clamp, dist2, forward, headingOf, lerp, rightOf, type Vec2, type Vec3 } from "./geo.js";

export interface Size {
  /** half its length */
  long: number;
  /** half its width */
  wide: number;
}

export interface Body extends Vec3, Size {
  id: string;
  kind: "car" | "bike" | "person" | "thing";
  heading: number;
  speed: number;
  /** So many metres it still wants to come backwards. */
  back?: number;
}

export const CAR_SIZE: Size = { long: 1.95, wide: 0.88 };
export const BIKE_SIZE: Size = { long: 0.85, wide: 0.22 };
/** A bike with somebody beside it who pushes it. */
export const PUSHED_SIZE: Size = { long: 0.85, wide: 0.5 };
export const PERSON_SIZE: Size = { long: 0.22, wide: 0.25 };

/** Closer than this is touching, for something on wheels. */
const TOUCH = 0.12;
const TAIL = 0.5;
/** What a careful driver leaves beside each of them, if the street is wide enough. */
const AIR: Record<Body["kind"], number> = { person: 0.55, bike: 0.5, car: 0.35, thing: 0.3 };
/** And in front, when there is no way past. */
const KEEP: Record<Body["kind"], number> = { person: 1.2, bike: 1.5, car: 2, thing: 0.9 };
/** Metres sideways per metre driven: how sharply a car swings out in traffic, and at walking pace. */
export const SWING = 0.3;
const TIGHT_SWING = 0.45;
export const swingAt = (speed: number) => lerp(TIGHT_SWING, SWING, clamp((Math.abs(speed) - 1.5) / 3.5, 0, 1));
/** The same for a bike. */
export const BIKE_SWING = 0.55;
/** What a driver puts up with sideways when he has to swerve, in m/s². Beyond that a car slides and a rider falls. */
const GRIP = 3.5;
/** How sharply something on wheels can turn at that speed, if its wheels allow `most`. Radians per metre. */
export const bendAt = (speed: number, most: number) => Math.min(most, GRIP / (speed * speed || 1e-6));

/** Metres from a point to the outline of a box, negative inside it. */
export function gapTo(p: Vec2, b: Vec2 & Size & { heading: number }): number {
  const f = forward(b.heading);
  const dx = p.x - b.x;
  const dz = p.z - b.z;
  const along = Math.abs(dx * f.x + dz * f.z) - b.long;
  const across = Math.abs(dz * f.x - dx * f.z) - b.wide;
  return along > 0 && across > 0 ? Math.hypot(along, across) : Math.max(along, across);
}

type Box = Vec2 & Size & { heading: number };

/** A place as the box sees it: metres ahead of its middle, and to its right. */
function seenFrom(b: Box, p: Vec2): [ahead: number, right: number] {
  const f = forward(b.heading);
  const dx = p.x - b.x;
  const dz = p.z - b.z;
  return [dx * f.x + dz * f.z, dz * f.x - dx * f.z];
}

/** The way straight out of a box's nearest side or corner. */
export function outOf(p: Vec2, b: Box): Vec2 {
  const [u, v] = seenFrom(b, p);
  const [along, across] = [Math.abs(u) - b.long, Math.abs(v) - b.wide];
  let n: [number, number] = along > across ? [Math.sign(u) || 1, 0] : [0, Math.sign(v) || 1];
  if (along > 0 && across > 0) n = [(Math.sign(u) * along) / Math.hypot(along, across), (Math.sign(v) * across) / Math.hypot(along, across)];
  const f = forward(b.heading);
  return { x: n[0] * f.x - n[1] * f.z, z: n[0] * f.z + n[1] * f.x };
}

/** Does a straight line run through a box round the middle that reaches so far each way? */
function runsThrough([u0, v0]: number[], [u1, v1]: number[], long: number, wide: number): boolean {
  let [from, to] = [0, 1];
  for (const [at, by, reach] of [[u0, u1 - u0, long], [v0, v1 - v0, wide]]) {
    if (Math.abs(by) < 1e-9) {
      if (Math.abs(at) >= reach) return false;
      continue;
    }
    const [a, b] = [(-reach - at) / by, (reach - at) / by];
    from = Math.max(from, Math.min(a, b));
    to = Math.min(to, Math.max(a, b));
  }
  return from < to;
}

/** So much room somebody needs to get past something. */
const SQUEEZE = 0.36;

/** The way along something is looked at every so many metres: a wall may come closer between two corners. */
const LOOK_BESIDE_M = 0.6;

/**
 * Which way round is shorter for somebody who walks in this direction and has a box in front of them:
 * 1 is clockwise on the map, -1 the other way. 0 when it is not in their way, null when there is no way round.
 * A gap between the box and a wall that is too narrow is in their way as well (`shut`: nobody can stand there).
 * Who has set out one way (`kept`) stays with it as long as it is open.
 */
export function wayRound(p: Vec2, dir: Vec2, b: Box, shut: (q: Vec2) => boolean, kept = 0): 1 | -1 | 0 | null {
  const f = forward(b.heading);
  const from = seenFrom(b, p);
  const far = 2 * (b.long + b.wide) + 2;
  const goal = seenFrom(b, { x: p.x + dir.x * far, z: p.z + dir.z * far });
  /** Can somebody walk straight from one point to the other, as far as that is beside the box? */
  const open = ([u0, v0]: number[], [u1, v1]: number[]) => {
    const looks = Math.ceil(Math.hypot(u1 - u0, v1 - v0) / LOOK_BESIDE_M);
    for (let k = 1; k <= looks; k++) {
      const [u, v] = [u0 + ((u1 - u0) * k) / looks, v0 + ((v1 - v0) * k) / looks];
      if (Math.abs(u) > b.long + 0.5 || Math.abs(v) > b.wide + 0.7) continue;
      if (shut({ x: b.x + u * f.x - v * f.z, z: b.z + u * f.z + v * f.x })) return false;
    }
    return true;
  };
  const free = (at: number[]) => !runsThrough(at, goal, b.long + 0.05, b.wide + 0.05) && open(at, goal);
  if (free(from)) return 0;
  const [long, wide] = [b.long + SQUEEZE, b.wide + SQUEEZE];
  // Its corners, clockwise from the right one in front, and the side they are on.
  const corners = [[long, wide], [-long, wide], [-long, -wide], [long, -wide]];
  const side = Math.abs(from[1]) - b.wide > Math.abs(from[0]) - b.long ? (from[1] > 0 ? 0 : 2) : from[0] < 0 ? 1 : 3;
  const length = (way: number) => {
    let at: number[] = from;
    let total = 0;
    for (let n = 0, i = way > 0 ? side + 1 : side + 4; n < 4 && !free(at); n++, i += way) {
      const next = corners[i % 4];
      if (!open(at, next)) return Infinity;
      total += Math.hypot(next[0] - at[0], next[1] - at[1]);
      at = next;
    }
    return free(at) ? total + Math.hypot(goal[0] - at[0], goal[1] - at[1]) : Infinity;
  };
  const [one, other] = [length(1), length(-1)];
  if (Math.min(one, other) === Infinity) return null;
  if (kept && (kept > 0 ? one : other) < Infinity) return kept > 0 ? 1 : -1;
  return one <= other ? 1 : -1;
}

/** Metres between two bodies; negative when they overlap, and then how far one would have to move. */
export function between(a: Box, b: Box): number {
  let apart = -Infinity;
  let least = Infinity;
  for (const [p, q] of [[a, b], [b, a]]) {
    const f = forward(p.heading);
    const g = forward(q.heading);
    const [ahead, back, right, left] = [[], [], [], []] as number[][];
    for (const l of [q.long, -q.long])
      for (const w of [q.wide, -q.wide]) {
        const corner = { x: q.x + g.x * l - g.z * w, z: q.z + g.z * l + g.x * w };
        const dx = corner.x - p.x;
        const dz = corner.z - p.z;
        const along = dx * f.x + dz * f.z;
        const across = dz * f.x - dx * f.z;
        ahead.push(along - p.long);
        back.push(-along - p.long);
        right.push(across - p.wide);
        left.push(-across - p.wide);
        least = Math.min(least, gapTo(corner, p));
      }
    // All four corners beyond the same side: nothing overlaps.
    apart = Math.max(apart, ...[ahead, back, right, left].map((side) => Math.min(...side)));
  }
  return apart < 0 ? apart : least;
}

/** Would this next bit of the way scrape along somebody? Whoever stands too close already may still move off. */
export function scrapes(now: Box, next: Box, met: readonly Met[], air = 0.06): Met | undefined {
  return met.find((m) => {
    if (dist2(next, m.body) > next.long + next.wide + m.body.long + m.body.wide) return false;
    const gap = between(next, m.body);
    return gap < air && gap < between(now, m.body);
  });
}

/** So many metres on without turning the wheel. Whoever steers swings the tail out: sometimes there is only room to roll straight ahead first. */
export function straightOn<T extends Box>(now: T, metres: number): T {
  const f = forward(now.heading);
  return { ...now, x: now.x + f.x * metres, z: now.z + f.z * metres };
}

/** A body as somebody meets it who follows a line. */
export interface Met {
  body: Body;
  /** metres along the line to its middle */
  at: number;
  /** its middle is this far to the right (+) or left (-) of the line */
  side: number;
  /** room it takes along and across the line, halved */
  long: number;
  wide: number;
  /** speed along the line; negative = coming towards me */
  speed: number;
  /** speed across the line, to the right */
  drift: number;
  /** 1 = faces the way I am going, -1 = faces me */
  facing: number;
  /** how far I could move over where it stands, if the street is not the same there as here */
  room?: Room;
}

/** A point of the way ahead, and which way the street runs there if the line itself does not: somebody moving over drives aslant. */
export interface LinePoint extends Vec2 {
  h?: number;
}

/** `line` has one point a metre and starts where I am. Null when the body is nowhere near it: roadworks reach further than a person. */
export function meet(line: readonly LinePoint[], b: Body, reach = 3 + Math.max(2, Math.hypot(b.long, b.wide))): Met | null {
  let k = -1;
  let best = reach * reach;
  for (let i = 0; i < line.length; i++) {
    const dx = line[i].x - b.x;
    const dz = line[i].z - b.z;
    const d = dx * dx + dz * dz;
    if (d < best) {
      best = d;
      k = i;
    }
  }
  if (k < 0 || line.length < 2) return null;
  const from = line[Math.max(0, k - 1)];
  const to = line[Math.min(line.length - 1, k + 1)];
  const run = { x: to.x - from.x, z: to.z - from.z };
  const h = line[k].h ?? headingOf(run.x, run.z);
  const f = forward(h);
  const r = rightOf(h);
  const dx = b.x - line[k].x;
  const dz = b.z - line[k].z;
  const ahead = dx * f.x + dz * f.z;
  const slant = (run.x * r.x + run.z * r.z) / Math.max(0.3, run.x * f.x + run.z * f.z);
  const turn = angleDelta(h, b.heading);
  const cos = Math.abs(Math.cos(turn));
  const sin = Math.abs(Math.sin(turn));
  return { body: b, at: k + ahead, side: dx * r.x + dz * r.z - ahead * slant, long: cos * b.long + sin * b.wide, wide: cos * b.wide + sin * b.long, speed: b.speed * Math.cos(turn), drift: b.speed * Math.sin(turn), facing: Math.cos(turn) };
}

export interface Room {
  left: number;
  right: number;
}

/** How far something this wide can move over at `p` and still be on the street from a to b. */
export function streetRoom(a: Vec2, b: Vec2, width: number, p: Vec2, heading: number, wide: number): Room {
  const h = headingOf(b.x - a.x, b.z - a.z);
  const r = rightOf(h);
  const off = ((p.x - a.x) * r.x + (p.z - a.z) * r.z) * (Math.cos(angleDelta(h, heading)) >= 0 ? 1 : -1);
  const free = width / 2 - wide - 0.1;
  return { right: Math.max(0, free - off), left: Math.max(0, free + off) };
}

export interface Pass {
  /** metres to move over, right of the line (+) or left of it (-) */
  give: number;
  /** free metres before I have to stand still */
  stop: number;
  /** top speed while passing close to somebody */
  max: number;
  /** who I have to stop for, when there is no way past */
  behind: Met | null;
  /** there is room beside them, but I am too close to steer into it: this many metres further back I could */
  short: number;
  /** everybody on foot who stands where I want to go: they will step aside when they notice */
  asking: Met[];
}

/** Whoever walks this fast across the way is about to be gone from it, m/s. */
const CROSSES = 0.6;

/** After this long behind people who do not notice, a driver rolls up closer and lets them see it. */
export const NUDGE_S = 5;

/** Somebody on wheels, as a driver knows himself. */
export interface Driving extends Size {
  /** how far my line runs beside the middle of my lane */
  give: number;
  /** where I really am: whoever steers for a point ahead is not there yet, and the line reaches `give` in `lead` metres */
  off?: number;
  lead?: number;
  /** the way I point, against the way the street runs: metres to the right per metre */
  yaw?: number;
  /** the most of that when I swing out, and how much it can change per metre */
  swing?: number;
  bend?: number;
  /** I ease into my new line over so many metres */
  ease?: number;
  speed?: number;
  waitedS?: number;
}

/**
 * Getting past everybody on my line. Traffic going my way is followed, never
 * overtaken; everything else is passed with as much air as the street allows.
 */
export function passBy(me: Driving, met: readonly Met[], room: Room): Pass {
  const out: Pass = { give: 0, stop: Infinity, max: Infinity, behind: null, short: 0, asking: [] };
  const nudging = (me.waitedS ?? 0) > NUDGE_S;
  const { off = me.give, lead = 0, yaw = 0, swing = SWING, bend = 0.75, ease = 1 } = me;
  const halt = (m: Met, stop: number, short = 0) => {
    if (stop < out.stop) Object.assign(out, { stop, behind: m, short });
  };
  const past: Met[] = [];
  const crossing: Met[] = [];
  for (const m of met) {
    // Not past it before the tail is: that swings out when he turns back in.
    if (m.at < -(me.long + m.long + TAIL) || m.at > 26) continue;
    const wheels = m.body.kind === "car" || m.body.kind === "bike";
    if (wheels && m.facing > 0.5) {
      if (m.at > 0.5 && Math.abs(m.side) < me.wide + m.wide + 0.1) halt(m, m.at - m.long - me.long - KEEP[m.body.kind] + Math.max(0, m.speed) ** 2 / 6);
    } else if (m.body.kind === "person" && Math.abs(m.drift) > CROSSES && m.at > 6) crossing.push(m);
    else if (!wheels || Math.abs(m.drift) < 1 || m.at < 6) past.push(m); // whoever crosses further ahead is a matter for giveWay
  }

  const lo = -room.left;
  const hi = room.right;
  const sideOf = (m: Met) => m.side + (lead > 0 && m.at < lead ? lerp(off, me.give, Math.max(0, m.at) / lead) : me.give);
  const there = (m: Met, g: number) => (m.room ? clamp(g, -m.room.left, m.room.right) : g);
  const need = (m: Met) => me.wide + m.wide + AIR[m.body.kind];
  /** Level with it, and over there is the other side of it: he would have to drive through it. */
  const through = (m: Met, g: number) => m.body.kind !== "person" && m.at - m.long < me.long && m.at + m.long > -me.long && (sideOf(m) - me.give) * (sideOf(m) - there(m, g)) < 0;
  // What fills the street from one side to the other is no reason to move over. He stops for it in his own lane.
  const passable = past.filter((m) => m.body.kind !== "thing" || m.at - m.long - me.long < 0 || [lo, hi].some((g) => Math.abs(sideOf(m) - there(m, g)) - me.wide - m.wide >= TOUCH));
  const options = [0, me.give, lo, hi, ...passable.flatMap((m) => [sideOf(m) - need(m), sideOf(m) + need(m)])];
  let least = Infinity;
  for (const o of options) {
    const g = clamp(o, lo, hi);
    let cost = Math.abs(g) * 0.25 + Math.abs(g - me.give) * 0.15;
    // People will have moved on by the time I get there. What is parked there will not.
    for (const m of passable) cost += through(m, g) ? 50 : (Math.max(0, need(m) - Math.abs(sideOf(m) - there(m, g))) * 6) / (1 + Math.max(0, m.at) / (m.body.kind === "thing" ? 20 : 8));
    if (cost < least - 1e-6) {
      least = cost;
      out.give = g;
    }
  }

  /** So many metres on, if I steer over from now on: where am I, and which way do I point? */
  const drive = (metres: number, { y, tilt }: { y: number; tilt: number }) => {
    for (let s = 0; s < metres; s += 0.5) {
      const ds = Math.min(0.5, metres - s);
      tilt += clamp(clamp((out.give - y) / ease, -swing, swing) - tilt, -bend * ds, bend * ds);
      y = Math.abs(out.give - y) <= Math.abs(tilt) * ds ? out.give : y + tilt * ds;
    }
    return { y, tilt };
  };
  /** Metres between us there. A car that points away from it already has its nose clear, one that turns in has not. */
  const beside = (m: Met, { y, tilt }: { y: number; tilt: number }, free: number) => {
    const now = sideOf(m) - there(m, y);
    const soon = m.body.kind === "person" && m.at > 2 ? now + m.drift * Math.min(1.2, m.at / 4) : now;
    const near = now * soon <= 0 ? 0 : Math.min(Math.abs(now), Math.abs(soon));
    const turned = Math.sign(now) * tilt;
    return near - me.wide - m.wide - Math.max(turned * clamp(free + me.long, -me.long, me.long), turned * clamp(m.at + m.long, -me.long, me.long));
  };
  for (const m of past) {
    // Only as far over as I can be by the time I get there, and as close as they may have come by then.
    const free = m.at - m.long - me.long;
    const gap = beside(m, drive(free, { y: off, tilt: yaw }), free);
    // Somebody coming towards me needs half of what is left between us.
    // Whoever walks ahead of me in my direction is not a wall: I can roll along behind.
    if (gap < TOUCH && free > -0.5) {
      const keep = nudging && m.body.kind === "person" ? 0.45 : KEEP[m.body.kind];
      let short = 0;
      if (Math.abs(sideOf(m) - there(m, out.give)) - me.wide - m.wide >= TOUCH) {
        // From how far back would it work?
        let run = Math.max(0.5, free + 0.5);
        for (let at = drive(run, { y: off, tilt: 0 }); run < 20 && beside(m, at, 0) < TOUCH + 0.12; run += 0.5) at = drive(0.5, at);
        short = run - free;
      }
      halt(m, (free - keep) * (m.speed < -0.5 && !nudging ? 0.45 : 1) + Math.max(0, m.speed) ** 2 / 3, short);
      if (m.body.kind === "person" && free < 6) out.asking.push(m);
    }
    // Side by side already: standing still would help nobody, so roll on carefully.
    else if (gap < TOUCH) out.max = Math.min(out.max, 1.2);
    // Still on the way out from behind it: slowly, the slower the closer.
    else if (m.body.kind === "thing" && Math.abs(sideOf(m) - off) - me.wide - m.wide < TOUCH) out.max = Math.min(out.max, 1.2 + 0.3 * Math.max(0, free));
    else if (m.body.kind !== "thing" && gap < 1.1) out.max = Math.min(out.max, 1.5 + 2.6 * (gap - TOUCH) + 0.45 * Math.max(0, free));
  }
  // Nobody drives round somebody who walks across: he keeps his line and only eases off until they are over.
  for (const m of crossing) {
    const pace = Math.abs(m.drift);
    const gone = (sideOf(m) - out.give) * Math.sign(m.drift);
    const free = m.at - m.long - me.long;
    const over = (need(m) - gone) / pace;
    const there = free / Math.max(2, me.speed ?? 5);
    if (there < over && there + 1 > (-need(m) - gone) / pace) out.max = Math.min(out.max, Math.max(1.5, free / over));
  }
  return out;
}

/** A foot on the pedals. */
export interface Foot {
  /** what it does to the speed right now, m/s² */
  pedal: number;
  /** for how long it has looked free ahead */
  freeS: number;
}

/**
 * The next speed of somebody at the wheel who wants to go `want`. They press as hard
 * as they are too slow or too fast: all or nothing would be a stutter. A foot needs a
 * moment too, unless it has to stop at once. And after a stop they only move off once
 * it has looked free for a moment, or they would hop from gap to gap.
 */
export function press(foot: Foot, speed: number, want: number, dt: number, gas: number, brake: number, impatient = false): number {
  foot.freeS = want > 0.3 ? foot.freeS + dt : 0;
  if (speed === 0) foot.pedal = 0;
  if (speed < 0.05 && foot.freeS < (impatient ? 0.1 : 0.5)) want = 0;
  const wish = clamp(5 * (want - speed), -brake, gas);
  foot.pedal = speed - want > 1.5 ? wish : approach(foot.pedal, wish, 12 * dt);
  const next = Math.max(0, speed + foot.pedal * dt);
  return next < 0.05 && want < 0.05 ? 0 : next;
}

export interface Mover extends Size {
  id: string;
  speed: number;
  line: readonly LinePoint[];
  /** seconds it has been standing for somebody already */
  waitedS: number;
  /** who stands right in its way, so that it cannot go on before they do */
  behind?: string | null;
}

/** A corner is turned within so many metres. */
const CORNER_M = 5;

/** How fast a driver may be at one metre of the way ahead to take the bends after it calmly. */
export function bendPace(line: readonly LinePoint[], from: number): number {
  let v = Infinity;
  for (let i = from; i + CORNER_M < line.length; i++) {
    const [a, b] = [line[i].h, line[i + CORNER_M].h];
    if (a !== undefined && b !== undefined) v = Math.min(v, Math.sqrt(2.3 / Math.max(0.01, Math.abs(angleDelta(a, b)) / CORNER_M) + 3.6 * (i - from)));
  }
  return v;
}

/** Seconds until somebody is at that metre of their line. Whoever has a corner to turn before it needs longer than the speed now would say. */
function arrival(m: Mover, metres: number): number {
  if (m.long < BIKE_SIZE.long) return metres / Math.max(m.speed, 2);
  let v = Math.max(m.speed, 1);
  let t = 0;
  for (let i = 0; i < metres; i++) {
    v = Math.min(Math.max(v, Math.min(8, Math.sqrt(v * v + 3))), bendPace(m.line, i));
    t += 1 / v;
  }
  return t;
}

/** The first place where two lines come closer than `gap`: metres along each of them. */
export function crossingOf(a: readonly Vec2[], b: readonly Vec2[], gap: number): [number, number] | null {
  const g2 = gap * gap;
  for (let i = 0; i < a.length; i++)
    for (let j = 0; j < b.length; j++) {
      const dx = a[i].x - b[j].x;
      const dz = a[i].z - b[j].z;
      if (dx * dx + dz * dz < g2) return [i, j];
    }
  return null;
}

/**
 * Two lines cross ahead. Whoever gets there later lets the other one go, and
 * this is how far the first may still drive before it does. Infinity = go on.
 * `first`: who of the two was to go first until now. As long as that one moves it
 * stays so: if either thought again on the way, both might go.
 */
export function giveWay(a: Mover, b: Mover, first?: string): number {
  const x = crossingOf(a.line, b.line, a.wide + b.wide + 0.6);
  if (!x) return Infinity;
  const [i, j] = x;
  // It cannot move before I am out of its way.
  if (b.behind === a.id && a.behind !== b.id && b.speed < 0.3) return Infinity;
  // In the middle of it already: clear the way, unless the other one is in there too and further on.
  if (i <= a.long && (j > b.long || i < j || (i === j && a.id < b.id))) return Infinity;
  const mine = arrival(a, i);
  const theirs = j <= b.long ? -1 : arrival(b, j);
  if (mine - theirs > 5) return Infinity; // they will be long gone
  const settled = first === a.id && a.speed > 0.3 && j > b.long ? true : first === b.id && b.speed > 0.3 ? false : null;
  if (settled ?? (mine < theirs || (mine === theirs && a.id < b.id))) return Infinity;
  // Two who both wait for the other would wait for ever.
  if (b.speed < 0.3 && (a.waitedS > 14 || (a.waitedS > 6 && j > b.long && a.id < b.id))) return Infinity;
  return Math.max(0, i - a.long - 1);
}

/** Where a body on a line will be after `s` metres of it. */
export function further(line: readonly Vec2[], s: number): Vec2 & { heading: number } {
  const n = line.length;
  const i = clamp(Math.floor(s), 0, Math.max(0, n - 2));
  const a = line[i];
  const b = line[Math.min(n - 1, i + 1)];
  const t = clamp(s - i, 0, 1);
  return { x: lerp(a.x, b.x, t), z: lerp(a.z, b.z, t), heading: headingOf(b.x - a.x, b.z - a.z) };
}
