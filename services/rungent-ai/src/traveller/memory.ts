/**
 * What the traveller remembers, and how remembering changes what it does.
 *
 * Learning here is honest bookkeeping, not magic: every belief is a number with
 * a count behind it, it moves when experience disagrees with it, and the planner
 * and the instinct read those numbers directly. So a lesson is never just text;
 * it is the reason the next trip takes another street.
 *
 * Nothing in here comes from Google. Their terms forbid learning from their
 * data, so only the open map, the simulation and the traveller's own trips count.
 */
import { clamp } from "./geo.js";
import type { GEdge, TravelMode } from "./navgraph.js";
import type { CrossingType } from "./osm.js";
import { PLAIN_BELIEFS, type Beliefs } from "./planner.js";
import { inWords, MOVES, type MoveId } from "./moves.js";

export type PaceKind = "level" | "up" | "down" | "stairs_up" | "stairs_down" | "rough";

export interface Average {
  mean: number;
  n: number;
}

/** Logistic belief about one move: chance = 1 / (1 + e^-(bias + height*h + fatigue*f)), nearer to even while he is not `sure` of it. */
export interface SkillBelief {
  bias: number;
  height: number;
  fatigue: number;
  /** certainty per parameter: grows with evidence, so late experiences move it less */
  sure: [number, number, number];
  tries: number;
  wins: number;
  seconds: Average;
}

export interface PlaceMemory {
  /** extra seconds this spot tends to cost */
  delayS: number;
  n: number;
  /** wall-clock ms; 0 = open */
  blockedUntil: number;
  what: string;
  lastAt: number;
}

export interface PersonMemory {
  label: string;
  role: "public" | "hunter" | "agent";
  /** -1 (denounced me) … +1 (helped me) */
  trust: number;
  met: number;
  lastAt: number;
  events: string[];
}

export interface Lesson {
  id: string;
  text: string;
  /** How often experience confirmed it. */
  n: number;
  at: number;
  kind: "place" | "skill" | "pace" | "mode" | "crossing" | "person" | "reflection";
}

export interface TripRecord {
  at: number;
  from: string;
  to: string;
  modes: TravelMode[];
  metres: number;
  expectedS: number;
  actualS: number;
  problems: number;
  failures: number;
  stairs: number;
  ok: boolean;
}

export interface MemoryData {
  version: 1;
  agent: string;
  createdAt: number;
  updatedAt: number;
  pace: Partial<Record<PaceKind, Average>>;
  modes: Partial<Record<TravelMode, { ratio: Average; overheadS: Average }>>;
  crossings: Record<string, Average>;
  places: Record<string, PlaceMemory>;
  skills: Partial<Record<MoveId, SkillBelief>>;
  people: Record<string, PersonMemory>;
  lessons: Lesson[];
  trips: TripRecord[];
  /** where it left its things; the height tells the bridge from the road below it */
  parked: Record<string, { lat: number; lng: number; headingDeg: number; altM?: number }>;
  totals: { trips: number; metres: number; attempts: number; failures: number };
}

export function emptyMemory(agent = "rungent", now = Date.now()): MemoryData {
  return {
    version: 1,
    agent,
    createdAt: now,
    updatedAt: now,
    pace: {},
    modes: {},
    crossings: {},
    places: {},
    skills: {},
    people: {},
    lessons: [],
    trips: [],
    parked: {},
    totals: { trips: 0, metres: 0, attempts: 0, failures: 0 },
  };
}

const DAY = 86_400_000;
const LESSON_CAP = 120;
const TRIP_CAP = 200;
const PEOPLE_CAP = 250;
/** How sharply a beginner thinks his limit is drawn, in steps of the move's own size. */
const SHARP = 2.7;
const CROSSING_PRIOR: Record<CrossingType, number> = { signals: 20, zebra: 4, unmarked: 7 };

export const paceKind = (grade: number, kind: GEdge["kind"], surface: string): PaceKind =>
  kind === "steps" ? (grade >= 0 ? "stairs_up" : "stairs_down") : grade > 0.035 ? "up" : grade < -0.035 ? "down" : /unhewn|gravel|dirt|ground|grass|sand|compacted/.test(surface) ? "rough" : "level";

const logistic = (x: number) => 1 / (1 + Math.exp(-clamp(x, -30, 30)));

