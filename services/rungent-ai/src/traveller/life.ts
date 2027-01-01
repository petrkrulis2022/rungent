/**
 * The street around the traveller: people walking, cars driving, lights changing.
 *
 * All of it is simulated and says so. It exists because a character can only be
 * seen to notice people, wait for a gap or recognise a hunter if there is
 * somebody to notice. Real players join the same list through `setPlayer`, and
 * the traveller perceives both the same way.
 */
import { angleDelta, approach, clamp, closestOnSegment, dist2, forward, hashString, headingOf, lerp, rightOf, type Vec2, type Vec3 } from "./geo.js";
import { besideOther, cameFrom, drivesOn, HAIRPIN, snapToGraph, type GEdge, type NavGraph, type TravelMode } from "./navgraph.js";
import { paved, walkLine } from "./kerbs.js";
import type { CrossingType } from "./osm.js";
import { crossingKey } from "./planner.js";
import { sideOf } from "./sides.js";
import { bendPace, BIKE_SIZE, CAR_SIZE, crossingOf, gapTo, giveWay, meet, outOf, passBy, PERSON_SIZE, press, PUSHED_SIZE, scrapes, straightOn, swingAt, wayRound, type Body, type Foot, type LinePoint, type Met, type Mover, type Room, type Size } from "./traffic.js";
import { isInsideHouse, lineOfSight, toWall, type World } from "./world.js";

export type Role = "public" | "hunter" | "agent";

export interface Person extends Vec3 {
  id: string;
  name: string;
  role: Role;
  heading: number;
  speed: number;
  pose: "walk" | "stand" | "talk" | "scan" | "give";
  /** drives clothes and gait in the renderer */
  seed: number;
  /** a real player, moved from outside */
  real: boolean;
  /** simulation time of the last outside update */
  seenAt: number;
  /** What they are saying right now. */
  says?: string;
}

interface Walker extends Person {
  edge: number;
  from: number;
  along: number;
  pace: number;
  side: number;
  pauseUntil: number;
  /** follows the traveller at a distance */
  tail: boolean;
  /** on the way to the traveller, at the latest until this moment; 0 when they are not */
  visits: number;
  /** when they called his name the last time; Infinity once he listens */
  called: number;
  /** what they say is over then */
  saidT: number;
  /** they hold something out to him until then */
  givesT?: number;
  /** seconds without getting anywhere, and where they were when that began */
  stuckS: number;
  was: Vec2 & { t: number };
  /** what makes them give way right now, m/s */
  push: Vec2;
  /** a driver wants to get past: which way to step, when they made up their mind about it, the last time it was asked, and whether they walk on across instead */
  asked: Vec2 & { since: number; t: number; across: boolean };
  /** the streets they came along, the latest one last */
  past: number[];
  /** the street they take at the next corner, once they have made up their mind; -1 before */
  next: number;
  /** the last moment something was coming where they want to cross */
  comesT: number;
  /** the point they walk towards */
  aim: Vec2;
  /** whom they are just walking round, and on which side: 1 is to the right of them */
  passes: { id: string; side: number; t: number };
  /** what they are just walking round, and which way: 1 is clockwise on the map */
  rounds: { id: string; way: number; t: number };
}

export interface Car extends Vec3 {
  id: string;
  heading: number;
  speed: number;
  steer: number;
  braking: boolean;
  seed: number;
}

/** A point of the road ahead, and where on which street it lies. */
interface RoadPoint extends LinePoint {
  edge?: number;
  from?: number;
  along?: number;
}

interface Driver extends Car, Mover, Foot {
  line: RoadPoint[];
  edge: number;
  from: number;
  along: number;
  /** drivers differ in how readily they stop for people */
  polite: number;
  /** metres moved over to the right of the lane, or to the left of it (-), to get past somebody */
  give: number;
  /** the streets it came through, the latest one last */
  past: Array<{ edge: number; from: number }>;
  /** backing out of a street that is blocked: metres still to go */
  back: number;
  /** the street it found blocked */
  shut: number;
  /** backing out it has come to a place where it can turn round: it does when it has stopped */
  round?: boolean;
  /** too close behind something to steer round it: metres it has to go back first */
  short: number;
  /** so long whoever is in front has needed room to come back */
  askedS: number;
  /** standing at a crossing, or in the queue there: nothing to get impatient about */
  calm: boolean;
  /** seconds this driver waits for what stands in the way before looking for another one */
  patience: number;
  /** the crossing where this driver stops for people, and for how many seconds already */
  lets: string | null;
  letsS: number;
}

/** What the street needs to know about the traveller. */
export interface Presence extends Vec3 {
  heading: number;
  speed: number;
  /** key of the crossing it is on, or waiting at */
  on: string | null;
  waitingAt: string | null;
  mode: TravelMode;
  /** On wheels, but standing at the kerb: something to drive round, not somebody to queue behind. */
  parked: boolean;
  /** behind the wheel: the next metres it will drive, one point a metre. Empty while it waits at the kerb. */
  line: Vec2[];
  waitedS: number;
  behind: string | null;
  /** The patch of road it needs because it is turning round there. */
  turning?: (Vec2 & { r: number }) | null;
  /** So many metres it still wants to go backwards, along its line. */
  back?: number;
  /** Beside the bike and pushing it, which takes more room than riding. */
  pushing?: boolean;
  /** On wheels: key of the crossing it stops at because somebody wants to cross. */
  yields?: string | null;
}

export interface CrossingPoint {
  node: number;
  key: string;
  type: CrossingType;
}

export interface LifeOptions {
  people: number;
  cars: number;
  hunters: number;
  agents: number;
}

export const QUIET: LifeOptions = { people: 0, cars: 0, hunters: 0, agents: 0 };
/** Whoever has not reached him by then has better things to do. */
const VISIT_S = 75;
/** So long somebody keeps out of the way after a driver wanted to get past, and so long they stick to how they do it. */
const ASIDE_S = 1.2;
const DECIDED_S = 4;
/** So long a driver who only backs up a little waits for whoever is behind to make room. */
const AS_FAR_S = 5;
/** So much free road in front of it, and it does that too when it was on its way out of a closed street. */
const FREE_M = 12;
/** Half a person's width in every direction. */
const AROUND: readonly Vec2[] = [{ x: 0.2, z: 0 }, { x: -0.2, z: 0 }, { x: 0, z: 0.2 }, { x: 0, z: -0.2 }];
const NOBODY_PASSED = { id: "", side: 0, t: -Infinity };
const NOTHING_ROUNDED = { id: "", way: 0, t: -Infinity };
const NOBODY_ASKED = { x: 0, z: 0, since: -Infinity, t: -Infinity, across: false };
/** Less street than this in one piece is no place for a walk, metres. */
const SCRAP_M = 150;
/** Nobody strolls into a dead end shorter than this, metres. */
const STUB_M = 40;
/** Somebody who wants to catch up with him, m/s. */
const HURRY = 2.3;
export const BUSY: LifeOptions = { people: 26, cars: 9, hunters: 1, agents: 1 };

const NAMES = ["Eva", "Tomas", "Lena", "Karel", "Nina", "Adam", "Ida", "Marek", "Zuza", "Oto", "Klara", "Filip", "Hana", "Jonas", "Vera", "David", "Sara", "Petra", "Igor", "Alma"];
/** Other AI travellers around here. Each keeps its name, so meeting one twice is meeting the same one. */
const AGENTS = ["Mira", "Juno", "Otis", "Lumi", "Bruno"];
const CYCLE_S = 66;
const WALK_S = 20;
/** How far a driver looks ahead, one point a metre. */
const LOOK_M = 24;
/** Stood in the way of a driver this long: somebody has to do something about it. */
const FED_UP_S = 9;
/** So far ahead passers-by look out for each other. */
const SEES_M = 3.5;
/** So long a driver lets people cross, one after another. Then they let the driver go. */
export const LETS_S = 8;
/** So long the road has to be clear before somebody at the kerb believes it. */
const SURE_S = 0.5;
/** In a queue, or waiting for a gap, it takes longer until a driver gives up. */
const QUEUE_S = 45;
/** Free ground a car needs beside it to turn round in the road. */
const TURN_M = 6.3;
/** A car that wants to come back no further than this only needs some room. More, and it wants to get out of the street. */
const LITTLE_M = 15;
/** So long whoever has waited for somebody's turn waits for him to drive off. */
const LEAVES_S = 4;
/** Until a driver has seen that the car in front of him wants to come back, and has found reverse. */
const SEES_S = 1.3;
/** Nobody backs out of a street for longer than this. */
const BACK_M = 150;
/** With the wheels hard over, the middle of a car goes round a point this far beside it, and its corners sweep this far out. */
const CIRCLE = { turn: 2.6, sweep: 4.1 };
/** How far it has turned when somebody looks where its corners are. */
const SWEPT = [0.4, 0.8, 1.2, 1.6, 2, 2.4, 2.8, 3.2];
/** Turning round takes a few seconds: whoever comes back meanwhile must not reach it. */
const COMES_M = 4;
/** Backwards at walking pace, m/s. */
const BACK_V = 1.7;
/** A driver steers for a point this many metres ahead: a near one at walking pace, for tight turns. */
const leadAt = (speed: number) => clamp(2.6 + 0.45 * speed, 2.6, 5);

/**
 * Does somebody's way lead over to the other side of the driver who asks them to step
 * `aside`? Then they are out of the road soonest by walking on, and the driver waits.
 * If they stepped back and set off again, neither would ever get anywhere.
 */
const leadsAcross = (p: Vec2, goal: Vec2, aside: Vec2) => (goal.x - p.x) * aside.x + (goal.z - p.z) * aside.z < -0.35 * dist2(p, goal);

/** Adds a push on `p` away from `o`, stronger the closer they are. */
function pushApart(out: Vec2, p: Vec2, o: Vec2, reach: number, strength: number) {
  const d = dist2(p, o);
  if (d >= reach || d < 0.01) return;
  const f = ((reach - d) / reach) * strength;
  out.x += ((p.x - o.x) / d) * f;
  out.z += ((p.z - o.z) / d) * f;
}

const ROOM = new WeakMap<World, Map<number, number[]>>();
const STROLLS = new WeakMap<NavGraph, Float64Array>();
const STUBS = new WeakMap<NavGraph, Uint8Array>();
const CROSSING_POINTS = new WeakMap<NavGraph, Map<number, CrossingPoint>>();

/** Where people stroll. Nobody walks in the road where it has a pavement of its own. */
const walkable = (e: GEdge) => e.foot && !e.underground && !e.throughHouse && !e.passage && (e.kind !== "road" || !e.way?.sidewalkSeparate);

/** Metres to the right of a street's middle where its pavement is, to the left if negative: the one on the right of somebody who goes that way, or else the only one. 0 if nobody has measured one. */
function pavementOf(e: GEdge, forwards: boolean): number {
  const [right, left] = [sideOf(e, forwards, 1), sideOf(e, forwards, -1)];
  return paved(right) ? walkLine(right) : paved(left) ? -walkLine(left) : 0;
}

