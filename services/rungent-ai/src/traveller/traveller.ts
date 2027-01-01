/**
 * The Traveller: a character that gets itself from A to B through the real world.
 *
 * One `step(dt)` moves the whole thing: the street lives, the eyes look, the
 * mind decides when there is something to decide, and the body does it. All I/O
 * stays outside, so the same class runs live on the server, sped up for practice,
 * and frame by frame in tests.
 *
 * Its position is always "this far along a checked path, this far to the side".
 * There is no way to write "inside a wall".
 */
import { angleDelta, approach, clamp, closestOnSegment, dist2, forward, headingOf, lerp, makeRng, Path, rightOf, type LatLng, type Vec2, type Vec3 } from "./geo.js";
import { backPace, backsBeside, BUSY, inTheBack, LETS_S, standsThere, StreetLife, type LifeOptions, type Person, type Presence, type Role } from "./life.js";
import { Memory, paceKind, type Lesson } from "./memory.js";
import { cap, doing, instinct, lower, TEMPERAMENTS, withRetries, type Answer, type Decision, type Option, type Question, type Style, type Temperament } from "./mind.js";
import { BESIDE_CAR, BEYOND_M, bodyAt, bodyUp, carDoor, carExit, covered, fitsIn, glide, HUMAN_BODY, MOVES, OBSTACLES, opening, thereIs, trueChance, type MoveId, type Obstacle, type ObstacleKind, type Pose, type TrueBody } from "./moves.js";
import type { GEdge, NavGraph, Snap, TravelMode } from "./navgraph.js";
import { Perception, type Sighting } from "./perception.js";
import { distToRoute, driveReach, edgeCost, nameRoutes, PLAIN_BELIEFS, planAlternatives, planRoute, reaching, toblerSpeed, unlike, type Beliefs, type Route, type RouteStep } from "./planner.js";
import { bendAt, between, BIKE_SIZE, BIKE_SWING, CAR_SIZE, further, gapTo, meet, passBy, PERSON_SIZE, press, scrapes, streetRoom, swingAt, type Body, type Foot, type Met, type Pass, type Room, type Size } from "./traffic.js";
import { buildMovePath, standingSpot, standsWell, type MovePath, type PathSegment } from "./walkpath.js";
import { wayAcross } from "./nearby.js";
import { distToPlace, groundAt, heightOn, isInsideHouse, isInWater, lineOfSight, onDeck, onSquare, openRoom, sideRoom, snap, toWall, wallBetween, type World } from "./world.js";
import { alongRoad, cameFrom, drivesOn, getsOut, HAIRPIN, snapToGraph } from "./navgraph.js";
import { lengthOf, patchOf, rolled, secondsOf, turnInRoad, type CarPose, type Sweep } from "./turning.js";
import { Walls } from "./walls.js";
import { pointing, pushRound, type Push, type Rejoin, type Side, type Site } from "./wheeling.js";
import { BESIDE_M } from "./wire.js";

export type OutfitId = "street" | "courier" | "tourist" | "sport" | "office" | "tactical";
export const OUTFITS: OutfitId[] = ["street", "courier", "tourist", "sport", "office", "tactical"];

export type ItemKind = "snack" | "umbrella" | "city_map" | "jacket" | "bike_key" | "car_key" | "parcel" | "keepsake";
export interface Item {
  kind: ItemKind;
  label: string;
}
export const ITEM_LABELS: Record<ItemKind, string> = {
  snack: "Snack",
  umbrella: "Umbrella",
  city_map: "City map",
  jacket: "Jacket",
  bike_key: "Bike key",
  car_key: "Car key",
  parcel: "Parcel",
  keepsake: "Keepsake",
};
/** One of these is enough. Of snacks and keepsakes he takes as many as he is given. */
const ONE_IS_ENOUGH: ReadonlySet<ItemKind> = new Set(["umbrella", "city_map", "jacket", "bike_key", "car_key"]);

export interface Place {
  name: string;
  at: LatLng;
  /** It is somebody, by their id, who stands there: he walks up to them and turns to them. */
  person?: string;
}

export type TaskVerb = "go" | "pick_up" | "deliver" | "look" | "call";
export interface TaskSpec {
  verb: TaskVerb;
  place: Place;
  item?: string;
  note?: string;
}
export interface MissionSpec {
  title: string;
  goal: string;
  style: Style;
  tasks: TaskSpec[];
  /** Seconds from the start until everything has to be done. He weighs it in every choice, and hurries when it gets tight. */
  deadlineS?: number;
  /** The same as they said it: "by 18:00". */
  due?: string;
  outfit?: OutfitId;
  /** How they asked him to travel. He does it if he can; without it he decides himself. */
  by?: TravelMode;
  /** Somebody stands there and wants him to come past. */
  past?: LatLng;
}
export interface Mission extends MissionSpec {
  startedT: number;
  index: number;
  state: "running" | "done" | "failed";
}

export interface Vehicle extends Vec3 {
  id: string;
  kind: "car" | "bike";
  heading: number;
  speed: number;
  steer: number;
  /** driver's door, 0 shut … 1 open */
  door: number;
}

export type TravellerEvent =
  | { type: "say"; t: number; text: string; to: string }
  | { type: "note"; t: number; text: string }
  | { type: "trouble"; t: number; text: string }
  | { type: "decision"; t: number; decision: Decision }
  | { type: "lesson"; t: number; lesson: Lesson }
  | { type: "task"; t: number; text: string; index: number }
  | { type: "arrived"; t: number; text: string; expectedS: number; actualS: number }
  | { type: "call"; t: number; text: string; place: string }
  | { type: "path"; t: number };

interface Leg {
  mode: TravelMode;
  path: MovePath;
  expectedS: number;
  startedT: number;
  /** where he set out */
  from?: Vec2;
  vehicle?: Vehicle;
}

type Stage =
  | { type: "go"; leg: Leg }
  | { type: "act"; pose: Pose; seconds: number; label: string; holds?: Holds; start?: () => void; end?: () => void; tick?: (u: number) => void };

interface CrossingOnPath {
  s0: number;
  s1: number;
  key: string;
  type: "signals" | "zebra" | "unmarked";
  state: "ahead" | "looking" | "on" | "done";
  sinceT: number;
  arrivedT: number;
  live: boolean;
}

/** How far in front of something he starts to walk round it. */
const LOOK_M = 2;
/** How far ahead in time he sees cars coming. */
const FORESEE_S = 4;
/** After this long he squeezes past whatever will not move. */
const FED_UP_S = 12;

/** Something on wheels near him, and where it is heading. */
interface Wheels {
  body: Body;
  line: readonly Vec2[] | null;
  /** closer than this feels like touching it */
  air: number;
}

/** Another way to the same goal, and what it costs more than the one he is on. */
interface Detour {
  route: Route;
  /** Metres to walk back along his own steps first. */
  back: number;
  extraS: number;
  extraM: number;
  extraClimb: number;
  via: string;
}

/** The same for somebody on wheels. */
interface OtherRoad {
  route: Route;
  /** Back to here on the path he came by, and how many metres that is. */
  to: number;
  back: number;
  /** ... or on the one that begins further back than he set out. */
  behind?: boolean;
  /** There he turns the car round, and asks again for the way on: he never ends up exactly where he thought. */
  turned?: (p: Vec2) => Route | null;
  extraS: number;
  extraM: number;
  spot: Snap;
  /** The walk from there, if he has to park somewhere else than planned. */
  rest: Route | null;
}

interface Hurdle {
  o: Obstacle;
  /** where its footprint begins and ends on the path, and the middle */
  s0: number;
  s1: number;
  s: number;
  state: "unseen" | "thinking" | "doing" | "waiting" | "dodging" | "done";
  offset: number;
  move?: MoveId;
  difficulty: number;
  waitUntil: number;
  decision?: Decision;
  startedT: number;
  /** looked as if one could walk past it, but one cannot */
  shut?: boolean;
  /** passing it means leaving the pavement for a moment */
  kerb?: boolean;
  /** there is free ground round it that no simple step to the side would find */
  look?: boolean;
  /** failed tries at this very thing */
  fails: Partial<Record<MoveId, number>>;
  /** how often he has asked for help with it */
  asked?: number;
}

/** What is in his hand during an act, and from when until when (0..1). */
interface Holds {
  kind: ItemKind;
  from: number;
  to: number;
}

/** What goes with something he does on the spot. */
interface Aside {
  holds?: Holds;
  /** Turn to this person, wherever they go. */
  facing?: string;
  start?: () => void;
  end?: () => void;
}

interface Act {
  pose: Pose;
  holds?: Holds;
  t: number;
  dur: number;
  from: Vec3;
  to: Vec3;
  /** the attempt goes wrong at this fraction */
  failAt: number | null;
  /** seconds until then: the same pace as if it went well */
  failT?: number;
  /** it goes wrong on the far side: he stumbles on instead of back */
  onward?: boolean;
  /** seconds on the spot first, to turn or to look */
  readyS?: number;
  /** metres a second he comes into it with and goes out of it with */
  v0?: number;
  v1?: number;
  /** Over, under or through something on his line, instead of straight from one spot to another. */
  over?: Over;
  /** Which way to face when it does not follow the street. */
  heading?: number;
  /** Turn to this person, wherever they go. */
  facing?: string;
  end: () => void;
}

/** Something on a line that he gets past: where on the line its middle is, and half the way through it. */
interface Over {
  move: MoveId;
  path: Path;
  middle: number;
  half: number;
  height: number;
  /** metres past the middle where he sets out; so negative */
  from: number;
  /** metres to the right of the line when he sets out, and where he crosses it */
  beside: number;
  d: number;
}

interface Pending {
  q: Question;
  readyT: number;
  deadlineT: number;
  answer: Answer | null;
  then: (a: Answer, d: Decision) => void;
}

export interface Me extends Vec3 {
  heading: number;
  speed: number;
  energy: number;
  pose: Pose;
  poseT: number;
  /** eyes, relative to the body */
  gazeYaw: number;
  gazePitch: number;
  outfit: OutfitId;
  mode: TravelMode;
  /** what he has in his hand right now */
  holds: ItemKind | null;
  /** Pushing his bike he walks this far to the left of it, or to the right with a minus in front. 0 = he is not. */
  beside: number;
}

export interface TravellerOptions {
  seed?: number;
  memory?: Memory;
  life?: LifeOptions;
  body?: TrueBody;
  /** `outside`: questions are offered to `onQuestion` first, instinct only after the deadline. */
  brain?: "instinct" | "outside";
  onQuestion?: (q: Question) => void;
  /** Seconds a decision may take before instinct steps in. */
  patienceS?: number;
  /** Chance of trying the second-best option, to learn from it. */
  explore?: number;
}

const PACE: Record<Style, number> = { stroll: 0.95, courier: 1.1, tourist: 0.88, athlete: 1.2 };
/** Seconds for getting in and out again. */
const CHANGE_S = { car: 7, bike: 3 };
/** What a café sells over the counter. */
const REFRESHMENT = /\b(?:coffee|espresso|cappuccino|latte|tea|chocolate|juice|water|lemonade|beer|cake|croissant|pastry|sandwich|snack|lunch|breakfast|ice cream|k[aá]va|k[aá]vu|čaj|dort|svačin[au]|oběd|snídan[iě]|zmrzlin[au]|pivo)(?![\p{L}])/iu;
/** With this much to spare nobody counts the minutes, seconds. */
const ENOUGH_S = 45 * 60;
/** Seconds for what he does when he is there. */
const DOING_S: Record<TaskVerb, number> = { go: 0, pick_up: 3, deliver: 3, look: 6, call: 7 };
/** So far away from somebody he stops when he walks up to them. */
const TALK_M = 1.5;
/** Somebody with a phone moves about a little while they wait for him to come past. */
const WATCHER_M = 8;
/** So far he goes on beside whoever he has passed before he takes back his line. */
const BEHIND_M = 0.9;
/** Half his shoulders and an elbow. */
const ELBOW_ROOM = 0.42;
/** A thing begins and ends this far from its edges for somebody on foot. */
const CLEAR_M = 0.2;
/** After a move that went wrong: a step or two back, and a look at it. */
const GET_OVER_IT_S = 3;
const EYE_M = 1.66;
const LOG_CAP = 60;

/** A step sideways while walking: as brisk as the walking allows, and gently into place, or every few centimetres would turn his whole body. */
const sideways = (from: number, to: number, speed: number, dt: number) => approach(from, to, Math.min(0.16 + 0.42 * speed, 0.02 + 2.5 * Math.abs(to - from)) * dt);

export class Traveller {
  readonly world: World;
  readonly memory: Memory;
  readonly life: StreetLife;
  readonly perception: Perception;
  readonly me: Me;
  t = 0;
  style: Style = "stroll";
  mission: Mission | null = null;
  vehicles: Vehicle[] = [];
  obstacles: Obstacle[] = [];
  items: Item[] = [];
  outfits: OutfitId[] = ["street"];
  decisions: Decision[] = [];
  speech: { text: string; until: number; to: string } | null = null;
  status = "Standing around";
  /** Bumped whenever the planned path changes, so viewers know to fetch it. */
  pathVersion = 0;

  private readonly rand: () => number;
  private readonly body: TrueBody;
  private readonly opts: TravellerOptions;
  private readonly events: TravellerEvent[] = [];
  private stage: Stage | null = null;
  private stages: Stage[] = [];
  private stageT = 0;
  private act: Act | null = null;
  /** Questions he has not answered yet. The last one is on his mind; the others wait behind it. */
  private asked: Pending[] = [];
  private s = 0;
  private d = 0;
  private crossings: CrossingOnPath[] = [];
  private sights: { at: Vec2; near: World["map"]["landmarks"] } = { at: { x: Infinity, z: 0 }, near: [] };
  private hurdles: Hurdle[] = [];
  private shut = new Set<string>();
  /** Obstacles it decided to go round on this trip, and how often. */
  private avoided = new Map<string, number>();
  /** How much higher the ground is where he walks than on his line. */
  private tilt = 0;
  /** Not on his line yet: he takes a few steps to get there. */
  private joining = false;
  /** how fast he gets on along his line in the meantime */
  private onLine = 0;
  /** Something he went round has just been cleared away. */
  private freed = false;
  private presence: Presence;
  /** At the wheel: the crossing where he is just letting somebody cross. */
  private yields: string | null = null;
  /** In the car or on the bike, still at the kerb because somebody is coming. */
  private atKerb = false;
  private lookT = 0;
  private lookYaw = 0;
  private lookPitch = 0;
  private eyesT = 0;
  private serial = 0;
  private trip: { to: Place; startedT: number; expectedS: number; metres: number; modes: TravelMode[]; problems: number; failures: number; stairs: number; from: string } | null = null;
  private stretch: { key: string; s: number; t: number; paused: number; kind: ReturnType<typeof paceKind>; textbook: number } | null = null;
  private lastRestAsk = -1e9;
  private greeted = new Map<string, number>();
  private seenSights = new Set<string>();
  private lastSmallTalk = -1e9;
  private wobble: number;
  private readonly famous: Set<string>;
  /** The car or bike he sits in. */
  private seat: Vehicle | null = null;
  /** An order that has to wait until his body is through with what it is doing. */
  private order: { run: () => void; sinceT: number } | null = null;
  /** Where on his way he pulls over to follow that order. */
  private halt: number | null = null;
  /** Little things to do as soon as he has his hands free. */
  private soon: Array<{ pose: Pose; seconds: number; label: string } & Aside> = [];
  /** When he began to get into the vehicle he is in. */
  private boardedT: number | null = null;
  /** Seconds he has been standing because of a car. */
  private heldS = 0;
  /** What he squeezes past although it is too close, and until where. */
  private squeezing: { id: string; until: number } | null = null;
  /** On wheels, going backwards: to here on his way, and what he does then. `anyway`: also if he does not get as far as that. */
  private back: { to: number; then: (() => void) | null; aim?: number; anyway?: boolean } | null = null;
  /** Streets on his way that lead nowhere else: he turns round before their end `s`, from `at` on. Null while he has not looked, -1 where there is no room. */
  private deadEnds: Array<{ s: number; at: number | null }> = [];
  /** Turning the car round in the road: to which heading, which sweep, how far into it, where that began, and what he does then. */
  private turn: { to: number; sweeps: Sweep[]; i: number; at: number; from: CarPose; patch: Vec2 & { r: number }; tries: number; then: () => void } | null = null;
  /** Backing up to get past something: where that was, and how often. */
  private shuffles = { at: -Infinity, n: 0 };
  /** Somebody stood behind him when he wanted to back out. */
  private hemmedIn = 0;
  /** where he last set out for another street, and how often from there */
  private setOut = { x: 0, z: 0, n: 0 };
  /** He has decided to wait for the road to clear, until then. */
  private patientUntil = -Infinity;
  /** What he has waited for already: patient once, in the car or on foot, not again and again. */
  private waitedFor = "";
  /** Where he steps to because a driver wants to get past while he stands around. */
  private aside: { to: Vec3; until: number } | null = null;
  /** The bike points the wrong way, and he is turning it round by hand. */
  private turning = false;
  /** 1 = he stands beside his bike and pushes it, 0 = he sits on it. Getting off and on takes a moment. */
  private afoot = 0;
  /** Which side of it he walks on then: 1 = on the left, -1 = on the right. */
  private side: Side = 1;
  /** Pushing the bike past something: the way, how far along it he is, the patch he needs for it, and how long somebody has been in his way. */
  private hand: (Push & { i: number; patch: Vec2 & { r: number }; heldS: number }) | null = null;
  /** Where he last looked for a way to push it past, and found none. */
  private noPush = { x: Infinity, z: 0, t: 0 };
  /** Where there was no room to turn the bike by hand, and when. */
  private noTurn = { x: Infinity, z: 0, t: 0 };
  /** Where he last pushed it past something, and how often around there. */
  private pushed = { x: Infinity, z: 0, n: 0 };
  /** The walls around him, as he last looked at them on wheels. */
  private walls: Walls | null = null;
  /** On wheels: so far beside where he would steer he has to, because of a wall. As he saw it there. */
  private wide: { path: Path; dir: 1 | -1; s: number; aim: number; by: number } | null = null;

  constructor(world: World, opts: TravellerOptions = {}) {
    this.world = world;
    this.opts = opts;
    this.memory = opts.memory ?? new Memory();
    this.rand = makeRng(opts.seed ?? 1);
    this.body = opts.body ?? HUMAN_BODY;
    this.life = new StreetLife(world, makeRng((opts.seed ?? 1) + 77), opts.life ?? BUSY);
    this.perception = new Perception(world, this.memory, this.rand);
    this.me = { x: 0, y: 0, z: 0, heading: 0, speed: 0, energy: 100, pose: "stand", poseT: 0, gazeYaw: 0, gazePitch: 0, outfit: "street", mode: "foot", holds: null, beside: 0 };
    this.presence = { x: 0, y: 0, z: 0, heading: 0, speed: 0, on: null, waitingAt: null, mode: "foot", parked: false, line: [], waitedS: 0, behind: null };
    this.wobble = this.rand() * 100;
    // Worth a remark: things people have written about, not every bronze plaque.
    this.famous = new Set(world.map.landmarks.filter((l) => l.tags.wikidata || l.tags.wikipedia || /attraction|viewpoint|museum|castle/.test(l.kind)).map((l) => l.id));
  }

  // ================================================================ outside controls

  get temperament(): Temperament {
    const t = TEMPERAMENTS[this.style];
    // Nobody stops for a statue when somebody is waiting for him.
    return this.pressed ? { ...t, urgency: Math.max(t.urgency, 0.95), curiosity: Math.min(t.curiosity, 0.1) } : t;
  }
  get fatigue(): number {
    return clamp((70 - this.me.energy) / 70, 0, 1);
  }
  get busy(): boolean {
    return this.mission?.state === "running" || this.order !== null;
  }
  private get pending(): Pending | null {
    return this.asked[this.asked.length - 1] ?? null;
  }
  get question(): Question | null {
    return this.pending?.q ?? null;
  }
  get leg(): { mode: TravelMode; path: MovePath; s: number } | null {
    return this.stage?.type === "go" ? { mode: this.stage.leg.mode, path: this.stage.leg.path, s: this.s } : null;
  }

  /** Everything it still plans to walk, ride and drive, in order. The first one is under way. */
  legs(): Array<{ mode: TravelMode; path: MovePath }> {
    const now = this.stage?.type === "go" ? [this.stage.leg] : [];
    return [...now, ...this.stages.flatMap((s) => (s.type === "go" ? [s.leg] : []))].map((l) => ({ mode: l.mode, path: l.path }));
  }

  drainEvents(): TravellerEvent[] {
    return this.events.splice(0);
  }

  /** Stand it on the nearest walkable spot. */
  placeAt(at: LatLng): boolean {
    const w = this.world;
    const here = w.map.frame.toLocal(at);
    const edge = (snapToGraph(w.graph, here, "foot", 200, (e) => standsWell(w, e, here)) ?? snap(w, at, "foot"))?.edge;
    if (!edge) return false;
    const a = w.graph.nodes[edge.a];
    const b = w.graph.nodes[edge.b];
    this.order = null;
    this.halt = null;
    this.clearPlans();
    this.mission = null;
    this.status = "Standing around";
    if (this.seat) {
      Object.assign(this.seat, this.kerbBeside(this.seat), { speed: 0, steer: 0, door: 0 });
      this.leftAt(this.seat);
    }
    this.seat = null;
    this.afoot = 0;
    Object.assign(this.me, { ...standingSpot(w, edge, here), heading: headingOf(b.x - a.x, b.z - a.z), speed: 0, mode: "foot", pose: "stand" });
    return true;
  }

  startMission(spec: MissionSpec) {
    this.whenFree(() => this.begin(spec));
  }

  private begin(spec: MissionSpec) {
    this.clearPlans();
    this.style = spec.style;
    this.mission = { ...spec, startedT: this.t, index: 0, state: "running" };
    if (spec.outfit) {
      if (!this.outfits.includes(spec.outfit)) this.outfits.push(spec.outfit);
      this.me.outfit = spec.outfit;
    }
    this.note(`New mission: ${spec.goal}`);
    this.beginTask();
  }

  stop() {
    this.whenFree(() => {
      this.clearPlans();
      if (this.mission?.state === "running") this.mission.state = "failed";
      this.mission = null;
      this.status = "Standing around";
      if (this.seat) this.push(this.getOut(this.seat));
    });
  }

  /** Asked to walk, cycle or drive while he is on his way already: he plans the rest of it again. */
  travelBy(by: TravelMode | undefined): boolean {
    if (this.mission?.state !== "running") return false;
    this.whenFree(() => {
      if (this.mission?.state !== "running") return;
      this.mission.by = by;
      this.clearPlans();
      this.goForTask();
    });
    return true;
  }

  /**
   * Nobody can drop everything half way over a wall or in the middle of a road.
   * An order that comes at such a moment is followed as soon as that is over.
   */
  private whenFree(run: () => void) {
    this.order = { run, sinceT: this.t };
    this.followOrder();
  }

  private followOrder() {
    if (!this.order || (this.committed() && this.t - this.order.sinceT < (this.seat ? 60 : 25))) return;
    const { run } = this.order;
    this.order = null;
    this.halt = null;
    run();
  }

  private committed(): boolean {
    if (this.act && this.act.to !== this.act.from) return true;
    if (this.stage?.type === "act") return this.stage.tick !== undefined;
    if (this.stage?.type !== "go") return false;
    if (this.seat) return this.s > 0.5 && (this.halt === null || this.s < this.halt - 0.2);
    return this.crossings.some((c) => c.state === "on" && this.s > c.s0 && this.s < c.s1);
  }

  /** Something in the real world, or in the game, blocks a spot `aheadM` further along its path. */
  dropObstacle(kind: ObstacleKind, aheadM: number, source: Obstacle["source"] = "user"): Obstacle | null {
    const leg = this.stage?.type === "go" ? this.stage.leg : null;
    if (!leg) return null;
    const path = leg.path.path;
    // Nobody builds a wall right in front of a moving car: he can still stop for it.
    if (leg.mode !== "foot") aheadM = Math.max(aheadM, this.me.speed ** 2 / 5 + 8);
    const deep = kind === "roadworks" || kind === "crowd" || kind === "van" ? 4 : 1.5;
    const onStairs = kind === "crowd" || kind === "chain" || kind === "locked_gate";
    const fits = (s: number) => {
      const seg = leg.path.segmentAt(s);
      return !seg.passage && (onStairs || seg.kind !== "steps");
    };
    // The first spot from there on where such a thing would really stand: a straight piece of street, not on top of another one.
    // Nor on top of anybody: people get out of the way by themselves if the whole street is full of them, a car could not.
    for (const people of [true, false]) {
      for (let s = this.s + aheadM; s <= Math.min(path.length - 6, this.s + aheadM + 30); s += 1) {
        const p = path.at(s);
        const straight = Math.abs(angleDelta(path.at(s - deep).heading, p.heading)) < 0.22 && Math.abs(angleDelta(p.heading, path.at(s + deep).heading)) < 0.22;
        const taken = this.obstacles.some((o) => Math.abs(o.y - p.y) < 4 && dist2(o, p) < Math.max(o.depth, o.width * 0.6) / 2 + deep + 1.5);
        if (!straight || taken || !fits(s - deep) || !fits(s) || !fits(s + deep) || this.life.taken(p, deep + 1, people)) continue;
        return this.addObstacle(kind, p, p.heading, this.edgeAt(leg.path, s).key, source);
      }
    }
    return null;
  }

  /** A wall across an alley runs from house to house; the same wall on a square has ends. */
  private fitToStreet(o: Obstacle) {
    if (o.kind === "puddle") return;
    if (o.kind === "van") {
      this.parkVan(o);
      return;
    }
    const most = o.width + 1;
    let right = this.roomBeside(o, 1, most);
    let left = this.roomBeside(o, -1, most);
    if (o.gap !== undefined) o.gapAt = 0;
    // Wide enough for the whole lane it closes the whole lane, however close to one side of it he walks.
    if (right + left > most) {
      const half = o.width / 2 + 0.5;
      if (Math.min(right, left) >= half + 0.7) return;
      right = Math.min(right, half);
      left = Math.min(left, half);
    }
    const r = rightOf(o.heading);
    const shift = (right - left) / 2;
    o.width = Math.max(1.6, right + left + 0.3);
    o.x += r.x * shift;
    o.z += r.z * shift;
    // The gangway through roadworks stays where people walk.
    if (o.gap !== undefined) o.gapAt = -shift;
  }

  /** Free street beside a thing: up to a house, a wall or the edge of the quay. */
  private roomBeside(o: Obstacle, side: 1 | -1, reach: number, fixtures = true): number {
    const free = sideRoom(this.world, o, o.heading, side, reach, fixtures);
    const r = rightOf(o.heading);
    for (let d = 0.4; d <= free; d += 0.4) if (this.overWater({ x: o.x + r.x * side * d, y: o.y, z: o.z + r.z * side * d })) return d - 0.4;
    return free;
  }

  private overWater(p: Vec3): boolean {
    return isInWater(this.world, p) && !onDeck(this.world, p, p.y);
  }

  /** A delivery van in a narrow lane stands close to one wall; what is left of the lane is on the other side. */
  private parkVan(o: Obstacle) {
    const right = this.roomBeside(o, 1, 3.2, false);
    const left = this.roomBeside(o, -1, 3.2, false);
    const side = right >= left ? 1 : -1;
    const room = Math.max(right, left);
    const gap = (o.gap ??= 0.35);
    if (room < o.width / 2 + 1) {
      o.width = clamp(right + left - gap - 0.05, 1.3, o.width);
      const shift = side * (room - gap - o.width / 2);
      const r = rightOf(o.heading);
      o.x += r.x * shift;
      o.z += r.z * shift;
    }
    o.gapAt = side * (o.width / 2 + gap / 2);
  }

  /** The free way beside something: from the spot in front of it to the spot behind it. */
  private lane(h: Hurdle, leg: Leg): { from: Vec3; to: Vec3; heading: number } {
    const path = leg.path.path;
    const way = Math.cos(angleDelta(path.at(h.s).heading, h.o.heading)) >= 0 ? 1 : -1;
    const f = forward(h.o.heading);
    const g = rightOf(h.o.heading);
    const at = h.o.gapAt ?? 0;
    const spot = (along: number, s: number): Vec3 => ({ x: h.o.x + g.x * at + f.x * along * way, y: path.at(clamp(s, 0, path.length)).y, z: h.o.z + g.z * at + f.z * along * way });
    return { from: spot(-h.o.depth / 2 - 0.45, h.s0), to: spot(h.o.depth / 2 + 0.6, h.s1), heading: way > 0 ? h.o.heading : h.o.heading + Math.PI };
  }

  /** Coming from another side, the gap may be round the corner of a house. Is there a way to it, and on from it? */
  private laneInReach(h: Hurdle, leg: Leg): boolean {
    const { from, to } = this.lane(h, leg);
    const path = leg.path.path;
    const joined = (a: Vec3, b: Vec3) => lineOfSight(this.world, a, b) || this.across(a, b, h, leg) !== null;
    return !this.overWater(from) && !this.overWater(to) && !isInsideHouse(this.world, from) && !isInsideHouse(this.world, to) && lineOfSight(this.world, from, to) && joined(path.at(clamp(h.s0 - 0.6, 0, path.length)), from) && joined(to, path.at(clamp(h.s1 + 0.7, 0, path.length)));
  }

  addObstacle(kind: ObstacleKind, at: Vec3, heading: number, edgeKey: string, source: Obstacle["source"], fixed?: Partial<Obstacle>): Obstacle {
    const made = OBSTACLES[kind].make(this.rand);
    const { lastsS, ...size } = made;
    const o: Obstacle = { id: `ob-${++this.serial}`, kind, x: at.x, y: at.y, z: at.z, heading, ...size, edgeKey, source, until: this.t + lastsS, ...fixed };
    if (!fixed) this.fitToStreet(o);
    this.obstacles.push(o);
    this.findHurdles();
    return o;
  }

  /** `told`: somebody cleared it for him. What goes away by itself he only knows when he sees it. */
  removeObstacle(id: string, told = true) {
    if (this.hurdles.some((h) => h.o.id === id && h.asked && h.state === "waiting")) this.say("The way is free. Thank you!", "everyone");
    const gone = this.obstacles.find((o) => o.id === id);
    if (gone) this.memory.reopen(gone.edgeKey);
    this.obstacles = this.obstacles.filter((o) => o.id !== id);
    this.hurdles = this.hurdles.filter((h) => h.o.id !== id);
    if (!gone || !this.avoided.delete(id)) return;
    this.shut.clear();
    for (const o of this.obstacles) if (this.avoided.has(o.id)) for (const k of this.touchedBy(o)) this.shut.add(k);
    if (told || (dist2(gone, this.me) < 60 && lineOfSight(this.world, this.me, gone))) this.freed = true;
  }

  /** What sent him the long way round is gone. He turns back if that is still the quicker way from here. */
  private turnBack(leg: Leg) {
    this.freed = false;
    const goal = this.goalSnap(leg);
    const here = this.whereAmI();
    const route = goal && here && planRoute(this.world.graph, here, goal, { beliefs: this.beliefs() });
    if (!route || route.timeS > this.remaining(leg).timeS - 15) return;
    const { pts } = leg.path.path;
    leg.path = buildMovePath(this.world, route, { from: { x: this.me.x, y: this.me.y, z: this.me.z }, to: pts[pts.length - 1] });
    this.s = this.d = 0;
    this.newPath(leg);
    this.say("The way is free again. Back, then.", "self");
  }