export class Memory implements Beliefs {
  data: MemoryData;
  private readonly now: () => number;
  constructor(data: MemoryData = emptyMemory(), now: () => number = Date.now) {
    this.data = data;
    this.now = now;
  }

  // ---------------------------------------------------------- what the planner asks

  footSpeed(grade: number, kind: GEdge["kind"], surface: string): number {
    const learned = this.data.pace[paceKind(grade, kind, surface)];
    return PLAIN_BELIEFS.footSpeed(grade, kind, surface) * (learned?.mean ?? 1);
  }

  modeSpeed(mode: TravelMode, edge: GEdge): number {
    return PLAIN_BELIEFS.modeSpeed(mode, edge) * (this.data.modes[mode]?.ratio.mean ?? 1);
  }

  crossingWait(type: CrossingType, key: string): number {
    const here = this.data.crossings[key];
    const general = this.data.crossings[type];
    const base = general && general.n >= 3 ? general.mean : CROSSING_PRIOR[type];
    // One bad wait at a spot is a hint, not a fact: blend it in by how often it happened.
    return here ? (here.mean * here.n + base * 2) / (here.n + 2) : base;
  }

  placePenalty(key: string): number {
    const p = this.data.places[key];
    if (!p || p.delayS <= 0) return 0;
    const age = (this.now() - p.lastAt) / DAY;
    return p.delayS * (p.n / (p.n + 1)) * 0.5 ** (age / 14);
  }

  isBlocked(key: string): boolean {
    return (this.data.places[key]?.blockedUntil ?? 0) > this.now();
  }

  // ---------------------------------------------------------- what the instinct asks

  /** Believed chance of managing a move at this difficulty. */
  chance(move: MoveId, difficulty: number, fatigue = 0): number {
    const s = this.skill(move);
    // What he knows about his limit is a guess too: as long as he is unsure of it, no answer is certain.
    const steps = (difficulty - MOVES[move].assumedLimit) / MOVES[move].assumedSlope;
    const unsure = 1 / s.sure[0] + steps ** 2 / s.sure[1];
    return logistic((s.bias + s.height * difficulty + s.fatigue * fatigue) / Math.sqrt(1 + (Math.PI * unsure) / 8));
  }

  /** Believed seconds, including what a failed try costs. */
  moveSeconds(move: MoveId, difficulty: number, lengthM: number): number {
    const seen = this.data.skills[move]?.seconds;
    const guess = MOVES[move].seconds(difficulty, lengthM) * 0.8; // beginners underestimate
    return seen && seen.n >= 2 ? (seen.mean * seen.n + guess * 2) / (seen.n + 2) : guess;
  }

  /** Extra seconds a way of travelling costs besides moving: parking, unlocking, walking around. */
  modeOverhead(mode: TravelMode): number {
    return this.data.modes[mode]?.overheadS.mean ?? (mode === "car" ? 25 : mode === "bike" ? 12 : 0);
  }

  skill(move: MoveId): SkillBelief {
    const known = this.data.skills[move];
    if (known) return known;
    const m = MOVES[move];
    // A beginner knows that there is a limit, and hardly where it is.
    return {
      bias: (SHARP * m.assumedLimit) / m.assumedSlope,
      height: -SHARP / m.assumedSlope,
      fatigue: 0,
      sure: [0.07, 5, 0.3],
      tries: 0,
      wins: 0,
      seconds: { mean: 0, n: 0 },
    };
  }

  /** Difficulty at which it now believes it would fail half the time. */
  believedLimit(move: MoveId): number {
    const s = this.skill(move);
    return s.height < -1e-6 ? -s.bias / s.height : MOVES[move].assumedLimit;
  }

  // ---------------------------------------------------------- learning