/** Metres of such streets that hang together with each corner of this town. */
function strolls(g: NavGraph): Float64Array {
  const known = STROLLS.get(g);
  if (known) return known;
  const up = Int32Array.from(g.nodes, (_, i) => i);
  const top = (i: number) => {
    while (up[i] !== i) i = up[i] = up[up[i]];
    return i;
  };
  const metres = new Float64Array(g.nodes.length);
  for (const e of g.edges) if (walkable(e)) up[top(e.a)] = top(e.b);
  for (const e of g.edges) if (walkable(e)) metres[top(e.a)] += e.len;
  const found = metres.map((_, i) => metres[top(i)]);
  STROLLS.set(g, found);
  return found;
}

/** Which streets lead nowhere: whoever walks in has to turn round after a few metres. */
function stubs(g: NavGraph): Uint8Array {
  const known = STUBS.get(g);
  if (known) return known;
  const stub = new Uint8Array(g.edges.length);
  const ways = Uint16Array.from(g.nodes, (n) => n.edges.filter((id) => walkable(g.edges[id])).length);
  const metres = new Float64Array(g.nodes.length);
  const ends = g.nodes.map((n) => n.id).filter((n) => ways[n] === 1);
  for (let n = ends.pop(); n !== undefined; n = ends.pop()) {
    const id = g.nodes[n].edges.find((i) => walkable(g.edges[i]) && !stub[i]);
    if (id === undefined) continue;
    const { a, b, len } = g.edges[id];
    if (metres[n] + len > STUB_M) continue;
    const to = a === n ? b : a;
    stub[id] = 1;
    metres[to] = Math.max(metres[to], metres[n] + len);
    if (--ways[to] === 1) ends.push(to);
  }
  STUBS.set(g, stub);
  return stub;
}

/** Where people cross a road. The same for everybody in this town, so it is only looked up once. */
function crossingPoints(g: NavGraph): ReadonlyMap<number, CrossingPoint> {
  const known = CROSSING_POINTS.get(g);
  if (known) return known;
  const points = new Map<number, CrossingPoint>();
  for (const n of g.nodes) {
    let road = false;
    let cross: GEdge | null = null;
    for (const id of n.edges) {
      const e = g.edges[id];
      if (e.car) road = true;
      if (e.kind === "crossing") cross = e;
    }
    if (road && cross) points.set(n.id, { node: n.id, key: crossingKey(cross), type: cross.crossing ?? n.crossing ?? "unmarked" });
  }
  CROSSING_POINTS.set(g, points);
  return points;
}

export class StreetLife {
  readonly people: Walker[] = [];
  readonly cars: Driver[] = [];
  readonly crossings: ReadonlyMap<number, CrossingPoint>;
  opts: LifeOptions;
  t = 0;
  /** What stands in the street today and does not move: parked vehicles, walls, vans. The traveller keeps this list. */
  still: Body[] = [];
  /** Everybody who can be in somebody's way, as they stand right now. */
  bodies: Body[] = [];
  /** People a driver is waiting for, and which way is out of the road. */
  readonly inTheWay = new Map<string, Vec2>();
  private big: Body[] = [];
  private movers: Mover[] = [];
  private readonly turns = new Map<string, GEdge | null>();
  /** When somebody last stood at a crossing and wanted to cross, and when somebody was last on it. */
  private readonly atKerb = new Map<string, number>();
  private readonly onRoad = new Map<string, number>();
  private readonly world: World;
  private readonly g: NavGraph;
  private readonly rand: () => number;
  private readonly trail: Vec3[] = [];
  private serial = 0;
  private agentTurn = 0;
  private nextSpawn = 0;
  private readonly ways: { at: number; found: { edge: GEdge; t: number; from: Map<number, number> } | null } = { at: -Infinity, found: null };
  /** Until then people may appear anywhere, also right in front of him. */
  private fillUntil = 1;

  constructor(world: World, rand: () => number, opts: LifeOptions) {
    this.world = world;
    this.g = world.graph;
    this.rand = rand;
    this.opts = opts;
    this.crossings = crossingPoints(this.g);
  }

  /** Is the walk light on, and for how long still? Every light has its own rhythm. */
  walkLight(key: string): { green: boolean; leftS: number } {
    const phase = (this.t + (hashString(key) % CYCLE_S)) % CYCLE_S;
    return phase < WALK_S ? { green: true, leftS: WALK_S - phase } : { green: false, leftS: CYCLE_S - phase };
  }

  /** Seconds until the next car reaches this crossing; Infinity when it is clear or every driver has stopped. */
  carGap(key: string): number {
    let gap = Infinity;
    for (const c of this.cars) {
      const d = c.back ? null : this.distanceToCrossing(c, key, 70);
      if (d === null) continue;
      if (c.speed < 0.4) {
        if (d > 2.5 && (c.letsS < LETS_S || c.lets !== key)) continue; // stopped for us
        return 0; // standing on the crossing, or has let enough people pass
      }
      if (c.braking && c.speed * c.speed < 2 * 3 * Math.max(0, d - 3)) continue; // will stop in time
      gap = Math.min(gap, Math.max(0, d - 2.5) / c.speed);
    }
    return gap;
  }

  /** Seconds until the next car comes past any of these spots, for somebody who wants to pull out there, or is `going` already. */
  nextCarAt(spots: readonly Vec2[], y: number, going = false): number {
    let gap = Infinity;
    const f = forward(headingOf(spots[1].x - spots[0].x, spots[1].z - spots[0].z));
    for (const c of this.cars) {
      if (Math.abs(c.y - y) > 3 || dist2(c, spots[0]) > 75) continue;
      const hit = crossingOf(this.roadAhead(c, 60), spots, CAR_SIZE.wide * 2 + 0.5);
      if (!hit) continue;
      const free = hit[0] - CAR_SIZE.long * 2;
      // Standing, it lets him out. Right behind him it may be waiting for just that, and he does not stop again because it moves up a little.
      const back = (spots[0].x - c.x) * f.x + (spots[0].z - c.z) * f.z;
      if (c.speed < (going ? 1 : 0.3) && (free > 0 || back > CAR_SIZE.long)) continue;
      gap = Math.min(gap, Math.max(0, free) / Math.max(c.speed, 1));
    }
    return gap;
  }

  private distanceToCrossing(c: Driver, key: string, max: number): number | null {
    let from = c.from;
    let e = this.g.edges[c.edge];
    let d = e.len - c.along;
    for (let hop = 0; hop < 6 && d < max; hop++) {
      const node = e.a === from ? e.b : e.a;
      if (this.crossings.get(node)?.key === key) return d;
      const next = this.nextCarEdge(e, node, true, c.shut);
      if (!next) return null;
      from = node;
      e = next;
      d += e.len;
    }
    return null;
  }

  setPlayer(p: { id: string; name: string; role: Role } & Vec3 & { heading?: number }) {
    const old = this.people.find((q) => q.id === p.id);
    if (old) {
      const v = dist2(old, p) / Math.max(0.2, this.t - old.seenAt);
      if (dist2(old, p) > 0.4) old.heading = headingOf(p.x - old.x, p.z - old.z);
      Object.assign(old, { x: p.x, y: p.y, z: p.z, name: p.name, role: p.role, seenAt: this.t, speed: clamp(v, 0, 6) });
      if (p.heading !== undefined) old.heading = p.heading;
      return;
    }
    this.people.push({ ...p, heading: p.heading ?? 0, speed: 0, pose: "stand", seed: hashString(p.id), real: true, seenAt: this.t, edge: -1, from: -1, along: 0, pace: 0, side: 0, pauseUntil: 0, tail: false, visits: 0, called: 0, saidT: 0, stuckS: 0, was: { x: p.x, z: p.z, t: this.t }, push: { x: 0, z: 0 }, asked: { ...NOBODY_ASKED }, past: [], next: -1, comesT: -Infinity, aim: { x: p.x, z: p.z }, passes: { ...NOBODY_PASSED }, rounds: { ...NOTHING_ROUNDED } });
  }

  /** Who else is in this street from now on: `BUSY`, or `QUIET` for real people only. */
  setCrowd(opts: LifeOptions) {
    this.opts = opts;
    if (opts.people || opts.cars) this.fillUntil = this.t + 1;
    else {
      this.cars.length = 0;
      for (let i = this.people.length - 1; i >= 0; i--) if (!this.people[i].real) this.people.splice(i, 1);
    }
  }

  removePlayer(id: string) {
    const i = this.people.findIndex((p) => p.id === id && p.real);
    if (i >= 0) this.people.splice(i, 1);
  }

  /** Put somebody of a given role near the traveller on request. They come to him. */
  spawnNear(role: Role, me: Vec3, distanceM: number, name?: string): Person | null {
    let best = this.newWalker(role, me, distanceM * 0.7, distanceM * 1.5, name);
    if (!best) return null;
    // Round the corner is near enough. The next street, with a block of houses between, is not.
    this.ways.at = -Infinity;
    let least = this.walkTo(best, me);
    for (let k = 0; k < 12 && least > distanceM * 1.6; k++) {
      const w = this.newWalker(role, me, distanceM * 0.7, distanceM * 1.5, best.name);
      const d = w ? this.walkTo(w, me) : Infinity;
      if (!w || d >= least) continue;
      best = w;
      least = d;
    }
    best.visits = this.t + VISIT_S;
    this.people.push(best);
    return best;
  }

  /** Is this one standing with him, or on the way to him? */
  isVisiting(id: string): boolean {
    return this.people.some((p) => p.id === id && p.visits > 0);
  }

  /** He has turned to them: no need to call him any more. */
  listensTo(id: string) {
    const p = this.people.find((q) => q.id === id);
    if (p) p.called = Infinity;
  }

  /** They have said what they had to say and walk on. */
  letGo(id: string) {
    const p = this.people.find((q) => q.id === id);
    if (p) p.visits = 0;
  }

  /** Somebody else says something, for so many seconds. */
  speak(id: string, text: string, seconds: number) {
    const p = this.people.find((q) => q.id === id);
    if (!p) return;
    p.says = text;
    p.saidT = this.t + seconds;
  }

  /** They hold something out to him, for so many seconds. */
  gives(id: string, seconds: number) {
    const p = this.people.find((q) => q.id === id);
    if (p) p.givesT = this.t + seconds;
  }

  step(dt: number, me: Presence) {
    this.t += dt;
    const last = this.trail.at(-1);
    if (last && dist2(last, me) > 60) {
      // He was put down somewhere else: the street there has been alive all along.
      this.trail.length = 0;
      this.nextSpawn = this.t;
      this.fillUntil = this.t + 1;
    }
    if (!last || dist2(last, me) > 1) {
      this.trail.push({ x: me.x, y: me.y, z: me.z });
      if (this.trail.length > 70) this.trail.shift();
    }
    if (this.t >= this.nextSpawn) {
      this.nextSpawn = this.t + 0.5;
      this.populate(me);
    }
    for (const c of this.cars) c.line = c.back ? this.roadBehind(c) : this.roadAhead(c);
    if (me.turning) this.turned = { ...me.turning, t: this.t };
    this.takeStock(me);
    for (const p of this.people) {
      if (p.says && this.t > p.saidT) p.says = undefined;
      if (p.givesT && this.t < p.givesT) {
        p.pose = "give";
        p.speed = approach(p.speed, 0, 4 * dt);
        p.heading += clamp(angleDelta(p.heading, headingOf(me.x - p.x, me.z - p.z)), -3 * dt, 3 * dt);
        continue;
      }
      if (p.pose === "give") p.pose = "stand";
      if (!p.real) this.walk(p, dt, me);
    }
    this.inTheWay.clear();
    for (const c of this.cars) this.drive(c, dt, me);
  }