  /** Someone hands it something. `who` null = the nearest passer-by. */
  offer(kind: ItemKind, who: string | null, name = "You") {
    const label = ITEM_LABELS[kind].toLowerCase();
    const person = who ? this.life.people.find((p) => p.id === who) : null;
    const id = person?.id ?? "viewer";
    const known = this.memory.person(id);
    const trust = known?.trust ?? 0;
    const suspicion = person ? (this.perception.sightings.find((s) => s.id === id)?.recognition?.chances.hunter ?? 0) : 0;
    const useful = kind === "snack" ? 0.2 + this.fatigue : kind === "bike_key" || kind === "car_key" ? 0.8 : kind === "keepsake" ? 0.3 : 0.45;
    this.ask(
      {
        kind: "gift",
        situation: `${person?.name ?? name} offers me ${an(label)}.`,
        facts: [trust > 0 ? "They helped me before." : trust < 0 ? "They denounced me before." : "I do not know them.", ...(suspicion > 0.3 ? [`They might be a hunter (${Math.round(suspicion * 100)}%).`] : [])],
        options: [
          { id: "accept", label: "Take it and say thanks", timeS: 4, risk: clamp(0.08 + suspicion * 0.8 - trust * 0.2, 0, 1), effort: 0, rude: 0, joy: useful },
          { id: "decline", label: "Decline politely", timeS: 2, risk: 0, effort: 0, rude: 0.15, joy: 0 },
        ],
      },
      (a) => {
        this.greeted.set(id, this.t); // no need to say hello as well
        if (a.option === "accept") {
          this.memory.meet(id, person?.name ?? name, "public", 0.35, `gave me ${an(label)}`);
          this.receive(kind);
          this.say(a.say ?? `Thank you for the ${label}. That helps.`, person?.name ?? name);
          if (person && !this.seat) this.life.gives(person.id, 2);
          this.doNow("hand_over", 2.2, "Taking a gift", { facing: person?.id, holds: { kind, from: 0.4, to: 1 } });
        } else {
          this.memory.meet(id, person?.name ?? name, "public", 0);
          this.say(a.say ?? "That is kind, but no thank you.", person?.name ?? name);
        }
      },
      true
    );
  }

  /** Someone reports it to the hunters. It only knows if it notices. */
  denounce(who: string | null, name = "You") {
    const person = who ? this.life.people.find((p) => p.id === who) : null;
    const id = person?.id ?? "viewer";
    const seen = !person || this.perception.sightings.some((s) => s.id === id);
    this.memory.meet(id, person?.name ?? name, "public", -0.6, "denounced me");
    if (!seen) return;
    this.trouble(`${person?.name ?? name} reported me to the hunters.`);
    const other = this.outfits.find((o) => o !== this.me.outfit);
    this.ask(
      {
        kind: "denounced",
        situation: `${person?.name ?? name} just told the hunters what I look like and where I am.`,
        facts: [`I am wearing my ${this.me.outfit} clothes.`, other ? `I could change into my ${other} clothes.` : "I have nothing else to wear."],
        options: [
          ...(other ? [{ id: "change", label: `Change into my ${other} clothes`, timeS: 14, risk: 0.12, effort: 0.5, rude: 0, joy: 0 }] : []),
          { id: "faster", label: "Get away from here quickly", timeS: 4, risk: 0.3, effort: 3, rude: 0, joy: 0 },
          { id: "carry_on", label: "Carry on as if nothing happened", timeS: 0, risk: 0.55, effort: 0, rude: 0, joy: 0 },
        ],
      },
      (a) => {
        if (a.say) this.say(a.say, "self");
        if (a.option === "change" && other) this.changeClothes(other);
        if (a.option === "faster") this.hurryUntil = this.t + 45;
      },
      true
    );
  }

  changeClothes(to: OutfitId) {
    if (!this.outfits.includes(to)) this.outfits.push(to);
    if (to === this.me.outfit) return;
    this.doNow("change", 4, "Changing clothes", {
      end: () => {
        this.me.outfit = to;
        this.note(`Now wearing: ${to}`);
      },
    });
  }

  /** The outside brain's reply. Ignored when it is late or names something that was not on offer. */
  answer(questionId: string, a: Answer | null) {
    const p = this.asked.find((x) => x.q.id === questionId);
    if (!p || p.answer) return;
    if (a) p.answer = a;
    else p.deadlineT = Math.max(this.t, p.readyT); // the brain gave up: instinct now
  }

  say(text: string, to = "everyone") {
    this.speech = { text, until: this.t + clamp(1.6 + text.length * 0.065, 2.5, 9), to };
    this.events.push({ type: "say", t: this.t, text, to });
  }

  // ================================================================ the loop

  step(dt: number) {
    this.t += dt;
    const me = this.me;
    Object.assign(this.presence, { x: me.x, y: me.y, z: me.z, heading: me.heading, speed: me.speed, mode: me.mode, parked: this.atKerb || (this.seat !== null && this.stage?.type !== "go"), line: this.atKerb ? [] : this.roadAhead(), waitedS: this.heldS, turning: this.turn?.patch ?? this.hand?.patch ?? null, back: this.back ? Math.max(0, this.s - this.back.to) : 0, pushing: this.afoot > 0.5, yields: this.yields });
    this.yields = null;
    this.life.still = this.standing();
    this.life.step(dt, this.presence);
    if (this.obstacles.some((o) => o.until < this.t)) {
      const gone = this.obstacles.filter((o) => o.until < this.t);
      for (const o of gone) this.removeObstacle(o.id, false);
    }
    if (this.speech && this.t > this.speech.until) this.speech = null;
    if (this.t - this.clockT > 0.5) this.watchTheClock();

    this.eyesT += dt;
    if (this.eyesT >= 0.2) {
      this.look(this.eyesT);
      this.eyesT = 0;
    }
    this.settlePending();
    this.startSoon();

    if (this.act) this.stepAct(dt);
    else if (this.stage?.type === "act") this.stepStageAct(dt);
    else if (this.stage?.type === "go") {
      if (this.stage.leg.mode === "foot") this.stepWalk(dt, this.stage.leg);
      else this.stepRide(dt, this.stage.leg);
    } else {
      const aside = !this.seat && this.makeWay(dt);
      if (!aside) this.comeToRest(dt);
      if (this.seat) me.pose = me.mode === "car" ? "drive" : this.afoot > 0.5 ? "push_bike" : "ride";
      else if (!aside) me.pose = me.speed > 0.15 ? "walk" : this.pending ? (this.pending.q.kind === "trip" ? "phone" : "think") : "stand";
      this.nextStage();
      // A mission is running, and yet there is nothing to do and nothing to decide: find the way again.
      if (!this.stage && !this.stages.length && !this.asked.length && !this.act && this.mission?.state === "running") this.goForTask();
    }
    this.followOrder();
    this.moveEyes(dt);
    this.spendEnergy(dt);
    const held = this.act ? this.act.holds : this.stage?.type === "act" ? this.stage.holds : undefined;
    me.holds = held && me.poseT >= held.from && me.poseT <= held.to ? held.kind : null;
    if (!this.seat && this.stage?.type !== "act") this.afoot = 0;
    me.beside = this.side * this.afoot * BESIDE_M;
  }

  /** The last step or two after the way has ended under his feet. */
  private comeToRest(dt: number) {
    const me = this.me;
    me.speed = approach(me.speed, 0, 2 * dt);
    if (this.seat || me.speed < 0.05) return;
    const f = forward(me.heading);
    const at = { x: me.x + f.x * me.speed * dt, z: me.z + f.z * me.speed * dt };
    const beyond = { x: me.x + f.x * 0.45, z: me.z + f.z * 0.45 };
    const y = groundAt(this.world, at);
    if (isInsideHouse(this.world, beyond) || isInWater(this.world, beyond) || Math.abs(y - me.y) > 0.25 || this.standing().some((b) => gapTo(at, b) < 0.3)) me.speed = 0;
    else Object.assign(me, at);
  }

  /** He stands in the road, and somebody wants to drive through: one step to the side, and another one if that is not enough. */
  private makeWay(dt: number): boolean {
    const me = this.me;
    const push = this.life.inTheWay.get("me");
    // To the nearer side if there is room; otherwise across, in front of the car that waits for him.
    for (const m of push && !this.aside ? [0.8, -2] : []) {
      const dir = { x: push!.x * Math.sign(m), z: push!.z * Math.sign(m) };
      const far = Math.abs(m);
      const to = { x: me.x + dir.x * far, z: me.z + dir.z * far };
      const y = groundAt(this.world, to);
      if (toWall(this.world, me, dir, far + 0.6) < far + 0.3 || isInWater(this.world, to) || Math.abs(y - me.y) > 0.35 || !this.standing().every((b) => gapTo(to, b) > 0.3)) continue;
      this.aside = { to: { ...to, y }, until: this.t + 1.7 + far };
      break;
    }
    if (!this.aside) return false;
    this.stepTo(dt, this.aside.to);
    if (dist2(me, this.aside.to) < 0.1 || this.t > this.aside.until) this.aside = null;
    return true;
  }

  // ================================================================ missions and trips

  private beginTask() {
    const m = this.mission;
    if (!m || m.state !== "running") return;
    const task = m.tasks[m.index];
    if (!task) {
      m.state = "done";
      this.trip = null;
      this.status = "Mission complete";
      const last = m.tasks[m.tasks.length - 1];
      const rest = last ? this.shortOf(last.place, this.me) : 0;
      const left = m.deadlineS ? m.deadlineS - (this.t - m.startedT) : null;
      const intime = left === null ? "" : left < -30 ? ` Sorry, I am ${minutes(-left)} late.` : left > ENOUGH_S ? " In good time." : left > 45 ? ` ${cap(minutes(left))} early.` : " Just in time.";
      this.pressed = false;
      // Whoever he came to see is standing in front of him.
      if (last?.place.person) return void (this.status = `Standing with ${last.place.name}`);
      // Round the corner, out of sight of whoever he walked past: there is nobody to tell.
      if (m.past) return;
      this.say(`${m.tasks.length > 1 ? "That was everything. Mission complete." : rest ? `This is as close as I can get. ${cap(last.place.name)} is another ${rest} m from here.` : "I made it."}${intime}`, "everyone");
      this.push({ type: "act", pose: "look_around", seconds: 5, label: "Mission complete" });
      return;
    }
    this.events.push({ type: "task", t: this.t, text: describeTask(task), index: m.index });
    this.goForTask();
  }

  /** How many metres are missing from here to a place, 0 when this counts as being there. Not every spot on the map has a street that leads to it. */
  private shortOf(place: Place, at: Vec2): number {
    const d = distToPlace(this.world, at, this.world.map.frame.toLocal(place.at));
    return d > 25 ? Math.round(d / 5) * 5 : 0;
  }

  private goForTask() {
    const task = this.mission?.tasks[this.mission.index];
    if (!task) return;
    if (this.isAt(task.place)) this.doTask(task);
    else this.planTrip(task.place);
  }

  /** Is he there already? A theatre is a whole house and its point lies inside: where the street comes nearest is as good. */
  private isAt(place: Place): boolean {
    if (place.person) return this.faces(this.whereIs(place), TALK_M + 0.5);
    const door = snap(this.world, place.at, "foot");
    if (door && Math.abs(heightOn(this.world, door.edge, door.t) - this.me.y) > 2.5) return false; // under the bridge is not on it
    return dist2(this.world.map.frame.toLocal(place.at), this.me) < 9 || (!!door && dist2(door, this.me) < 6);
  }

  /** Somebody he was sent to may have moved since. */
  private whereIs(place: Place): Vec2 {
    return this.life.people.find((p) => p.id === place.person) ?? this.world.map.frame.toLocal(place.at);
  }

  private faces(them: Vec2, within: number): boolean {
    return dist2(them, this.me) < within && lineOfSight(this.world, this.me, them) && !wallBetween(this.world, this.me, them);
  }

  /** The ways that lead past somebody who waits for him. If he would rather avoid their street, `plain` is the way without his likes and dislikes. */
  private waysBy(stop: Vec2, ways: Route[], plain: Route | null): Route[] {
    const off = new Map([...ways, ...(plain ? [plain] : [])].map((r) => [r, distToRoute(this.world.graph, r, stop)]));
    const least = Math.min(...off.values());
    const near = ways.filter((r) => off.get(r)! < least + 3);
    return near.length || !plain ? near : [plain];
  }

  /** The place he walks to now, if it is somebody. */
  private calledBy(): Place | null {
    const m = this.mission;
    const to = m?.state === "running" ? m.tasks[m.index]?.place : null;
    return to?.person ? to : null;
  }

  private doTask(task: TaskSpec) {
    const done = () => {
      if (!this.mission) return;
      this.mission.index++;
      this.beginTask();
    };
    const item = task.item ?? "parcel";
    const kind: ItemKind = REFRESHMENT.test(item) ? "snack" : "parcel";
    if (this.seat) this.push(this.getOut(this.seat));
    const who = task.verb === "go" ? task.place.person : undefined;
    if (who) {
      this.greeted.set(who, this.t);
      this.doNow("wave", 2, `Greeting ${task.place.name}`, { facing: who, start: () => this.say(task.note ?? "Hello! Here I am.", task.place.name) });
      this.doNow("stand", 3, `Standing with ${task.place.name}`, { facing: who, end: done });
    }
    // Somebody hands him a coffee. A parcel lies there and waits for him.
    else if (task.verb === "pick_up" && kind === "snack")
      this.push({ type: "act", pose: "hand_over", seconds: 2.4, label: `Getting the ${item}`, holds: { kind, from: 0.4, to: 1 }, start: () => this.say(`${cap(an(item))}, please.`, "the waiter"), end: () => {
        this.items.push({ kind, label: cap(item) });
        this.note(`Got: ${item}`);
        done();
      } });
    else if (task.verb === "pick_up")
      this.push({ type: "act", pose: "pick_up", seconds: 2.6, label: `Picking up the ${item}`, holds: { kind: "parcel", from: 0.47, to: 1 }, end: () => {
        this.items.push({ kind: "parcel", label: cap(item) });
        this.note(`Picked up: ${item}`);
        done();
      } });
    else if (task.verb === "deliver")
      this.push({ type: "act", pose: "hand_over", seconds: 2.4, label: `Handing over the ${item}`, holds: { kind, from: 0, to: 0.62 }, end: () => {
        const i = this.items.findIndex((x) => x.label.toLowerCase() === item.toLowerCase());
        if (i >= 0) this.items.splice(i, 1);
        this.say(`Here is the ${item}.`, "recipient");
        done();
      } });
    else if (task.verb === "look")
      this.push({ type: "act", pose: "look_around", seconds: 6, label: `Looking at ${task.place.name}`, start: () => this.say(task.note ?? `So this is ${task.place.name}.`, "everyone"), end: done });
    else if (task.verb === "call")
      this.push({ type: "act", pose: "phone", seconds: 7, label: "Making a call", start: () => this.events.push({ type: "call", t: this.t, text: task.note ?? `I have arrived at ${task.place.name}.`, place: task.place.name }), end: done });
    else done();
  }

  private planTrip(goal: Place) {
    if (this.pending) return; // one thing at a time; he comes back to it
    const w = this.world;
    const from = this.whereAmI();
    const beliefs = this.beliefs();
    const to = goal.person ? { ...goal, at: w.map.frame.toLatLng(this.whereIs(goal)) } : goal;
    const target = snap(w, to.at, "foot");
    if (!from || !target) {
      this.giveUp(`I cannot find a way to ${to.name} on foot.`);
      return;
    }
    const all = planAlternatives(w.graph, from, target, beliefs);
    const by = this.mission?.by;
    const stop = this.waiting();
    const walks = stop ? this.waysBy(stop, all, planRoute(w.graph, from, target)) : all;
    const plans = new Map<string, { stages: () => Stage[]; expectedS: number; metres: number; modes: TravelMode[]; stairs: number }>();
    const options: Option[] = [];
    const names = nameRoutes(walks);
    walks.forEach((r, i) => {
      const id = `walk_${i + 1}`;
      const like = names.findIndex((n) => String(n) === String(names[i]));
      plans.set(id, { stages: () => [this.walkStage(r, this.end(target, to))], expectedS: r.timeS, metres: r.lengthM, modes: ["foot"], stairs: r.stairs });
      options.push({
        id,
        label: names[i].length ? `Walk via ${listed(names[i])}${like < i ? `, ${unlike(r, walks[like])}` : ""}` : i === 0 ? "Walk the direct way" : "Walk another way",
        timeS: r.timeS,
        risk: 0.02 + 0.01 * r.crossings,
        effort: walkEffort(r),
        rude: 0,
        joy: walkJoy(r),
        detail: `${km(r.lengthM)}, ${Math.round(r.climbM)} m up${r.stairs ? `, ${r.stairs} stairs` : ""}, ${r.crossings} crossings`,
      });
    });
    const best = walks.length ? Math.min(...walks.map((r) => r.timeS)) : Infinity;
    if (best > 240 || by === "car" || by === "bike") for (const v of this.vehicles) this.offerRide(v, from, target, to, beliefs, plans, options);
    if (!options.length) {
      this.giveUp(`I cannot find a way to ${to.name}.`);
      return;
    }
    const facts: string[] = [];
    if (by) {
      // Every ride starts and ends on foot, so walking means nothing but walking.
      const asked = options.filter((o) => (by === "foot" ? plans.get(o.id)!.modes.every((m) => m === "foot") : plans.get(o.id)!.modes.includes(by)));
      const how = by === "foot" ? "walk" : by === "car" ? "take the car" : "take the bike";
      if (asked.length) {
        options.splice(0, options.length, ...asked);
        facts.push(`They asked me to ${how}.`);
      } else facts.push(`They asked me to ${how}, but that does not work from here.`);
    }
    const short = this.shortOf(to, this.end(target, to));
    if (short) facts.push(`No street leads right up to it: I can get within ${short} m.`);
    const before = this.memory.data.trips.filter((x) => x.to === to.name).slice(-1)[0];
    if (before) facts.push(`Last time I came here it took ${Math.round(before.actualS / 60)} min by ${before.modes.join(" and ")}; I had expected ${Math.round(before.expectedS / 60)}.`);
    for (const [k, p] of Object.entries(this.memory.data.places)) if (this.memory.isBlocked(k)) facts.push(`I remember a closed way: ${p.what}.`);
    const left = this.leftS();
    const later = this.laterS();
    if (left !== null) {
      facts.unshift(`I have ${left < 60 ? "no time" : minutes(left)} left${later > 60 ? `, and what comes after this takes about ${minutes(later)}` : ""}.`);
      for (const o of options) o.lateS = Math.max(0, Math.round(o.timeS + later - left));
    }
    this.ask({ kind: "trip", situation: `I need to get to ${to.name}.`, facts: facts.slice(0, 5), options }, (a) => {
      const plan = plans.get(a.option)!;
      this.trip = { to, startedT: this.t, expectedS: plan.expectedS, metres: plan.metres, modes: plan.modes, problems: 0, failures: 0, stairs: plan.stairs, from: this.streetName() };
      this.forgetDetours();
      if (this.seat && !(this.seat.kind === "car" ? a.option === "drive" : a.option === "cycle")) this.stages.push(this.getOut(this.seat));
      this.stages.push(...plan.stages());
      // Whoever he has just been with gets a goodbye, and does not hear which way he goes next.
      const m = this.mission;
      const visited = m?.past && m.index > 0 ? m.tasks[m.index - 1].place : null;
      if (visited?.person) this.say("See you!", visited.name);
      else if (!visited) this.say(a.say ?? `I will ${lower(options.find((o) => o.id === a.option)!.label)}. About ${minutes(plan.expectedS)}.${this.inTime(plan.expectedS)}${short ? ` No street leads right up to it, but I can get within ${short} m.` : ""}`, "everyone");
    });
  }

  /** Seconds until he has to be through with everything, or null when nobody is waiting for him. */
  private leftS(): number | null {
    const m = this.mission;
    return m?.state === "running" && m.deadlineS ? m.deadlineS - (this.t - m.startedT) : null;
  }

  /** What comes after the place he is on his way to. Nobody plans every street in advance, so this is a guess by distance. */
  private laterS(): number {
    const m = this.mission;
    if (!m) return 0;
    const at = m.tasks.map((t) => this.world.map.frame.toLocal(t.place.at));
    const pace = this.beliefs().footSpeed(0, "footway", "paving_stones");
    let s = 0;
    for (let i = m.index; i < at.length; i++) {
      s += DOING_S[m.tasks[i].verb];
      if (i + 1 === at.length) break;
      const d = dist2(at[i], at[i + 1]);
      const walk = (d * 1.35) / pace;
      s += m.by === "foot" || !this.vehicles.length ? walk : Math.min(walk, 150 + (d * 1.5) / 4.5);
    }
    return s;
  }

  /** What he can promise somebody who is waiting. */
  private inTime(takesS: number): string {
    const left = this.leftS();
    if (left === null) return "";
    const spare = left - takesS - this.laterS();
    if (spare < -30) return ` That is ${minutes(-spare)} too late, so I will hurry.`;
    return spare > ENOUGH_S ? " There is plenty of time." : spare > Math.max(60, takesS * 0.15) ? ` That leaves ${minutes(spare)} to spare.` : " That is only just in time.";
  }

  /** How it stands with the time he was given, for whoever is watching. */
  due(): { by: string; leftS: number; late: boolean } | null {
    const m = this.mission;
    const left = this.leftS();
    if (left === null) return null;
    return { by: m!.due ?? "in time", leftS: left, late: left < (this.progress()?.etaS ?? 0) + this.laterS() };
  }

  private offerRide(v: Vehicle, me: Snap, target: Snap, to: Place, beliefs: Beliefs, plans: Map<string, { stages: () => Stage[]; expectedS: number; metres: number; modes: TravelMode[]; stairs: number }>, options: Option[]) {
    const w = this.world;
    const mode: TravelMode = v.kind === "car" ? "car" : "bike";
    const level = this.levelWith(v);
    const start = snapToGraph(w.graph, v, mode, 60, level) ?? snapToGraph(w.graph, v, mode, 60);
    const access = this.footingAt(v, (e) => !e.passage);
    if (!start || !access) return;
    const toVehicle = planRoute(w.graph, me, access, { beliefs });
    if (!toVehicle || toVehicle.timeS > 900) return;
    // Pull away in the direction it is parked, and park where one can drive on; turning in the road is for films.
    const ends = [w.graph.nodes[start.edge.a], w.graph.nodes[start.edge.b]];
    const h = headingOf(ends[1].x - ends[0].x, ends[1].z - ends[0].z);
    const facingB = Math.abs(angleDelta(h, v.heading)) < Math.PI / 2;
    const leaveVia = mode === "car" ? (facingB ? start.edge.b : start.edge.a) : undefined;
    let best: { ride: Route; rest: Route | null; spot: Snap; total: number } | null = null;
    for (const spot of this.parkingNear(target, mode, beliefs.isBlocked)) {
      const one = mode === "car" ? onlyWay(spot.edge, (from) => drivesOn(w.graph, spot.edge, from)) : null;
      const way = { mode, beliefs, leaveVia, enterVia: one === null ? undefined : one === 1 ? spot.edge.a : spot.edge.b };
      const ride = planRoute(w.graph, start, spot, way) ?? planRoute(w.graph, start, spot, { ...way, mayTurn: true });
      if (!ride) continue;
      const exit = this.footingAt({ ...spot, y: heightOn(w, spot.edge, spot.t) }, (e) => !e.passage);
      const rest = exit ? planRoute(w.graph, exit, target, { beliefs }) : null;
      if (!rest) continue;
      const total = toVehicle.timeS + ride.timeS + rest.timeS + this.memory.modeOverhead(mode) + CHANGE_S[mode];
      if (!best || total < best.total) best = { ride, rest, spot, total };
    }
    if (!best) return;
    const { ride, rest, spot, total } = best;
    const id = mode === "car" ? "drive" : "cycle";
    const metres = toVehicle.lengthM + ride.lengthM + rest!.lengthM;
    plans.set(id, {
      expectedS: total,
      metres,
      modes: ["foot", mode],
      stairs: toVehicle.stairs + rest!.stairs,
      stages: () => this.rideStages(v, toVehicle, ride, spot, rest!, this.end(target, to)),
    });
    options.push({
      id,
      label: mode === "car" ? `Take the car${ride.via.length ? ` via ${listed(ride.via.slice(-2))}` : ""}` : `Cycle${ride.via.length ? ` via ${listed(ride.via.slice(0, 2))}` : ""}`,
      timeS: total,
      risk: mode === "car" ? 0.08 : 0.12,
      effort: walkEffort(toVehicle) + walkEffort(rest!) + (mode === "bike" ? ride.climbM * 0.22 + ride.lengthM * 0.0015 : 0),
      rude: 0,
      joy: mode === "car" ? -0.1 : 0.1,
      detail: `${Math.round(toVehicle.lengthM)} m to the ${v.kind}, ${km(ride.lengthM)} ${mode === "car" ? "driving" : "riding"}, then ${Math.round(rest!.lengthM)} m on foot${rest!.stairs ? ` with ${rest!.stairs} stairs` : ""}`,
    });
  }

  /** Where a vehicle can be left near the goal: the closest spots, and one a little further out. */
  private parkingNear(target: Snap, mode: TravelMode, isBlocked: (key: string) => boolean): Snap[] {
    const out: Snap[] = [];
    const g = this.world.graph;
    for (const min of [0, 130]) {
      const fits = (e: GEdge) => {
        if (isBlocked(e.key)) return false;
        if (mode === "car" && !(canPark(e) && kerbOf(g, e) && (drivesOn(g, e, e.a) || drivesOn(g, e, e.b)))) return false;
        const a = g.nodes[e.a];
        return e.len > 9 && out.every((o) => Math.hypot(a.x - o.x, a.z - o.z) > min);
      };
      const s = snapToGraph(g, target, mode, 900, (e) => fits(e) && this.canGetOffAt(e, 0.5)) ?? snapToGraph(g, target, mode, 900, fits);
      if (!s) continue;
      const [t0, t1] = (mode === "car" && kerbOf(g, s.edge)) || [0.2, 0.8];
      out.push({ ...s, t: clamp(s.t, t0, t1) });
    }
    return out.map((s) => {
      const a = g.nodes[s.edge.a];
      const b = g.nodes[s.edge.b];
      return { ...s, x: lerp(a.x, b.x, s.t), z: lerp(a.z, b.z, s.t) };
    });
  }

  /** Where somebody stands and waits for him to come past. */
  private waiting(): Vec2 | undefined {
    return this.mission?.past && this.world.map.frame.toLocal(this.mission.past);
  }

  private walkStage(route: Route, to?: Vec3): Stage {
    return { type: "go", leg: { mode: "foot", path: buildMovePath(this.world, route, { to, past: this.waiting() }), expectedS: route.timeS, startedT: 0 } };
  }

  private rideStages(v: Vehicle, toVehicle: Route, ride: Route, spot: Snap, rest: Route, end: Vec3): Stage[] {
    const w = this.world;
    const car = v.kind === "car";
    const door = besideDoor(v);
    const ridePath = buildMovePath(w, ride, { from: { x: v.x, y: v.y, z: v.z }, to: kerbSpot(w, ride, spot) });
    return [
      // He may be sitting in it already.
      ...(this.seat === v ? [] : [{ type: "go", leg: { mode: "foot", path: buildMovePath(w, toVehicle, { to: { ...door, y: v.y } }), expectedS: toVehicle.timeS, startedT: 0 } } as Stage, this.getIn(v, ridePath.path.at(1).heading)]),
      { type: "go", leg: { mode: car ? "car" : "bike", path: ridePath, expectedS: ride.timeS, startedT: 0, vehicle: v } },
      this.getOut(v),
      { type: "go", leg: { mode: "foot", path: buildMovePath(w, rest, { to: end }), expectedS: rest.timeS, startedT: 0 } },
    ];
  }

  private getIn(v: Vehicle, leaves: number): Stage {
    const car = v.kind === "car";
    // A bike that points the wrong way is turned round before he gets on.
    const turn = !car && Math.abs(angleDelta(v.heading, leaves)) > WRONG_WAY;
    let from: Vec3 = v;
    return {
      type: "act",
      pose: car ? "enter_car" : turn ? "push_bike" : "mount",
      seconds: car ? 3.8 : turn ? HOP_S : 1.6,
      label: car ? "Getting into the car" : turn ? "Taking hold of the bike" : "Getting on the bike",
      start: () => {
        from = { x: this.me.x, y: this.me.y, z: this.me.z };
        this.boardedT = this.t;
        const r = rightOf(v.heading);
        if (turn) this.side = (from.x - v.x) * r.x + (from.z - v.z) * r.z > 0 ? -1 : 1;
      },
      tick: (u) => {
        const k = car ? 1 - carExit(1 - u) : u;
        Object.assign(this.me, { x: lerp(from.x, v.x, k), y: lerp(from.y, v.y, k), z: lerp(from.z, v.z, k) });
        this.me.heading += angleDelta(this.me.heading, v.heading) * Math.min(1, u * 0.3);
        if (turn) this.afoot = u;
        v.door = car ? carDoor(1 - u) : 0;
      },
      end: () => {
        this.seat = v;
        this.afoot = turn ? 1 : 0;
        this.me.mode = car ? "car" : "bike";
        this.me.heading = v.heading;
        v.door = 0;
      },
    };
  }

  private getOut(v: Vehicle): Stage {
    const car = v.kind === "car";
    const stage: Stage & { type: "act" } = {
      type: "act",
      pose: car ? "exit_car" : "dismount",
      seconds: car ? 3.8 : 1.4,
      label: car ? "Getting out" : "Getting off the bike",
      start: () => {
        // Beside it already: then he only lets go of it.
        if (this.afoot > 0.5) Object.assign(stage, { pose: "stand", seconds: HOP_S, label: "Leaving the bike" });
        else if (!car) this.side = this.freeSide();
        this.status = stage.label;
        this.seat = null;
        this.me.mode = "foot";
        this.me.speed = v.speed = v.steer = 0;
        this.leftAt(v);
      },
      tick: (u) => {
        const out = { ...besideDoor(v, car ? 1 : this.side), y: v.y };
        this.afoot = Math.min(this.afoot, 1 - u);
        const k = car ? carExit(u) : u;
        Object.assign(this.me, { x: lerp(v.x, out.x, k), y: v.y, z: lerp(v.z, out.z, k) });
        v.door = car ? carDoor(u) : 0;
      },
      end: () => {
        if (!this.mission) this.status = "Standing around";
      },
    };
    return stage;
  }

  /** That is where it will stand the next time he comes here. */
  private leftAt(v: Vehicle) {
    this.memory.data.parked[v.id] = { ...this.world.map.frame.toLatLng(v), headingDeg: Math.round((v.heading * 180) / Math.PI), altM: Math.round(v.y * 10) / 10 };
  }