  /** One attempt at something, `again` = how often it has just failed right here. A Bayesian step on the logistic belief. */
  learnMove(move: MoveId, difficulty: number, fatigue: number, worked: boolean, seconds: number, again = 0): Lesson | null {
    const before = this.believedLimit(move);
    const s = structuredClone(this.skill(move)) as SkillBelief;
    // Counted from what a beginner assumes, in steps of its own size: so a gap of 30 cm teaches as well as a wall of two metres.
    const { assumedLimit: from, assumedSlope: step } = MOVES[move];
    const x = [1, (difficulty - from) / step, fatigue];
    const belief = [s.bias + s.height * from, s.height * step, s.fatigue];
    // Trying the same thing over and over tells him less and less.
    const news = 0.6 ** again;
    const thought = belief[0] + belief[1] * x[1] + belief[2] * fatigue;
    // The less sure he was about something like this, the further one experience moves him: as far as it takes to explain it.
    const unsure = x.reduce((sum, v, i) => sum + (v * v) / s.sure[i], 0);
    let [low, high] = [-news, news];
    for (let i = 0; i < 30; i++) {
      const push = (low + high) / 2;
      if (push < news * ((worked ? 1 : 0) - logistic(thought + unsure * push))) low = push;
      else high = push;
    }
    const p = logistic(thought + unsure * low);
    for (let i = 0; i < 3; i++) {
      belief[i] += (low * x[i]) / s.sure[i];
      s.sure[i] += news * p * (1 - p) * x[i] * x[i];
    }
    // Higher never gets easier, and tiredness never helps.
    s.height = Math.min(belief[1], -0.8) / step;
    s.bias = belief[0] - s.height * from;
    s.fatigue = Math.min(belief[2], 0);
    s.tries++;
    if (worked) s.wins++;
    bump(s.seconds, seconds, 12);
    this.data.skills[move] = s;
    // Having climbed two metres says little about three: trust grows only a little past what was done.
    const reach = Math.max(before, difficulty + 1.5 * step);
    if (worked && this.believedLimit(move) > reach) s.bias = -reach * s.height;
    this.data.totals.attempts++;
    if (!worked) this.data.totals.failures++;
    const after = this.believedLimit(move);
    if (worked && Math.abs(after - before) < 0.12) return null;
    const now = inWords(move, difficulty);
    const limit = (d: number) => inWords(move, d).size;
    return this.lesson({
      id: `skill:${move}`,
      kind: "skill",
      text: worked
        ? `I can ${now.doing} ${now.size}. I now trust myself ${now.further} about ${limit(after)}.`
        : `I could not ${now.doing} ${now.size}. ${limit(after) === limit(before) ? `My limit is still about ${limit(after)}.` : `My limit is nearer ${limit(after)}, not ${limit(before)}.`}`,
    });
  }

  /** Real speed on a stretch against what was expected. */
  learnPace(kind: PaceKind, actual: number, textbook: number) {
    if (!(actual > 0.05) || !(textbook > 0.05)) return;
    const a = (this.data.pace[kind] ??= { mean: 1, n: 0 });
    bump(a, clamp(actual / textbook, 0.3, 2.2), 25, 3);
  }

  learnCrossing(type: CrossingType, key: string, waitedS: number) {
    bump((this.data.crossings[type] ??= { mean: CROSSING_PRIOR[type], n: 0 }), waitedS, 40);
    const here = (this.data.crossings[key] ??= { mean: waitedS, n: 0 });
    bump(here, waitedS, 8);
    if (here.n >= 2 && here.mean > 35) this.lesson({ id: `crossing:${key}`, kind: "crossing", text: `This crossing keeps me waiting about ${Math.round(here.mean)} s. I will count that in.` });
  }

  /** `overheadS`: what getting in and out took this time, or null when he sat in it already. */
  learnMode(mode: TravelMode, expectedS: number, actualS: number, overheadS: number | null) {
    const m = (this.data.modes[mode] ??= { ratio: { mean: 1, n: 0 }, overheadS: { mean: this.modeOverhead(mode), n: 0 } });
    if (expectedS > 20) bump(m.ratio, clamp((m.ratio.mean * expectedS) / actualS, 0.3, 2), 10, 2);
    if (overheadS !== null) bump(m.overheadS, overheadS, 8, 2);
  }

  /** Something at this spot cost time, or shut the way completely. */
  learnPlace(key: string, delayS: number, what: string, opts: { blockedForMs?: number; where?: string } = {}): Lesson {
    const p = (this.data.places[key] ??= { delayS: 0, n: 0, blockedUntil: 0, what, lastAt: 0 });
    p.delayS = (p.delayS * p.n + delayS) / (p.n + 1);
    p.n++;
    p.what = what;
    p.lastAt = this.now();
    if (opts.blockedForMs) p.blockedUntil = this.now() + opts.blockedForMs;
    const where = opts.where ? ` at ${opts.where}` : "";
    return this.lesson({
      id: `place:${key}`,
      kind: "place",
      text: opts.blockedForMs ? `The way${where} is closed: ${what}. I will go another way for now.` : `${cap(what)}${where} cost me about ${Math.round(delayS)} s. I will allow for it.`,
    });
  }