  private takeStock(me: Presence) {
    const cars = this.cars.map((c): Body => ({ id: c.id, kind: "car", x: c.x, y: c.y, z: c.z, heading: c.heading, speed: c.speed, back: c.back, ...CAR_SIZE }));
    const self: Body = { id: "me", kind: me.mode === "foot" ? "person" : me.parked ? "thing" : me.mode, x: me.x, y: me.y, z: me.z, heading: me.heading, speed: me.speed, back: me.back, ...(me.mode === "foot" ? PERSON_SIZE : me.mode === "bike" ? (me.pushing ? PUSHED_SIZE : BIKE_SIZE) : CAR_SIZE) };
    const people = this.people.map((p): Body => ({ id: p.id, kind: "person", x: p.x, y: p.y, z: p.z, heading: p.heading, speed: p.speed, ...PERSON_SIZE }));
    this.big = me.mode === "foot" ? [...cars, ...this.still] : [...cars, ...this.still, self];
    this.bodies = [...cars, ...this.still, self, ...people];
    this.movers = me.mode === "car" ? [...this.cars, { id: "me", speed: me.speed, line: me.line, waitedS: me.waitedS, behind: me.behind, ...CAR_SIZE }] : this.cars;
  }

  /** Who has to be let through first on the way along this line? Metres until it is time to stop. */
  yieldOn(m: Mover): number {
    let stop = Infinity;
    for (const o of this.movers) if (o.id !== m.id && o.line.length && dist2(o.line[0], m.line[0]) < LOOK_M * 1.6) stop = Math.min(stop, this.settle(m, o));
    return stop;
  }

  /** Where he has just turned round in the road, and the last moment of it. */
  private turned = { x: 0, z: 0, r: 0, t: -Infinity };

  /** Who of two on wheels goes first, once that is clear. */
  private readonly firsts = new Map<string, { id: string; t: number }>();
  private settle(m: Mover, o: Mover): number {
    if (Math.min(m.long, o.long) < BIKE_SIZE.long) return giveWay(m, o);
    const pair = m.id < o.id ? `${m.id} ${o.id}` : `${o.id} ${m.id}`;
    const known = this.firsts.get(pair);
    const free = giveWay(m, o, known && this.t - known.t < 0.5 ? known.id : undefined);
    if (free < Infinity) this.firsts.set(pair, { id: o.id, t: this.t });
    else if (known?.id === m.id) known.t = this.t;
    if (this.firsts.size > 400) for (const [k, v] of this.firsts) if (this.t - v.t > 1) this.firsts.delete(k);
    return free;
  }

  /** Somebody stands where a driver wants to go. They will notice and step out of the road, to the side they are on. */
  letThrough(m: Met, line: readonly Vec2[]) {
    const i = clamp(Math.round(m.at), 0, line.length - 2);
    const r = rightOf(headingOf(line[i + 1].x - line[i].x, line[i + 1].z - line[i].z));
    const side = m.side >= 0 ? 1 : -1;
    this.inTheWay.set(m.body.id, { x: r.x * side, z: r.z * side });
  }

  /** How many metres a car still wants to come back towards whoever is behind it. One that faces him goes away from him when it backs up. */
  backing(m: Met): number {
    return m.facing > 0 ? (this.cars.find((c) => c.id === m.body.id)?.back ?? 0) : 0;
  }

  /** Is a spot taken by somebody? Also by a car that comes and could not stop before it any more. */
  taken(p: Vec3, reach: number, people = true): boolean {
    return this.bodies.some((b) => {
      if (b.id === "me" || (b.kind === "person" && !people) || Math.abs(b.y - p.y) > 3) return false;
      const f = forward(b.heading);
      const stops = (b.speed * Math.abs(b.speed)) / 6;
      return closestOnSegment(p, b, { x: b.x + f.x * stops, z: b.z + f.z * stops }).d < reach + b.long;
    });
  }

  /** Everybody near a line, as seen from it. */
  metOn(line: readonly Vec2[], y: number, except: string): Met[] {
    const out: Met[] = [];
    for (const b of this.bodies) {
      if (b.id === except || Math.abs(b.x - line[0].x) > LOOK_M + 5 || Math.abs(b.z - line[0].z) > LOOK_M + 5 || Math.abs(b.y - y) > 3) continue;
      const m = meet(line, b);
      if (m) out.push(m);
    }
    return out;
  }

  // ------------------------------------------------------------------ people

  private populate(me: Presence) {
    const first = this.t < this.fillUntil;
    for (let i = this.people.length - 1; i >= 0; i--) {
      const p = this.people[i];
      if (p.real ? this.t - p.seenAt > 90 : dist2(p, me) > 125) this.people.splice(i, 1);
    }
    for (let i = this.cars.length - 1; i >= 0; i--) {
      const c = this.cars[i];
      const d = dist2(c, me);
      if (d > 230 || ((c.waitedS > FED_UP_S || c.back) && (d > 90 || !lineOfSight(this.world, me, c)))) this.cars.splice(i, 1);
      else if (c.waitedS > c.patience && !c.back) this.turnAway(c);
      else if (c.back > 1 && c.shut >= 0 && !c.round && this.turnsHere(c)) Object.assign(c, { back: 1, round: true });
      else if ((c.waitedS > 3 || c.askedS > SEES_S) && c.short > 0 && !c.back) this.goBack(c, c.short + 0.8, -1);
    }
    const count = (r: Role) => this.people.filter((p) => p.role === r && !p.real).length;
    const want: Array<[Role, number, number, number]> = [
      ["public", this.opts.people, first ? 9 : 45, 100],
      ["hunter", this.opts.hunters, 40, 90],
      ["agent", this.opts.agents, 55, 110],
    ];
    for (const [role, n, near, far] of want) {
      for (let k = count(role), tries = 0; k < n && tries < (first ? n * 4 : 3); tries++) {
        const w = this.newWalker(role, me, near, far);
        if (!w) continue;
        // People should not pop up in plain sight.
        if (!first && dist2(w, me) < 70 && lineOfSight(this.world, me, w)) continue;
        this.people.push(w);
        k++;
      }
    }
    for (let k = this.cars.length, tries = 0; k < this.opts.cars && tries < (first ? 40 : 4); tries++) {
      const c = this.newDriver(me, first ? 25 : 90, 190);
      if (!c || this.cars.some((o) => dist2(o, c) < 14) || this.bodies.some((b) => Math.abs(b.y - c.y) < 3 && gapTo(b, { ...c, ...CAR_SIZE }) < b.long + 0.4)) continue;
      if (!first && dist2(c, me) < 120 && lineOfSight(this.world, me, c)) continue;
      this.cars.push(c);
      k++;
    }
  }

  private newWalker(role: Role, me: Vec3, near: number, far: number, name?: string): Walker | null {
    // On a scrap of path that leads nowhere they would pace up and down for ever.
    const metres = strolls(this.g);
    const stub = stubs(this.g);
    const pool = this.g.index.near(me, far).filter((e) => walkable(e) && e.kind !== "steps" && e.kind !== "crossing" && this.g.main.foot[e.a] && metres[e.a] > SCRAP_M && !stub[e.id]);
    for (let i = 0; i < 12 && pool.length; i++) {
      const e = pool[Math.floor(this.rand() * pool.length)];
      const t = this.rand();
      const a = this.g.nodes[e.a];
      const b = this.g.nodes[e.b];
      const at = { x: lerp(a.x, b.x, t), y: lerp(a.y, b.y, t), z: lerp(a.z, b.z, t) };
      const d = dist2(at, me);
      if (d < near || d > far || Math.abs(at.y - me.y) > 25 || this.big.some((b) => gapTo(at, b) < 0.4) || this.people.some((q) => dist2(at, q) < 1) || this.world.solid.near(at, 0.4).some((f) => dist2(at, f) < f.r + 0.4)) continue;
      const fromA = this.rand() < 0.5;
      const seed = Math.floor(this.rand() * 1e9);
      // A stranger after a restart must not be taken for somebody he has met.
      let id = `${role}-${seed.toString(36)}`;
      let called = name ?? NAMES[seed % NAMES.length];
      if (role === "agent") {
        const free = name ? [name] : AGENTS.map((_, k) => AGENTS[(this.agentTurn + k) % AGENTS.length]).filter((n) => !this.people.some((p) => p.name === n && p.role === "agent"));
        if (!free.length || this.people.some((p) => p.id === `agent-${free[0].toLowerCase()}`)) return null;
        this.agentTurn++;
        called = free[0];
        id = `agent-${called.toLowerCase()}`;
      }
      return {
        ...at,
        id,
        name: called,
        role,
        heading: headingOf((b.x - a.x) * (fromA ? 1 : -1), (b.z - a.z) * (fromA ? 1 : -1)),
        speed: 0,
        pose: "walk",
        seed,
        real: false,
        seenAt: this.t,
        edge: e.id,
        from: fromA ? e.a : e.b,
        along: fromA ? t * e.len : (1 - t) * e.len,
        pace: role === "hunter" ? 1.45 : 0.95 + this.rand() * 0.6,
        side: 0.2 + this.rand() * 0.9,
        pauseUntil: 0,
        tail: role === "hunter",
        visits: 0,
        called: -Infinity,
        saidT: 0,
        stuckS: 0,
        was: { x: at.x, z: at.z, t: this.t },
        push: { x: 0, z: 0 },
        asked: { ...NOBODY_ASKED },
        past: [],
        next: -1,
        comesT: -Infinity,
        aim: { x: at.x, z: at.z },
        passes: { ...NOBODY_PASSED },
        rounds: { ...NOTHING_ROUNDED },
      };
    }
    return null;
  }