  /** The last few steps leave the street and go up to the real spot, if nothing is in between. */
  private end(target: Snap, to: Place): Vec3 {
    const y = heightOn(this.world, target.edge, target.t);
    const wish = this.world.map.frame.toLocal(to.at);
    const d = dist2(wish, target);
    const there = d < 4 && Math.abs(groundAt(this.world, wish) - y) < 0.5 ? y : groundAt(this.world, wish);
    // Down a bank or over the edge of a terrace is no way to end a walk: then he stops in the street above it.
    let even = Math.abs(there - y) <= 0.3 * d + 0.15;
    for (let k = 1; even && k < d; k++) even = Math.abs(groundAt(this.world, { x: lerp(target.x, wish.x, k / d), z: lerp(target.z, wish.z, k / d) }) - lerp(y, there, k / d)) < 0.5;
    if (d < 14 && even && lineOfSight(this.world, target, wish) && !isInsideHouse(this.world, wish) && !isInWater(this.world, wish) && !wallBetween(this.world, target, wish)) return { ...wish, y: there };
    return { x: target.x, z: target.z, y };
  }

  private giveUp(why: string) {
    this.trouble(why);
    this.say(why, "everyone");
    if (this.mission) this.mission.state = "failed";
    this.trip = null;
    this.status = "Stuck";
  }

  private arrive() {
    const trip = this.trip;
    const m = this.mission;
    if (trip) {
      const actual = this.t - trip.startedT;
      const text = this.reflect(trip, actual);
      this.memory.finishTrip({ from: trip.from, to: trip.to.name, modes: trip.modes, metres: Math.round(trip.metres), expectedS: Math.round(trip.expectedS), actualS: Math.round(actual), problems: trip.problems, failures: trip.failures, stairs: trip.stairs, ok: true });
      this.events.push({ type: "arrived", t: this.t, text, expectedS: trip.expectedS, actualS: actual });
      this.trip = null;
    }
    if (m?.state === "running") {
      const task = m.tasks[m.index];
      // They have gone a few steps in the meantime: after them.
      const moved = trip && task?.place.person && dist2(this.whereIs(task.place), this.world.map.frame.toLocal(trip.to.at)) > 2 && !this.isAt(task.place);
      if (moved) this.goForTask();
      else if (task) this.doTask(task);
    }
  }

  /** Compare the plan with what happened. This sentence is generated from the numbers, not made up. */
  private reflect(trip: NonNullable<Traveller["trip"]>, actual: number): string {
    const diff = actual - trip.expectedS;
    const took = `${trip.to.name}: ${Math.max(1, Math.round(actual / 60))} min, I had expected ${Math.max(1, Math.round(trip.expectedS / 60))}.`;
    if (Math.abs(diff) < Math.max(40, trip.expectedS * 0.08)) return `${took} My estimate was good.`;
    const met = `${trip.problems} obstacle${trip.problems > 1 ? "s" : ""} on the way`;
    const why = diff > 0 ? (trip.problems ? met : "I was slower than I thought") : trip.problems ? `it was quicker than I thought, even with ${met}` : "it was quicker than I thought";
    const l = this.memory.lesson({ id: `trip:${trip.to.name}`, kind: "reflection", text: `Getting to ${trip.to.name} took ${Math.abs(Math.round(diff / 60)) || "under 1"} min ${diff > 0 ? "longer" : "less"} than planned: ${why}.` });
    this.events.push({ type: "lesson", t: this.t, lesson: l });
    return `${took} ${cap(why)}.`;
  }

  // ================================================================ deciding

  /**
   * Something to decide. What comes up while he is still thinking about another
   * thing waits its turn, unless it cannot wait: then he returns to the first one
   * afterwards. False when there was no room for it.
   */
  private ask(q: Omit<Question, "id">, then: Pending["then"], interrupt = false): boolean {
    if (this.pending && !interrupt) return false;
    const full: Question = { ...q, id: `q${++this.serial}` };
    const outside = this.opts.brain === "outside" && full.options.length > 1;
    const hesitate = full.options.length < 2 ? 0.2 : q.kind === "trip" ? 2.6 : 0.9;
    const p: Pending = { q: full, readyT: this.t + hesitate, deadlineT: this.t + (outside ? (this.opts.patienceS ?? 9) : hesitate), answer: null, then };
    this.asked.push(p);
    if (outside) this.opts.onQuestion?.(full);
    else p.answer = instinct(full, this.temperament, this.fatigue, this.opts.explore ?? 0, this.rand);
    return true;
  }

  private settlePending() {
    const p = this.pending;
    if (!p) return;
    if (p.answer && this.t >= p.readyT) this.closePending(p, p.answer);
    else if (!p.answer && this.t >= p.deadlineT) this.closePending(p, instinct(p.q, this.temperament, this.fatigue));
  }

  private closePending(p: Pending, a: Answer) {
    this.asked = this.asked.filter((x) => x !== p);
    const d: Decision = { id: p.q.id, t: this.t, kind: p.q.kind, situation: p.q.situation, options: p.q.options, chosen: a.option, reason: a.reason, by: a.by };
    this.decisions = [...this.decisions, d].slice(-LOG_CAP);
    this.events.push({ type: "decision", t: this.t, decision: d });
    p.then(a, d);
  }

  private beliefs(): Beliefs {
    const m = this.memory;
    return {
      footSpeed: (g, k, s) => m.footSpeed(g, k, s) * PACE[this.style],
      modeSpeed: (x, e) => m.modeSpeed(x, e),
      crossingWait: (x, k) => m.crossingWait(x, k),
      placePenalty: (k) => m.placePenalty(k),
      isBlocked: (k) => this.shut.has(k) || m.isBlocked(k),
    };
  }

  // ================================================================ stages

  private push(s: Stage) {
    this.stages.push(s);
  }

  /** Do something right here, then go on with whatever was happening. A jump or a car door comes first. */
  private doNow(pose: Pose, seconds: number, label: string, more: Aside = {}) {
    this.soon.push({ pose, seconds, label, ...more });
    this.startSoon();
  }

  private startSoon() {
    if (!this.soon.length || this.act || (this.stage?.type === "act" && this.stage.tick)) return;
    // With his hands on the wheel only what matters is kept for later.
    if (this.seat) {
      this.soon = this.soon.filter((x) => x.end);
      return;
    }
    const { pose, seconds, label, start, end, holds, facing } = this.soon.shift()!;
    const at = { x: this.me.x, y: this.me.y, z: this.me.z };
    const before = this.status;
    this.status = label;
    start?.();
    const done = () => {
      if (this.status === label) this.status = before;
      end?.();
    };
    this.act = { pose, holds, facing, t: 0, dur: seconds, from: at, to: at, failAt: null, end: done };
  }

  private nextStage() {
    if (this.pending && this.pending.q.kind === "trip") return;
    const s = this.stages.shift() ?? null;
    this.stage = s;
    this.stageT = 0;
    if (!s) return;
    if (s.type === "act") {
      this.status = s.label;
      s.start?.();
      return;
    }
    const leg = s.leg;
    leg.startedT = this.t;
    leg.from = { x: this.me.x, z: this.me.z };
    // It was planned before he got here. He sets out from where he really stands.
    const { x, y, z } = this.me;
    if (leg.mode === "foot" && dist2(leg.path.path.at(0), this.me) > 0.5) leg.path = buildMovePath(this.world, leg.path.route, { from: { x, y, z }, to: leg.path.path.at(leg.path.path.length), past: this.waiting() });
    this.s = clamp(leg.path.path.project(this.me, 0, 25).s, 0, Math.max(0, leg.path.path.length - 0.5));
    const p = leg.path.path.at(this.s);
    const r = rightOf(p.heading);
    this.d = clamp((this.me.x - p.x) * r.x + (this.me.z - p.z) * r.z, -4, 4);
    this.newPath(leg);
  }

  private newPath(leg: Leg) {
    this.atKerb = this.turning = false;
    this.back = this.turn = this.hand = null;
    this.shuffles = { at: -Infinity, n: 0 };
    this.stretch = null;
    this.round = null;
    this.crossings = [];
    if (leg.mode === "foot") {
      for (const seg of leg.path.segments) {
        if (!seg.crossing) continue;
        const last = this.crossings[this.crossings.length - 1];
        if (last && last.key === seg.crossing.key && seg.s0 - last.s1 < 1.5) {
          last.s1 = seg.s1;
          continue;
        }
        const live = [...this.life.crossings.values()].some((c) => c.key === seg.crossing!.key);
        this.crossings.push({ s0: seg.s0, s1: seg.s1, key: seg.crossing.key, type: seg.crossing.type, state: "ahead", sinceT: 0, arrivedT: -1, live });
      }
    }
    const streets = leg.mode === "car" ? this.streetsOf(leg.path) : [];
    // Where the way comes back along the same street, or round a corner nobody can drive in one go.
    const { nodes } = this.world.graph;
    const heading = ({ from, to }: RouteStep) => headingOf(nodes[to].x - nodes[from].x, nodes[to].z - nodes[from].z);
    this.deadEnds = streets.flatMap(({ st, end }, i) => {
      const next = streets[i + 1]?.st;
      return next && (next.edge === st.edge || Math.abs(angleDelta(heading(st), heading(next))) >= HAIRPIN) ? [{ s: end, at: null }] : [];
    });
    this.findHurdles();
    this.pathVersion++;
    this.events.push({ type: "path", t: this.t });
  }

  private findHurdles() {
    const leg = this.stage?.type === "go" ? this.stage.leg : null;
    if (!leg || leg.mode !== "foot") {
      this.hurdles = [];
      return;
    }
    const old = new Map(this.hurdles.map((h) => [h.o.id, h]));
    this.hurdles = [];
    const path = leg.path.path;
    for (const o of this.obstacles) {
      let s0 = -1;
      let s1 = -1;
      const reach = o.width / 2 + o.depth / 2 + 4;
      for (let i = 1; i < path.pts.length; i++) {
        if (path.cum[i] < this.s - 0.3) continue;
        const a = path.pts[i - 1];
        const b = path.pts[i];
        if (Math.abs(a.x - o.x) > reach || Math.abs(a.z - o.z) > reach || Math.abs(a.y - o.y) > 3) {
          if (s0 >= 0) break;
          continue; // elsewhere, or on the bridge above
        }
        const c = covered(o, a, b, CLEAR_M);
        if (!c) {
          if (s0 >= 0) break;
          continue;
        }
        const len = path.cum[i] - path.cum[i - 1];
        if (s0 < 0) s0 = path.cum[i - 1] + c[0] * len;
        s1 = path.cum[i - 1] + c[1] * len;
      }
      if (s0 < 0 || s1 < this.s) continue;
      const keep = old.get(o.id);
      // Something it already got past is in the way again if the path leads back through it.
      // It stays the same object: a question about it may be under way.
      this.hurdles.push(keep && keep.state !== "done" ? Object.assign(keep, { s0, s1, s: (s0 + s1) / 2 }) : { o, s0, s1, s: (s0 + s1) / 2, state: "unseen", offset: 0, difficulty: 0, waitUntil: 0, startedT: this.t, fails: {} });
    }
    this.hurdles.sort((a, b) => a.s - b.s);
  }

  private stepStageAct(dt: number) {
    const s = this.stage;
    if (s?.type !== "act") return;
    this.stageT += dt;
    const u = clamp(this.stageT / s.seconds, 0, 1);
    this.me.speed = approach(this.me.speed, 0, 3 * dt);
    this.me.pose = s.pose;
    this.me.poseT = u;
    s.tick?.(u);
    if (u >= 1) {
      this.stage = null;
      s.end?.();
      this.nextStage();
    }
  }

  private stepAct(dt: number) {
    const a = this.act!;
    const me = this.me;
    const { over } = a;
    a.t += dt;
    const failT = a.failT ?? a.dur;
    const ready = a.readyS ?? 0;
    /** how long the whole of it would take, and how far he would get in that time at the speeds he comes and goes with */
    const whole = (failT - ready) / (a.failAt ?? 1);
    const [inM, outM] = [(a.v0 ?? 0) * whole, (a.v1 ?? 0) * whole];
    const way = dist2(a.from, a.to);
    /** metres made after part `u` of it */
    const made = (u: number) => (over ? bodyAt(over.move, u, over.from, over.half, inM, outM, a.onward) - over.from : way > 0.01 ? glide(0, way, inM, outM, u) : 0);
    let u = clamp((a.t - ready) / (failT - ready), 0, 1) * (a.failAt ?? 1);
    let m = made(u);
    let up = over ? bodyUp(over.move, u, over.height) : 0;
    me.pose = a.pose;
    me.poseT = u;
    if (a.failAt !== null && a.t > failT) {
      const since = a.t - failT;
      const left = a.dur - failT;
      me.pose = "stumble";
      me.poseT = clamp(since / left, 0, 1);
      if (a.onward && over) {
        // Lands short, catches himself in two steps, and walks on out of it.
        const v = (m - made(u - 0.01)) / (0.01 * whole);
        const [brake, slow] = [0.3, 0.7];
        const caught = m + ((v + slow) / 2) * brake;
        const rest = left - brake;
        m = since < brake ? glide(m, caught, v * brake, slow * brake, since / brake) : glide(caught, over.half + BEYOND_M - over.from, slow * rest, (a.v1 ?? 0) * rest, (since - brake) / rest);
      } else {
        // Loses it, takes a step or two back to where he started, and stands there for a moment.
        const back = clamp(since / Math.min(left, 0.4 + m / 0.9), 0, 1);
        u *= 1 - back * back * (3 - 2 * back);
        m = made(u);
        up = over ? bodyUp(over.move, u, over.height) : 0;
      }
    }
    const was = { x: me.x, z: me.z };
    if (over) {
      const p = over.path.at(over.middle + over.from + m);
      const r = rightOf(p.heading);
      // Lined up with its free part before he is at it.
      const k = clamp(m / Math.max(0.3, -over.half - over.from), 0, 1);
      const beside = lerp(over.beside, over.d, k * k * (3 - 2 * k));
      me.heading += clamp(angleDelta(me.heading, p.heading), -4 * dt, 4 * dt);
      me.x = p.x + r.x * beside;
      me.y = lerp(a.from.y, p.y, k) + up;
      me.z = p.z + r.z * beside;
    } else {
      const other = a.facing ? this.life.people.find((p) => p.id === a.facing) : undefined;
      const to = other ? headingOf(other.x - me.x, other.z - me.z) : a.heading;
      if (to !== undefined) me.heading += clamp(angleDelta(me.heading, to), -4 * dt, 4 * dt);
      const k = way > 0.01 ? m / way : u;
      me.x = lerp(a.from.x, a.to.x, k);
      me.y = lerp(a.from.y, a.to.y, k);
      me.z = lerp(a.from.z, a.to.z, k);
    }
    me.speed = dist2(was, me) / dt;
    if (a.t >= a.dur) {
      const there = a.failAt === null || a.onward;
      this.act = null;
      me.y = there ? a.to.y : a.from.y;
      // He walks on from there without standing still first.
      this.joining = false;
      this.onLine = me.speed = there ? (a.v1 ?? 0) : 0;
      a.end();
      // The rest of this step belongs to the walk.
      const rest = a.t - a.dur;
      if (over && there && rest > 1e-3 && !this.act && this.stage?.type === "go" && this.stage.leg.mode === "foot") this.stepWalk(rest, this.stage.leg);
    }
  }

  // ================================================================ walking

  private hurryUntil = -1;
  private readonly foot: Foot = { pedal: 0, freeS: 0 };

  /** Late, or about to be. Once he hurries he goes on until there is some air again. */
  private pressed = false;
  private clockT = 0;

  private watchTheClock() {
    this.clockT = this.t;
    const left = this.leftS();
    const p = left === null ? null : this.progress();
    this.pressed = p !== null && left! < (p.etaS + this.laterS()) * (this.pressed ? 1.2 : 1.05);
  }

  private hurrying(): boolean {
    return this.t < this.hurryUntil || (this.pressed && this.me.energy > 30);
  }

  /** The speed this body really manages here. Its own estimate lives in memory and may be off. */
  private cruise(seg: PathSegment, grade: number): number {
    const tired = 1 - 0.22 * this.fatigue;
    if (seg.kind === "steps") {
      const tread = (seg.s1 - seg.s0) / Math.max(1, seg.treads);
      const up = seg.y1 >= seg.y0;
      return (up ? clamp((this.body.stairsUp / 0.3) * tread, 0.4, 0.98) : clamp((this.body.stairsDown / 0.3) * tread, 0.48, 1.15)) * tired;
    }
    const slope = toblerSpeed(1, grade) * (grade > 0 ? 1 - (1 - this.body.uphill) * clamp(grade / 0.1, 0, 1) : 1);
    const rough = paceKind(0, seg.kind, seg.surface) === "rough" ? 0.9 : 1;
    const drift = 1 + 0.035 * Math.sin(this.t * 0.31 + this.wobble) + 0.02 * Math.sin(this.t * 0.83 + this.wobble * 2);
    const base = this.body.pace * PACE[this.style] * clamp(slope, 0.3, 1.12) * rough * tired * drift;
    if (this.hurrying() && Math.abs(grade) < 0.14) return Math.max(base, 2.75 * tired);
    return base;
  }

  /** A short way round something, walked before following the line again. */
  private round: { path: Path; s: number; bridge: boolean } | null = null;
  /** When he next looks how to get to the door of what he is going to drive. */
  private lookedT = 0;

  private stepWalk(dt: number, leg: Leg) {
    const me = this.me;
    const path = leg.path.path;
    if (this.round) {
      this.stepRound(dt, this.round);
      this.describeWalk(leg.path.segmentAt(this.s));
      // The way round it may lead right to where he was going.
      if (!this.round && path.length - this.s < 0.08) this.endLeg(leg);
      return;
    }
    if (this.freed) {
      this.turnBack(leg);
      return;
    }
    if (this.toTheDoor(leg)) return;
    const seg = leg.path.segmentAt(this.s);
    const grade = (path.at(this.s + 1.6).y - path.at(this.s - 0.6).y) / 2.2;
    let want = this.cruise(seg, grade);

    // Slow down into bends, and turn on the spot before walking the other way.
    const here = path.at(this.s);
    const bend = Math.abs(angleDelta(here.heading, path.at(this.s + 1.5).heading));
    want *= clamp(1 - 0.4 * bend, 0.45, 1);
    // He looks to where his next step takes him, so he turns into a corner in good time and in one go.
    const soon = () => {
      const from = path.at(this.s);
      const to = path.at(this.s + clamp(0.55 * me.speed, 0.15, 0.7));
      return Math.hypot(to.x - from.x, to.z - from.z) > 0.03 ? headingOf(to.x - from.x, to.z - from.z) : to.heading;
    };
    const off = Math.abs(angleDelta(me.heading, soon()));
    if (off > 1.1) want = Math.min(want, 0.2);

    let stop = path.length - this.s;
    stop = Math.min(stop, this.crossingStop(seg));
    const hurdle = this.hurdleStop(leg);
    if (this.act) return this.stepAct(dt);
    if (hurdle.round || this.stage?.type !== "go" || this.stage.leg !== leg) return;
    if (hurdle.to) {
      this.stepTo(dt, hurdle.to);
      return;
    }
    stop = Math.min(stop, hurdle.stop);
    if (this.pending && this.pending.q.kind !== "obstacle") stop = Math.min(stop, 0.8);
    const host = this.stages.length ? null : this.calledBy();
    const them = host && this.whereIs(host);
    if (them && this.faces(them, 8)) {
      const left = dist2(them, me) - TALK_M;
      if (left < 0.1) return this.endLeg(leg);
      stop = Math.min(stop, left);
    }

    const side = this.sidestep(leg, hurdle.hold ? this.d : hurdle.offset || null, want);
    if (side.blocked !== null) {
      if (this.roundWheels(leg, side.blocked)) return;
      if (side.stop < 0.3 && path.length - side.blocked < 2.5 && !this.stages.length) {
        // Something is parked on the very spot: this is as near as he gets.
        this.endLeg(leg);
        return;
      }
    }
    want *= side.slow;
    stop = Math.min(stop, side.stop);
    this.letPass(dt, side.stop, side.by);

    want = Math.min(want, Math.sqrt(2 * 1.15 * Math.max(0, stop - 0.03)));
    const v0 = this.joining ? this.onLine : me.speed;
    me.speed = want > v0 ? Math.min(want, v0 + 1.05 * dt) : Math.max(want, v0 - 2.1 * dt);
    if (me.speed < 0.03 && want < 0.03) me.speed = 0;
    // While he is still making for the line, his place on it waits for him instead of running ahead.
    this.s = Math.min(path.length, this.s + me.speed * dt * (this.joining ? 0.5 : 1));
    const wasAside = this.d;
    this.d = sideways(this.d, side.d, me.speed, dt);

    const p = path.at(this.s);
    // Beside his line he goes round a corner in an arc. The side of the path itself changes from one step to the next there.
    const [near, far] = [path.at(this.s - 0.35), path.at(this.s + 0.35)];
    const r = rightOf(Math.hypot(far.x - near.x, far.z - near.z) > 0.2 ? headingOf(far.x - near.x, far.z - near.z) : p.heading);
    // The line itself is known to be free, so stepping back towards it always helps.
    if (Math.abs(this.d) > 0.05 && !seg.passage) for (let k = 0; k < 6 && isInsideHouse(this.world, { x: p.x + r.x * this.d * 1.12, z: p.z + r.z * this.d * 1.12 }); k++) this.d *= 0.6;
    const nx = p.x + r.x * this.d;
    const nz = p.z + r.z * this.d;
    const dx = nx - me.x;
    const dz = nz - me.z;
    // Joining a new path may need a few steps to get onto the line.
    const jump = Math.hypot(dx, dz);
    const maxMove = Math.max(me.speed, 0.6) * dt * 1.2 + 0.002;
    this.joining = jump > maxMove;
    this.onLine = me.speed;
    const k = this.joining ? maxMove / jump : 1;
    // A few centimetres behind in a bend he still looks along his way. Only from further off he walks straight to the line.
    const astray = clamp((jump - maxMove) / 0.3, 0, 1);
    if (jump > 0.002) {
      // A small step to the side does not turn him; for a bigger one he goes where he looks.
      const over = (this.d - wasAside) / dt;
      const along = soon() + (me.speed > 0.12 ? Math.atan2(Math.sign(over) * Math.max(0, Math.abs(over) - 0.12), Math.max(0.6, me.speed)) : 0);
      const h = along + angleDelta(along, headingOf(dx, dz)) * astray;
      me.heading += clamp(angleDelta(me.heading, h) * Math.min(1, 9 * dt), -3.1 * dt, 3.1 * dt);
    } else if (stop < 1.5 && off > 0.05 && !this.pending) me.heading += clamp(angleDelta(me.heading, p.heading), -2 * dt, 2 * dt);
    me.x += dx * k;
    me.z += dz * k;
    // On a slope the ground beside the line is higher or lower than the line itself.
    const beside = Math.abs(this.d) > 0.15 && !seg.bridge && seg.kind !== "steps" ? groundAt(this.world, { x: nx, z: nz }) - groundAt(this.world, p) : 0;
    this.tilt = approach(this.tilt, clamp(beside, -0.4 * Math.abs(this.d), 0.4 * Math.abs(this.d)), (0.2 + 0.3 * me.speed) * dt);
    const y = p.y + this.tilt;
    me.y += clamp(y - me.y, -Math.max(0.5, me.speed * 1.4) * dt, Math.max(0.5, me.speed * 1.4) * dt);

    // His legs do what the body does, also while he is only making for his line.
    if (this.joining) me.speed = lerp(this.onLine, maxMove / dt, astray);
    if (me.speed < 0.08) me.pose = this.pending ? "think" : "stand";
    else if (seg.kind === "steps") me.pose = seg.y1 >= seg.y0 ? "upstairs" : "downstairs";
    else me.pose = me.speed > 2.1 ? "run" : "walk";
    this.describeWalk(seg);
    this.measure(leg, seg, grade, dt);
    if (this.trip === null && this.mission === null) return;
    if (path.length - this.s < 0.08) this.endLeg(leg);
  }

  /**
   * Walk past something along its own sides: to its near corner, to its far
   * corner, back to the line. The line itself may bend here, so "a bit further
   * to the right of it" is not good enough.
   */
  private walkRound(h: Hurdle, leg: Leg): boolean {
    const path = leg.path.path;
    const o = h.o;
    const at = path.at(h.s);
    const way = Math.cos(angleDelta(at.heading, o.heading)) >= 0 ? 1 : -1;
    const n = rightOf(at.heading);
    const g = rightOf(o.heading);
    const f = forward(o.heading);
    const side = h.offset * (n.x * g.x + n.z * g.z) >= 0 ? 1 : -1;
    const corner = (along: number, s: number): Vec3 => {
      const wide = side * (o.width / 2 + 0.55);
      const deep = along * way * (o.depth / 2 + 0.35);
      return { x: o.x + g.x * wide + f.x * deep, y: path.at(clamp(s, 0, path.length)).y, z: o.z + g.z * wide + f.z * deep };
    };
    const near = corner(-1, h.s0);
    const far = corner(1, h.s1);
    const s1 = Math.min(path.length, Math.max(path.project(far, clamp(h.s0, 0, path.length), Math.min(path.length, h.s1 + 6)).s, h.s1) + 1.6);
    const back = path.at(s1);
    const route = [near, far, { x: back.x, y: back.y, z: back.z }];
    const { bridge } = leg.path.segmentAt(h.s);
    let from: Vec2 = this.me;
    for (const p of route) {
      const len = dist2(from, p);
      for (let d = 0.4; d < len; d += 0.4) {
        const q = { x: lerp(from.x, p.x, d / len), z: lerp(from.z, p.z, d / len) };
        if (isInsideHouse(this.world, q) || covered(o, q, q, 0.12) || this.obstacles.some((x) => x !== o && Math.abs(x.y - back.y) < 3 && covered(x, q, q, 0.2))) return false;
        const y = lerp(this.me.y, back.y, dist2(this.me, q) / Math.max(0.1, dist2(this.me, q) + dist2(q, back)));
        if (bridge ? !onDeck(this.world, q, y) : isInWater(this.world, q) || Math.abs(groundAt(this.world, q) - y) > 0.5) return false;
      }
      if (wallBetween(this.world, from, p)) return false;
      from = p;
    }
    const line = softened([{ x: this.me.x, y: this.me.y, z: this.me.z }, ...route], 0.7);
    if (line.some((q) => isInsideHouse(this.world, q))) return false;
    this.goAlong(line, bridge);
    this.s = s1;
    this.d = 0;
    h.state = "done";
    return true;
  }

  /** Over free ground from one point to another nearby, past everything that stands there today. */
  private across(from: Vec3, to: Vec3, h: Hurdle, leg: Leg): Vec3[] | null {
    return this.overFreeGround(from, to, leg.path.segmentAt(h.s).bridge);
  }

  /** `slim`: how much nearer to everything on wheels than he likes to walk. */
  private overFreeGround(from: Vec3, to: Vec3, bridge: boolean, slim = 0): Vec3[] | null {
    const near = (p: Vec3) => Math.abs(p.y - to.y) < 4 && dist2(p, to) < 40;
    const wheels = this.wheelsNear().filter((w) => w.body.speed < 0.3 && near(w.body));
    const things = [...this.obstacles.filter(near), ...wheels.map(({ body: b }) => ({ x: b.x, z: b.z, heading: b.heading, width: (b.wide - slim) * 2, depth: b.long * 2 }))];
    const way = wayAcross(this.world, from, to, { things, bridge, maxM: dist2(from, to) + 16 });
    return way && softened(way, 0.35);
  }

  // ---------------------------------------------------------------- him and everything on wheels

  /** What does not move by itself today: his own parked vehicles, and walls and vans put in the street. */
  private standing(): Body[] {
    return [
      ...this.vehicles.filter((v) => v !== this.seat).map((v) => bodyOf(v, "thing")),
      ...this.obstacles.filter((o) => o.kind !== "puddle").map((o): Body => ({ id: o.id, kind: "thing", x: o.x, y: o.y, z: o.z, heading: o.heading, speed: 0, long: o.depth / 2, wide: o.width / 2 })),
    ];
  }

  /** On wheels himself: the metres in front of him, one point each. When he backs up, the ones behind him. */
  private roadAhead(): Vec2[] {
    if (this.me.mode === "foot" || this.stage?.type !== "go") return [];
    const { turn } = this;
    if (turn) return Array.from({ length: 6 }, (_, k) => rolled(turn.from, turn.sweeps[turn.i], turn.at + k));
    const path = this.stage.leg.path.path;
    return Array.from({ length: this.back ? 12 : 24 }, (_, k) => {
      const s = this.back ? this.s - k : this.s + k;
      const p = path.at(s);
      const r = rightOf(p.heading);
      const f = forward(p.heading);
      const over = Math.min(0, s); // before the path began, straight on back
      return { x: p.x + r.x * this.d + f.x * over, z: p.z + r.z * this.d + f.z * over };
    });
  }

  private wheelsNear(): Wheels[] {
    const me = this.me;
    const near = (p: Vec3, m: number) => Math.abs(p.x - me.x) < m && Math.abs(p.z - me.z) < m && Math.abs(p.y - me.y) < 3;
    const out: Wheels[] = [];
    for (const c of this.life.cars)
      if (near(c, 30)) {
        // Backwards is moving too, and its line leads that way then.
        const speed = Math.abs(c.speed);
        const moving = speed > 0.3;
        // A moving car may be a little faster or slower than it looks.
        out.push({ body: { id: c.id, kind: "car", x: c.x, y: c.y, z: c.z, heading: c.heading, speed, long: CAR_SIZE.long + (moving ? Math.min(2, speed * 0.3) : 0), wide: CAR_SIZE.wide }, line: moving ? c.line : null, air: moving ? 0.4 : 0.3 });
      }
    for (const v of this.vehicles) if (near(v, 14)) out.push({ body: bodyOf(v, "thing"), line: null, air: v.kind === "car" ? 0.3 : 0.2 });
    return out;
  }

  /** If he goes on like this, which of them does he touch first? `at` tells where he is in t seconds. */
  private firstTouch(at: (t: number) => { p: Vec2; s: number }, wheels: Wheels[]): { t: number; s: number; w: Wheels } | null {
    for (let t = 0.2; t <= FORESEE_S; t += 0.2) {
      const me = at(t);
      for (const w of wheels) {
        const there = w.line ? { ...w.body, ...further(w.line, w.body.speed * t) } : w.body;
        if (gapTo(me.p, there) < w.air) return { t, s: me.s, w };
      }
    }
    return null;
  }

  /** Does he stand in the road of this car already? Then stopping would be the wrong thing to do. */
  private inRoadOf(w: Wheels): boolean {
    if (!w.line) return false;
    const m = meet(w.line, { id: "me", kind: "person", x: this.me.x, y: this.me.y, z: this.me.z, heading: this.me.heading, speed: 0, ...PERSON_SIZE }, 3);
    return m !== null && m.at > 0 && Math.abs(m.side) < w.body.wide + PERSON_SIZE.wide + 0.1;
  }