  /** It went through without trouble: old warnings about the spot fade. */
  clearPlace(key: string) {
    const p = this.data.places[key];
    if (!p) return;
    p.delayS *= 0.5;
    p.blockedUntil = 0;
    p.lastAt = this.now();
    if (p.delayS < 2) delete this.data.places[key];
  }

  /** What shut the way is gone, here or everywhere. That it was trouble once is still worth remembering. */
  reopen(key?: string) {
    for (const p of key === undefined ? Object.values(this.data.places) : [this.data.places[key]]) if (p) p.blockedUntil = 0;
  }

  /** Forget where it has been and whom it met. What its body learned stays. */
  forgetPlacesAndPeople() {
    const d = this.data;
    d.places = {};
    d.people = {};
    d.parked = {};
    d.trips = [];
    d.crossings = Object.fromEntries(Object.entries(d.crossings).filter(([k]) => k in CROSSING_PRIOR));
    d.lessons = d.lessons.filter((l) => l.kind === "skill" || l.kind === "pace" || l.kind === "mode");
  }

  person(id: string): PersonMemory | undefined {
    return this.data.people[id];
  }

  meet(id: string, label: string, role: PersonMemory["role"], trustDelta: number, event?: string): PersonMemory {
    const p = (this.data.people[id] ??= { label, role, trust: 0, met: 0, lastAt: 0, events: [] });
    p.label = label;
    p.role = role;
    p.trust = clamp(p.trust + trustDelta, -1, 1);
    p.met++;
    p.lastAt = this.now();
    if (event) p.events = [...p.events.slice(-7), event];
    const all = Object.entries(this.data.people);
    if (all.length > PEOPLE_CAP) this.data.people = Object.fromEntries(all.sort((a, b) => b[1].lastAt - a[1].lastAt).slice(0, PEOPLE_CAP * 0.8));
    return p;
  }

  lesson(l: Omit<Lesson, "n" | "at">): Lesson {
    const old = this.data.lessons.find((x) => x.id === l.id);
    const next: Lesson = { ...l, n: (old?.n ?? 0) + 1, at: this.now() };
    this.data.lessons = [next, ...this.data.lessons.filter((x) => x.id !== l.id)].slice(0, LESSON_CAP);
    return next;
  }

  finishTrip(t: Omit<TripRecord, "at">) {
    this.data.trips = [...this.data.trips, { ...t, at: this.now() }].slice(-TRIP_CAP);
    this.data.totals.trips++;
    this.data.totals.metres += t.metres;
    this.data.updatedAt = this.now();
  }

  /** What another agent can be told: places and closures, never people. */
  shareable(limit = 20): Record<string, PlaceMemory> {
    const live = Object.entries(this.data.places).filter(([, p]) => p.blockedUntil > this.now() || p.delayS > 15);
    return Object.fromEntries(live.sort((a, b) => b[1].lastAt - a[1].lastAt).slice(0, limit));
  }

  /** Take over what another traveller learned about places, trusting it half as much as its own eyes. */
  absorb(places: Record<string, PlaceMemory>, from: string): number {
    let taken = 0;
    for (const [k, p] of Object.entries(places)) {
      const mine = this.data.places[k];
      if (mine && mine.lastAt >= p.lastAt) continue;
      this.data.places[k] = { ...p, delayS: p.delayS * 0.5, n: 1, what: `${p.what} (told by ${from})` };
      taken++;
    }
    return taken;
  }
}

/**
 * Running average that keeps adapting: old evidence never counts for more than `cap` samples.
 * What it believed before counts like `prior` samples, so one odd day does not overturn it.
 */
function bump(a: Average, v: number, cap: number, prior = 0) {
  a.n = Math.min(a.n + 1, 9999);
  a.mean += (v - a.mean) / Math.min(a.n + prior, cap);
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