  private walk(p: Walker, dt: number, me: Presence) {
    const tails = p.tail && this.trail.length > 24 && dist2(p, me) < 85;
    if (tails) p.visits = 0;
    const aside = this.makesWay(p, tails || p.visits ? me : this.pointOn(this.g.edges[p.edge], p.from, p.along, p.side));
    if (aside && (tails || p.visits)) {
      // Whoever has eyes only for him still steps out of the way when asked.
      p.speed = approach(p.speed, 1.2, 2.4 * dt);
      p.pose = "walk";
      this.towards(p, { x: p.x + aside.x * 2, z: p.z + aside.z * 2 }, dt, me);
      return;
    }
    if (tails) return this.follow(p, dt, me);
    if (p.visits && this.visit(p, dt, me)) return;
    // Nobody stands about with somebody else at their elbow.
    if (this.t < p.pauseUntil && p.pose !== "talk" && this.crowded(p, 0.6)) p.pauseUntil = 0;
    if (this.t < p.pauseUntil && !aside) {
      p.was = { x: p.x, z: p.z, t: this.t };
      p.speed = approach(p.speed, 0, 1.5 * dt);
      p.pose = p.pose === "talk" ? "talk" : "stand";
      return;
    }
    if (p.visits) this.turnTo(p, me);
    let e = this.g.edges[p.edge];
    if (this.rand() < dt * 0.006 && e.kind !== "crossing" && e.width > 1.6 && !p.visits && !aside && !this.crowded(p, 1.5)) p.pauseUntil = this.t + 3 + this.rand() * 9;

    // They know where they are going before they are at the corner, and wait there only if that is across a road.
    const left = e.len - p.along;
    if (left < 3 && (p.next < 0 || p.visits)) p.next = this.goesOn(p, e, me)?.id ?? -1;
    const over = e.kind !== "crossing" && p.next >= 0 && this.g.edges[p.next].kind === "crossing" ? this.g.edges[p.next] : null;
    if (over && left < 2.4 && !this.mayCross(crossingKey(over), me)) p.comesT = this.t;
    // Whoever stands at the kerb sets off when it has been clear for a moment.
    const wary = over !== null && left < 2.4 && this.t - p.comesT < (p.speed < 0.2 ? SURE_S : 0.01);
    if (wary) this.atKerb.set(crossingKey(over), this.t);
    if (e.kind === "crossing" && p.speed > 0.2) this.onRoad.set(crossingKey(e), this.t);
    const waits = wary && left < 1.2;
    p.speed = approach(p.speed, waits ? 0 : (p.visits ? clamp(me.speed + 0.8, p.pace, HURRY) : p.pace) * (e.kind === "steps" ? 0.5 : 1), 1.4 * dt);
    p.pose = waits && p.speed < 0.1 ? "stand" : "walk";
    if (waits && p.speed < 0.05) {
      const far = this.pointOn(over, e.a === p.from ? e.b : e.a, over.len, 0);
      p.heading += clamp(angleDelta(p.heading, headingOf(far.x - p.x, far.z - p.z)) * Math.min(1, 6 * dt), -2 * dt, 2 * dt);
    }

    // The body follows a point moving a little ahead of it, which rounds every corner.
    const lead = dist2(p, this.pointOn(e, p.from, p.along, p.side));
    p.along += p.speed * dt * (lead < 1.4 ? 1.25 : lead > 2.2 ? 0.4 : 1);
    while (p.along >= e.len) {
      p.along -= e.len;
      const node = e.a === p.from ? e.b : e.a;
      const next = p.next >= 0 ? this.g.edges[p.next] : this.goesOn(p, e, me);
      if (next) e = next;
      p.next = -1;
      p.edge = e.id;
      p.past.push(e.id);
      if (p.past.length > 40) p.past.shift();
      p.from = node;
      if (e.len <= 0.05) break;
    }
    const goal = this.pointOn(e, p.from, p.along, p.side);
    // Where streets bend, the side of the street they keep to jumps. Their eyes do not.
    const ease = dist2(p.aim, goal) > 2.5 ? 1 : Math.min(1, 6 * dt);
    p.aim = { x: lerp(p.aim.x, goal.x, ease), z: lerp(p.aim.z, goal.z, ease) };
    this.towards(p, p.aim, dt, me, aside);
    p.y += clamp(goal.y - p.y, -1.2 * dt, 1.2 * dt);
    if (p.stuckS < 2.2) return;
    // Something fills the street from house to house: back the way they came.
    p.stuckS = 0;
    p.was = { x: p.x, z: p.z, t: this.t };
    this.turnsBack(p);
    p.pauseUntil = this.t + 1 + this.rand() * 2;
  }

  /** Is somebody else as near as that? */
  private crowded(p: Walker, reach: number): boolean {
    return this.people.some((o) => o !== p && Math.abs(o.x - p.x) < reach && Math.abs(o.z - p.z) < reach && Math.abs(o.y - p.y) < 2 && dist2(o, p) < reach);
  }

  /** The street somebody takes at the end of this one. */
  private goesOn(p: Walker, e: GEdge, me: Vec3): GEdge | null {
    const node = e.a === p.from ? e.b : e.a;
    return (p.visits && this.leadsTo(node, me)) || this.nextWalkEdge(e, node, p.past);
  }

  /** Metres along the streets from him to every corner around. Worked out again now and then while somebody is on the way to him. */
  private wayTo(me: Vec3): { edge: GEdge; t: number; from: Map<number, number> } | null {
    if (this.t - this.ways.at < 1.5) return this.ways.found;
    this.ways.at = this.t;
    const here = snapToGraph(this.g, me, "foot", 30, (e) => walkable(e));
    if (!here) return (this.ways.found = null);
    const from = new Map<number, number>();
    const open: Array<[number, number]> = [[here.edge.a, here.t * here.edge.len], [here.edge.b, (1 - here.t) * here.edge.len]];
    while (open.length) {
      let i = 0;
      for (let k = 1; k < open.length; k++) if (open[k][1] < open[i][1]) i = k;
      const [node, d] = open.splice(i, 1)[0];
      if (d > 160 || from.has(node)) continue;
      from.set(node, d);
      for (const id of this.g.nodes[node].edges) {
        const e = this.g.edges[id];
        const to = e.a === node ? e.b : e.a;
        if (walkable(e) && !from.has(to)) open.push([to, d + e.len]);
      }
    }
    return (this.ways.found = { edge: here.edge, t: here.t, from });
  }

  /** The street that brings somebody at this corner nearer to him. */
  private leadsTo(node: number, me: Vec3): GEdge | null {
    const way = this.wayTo(me);
    if (!way) return null;
    let best: GEdge | null = null;
    let least = Infinity;
    for (const id of this.g.nodes[node].edges) {
      const e = this.g.edges[id];
      const d = e === way.edge ? 0 : walkable(e) ? e.len + (way.from.get(e.a === node ? e.b : e.a) ?? Infinity) : Infinity;
      if (d < least) {
        least = d;
        best = e;
      }
    }
    return best;
  }

  /** Metres to him along the streets, straight on and after turning round. */
  private bothWays(p: Walker, me: Vec3): { on: number; back: number } {
    const way = this.wayTo(me);
    if (!way) return { on: Infinity, back: Infinity };
    const e = this.g.edges[p.edge];
    if (way.edge === e) {
      const ahead = (p.from === e.a ? way.t : 1 - way.t) * e.len - p.along;
      return ahead >= 0 ? { on: ahead, back: Infinity } : { on: Infinity, back: -ahead };
    }
    return { on: e.len - p.along + (way.from.get(e.a === p.from ? e.b : e.a) ?? Infinity), back: p.along + (way.from.get(p.from) ?? Infinity) };
  }

  private walkTo(p: Walker, me: Vec3): number {
    const { on, back } = this.bothWays(p, me);
    return Math.min(on, back);
  }

  /** Turns round when the way to him is shorter in the other direction. */
  private turnTo(p: Walker, me: Vec3) {
    const { on, back } = this.bothWays(p, me);
    if (back + 0.5 >= on) return;
    this.turnsBack(p);
  }

  /** Back the way they came, from where they stand. The point they make for has been a little ahead of them. */
  private turnsBack(p: Walker) {
    const e = this.g.edges[p.edge];
    const to = p.from;
    p.from = e.a === to ? e.b : e.a;
    p.along = clamp(closestOnSegment(p, this.g.nodes[p.from], this.g.nodes[to]).t * e.len + 1, 0, e.len);
    p.next = -1;
  }

  /** The last bit: an agent walks up to him, a hunter stops where he can watch him, anybody else goes past. True while no street is needed for that. */
  private visit(p: Walker, dt: number, me: Presence): boolean {
    if (this.t > p.visits || me.mode === "car") {
      p.visits = 0;
      return false;
    }
    const d = dist2(p, me);
    const gap = p.role === "hunter" ? 14 : 1.6;
    if (d > (p.role === "hunter" ? gap : 7) || Math.abs(p.y - me.y) > 2 || !lineOfSight(this.world, p, me)) return false;
    if (p.role === "public") {
      if (d < 3) p.visits = 0;
      return false;
    }
    const near = d < gap + 0.2;
    p.speed = approach(p.speed, near ? 0 : clamp((d - gap) * 1.2 + me.speed, 0.4, HURRY), 2.4 * dt);
    if (p.role === "agent" && d < 5.5 && this.t - p.called > 6) {
      p.called = this.t;
      this.speak(p.id, "Rungent!", 1.5);
    }
    if (!near) this.towards(p, me, dt, me);
    else p.heading += clamp(angleDelta(p.heading, headingOf(me.x - p.x, me.z - p.z)), -2.5 * dt, 2.5 * dt);
    p.pose = p.speed > 0.15 ? "walk" : p.role === "hunter" ? "scan" : p.says ? "talk" : "stand";
    p.y += clamp(me.y - p.y, -1 * dt, 1 * dt);
    return true;
  }

  /**
   * Which way somebody steps for a driver who wants to get past, if they do. They make up
   * their mind once, and stay aside for a moment, or they would be in the way again at once.
   */
  private makesWay(p: Walker, goal: Vec2): Vec2 | null {
    const to = this.inTheWay.get(p.id);
    const { asked } = p;
    if (to) {
      if (this.t - asked.t > ASIDE_S || this.t - asked.since > DECIDED_S) Object.assign(asked, to, { since: this.t, across: leadsAcross(p, goal, to) });
      asked.t = this.t;
    }
    return this.t - asked.t < ASIDE_S && !asked.across ? asked : null;
  }

  /** One step towards a point, giving everybody and everything some room. */
  private towards(p: Walker, goal: Vec2, dt: number, me: Presence, aside: Vec2 | null = null) {
    const gx = goal.x - p.x;
    const gz = goal.z - p.z;
    const d = Math.hypot(gx, gz);
    if (d < 0.05 || p.speed < 0.05) {
      p.was = { x: p.x, z: p.z, t: this.t };
      return;
    }
    const away = this.shoulderRoom(p, goal, me);
    const pushed = this.keepClear(p, goal, aside, away);
    // They give way smoothly. A push that comes and goes at every step would make them tremble.
    p.push.x += (away.x - p.push.x) * Math.min(1, 6 * dt);
    p.push.z += (away.z - p.push.z) * Math.min(1, 6 * dt);
    const dx = (gx / d) * p.speed + p.push.x;
    const dz = (gz / d) * p.speed + p.push.z;
    const on = Math.hypot(dx, dz);
    const to = on < 0.3 * p.speed ? null : this.wayOn(p, { x: dx / on, z: dz / on }, { x: gx / d, z: gz / d }, Math.min(on, p.speed * 1.15) * dt);
    if (!to) {
      // Held back as hard as they walk, or nowhere to go: then they stand and wait.
      p.speed = approach(p.speed, 0, 4 * dt);
      if (p.speed < 0.3) p.pose = "stand";
    } else {
      // Stepping aside for somebody they keep facing the way they are going.
      const keeps = this.t - p.passes.t < 0.3 ? 0.5 * dt : 0;
      p.heading += clamp(angleDelta(p.heading, headingOf(to.x - p.x + (gx / d) * keeps, to.z - p.z + (gz / d) * keeps)) * Math.min(1, 10 * dt), -3.2 * dt, 3.2 * dt);
      p.x = to.x;
      p.z = to.z;
      // Shuffling about in one place is no headway.
      if (!pushed || dist2(p, p.was) > 0.4) p.was = { x: p.x, z: p.z, t: this.t };
    }
    p.stuckS = this.t - p.was.t;
  }