  /** A car stands across his way, and there is no room beside it on the line he walks: go round it. */
  private roundWheels(leg: Leg, s: number): boolean {
    const path = leg.path.path;
    const all = this.wheelsNear().filter((x) => !x.line);
    const clear = (q: number) => all.every((x) => gapTo(path.at(q), x.body) > x.air + 0.15);
    let s1 = s;
    while (s1 < path.length && !(clear(s1) && clear(Math.min(path.length, s1 + 0.6)))) s1 += 0.3;
    for (const past of [0.8, 2.2, 4.5]) {
      const to = Math.min(path.length, s1 + past);
      const p = path.at(to);
      const goal = { x: p.x, y: p.y, z: p.z };
      const way = this.overFreeGround(this.me, to === path.length ? this.besideIt(goal, all) : goal, leg.path.segmentAt(clamp(s, 0, path.length)).bridge);
      if (way) {
        this.goAlong(way, leg.path.segmentAt(clamp(s, 0, path.length)).bridge);
        this.s = to;
        this.d = 0;
        this.heldS = 0;
        return true;
      }
      if (to === path.length) break;
    }
    return false;
  }

  /**
   * What he gets into has one exact spot to stand at, and the line that leads there
   * may run right through it. Then the last steps go round it, to its door.
   */
  private toTheDoor(leg: Leg): boolean {
    const path = leg.path.path;
    const next = this.stages[0];
    if (path.length - this.s > 8 || next?.type !== "act" || !/^(enter_car|mount|push_bike)$/.test(next.pose) || this.t < this.lookedT) return false;
    if (this.crossings.some((c) => c.state !== "done" && c.s1 > this.s) || this.hurdles.some((h) => h.state !== "done" && h.s1 > this.s)) return false;
    this.lookedT = this.t + 0.5;
    const still = this.wheelsNear().filter((w) => !w.line);
    let clear = true;
    for (let s = this.s; s < path.length && clear; s += 0.3) clear = still.every((w) => gapTo(path.at(s), w.body) > w.air);
    if (clear) return false;
    const { bridge } = leg.path.segmentAt(path.length);
    const door = this.inBetween(path.at(path.length), still);
    const way = this.overFreeGround(this.me, door, bridge) ?? this.overFreeGround(this.me, door, bridge, 0.15);
    if (!way) return false;
    const line = new Path(way);
    const steps = Math.ceil(line.length / 0.3) || 1;
    this.goAlong([way[0], ...Array.from({ length: steps }, (_, k) => this.inBetween(line.at(((k + 1) / steps) * line.length), still))], bridge);
    this.s = path.length;
    this.d = 0;
    return true;
  }

  /** Somebody has parked right beside his door: then he keeps to the middle between the two. */
  private inBetween(p: Vec3, wheels: Wheels[]): Vec3 {
    const [a, b] = wheels.map((w) => ({ w, gap: gapTo(p, w.body) })).sort((x, y) => x.gap - y.gap);
    if (!b || a.gap > 0.3 || b.gap > 1) return p;
    const r = rightOf(b.w.body.heading);
    const over = Math.sign((b.w.body.x - p.x) * r.x + (b.w.body.z - p.z) * r.z) * Math.min(0.3 - a.gap, (b.gap - a.gap) / 2);
    return { x: p.x + r.x * over, y: p.y, z: p.z + r.z * over };
  }

  /** Something is parked on the very spot he is going to: the place next to it, by the kerb if it stands right on top. */
  private besideIt(p: Vec3, wheels: Wheels[]): Vec3 {
    const on = wheels.find((w) => gapTo(p, w.body) < w.air);
    if (!on) return p;
    const b = on.body;
    const f = forward(b.heading);
    const r = rightOf(b.heading);
    const along = (p.x - b.x) * f.x + (p.z - b.z) * f.z;
    const across = (p.x - b.x) * r.x + (p.z - b.z) * r.z;
    const air = on.air + 0.1;
    const end = Math.sign(along) * (b.long + air) - along;
    const side = (sign: number) => sign * (b.wide + air) - across;
    const first = Math.abs(across) < 0.3 ? 1 : Math.sign(across);
    const outs: Array<[Vec2, number]> = [[r, side(first)], [r, side(-first)], [f, end]];
    outs.sort((one, two) => Math.abs(one[1]) - Math.abs(two[1]));
    for (const [dir, m] of outs) {
      const q = { x: p.x + dir.x * m, z: p.z + dir.z * m };
      const y = groundAt(this.world, q);
      if (!isInsideHouse(this.world, q) && !isInWater(this.world, q) && wheels.every((w) => gapTo(q, w.body) > 0.2)) return { ...q, y: Math.abs(y - p.y) < 0.5 ? y : p.y };
    }
    return p;
  }

  /** Is there free ground round it, and how much longer is that than straight on? */
  private pastIt(h: Hurdle, leg: Leg): { extraM: number } | null {
    if (h.shut) return null;
    const from = Math.max(0, Math.min(h.s0 - LOOK_M, Math.max(this.s, h.s0 - LOOK_M)));
    const found = this.wayRound(h, leg, leg.path.path.at(from));
    return found && { extraM: new Path(found.way).length - (found.s1 - from) };
  }

  private goPast(h: Hurdle) {
    h.state = "dodging";
    h.look = h.kerb = true;
    this.status = "Walking round it";
  }

  /** Round the whole thing and back to the line behind it, if the ground there allows. */
  private wayRound(h: Hurdle, leg: Leg, from: Vec3): { way: Vec3[]; s1: number } | null {
    const path = leg.path.path;
    for (const past of [1.2, 2.6, 4.5]) {
      const s1 = Math.min(path.length, h.s1 + past);
      const back = path.at(s1);
      const way = this.across({ x: from.x, y: from.y, z: from.z }, { x: back.x, y: back.y, z: back.z }, h, leg);
      if (way) return { way, s1 };
      if (s1 === path.length) break;
    }
    return null;
  }

  private lookRound(h: Hurdle, leg: Leg): boolean {
    const found = this.wayRound(h, leg, this.me);
    if (!found) return false;
    this.goAlong(found.way, leg.path.segmentAt(h.s).bridge);
    this.s = found.s1;
    this.d = 0;
    h.state = "done";
    return true;
  }

  /** Out of the gap, but the street turns here and leads past the side of the thing: walk round its corner. */
  private clearCorner(o: Obstacle, out: Vec3, heading: number, path: MovePath["path"], s1: number) {
    const next = path.at(Math.min(path.length, this.s + 0.6));
    if (this.s >= s1 || (!covered(o, next, next, 0.05) && !covered(o, out, next, 0.05))) return;
    const goal = path.at(Math.min(path.length, s1 + 0.3));
    const f = forward(heading);
    const r = rightOf(heading);
    const side = (goal.x - o.x) * r.x + (goal.z - o.z) * r.z >= 0 ? 1 : -1;
    const wide = side * (o.width / 2 + 0.55);
    const deep = o.depth / 2 + 0.6;
    const corner = { x: o.x + r.x * wide + f.x * deep, y: out.y, z: o.z + r.z * wide + f.z * deep };
    if (isInsideHouse(this.world, corner)) return;
    this.goAlong(softened([out, corner, { x: goal.x, y: goal.y, z: goal.z }], 0.6), path.length > 0 && this.stage?.type === "go" && this.stage.leg.path.segmentAt(this.s).bridge);
    this.s = Math.min(path.length, s1 + 0.3);
    this.d = 0;
  }

  /** Off his line for a few steps, along these points, with his feet on the ground that is there. */
  private goAlong(way: Vec3[], bridge: boolean) {
    const line = new Path(way);
    const pts: Vec3[] = line.pts.slice(0, line.pts.length < 2 ? 1 : 0);
    for (let i = 1; i < line.pts.length; i++) {
      const steps = bridge ? 1 : Math.max(1, Math.ceil((line.cum[i] - line.cum[i - 1]) / 0.4));
      for (let k = i === 1 ? 0 : 1; k <= steps; k++) {
        const s = lerp(line.cum[i - 1], line.cum[i], k / steps);
        const p = line.at(s);
        const y = bridge ? p.y : groundAt(this.world, p);
        // It begins and ends at the height of the line he leaves and comes back to.
        const own = Math.abs(y - p.y) < 0.8 ? clamp(Math.min(s, line.length - s), 0, 1) : 0;
        pts.push({ x: p.x, y: lerp(p.y, y, own), z: p.z });
      }
    }
    this.round = { path: new Path(pts), s: 0, bridge };
  }

  private stepRound(dt: number, r: NonNullable<Traveller["round"]>) {
    const me = this.me;
    const cars = this.wheelsNear().filter((w) => w.body.kind === "car" && w.body.id !== this.squeezing?.id);
    // One has come to stand right on these few steps. A short way past it he takes at once; before he turns back he gives the driver a moment to go on.
    const on = cars.find((w) => !w.line && [0.3, 0.6, 0.9, 1.2].some((m) => gapTo(r.path.at(r.s + m), w.body) < Math.min(0.12, gapTo(me, w.body))));
    const other = on && (this.heldS === 0 || this.heldS > 4) ? this.overFreeGround(me, r.path.at(r.path.length), r.bridge) : null;
    const goes = other !== null && (this.heldS > 4 || new Path(other).length < r.path.length - r.s + 2);
    if (goes) {
      this.goAlong(other, r.bridge);
      r = this.round!;
    }
    const bend = Math.abs(angleDelta(me.heading, r.path.at(r.s + 0.6).heading));
    const pace = Math.min(1.25, this.body.pace) * PACE[this.style] * clamp(1.15 - bend, 0.3, 1);
    // Off the pavement he still looks out for cars.
    const coming = cars.filter((w) => w.line);
    const touch = coming.length ? this.firstTouch((t) => ({ p: r.path.at(r.s + pace * t), s: r.s + pace * t }), coming) : null;
    const wait = on && !goes ? on : touch !== null && touch.t < 2.4 && !this.inRoadOf(touch.w) ? touch.w : null;
    this.letPass(dt, 0, wait);
    const speed = wait ? 0 : pace;
    me.speed = approach(me.speed, speed, (speed > me.speed ? 1.05 : 2.1) * dt);
    r.s = Math.min(r.path.length, r.s + me.speed * dt);
    const p = r.path.at(r.s);
    me.heading += clamp(angleDelta(me.heading, r.path.at(r.s + 0.25).heading), -3.2 * dt, 3.2 * dt);
    me.x = p.x;
    me.z = p.z;
    me.y += clamp(p.y - me.y, -0.9 * dt, 0.9 * dt);
    me.pose = me.speed < 0.08 ? "stand" : "walk";
    if (r.s >= r.path.length - 0.01) this.round = null;
  }

  /** A few steps to an exact spot, off the line it was following. */
  private stepTo(dt: number, to: Vec3) {
    const me = this.me;
    const dx = to.x - me.x;
    const dz = to.z - me.z;
    const left = Math.hypot(dx, dz);
    const turn = angleDelta(me.heading, headingOf(dx, dz));
    if (left > 0.12) me.heading += clamp(turn, -3.4 * dt, 3.4 * dt);
    // Small corrections are made without turning; for anything more it looks where it goes.
    const want = left > 0.5 && Math.abs(turn) > 0.9 ? 0.18 : clamp(Math.sqrt(2 * 1.1 * left), 0.16, 0.95);
    me.speed = approach(me.speed, want, (want > me.speed ? 1.05 : 2.1) * dt);
    const step = Math.min(left, me.speed * dt);
    me.x += (dx / Math.max(left, 1e-6)) * step;
    me.z += (dz / Math.max(left, 1e-6)) * step;
    me.y += clamp(to.y - me.y, -0.7 * dt, 0.7 * dt);
    me.pose = "walk";
  }

  private endLeg(leg: Leg) {
    const v = leg.vehicle;
    // Getting out takes as long as getting in; the planner counts a few seconds for both by itself.
    const fuss = v && this.boardedT !== null ? Math.max(0, 2 * (leg.startedT - this.boardedT) - CHANGE_S[v.kind]) : null;
    this.boardedT = null;
    this.memory.learnMode(leg.mode, leg.expectedS, Math.max(1, this.t - leg.startedT), v ? fuss : 0);
    this.presence.on = this.presence.waitingAt = null;
    this.stage = null;
    if (this.stages.length) this.nextStage();
    else this.arrive();
  }

  /** Stop at the kerb, look both ways, go when it is safe. */
  private crossingStop(seg: PathSegment): number {
    void seg;
    this.presence.on = null;
    this.presence.waitingAt = null;
    for (const c of this.crossings) {
      if (c.state === "done" || c.s1 < this.s) {
        c.state = "done";
        continue;
      }
      if (c.s0 - this.s > 8) return Infinity;
      if (!c.live) {
        c.state = "done";
        continue;
      }
      if (c.state === "ahead") {
        c.state = "looking";
        c.sinceT = this.t;
      }
      if (c.state === "looking") {
        const gap = c.s0 - 0.45 - this.s;
        if (gap < 2.4) this.presence.waitingAt = c.key;
        if (gap < 0.7 && c.arrivedT < 0) c.arrivedT = this.t;
        const needS = (c.s1 - c.s0) / 1.35 + 0.6;
        const waited = c.arrivedT < 0 ? 0 : this.t - c.arrivedT;
        const nerve = 1.4 - Math.min(0.9, waited / 60) + this.temperament.caution * 0.8;
        const light = c.type === "signals" ? this.life.walkLight(c.key) : null;
        const clear = light ? light.green && light.leftS > needS * 0.75 : this.life.carGap(c.key) > needS + nerve;
        if (clear && this.t - c.sinceT > 0.8 && gap < 1.8) {
          c.state = "on";
          this.memory.learnCrossing(c.type, c.key, waited);
        } else return Math.max(0, gap);
      }
      this.presence.on = c.key;
      return Infinity;
    }
    return Infinity;
  }

  /** What to do about the next thing in the way. */
  private hurdleStop(leg: Leg): { stop: number; offset: number; to?: Vec3; hold?: boolean; round?: boolean } {
    const none = { stop: Infinity, offset: 0 };
    const h = this.hurdles.find((x) => x.state !== "done");
    if (!h) return none;
    const front = h.s0 - this.s;
    if (front > 26) return none;
    if (this.s > h.s1 + 0.5) {
      h.state = "done";
      return none;
    }
    if (h.state === "unseen") {
      if (front > 5 && !lineOfSight(this.world, this.me, h.o)) return none;
      const sideways = this.wayPast(h, leg);
      // Nobody walks metres out of the way for something he can simply step over.
      const low = OBSTACLES[h.o.kind].moves(h.o).some((m) => m.move === "step_over" && this.memory.chance(m.move, m.difficulty, this.fatigue) > 0.7);
      if (sideways && !(low && Math.abs(sideways) > 1.2)) {
        h.state = "dodging";
        h.offset = sideways;
        const onPavement = leg.path.segmentAt(h.s).kind === "sidewalk";
        this.note(`${OBSTACLES[h.o.kind].label}: ${!h.kerb ? "there is room to walk past it" : onPavement ? "I'll step off the pavement to get past it" : "I'll get past it at the side"}.`);
      } else if (!low && (this.pastIt(h, leg)?.extraM ?? 99) < 2.5) {
        this.goPast(h);
        this.note(`${OBSTACLES[h.o.kind].label}: there is room to walk round it.`);
      } else {
        h.state = "thinking";
        h.kerb = false;
        h.startedT = this.t;
        if (this.trip) this.trip.problems++;
        this.askAboutHurdle(h, leg);
      }
    }
    if (h.state === "dodging" && h.kerb && front > 0.2 && front < 2.6 + Math.abs(h.offset) * 1.6 && Math.abs(this.d - h.offset) > Math.abs(h.offset) * 0.75 && this.carComing(h.o)) {
      this.lookAt({ x: h.o.x, y: h.o.y + 1.2, z: h.o.z }, 0.6);
      return { stop: Math.max(0, front - 1.6 - Math.abs(h.offset)), offset: 0, hold: true };
    }
    if (h.state === "dodging" && (h.kerb || Math.abs(h.offset) > 1.5)) {
      if (front > (h.look ? LOOK_M : 1.6 + Math.abs(h.offset) * 0.7)) return none;
      if ((!h.look && this.walkRound(h, leg)) || this.lookRound(h, leg)) return { ...none, round: true };
      h.shut = true;
      h.state = "unseen";
      return { stop: Math.max(0, front - 1.4), offset: 0, hold: front < 2 };
    }
    if (h.state === "dodging") return { stop: Infinity, offset: front < 1.5 + Math.abs(h.offset) * 2.1 ? h.offset : 0 };
    if (h.state === "waiting") {
      if (this.t >= h.waitUntil) {
        if (this.rand() < 0.5 && OBSTACLES[h.o.kind].clears > 0) {
          this.note(`${OBSTACLES[h.o.kind].label} cleared.`);
          this.finishHurdle(h, true, "It cleared while I waited.");
          this.removeObstacle(h.o.id);
          return none;
        }
        h.state = "thinking";
        this.askAboutHurdle(h, leg);
      }
      return { stop: Math.max(0, front - 1.6), offset: 0, hold: front < 2 };
    }
    if (h.state === "thinking") {
      if (!this.pending) this.askAboutHurdle(h, leg);
      return { stop: Math.max(0, front - 1.4), offset: 0, hold: front < 2 };
    }
    if (h.state === "doing" && h.move) {
      const run = (h.move === "vault" || h.move === "jump" ? 0.75 : 0.5) + 0.12;
      const near = front <= run;
      if (h.move === "squeeze") {
        // Walk up to it along the street, then take the few steps over to the gap.
        if (front > 1.6) return { stop: Math.max(0.12, front - 1.45), offset: 0 };
        const { from } = this.lane(h, leg);
        if (dist2(this.me, from) > 0.02) {
          if (lineOfSight(this.world, this.me, from)) return { stop: 0, offset: 0, to: from };
          const way = this.across(this.me, from, h, leg);
          if (way) {
            this.goAlong(way, leg.path.segmentAt(h.s).bridge);
            return { ...none, round: true };
          }
        }
      } else if (!near) return { stop: Math.max(0.06, front - run + 0.03 + MOVES[h.move].inV ** 2 / 2.3), offset: this.spotAt(h, leg) };
      this.tryMove(h, leg);
    }
    return none;
  }

  /** Sideways offset that clears the obstacle on free ground, or 0 when it fills the way. */
  private wayPast(h: Hurdle, leg: Leg): number {
    if (h.shut) return 0;
    const p = leg.path.path.at(h.s);
    const r = rightOf(p.heading);
    const centre = (h.o.x - p.x) * r.x + (h.o.z - p.z) * r.z;
    const half = h.o.width / 2 + 0.45;
    // Street and obstacle are rarely quite parallel, so look at the whole length of it.
    const clear = (off: number) => {
      for (let s = h.s0 - 0.5; s <= h.s1 + 0.5; s += 0.4) {
        const q = leg.path.path.at(clamp(s, 0, leg.path.path.length));
        const n = rightOf(q.heading);
        const at = { x: q.x + n.x * off, z: q.z + n.z * off };
        if (covered(h.o, at, at, 0.3)) return false;
      }
      return true;
    };
    const beside = (side: 1 | -1) => {
      let off = centre + side * half;
      for (let k = 0; k < 12 && !clear(off); k++) off += side * 0.15;
      return clear(off) ? off : NaN;
    };
    const options = [beside(1), beside(-1)].filter((o) => !Number.isNaN(o)).sort((a, b) => Math.abs(a) - Math.abs(b));
    const square = onSquare(this.world, p);
    // It has to be free all the way along, not only at the middle.
    const at = [h.s0 - 1, h.s, h.s1 + 1];
    for (const off of options) {
      const side = off > 0 ? 1 : -1;
      const need = Math.abs(off);
      if (need > 7) continue;
      const strip = at.every((s) => {
        const q = leg.path.path.at(clamp(s, 0, leg.path.path.length));
        const room = leg.path.room(this.world, clamp(s, 0, leg.path.path.length));
        return Math.max(side > 0 ? room.right : room.left, square ? openRoom(this.world, q, q.heading, side, need + 0.6) - 0.3 : 0) >= need;
      });
      if (strip) return off;
      // Off the pavement then, for a few steps: into the road or over open ground, as anyone would.
      let open = need < 5.5;
      for (let s = h.s0 - 1; open && s <= h.s1 + 1; s += 1.2) open = this.walkable(leg, s, off);
      if (open) {
        h.kerb = true;
        return off;
      }
    }
    return 0;
  }

  /** Is there ground to walk on beside the line, level enough and not in the water? */
  private walkable(leg: Leg, s: number, off: number): boolean {
    const at = clamp(s, 0, leg.path.path.length);
    const seg = leg.path.segmentAt(at);
    if (seg.passage || seg.kind === "steps") return false;
    const q = leg.path.path.at(at);
    if (sideRoom(this.world, q, q.heading, off > 0 ? 1 : -1, Math.abs(off) + 0.5) < Math.abs(off) + 0.3) return false;
    const r = rightOf(q.heading);
    const p = { x: q.x + r.x * off, z: q.z + r.z * off };
    if (seg.bridge) return onDeck(this.world, p, q.y);
    return !isInWater(this.world, p) && Math.abs(groundAt(this.world, p) - groundAt(this.world, q)) < 0.15 + 0.2 * Math.abs(off);
  }

  /** Is a car about to come past here? */
  private carComing(o: Obstacle): boolean {
    return this.life.cars.some((c) => {
      const dx = o.x - c.x;
      const dz = o.z - c.z;
      const d = Math.hypot(dx, dz);
      if (d > 30 || Math.abs(c.y - o.y) > 3) return false;
      const f = forward(c.heading);
      const towards = (dx * f.x + dz * f.z) / Math.max(1, d);
      return d < 6 ? c.speed > 0.4 : c.speed > 1 && towards > 0.6;
    });
  }

  private askAboutHurdle(h: Hurdle, leg: Leg) {
    if (this.pending) return; // something else is on his mind; it stays in front of him until then
    const spec = OBSTACLES[h.o.kind];
    const f = this.fatigue;
    const options: Option[] = [];
    const moves = spec.moves(h.o).filter((m) => m.move !== "squeeze" || this.laneInReach(h, leg));
    for (const { move, difficulty } of moves) {
      if (!fitsIn(this.me.outfit, move, h.o)) continue;
      // General skill says one thing; having just failed at this very wall says another.
      const failed = h.fails[move] ?? 0;
      const chance = this.memory.chance(move, difficulty, f) * 0.45 ** failed;
      if (chance < 0.06 || failed >= 3) continue;
      const m = MOVES[move];
      const skill = this.memory.skill(move);
      options.push({
        id: move,
        label: m.label,
        timeS: withRetries(this.memory.moveSeconds(move, difficulty, h.o.depth), chance),
        risk: (1 - chance) * (m.harm ?? 1),
        effort: m.effort(difficulty) / Math.max(0.2, chance),
        rude: m.rude,
        joy: m.joy ?? 0,
        detail: `${sizeOf(h.o, move)}; ${failed ? `just failed here${failed > 1 ? ` ${failed} times` : ""}` : skill.tries ? `managed ${skill.wins} of ${skill.tries} so far` : "never tried"}, I give myself ${Math.round(chance * 100)}%`,
      });
    }
    const past = this.pastIt(h, leg);
    if (past) options.push({ id: "past", label: `Walk round the end of it (+${Math.max(1, Math.round(past.extraM))} m)`, timeS: 1 + Math.max(0, past.extraM) / 1.25, risk: 0.03, effort: Math.max(0, past.extraM) * 0.004, rude: 0, joy: 0, detail: "there is free ground beside it" });
    // Having gone round this one twice already, the map is wrong about there being another way.
    const detour = (this.avoided.get(h.o.id) ?? 0) < 2 ? this.detour(h, leg) : null;
    if (detour && (detour.extraS < 1500 || !options.length)) options.push({ id: "around", label: `Go round${detour.extraM > 15 ? ` (+${Math.round(detour.extraM)} m)` : ""}`, timeS: Math.max(4, detour.extraS), risk: 0.03, effort: Math.max(0, detour.extraM) * 0.004 + Math.max(0, detour.extraClimb) * 0.3, rude: 0, joy: 0, detail: detour.via });
    if (spec.clears > 0 && this.waitedFor !== h.o.id) options.push({ id: "wait", label: "Wait a moment", timeS: 26 + 12 / spec.clears, risk: 0.25, effort: 0, rude: 0, joy: -0.02 });
    const again = options.length ? null : this.detour(h, leg);
    if (again) options.push({ id: "around", label: `Go round (+${Math.round(Math.max(0, again.extraM))} m)`, timeS: Math.max(4, again.extraS), risk: 0.1, effort: Math.max(0, again.extraM) * 0.004, rude: 0, joy: 0, detail: again.via });
    // Vans drive off and crowds move on: with nothing better to do, be patient.
    if (!options.length && spec.clears > 0) options.push({ id: "wait", label: "Wait until it is gone", timeS: 30 + 12 / spec.clears, risk: 0.25, effort: 0, rude: 0, joy: -0.02 });
    if (!options.length) {
      // Nothing it believes it can do: try the least bad move anyway, or turn back for good.
      const last = moves.find((m) => (h.fails[m.move] ?? 0) < 4);
      if (!last) {
        // Shut in on all sides. Before giving up, ask for help and give somebody the time to come.
        h.asked = (h.asked ?? 0) + 1;
        if (h.asked > 3) {
          this.giveUp(`${cap(spec.phrase)}, and there is no other way.`);
          this.clearPlans();
          return;
        }
        if (h.asked === 1) this.trouble(`${cap(spec.phrase)}${this.streetName() ? ` on ${this.streetName()}` : ""}, and I see no other way.`);
        this.say(h.asked === 1 ? "I am stuck here. Could you clear the way for me?" : "I am still stuck. Is anybody there?", "everyone");
        // Until somebody comes, one more try each time is enough.
        h.fails = Object.fromEntries(moves.map((m) => [m.move, 3]));
        h.state = "waiting";
        h.waitUntil = this.t + 70;
        this.status = "Stuck, waiting for help";
        return;
      }
      options.push({ id: last.move, label: MOVES[last.move].label, timeS: 30, risk: 0.9, effort: 5, rude: MOVES[last.move].rude, joy: 0, detail: "I doubt it, but there is no other way" });
    }
    this.trouble(`${cap(spec.phrase)}${this.streetName() ? ` on ${this.streetName()}` : ""}.`);
    this.ask({ kind: "obstacle", situation: `${thereIs(spec.phrase)}, ${Math.max(1, Math.round(h.s - this.s))} m ahead.`, facts: this.memory.data.places[h.o.edgeKey] ? [`I have had trouble here before: ${this.memory.data.places[h.o.edgeKey].what}.`] : [], options }, (a, d) => {
      h.decision = d;
      if (a.say) this.say(a.say, "self");
      const other = detour ?? again;
      if (a.option === "past") {
        this.goPast(h);
      } else if (a.option === "around" && other) {
        this.goRound(h, leg, other);
      } else if (a.option === "wait") {
        h.state = "waiting";
        this.waitedFor = h.o.id;
        h.waitUntil = this.t + 18 + this.rand() * 14;
        this.status = "Waiting for the way to clear";
      } else {
        const chosen = spec.moves(h.o).find((m) => m.move === a.option)!;
        h.move = chosen.move;
        h.difficulty = chosen.difficulty;
        h.state = "doing";
        this.status = `Going to ${lower(MOVES[chosen.move].label)}`;
      }
    });
  }

  private detour(h: Hurdle, leg: Leg): Detour | null {
    const g = this.world.graph;
    const goal = this.goalSnap(leg);
    if (!goal) return null;
    const beliefs = this.beliefs();
    const known = this.obstacles.filter((o) => o === h.o || this.avoided.has(o.id));
    const closed = new Set(known.flatMap((o) => [...this.touchedBy(o)]));
    const into = this.freeEnds(goal.edge, goal.t, known);
    if (into === "none") return null;
    // What he remembers as closed may be open again: with no other way left, he goes and looks.
    for (const isBlocked of [(k: string) => closed.has(k) || beliefs.isBlocked(k), (k: string) => closed.has(k)]) {
      // Whether there is a way at all is quickly seen; which one is best takes longer.
      const leads = reaching(g, into === undefined ? [goal.edge.a, goal.edge.b] : [into], "foot", isBlocked);
      // Right in front of it everything may look shut. A few steps back there is often a way.
      for (const back of [0, 3, 6, 10, 16, 25]) {
        if (back > this.s) break;
        const cur = this.edgeAt(leg.path, this.s - back);
        const p = back ? leg.path.path.at(this.s - back) : this.me;
        if (back && closed.has(cur.key)) continue;
        const a = g.nodes[cur.a];
        const b = g.nodes[cur.b];
        const t = clamp(((p.x - a.x) * (b.x - a.x) + (p.z - a.z) * (b.z - a.z)) / (cur.len * cur.len), 0, 1);
        const out = this.freeEnds(cur, t, known);
        if (out === "none" || !(out === undefined ? [cur.a, cur.b] : [out]).some((n) => leads[n])) continue;
        const route = planRoute(g, { edge: cur, t, x: p.x, z: p.z, d: 0 }, goal, { beliefs: { ...beliefs, isBlocked }, leaveVia: out, enterVia: into });
        if (!route) continue;
        const left = this.remaining(leg);
        const extraS = route.timeS + back / 1.2 - left.timeS;
        if (extraS > 2700) return null;
        return { route, back, extraS, extraM: route.lengthM + back - left.metres, extraClimb: route.climbM - left.climb, via: route.via.length ? `via ${listed(route.via.slice(0, 2))}` : "by side streets" };
      }
    }
    return null;
  }

  /** The end of an edge that can still be reached from `t`: a node, "none", or undefined when both can. */
  private freeEnds(e: GEdge, t: number, known: Obstacle[]): number | "none" | undefined {
    const g = this.world.graph;
    const a = g.nodes[e.a];
    const b = g.nodes[e.b];
    let toA = true;
    let toB = true;
    for (const o of known) {
      if (!this.touchedBy(o).has(e.key)) continue;
      const at = ((o.x - a.x) * (b.x - a.x) + (o.z - a.z) * (b.z - a.z)) / (e.len * e.len);
      if (at > t) toB = false;
      else toA = false;
    }
    return toA && toB ? undefined : toA ? e.a : toB ? e.b : "none";
  }

  /** Every stretch of street this thing stands across, not only the one it was put on. */
  private touchedBy(o: Obstacle): Set<string> {
    const g = this.world.graph;
    const out = new Set([o.edgeKey]);
    for (const e of g.index.near(o, (o.width + o.depth) / 2 + 1)) {
      const p = g.nodes[e.a];
      const q = g.nodes[e.b];
      if (Math.abs((p.y + q.y) / 2 - o.y) > 4) continue;
      // People walk a little beside the mapped line, so leave a margin.
      if (covered(o, p, q, 0.7)) out.add(e.key);
    }
    return out;
  }