  /** The next step: straight there, or where a wall or a car is in the way along it. Null when there is no way at all. */
  private wayOn(p: Walker, dir: Vec2, goal: Vec2, step: number): Vec2 | null {
    const straight = { x: p.x + dir.x * step, z: p.z + dir.z * step };
    const now = this.inWall(p);
    const free = (q: Vec2) => this.inWall(q) <= now && this.big.every((b) => gapTo(q, b) >= Math.min(0.15, gapTo(p, b)));
    if (free(straight)) return straight;
    // Between a parked car and the wall there is no keeping away from either: sideways along both of them.
    const h = headingOf(dir.x, dir.z);
    const slide = (turn: number): Vec2 | null => {
      const f = forward(h + turn);
      const far = step * Math.max(0.4, Math.cos(turn));
      const q = { x: p.x + f.x * far, z: p.z + f.z * far };
      return f.x * goal.x + f.z * goal.z > 0.1 && free(q) ? q : null;
    };
    for (let turn = 0.4; turn < 1.7; turn += 0.4)
      for (const side of [1, -1]) {
        let best = slide(side * turn);
        if (!best) continue;
        // Turned no further than the wall wants it, or they would come off it and be pushed back at every other step.
        for (let shut = turn - 0.4, open = turn, i = 0; i < 4; i++) {
          const half = (shut + open) / 2;
          const q = slide(side * half);
          if (q) [best, open] = [q, half];
          else shut = half;
        }
        return best;
      }
    return null;
  }

  /** 0 where there is air all round somebody, 1 where a shoulder would be in a house, 2 where all of them would. */
  private inWall(q: Vec2): 0 | 1 | 2 {
    if (isInsideHouse(this.world, q)) return 2;
    return AROUND.some((d) => isInsideHouse(this.world, { x: q.x + d.x, z: q.z + d.z })) ? 1 : 0;
  }

  /** A hunter keeps the traveller in view and hangs back. */
  private follow(p: Walker, dt: number, me: Presence) {
    const gap = 17;
    let walked = 0;
    let i = this.trail.length - 1;
    while (i > 0 && walked < gap) {
      walked += dist2(this.trail[i], this.trail[i - 1]);
      i--;
    }
    const goal = me.mode === "foot" ? this.trail[i] : this.roadside(this.trail[i], p);
    const d = dist2(p, goal);
    const wantSpeed = d < 0.8 ? 0 : clamp(d * 0.5, 0.4, 2.1);
    p.speed = approach(p.speed, wantSpeed, 1.6 * dt);
    p.pose = p.speed > 0.15 ? "walk" : "scan";
    if (d > 0.05 && p.speed > 0.05) this.towards(p, goal, dt, me);
    else p.heading += clamp(angleDelta(p.heading, headingOf(me.x - p.x, me.z - p.z)), -2 * dt, 2 * dt);
    p.y += clamp(goal.y - p.y, -1.5 * dt, 1.5 * dt);
    // Keep the street position roughly in step for when it loses him.
    const near = this.g.index.near(p, 10).find((e) => walkable(e));
    if (near) {
      p.edge = near.id;
      p.from = near.a;
      p.along = near.len / 2;
      p.next = -1;
    }
  }

  /** Beside the street at this point, on the side somebody is on. Nobody follows a car down the middle of the road. */
  private roadside(q: Vec3, p: Vec2): Vec3 {
    const { nodes } = this.g;
    let best: GEdge | null = null;
    let least = Infinity;
    for (const e of this.g.index.near(q, 10)) {
      const { d } = closestOnSegment(q, nodes[e.a], nodes[e.b]);
      if (d < least && walkable(e)) [best, least] = [e, d];
    }
    if (!best) return q;
    const { a, b, len } = best;
    const { t } = closestOnSegment(q, nodes[a], nodes[b]);
    const [one, other] = [this.pointOn(best, a, t * len, 1.2), this.pointOn(best, b, (1 - t) * len, 1.2)];
    return dist2(p, one) < dist2(p, other) ? one : other;
  }

  private pointOn(e: GEdge, from: number, along: number, side: number): Vec3 {
    const a = this.g.nodes[from];
    const b = this.g.nodes[e.a === from ? e.b : e.a];
    const t = clamp(along / e.len, 0, 1);
    const r = rightOf(headingOf(b.x - a.x, b.z - a.z));
    // On the pavement, beside the cars or a little to the right, as far as the houses leave room for a person.
    const walk = pavementOf(e, from === e.a);
    const off =
      walk < 0
        ? -Math.min(-walk, this.roomRight(e, e.a === from ? e.b : e.a, 1 - t) - 0.45)
        : Math.min(walk || (e.kind === "road" ? e.width / 2 + 0.6 : Math.min(side, Math.max(0, e.width / 2 - 0.35))), this.roomRight(e, from, t) - 0.45);
    return { x: lerp(a.x, b.x, t) + r.x * off, y: lerp(a.y, b.y, t), z: lerp(a.z, b.z, t) + r.z * off };
  }

  /** Metres from the middle of a street to the houses on the right. Houses do not move, so every street is measured once. */
  private roomRight(e: GEdge, from: number, t: number): number {
    let known = ROOM.get(this.world);
    if (!known) ROOM.set(this.world, (known = new Map()));
    const key = e.id * 2 + (from === e.a ? 0 : 1);
    let room = known.get(key);
    if (!room) {
      const a = this.g.nodes[from];
      const b = this.g.nodes[e.a === from ? e.b : e.a];
      const r = rightOf(headingOf(b.x - a.x, b.z - a.z));
      const n = Math.max(1, Math.ceil(e.len / 1.5));
      const far = Math.max(e.width / 2 + 0.6, Math.abs(pavementOf(e, true)), Math.abs(pavementOf(e, false))) + 0.9;
      const free = Array.from({ length: n + 1 }, (_, i) => toWall(this.world, { x: lerp(a.x, b.x, i / n), z: lerp(a.z, b.z, i / n) }, r, far));
      // The least of its neighbours counts, too. In between it changes evenly, or people would zigzag along a slanting wall.
      room = free.map((m, i) => Math.min(m, free[i - 1] ?? m, free[i + 1] ?? m));
      known.set(key, room);
    }
    const i = Math.min(room.length - 2, Math.floor(t * (room.length - 1)));
    return lerp(room[i], room[i + 1], t * (room.length - 1) - i);
  }

  private shoulderRoom(p: Walker, goal: Vec2, me: Presence): Vec2 {
    const out = { x: 0, z: 0 };
    if (me.mode === "foot") pushApart(out, p, me, 1.15, 1.6);
    for (const o of this.people) if (o !== p && Math.abs(o.x - p.x) < 0.9 && Math.abs(o.z - p.z) < 0.9) pushApart(out, p, o, 0.8, 0.9);
    this.stepAside(p, goal, me, out);
    // Lamps and trees do not step aside, so slide past them on the nearer side.
    const r = rightOf(headingOf(goal.x - p.x, goal.z - p.z));
    for (const f of this.world.solid.near(p, 0.8)) {
      const d = dist2(p, f);
      const reach = f.r + 0.75;
      if (d >= reach) continue;
      const k = ((reach - d) / reach) * 3.2 * ((f.x - p.x) * r.x + (f.z - p.z) * r.z > 0 ? -1 : 1);
      out.x += r.x * k;
      out.z += r.z * k;
    }
    return out;
  }

  /**
   * People see each other coming, and see who stands there. A few metres before they step aside, to the
   * side that is nearer, in case of doubt to the right, and they stay with that until they are past.
   */
  private stepAside(p: Walker, goal: Vec2, me: Presence, out: Vec2) {
    const h = headingOf(goal.x - p.x, goal.z - p.z);
    const f = forward(h);
    const r = rightOf(h);
    const met: { id: string; t: number; beside: number; room: number; ahead: number; stands: boolean; side: number }[] = [];
    let short = 0;
    const meet = (id: string, o: Vec2 & { heading: number; speed: number; passes?: Walker["passes"] }, room: number) => {
      const x = o.x - p.x;
      const z = o.z - p.z;
      const ahead = x * f.x + z * f.z;
      if (ahead < 0.1 || ahead > SEES_M) return;
      const v = forward(o.heading);
      const closing = p.speed - o.speed * (v.x * f.x + v.z * f.z);
      if (closing < 0.25) return;
      const t = Math.max(0, ahead - 0.3) / closing;
      const beside = x * r.x + z * r.z + o.speed * (v.x * r.x + v.z * r.z) * t;
      // Somebody who comes towards them may have made up their mind already.
      const { passes } = o;
      const side = passes?.id === p.id && this.t - passes.t < 0.3 && v.x * f.x + v.z * f.z < -0.5 ? passes.side : 0;
      if (t < 3 && Math.abs(beside) < room) met.push({ id, t, beside, room, ahead, stands: o.speed < 0.2, side });
      // Right in front of somebody they stop short.
      if (ahead < 0.95 && Math.abs(x * r.x + z * r.z) < 0.45) short = Math.max(short, clamp((0.95 - ahead) / 0.4, 0, 1));
    };
    for (const o of this.people) if (o !== p && Math.abs(o.x - p.x) < SEES_M && Math.abs(o.z - p.z) < SEES_M && Math.abs(o.y - p.y) < 2) meet(o.id, o, 0.8);
    if (me.mode === "foot" && dist2(p, me) < SEES_M && Math.abs(me.y - p.y) < 2) meet("me", me, 0.95);
    out.x -= f.x * short * p.speed;
    out.z -= f.z * short * p.speed;
    if (!met.length) return;
    // Whom they are already walking round comes first, or the two of a pair would take turns.
    const { id, t, beside, room, ahead, stands, side: theirs } = met.reduce((a, b) => (b.id === p.passes.id || (a.id !== p.passes.id && b.t < a.t) ? b : a));
    // So far to that side, and they are past.
    const need = (side: number) => room + side * beside;
    const free = (side: number, less = 0) => {
      const m = Math.min(1.2, need(side) - less);
      return m <= 0 || this.canStand(p, { x: p.x + r.x * side * m, z: p.z + r.z * side * m });
    };
    const kept = p.passes.id === id && this.t - p.passes.t < 0.5;
    let side = kept ? p.passes.side : theirs || (beside > 0.08 ? -1 : 1);
    // Where it is narrow they stay on the side they are on, a little nearer than they would like.
    if (!free(side, kept ? 0.3 : 0)) side = free(-side) ? -side : free(side, 0.3) ? side : 0;
    if (!side) {
      // No way past in a narrow passage: they wait behind whoever stands there.
      const back = stands ? p.speed * clamp((1.4 - ahead) / 0.6, 0, 1.2) : 0;
      out.x -= f.x * back;
      out.z -= f.z * back;
      return;
    }
    p.passes = { id, side, t: this.t };
    const pace = Math.min(0.9, (1.3 * Math.max(0, need(side))) / Math.max(0.5, t));
    out.x += r.x * side * pace;
    out.z += r.z * side * pace;
  }

  /** No house there, and not beyond the parapet of a bridge. */
  private canStand(p: Walker, at: Vec2): boolean {
    if (this.inWall(at)) return false;
    const e = this.g.edges[p.edge];
    if (!e?.bridge) return true;
    const off = (q: Vec2) => closestOnSegment(q, this.g.nodes[e.a], this.g.nodes[e.b]).d;
    return off(at) < e.width / 2 - 0.2 || off(at) < off(p);
  }

  /** Round everything bigger than a person, and out of the way of whoever wants to drive past. Did it have to push? */
  private keepClear(p: Walker, goal: Vec2, aside: Vec2 | null, out: Vec2): boolean {
    let pushed = false;
    const d = Math.max(0.05, dist2(p, goal));
    const on = { x: (goal.x - p.x) / d, z: (goal.z - p.z) / d };
    for (const b of this.big) {
      if (Math.abs(b.x - p.x) > 8 || Math.abs(b.z - p.z) > 8 || Math.abs(b.y - p.y) > 2.5) continue;
      const near = gapTo(p, b);
      if (near > 0.8) continue;
      pushed = true;
      const n = outOf(p, b);
      const k = clamp((0.8 - near) / 0.8, 0, 1.5) * 2.3;
      out.x += n.x * k;
      out.z += n.z * k;
      // Where it is in their way they walk round it. They choose the shorter way once, and stay with it.
      const kept = p.rounds.id === b.id && this.t - p.rounds.t < 0.5 ? p.rounds.way : 0;
      const way = wayRound(p, on, b, (q) => this.inWall(q) > 0, kept);
      if (!way) continue;
      p.rounds = { id: b.id, way, t: this.t };
      const t = { x: -n.z * p.rounds.way, z: n.x * p.rounds.way };
      // What drives is let past, however long that takes, and nobody runs along with it.
      const f = forward(b.heading);
      if (Math.abs(b.speed) > 0.5 && (t.x * f.x + t.z * f.z) * b.speed > 0.05) {
        p.was = { x: p.x, z: p.z, t: this.t };
        continue;
      }
      const go = Math.max(0, 0.95 - (on.x * t.x + on.z * t.z)) * p.speed;
      out.x += t.x * go;
      out.z += t.z * go;
    }
    if (aside) {
      pushed = true;
      out.x += aside.x * 1.6;
      out.z += aside.z * 1.6;
    }
    return pushed;
  }

  private nextWalkEdge(cur: GEdge, node: number, past: readonly number[]): GEdge | null {
    const a = this.g.nodes[cur.a === node ? cur.b : cur.a];
    const v = this.g.nodes[node];
    const h = headingOf(v.x - a.x, v.z - a.z);
    const stub = stubs(this.g);
    let best: GEdge | null = null;
    let bestScore = -Infinity;
    for (const id of v.edges) {
      if (id === cur.id) continue;
      const e = this.g.edges[id];
      if (!walkable(e)) continue;
      const o = this.g.nodes[e.a === node ? e.b : e.a];
      const turn = Math.abs(angleDelta(h, headingOf(o.x - v.x, o.z - v.z)));
      // Nobody goes round and round a monument.
      const score = -turn * 0.8 + this.rand() * 1.8 - (e.kind === "steps" ? 0.7 : 0) - (e.kind === "service" ? 0.6 : 0) - (past.includes(id) ? 1.5 : 0) - (stub[id] ? 4 : 0);
      if (score > bestScore) {
        bestScore = score;
        best = e;
      }
    }
    return best ?? cur;
  }

  /** Is it safe for a passer-by to step into the road here? */
  private mayCross(key: string, me: Presence): boolean {
    for (const c of this.crossings.values()) {
      if (c.key !== key || c.type !== "signals") continue;
      const light = this.walkLight(key);
      return light.green && light.leftS > 5;
    }
    return Math.min(this.carGap(key), this.hisGap(key, me)) > 6;
  }

  /** Somebody stands at the kerb here and would like to cross. */
  waitsAt(key: string): boolean {
    return this.t - (this.atKerb.get(key) ?? -Infinity) < 0.3;
  }

  /** Somebody is just crossing here. */
  crosses(key: string): boolean {
    return this.t - (this.onRoad.get(key) ?? -Infinity) < 0.3;
  }

  /** Seconds until the traveller drives over this crossing. Somebody he stops for need not wait. */
  private hisGap(key: string, me: Presence): number {
    if (me.mode === "foot" || me.parked || me.yields === key) return Infinity;
    const f = forward(me.heading);
    let gap = Infinity;
    for (const c of this.crossings.values()) {
      if (c.key !== key) continue;
      const n = this.g.nodes[c.node];
      const d = dist2(me, n);
      const at = me.line.findIndex((p) => dist2(p, n) < 3);
      // His next metres are known. From further off it only shows that he comes this way.
      if (at < 0 && (d < me.line.length || d > 70 || (n.x - me.x) * f.x + (n.z - me.z) * f.z < 0.9 * d)) continue;
      const free = (at < 0 ? d : at) - 2.5;
      // After a while it is his turn.
      if (me.speed < 0.4) gap = free > 0 && (me.waitedS < LETS_S || me.behind) ? gap : 0;
      else gap = Math.min(gap, Math.max(0, free) / me.speed);
    }
    return gap;
  }

  // ------------------------------------------------------------------ cars

  private newDriver(me: Vec3, near: number, far: number): Driver | null {
    const pool = this.g.index.near(me, far).filter((e) => (drivesOn(this.g, e, e.a) || drivesOn(this.g, e, e.b)) && e.kind === "road" && e.len > 8);
    for (let i = 0; i < 10 && pool.length; i++) {
      const e = pool[Math.floor(this.rand() * pool.length)];
      const wish = this.rand() < 0.5 ? e.a : e.b;
      const from = drivesOn(this.g, e, wish) ? wish : e.a === wish ? e.b : e.a;
      const along = this.rand() * e.len;
      const at = this.lanePoint(e, from, along);
      const d = dist2(at, me);
      if (d < near || d > far) continue;
      const a = this.g.nodes[from];
      const b = this.g.nodes[e.a === from ? e.b : e.a];
      return { ...at, ...CAR_SIZE, id: `car-${++this.serial}`, heading: headingOf(b.x - a.x, b.z - a.z), speed: e.carSpeed * 0.6, steer: 0, pedal: 0, freeS: 0, braking: false, seed: Math.floor(this.rand() * 1e9), edge: e.id, from, along, polite: this.rand(), give: 0, line: [at], waitedS: 0, behind: null, past: [], back: 0, shut: -1, short: 0, askedS: 0, calm: false, patience: QUEUE_S, lets: null, letsS: 0 };
    }
    return null;
  }

  /** Which way a street runs for somebody who comes from this end. */
  private way(e: GEdge, from: number): number {
    const a = this.g.nodes[from];
    const b = this.g.nodes[e.a === from ? e.b : e.a];
    return headingOf(b.x - a.x, b.z - a.z);
  }

  /** Where the lane runs, `give` metres to the right of its middle. */
  private lanePoint(e: GEdge, from: number, along: number, give = 0): Vec3 {
    const a = this.g.nodes[from];
    const b = this.g.nodes[e.a === from ? e.b : e.a];
    const t = clamp(along / e.len, 0, 1);
    const r = rightOf(headingOf(b.x - a.x, b.z - a.z));
    const { lane, left, right } = this.lane(e, from, along);
    const off = lane + clamp(give, -left, right);
    return { x: lerp(a.x, b.x, t) + r.x * off, y: lerp(a.y, b.y, t), z: lerp(a.z, b.z, t) + r.z * off };
  }

  /** The middle of the right-hand lane, metres right of the middle of the street, and how far a car can move over from there. Widths on the map are guesses, house walls are not. */
  private lane(e: GEdge, from: number, along: number): Room & { lane: number } {
    const free = e.width / 2 - CAR_SIZE.wide - 0.1;
    let lane = e.carDir === 0 ? clamp(e.width / 4, 0.4, 2) : besideOther(this.g, e, from, along / e.len);
    let [lo, hi] = [-Math.max(free, -lane), Math.max(free, lane)];
    if (!e.passage && !e.throughHouse && !e.underground) {
      const t = clamp(along / e.len, 0, 1);
      const air = CAR_SIZE.wide + 0.15;
      hi = Math.min(hi, this.roomRight(e, from, t) - air);
      lo = Math.max(lo, air - this.roomRight(e, e.a === from ? e.b : e.a, 1 - t));
      if (lo > hi) lo = hi = (lo + hi) / 2;
    }
    lane = clamp(lane, lo, hi);
    return { lane, left: lane - lo, right: hi - lane };
  }

  /** The room a driver has beside something that stands ahead: from where it begins to where it ends. */
  private roomBeside(c: Driver, m: Met): Room {
    const out = { left: Infinity, right: Infinity };
    for (const at of [m.at - m.long, m.at, m.at + m.long]) {
      const p = c.line[clamp(Math.round(at), 0, c.line.length - 1)];
      const { left, right } = p.edge === undefined ? this.lane(this.g.edges[c.edge], c.from, c.along) : this.lane(this.g.edges[p.edge], p.from!, p.along!);
      out.left = Math.min(out.left, left);
      out.right = Math.min(out.right, right);
    }
    return out;
  }

  /** The next metres a driver will take, from where the car is. */
  private roadAhead(c: Driver, reach = LOOK_M): RoadPoint[] {
    let e = this.g.edges[c.edge];
    let from = c.from;
    let along = c.along;
    let h = this.way(e, from);
    const aim = this.lanePoint(e, from, along, c.give);
    const lead = dist2(c, aim);
    // Round a corner the line itself says which way it goes; moving over in a straight street the street does.
    const straight = Math.abs(angleDelta(c.heading, h)) < 0.6 ? h : undefined;
    const out: RoadPoint[] = [{ x: c.x, z: c.z, h: straight }];
    for (let k = 1; k < Math.min(lead, 12); k++) out.push({ x: lerp(c.x, aim.x, k / lead), z: lerp(c.z, aim.z, k / lead), h: straight, edge: e.id, from, along });
    along += Math.max(0, out.length - lead); // every point is a metre after the one before it
    for (; out.length < reach; along += 1) {
      while (along > e.len) {
        const node = e.a === from ? e.b : e.a;
        const next = this.nextCarEdge(e, node, true, c.shut);
        if (!next) return out;
        along -= e.len;
        from = node;
        e = next;
        h = this.way(e, from);
      }
      const p = this.lanePoint(e, from, along, c.give);
      out.push({ x: p.x, z: p.z, h, edge: e.id, from, along });
    }
    return out;
  }

  /** The same street always continues the same way, so predictions match what drivers then do. */
  private nextCarEdge(cur: GEdge, node: number, predict = false, shut = -1): GEdge | null {
    const id = `${cur.id}:${node}:${shut}`;
    let best = this.turns.get(id);
    if (best === undefined) {
      best = this.bestTurn(cur, node, shut, true) ?? this.bestTurn(cur, node, shut, false) ?? this.bestTurn(cur, node, -1, false);
      this.turns.set(id, best);
    }
    return best ?? (predict ? null : cur.carDir === 0 ? cur : null);
  }