  private goRound(h: Hurdle, leg: Leg, { route, back }: Detour) {
    for (const k of this.touchedBy(h.o)) this.shut.add(k);
    this.avoided.set(h.o.id, (this.avoided.get(h.o.id) ?? 0) + 1);
    const lasts = (h.o.until - this.t) * 1000;
    const l = this.memory.learnPlace(h.o.edgeKey, Math.max(20, h.decision?.options.find((o) => o.id === "around")?.timeS ?? 30), OBSTACLES[h.o.kind].phrase, { blockedForMs: lasts > 1_200_000 ? Math.min(lasts, 7 * 86_400_000) : undefined, where: this.streetName() });
    this.events.push({ type: "lesson", t: this.t, lesson: l });
    this.finishHurdle(h, true, "Went another way.");
    const me = { x: this.me.x, y: this.me.y, z: this.me.z };
    const last = leg.path.path.pts[leg.path.path.pts.length - 1];
    const lead = Array.from({ length: Math.floor(back) }, (_, i) => ({ ...leg.path.path.at(this.s - 1 - i), edge: this.edgeAt(leg.path, this.s - 1 - i) }));
    leg.path = buildMovePath(this.world, route, { from: me, to: last, lead });
    this.s = 0;
    this.d = 0;
    this.newPath(leg);
    this.status = "Going another way";
  }

  /** How far beside his line he goes over or under it: through its free part, not against a post or along the house. */
  private spotAt(h: Hurdle, leg: Leg): number {
    const p = leg.path.path.at(h.s);
    const r = rightOf(p.heading);
    const middle = (h.o.x - p.x) * r.x + (h.o.z - p.z) * r.z;
    const free = Math.max(0, opening(h.o) - ELBOW_ROOM);
    const off = clamp(0, middle - free, middle + free);
    const side = off < 0 ? -1 : 1;
    const { left, right } = leg.path.room(this.world, h.s);
    // Along a road he keeps to its edge, but the free part may be further out than that: as far as the houses let him.
    const { bridge, passage } = leg.path.segmentAt(h.s);
    const room = Math.max(side < 0 ? left : right, bridge || passage ? 0 : sideRoom(this.world, p, p.heading, side, Math.abs(off) + 0.8) - 0.35);
    return side * Math.min(Math.abs(off), room);
  }

  private tryMove(h: Hurdle, leg: Leg) {
    const move = h.move!;
    const f = this.fatigue;
    const ok = this.rand() < trueChance(move, h.difficulty, f);
    const path = leg.path.path;
    const half = (h.s1 - h.s0) / 2 - CLEAR_M;
    const farS = Math.min(path.length - 0.05, h.s + half + BEYOND_M);
    const d = move === "squeeze" ? 0 : this.spotAt(h, leg);
    const far = path.at(farS);
    const aside = rightOf(far.heading);
    const p = { x: far.x + aside.x * d, y: far.y, z: far.z + aside.z * d };
    const v0 = Math.min(this.me.speed, MOVES[move].inV + 0.15);
    // Out of a standstill the first steps take longer.
    const slow = move === "step_over" || move === "wade" ? 0.35 * Math.max(0, MOVES[move].inV - v0) : 0;
    const seconds = MOVES[move].seconds(h.difficulty, h.o.depth) * (0.92 + this.rand() * 0.2) + slow;
    const start = this.t;
    const failAt = ok ? null : (MOVES[move].failsAt ?? 0.42);
    const readyS = MOVES[move].readyS ?? 0;
    const failT = failAt === null ? undefined : readyS + (seconds - readyS) * failAt;
    const lane = move === "squeeze" ? this.lane(h, leg) : null;
    // Whoever jumps short is in the water already, and on his way out of it.
    const onward = !ok && move === "jump";
    const here = path.at(this.s);
    const [f0, r0] = [forward(here.heading), rightOf(here.heading)];
    const [dx, dz] = [this.me.x - here.x, this.me.z - here.z];
    /** Where the line is again, seen from beside it. */
    const rejoin = (at: Vec3, lo: number, hi: number) => {
      this.s = path.project(at, clamp(lo, 0, path.length), clamp(hi, 0, path.length)).s;
      const q = path.at(this.s);
      const r = rightOf(q.heading);
      this.d = clamp((at.x - q.x) * r.x + (at.z - q.z) * r.z, -4, 4);
    };
    this.act = {
      pose: move,
      t: 0,
      dur: failT === undefined ? seconds : failT + (onward ? 1.2 : GET_OVER_IT_S),
      from: { x: this.me.x, y: this.me.y, z: this.me.z },
      to: lane ? lane.to : p,
      over: lane ? undefined : { move, path, middle: h.s, half, height: h.o.height, from: this.s + dx * f0.x + dz * f0.z - h.s, beside: dx * r0.x + dz * r0.z, d },
      v0,
      v1: ok || onward ? Math.min(MOVES[move].outV, this.cruise(leg.path.segmentAt(farS), 0), Math.sqrt(2.3 * Math.max(0, path.length - farS))) : 0,
      heading: lane?.heading,
      failAt,
      failT,
      onward,
      readyS,
      end: () => {
        const l = this.memory.learnMove(move, h.difficulty, f, ok, this.t - start, h.fails[move]);
        if (l) this.events.push({ type: "lesson", t: this.t, lesson: l });
        this.me.energy = Math.max(0, this.me.energy - MOVES[move].effort(h.difficulty) * (ok ? 1 : 1.3));
        if (lane) {
          rejoin(ok ? lane.to : lane.from, ok ? h.s0 : h.s0 - 3, ok ? h.s1 + 4 : h.s0);
          if (ok) this.clearCorner(h.o, lane.to, lane.heading, path, h.s1);
          if (ok && !this.round && !lineOfSight(this.world, lane.to, path.at(this.s))) this.lookRound(h, leg);
        }
        else if (ok || onward) [this.s, this.d] = [farS, d];
        if (!ok && this.trip) this.trip.failures++;
        if (onward) {
          this.finishHurdle(h, false, "Landed short, in the water.");
          this.trouble(`Not far enough: wet shoes. ${l?.text ?? ""}`.trim());
        } else if (ok) {
          this.finishHurdle(h, true);
          const spent = this.t - h.startedT;
          if (spent > 12) this.memory.learnPlace(h.o.edgeKey, spent, OBSTACLES[h.o.kind].phrase, { where: this.streetName() });
        } else {
          h.fails[move] = (h.fails[move] ?? 0) + 1;
          this.trouble(`That did not work. ${l?.text ?? ""}`.trim());
          if (h.decision) h.decision.outcome = { ok: false, seconds: Math.round(this.t - start) };
          h.state = "thinking";
          this.askAboutHurdle(h, leg);
        }
      },
    };
    this.status = cap(doing(MOVES[move].label));
  }

  private finishHurdle(h: Hurdle, ok: boolean, note?: string) {
    h.state = "done";
    if (h.decision) h.decision.outcome = { ok, seconds: Math.round(this.t - h.startedT), note };
  }

  /** How far beside his line he has made up his mind to walk, since when, and when he last thought about it. Choosing afresh at every step he would weave. */
  private kept = { d: 0, since: -Infinity, t: -Infinity };

  /**
   * Choose a sideways position that gives people and cars room. Behind people he
   * slows down; a car that comes closer than he likes is let past first.
   */
  private sidestep(leg: Leg, forced: number | null, pace: number): Sidestep {
    const path = leg.path.path;
    const me = this.me;
    const people = forced === null ? this.peopleAhead(leg) : [];
    // How narrow it gets behind somebody matters once he is past them. Before that it would send him to their other side at the last moment.
    const look = Math.min(2.5, ...people.filter((p) => p.s > 0).map((p) => p.s + 0.3));
    const kerb = people.some((p) => p.real);
    const room = narrowest(...[0, Math.min(1, look), look].map((k) => leg.path.room(this.world, this.s + k, kerb)));
    const aside = this.life.inTheWay.get("me");
    const r0 = rightOf(path.at(this.s).heading);
    // A driver behind him would like to get past: over to that side of the street.
    const drift = aside ? (aside.x * r0.x + aside.z * r0.z >= 0 ? room.right : -room.left) : 0.14 * Math.sin(this.s * 0.09 + this.wobble);
    const base = forced ?? clamp(drift, -room.left, room.right);
    const wheels = this.wheelsNear();
    if (this.squeezing && this.s > this.squeezing.until) this.squeezing = null;
    if (!people.length && !wheels.length) return { d: base, slow: forced ? 0.85 : 1, stop: Infinity, by: null, blocked: null };

    const walkOn = (aim: number) => {
      let { s, d } = this;
      let v = me.speed;
      let was = 0;
      return (t: number) => {
        const dt = t - was;
        was = t;
        v = Math.min(Math.max(0.7, pace), v + 1.05 * dt);
        s = Math.min(path.length, s + v * dt);
        d = sideways(d, aim, v, dt);
        const p = path.at(s);
        const r = rightOf(p.heading);
        return { p: { x: p.x + r.x * d, z: p.z + r.z * d }, s };
      };
    };
    const touching = wheels.filter((w) => w.body.id !== this.squeezing?.id);
    const within = (c: number) => c <= room.right + 1e-6 && c >= -room.left - 1e-6;
    const options = forced !== null ? [forced] : [base, this.d, 0.55, -0.55, 0.95, -0.95, 1.4, -1.4, room.right, -room.left].filter((c, i) => i < 1 || within(c));
    /** What speaks against walking over there, unless that is `limit` or more. */
    const weigh = (c: number, limit: number) => {
      let cost = Math.abs(c - base) * 0.35 + Math.abs(c - this.d) * 0.3 + (c < 0 ? 0.08 : 0);
      let tight = 0;
      for (const p of people) {
        const closing = Math.max(0.3, me.speed - p.v);
        const eta = Math.max(0, p.s) / closing;
        if (eta > 5) continue;
        // Where he will be by then: a step to the side takes its time, and there may be a wall. Beside them he already thinks of the next step.
        const gap = Math.abs(p.d - sideways(this.d, clamp(c, -p.room.left, p.room.right), Math.max(0.7, me.speed), Math.max(0.6, eta)));
        const air = p.real ? 1 : 0.78;
        if (gap < air) {
          const urgency = 1 - eta / 6;
          cost += (air - gap) * 5 * urgency;
          // Whoever stands there will not step aside. Better the other side at once than squeezing past.
          if (p.still) cost += Math.max(0, 0.55 - gap) * 6;
          if (gap < 0.5 && p.s > 0 && p.s < 2.2) tight = Math.max(tight, 1 - p.s / 2.4);
        }
      }
      if (cost >= limit) return null;
      const touch = touching.length ? this.firstTouch(walkOn(c), touching) : null;
      const hits = touch ? 20 * (1 - touch.t / (FORESEE_S + 1)) : 0;
      return cost + hits < limit ? { d: c, cost: cost + hits, hits, tight, touch } : null;
    };
    // He sticks to what he has decided unless something else is clearly better, the more so the shorter ago that was.
    const { kept } = this;
    const stay = forced === null && this.t - kept.t < 0.3 && within(kept.d) ? weigh(kept.d, Infinity) : null;
    let best = stay ?? weigh(options[0], Infinity)!;
    let limit = stay ? stay.cost - (0.5 + 0.35 * stay.hits) * (1 + 2 * clamp(1 - (this.t - kept.since), 0, 1)) : best.cost;
    for (const c of options) {
      const other = weigh(c, limit);
      if (other) [best, limit] = [other, other.cost];
    }
    if (forced === null) this.kept = { d: best.d, t: this.t, since: stay && Math.abs(best.d - kept.d) < 0.05 ? kept.since : this.t };
    const out: Sidestep = { d: best.d, slow: forced ? 0.85 : clamp(1 - best.tight, 0.12, 1), stop: Infinity, by: null, blocked: null };
    const touch = best.touch;
    if (!touch) return out;
    const free = touch.s - this.s;
    if (touch.w.line) {
      const crossing = this.crossings.some((c) => c.state === "on" && this.s > c.s0);
      if (!crossing && !this.inRoadOf(touch.w)) Object.assign(out, { stop: Math.max(0, free - 0.5), by: touch.w });
    } else {
      Object.assign(out, { stop: Math.max(0, free - 0.2), by: touch.w });
      if (free < LOOK_M + 0.5) out.blocked = touch.s;
    }
    return out;
  }

  /** People on the next few metres, or just behind him: how far ahead, how far to the side, how fast they go his way, and the room there is beside them. */
  private peopleAhead(leg: Leg): Array<{ s: number; d: number; v: number; still: boolean; real: boolean; room: Room }> {
    const { path } = leg.path;
    const me = this.me;
    const out: ReturnType<Traveller["peopleAhead"]> = [];
    const host = this.calledBy()?.person;
    for (const p of this.life.people) {
      if (p.id === host) continue; // he walks up to them, not past them
      if (Math.abs(p.x - me.x) > 7 || Math.abs(p.z - me.z) > 7 || Math.abs(p.y - me.y) > 2) continue;
      const hit = path.project(p, this.s - BEHIND_M, this.s + 7);
      if (hit.s <= this.s - BEHIND_M + 0.05 || hit.d > 2.6) continue;
      const q = path.at(hit.s);
      const r = rightOf(q.heading);
      const room = narrowest(...[-0.5, 0.5].map((k) => leg.path.room(this.world, hit.s + k, p.real)));
      out.push({ s: hit.s - this.s, d: (p.x - q.x) * r.x + (p.z - q.z) * r.z, v: p.speed * Math.cos(angleDelta(q.heading, p.heading)), still: p.speed < 0.2, real: p.real, room });
    }
    return out;
  }

  /** Standing aside for a car: he watches it, and does not wait for ever. */
  private letPass(dt: number, stop: number, by: Wheels | null) {
    if (!by || stop > 1.2 || this.me.speed > 0.4) {
      if (!by) this.heldS = 0;
      return;
    }
    this.heldS += dt;
    this.lookAt({ x: by.body.x, y: by.body.y, z: by.body.z }, 0.4);
    if (this.heldS > FED_UP_S) {
      this.squeezing = { id: by.body.id, until: this.s + 7 };
      this.heldS = 0;
    }
  }

  /** Learn the real pace per kind of ground, one stretch at a time, ignoring waits. */
  private measure(leg: Leg, seg: PathSegment, grade: number, dt: number) {
    const kind = paceKind(seg.kind === "steps" ? seg.y1 - seg.y0 : grade, seg.kind, seg.surface);
    if (this.me.pose === "run" || this.t < this.hurryUntil) {
      this.stretch = null; // running says nothing about how fast he walks
      return;
    }
    const m = this.stretch;
    if (m && this.me.speed < 0.25) m.paused += dt;
    if (!m || m.kind !== kind) {
      if (m && this.s - m.s > 12) this.memory.learnPace(m.kind, (this.s - m.s) / Math.max(0.1, this.t - m.t - m.paused), m.textbook * PACE[this.style]);
      this.stretch = { key: "", s: this.s, t: this.t, paused: 0, kind, textbook: PLAIN_BELIEFS.footSpeed(grade, seg.kind, seg.surface) };
    } else if (this.s - m.s > 45) {
      this.memory.learnPace(m.kind, (this.s - m.s) / Math.max(0.1, this.t - m.t - m.paused), m.textbook * PACE[this.style]);
      this.stretch = null;
      const e = this.edgeAt(leg.path, this.s);
      if (this.memory.data.places[e.key] && !this.hurdles.some((h) => h.o.edgeKey === e.key)) this.memory.clearPlace(e.key);
    }
  }

  private describeWalk(seg: PathSegment) {
    if (this.pending) {
      this.status = "Thinking";
      return;
    }
    const c = this.crossings.find((x) => x.state === "looking");
    if (c && this.me.speed < 0.1) {
      this.status = c.type === "signals" ? `Waiting for the green light, ${Math.ceil(this.life.walkLight(c.key).leftS)} s` : "Waiting for a gap in the traffic";
      return;
    }
    if (this.hurdles.some((h) => h.state === "waiting" || h.state === "doing" || h.state === "thinking")) return;
    if (this.heldS > 0.4) {
      this.status = "Letting a car pass";
      return;
    }
    if (this.crossings.some((x) => x.state === "on")) this.status = "Crossing the road";
    else if (seg.kind === "steps") this.status = `${seg.y1 >= seg.y0 ? "Climbing" : "Going down"} the stairs, ${Math.min(seg.treads, Math.max(1, Math.round(((this.s - seg.s0) / (seg.s1 - seg.s0 || 1)) * seg.treads)))} of ${seg.treads}`;
    else {
      const verb = this.me.speed > 2.1 ? "Running" : "Walking";
      this.status = seg.name ? `${verb} ${seg.bridge ? "across" : "along"} ${seg.name}` : seg.kind === "sidewalk" ? `${verb} on the pavement` : verb;
    }
  }

  // ================================================================ riding and driving

  private stepRide(dt: number, leg: Leg) {
    if (this.back) return this.stepBack(dt, leg, this.back);
    if (this.turn) return this.stepTurn(dt, leg, this.turn);
    const me = this.me;
    const v = leg.vehicle!;
    const car = leg.mode === "car";
    const path = leg.path.path;
    if (!car) {
      if (this.hand) return this.stepPush(dt, leg, this.hand);
      if (me.speed < 0.3 && this.turnBike(dt, v, path.at(this.s + 1).heading)) return;
      // No use getting on if he would have to get off again at once.
      if (this.afoot === 1 && this.standsClose(leg) && this.pushPast(leg)) return;
      if (!this.hop(dt, v, 0)) return;
    }
    const seg = leg.path.segmentAt(this.s);
    const e = this.edgeAt(leg.path, this.s);
    const grade = (path.at(this.s + 4).y - path.at(this.s).y) / 4;
    let want = car ? Math.min(e.carSpeed * 0.85, 13.5) : (seg.kind === "road" || seg.kind === "cycleway" ? 4.7 : 3.1) * clamp(1 - grade * 6, 0.35, 1.25);

    // Look ahead for the sharpest bend, be slow enough when it comes, and stay slow until he is through it.
    const reach = Math.max(6, me.speed * 2.2);
    for (let q = -2; q < reach; q += q < 4 ? 0.75 : 1.5) {
      const turn = Math.abs(angleDelta(path.at(this.s + q).heading, path.at(this.s + q + 2.5).heading)) / 2.5;
      const vMax = Math.sqrt((car ? 2.1 : 1.9) / Math.max(turn, 0.004));
      want = Math.min(want, Math.sqrt(vMax * vMax + 2 * 1.8 * Math.max(0, q)));
    }

    const end = this.order ? (this.halt ??= this.pullOverAt(leg)) : path.length;
    let stop = Math.max(0, end - this.s);
    let red = false;
    this.yields = null;
    for (const st of leg.path.route.steps) {
      const cp = this.life.crossings.get(st.to);
      if (!cp) continue;
      const n = this.world.graph.nodes[st.to];
      if (dist2(n, me) > 34) continue;
      const hit = path.project(n, this.s, this.s + 36);
      const gap = hit.s - this.s - (car ? 4.6 : 2.2);
      if (hit.d > 5 || gap < -1) continue;
      const light = cp.type === "signals" && this.life.walkLight(cp.key).green;
      // Where people never stop crossing, he edges forward after a while, as every driver does.
      const patient = this.heldS < LETS_S;
      const people = patient && (this.life.crosses(cp.key) || this.life.people.some((p) => dist2(p, n) < 4 && p.speed > 0.2 && Math.abs(p.y - n.y) < 3));
      // Whoever waits at a zebra goes first, as long as he can still stop.
      const waits = patient && cp.type === "zebra" && this.life.waitsAt(cp.key) && me.speed ** 2 < 6 * Math.max(0, gap) + 0.5;
      if (light || people || waits) stop = Math.min(stop, Math.max(0, gap));
      if ((people || waits) && me.speed ** 2 < 6 * Math.max(0, gap) + 0.5) this.yields ??= cp.key;
      red ||= light;
    }
    const deadEnd = this.deadEnds.find((x) => x.s > this.s);
    if (deadEnd && deadEnd.s - this.s < 40) {
      deadEnd.at ??= this.beforeDeadEnd(leg, deadEnd.s);
      if (deadEnd.at >= 0) {
        stop = Math.min(stop, Math.max(0, deadEnd.at - this.s));
        if (deadEnd.at - this.s < 0.5 && me.speed < 0.3 && this.turnBefore(leg, deadEnd.s)) return;
      }
    }
    // Past parked cars and people with some air, behind slower traffic, and after whoever has the right of way.
    const size = car ? CAR_SIZE : BIKE_SIZE;
    const line = this.roadAhead();
    const swing = car ? swingAt(me.speed) : BIKE_SWING;
    const room = this.roomAhead(leg, size, swing);
    const met = this.life.metOn(line, me.y, "me");
    // The street may be narrower where he meets them than it is here.
    for (const m of met) m.room = this.roomBy(leg, m, size, swing);
    const steer = car ? CAR_STEER : BIKE_STEER;
    const wheels = { ...steer, swing, bend: bendAt(me.speed, steer.bend) };
    const pass = passBy({ ...size, give: this.d, yaw: Math.tan(clamp(angleDelta(bearing(path, this.s), me.heading), -0.6, 0.6)), speed: me.speed, waitedS: this.heldS, ...wheels }, met, room);
    this.lookPast(path, pass, wheels, size, room, met);
    // Pulling over: to the edge of the street, if nobody stands there.
    if (this.order && pass.give === 0) pass.give = Math.min(room.right, 3);
    if (car) {
      const aim = this.clearOfWalls(path, pass.give, wheels, size, room, 1, WALL_LOOK_M);
      if (aim !== pass.give) [pass.give, pass.max] = [aim, Math.min(pass.max, 2.2)];
    }
    const others = Math.min(pass.stop, this.life.yieldOn({ id: "me", speed: me.speed, line, waitedS: this.heldS, behind: this.presence.behind, ...size }));
    this.presence.behind = me.speed < 0.2 && pass.stop < 1 ? (pass.behind?.body.id ?? null) : null;
    if (pass.behind && pass.stop < 1 && me.speed < 0.1 && !this.order) this.stuckBehind(leg, pass.behind, pass.short);
    // Away from the kerb only into a gap. The longer he has waited, the shorter the one he takes.
    this.atKerb = this.s < 0.4 && me.speed < 0.3 && this.heldS < 40 && dist2(leg.from!, me) < 2 && this.life.nextCarAt(line.slice(0, 12), me.y, !this.atKerb && this.heldS > 0) < Math.max(1.6, (car ? 3.8 : 2.6) - this.heldS / 12);
    if (this.atKerb) stop = 0;
    if (!red && !this.life.queues(this.presence.behind)) this.heldS = me.speed < 0.2 && Math.min(stop, others) < 1 ? this.heldS + dt : me.speed > 0.9 ? 0 : this.heldS;
    stop = Math.min(stop, Math.max(0, others));
    want = Math.min(want, pass.max);
    for (const m of pass.asking) this.life.letThrough(m, line);
    want = Math.min(want, Math.sqrt(2 * (car ? 2.4 : 1.5) * Math.max(0, stop - 0.05)));
    me.speed = press(this.foot, me.speed, want, dt, car ? 1.9 : 0.85, car ? 4.5 : 2.6, this.heldS > 6);
    // At the end he goes exactly to the spot he picked.
    const last = this.order ? Infinity : path.length - this.s;
    let next = this.roll(path, me.speed * dt, last < 9 ? clamp(pass.give, -last * swing, last * swing) : pass.give, wheels);
    const now = { ...size, x: me.x, z: me.z, heading: me.heading };
    // He watches the corners of what he drives, rolls straight on where the tail would swing into somebody, and stops before it touches anything.
    let touch = scrapes(now, { ...size, ...next }, met);
    if (touch) {
      const on = this.roll(path, me.speed * dt, null, wheels);
      if (on.d > -room.left && on.d < room.right + 0.1 && !scrapes(now, { ...size, ...on }, met)) [next, touch] = [on, undefined];
    }
    if (touch) {
      me.speed = v.speed = this.foot.freeS = 0;
      this.heldS += dt;
      this.presence.behind = touch.body.id;
      this.status = "Stopped for traffic";
      if (touch.body.kind === "person") this.life.letThrough(touch, line);
      else if (!this.order) this.stuckBehind(leg, touch, Math.max(pass.short, 1.6));
      return;
    }
    if (me.speed > 0.05) v.steer = approach(v.steer, clamp((angleDelta(me.heading, next.heading) / (me.speed * dt)) * (car ? 2.4 : 1.1), -0.6, 0.6), 1.6 * dt);
    this.s = next.s;
    this.d = next.d;
    Object.assign(me, { x: next.x, y: next.y, z: next.z, heading: next.heading, pose: car ? "drive" : "ride", mode: leg.mode });
    Object.assign(v, { x: me.x, y: me.y, z: me.z, heading: me.heading, speed: me.speed });
    const where = seg.name ? ` along ${seg.name}` : "";
    this.status = this.order ? "Pulling over" : this.pending?.q.kind === "obstacle" || this.t < this.patientUntil ? "The road is blocked" : this.atKerb ? "Waiting for a gap in the traffic" : this.yields && me.speed < 1.5 ? "Letting somebody cross" : me.speed < 0.2 && stop < 1 ? "Stopped for traffic" : car ? `Driving${where}, ${Math.round(me.speed * 3.6)} km/h` : `Cycling${where}`;
    if (path.length - this.s < 0.15) {
      v.speed = me.speed = 0;
      this.endLeg(leg);
    }
  }

  /**
   * So many metres on, or back if there is a minus in front. What stands on wheels
   * goes where it points, never sideways, and turns only as sharply as the wheels
   * do. `aim`: the line he steers for, that far beside the middle of his lane;
   * null when he leaves the wheel as it is.
   */
  private roll(path: Path, metres: number, aim: number | null, { ease, swing, bend }: Wheeling, me: Rolling = { ...this.me, s: this.s, d: this.d }): Rolling {
    const dir = metres < 0 ? -1 : 1;
    // He begins to turn the wheel a little before the bend does.
    const street = bearing(path, me.s + metres + dir * 0.4 * ease);
    const wish = aim === null ? me.heading : street + dir * Math.atan(clamp((aim - me.d) / ease, -swing, swing));
    // Far off his line he turns the wheels as far as they go, and a little further than that.
    const off = angleDelta(me.heading, wish);
    const most = Math.abs(metres) * (Math.abs(off) > 0.8 ? 1.4 * bend : bend);
    const heading = me.heading + clamp(off, -most, most);
    const f = forward((me.heading + heading) / 2);
    const x = me.x + f.x * metres;
    const z = me.z + f.z * metres;
    // Forward he never falls back along his line, or a sharp corner could keep him going round in circles beside it.
    const near = me.s + dir * (0.3 + Math.abs(metres) * 2);
    const s0 = clamp(Math.min(me.s, near), 0, path.length);
    const s1 = clamp(Math.max(me.s, near), 0, path.length);
    const s = clamp(path.project({ x, z }, s0, s1).s, s0, s1);
    const at = path.at(s);
    const r = rightOf(at.heading);
    return { x, y: approach(me.y, at.y, 0.05 + Math.abs(metres) * 0.5), z, heading, s, d: (x - at.x) * r.x + (z - at.z) * r.z };
  }

  /** A bike is turned round by hand before he rides the other way. True while he is at it. */
  private turnBike(dt: number, v: Vehicle, heading: number): boolean {
    const me = this.me;
    const err = angleDelta(me.heading, heading);
    const tooTight = dist2(this.noTurn, me) < 0.6 && this.t - this.noTurn.t < 5;
    this.turning = !tooTight && Math.abs(err) > (this.turning ? 0.15 : WRONG_WAY);
    if (!this.turning) return false;
    if (!this.hop(dt, v, 1)) return true;
    // First a step away from the wall or whatever else the wheels would swing into.
    const off = this.tight(me);
    const far = Math.min(Math.hypot(off.x, off.z), 0.5 * dt);
    if (far > 0) {
      const k = far / Math.hypot(off.x, off.z);
      const at = { x: me.x + off.x * k, z: me.z + off.z * k };
      Object.assign(me, at, { y: approach(me.y, groundAt(this.world, at), 0.5 * dt) });
    }
    if (far < 0.4 * dt) {
      const heading = me.heading + clamp(err, -BIKE_TURN_V * dt, BIKE_TURN_V * dt);
      const now = { ...BIKE_SIZE, x: me.x, z: me.z, heading: me.heading };
      // Too tight even so: then by a way round, or he rides on as it points.
      const brushes = this.life.still.some((b) => dist2(b, me) < 5 && between({ ...now, heading }, b) < 0.04 && between({ ...now, heading }, b) < between(now, b));
      if (!brushes) me.heading = heading;
      else {
        const way = this.stage?.type === "go" ? this.stage.leg : null;
        if (way && this.pushPast(way)) return true;
        this.noTurn = { x: me.x, z: me.z, t: this.t };
        this.turning = false;
        return false;
      }
    }
    me.speed = 0;
    me.pose = "push_bike";
    Object.assign(v, { x: me.x, y: me.y, z: me.z, heading: me.heading, speed: 0, steer: approach(v.steer, clamp(err, -0.5, 0.5), 2 * dt) });
    this.status = "Turning the bike round";
    return true;
  }

  /** Off the saddle (1), to push the bike, or back on it (0). True when he is. */
  private hop(dt: number, v: Vehicle, afoot: 0 | 1): boolean {
    if (this.afoot === afoot) return true;
    if (this.afoot === 0 && !this.hand) this.side = this.freeSide();
    this.afoot = approach(this.afoot, afoot, dt / HOP_S);
    this.me.speed = v.speed = 0;
    this.me.pose = afoot ? "push_bike" : "ride";
    this.status = afoot ? "Getting off the bike" : "Getting on the bike";
    return false;
  }

  /** He gets off on the left, as most people do, unless that is where the wall is. */
  private freeSide(): Side {
    const { him } = this.roomForBike();
    return him(this.me, 1) || !him(this.me, -1) ? 1 : -1;
  }

  /** Something stands right in front of the bike, and he could not ride round it from here. */
  private standsClose(leg: Leg): boolean {
    const { me } = this;
    const { path } = leg.path;
    const met = this.life.metOn(this.roadAhead(), me.y, "me").filter(standsThere);
    const room = this.roomAt(leg, this.s, BIKE_SIZE.wide);
    const wheels = { swing: BIKE_SWING, ...BIKE_STEER };
    const pass = passBy({ ...BIKE_SIZE, give: this.d, yaw: Math.tan(clamp(angleDelta(bearing(path, this.s), me.heading), -0.6, 0.6)), ...wheels }, met, room);
    this.lookPast(path, pass, wheels, BIKE_SIZE, room, met);
    return pass.behind !== null && pass.stop < 3;
  }