  /** `on`: only into streets that lead somewhere. Whoever stands in one that does not has to take what there is. */
  private bestTurn(cur: GEdge, node: number, shut: number, on: boolean): GEdge | null {
    const a = this.g.nodes[cur.a === node ? cur.b : cur.a];
    const v = this.g.nodes[node];
    const h = headingOf(v.x - a.x, v.z - a.z);
    let best: GEdge | null = null;
    let bestScore = -Infinity;
    for (const id of v.edges) {
      if (id === cur.id || id === shut) continue;
      const e = this.g.edges[id];
      if (on ? !drivesOn(this.g, e, node) : !e.car || e.underground || !this.g.main.car[e.a] || !this.g.main.car[e.b]) continue;
      if (e.carDir !== 0 && (e.carDir === 1 ? e.a : e.b) !== node) continue;
      const o = this.g.nodes[e.a === node ? e.b : e.a];
      const turn = Math.abs(angleDelta(h, headingOf(o.x - v.x, o.z - v.z)));
      if (on && turn >= HAIRPIN) continue;
      const taste = (hashString(`${cur.key}${e.key}`) % 100) / 100;
      // Two cars cannot pass each other in a lane, so everybody uses it in the same direction if there is a choice.
      const against = e.carDir === 0 && e.width < 4.2 && (hashString(e.way?.id ?? e.key) % 2 === 0) !== (e.a === node);
      const score = -turn + taste * 0.8 - (e.kind === "service" ? 2 : 0) - (e.kind === "living" ? 0.8 : 0) - (against ? 3 : 0);
      if (score > bestScore) {
        bestScore = score;
        best = e;
      }
    }
    return best;
  }

  /** No way through, in plain sight. Turn round where there is room for that; elsewhere back out, as everybody does. */
  private turnAway(c: Driver) {
    c.waitedS = 0;
    // It wanted to turn round here and could not: not again, or it would change its mind for ever.
    if (!this.halfRound(c) && this.turnsHere(c)) this.about(c);
    // In a queue there is no room for it: then one after the other backs out, the last one first.
    else this.goBack(c, BACK_M, c.edge);
  }

  /** Can a car turn round right here in one go, and is there anywhere to go then? */
  private turnsHere(c: Driver): boolean {
    const e = this.g.edges[c.edge];
    const r = rightOf(c.heading);
    const middle = { x: c.x - r.x * CIRCLE.turn, z: c.z - r.z * CIRCLE.turn };
    const swept = (turned: number) => {
      const out = rightOf(c.heading - turned);
      return { x: middle.x + out.x * CIRCLE.sweep, z: middle.z + out.z * CIRCLE.sweep };
    };
    return (
      drivesOn(this.g, e, e.a === c.from ? e.b : e.a) &&
      !this.bodies.some((b) => b.id !== c.id && b.kind !== "person" && Math.abs(b.y - c.y) < 2.5 && gapTo(middle, b) < CIRCLE.sweep + (b.back ? COMES_M : 0)) &&
      toWall(this.world, c, { x: -r.x, z: -r.z }, TURN_M) >= TURN_M &&
      SWEPT.every((turned) => !isInsideHouse(this.world, swept(turned)))
    );
  }

  /** Is it turning round and still points the old way? */
  private halfRound(c: Driver): boolean {
    return !c.past.length && Math.abs(angleDelta(this.way(this.g.edges[c.edge], c.from), c.heading)) > Math.PI / 2;
  }

  /** From now on it goes along its street the other way. */
  private about(c: Driver) {
    const e = this.g.edges[c.edge];
    Object.assign(c, { from: e.a === c.from ? e.b : e.a, along: clamp(e.len - c.along, 0, e.len), past: [], behind: null });
  }

  /** Into reverse for so many metres. `shut` is the street that is no use, -1 when it only needs room to steer round something. */
  private goBack(c: Driver, metres: number, shut: number) {
    // What is behind it is the street it wanted to leave by.
    if (this.halfRound(c)) this.about(c);
    // `along` runs ahead of the car. For going backwards it has to be where the car really is.
    const { edge, from, along, past } = this.whereIs(c);
    const room = this.lane(this.g.edges[edge], from, along);
    // Straight back from where it stands, in whichever part of the street that is.
    const give = clamp(this.inLane(c)?.off ?? c.give, -room.left, room.right);
    const before = c.past.slice(0, past);
    // Further back than anybody saw it come from: as the street runs, then.
    let known = before.reduce((sum, p) => sum + this.g.edges[p.edge].len, along);
    for (let first = before[0] ?? { edge, from }; known < metres && before.length < 40; ) {
      const e = this.g.edges[first.edge];
      const origin = cameFrom(this.g, e, first.from) ?? cameFrom(this.g, e, first.from, HAIRPIN);
      if (!origin) break;
      first = { edge: origin.edge.id, from: origin.from };
      before.unshift(first);
      known += origin.edge.len;
    }
    Object.assign(c, { edge, from, along, give, past: before, back: metres, shut, round: false, short: 0, askedS: 0, behind: null, calm: false });
  }

  /** The street a car really is in, which may be one before the street it steers for, and how many it had been through by then. */
  private whereIs(c: Driver): { edge: number; from: number; along: number; past: number } {
    let stand = { edge: c.edge, from: c.from };
    let at = this.standsAt(c, stand);
    let past = c.past.length;
    for (let i = past - 1; i >= Math.max(0, c.past.length - 3); i--) {
      const before = this.standsAt(c, c.past[i]);
      if (before.d < at.d - 0.3) [stand, at, past] = [c.past[i], before, i];
    }
    return { edge: stand.edge, from: stand.from, along: at.along, past };
  }

  /** How far a car really is to the right of the middle of its lane, and how it points. Null in the middle of a bend, where the two streets would disagree. */
  private inLane(c: Driver): { off: number; yaw: number } | null {
    const { edge, from, along } = this.whereIs(c);
    const e = this.g.edges[edge];
    const a = this.g.nodes[from];
    const h = this.way(e, from);
    if (Math.abs(angleDelta(h, this.way(this.g.edges[c.edge], c.from))) > 0.35) return null;
    const r = rightOf(h);
    return { off: (c.x - a.x) * r.x + (c.z - a.z) * r.z - this.lane(e, from, along).lane, yaw: clamp(angleDelta(h, c.heading), -0.6, 0.6) };
  }

  private standsAt(p: Vec2, s: { edge: number; from: number }): { along: number; d: number } {
    const e = this.g.edges[s.edge];
    const hit = closestOnSegment(p, this.g.nodes[s.from], this.g.nodes[e.a === s.from ? e.b : e.a]);
    return { along: hit.t * e.len, d: hit.d };
  }

  /** What lies behind a car that backs out, one point a metre. */
  private roadBehind(c: Driver): Vec2[] {
    const out: Vec2[] = [{ x: c.x, z: c.z }];
    let { edge, from, along } = c;
    let i = c.past.length;
    while (out.length < 12) {
      along -= 1;
      while (along < 0) {
        const p = c.past[--i];
        if (!p) {
          // No further than this, but its tail sticks out behind: it looks there as well.
          const end = out[out.length - 1];
          const f = forward(this.way(this.g.edges[edge], from));
          for (let k = 1; k <= 4; k++) out.push({ x: end.x - f.x * k, z: end.z - f.z * k });
          return out;
        }
        ({ edge, from } = p);
        along += this.g.edges[edge].len;
      }
      const p = this.lanePoint(this.g.edges[edge], from, along, c.give);
      out.push({ x: p.x, z: p.z });
    }
    return out;
  }

  /** Backwards at walking pace to a corner where another way is open, and a car's length past it, so as to turn in there. */
  private backOut(c: Driver, dt: number) {
    const met = c.line.length > 1 ? this.metOn(c.line, c.y, c.id) : [];
    const near = met.some((m) => inTheBack(m, c) || backsBeside(m, c));
    const was = c.along;
    c.speed = approach(c.speed, near ? 0 : -Math.min(BACK_V, 0.25 + Math.sqrt(2 * c.back), backPace(met, c)), 1.3 * dt);
    const gone = Math.abs(c.speed) * dt;
    let e = this.g.edges[c.edge];
    let at = this.lanePoint(e, c.from, c.along, c.give);
    const street = forward(this.way(e, c.from));
    // `along` keeps abreast of the car.
    const over = (c.x - at.x) * street.x + (c.z - at.z) * street.z;
    c.along -= gone * (over > 0.3 ? 0.6 : over < -0.3 ? 1.4 : 1);
    c.back = Math.max(0.01, c.back - gone);
    c.braking = near;
    c.waitedS = near ? c.waitedS + dt : 0;
    if (c.along < 0) {
      const p = c.past.pop();
      if (p) {
        // Is there another way at the corner behind it? Then a little further, and forwards again.
        const node = c.from;
        const other = c.shut >= 0 && this.bestTurn(this.g.edges[p.edge], node, c.edge, true);
        if (other) [c.shut, c.back] = [c.edge, Math.min(c.back, 5.5)];
        Object.assign(c, p);
        e = this.g.edges[c.edge];
        c.along += e.len;
      } else c.along = 0;
    }
    // Almost there, or nobody behind it makes room and it only wanted to steer round something: this is as far back as it goes.
    const enough = near && (c.back < 0.3 || (c.waitedS > AS_FAR_S && (c.shut < 0 || this.freeAhead(c))));
    if (enough || c.back <= 0.02 || (c.along === 0 && was === 0)) {
      // Forwards again, behind a point a few metres ahead. Whoever had nowhere to go waits for the street to open.
      const turns = c.round && this.turnsHere(c);
      Object.assign(c, { back: 0, round: false, speed: 0, waitedS: 0, along: c.along + leadAt(0) });
      if (turns) this.about(c);
      return;
    }
    // Like driving forwards, only that the tail goes first: it steers for a point a few metres behind.
    const aim = c.line[Math.min(3, c.line.length - 1)];
    const bend = clamp(angleDelta(c.heading, headingOf(c.x - aim.x, c.z - aim.z)) * 0.6, -0.22, 0.22);
    const heading = c.heading + bend * gone;
    const f = forward(heading);
    const next = { ...CAR_SIZE, x: c.x - f.x * gone, z: c.z - f.z * gone, heading };
    // The nose swings out when the tail turns in. If it would touch somebody, then straight back first.
    const go = [next, straightOn({ ...CAR_SIZE, x: c.x, z: c.z, heading: c.heading }, -gone)].find((p) => !scrapes(c, p, met));
    Object.assign(c, go ?? { speed: 0, waitedS: c.waitedS + dt });
    at = this.lanePoint(e, c.from, c.along, c.give);
    c.y += clamp(at.y - c.y, -2 * dt, 2 * dt);
    c.steer = approach(c.steer, -Math.atan(bend * 2.5), 1.5 * dt);
  }