  /** Whether there is a way to push the bike past what stands in front of it. If there is, he takes it. */
  private pushPast(leg: Leg): boolean {
    const { me } = this;
    // Nothing has changed since he looked last.
    if (dist2(this.noPush, me) < 0.3 && this.t - this.noPush.t < 5) return false;
    // Three times is enough. After that it is no way past.
    const again = dist2(this.pushed, me) < 9 ? this.pushed.n + 1 : 1;
    if (again > 3) return false;
    const { path } = leg.path;
    const last = path.length - 0.3;
    if (this.s + 1 >= last) return false;
    const { ride, at, fits } = this.roomForBike();
    // How far beside the middle he may ride from there on, by half metres.
    const rooms = new Map<number, Room>();
    const roomFrom = (s: number) => {
      const k = Math.round(s * 2);
      let room = rooms.get(k);
      if (!room) rooms.set(k, (room = narrowest(...[0, 1.5, 3, 4.5].map((m) => this.roomAt(leg, Math.min(k / 2 + m, path.length), BIKE_SIZE.wide)))));
      return room;
    };
    /** In the street, pointing along it, and not where he would have to turn the bike once more. */
    const end = (p: Vec2): Rejoin | null => {
      const { s, d: far } = path.project(p, this.s + 1, Math.min(this.s + 15, last));
      if (s < this.s + 1 || far > 6) return null;
      const here = path.at(s);
      const r = rightOf(here.heading);
      const d = (p.x - here.x) * r.x + (p.z - here.z) * r.z;
      const room = roomFrom(s);
      if (Math.abs(far - Math.abs(d)) > 0.2 || d < -room.left - 0.05 || d > room.right + 0.05) return null;
      if (Math.abs(angleDelta(here.heading, path.at(Math.min(s + 1, path.length)).heading)) > WRONG_WAY) return null;
      return { ...p, heading: here.heading, s, d, cost: 0.3 * Math.abs(d) };
    };
    /** Nothing in front of him there for a few metres. */
    const rides = (e: Rejoin) => this.rollsFor(path, { ...e, y: me.y }, e.d, { swing: BIKE_SWING, ...BIKE_STEER }, 5, ride) === Infinity;
    // He gets off on the side where he gets past more easily. Beside it already, he stays on that side.
    const rather = this.afoot ? this.side : this.freeSide();
    const sides: Side[] = this.afoot ? [rather] : [rather, rather === 1 ? -1 : 1];
    const push = pushRound({ x: me.x, z: me.z, heading: me.heading }, path.at(Math.min(this.s + 3, last)).heading, sides, { at, fits, end, rides });
    if (!push) {
      this.noPush = { x: me.x, z: me.z, t: this.t };
      return false;
    }
    this.side = push.side;
    this.pushed = { x: me.x, z: me.z, n: again };
    const all = [me, ...push.way];
    const mid = { x: all.reduce((sum, p) => sum + p.x, 0) / all.length, z: all.reduce((sum, p) => sum + p.z, 0) / all.length };
    this.hand = { ...push, i: 0, patch: { ...mid, r: Math.max(...all.map((p) => dist2(p, mid))) }, heldS: 0 };
    return true;
  }

  /** One step of that. He lets people and cars pass first, and thinks again if somebody has stopped right there. */
  private stepPush(dt: number, leg: Leg, push: NonNullable<Traveller["hand"]>) {
    const { me } = this;
    const v = leg.vehicle!;
    if (!this.hop(dt, v, 1)) return;
    this.status = "Pushing the bike past";
    const to = push.way[push.i];
    const far = to ? dist2(me, to) : 0;
    const err = angleDelta(me.heading, !to ? push.end.heading : far < 0.05 ? me.heading : pointing(me, to));
    const now = { ...BIKE_SIZE, x: me.x, z: me.z, heading: me.heading };
    const next = { ...now };
    let speed = 0;
    if (Math.abs(err) > 0.02) next.heading += clamp(err, -BIKE_TURN_V * dt, BIKE_TURN_V * dt);
    else if (to && far > 0) {
      speed = approach(Math.abs(me.speed), Math.min(PUSH_V, 0.15 + Math.sqrt(1.6 * far)), 1.2 * dt);
      const k = Math.min(1, (speed * dt) / far);
      Object.assign(next, { x: lerp(me.x, to.x, k), z: lerp(me.z, to.z, k) });
    }
    const line = this.roadAhead();
    const met = this.life.metOn(line, me.y, "me");
    const near = met.find((m) => (m.body.kind === "person" || Math.abs(m.body.speed) > 0.2) && between(next, m.body) < 0.35 && between(next, m.body) < between(now, m.body));
    if (near) {
      if (near.body.kind === "person") this.life.letThrough(near, line);
      me.speed = v.speed = 0;
      push.heldS += dt;
    }
    // He has measured it before. So this is somebody who was not there then.
    if (push.heldS > 10 || scrapes(now, next, met, 0.03)) {
      this.hand = null;
      me.speed = v.speed = 0;
      return;
    }
    if (near) return;
    const { path } = leg.path;
    this.s = path.project(next, Math.max(0, this.s - 1.8), Math.min(path.length, push.end.s + 0.5)).s;
    this.d = this.besideLine(path.at(this.s));
    Object.assign(me, { x: next.x, z: next.z, y: approach(me.y, this.streetHeight(next, me.y), 0.6 * dt), heading: next.heading, speed: to?.back ? -speed : speed, pose: "push_bike", mode: "bike" });
    Object.assign(v, { x: me.x, y: me.y, z: me.z, heading: me.heading, speed: me.speed, steer: approach(v.steer, clamp(err, -0.5, 0.5), 2 * dt) });
    if (to) {
      if (dist2(me, to) < 0.02) push.i++;
      return;
    }
    if (Math.abs(err) > 0.02) return;
    this.hand = null;
    this.s = push.end.s;
    this.d = this.besideLine(path.at(this.s));
    this.heldS = this.shuffles.n = me.speed = v.speed = 0;
  }

  /** The street under a place that is not on his line. */
  private streetHeight(p: Vec2, y: number): number {
    const { nodes, index } = this.world.graph;
    let least = Infinity;
    let out = y;
    for (const e of index.near(p, 6)) {
      if (e.underground || e.steps) continue;
      const hit = closestOnSegment(p, nodes[e.a], nodes[e.b]);
      const h = lerp(nodes[e.a].y, nodes[e.b].y, hit.t);
      const d = Math.max(0, hit.d - e.width / 2);
      if (d < least && Math.abs(h - y) < 1.6) [least, out] = [d, h];
    }
    return out;
  }

  /** Rolling on from there with one aim: for how many metres is it all right to be where he comes through? Infinity when it stays so. */
  private rollsFor(path: Path, from: Rolling, aim: number, wheels: Wheeling, metres: number, ok: (p: Rolling) => boolean): number {
    let p = from;
    let m = 0;
    for (; m < metres && p.s < path.length - 0.5; m += LOOK_STEP_M) {
      p = this.roll(path, LOOK_STEP_M, aim, wheels, p);
      if (!ok(p)) return m;
    }
    // Going round in circles is no way to get on.
    return p.s - from.s > m * 0.4 ? Infinity : 0;
  }

  /**
   * In a bend his line says little about who is really close to whom, and on a
   * bike a hand's breadth matters. So he looks at it from above: rolling on like
   * this, does he get past what stands there? If not, maybe with a wider swing,
   * or a smaller one. If none will do, a bike stops while there is still room to
   * get off and turn it.
   */
  private lookPast(path: Path, pass: Pass, wheels: Wheeling, size: Size, room: Room, met: Met[]) {
    // Until the tail is past it as well.
    const things = met.filter((m) => m.body.kind !== "person" && Math.abs(m.body.speed) < 0.3 && m.at < 11 && m.at + m.long > -size.long - 0.5);
    if (!things.length || this.order) return;
    const { me } = this;
    const bike = size === BIKE_SIZE;
    const bend = Math.abs(angleDelta(bearing(path, Math.max(0, this.s - 1)), bearing(path, Math.min(path.length, this.s + 9)))) > 0.25;
    if (!bend && !bike) return;
    const from: Rolling = { ...me, s: this.s, d: this.d };
    const ok = bike ? this.roomForBike().ride : this.roomToPass(size, things);
    const far = narrowest(room, ...things.map((m) => m.room ?? room));
    const aims = [pass.give, this.d, ...[0.35, 0.7, 1.1, 1.6, 2.2].flatMap((k) => [pass.give - k, pass.give + k])].filter((d, i) => i < 2 || (d >= -far.left && d <= far.right));
    let aim = pass.give;
    let free = -1;
    for (const d of aims) {
      const m = this.rollsFor(path, from, d, wheels, 9, ok);
      if (m > free) [aim, free] = [d, m];
      if (free === Infinity) break;
    }
    if (free < Infinity && !bike) return;
    // They are taken care of. What is left is everybody else.
    const rest = pass.behind && things.includes(pass.behind) ? passBy({ ...size, give: this.d, speed: me.speed, waitedS: this.heldS, ...wheels }, met.filter((m) => !things.includes(m)), room) : pass;
    Object.assign(pass, { give: aim, stop: rest.stop, behind: rest.behind, short: rest.short, max: Math.min(pass.max, aim === pass.give && rest === pass ? Infinity : 1.8) });
    if (free - 0.2 >= pass.stop) return;
    // Who it is that ends it: what he would run into there, not what he happens to stand next to now.
    let there = from;
    for (let m = 0; m <= free; m += LOOK_STEP_M) there = this.roll(path, LOOK_STEP_M, aim, wheels, there);
    const hit = { ...size, x: there.x, z: there.z, heading: there.heading };
    const near = things.reduce((a, b) => (between(hit, a.body) <= between(hit, b.body) ? a : b));
    Object.assign(pass, { stop: Math.max(0, free - 0.2), behind: near, short: 0 });
  }

  /**
   * In a narrow corner the middle of his lane is no use to a car: its side would
   * touch the house on the inside, or its tail the one behind it. He sees that
   * before he gets there, and swings out as far as he has to. `aim`: where he
   * would steer without the walls; what comes back is where he steers.
   */
  private clearOfWalls(path: Path, aim: number, wheels: Wheeling, size: Size, room: Room, dir: 1 | -1, metres: number): number {
    const { me } = this;
    if (this.wide && this.wide.path === path && this.wide.dir === dir && Math.abs(this.s - this.wide.s) < 0.3 && Math.abs(aim - this.wide.aim) < 0.1) return aim + this.wide.by;
    const walls = this.wallsHere(me, WALL_LOOK_M + size.long + 0.5);
    const from: Rolling = { ...me, s: this.s, d: this.d };
    // The least air there is on the way, if he steers like that. Not of interest any more once it is less than elsewhere.
    const air = (to: number, enough: number) => {
      let p = from;
      let least: number = WALL_AIR_M;
      for (let m = 0; m < metres && least > enough && (dir < 0 ? p.s > 0.1 : p.s < path.length - 0.5); m += LOOK_STEP_M) {
        p = this.roll(path, dir * LOOK_STEP_M, to, wheels, p);
        least = Math.min(least, walls.air({ ...size, x: p.x, z: p.z, heading: p.heading }, WALL_AIR_M));
      }
      return least;
    };
    let by = 0;
    let best = air(aim, -Infinity);
    if (best < WALL_AIR_M)
      for (const k of [0.25, 0.5, 0.8, 1.2, 1.7])
        for (const to of [aim - k, aim + k]) {
          if (to < -room.left || to > room.right) continue;
          // Not for the last centimetre: a wider swing has to be worth it.
          const least = air(to, best + 0.02);
          if (least > best + 0.02) [best, by] = [least, to - aim];
        }
    this.wide = { path, dir, s: this.s, aim, by };
    return aim + by;
  }

  /** Where a car can roll past these things without touching them or a wall. Closer than that only where it is closer already. */
  private roomToPass(size: Size, things: Met[]): (p: CarPose) => boolean {
    const { walls } = this.solids(this.me, 14);
    const box = (p: CarPose) => ({ ...size, x: p.x, z: p.z, heading: p.heading });
    const now = box(this.me);
    const air = walls.hits(now, 0.12) ? 0 : 0.12;
    const least = things.map((m) => Math.min(0.1, between(now, m.body) - 0.02));
    return (p) => !walls.hits(box(p), air) && things.every((m, i) => between(box(p), m.body) >= least[i]);
  }

  /** How far to go, and where to, until a bike can be turned here without its wheels hitting anything. Nothing where it is as tight on the other side. */
  private tight(p: Vec2): Vec2 {
    const { long, wide } = BIKE_SIZE;
    const need = Math.hypot(long, wide) + 0.08;
    const off = { x: 0, z: 0 };
    for (let i = 0; i < 8; i++) {
      const dir = forward((i * Math.PI) / 4);
      const ahead = { x: p.x + dir.x * need, z: p.z + dir.z * need };
      const free = Math.min(toWall(this.world, p, dir, need), ...this.life.still.map((b) => (gapTo(ahead, b) > 0 ? need : clamp(gapTo(p, b), 0, need))));
      off.x -= dir.x * (need - free);
      off.z -= dir.z * (need - free);
    }
    return Math.hypot(off.x, off.z) > 0.05 ? off : { x: 0, z: 0 };
  }

  /**
   * On wheels, and something stands in his way that will not move for him. Too
   * close to steer round it: back a little. No room beside it at all: think again.
   */
  private stuckBehind(leg: Leg, m: Met, short: number) {
    if (this.pending || this.t < this.patientUntil || m.body.kind === "person" || Math.abs(m.body.speed) > 0.1) return;
    if (leg.mode === "bike" && this.heldS > (m.body.kind === "thing" ? 0.7 : 8) && this.pushPast(leg)) return;
    // The car in front wants to come back and he stands in its way. A little, to get round something: he makes that much room.
    const comes = this.life.backing(m);
    if (comes > 0 && comes < FAR_BACK_M) short = Math.max(short, comes + 0.3 - (m.at - m.long - (leg.mode === "car" ? CAR_SIZE : BIKE_SIZE).long));
    if (short > 0 && this.shuffles.n < 3) {
      if (this.heldS < 2) return;
      // After a turn in the road his way begins right here, so he has to look at what is behind him first.
      if (leg.mode === "car" && this.s < short + 0.8) this.lookBehind(leg);
    }
    if (short > 0 && this.s > 0.6 && this.shuffles.n < 3) {
      this.shuffles = { at: this.s, n: Math.abs(this.s - this.shuffles.at) < 12 ? this.shuffles.n + 1 : 1 };
      this.back = { to: Math.max(0, this.s - short - 0.8), then: null };
    } else if (this.heldS > (m.body.kind === "thing" ? 2.5 : comes >= FAR_BACK_M ? 2 : 40)) this.askWayOut(leg, m);
  }

  /** Backwards at walking pace along the way he came. */
  private stepBack(dt: number, leg: Leg, { to, then, anyway }: NonNullable<Traveller["back"]>) {
    const me = this.me;
    const v = leg.vehicle!;
    const car = leg.mode === "car";
    if (this.s <= to + 0.01 && Math.abs(me.speed) < 0.05) {
      // He is there already.
      me.speed = v.speed = this.heldS = 0;
      this.back = null;
      then?.();
      return;
    }
    if (!car && !this.hop(dt, v, 1)) return;
    const size = car ? CAR_SIZE : BIKE_SIZE;
    const path = leg.path.path;
    const line = this.roadAhead();
    const met = this.life.metOn(line, me.y, "me");
    const near = met.filter((m) => inTheBack(m, size) || backsBeside(m, size));
    // A long straight bit goes faster than a corner, and he comes to a stop gently.
    const straight = car && [4, 8].every((k) => Math.abs(angleDelta(path.at(this.s).heading, path.at(this.s - k).heading)) < 0.12);
    const top = !car ? 0.8 : straight ? BACK_FAST_V : BACK_V;
    me.speed = this.s > to ? approach(me.speed, near.length ? 0 : -Math.min(top, 0.25 + Math.sqrt(2 * (this.s - to)), backPace(met, size)), 1.3 * dt) : 0;
    const now = { ...size, x: me.x, z: me.z, heading: me.heading };
    // As far beside the middle as he stands, and closer to it where the street is narrower than here.
    const room = narrowest(...[0, -2.5, -5].map((k) => this.roomAt(leg, this.s + k, size.wide)));
    const wheels = { swing: car ? swingAt(0) : BIKE_SWING, ...(car ? CAR_STEER : BIKE_STEER) };
    const beside = clamp((this.back!.aim ??= this.d), -room.left, room.right);
    const next = this.roll(path, me.speed * dt, car ? this.clearOfWalls(path, beside, wheels, size, room, -1, Math.min(WALL_LOOK_M, this.s - to)) : beside, wheels);
    const touch = scrapes(now, { ...size, ...next }, met);
    if (touch) me.speed = 0;
    else {
      if (me.speed < -0.05) v.steer = approach(v.steer, clamp((angleDelta(me.heading, next.heading) / (me.speed * dt)) * (car ? 2.4 : 1.1), -0.6, 0.6), 1.6 * dt);
      this.s = next.s;
      this.d = next.d;
      Object.assign(me, { x: next.x, y: next.y, z: next.z, heading: next.heading, pose: car ? "drive" : "push_bike", mode: leg.mode });
    }
    for (const m of touch ? [...near, touch] : near) if (m.body.kind === "person") this.life.letThrough(m, line);
    this.heldS = touch || near.length ? this.heldS + dt : 0;
    Object.assign(v, { x: me.x, y: me.y, z: me.z, heading: me.heading, speed: me.speed });
    this.status = near.length ? "Waiting to back up" : car ? "Backing up" : "Pushing the bike back";
    // People step aside, and drivers make room. A thing does not: then this is as far back as it goes. Nor does a car that wants to come back itself.
    const patience = touch?.body.kind === "thing" ? 0.5 : touch?.body.back ? 3 : anyway ? 4 : 25;
    const there = this.s <= to + 0.01;
    if (!there && this.heldS < patience) return;
    if (!there && !anyway) this.hemmedIn++;
    me.speed = v.speed = this.heldS = 0;
    this.back = null;
    if (there || anyway) then?.();
  }

  /** The road is blocked for whatever he rides. Another street, on foot, or wait? */
  private askWayOut(leg: Leg, m: Met) {
    const v = leg.vehicle!;
    const to = this.trip?.to;
    if (!to) return;
    const o = this.obstacles.find((x) => x.id === m.body.id);
    const spec = o && OBSTACLES[o.kind];
    // All the way back: there is no getting through in front of it either, and it cannot leave as long as he stands there.
    const comes = this.life.backing(m) >= FAR_BACK_M;
    const what = spec?.onRoad ?? (comes ? "a car that wants to come back out" : m.body.kind === "car" ? "a car that does not move" : "something standing in the road");
    const street = this.edgeAt(leg.path, Math.min(leg.path.path.length, this.s + Math.max(0, m.at)));
    const closed = o ? this.touchedBy(o) : new Set([street.key]);
    const again = dist2(this.setOut, this.me) < 35 ? this.setOut.n : 0;
    const round = this.hemmedIn < 2 && again < 2 ? this.otherRoad(leg, closed, to) : null;
    // Nothing left but to leave the car? Then the other driver first gets a chance to find a way out.
    if (comes && !round && this.heldS < 20) {
      this.patientUntil = this.t + 4;
      return;
    }
    const walk = this.walkFromHere(to);
    const left = this.remaining(leg).timeS + this.stages.reduce((t, s) => t + (s.type === "go" ? s.leg.expectedS : s.seconds), 0);
    const options: Option[] = [];
    if (round) {
      const more = round.extraM > 15 ? ` (+${km(round.extraM)})` : "";
      options.push({ id: "around", label: v.kind === "bike" ? `Turn round and ride another way${more}` : `${round.turned ? "Turn round and take" : round.back > 1 ? "Back out and take" : "Take"} another street${more}`, timeS: Math.max(4, round.extraS), risk: 0.04, effort: v.kind === "bike" ? Math.max(0, round.extraM) * 0.0015 : 0, rude: 0, joy: 0, detail: `${round.route.via.length ? `via ${listed(round.route.via.slice(0, 2))}` : "by side streets"}${round.rest && round.rest.lengthM > 150 ? `, then ${km(round.rest.lengthM)} on foot` : ""}` });
    }
    if (walk) options.push({ id: "walk", label: `Leave the ${v.kind} here and walk`, timeS: walk.timeS + 4 - left, risk: 0.04, effort: walkEffort(walk), rude: v.kind === "car" ? 0.2 : 0.05, joy: 0, detail: `${km(walk.lengthM)} on foot` });
    // Once is patience, twice is a waste of time.
    if ((!spec || spec.clears > 0) && ((!comes && this.waitedFor !== m.body.id) || !options.length)) options.push({ id: "wait", label: "Wait a moment", timeS: spec ? 26 + 12 / spec.clears : 60, risk: 0.2, effort: 0, rude: 0, joy: -0.02 });
    if (this.trip) this.trip.problems++;
    this.trouble(`${cap(what)}${street.name ? ` on ${street.name}` : ""}.`);
    if (!options.length) {
      this.say(`I cannot get through here with the ${v.kind}. Could you clear the road for me?`, "everyone");
      this.patientUntil = this.t + 60;
      return;
    }
    this.ask({ kind: "obstacle", situation: `${thereIs(what)}, right in front of my ${v.kind}.`, facts: this.memory.data.places[street.key] ? [`I have had trouble here before: ${this.memory.data.places[street.key].what}.`] : [], options }, (a, d) => {
      if (a.say) this.say(a.say, "self");
      if (o && !this.obstacles.includes(o)) return; // gone in the meantime
      if (a.option === "wait") {
        this.patientUntil = this.t + 18 + this.rand() * 14;
        this.waitedFor = m.body.id;
        return;
      }
      for (const k of closed) this.shut.add(k);
      if (o) {
        // On foot he starts afresh: there are ways round it that a car does not have.
        this.avoided.set(o.id, a.option === "walk" ? 0 : (this.avoided.get(o.id) ?? 0) + 1);
        const lasts = (o.until - this.t) * 1000;
        const l = this.memory.learnPlace(o.edgeKey, Math.max(20, round?.extraS ?? 60), spec!.onRoad, { blockedForMs: lasts > 1_200_000 ? Math.min(lasts, 7 * 86_400_000) : undefined, where: street.name });
        this.events.push({ type: "lesson", t: this.t, lesson: l });
      }
      d.outcome = { ok: true, seconds: 0, note: a.option === "walk" ? "Walked on from there." : "Took another street." };
      if (a.option === "around" && round) {
        this.setOut = { x: this.me.x, z: this.me.z, n: again + 1 };
        if (round.behind) this.lookBehind(leg);
        this.back = { to: round.to, then: () => (round.turned ? this.turnCar(leg, round, to) : this.rideOn(leg, round, to)) };
      }
      else if (walk) {
        const leave = () => {
          this.me.speed = v.speed = 0;
          this.stage = null;
          this.stages = [this.getOut(v), this.walkStage(this.walkFromHere(to) ?? walk, this.end(snap(this.world, to.at, "foot")!, to))];
        };
        // Nobody leaves a car in the middle of the road if there is an edge to leave it at.
        const aim = v.kind === "car" ? this.roomAt(leg, this.s, CAR_SIZE.wide).right : 0;
        const over = aim - this.d;
        if (over > 0.4 && this.s > 4) this.back = { to: Math.max(0, this.s - 4 - 3 * over), aim, then: leave, anyway: true };
        else leave();
      }
    });
  }

  private walkFromHere(to: Place): Route | null {
    const g = this.world.graph;
    const here = this.whereAmI();
    const target = snap(this.world, to.at, "foot");
    const beliefs = this.beliefs();
    // What stops a car need not stop somebody on foot.
    return (here && target && (planRoute(g, here, target, { beliefs }) ?? planRoute(g, here, target, { beliefs: { ...beliefs, isBlocked: () => false } }))) || null;
  }

  /**
   * On wheels: how far back, and which way from there? A bike turns round where it
   * stands. A car backs out to a corner with another way, past the place where he
   * set out if need be, or turns in the road where that is wide enough. And if the
   * parking space he had in mind is out of reach, he takes the next best one.
   */
  private otherRoad(leg: Leg, closed: Set<string>, to: Place): OtherRoad | null {
    const g = this.world.graph;
    const car = leg.mode === "car";
    const beliefs = this.beliefs();
    const isBlocked = (k: string) => closed.has(k) || beliefs.isBlocked(k);
    const open = { ...beliefs, isBlocked };
    const left = this.remaining(leg);
    const walks = this.stages.reduce((sum, x) => sum + (x.type === "go" ? x.leg.expectedS : 0), 0);
    const target = snap(this.world, to.at, "foot");
    const on = (edge: GEdge, p: Vec2): Snap => {
      const { t } = closestOnSegment(p, g.nodes[edge.a], g.nodes[edge.b]);
      return { edge, t, x: lerp(g.nodes[edge.a].x, g.nodes[edge.b].x, t), z: lerp(g.nodes[edge.a].z, g.nodes[edge.b].z, t), d: 0 };
    };
    const way = (from: Snap, leaveVia: number | undefined, spot: Snap) => {
      const one = car ? onlyWay(spot.edge, (n) => drivesOn(g, spot.edge, n)) : null;
      return planRoute(g, from, spot, { mode: leg.mode, beliefs: open, leaveVia, enterVia: one === null ? undefined : one === 1 ? spot.edge.a : spot.edge.b });
    };
    const walkFrom = (spot: Snap) => {
      const exit = this.footingAt({ ...spot, y: heightOn(this.world, spot.edge, spot.t) }, (e) => !e.passage);
      // The closed street may be the one he wants to go to. On foot, and from its other end, that is no problem.
      return (exit && target && (planRoute(g, exit, target, { beliefs: open }) ?? planRoute(g, exit, target, { beliefs }))) || null;
    };
    const cost = (route: Route, rest: Route | null, back: number, seconds: number) => ({ route, rest, back, extraS: seconds + route.timeS + (rest ? rest.timeS - walks : 0) - left.timeS, extraM: back + route.lengthM - left.metres });
    let planned = this.goalSnap(leg);
    if (planned && isBlocked(planned.edge.key)) planned = null;

    if (!car) {
      const s = this.roomToTurn(leg.path.path);
      const streets = this.streetsOf(leg.path);
      const { st } = streets.find((x) => x.end > s + 0.01) ?? streets[streets.length - 1];
      const from = on(st.edge, leg.path.path.at(s));
      for (const spot of planned ? [planned] : target ? this.parkingNear(target, "bike", isBlocked) : []) {
        const rest = planned ? null : walkFrom(spot);
        const route = (planned || rest) && way(from, isBlocked(st.edge.key) ? st.from : undefined, spot);
        if (route) return { ...cost(route, rest, this.s - s, (this.s - s) / 0.8), to: s, spot };
      }
      return null;
    }

    // What he has turned away from already on this trip. No way out leads past it.
    const known = this.obstacles.filter((o) => this.avoided.has(o.id));
    // Every way out of here: straight on into a street before the closed bit, back round a corner, or turning round.
    const outs: Array<{ from: Snap; leaveVia: number; seconds: number; back: number; to: number; behind?: boolean; turns?: boolean }> = [];
    const heading = (a: number, b: number) => headingOf(g.nodes[b].x - g.nodes[a].x, g.nodes[b].z - g.nodes[a].z);
    const backOut = (mp: MovePath, now: number, behind = false) => {
      const streets = this.streetsOf(mp);
      /** How far before the end of a street he has to be to turn into another one there. Nothing when there is none. */
      const room = ({ st }: { st: RouteStep }, next?: { st: RouteStep }) => {
        const turns = g.nodes[st.to].edges.flatMap((id) => {
          const e = g.edges[id];
          if (id === st.edge.id || id === next?.st.edge.id || isBlocked(e.key) || !mayDrive(e, st.to)) return [];
          const turn = Math.abs(angleDelta(heading(st.from, st.to), heading(st.to, e.a === st.to ? e.b : e.a)));
          return turn < HAIRPIN ? [clamp(CAR_CIRCLE_M * Math.tan(turn / 2) + 1.3, TURN_IN_M, 12)] : [];
        });
        return turns.length ? Math.max(...turns) : null;
      };
      // Backwards round a hairpin: nobody does that.
      let least = Math.max(0, now - BACK_OUT_M);
      for (let s = now; s > least + 12; s -= 2) if (Math.abs(angleDelta(mp.path.at(s).heading, mp.path.at(s - 12).heading)) > 1.9) least = s - 2;
      for (const o of known) {
        const at = mp.path.project(o, Math.max(0, now - BACK_OUT_M), now);
        if (at.d < o.width / 2 + CAR_SIZE.wide && at.s < now) least = Math.max(least, Math.min(now, at.s + o.depth / 2 + CAR_SIZE.long + 0.5));
      }
      const corners = streets.flatMap((x, i) => {
        const m = room(x, streets[i + 1]);
        return m !== null && x.end - m < now ? [Math.max(0, x.end - m)] : [];
      });
      for (const s of [now, ...corners.reverse()]) {
        const { st } = streets.find((x) => x.end > s + 0.01) ?? streets[streets.length - 1];
        if (s >= least && !isBlocked(st.edge.key)) outs.push({ from: on(st.edge, mp.path.at(s)), leaveVia: st.to, seconds: (now - s) / BACK_V, back: now - s, to: s, behind });
      }
    };
    const behind = this.s > BACK_OUT_M ? null : this.wayBehind(leg, this.s + 25);
    if (behind) backOut(behind.path, behind.s, true);
    else backOut(leg.path, this.s);
    const turn = this.whereToTurn(leg);
    /** Between the place where he could turn and the end of the street he would drive to then. */
    const inBetween = (o: Obstacle, { st, end }: NonNullable<typeof turn>) => {
      const { edge, from } = st;
      if (!this.touchedBy(o).has(edge.key)) return false;
      const here = on(edge, end).t;
      return (on(edge, o).t - here) * ((from === edge.a ? 0 : 1) - here) > 0;
    };
    if (turn && !known.some((o) => inBetween(o, turn))) outs.push({ from: on(turn.st.edge, turn.end), leaveVia: turn.st.from, seconds: turn.seconds, back: turn.back, to: this.s - turn.back, turns: true });
    if (!outs.length) return null;

    const reach = driveReach(g, outs.map((o) => ({ edge: o.from.edge, t: o.from.t, leaveVia: o.leaveVia, lead: o.seconds })), open);
    /** How soon he can be at a parking space, and which way out is the one to take for it. */
    const soonest = ({ edge: e, t }: { edge: GEdge; t: number }) => {
      let best = { s: Infinity, out: -1 };
      const anyWay = !drivesOn(g, e, e.a) && !drivesOn(g, e, e.b);
      for (const [n, v, rest] of [[e.a, 2 * e.id, 1 - t], [e.b, 2 * e.id + 1, t]] as const) {
        if (reach.via[v] < 0 || (!anyWay && !drivesOn(g, e, n))) continue;
        const s = reach.cost[v] - rest * edgeCost(g, e, n, "car", "fast", open).cost;
        if (s < best.s) best = { s, out: reach.via[v] };
      }
      return best;
    };
    const take = (spot: Snap, rest: Route | null): OtherRoad | null => {
      const out = outs[soonest(spot).out];
      const route = out && way(out.from, out.leaveVia, spot);
      if (!route) return null;
      return { ...cost(route, rest, out.back, out.seconds), spot, to: out.to, behind: out.behind, turned: out.turns ? (p) => way(on(out.from.edge, p), out.leaveVia, spot) : undefined };
    };
    if (planned && soonest(planned).out >= 0) {
      const found = take(planned, null);
      if (found) return found;
    }
    if (!target) return null;
    // Somewhere else, then: by car as far as that saves time, and the rest on foot.
    const now = dist2(this.me, target);
    const spots = g.edges.flatMap((e) => {
      if (!e.car || e.len <= 9 || isBlocked(e.key) || !canPark(e)) return [];
      const { t: near } = closestOnSegment(target, g.nodes[e.a], g.nodes[e.b]);
      const range = kerbOf(g, e);
      if (!range) return [];
      const t = clamp(near, ...range);
      const spot: Snap = { edge: e, t, x: lerp(g.nodes[e.a].x, g.nodes[e.b].x, t), z: lerp(g.nodes[e.a].z, g.nodes[e.b].z, t), d: 0 };
      const d = dist2(spot, target);
      if (d > now - 100) return [];
      const { s } = soonest(spot);
      return Number.isFinite(s) ? [{ spot, s: s + (d * 1.35) / 1.3 }] : [];
    });
    for (const { spot } of spots.sort((a, b) => a.s - b.s).filter((x, i) => i < 4 && this.canGetOffAt(x.spot.edge, x.spot.t))) {
      const rest = walkFrom(spot);
      const found = rest && take(spot, rest);
      if (found) return found;
    }
    return null;
  }

  /** The streets of a way, and where each of them begins and ends on the path. */
  private streetsOf({ path, route }: MovePath): Array<{ st: RouteStep; from: number; end: number }> {
    let from = 0;
    return route.steps.map((st) => {
      const end = path.project(this.world.graph.nodes[st.to], from, from + st.edge.len * (st.t1 - st.t0) * 1.4 + 12).s;
      return { st, from, end: (from = Math.max(from, end)) };
    });
  }

  /** The way he is on, or the first `metres` of it, with the streets before it that lead to where he set out. */
  private wayBehind(leg: Leg, metres = Infinity): { path: MovePath; s: number } | null {
    const g = this.world.graph;
    const { route } = leg.path;
    const first = route.steps[0];
    const lead: RouteStep[] = [];
    let len = first.edge.len * first.t0;
    for (let at = { edge: first.edge, from: first.from }; len < BACK_OUT_M; ) {
      // Round a corner too, if there is nothing straight behind.
      const before = cameFrom(g, at.edge, at.from) ?? cameFrom(g, at.edge, at.from, 1.9);
      if (!before || before.edge.passage || lead.some((x) => x.edge.id === before.edge.id)) break;
      lead.unshift({ edge: before.edge, from: before.from, to: at.from, t0: 0, t1: 1 });
      len += before.edge.len;
      at = before;
    }
    if (len < TURN_IN_M) return null;
    let sofar = 0;
    const own = route.steps.filter((st) => (sofar += st.edge.len * (st.t1 - st.t0)) - st.edge.len * (st.t1 - st.t0) < metres);
    const path = buildMovePath(this.world, { ...route, steps: [...lead, { ...first, t0: 0 }, ...own.slice(1)] });
    const hit = path.path.project(this.me, Math.max(0, len + this.s - 12), len + this.s + 12);
    return hit.d < 5 ? { path, s: hit.s } : null;
  }

  /** From now on his way includes the street behind him, for backing up. */
  private lookBehind(leg: Leg) {
    const longer = this.wayBehind(leg);
    if (!longer) return;
    leg.path = longer.path;
    this.s = longer.s;
    this.d = this.besideLine(leg.path.path.at(this.s));
    this.pathVersion++;
    this.events.push({ type: "path", t: this.t });
  }

  /** The nearest place behind him, or right here, where the car can be turned round, and the street he is in then. */
  private whereToTurn(leg: Leg): { back: number; seconds: number; end: CarPose; st: RouteStep } | null {
    const g = this.world.graph;
    const { path } = leg.path;
    const streets = this.streetsOf(leg.path).filter((x) => x.end > this.s - 30 && x.from < this.s + 15);
    // In a one-way street there is nowhere to go to after that.
    if (!streets.some(({ st }) => drivesOn(g, st.edge, st.to))) return null;
    const free = this.roomForCar();
    let best: { back: number; seconds: number; end: CarPose; st: RouteStep } | null = null;
    for (const back of [0, 1.5, 3, 5, 8, 12]) {
      if (back > this.s || (best && back / BACK_V + QUICK_TURN_S > best.seconds)) break;
      const at = path.at(this.s - back);
      const r = rightOf(at.heading);
      const from = back ? { x: at.x + r.x * this.d, z: at.z + r.z * this.d, heading: at.heading } : { x: this.me.x, z: this.me.z, heading: this.me.heading };
      const sweeps = turnInRoad(from, at.heading + Math.PI, free);
      if (!sweeps?.length) continue;
      const seconds = back / BACK_V + secondsOf(sweeps);
      const end = sweeps[sweeps.length - 1].poses[sweeps[sweeps.length - 1].poses.length - 1];
      const off = ({ st }: { st: RouteStep }) => closestOnSegment(end, g.nodes[st.edge.a], g.nodes[st.edge.b]).d;
      const { st } = streets.reduce((a, b) => (off(b) < off(a) ? b : a));
      if (drivesOn(g, st.edge, st.to) && (!best || seconds < best.seconds)) best = { back, seconds, end, st };
    }
    return best;
  }

  /** Where he begins to turn round in a street that ends at `end` on his way: as late as possible, in as few sweeps as possible. */
  private beforeDeadEnd(leg: Leg, end: number): number {
    const { path } = leg.path;
    const back = path.at(Math.min(path.length, end + 6)).heading;
    let best = { at: -1, seconds: Infinity };
    for (const k of [2, 4, 6, 9, 12, 16, 20]) {
      if (end - k < this.s) break;
      const p = path.at(end - k);
      const sweeps = turnInRoad({ x: p.x, z: p.z, heading: p.heading }, back, this.roomForCar(p));
      if (!sweeps?.length) continue;
      // Every metre earlier saves him two of the way, but he likes to see where he turns. And it has to bring him to where his way goes on.
      const { poses } = sweeps[sweeps.length - 1];
      const seconds = secondsOf(sweeps) + k / 8;
      if (seconds < best.seconds && path.project(poses[poses.length - 1], end, Math.min(path.length, end + 45)).d < 2.2) best = { at: end - k, seconds };
    }
    return best.at;
  }

  /** Turn round here and go on where his way comes back past this place. */
  private turnBefore(leg: Leg, end: number): boolean {
    const { me } = this;
    const { path } = leg.path;
    const from = { x: me.x, z: me.z, heading: me.heading };
    const to = path.at(Math.min(path.length, end + 6)).heading;
    const sweeps = turnInRoad(from, to, this.roomForCar(me), 7);
    if (!sweeps?.length) return false;
    this.heldS = 0;
    this.turn = {
      to,
      sweeps,
      i: 0,
      at: 0,
      from,
      patch: patchOf(from, sweeps),
      tries: 0,
      then: () => {
        this.s = path.project(me, end, Math.min(path.length, end + 45)).s;
        this.d = this.besideLine(path.at(this.s));
      },
    };
    return true;
  }

  /** Could the car stand there while it is turned? Its wheels stay on the road; over the kerb there has to be nothing it would touch. */
  private roomForCar(me: Vec3 = this.me): (p: CarPose) => boolean {
    const w = this.world;
    const { nodes, index } = w.graph;
    const reach = 26;
    const roads = index.near(me, reach).filter((e) => e.car && !e.underground && !e.passage && Math.abs(lerp(nodes[e.a].y, nodes[e.b].y, closestOnSegment(me, nodes[e.a], nodes[e.b]).t) - me.y) < 2.5);
    const { walls, things, posts } = this.solids(me, reach);
    return (p) => {
      const f = forward(p.heading);
      const r = rightOf(p.heading);
      const at = (l: number, side: number) => ({ x: p.x + f.x * l + r.x * side, z: p.z + f.z * l + r.z * side });
      for (const l of [WHEELS.long, -WHEELS.long])
        for (const side of [WHEELS.wide, -WHEELS.wide]) {
          const wheel = at(l, side);
          if (!roads.some((e) => closestOnSegment(wheel, nodes[e.a], nodes[e.b]).d < e.width / 2 + 0.1)) return false;
        }
      const body = { ...CAR_SIZE, x: p.x, z: p.z, heading: p.heading };
      if (posts.some((q) => gapTo(q, body) < q.r + 0.15) || things.some((b) => dist2(b, p) < 9 && between(body, b) < 0.25)) return false;
      return !walls.hits(body, 0.2);
    };
  }

  /** The walls around here. They stay where they are: he looks at them anew when he has moved on a little. */
  private wallsHere(me: Vec3, reach: number): Walls {
    if (!this.walls?.covers(me, reach)) this.walls = new Walls(this.world, me, reach + 4);
    return this.walls;
  }

  /** What stands around here: walls, posts, and everything on wheels that does not move. */
  private solids(me: Vec3, reach: number) {
    const box = { minX: me.x - reach, maxX: me.x + reach, minZ: me.z - reach, maxZ: me.z + reach };
    return {
      walls: this.wallsHere(me, reach),
      things: this.life.bodies.filter((b) => b.id !== "me" && b.kind !== "person" && Math.abs(b.speed) < 0.3 && Math.abs(b.x - me.x) < reach && Math.abs(b.z - me.z) < reach && Math.abs(b.y - me.y) < 3),
      posts: this.world.solid.query(box),
    };
  }

  /** Where he can be with his bike. Pushing it, and walking beside it: in any street, on any pavement and on the grass beside, but not on stairs. */
  private roomForBike(): Pick<Site, "at" | "fits"> & { ride: (p: CarPose) => boolean; him: (p: CarPose, side: Side) => boolean } {
    const { me } = this;
    const { nodes, index } = this.world.graph;
    const reach = 18;
    const { walls, things, posts } = this.solids(me, reach);
    const ways = index.near(me, reach).filter((e) => !e.underground && !e.steps && Math.abs(lerp(nodes[e.a].y, nodes[e.b].y, closestOnSegment(me, nodes[e.a], nodes[e.b]).t) - me.y) < 1.6);
    const bike = (p: CarPose) => ({ ...BIKE_SIZE, x: p.x, z: p.z, heading: p.heading });
    // He may stand closer to something already than he would choose to go. That counts for the first steps only.
    const start = bike(me);
    const near = (p: Vec2) => dist2(p, me) < 0.7;
    const gaps = things.map((t) => between(start, t) - 0.001);
    const postGaps = posts.map((q) => gapTo(q, start) - q.r - 0.001);
    const tight = [0.05, 0.02, 0, -0.05, -0.1].find((a) => !walls.hits(start, a)) ?? -0.15;
    const clear = (b: ReturnType<typeof bike>, air: number) => {
      const first = near(b);
      return (
        things.every((t, i) => dist2(t, b) > Math.hypot(t.long, t.wide) + 1.3 || between(b, t) >= (first ? Math.min(air, gaps[i]) : air)) &&
        posts.every((q, i) => gapTo(q, b) - q.r >= (first ? Math.min(0.06, postGaps[i]) : 0.06)) &&
        !walls.hits(b, first ? tight : 0.05)
      );
    };
    /** On a street, or on the grass beside it where that is level with it. */
    const ground = (p: Vec2) => {
      const near = ways.map((e) => ({ e, hit: closestOnSegment(p, nodes[e.a], nodes[e.b]) }));
      return near.some(({ e, hit }) => hit.d < e.width / 2 + 0.3) || near.some(({ e, hit }) => hit.d < e.width / 2 + VERGE_M && !e.bridge && !e.passage && Math.abs(groundAt(this.world, p) - lerp(nodes[e.a].y, nodes[e.b].y, hit.t)) < 0.2 && !isInWater(this.world, p));
    };
    const at = (p: Vec2) => {
      const gap = Math.min(walls.gap(p), ...things.map((t) => gapTo(p, t)), ...posts.map((q) => dist2(p, q) - q.r));
      return gap < 0.05 || !ground(p) ? "no" : gap > 1.02 ? "open" : "tight";
    };
    const ride = (p: CarPose) => clear(bike(p), 0.15);
    /** Is there room for him beside it? */
    const him = (p: CarPose, side: Side) => {
      const r = rightOf(p.heading);
      const at = { x: p.x - r.x * side * BESIDE_M, z: p.z - r.z * side * BESIDE_M };
      return things.every((t) => gapTo(at, t) >= 0.27) && posts.every((q) => dist2(q, at) >= q.r + 0.27) && !walls.hits({ long: 0.2, wide: 0.2, ...at, heading: p.heading }, 0.05);
    };
    const fits = (p: CarPose, side: Side) => clear(bike(p), 0.12) && (dist2(p, me) < 0.5 || him(p, side));
    return { at, fits, ride, him };
  }

  /** He is where the car can be turned round: now for real, from exactly where it stands. */
  private turnCar(leg: Leg, round: OtherRoad, to: Place) {
    const { me } = this;
    const from = { x: me.x, z: me.z, heading: me.heading };
    const free = this.roomForCar();
    const wayFrom = (p: Vec2) => round.turned?.(p) ?? round.route;
    let aim = leg.path.path.at(this.s).heading + Math.PI;
    let sweeps = turnInRoad(from, aim, free);
    if (!sweeps?.length) {
      this.hemmedIn++;
      return;
    }
    // His way may lead round a corner right there. Then he turns until the car points down that street, and no further.
    for (let i = 0; i < 2; i++) {
      const { poses } = sweeps[sweeps.length - 1];
      const on = this.leadsOff(wayFrom(poses[poses.length - 1]), { ...poses[poses.length - 1], y: me.y });
      const better = Math.abs(angleDelta(aim, on)) > 0.25 && turnInRoad(from, on, free);
      if (!better || !better.length) break;
      [aim, sweeps] = [on, better];
    }
    this.heldS = 0;
    this.turn = { to: aim, sweeps, i: 0, at: 0, from, patch: patchOf(from, sweeps), tries: 0, then: () => this.rideOn(leg, { ...round, route: wayFrom(this.me) }, to) };
  }

  /** Which way a route goes on from where a car stands. */
  private leadsOff(route: Route, from: Vec3): number {
    let m = 0;
    const steps = route.steps.filter((st) => (m += st.edge.len * (st.t1 - st.t0)) - st.edge.len * (st.t1 - st.t0) < 30);
    const { path } = buildMovePath(this.world, { ...route, steps }, { from, aside: true });
    return bearing(path, Math.min(path.length, 3.5));
  }

  /** Turning round in the road, one sweep after the other: wheels first, then roll, and wait for whoever walks or drives there. */
  private stepTurn(dt: number, leg: Leg, turn: NonNullable<Traveller["turn"]>) {
    const me = this.me;
    const v = leg.vehicle!;
    const sweep = turn.sweeps[turn.i];
    const lock = sweep.steer * 0.6;
    this.status = "Turning the car round";
    v.steer = approach(v.steer, lock, 1.6 * dt);
    const left = lengthOf(sweep) - turn.at;
    const line = this.roadAhead();
    const met = this.life.metOn(line, me.y, "me");
    const now = { ...CAR_SIZE, x: me.x, z: me.z, heading: me.heading };
    // Who would he come too close to with the next metre? What stands still was planned for; anybody else needs more room.
    const soon = [0.4, 0.8, 1.2].map((m) => ({ ...CAR_SIZE, ...rolled(turn.from, sweep, turn.at + Math.min(m, left)) }));
    const room = (b: Body) => (b.kind !== "person" && Math.abs(b.speed) < 0.3 ? 0.2 : 0.4);
    const near = met.find((m) => m.body.kind !== "thing" && soon.some((q) => between(q, m.body) < room(m.body) && between(q, m.body) < between(now, m.body)));
    const want = near || Math.abs(v.steer - lock) > 0.15 ? 0 : Math.min(sweep.dir > 0 ? 1.5 : 1.2, Math.sqrt(2 * 1.1 * left) + 0.05);
    const speed = approach(Math.abs(me.speed), want, (want > Math.abs(me.speed) ? 1 : 3) * dt);
    const at = Math.min(lengthOf(sweep), turn.at + speed * dt);
    const next = rolled(turn.from, sweep, at);
    const touch = scrapes(now, { ...CAR_SIZE, ...next }, met);
    const held = touch ?? near;
    if (held?.body.kind === "person") this.life.letThrough(held, line);
    this.heldS = held ? this.heldS + dt : 0;
    me.speed = touch ? 0 : speed * sweep.dir;
    if (!touch) {
      turn.at = at;
      Object.assign(me, next, { y: approach(me.y, this.roadHeight(next, me.y), 0.6 * dt), pose: "drive", mode: "car" });
    }
    Object.assign(v, { x: me.x, y: me.y, z: me.z, heading: me.heading, speed: me.speed });
    if (this.heldS > (held && held.body.kind !== "person" && Math.abs(held.body.speed) < 0.1 ? 8 : 20)) {
      // Somebody has stopped right there meanwhile. Then another way round, from here, but not again and again.
      const from = { x: me.x, z: me.z, heading: me.heading };
      const sweeps = turnInRoad(from, turn.to, this.roomForCar(), 7);
      this.heldS = 0;
      if (++turn.tries <= 3 && sweeps?.length) Object.assign(turn, { sweeps, i: 0, at: 0, from, patch: patchOf(from, sweeps) });
      else if (turn.tries > 3) {
        this.turn = null;
        if (Math.abs(angleDelta(me.heading, turn.to)) < Math.PI / 2) turn.then();
        else {
          // It still points the old way, so that is the line it is on.
          const { path } = leg.path;
          this.hemmedIn++;
          this.s = path.project(me, Math.max(0, this.s - 8), Math.min(path.length, this.s + 8)).s;
          this.d = this.besideLine(path.at(this.s));
        }
      }
      return;
    }
    if (at < lengthOf(sweep) - 1e-6) return;
    me.speed = v.speed = 0;
    if (turn.i + 1 < turn.sweeps.length) Object.assign(turn, { i: turn.i + 1, at: 0, from: { x: me.x, z: me.z, heading: me.heading } });
    else {
      this.turn = null;
      turn.then();
    }
  }

  /** How high the road is under a car that is not on its line. */
  private roadHeight(p: Vec2, y: number): number {
    const { nodes, index } = this.world.graph;
    let least = Infinity;
    let out = y;
    for (const e of index.near(p, 9)) {
      if (!e.car || e.underground) continue;
      const hit = closestOnSegment(p, nodes[e.a], nodes[e.b]);
      const h = lerp(nodes[e.a].y, nodes[e.b].y, hit.t);
      if (hit.d < least && Math.abs(h - y) < 2.5) [least, out] = [hit.d, h];
    }
    return out;
  }

  /** How far he is to the right of a line. */
  private besideLine(at: Vec2 & { heading: number }): number {
    const r = rightOf(at.heading);
    return (this.me.x - at.x) * r.x + (this.me.z - at.z) * r.z;
  }

  /** Where on the way behind him a bike can be turned round without hitting what stands in front of it. */
  private roomToTurn(path: Path): number {
    for (let s = this.s; s > Math.max(0, this.s - 8); s -= 0.5) {
      const p = path.at(s);
      const r = rightOf(p.heading);
      if (this.life.still.every((b) => gapTo({ x: p.x + r.x * this.d, z: p.z + r.z * this.d }, b) > 1)) return s;
    }
    return this.s;
  }

  private rideOn(leg: Leg, { route, spot, rest }: OtherRoad, to: Place) {
    const { x, y, z } = this.me;
    leg.path = buildMovePath(this.world, route, { from: { x, y, z }, aside: true, to: kerbSpot(this.world, route, spot) });
    leg.expectedS = route.timeS;
    if (rest) this.stages = [this.getOut(leg.vehicle!), this.walkStage(rest, this.end(snap(this.world, to.at, "foot")!, to))];
    this.d = this.besideLine(leg.path.path.at(0));
    this.s = this.heldS = 0;
    this.newPath(leg);
  }

  /** The next spot where a vehicle can stand without being in the way, or where it can at least stop. */
  private pullOverAt(leg: Leg): number {
    const { path } = leg.path;
    const { nodes, index } = this.world.graph;
    const joins = (n: number) => index.near(nodes[n], 1).filter((e) => (e.car || e.bike) && (e.a === n || e.b === n)).length > 2;
    const soonest = Math.min(path.length, this.s + this.me.speed ** 2 / 2.6 + 1);
    let spare = -1;
    for (let s = soonest; s < Math.min(path.length, soonest + 150); s += 2) {
      if (s > soonest + 70 && spare >= 0) break;
      const e = this.edgeAt(leg.path, s);
      const p = path.at(s);
      if (e.bridge || e.passage || (leg.mode === "car" && !canPark(e))) continue;
      if ([e.a, e.b].some((n) => dist2(nodes[n], p) <= 7 && joins(n))) continue;
      if (this.canGetOffAt(e, closestOnSegment(p, nodes[e.a], nodes[e.b]).t)) return s;
      if (spare < 0) spare = s;
    }
    return spare < 0 ? soonest : spare;
  }

  /** The edge of the street next to something that stands in the middle of it. */
  private kerbBeside(v: Vehicle): Vec2 {
    const { graph } = this.world;
    const at = snapToGraph(graph, v, v.kind === "car" ? "car" : "bike", 20, this.levelWith(v));
    if (!at) return { x: v.x, z: v.z };
    const { wide } = v.kind === "car" ? CAR_SIZE : BIKE_SIZE;
    const room = this.betweenHouses(streetRoom(graph.nodes[at.edge.a], graph.nodes[at.edge.b], at.edge.width, v, v.heading, wide), v, v.heading, wide);
    const r = rightOf(v.heading);
    return { x: v.x + r.x * room.right, z: v.z + r.z * room.right };
  }

  /** On wheels: how far he can move over on this way, worked out once for every half metre of it. */
  private rooms: { way: MovePath; wide: number; at: Map<number, Room> } | null = null;

  private roomAt(leg: Leg, at: number, wide: number): Room {
    if (this.rooms?.way !== leg.path || this.rooms.wide !== wide) this.rooms = { way: leg.path, wide, at: new Map() };
    const known = this.rooms.at;
    const k = Math.round(clamp(at, 0, leg.path.path.length) * 2);
    let room = known.get(k);
    if (!room) known.set(k, (room = this.measureRoom(leg, k / 2, wide)));
    return room;
  }

  private measureRoom(leg: Leg, at: number, wide: number): Room {
    const { path } = leg.path;
    const s = clamp(at, 0, path.length);
    const p = path.at(s);
    const e = this.edgeAt(leg.path, s);
    const { nodes } = this.world.graph;
    const room = streetRoom(nodes[e.a], nodes[e.b], e.width, p, p.heading, wide);
    return leg.path.segmentAt(s).passage ? { left: Math.min(0.6, room.left), right: Math.min(0.6, room.right) } : this.betweenHouses(room, p, p.heading, wide);
  }

  /**
   * The room for what he drives, and for a few metres more: where a house stands out
   * further on, he has to be back beside it in time. How narrow it was where his tail
   * is does not matter any more: that only follows him.
   */
  private roomAhead(leg: Leg, size: Size, swing: number): Room {
    let out = this.roomAt(leg, this.s, size.wide);
    for (let q = 0.5; q < size.long + 6; q += 0.5) out = narrowest(out, wider(this.roomAt(leg, this.s + q, size.wide), swing * (q - size.long)));
    return out;
  }

  /** The room there is where he gets past somebody. Before that and after it he may be on his way over, or back again. */
  private roomBy(leg: Leg, m: Met, size: Size, swing: number): Room {
    const v = Math.abs(this.me.speed);
    // Whoever walks is somewhere else by then.
    const at = m.at > 0 && Math.abs(m.speed) > 0.3 ? m.at * (v > m.speed + 0.5 ? Math.min(3, v / (v - m.speed)) : 1) : m.at;
    let out = this.roomAt(leg, this.s + at, size.wide);
    for (let q = Math.max(0, at - m.long - size.long); q <= at + m.long + 2 * size.long; q += 0.5) out = narrowest(out, wider(this.roomAt(leg, this.s + q, size.wide), swing * (Math.abs(q - at) - m.long)));
    return out;
  }

  /** The street on the map may be wider than the gap between its houses, and he stays off their walls. */
  private betweenHouses(room: Room, p: Vec2, heading: number, wide: number): Room {
    const r = rightOf(heading);
    const free = (side: 1 | -1, max: number) => Math.min(max, Math.max(0, toWall(this.world, p, { x: r.x * side, z: r.z * side }, max + wide + 0.35) - wide - 0.35));
    return { left: free(-1, room.left), right: free(1, room.right) };
  }

  // ================================================================ seeing

  private look(dt: number) {
    const me = this.me;
    const gaze = me.heading + me.gazeYaw;
    const extra: Array<Vec3 & { id: string; kind: "obstacle" | "landmark"; label: string; range: number }> = [];
    for (const o of this.obstacles) if (dist2(o, me) < 30) extra.push({ id: o.id, kind: "obstacle", label: OBSTACLES[o.kind].label, x: o.x, y: o.y, z: o.z, range: 28 });
    // A city has thousands of them; which ones are around here changes every few steps, not every moment.
    if (dist2(this.sights.at, me) > 10) this.sights = { at: { x: me.x, z: me.z }, near: this.world.map.landmarks.filter((l) => Math.abs(l.x - me.x) < 100 && Math.abs(l.z - me.z) < 100) };
    for (const l of this.sights.near) if (Math.abs(l.x - me.x) < 90 && Math.abs(l.z - me.z) < 90) extra.push({ id: l.id, kind: "landmark", label: l.tags["name:en"] ?? l.tags.name, x: l.x, y: me.y, z: l.z, range: 90 });
    this.perception.update(dt, me, me.heading, gaze, this.life, extra);
    this.reactToPeople();
    this.pointOutSights();
  }

  /** The person with a phone he walks past because they want to see him. */
  private watcher(): Person | undefined {
    const m = this.mission;
    const at = m?.state === "running" && m.past && this.world.map.frame.toLocal(m.past);
    return at ? this.life.people.find((p) => p.real && dist2(p, at) < WATCHER_M) : undefined;
  }

  /** Close enough for a word: right beside him, or as near as he will come to whoever waits for him. */
  private inPassing(s: Sighting): boolean {
    if (s.dist < 4.5) return true;
    const me = this.me;
    return s.dist < 12 && s.id === this.watcher()?.id && Math.abs(angleDelta(me.heading, headingOf(s.x - me.x, s.z - me.z))) > 0.9;
  }

  private reactToPeople() {
    if (this.pending || this.act || this.me.mode === "car") return;
    const threat = this.perception.threat();
    if (threat && !this.greeted.has(threat.id)) {
      this.greeted.set(threat.id, this.t);
      const r = threat.recognition!;
      this.memory.meet(threat.id, "Hunter", "hunter", 0, r.because.join(", "));
      const other = this.outfits.find((o) => o !== this.me.outfit);
      this.ask(
        {
          kind: "hunter",
          // Where a real player stands is nobody else's business, a hunter's least of all.
          situation: this.life.people.find((p) => p.id === threat.id)?.real
            ? `I think a hunter is near (${Math.round(r.confidence * 100)}% sure).`
            : `I think that person ${Math.round(threat.dist)} m away is a hunter (${Math.round(r.confidence * 100)}% sure): ${r.because.join(", ")}.`,
          facts: [],
          options: [
            { id: "watch", label: "Carry on and keep an eye on them", timeS: 0, risk: 0.2, effort: 0, rude: 0, joy: 0 },
            { id: "faster", label: "Put some distance between us", timeS: 2, risk: 0.14, effort: 3, rude: 0, joy: 0 },
            ...(other ? [{ id: "change", label: "Change clothes to look different", timeS: 15, risk: 0.1, effort: 0.5, rude: 0, joy: 0 }] : []),
          ],
        },
        (a) => {
          if (a.say) this.say(a.say, "self");
          if (a.option === "watch" && !this.stage && !this.seat) this.doNow("stand", 2, "Keeping an eye on somebody", { facing: threat.id });
          if (a.option === "faster") this.hurryUntil = this.t + 25;
          if (a.option === "change" && other) this.changeClothes(other);
        }
      );
      return;
    }
    // Somebody calls him from behind: he turns round to see who it is.
    const caller = this.life.people.find((p) => p.says && this.life.isVisiting(p.id) && dist2(p, this.me) < 6 && !this.perception.sightings.some((s) => s.id === p.id));
    if (caller && !this.seat && !this.committed()) return this.doNow("stand", 2, "Somebody is calling me", { facing: caller.id });
    for (const s of this.perception.sightings) {
      const r = s.recognition;
      if (!r || s.dist > 12) continue;
      // Somebody stands there with a phone and watches him: a glance and a word in passing.
      if (this.inPassing(s) && this.stage && r.role !== "hunter" && this.t - (this.greeted.get(s.id) ?? -Infinity) > 60 && this.life.people.some((p) => p.id === s.id && p.real) && this.calledBy()?.person !== s.id) {
        this.greeted.set(s.id, this.t);
        this.lookAt(s, 1.8);
        this.say("Hello!", "You");
        return;
      }
      if (s.dist > 9) continue;
      // Somebody who walks up to him has something to say, also the second time.
      const visits = r.role === "agent" && this.life.isVisiting(s.id);
      if (visits ? s.dist > 4.5 || this.committed() || this.t - (this.greeted.get(s.id) ?? -Infinity) < 60 : this.greeted.has(s.id)) continue;
      if (r.role === "agent" && r.confidence > 0.8) {
        this.greeted.set(s.id, this.t);
        const name = this.life.people.find((p) => p.id === s.id)?.name ?? "agent";
        this.meetAgent(s.id, name);
        return;
      }
      if (r.known && r.known.trust > 0.3) {
        this.greeted.set(s.id, this.t);
        this.say(`Hello again, ${r.known.label}.`, r.known.label);
        return;
      }
    }
  }

  /** Two agents compare notes: places and closures only, never people. */
  private meetAgent(id: string, name: string) {
    const again = (this.memory.person(id)?.met ?? 0) > 0;
    this.memory.meet(id, name, "agent", 0.2, "met on the way");
    // The other one has walked these streets too. In the simulation that means it knows most of what stands in them.
    const leg = this.stage?.type === "go" && this.stage.leg.mode === "foot" ? this.stage.leg : null;
    const h = this.hurdles.find((x) => x.state === "unseen" && x.s - this.s > 25);
    const told = h && leg && this.rand() >= 0.2 ? { h, leg, ...this.hearOf(h, leg, name) } : null;
    const mine = Object.entries(this.memory.shareable());
    const [key, worst] = mine.find(([, p]) => !p.what.includes(`told by ${name}`)) ?? [];
    const street = key !== undefined ? this.world.graph.edges[this.world.graph.byKey.get(key) ?? -1]?.name : undefined;
    const talk: Array<["he" | "they", string]> = [
      ["he", again ? `${name}, good to see you again.` : `Hello ${name}. You are an agent like me.`],
      ["they", told ? `Hello Rungent. Careful, there is ${told.what}, about ${told.ahead} m ahead of you.` : "Hello Rungent. I have no news from the streets. And you?"],
      ["he", told ? `Thanks, ${name}. Good to know.` : worst ? `I ran into ${worst.what}${street ? ` on ${street}` : ""}. Better go another way.` : `Nothing new here either. Take care, ${name}.`],
    ];
    if (!told) this.note(`Met ${name}, another agent. ${mine.length ? `I passed on ${mine.length} thing${mine.length > 1 ? "s" : ""} I know about streets here.` : "Neither of us had any news."}`);
    this.chat(id, name, talk, () => told && this.weighNews(told, name));
  }

  /** What the other one says stands in his way. He believes it, but not as much as his own eyes. */
  private hearOf(h: Hurdle, leg: Leg, name: string): { what: string; ahead: number } {
    const spec = OBSTACLES[h.o.kind];
    const where = leg.path.segmentAt(h.s).name;
    const what = `${spec.phrase}${where ? ` on ${where}` : ""}`;
    const ahead = Math.round((h.s - this.s) / 10) * 10;
    this.memory.absorb({ [h.o.edgeKey]: { delayS: 40, n: 1, blockedUntil: 0, what: spec.phrase, lastAt: Date.now() } }, name);
    this.note(`${name}, another agent, told me about ${what}, ${ahead} m ahead.`);
    return { what, ahead };
  }