  /** Whatever it stood behind when it began to back up has gone. */
  private freeAhead(c: Driver): boolean {
    const reach = CAR_SIZE.long + FREE_M;
    return !this.metOn(this.roadAhead(c, reach), c.y, c.id).some((m) => standsThere(m) && m.at - m.long < reach && Math.abs(m.side) < CAR_SIZE.wide + m.wide);
  }

  /** Metres until this driver has to stand still for a crossing ahead. */
  private stopAtCrossing(c: Driver, me: Presence): number {
    let from = c.from;
    let e = this.g.edges[c.edge];
    let d = e.len - c.along;
    for (let hop = 0; hop < 5 && d < 45; hop++) {
      const node = e.a === from ? e.b : e.a;
      const cp = this.crossings.get(node);
      if (cp) {
        const someoneOn = me.on === cp.key || this.crosses(cp.key);
        // Most drivers let people cross who wait at a zebra, unless they are too close to stop or have done so for a while.
        const kind = cp.type !== "signals" && c.polite > (cp.type === "zebra" ? 0.15 : 0.75) && c.speed ** 2 < 8 * Math.max(0, d - 4.2) + 1 && (c.letsS < LETS_S || c.lets !== cp.key);
        const waits = kind && (me.waitingAt === cp.key || this.waitsAt(cp.key));
        const red = cp.type === "signals" && this.walkLight(cp.key).green;
        // Already on it when somebody comes along: clear it, do not park there.
        if ((someoneOn || waits || red) && d > 2.6) {
          if (c.lets !== cp.key) Object.assign(c, { lets: cp.key, letsS: 0 });
          return d - 4.2;
        }
      }
      const next = this.nextCarEdge(e, node, true, c.shut);
      if (!next) break;
      from = node;
      e = next;
      d += e.len;
    }
    return Infinity;
  }

  /** Is this car waiting at a crossing? */
  queues(id: string | null | undefined): boolean {
    return !!id && this.cars.some((c) => c.id === id && c.calm);
  }

  /** Somebody turns round in the road: how far this car may go before it would be in the way, or, below zero, how much too close it has come. */
  private shortOf(c: Driver, patch: Vec2 & { r: number }): number {
    const near = patch.r + 2 * CAR_SIZE.long + 0.6;
    const d = dist2(c, patch);
    if (d >= near) {
      const i = c.line.findIndex((p) => dist2(p, patch) < near);
      return i < 0 ? Infinity : Math.max(0, i - 1);
    }
    const next = c.line[Math.min(3, c.line.length - 1)];
    const goes = c.speed > 1 && d < patch.r + CAR_SIZE.long;
    return goes || (next && dist2(next, patch) > d) ? Infinity : d - near;
  }

  /** The same for somebody ahead who wants to back up: his reversing lights are on. */
  private behindOf(c: Driver, me: Presence): number {
    const f = forward(c.heading);
    const g = forward(me.heading);
    // Whoever is just turning round or into another street is on the way out already.
    const goes = forward(this.way(this.g.edges[c.edge], c.from));
    if (goes.x * g.x + goes.z * g.z < 0.5 || (c.x - me.x) * g.x + (c.z - me.z) * g.z > 0) return Infinity;
    let room = Infinity;
    for (const p of me.line.slice(0, Math.ceil(me.back!) + 1)) {
      const x = p.x - c.x;
      const z = p.z - c.z;
      if (Math.abs(x * f.z - z * f.x) < 2 * CAR_SIZE.wide + 0.3) room = Math.min(room, x * f.x + z * f.z - 2 * CAR_SIZE.long - 1.2);
    }
    return room;
  }

  private drive(c: Driver, dt: number, me: Presence) {
    if (c.back) return this.backOut(c, dt);
    let e = this.g.edges[c.edge];
    const crossing = this.stopAtCrossing(c, me);
    const met = this.metOn(c.line, c.y, c.id);
    for (const m of met) if (standsThere(m)) m.room = this.roomBeside(c, m);
    const lead = dist2(c, this.lanePoint(e, c.from, c.along, c.give));
    const swing = swingAt(c.speed);
    const now = met.length ? this.inLane(c) : null;
    // From a standstill it will not get much faster than this before it is past.
    const v = Math.max(1.2, c.speed);
    const pass = passBy({ ...CAR_SIZE, give: c.give, ...now, lead, speed: c.speed, waitedS: c.waitedS, swing: swingAt(v), bend: Math.min(0.22, 3 / (v * v)), ease: leadAt(v) }, met, this.lane(e, c.from, c.along));
    // The next car in front, or he himself, may want to come back. A little, and it gets that much room; all the way out, and there is no getting through here.
    const front = pass.behind && pass.behind.facing > 0 && this.cars.find((o) => o.id === pass.behind!.body.id);
    const his = me.back && me.mode === "car" && !front ? this.behindOf(c, me) : Infinity;
    const comes = front ? front.back : his < Infinity ? me.back! : 0;
    const out = comes > LITTLE_M;
    const room = front && comes && !out ? pass.behind!.at - pass.behind!.long - CAR_SIZE.long - comes - 0.3 : his;
    const turning = this.t - this.turned.t < LEAVES_S ? this.turned : null;
    const clear = Math.min(room, turning ? this.shortOf(c, turning) : Infinity);
    // He turns round there and needs all of the road. Whoever waits for him does so in his own lane.
    if (turning && clear < Infinity) pass.give = Math.max(0, pass.give);
    // Nobody moves up to a car that is about to come back.
    const others = Math.min(pass.stop, this.yieldOn(c), c.speed < 0.2 && clear < 2 ? 0 : Math.max(0, clear));
    for (const m of pass.asking) this.letThrough(m, c.line);
    // Moving over: the point it steers for goes to the side as far as the car can swing. At walking pace the wheel is turned quickly.
    c.give = now ? approach(c.give, now.off + clamp(pass.give - now.off, -swing * lead, swing * lead), Math.max(1.8, swing * c.speed) * dt) : approach(c.give, pass.give, swing * c.speed * dt);

    const stopIn = Math.min(crossing, others);
    let target = Math.min(e.carSpeed * 0.8, 11, pass.max, 11 - 13 * clamp(Math.abs(c.steer), 0, 0.55), bendPace(c.line, 0));
    const braking = stopIn < Infinity && c.speed * c.speed > 2 * 2.2 * Math.max(0.05, stopIn - 1.5);
    if (stopIn < 0.4) target = 0;
    else if (stopIn < Infinity) target = Math.min(target, Math.sqrt(4 * stopIn));
    c.speed = press(c, c.speed, target, dt, 1.8, braking ? 5.5 : 3, c.waitedS > 6);
    c.braking = braking || target < c.speed - 0.2;
    const by = c.speed < 0.2 && pass.stop < 1 ? pass.behind?.body : undefined;
    c.behind = by?.id ?? null;
    // Making room comes before letting people cross: they would wait for him, and he for them.
    const asked = clear < 0 || (out && others < 1);
    c.askedS = asked ? c.askedS + dt : 0;
    c.calm = c.speed < 0.2 && !asked && (crossing < 1 || this.queues(c.behind));
    c.waitedS = c.calm || c.speed > 0.5 ? 0 : c.speed < 0.2 && others < 1 ? c.waitedS + dt : c.waitedS;
    // Held up by others the time he gives people to cross does not run.
    if (c.speed > 1.5 || others < 2) c.letsS = 0;
    else if (c.speed < 0.2 && crossing < 1) c.letsS += dt;
    // Whoever stands across the road is mostly just about to go.
    c.short = clear < 0 ? (out ? 0 : -clear) : by && Math.abs(by.speed) < 0.2 && (by.kind === "thing" || (by.kind !== "person" && c.waitedS > FED_UP_S)) ? pass.short : 0;
    c.patience = asked && out ? 2 : !by || clear < 1 ? QUEUE_S : by.kind === "thing" ? FED_UP_S : by.kind === "car" && pass.behind!.facing < -0.5 ? FED_UP_S * 2 : QUEUE_S;

    // The car follows a point running a few metres ahead of it in the lane.
    const ahead = leadAt(c.speed);
    c.along += c.speed * dt * (lead < ahead - 0.5 ? 1.35 : lead > ahead + 0.7 ? 0.3 : 1);
    while (c.along >= e.len) {
      const node = e.a === c.from ? e.b : e.a;
      const next = this.nextCarEdge(e, node, false, c.shut);
      if (!next) {
        c.x = 1e7; // end of the known world: recycled by populate()
        return;
      }
      c.along -= e.len;
      c.past.push({ edge: c.edge, from: c.from });
      if (c.past.length > 8) c.past.shift();
      if (next.id !== c.shut) c.shut = -1; // round another corner, and the blocked street is forgotten
      e = next;
      c.edge = e.id;
      c.from = node;
    }
    const aim = this.lanePoint(e, c.from, c.along, c.give);
    const err = angleDelta(c.heading, headingOf(aim.x - c.x, aim.z - c.z));
    c.steer = approach(c.steer, clamp(err, -0.6, 0.6), 2.2 * dt);
    if (c.speed > 0.02) {
      const heading = c.heading + (Math.tan(c.steer) / 2.5) * c.speed * dt * 1.4;
      const f = forward(heading);
      const next = { ...CAR_SIZE, x: c.x + f.x * c.speed * dt, z: c.z + f.z * c.speed * dt, heading };
      // Every driver keeps an eye on the corners of the car, and stops before it touches anything.
      const touch = scrapes(c, next, met);
      const room = touch && now && this.lane(e, c.from, c.along);
      const on = room && now.off > -room.left && now.off < room.right && straightOn({ ...CAR_SIZE, x: c.x, z: c.z, heading: c.heading }, c.speed * dt);
      if (on && !scrapes(c, on, met)) Object.assign(c, on);
      else if (touch) {
        const stands = Math.abs(touch.body.speed) < 0.2;
        Object.assign(c, { speed: 0, behind: touch.body.id, waitedS: c.waitedS + dt, short: stands && touch.body.kind !== "person" ? Math.max(1.6, pass.short) : 0 });
      } else Object.assign(c, next);
    }
    c.y += clamp(aim.y - c.y, -2 * dt, 2 * dt);
  }
}

/** Backing up: how many metres until this is right behind the car? What stands beside is not in the way. */
const behindBy = (m: Met, me: Size) => {
  const free = m.at - m.long - me.long;
  return free > -0.5 && Math.abs(m.side) < me.wide + m.wide + 0.25 ? free : Infinity;
};
/** Close enough to stop for it. */
export const inTheBack = (m: Met, me: Size) => behindBy(m, me) < 1.1;
/** Two back up side by side: the one further back goes first, or their tails meet at the next bend. */
export const backsBeside = (m: Met, me: Size) => !!m.body.back && m.speed > 0.1 && m.at > 0 && m.at < m.long + me.long && Math.abs(m.side) < me.wide + m.wide + 1;
/** The closer to what is behind, the slower backwards. In a row everybody keeps a distance like that. */
export const backPace = (met: readonly Met[], me: Size) => Math.sqrt(2 * Math.max(0, Math.min(...met.map((m) => behindBy(m, me))) - 0.95));

/** Something ahead that will still be there when a driver comes to it. */
export const standsThere = (m: Met) => m.body.kind !== "person" && Math.abs(m.body.speed) < 0.3 && m.at + m.long > 0;