  private weighNews({ h, leg, what, ahead }: { h: Hurdle; leg: Leg; what: string; ahead: number }, name: string) {
    const detour = this.hurdles.includes(h) && this.stage?.type === "go" && this.stage.leg === leg ? this.detour(h, leg) : null;
    if (!detour) return;
    const spec = OBSTACLES[h.o.kind];
    const best = Math.min(90, ...spec.moves(h.o).map((m) => withRetries(this.memory.moveSeconds(m.move, m.difficulty, h.o.depth), this.memory.chance(m.move, m.difficulty, this.fatigue))));
    const effort = Math.min(8, ...spec.moves(h.o).map((m) => MOVES[m.move].effort(m.difficulty)));
    this.ask(
      {
        kind: "agent",
        situation: `${name} says there is ${what}, ${ahead} m ahead of me.`,
        facts: [],
        options: [
          { id: "avoid", label: `Go another way now${detour.extraM > 15 ? ` (+${Math.round(detour.extraM)} m)` : ""}`, timeS: Math.max(1, detour.extraS), risk: 0.03, effort: Math.max(0, detour.extraM) * 0.004 + Math.max(0, detour.extraClimb) * 0.3, rude: 0, joy: 0, detail: detour.via },
          { id: "see", label: "Carry on and see for myself", timeS: best, risk: spec.moves(h.o).length ? 0.25 : 0.9, effort, rude: 0, joy: 0.01 },
        ],
      },
      (a) => {
        if (a.say) this.say(a.say, name);
        if (a.option === "avoid" && this.stage?.type === "go" && this.stage.leg === leg) this.goRound(h, leg, detour);
      }
    );
  }

  /** A few words with somebody. Who came to see him gets his full attention; in passing there is only time for a greeting. */
  private chat(id: string, name: string, talk: Array<["he" | "they", string]>, then: () => void) {
    const [hello, theirs] = talk;
    const reading = (text: string) => clamp(1.3 + text.length * 0.05, 2.2, 6);
    if (this.seat || !this.life.isVisiting(id)) {
      if (!this.seat) this.doNow("wave", 1.6, `Greeting ${name}`, { end: then });
      this.say(hello[1], name);
      this.life.speak(id, theirs[1], reading(theirs[1]) + 1);
      return;
    }
    this.life.listensTo(id);
    for (const [i, [who, text]] of talk.entries())
      this.doNow(i === 0 ? "wave" : who === "he" ? "talk" : "stand", i === 0 ? Math.max(1.8, reading(text) - 0.6) : reading(text), `Talking to ${name}`, {
        facing: id,
        start: () => (who === "he" ? this.say(text, name) : this.life.speak(id, text, reading(text))),
        end: i === talk.length - 1 ? () => (this.life.letGo(id), then()) : undefined,
      });
  }

  private pointOutSights() {
    if (this.temperament.curiosity < 0.45 || this.speech || this.pending || this.t - this.lastSmallTalk < 55) return;
    // Not now: somebody is waiting for him to come past.
    const them = this.watcher();
    if (them && dist2(them, this.me) < 20) return;
    for (const s of this.perception.sightings) {
      if (s.kind !== "landmark" || s.dist > 45 || Math.abs(s.bearing) > 60 || this.seenSights.has(s.id) || !this.famous.has(s.id)) continue;
      this.seenSights.add(s.id);
      this.lastSmallTalk = this.t;
      const side = s.bearing > 20 ? "On the right" : s.bearing < -20 ? "On the left" : "Ahead";
      this.say(`${side}: ${s.label}.`, "everyone");
      this.lookAt(s, 2.6);
      return;
    }
  }

  private lookAt(p: Vec3, seconds: number) {
    const me = this.me;
    this.lookYaw = clamp(angleDelta(me.heading, headingOf(p.x - me.x, p.z - me.z)), -1.35, 1.35);
    this.lookPitch = clamp(Math.atan2(p.y + 1.5 - (me.y + EYE_M), Math.max(1.5, dist2(p, me))), -0.7, 0.6);
    this.lookT = this.t + seconds;
  }

  /** Eyes jump between things worth looking at, and rest on the way ahead in between. */
  private moveEyes(dt: number) {
    const me = this.me;
    const c = this.crossings.find((x) => x.state === "looking");
    if (c && this.t - c.sinceT < 60 && c.s0 - this.s < 4) {
      const beat = Math.floor((this.t - c.sinceT) / 0.85) % 4;
      this.lookYaw = [-1.15, 1.15, -0.9, 0.05][beat];
      this.lookPitch = -0.03;
      this.lookT = this.t + 0.2;
    } else if (this.t >= this.lookT) {
      const roll = this.rand();
      const people = this.perception.sightings.filter((s) => s.kind === "person" && s.dist < 14);
      const threat = this.perception.threat();
      // Whom he talks to, or who stands right in front of him while he has nothing else to do.
      const whom = people.find((s) => (this.act?.facing ? s.id === this.act.facing : !this.stage && s.dist < 3));
      const watcher = people.find((s) => s.id === this.watcher()?.id);
      const sight = this.perception.sightings.find((s) => s.kind === "landmark" && s.dist < 70);
      const hazard = this.perception.sightings.find((s) => s.kind === "obstacle" && s.dist < 16);
      const steps = this.stage?.type === "go" && this.stage.leg.path.segmentAt(this.s + 1).kind === "steps";
      if (whom && roll < 0.8) this.lookAt(whom, 0.8 + this.rand() * 1.6);
      else if (watcher && roll < 0.65) this.lookAt(watcher, 0.7 + this.rand() * 1.1);
      else if (threat && roll < (this.stage ? 0.35 : 0.65)) this.lookAt(threat, 0.8 + this.rand());
      else if (hazard && roll < 0.6) this.lookAt({ ...hazard, y: hazard.y - 0.8 }, 0.9);
      else if (people.length && roll < 0.35) this.lookAt(people[Math.floor(this.rand() * people.length)], 0.5 + this.rand() * 0.9);
      else if (sight && roll < 0.2 + this.temperament.curiosity * 0.45) this.lookAt({ ...sight, y: sight.y + 5 }, 1.2 + this.rand() * 1.6);
      else {
        // The way ahead: a few metres down the path, so it looks into the bend before turning.
        const leg = this.leg;
        const ahead = leg ? leg.path.path.at(leg.s + (leg.mode === "foot" ? 7 : 14)) : null;
        this.lookYaw = ahead ? clamp(angleDelta(me.heading, headingOf(ahead.x - me.x, ahead.z - me.z)), -1, 1) : (this.rand() - 0.5) * 1.1;
        this.lookPitch = steps ? -0.42 : -0.06 - this.rand() * 0.1;
        this.lookT = this.t + 1.1 + this.rand() * 2;
      }
    }
    if (me.pose === "phone") {
      this.lookYaw = 0.05;
      this.lookPitch = -0.55;
    } else if (this.turn && this.turn.sweeps[this.turn.i].dir > 0) {
      // Where the car is going to, not where it points.
      this.lookYaw = -0.8;
      this.lookPitch = -0.04;
    } else if (this.back || this.turn) {
      // Into the mirror, then over the shoulder, and again.
      this.lookYaw = Math.floor(this.t / 1.3) % 3 === 0 ? 0.5 : 1.1;
      this.lookPitch = -0.04;
    }
    const k = 1 - Math.exp(-dt * 7);
    me.gazeYaw += (this.lookYaw - me.gazeYaw) * k;
    me.gazePitch += (this.lookPitch - me.gazePitch) * k;
  }

  // ================================================================ body housekeeping

  private spendEnergy(dt: number) {
    const me = this.me;
    const climbing = me.mode === "foot" && this.stage?.type === "go" && !this.act ? Math.max(0, this.stage.leg.path.path.at(this.s).grade) * me.speed : 0;
    let use = -0.02;
    if (me.mode === "foot" && me.speed > 0.2) use = me.speed > 2.1 ? 0.075 : 0.008 + 0.3 * climbing;
    else if (me.mode === "bike") use = 0.014 + 0.2 * Math.max(0, climbing);
    else if (me.mode === "car") use = -0.03;
    if (me.pose === "rest") use = -0.7;
    me.energy = clamp(me.energy - use * dt, 0, 100);
    if (me.energy < 16 && this.t - this.lastRestAsk > 240 && me.mode === "foot" && !this.pending && !this.act && this.stage?.type === "go") {
      this.lastRestAsk = this.t;
      const snack = this.items.findIndex((i) => i.kind === "snack");
      this.ask(
        {
          kind: "rest",
          situation: `I am tired (${Math.round(me.energy)}% energy left).`,
          facts: [],
          options: [
            { id: "rest", label: "Rest for a minute", timeS: 45, risk: 0.02, effort: -6, rude: 0, joy: 0.05 },
            { id: "carry_on", label: "Carry on, a little slower", timeS: 25, risk: 0.15, effort: 2, rude: 0, joy: 0 },
            ...(snack >= 0 ? [{ id: "snack", label: "Eat my snack", timeS: 8, risk: 0, effort: -8, rude: 0, joy: 0.1 }] : []),
          ],
        },
        (a) => {
          if (a.option === "rest") this.doNow("rest", 45, "Catching my breath");
          if (a.option === "snack") {
            this.items.splice(snack, 1);
            this.doNow("eat", 6, "Eating a snack", { end: () => (this.me.energy = Math.min(100, this.me.energy + 28)), holds: { kind: "snack", from: 0, to: 0.86 } });
          }
        }
      );
    }
  }

  private receive(kind: ItemKind) {
    if (!ONE_IS_ENOUGH.has(kind) || !this.items.some((i) => i.kind === kind)) this.items.push({ kind, label: ITEM_LABELS[kind] });
    if (kind === "jacket" && !this.outfits.includes("office")) this.outfits.push("office");
    if (kind === "bike_key") this.bringVehicle("bike", 35);
    // In the middle of a pedestrian zone the car stands a few streets away.
    if (kind === "car_key" && !this.bringVehicle("car", 60)) this.bringVehicle("car", 250);
  }

  /** Put a vehicle on the kerb near the traveller, or where memory says it was left. */
  bringVehicle(kind: "car" | "bike", withinM = 140, id = kind === "car" ? "my-car" : "my-bike", near: Vec2 = this.me): Vehicle | null {
    // The one he is using, or on his way to, stays where it is.
    const inUse = this.vehicles.find((v) => v.id === id && (v === this.seat || [this.stage, ...this.stages].some((s) => s?.type === "go" && s.leg.vehicle === v)));
    if (inUse) return inUse;
    const before = this.vehicles;
    this.vehicles = before.filter((v) => v.id !== id);
    const w = this.world;
    const mode: TravelMode = kind === "car" ? "car" : "bike";
    const { nodes } = w.graph;
    /** Where it stands in a street, that far along it: at the kerb, clear of the corners, and facing a way out. */
    const spotIn = (e: GEdge, at: number) => {
      const a = nodes[e.a];
      const b = nodes[e.b];
      const along = (kind === "car" ? onlyWay(e, (from) => getsOut(w.graph, e, from)) : null) ?? (e.carDir === -1 ? -1 : 1);
      const heading = headingOf((b.x - a.x) * along, (b.z - a.z) * along);
      const t = clamp(at, ...((kind === "car" && kerbOf(w.graph, e)) || ([0.25, 0.75] as const)));
      return { ...atTheKerb(w, { x: lerp(a.x, b.x, t), z: lerp(a.z, b.z, t) }, heading, e.width, mode), y: lerp(a.y, b.y, t), heading };
    };
    const size = kind === "car" ? CAR_SIZE : BIKE_SIZE;
    /** Never into another one of his, nor so close that neither gets away: a cycle path may run right beside the road. And not into the middle of people, or right behind a car that has stopped there. */
    const free = (e: GEdge, crowded: boolean) => {
      const spot = spotIn(e, closestOnSegment(near, nodes[e.a], nodes[e.b]).t);
      if (!crowded && (this.life.taken(spot, size.long + 0.8) || this.life.taken(spot, size.long + 4, false))) return false;
      return this.vehicles.every((v) => dist2(v, spot) > 14 || between({ ...size, ...spot }, bodyOf(v, "thing")) > 2.5);
    };
    const find = (ok: (e: GEdge) => boolean) => {
      const at = (crowded: boolean) => snapToGraph(w.graph, near, mode, withinM * 2.2, (e) => ok(e) && !e.passage && !e.throughHouse && free(e, crowded));
      return at(false) ?? at(true);
    };
    const at = kind === "bike" ? find((e) => !e.bridge) : (find((e) => canPark(e) && kerbOf(w.graph, e) !== null && (getsOut(w.graph, e, e.a) || getsOut(w.graph, e, e.b))) ?? find((e) => canPark(e) && e.len > 9));
    if (!at) {
      // No kerb near enough. The one he has got stays where it is.
      this.vehicles = before;
      return before.find((v) => v.id === id) ?? null;
    }
    const v: Vehicle = { id, kind, ...spotIn(at.edge, at.t), speed: 0, steer: 0, door: 0 };
    this.vehicles.push(v);
    return v;
  }

  /** Vehicles stay where it left them last time, if that is in this area. */
  recallVehicles() {
    for (const [id, p] of Object.entries(this.memory.data.parked)) {
      const at = this.world.map.frame.toLocal(p);
      const b = this.world.map.box;
      if (at.x < b.minX || at.x > b.maxX || at.z < b.minZ || at.z > b.maxZ || dist2(at, this.me) > 700) continue;
      const back: Vehicle = { id, kind: id.includes("car") ? "car" : "bike", ...at, y: p.altM ?? groundAt(this.world, at), heading: (p.headingDeg * Math.PI) / 180, speed: 0, steer: 0, door: 0 };
      // The map may have changed since, and it can no longer be ridden or driven there. Then it stands at the next kerb.
      const street = snapToGraph(this.world.graph, at, back.kind, 4.5, this.levelWith(back));
      if (!street) {
        this.bringVehicle(back.kind, 140, id, at);
        continue;
      }
      back.y = heightOn(this.world, street.edge, street.t);
      // What was only put there for the time being makes room.
      this.vehicles = this.vehicles.filter((v) => v.id !== id && (v.id in this.memory.data.parked || between(bodyOf(v, "thing"), bodyOf(back, "thing")) > 0.5));
      this.vehicles.push(back);
    }
  }

  // ================================================================ small helpers

  private clearPlans() {
    this.atKerb = this.turning = false;
    this.back = this.turn = this.hand = null;
    this.hemmedIn = this.setOut.n = 0;
    this.patientUntil = -Infinity;
    this.stage = null;
    this.stages = [];
    this.act = null;
    // Whoever offered him something or reported him is still there; only the old way is no longer a question.
    this.asked = this.asked.filter((p) => p.q.kind === "gift" || p.q.kind === "denounced" || p.q.kind === "hunter");
    this.round = null;
    this.heldS = 0;
    this.squeezing = null;
    this.crossings = [];
    this.hurdles = [];
    this.trip = null;
    this.forgetDetours();
    this.presence.on = this.presence.waitingAt = null;
    this.pathVersion++;
  }

  private forgetDetours() {
    this.shut.clear();
    this.avoided.clear();
    this.freed = false;
  }

  /**
   * The street he can walk on from here. One up on the terrace or on the bridge
   * overhead may be nearer on the map, but every metre up or down counts for more
   * than a few along the way.
   */
  private whereAmI(): Snap | null {
    return this.footingAt(this.me);
  }

  /** The same for somebody who stands at `p`. Where there is no footway at this height it is the road itself: along its edge, then. */
  private footingAt(p: Vec3, ok: (e: GEdge) => boolean = () => true): Snap | null {
    const g = this.world.graph;
    let best: Snap | null = null;
    let least = Infinity;
    for (const edge of g.index.near(p, 40)) {
      const walk = edge.foot && g.main.foot[edge.a];
      if (edge.underground || edge.throughHouse || !(walk || (alongRoad(edge) && (g.main.bike[edge.a] || g.main.car[edge.a]))) || !ok(edge)) continue;
      const { t, d, x, z } = closestOnSegment(p, g.nodes[edge.a], g.nodes[edge.b]);
      const climb = Math.max(0, Math.abs(heightOn(this.world, edge, t) - p.y) - 0.2 - 0.15 * d);
      const cost = d + 9 * climb + (!walk ? 8 : edge.kind === "road" && edge.way?.sidewalkSeparate ? 3 : 0);
      if (cost >= least) continue;
      least = cost;
      best = { edge, t, x, z, d };
    }
    return best ?? snapToGraph(g, p, "foot", 120, (e) => !e.throughHouse && ok(e));
  }

  /** Could he get off at this place of a street and be on a footway? Beside some big roads there is none, or it runs up on a wall. */
  private canGetOffAt(e: GEdge, t: number): boolean {
    if (e.foot) return true;
    const { nodes } = this.world.graph;
    const p = { x: lerp(nodes[e.a].x, nodes[e.b].x, t), y: heightOn(this.world, e, t), z: lerp(nodes[e.a].z, nodes[e.b].z, t) };
    return this.footingAt(p, (q) => !q.passage)?.edge.foot ?? false;
  }

  /** Streets at this height: not the ones under the bridge he stands on. */
  private levelWith(p: Vec3): (e: GEdge) => boolean {
    const { nodes } = this.world.graph;
    return (e) => {
      const { t } = closestOnSegment(p, nodes[e.a], nodes[e.b]);
      return Math.abs(heightOn(this.world, e, t) - p.y) < 2.5;
    };
  }

  private goalSnap(leg: Leg): Snap | null {
    const steps = leg.path.route.steps;
    const last = steps[steps.length - 1];
    if (!last) return null;
    const forwards = last.from === last.edge.a;
    const t = forwards ? last.t1 : 1 - last.t1;
    const a = this.world.graph.nodes[last.edge.a];
    const b = this.world.graph.nodes[last.edge.b];
    return { edge: last.edge, t, x: lerp(a.x, b.x, t), z: lerp(a.z, b.z, t), d: 0 };
  }

  private edgeAt(mp: MovePath, s: number): GEdge {
    const seg = mp.segmentAt(s);
    if (seg.edges.length === 1) return seg.edges[0];
    const p = mp.path.at(s);
    const g = this.world.graph;
    let best = seg.edges[0];
    let d = Infinity;
    for (const e of seg.edges) {
      const a = g.nodes[e.a];
      const b = g.nodes[e.b];
      const t = clamp(((p.x - a.x) * (b.x - a.x) + (p.z - a.z) * (b.z - a.z)) / (e.len * e.len), 0, 1);
      const q = Math.hypot(p.x - lerp(a.x, b.x, t), p.z - lerp(a.z, b.z, t));
      if (q < d) {
        d = q;
        best = e;
      }
    }
    return best;
  }

  /** Seconds, metres and climb still ahead on this leg, by its own beliefs. */
  private remaining(leg: Leg): { timeS: number; metres: number; climb: number } {
    const b = this.beliefs();
    let timeS = 0;
    let climb = 0;
    for (const seg of leg.path.segments) {
      if (seg.s1 <= this.s) continue;
      const part = seg.s1 - Math.max(seg.s0, this.s);
      const len = seg.s1 - seg.s0 || 1;
      const grade = (seg.y1 - seg.y0) / len;
      if (leg.mode === "foot") timeS += part / b.footSpeed(grade, seg.kind, seg.surface) + (seg.crossing && seg.s0 > this.s ? b.crossingWait(seg.crossing.type, seg.crossing.key) : 0);
      else timeS += part / b.modeSpeed(leg.mode, seg.edges[0]);
      climb += Math.max(0, grade) * part;
    }
    return { timeS, metres: leg.path.path.length - this.s, climb };
  }

  /** Progress of the whole trip, for the display. */
  progress(): { to: string; doneM: number; totalM: number; etaS: number; expectedS: number; elapsedS: number; modes: TravelMode[] } | null {
    if (!this.trip) return null;
    let done = 0;
    let left = 0;
    let eta = 0;
    if (this.stage?.type === "go") {
      const r = this.remaining(this.stage.leg);
      done = this.s;
      left = r.metres;
      eta = r.timeS;
    }
    for (const s of this.stages) {
      if (s.type === "go") {
        left += s.leg.path.path.length;
        eta += s.leg.expectedS;
      } else eta += s.seconds;
    }
    const total = Math.max(this.trip.metres, done + left);
    return { to: this.trip.to.name, doneM: Math.max(0, total - left), totalM: total, etaS: eta, expectedS: this.trip.expectedS, elapsedS: this.t - this.trip.startedT, modes: this.trip.modes };
  }

  streetName(): string {
    if (this.stage?.type === "go") {
      const n = this.stage.leg.path.segmentAt(this.s).name;
      if (n) return n;
    }
    let best = "";
    let d = 40;
    for (const e of this.world.graph.index.near(this.me, 30)) {
      if (!e.name) continue;
      const a = this.world.graph.nodes[e.a];
      const q = dist2(a, this.me);
      if (q < d) {
        d = q;
        best = e.name;
      }
    }
    return best;
  }

  private note(text: string) {
    this.events.push({ type: "note", t: this.t, text });
  }
  private trouble(text: string) {
    this.events.push({ type: "trouble", t: this.t, text });
  }
}

// ==================================================================== helpers without state

/** "1 minute", "12 minutes", "2 hours". */
function minutes(s: number): string {
  const n = Math.max(1, Math.round(s / 60));
  const h = Math.round(n / 60);
  return n < 100 ? `${n} minute${n === 1 ? "" : "s"}` : `${h} hours`;
}

export function describeTask(t: TaskSpec): string {
  const at = t.place.name;
  if (t.verb === "pick_up") return REFRESHMENT.test(t.item ?? "") ? `Get ${an(t.item!)} at ${at}` : `Pick up the ${t.item ?? "parcel"} at ${at}`;
  if (t.verb === "deliver") return `Deliver the ${t.item ?? "parcel"} to ${at}`;
  if (t.verb === "look") return `See ${at}`;
  if (t.verb === "call") return `Call from ${at}`;
  return `Go to ${at}`;
}

interface Sidestep {
  d: number;
  slow: number;
  /** free metres before a car */
  stop: number;
  by: Wheels | null;
  /** it does not move, so he has to go round it: where on his way it stands */
  blocked: number | null;
}

const bodyOf = (v: Vehicle, kind: Body["kind"]): Body => ({ id: v.id, kind, x: v.x, y: v.y, z: v.z, heading: v.heading, speed: v.speed, ...(v.kind === "car" ? CAR_SIZE : BIKE_SIZE) });

/** How his car and his bike answer the wheel: they ease into a new line over so many metres, and turn by so much per metre at most. */
const CAR_STEER = { ease: 2.6, bend: 0.27 };
const BIKE_STEER = { ease: 1.1, bend: 0.75 };
/** Which way a line runs, without the little kinks between its points. */
function bearing(path: Path, s: number): number {
  const a = path.at(s - 0.8);
  const b = path.at(s + 0.8);
  return dist2(a, b) > 0.2 ? headingOf(b.x - a.x, b.z - a.z) : path.at(s).heading;
}
/** Does the law let a car into this street from its end `from`? */
const mayDrive = (e: GEdge, from: number) => e.car && !e.underground && (e.carDir === 0 || (e.carDir === 1) === (e.a === from));
/** The only direction that will do: 1 is from a to b, -1 is from b to a. Null when both are as good. */
const onlyWay = (e: GEdge, ok: (from: number) => boolean): 1 | -1 | null => (ok(e.a) === ok(e.b) ? null : ok(e.a) ? 1 : -1);
/** Nobody parks closer to a corner than this: whoever turns there needs the room. */
const CORNER_M = 6.5;
/** The part of a street, as shares of its length, where a car can stand clear of the corners. Null when it is too short. */
function kerbOf(g: NavGraph, e: GEdge): [number, number] | null {
  const free = (node: number, far: number) => {
    const n = g.nodes[node];
    const others = n.edges.map((id) => g.edges[id]).filter((o) => o !== e && o.car);
    const h = headingOf(n.x - g.nodes[far].x, n.z - g.nodes[far].z);
    const straight = others.length === 1 && others.every((o) => Math.abs(angleDelta(h, headingOf(g.nodes[o.a === node ? o.b : o.a].x - n.x, g.nodes[o.a === node ? o.b : o.a].z - n.z))) < 0.5);
    return (straight ? 2.2 : CORNER_M) / e.len;
  };
  const range: [number, number] = [free(e.a, e.b), 1 - free(e.b, e.a)];
  return range[0] <= range[1] ? range : null;
}
/** Room a car needs before a corner to turn in there, at least, and the circle it drives round one. */
const TURN_IN_M = 5.5;
const CAR_CIRCLE_M = 4.2;
/** Nobody backs out of a street for longer than this, and this is how fast that goes. */
const BACK_OUT_M = 150;
const BACK_V = 1.6;
/** On a long straight bit he dares to go faster. */
const BACK_FAST_V = 2.5;
/** A car that wants to come back further than this is on its way out, not steering round something. */
const FAR_BACK_M = 5;
/** Turning the car round takes at least this long, wherever it is. */
const QUICK_TURN_S = 12;
/** A bike that points further away from his way than this is turned by hand, this fast. */
const WRONG_WAY = 0.9;
const BIKE_TURN_V = 1.7;
/** Getting off the saddle, or on again. */
const HOP_S = 0.8;
/** In his head he rolls on by steps of that length to see whether he gets past. */
const LOOK_STEP_M = 0.35;
/** For walls he looks so far ahead, and so much air he likes between them and his car. */
const WALL_LOOK_M = 9;
const WALL_AIR_M = 0.15;
/** Pushing the bike. */
const PUSH_V = 1.05;
/** So far off the street he takes it if he has to. */
const VERGE_M = 1.6;
/** How something on wheels steers: how soon it follows, how far aslant it may go, and how sharply it can turn. */
interface Wheeling {
  ease: number;
  swing: number;
  bend: number;
}
/** Where it is, seen from above and seen along the way. */
type Rolling = Vec3 & { heading: number; s: number; d: number };
/** Where the wheels of the car are: half their distance along it, and across. */
const WHEELS = { long: 1.2, wide: 0.76 };
/** A quiet street, wide enough that others can still get past. */
const canPark = (e: GEdge) => (e.kind === "road" || e.kind === "living") && e.width >= 4.2 && !e.bridge && !e.passage && !/primary|secondary/.test(e.way?.tags.highway ?? "");

const an = (noun: string) => `${/^[aeiou]/i.test(noun) ? "an" : "a"} ${noun}`;

/** "Karlova, Karlův most and Zámecké schody" */
const listed = (names: string[]) => (names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`);

const km = (m: number) => (m < 950 ? `${Math.round(m / 10) * 10} m` : `${(m / 1000).toFixed(1)} km`);
const narrowest = (...rooms: Room[]): Room => ({ left: Math.min(...rooms.map((r) => r.left)), right: Math.min(...rooms.map((r) => r.right)) });
const wider = (r: Room, by: number): Room => (by > 0 ? { left: r.left + by, right: r.right + by } : r);

const walkEffort = (r: Route) => r.lengthM * 0.006 + r.climbM * 0.3;

/** Share of the walk that is pleasant: squares, bridges, sights, car-free streets. */
function walkJoy(r: Route): number {
  let nice = 0;
  for (const s of r.steps) {
    const len = s.edge.len * (s.t1 - s.t0);
    const t = s.edge.way?.tags;
    if (s.edge.kind === "pedestrian" || s.edge.kind === "area" || s.edge.bridge || t?.tourism || t?.historic) nice += len;
    if (s.edge.bridge && (t?.historic || t?.tourism)) nice += len;
  }
  return clamp(nice / Math.max(1, r.lengthM), 0, 1);
}

function sizeOf(o: Obstacle, move: MoveId): string {
  if (move === "jump") return `${o.depth.toFixed(1)} m wide`;
  if (move === "duck") return `${(o.under ?? 1.3).toFixed(2)} m of headroom`;
  if (move === "squeeze") return `${Math.round((o.gap ?? 0.4) * 100)} cm of space`;
  if (move === "push_through") return `${Math.round(o.depth)} m deep`;
  if (move === "wade") return "wet feet";
  return `${o.height.toFixed(2)} m high`;
}

/** Where you stand to open the driver's door (left side) or to hold the bike, on its left or its right. */
function besideDoor(v: Vehicle, hand: Side = 1): Vec2 {
  const r = rightOf(v.heading);
  const side = hand * (v.kind === "car" ? BESIDE_CAR.left : 0.5);
  const fwd = v.kind === "car" ? BESIDE_CAR.ahead : 0;
  return { x: v.x - r.x * side + Math.sin(v.heading) * fwd, z: v.z - r.z * side - Math.cos(v.heading) * fwd };
}

/** The parking spot: beside the kerb at the end of the drive, not in the lane. */
function kerbSpot(w: World, ride: Route, spot: Snap): Vec3 {
  const last = ride.steps[ride.steps.length - 1];
  const a = w.graph.nodes[last.from];
  const b = w.graph.nodes[last.to];
  return { ...atTheKerb(w, spot, headingOf(b.x - a.x, b.z - a.z), last.edge.width, ride.mode), y: heightOn(w, spot.edge, spot.t) };
}

/** As far to the right of the street as the vehicle fits: mapped widths are guesses, house walls are not. */
function atTheKerb(w: World, mid: Vec2, heading: number, width: number, mode: TravelMode): Vec2 {
  const size = mode === "car" ? CAR_SIZE : BIKE_SIZE;
  const r = rightOf(heading);
  const f = forward(heading);
  for (let off = Math.max(0, width / 2 - (mode === "car" ? 1.05 : 0.5)); off > 0; off -= 0.2) {
    const side = off + size.wide + 0.15;
    if (![-1, 0, 1].some((k) => isInsideHouse(w, { x: mid.x + r.x * side + f.x * k * size.long, z: mid.z + r.z * side + f.z * k * size.long }))) return { x: mid.x + r.x * off, z: mid.z + r.z * off };
  }
  return { x: mid.x, z: mid.z };
}

export { lower };
export type { Sighting, Role };

/** The same corners, taken the way a walker does: rounded within `r` metres of each. */
function softened(pts: Vec3[], r: number): Vec3[] {
  const out: Vec3[] = [pts[0]];
  const mix = (a: Vec3, b: Vec3, t: number): Vec3 => ({ x: lerp(a.x, b.x, t), y: lerp(a.y, b.y, t), z: lerp(a.z, b.z, t) });
  for (let i = 1; i + 1 < pts.length; i++) {
    const [a, b, c] = [pts[i - 1], pts[i], pts[i + 1]];
    const before = mix(b, a, Math.min(0.5, r / Math.max(r, dist2(a, b))));
    const after = mix(b, c, Math.min(0.5, r / Math.max(r, dist2(b, c))));
    for (const t of [0, 0.25, 0.5, 0.75, 1]) out.push(mix(mix(before, b, t), mix(b, after, t), t));
  }
  out.push(pts[pts.length - 1]);
  return out.filter((p, i) => i === 0 || dist2(p, out[i - 1]) > 0.01);
}
