/**
 * Practice: the traveller stands in front of one thing in his way after the other,
 * in real streets where the way round is long. He tries moves he is not sure about
 * and remembers how they went. In between he takes long walks, which teach him how
 * fast he is. Then an exam shows whether it helped: streets he has not practised in,
 * faced by a newcomer, by him after more and more practice, and by somebody who
 * knows this body exactly. That last one is as good as anybody can get by learning.
 *
 *   npx tsx src/traveller/practice.ts                                   a short lesson and exam
 *   npx tsx src/traveller/practice.ts --exercises 1000 --exam 200 --save
 *
 *   --exercises N    things to practise at (default 100)
 *   --exam N         things in the way in the exam (default 40)
 *   --away lat,lng   take the exam in another city that has been prepared
 *   --save           keep what he learned as the starting memory of every new traveller
 *   --decisions F    also write every choice and how it turned out to F, one per line
 *
 * Everything he learns from is the open map and this simulation. The body he
 * practises with is made up (`trueLimit` in moves.ts), so his skills say how that
 * body does, not how a person of flesh and blood would.
 */
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { angleDelta, dist2, emptyMemory, forward, headingOf, makeRng, Memory, MOVES, OBSTACLES, PLAIN_BELIEFS, planRoute, QUIET, sideRoom, snapToGraph, Traveller, trueChance, usable, type Decision, type GEdge, type LatLng, type MemoryData, type MoveId, type Obstacle, type ObstacleKind, type Style, type Vec2, type World } from "@rundown/rungent-ai/traveller";
import { areaFor, DATA_DIR } from "./area.js";

const PRACTICE_TOWN: LatLng[] = [{ lat: 50.0875, lng: 14.4213 }, { lat: 50.0897, lng: 14.3985 }];
const KINDS: ObstacleKind[] = ["low_wall", "high_wall", "chain", "locked_gate", "roadworks", "scaffold", "crowd", "van", "puddle"];
const STYLES: Style[] = ["stroll", "courier", "tourist"];
const STEP_S = 0.1;
/** Whoever is not there by then has not made it. */
const LONGEST_S = 900;
/** The way round has to cost him this much before a thing in the way is a question. */
const WORTH_A_TRY_S = 40;
/** So far before and behind it an exercise starts and ends, metres. */
const RUN_UP = 25;
/** One long walk after so many exercises. */
const WALK_EVERY = 10;

export interface Trip {
  from: LatLng;
  to: LatLng;
  style: Style;
  seed: number;
  /** What stands in the way, the same for whoever takes this trip. */
  obstacles: Obstacle[];
}

export interface Outcome {
  arrived: boolean;
  seconds: number;
  /** How wrong his own estimate at the start was, as a share of the real time. */
  misjudged: number;
  failures: number;
  tries: number;
  decisions: Decision[];
}

const headingTo = (a: Vec2, b: Vec2) => headingOf(b.x - a.x, b.z - a.z);
const mean = (l: number[]) => l.reduce((a, b) => a + b, 0) / Math.max(1, l.length);
const mission = (t: Trip) => ({ title: "Practice", goal: "Get there", style: t.style, by: "foot" as const, tasks: [{ verb: "go" as const, place: { name: "the goal", at: t.to } }] });

/** Does it close the street from house to house? What stands on a square is no lesson: everybody walks past it. */
const closes = (w: World, o: Pick<Obstacle, "x" | "z" | "heading" | "width">) => ([1, -1] as const).every((side) => sideRoom(w, o, o.heading, side, o.width / 2 + 0.9) < o.width / 2 + 0.9);

/** Extra seconds for the way through other streets when this one is closed. */
function wayRoundS(w: World, key: string, from: Vec2, to: Vec2): number {
  const here = snapToGraph(w.graph, from, "foot");
  const there = snapToGraph(w.graph, to, "foot");
  const open = here && there && planRoute(w.graph, here, there);
  if (!open) return 0;
  const round = planRoute(w.graph, here, there, { beliefs: { ...PLAIN_BELIEFS, isBlocked: (k) => k === key } });
  return (round ? round.timeS : Infinity) - open.timeS;
}

/** A walk of a few hundred metres with nothing in the way, or null when these two corners do not suit. */
function makeWalk(world: World, seed: number): Trip | null {
  const rand = makeRng(seed);
  const pick = <T>(l: readonly T[]) => l[Math.floor(rand() * l.length)];
  const { nodes, main } = world.graph;
  const [a, b] = [pick(nodes), pick(nodes)];
  const apart = dist2(a, b);
  if (!main.foot[a.id] || !main.foot[b.id] || apart < 120 || apart > 350) return null;
  const { frame } = world.map;
  return { from: frame.toLatLng(a), to: frame.toLatLng(b), style: pick(STYLES), seed, obstacles: [] };
}

/** Straight on from the end of a street for so many metres, as far as streets go. */
function straightOn(w: World, e: GEdge, node: number, metres: number): Vec2 {
  const { nodes, edges } = w.graph;
  let heading = headingTo(nodes[e.a === node ? e.b : e.a], nodes[node]);
  const been = new Set([e.id]);
  for (;;) {
    const at = nodes[node];
    let on: { e: GEdge; to: number; heading: number; bend: number } | null = null;
    for (const id of at.edges) {
      const next = edges[id];
      if (been.has(id) || !usable(next, "foot")) continue;
      const to = next.a === node ? next.b : next.a;
      const h = headingTo(at, nodes[to]);
      const bend = Math.abs(angleDelta(heading, h));
      if (bend < 1.2 && (!on || bend < on.bend)) on = { e: next, to, heading: h, bend };
    }
    if (!on) return at;
    if (on.e.len >= metres) {
      const f = forward(on.heading);
      return { x: at.x + f.x * metres, z: at.z + f.z * metres };
    }
    metres -= on.e.len;
    been.add(on.e.id);
    node = on.to;
    heading = on.heading;
  }
}

/** Something right across a street where the way round is long, from a little before it to a little behind it. */
function makeExercise(world: World, seed: number, kind: ObstacleKind): Trip | null {
  const rand = makeRng(seed);
  const pick = <T>(l: readonly T[]) => l[Math.floor(rand() * l.length)];
  const { nodes, main } = world.graph;
  const e = pick(world.graph.edges);
  if (!usable(e, "foot") || !main.foot[e.a] || !main.foot[e.b] || e.kind === "crossing" || e.passage || e.len < 5) return null;
  const [a, b] = rand() < 0.5 ? [e.a, e.b] : [e.b, e.a];
  const middle = { x: (nodes[a].x + nodes[b].x) / 2, y: (nodes[a].y + nodes[b].y) / 2, z: (nodes[a].z + nodes[b].z) / 2 };
  // A quick look first, before anybody is sent there.
  if (!closes(world, { ...middle, heading: headingTo(nodes[a], nodes[b]), width: 7 })) return null;
  const run = Math.max(6, RUN_UP - e.len / 2);
  const [from, to] = [straightOn(world, e, a, run), straightOn(world, e, b, run)];
  if (wayRoundS(world, e.key, from, to) < WORTH_A_TRY_S) return null;
  const { frame } = world.map;
  const trip: Trip = { from: frame.toLatLng(from), to: frame.toLatLng(to), style: pick(STYLES), seed, obstacles: [] };
  const scout = new Traveller(world, { seed, life: QUIET, memory: new Memory() });
  if (!scout.placeAt(trip.from)) return null;
  scout.startMission(mission(trip));
  while (scout.t < 20 && !scout.leg) scout.step(STEP_S);
  if (scout.leg?.mode !== "foot") return null;
  const here = scout.leg.path.path.project(middle);
  const o = here.d < 4 ? scout.dropObstacle(kind, Math.max(0, here.s - scout.leg.s)) : null;
  return o && closes(world, o) && wayRoundS(world, o.edgeKey, from, to) >= WORTH_A_TRY_S ? { ...trip, obstacles: [o] } : null;
}

function collect(make: (seed: number, nth: number) => Trip | null, count: number, seed: number): Trip[] {
  const out: Trip[] = [];
  for (let s = seed; out.length < count && s < seed + count * 1000; s++) {
    const t = make(s, out.length);
    if (t) out.push(t);
  }
  return out;
}

export const makeWalks = (world: World, count: number, seed: number) => collect((s) => makeWalk(world, s), count, seed);

/** Every kind of thing equally often. `possible`: only those that somebody who knows his body gets through or round. */
export const makeExercises = (world: World, count: number, seed: number, possible = false) =>
  collect((s, nth) => {
    const t = makeExercise(world, s, KINDS[nth % KINDS.length]);
    return t && (!possible || takeTrip(world, t, new Memory(knowsHimself())).arrived) ? t : null;
  }, count, seed);

/** Take it, with this memory. What happens on the way is learned into that memory. */
export function takeTrip(world: World, trip: Trip, memory: Memory, explore = 0): Outcome {
  const before = { ...memory.data.totals };
  const tr = new Traveller(world, { seed: trip.seed, life: QUIET, memory, explore });
  tr.placeAt(trip.from);
  tr.obstacles.push(...trip.obstacles.map((o) => ({ ...o })));
  tr.startMission(mission(trip));
  let expected = 0;
  while (tr.t < LONGEST_S && tr.mission?.state === "running") {
    tr.step(STEP_S);
    for (const e of tr.drainEvents()) if (e.type === "arrived") expected = e.expectedS;
  }
  const { totals } = memory.data;
  return { arrived: tr.mission?.state === "done", seconds: tr.t, misjudged: expected ? Math.abs(tr.t - expected) / tr.t : 1, failures: totals.failures - before.failures, tries: totals.attempts - before.attempts, decisions: tr.decisions };
}

/** Somebody whose beliefs about his body are the truth. Whatever else he knows comes from `rest`. */
export function knowsHimself(rest: Partial<MemoryData> = {}): MemoryData {
  const skills: MemoryData["skills"] = {};
  for (const m of Object.values(MOVES))
    skills[m.id] = { bias: m.trueLimit / m.trueSlope, height: -1 / m.trueSlope, fatigue: (-0.14 * m.trueLimit) / m.trueSlope, sure: [1e9, 1e9, 1e9], tries: 1, wins: 1, seconds: rest.skills?.[m.id]?.seconds ?? { mean: 0, n: 0 } };
  return { ...emptyMemory(), ...rest, skills };
}

/** How far his own guess "I can do this" is from the truth, on average, over everything that can stand in the way (0..1). */
export function selfError(knows: MemoryData): number {
  const rand = makeRng(77);
  const m = new Memory(structuredClone(knows));
  const off: number[] = [];
  for (const kind of KINDS)
    for (let i = 0; i < 60; i++) {
      const o = OBSTACLES[kind].make(rand) as unknown as Obstacle;
      const tired = rand() * 0.6;
      for (const { move, difficulty } of OBSTACLES[kind].moves(o)) off.push(Math.abs(m.chance(move, difficulty, tired) - trueChance(move, difficulty, tired)));
    }
  return mean(off);
}

export interface Marks {
  arrived: number;
  /** From before the thing to behind it, on average. */
  seconds: number;
  /** Per thing in the way. */
  tries: number;
  failures: number;
  /** See `selfError`. */
  selfError: number;
  /** On long walks, as a share of the real time. */
  misjudged: number;
}

/** Everything starts from the same memory, so nothing in the exam helps with the next question. */
export function exam(world: World, exercises: Trip[], walks: Trip[], knows: MemoryData): Marks {
  const all = exercises.map((t) => takeTrip(world, t, new Memory(structuredClone(knows))));
  const long = walks.map((t) => takeTrip(world, t, new Memory(structuredClone(knows))));
  return { arrived: mean(all.map((o) => +o.arrived)), seconds: mean(all.map((o) => o.seconds)), tries: mean(all.map((o) => o.tries)), failures: mean(all.map((o) => o.failures)), selfError: selfError(knows), misjudged: mean(long.map((o) => o.misjudged)) };
}

/** What practice leaves behind for any city: what the body can do and how fast it goes, no places and no people. */
export function skillsOnly(d: MemoryData): Partial<MemoryData> {
  const m = new Memory(structuredClone(d));
  m.forgetPlacesAndPeople();
  const { skills, pace, modes, crossings, lessons } = m.data;
  return { skills, pace, modes, crossings, lessons };
}

async function main() {
  const arg = (name: string) => (process.argv.includes(`--${name}`) ? (process.argv[process.argv.indexOf(`--${name}`) + 1] ?? "") : undefined);
  const count = Math.max(1, Number(arg("exercises") ?? 100) || 100);
  const papers = Math.max(1, Number(arg("exam") ?? 40) || 40);
  const away = arg("away")?.split(",").map(Number);
  const log = arg("decisions");

  const { world, credits } = await areaFor(PRACTICE_TOWN, () => {}, 100);
  const strange = away?.length === 2 ? (await areaFor([{ lat: away[0], lng: away[1] }], (t) => console.log(t), 100)).world : world;
  // Practice and exam draw from different numbers, so no question of the exam was ever practised.
  const lessons = makeExercises(world, count, 1);
  const walks = makeWalks(world, Math.ceil(count / WALK_EVERY), 2_000_000);
  const test = makeExercises(strange, papers, 5_000_000, true);
  const longWalks = makeWalks(strange, Math.ceil(papers / 6), 7_000_000);
  console.log(`${lessons.length} exercises and ${walks.length} long walks to practise. Exam${away ? " in another city" : ""}: ${test.length} things in the way that can be dealt with, and ${longWalks.length} long walks.\n`);

  const memory = new Memory(emptyMemory());
  const say = (who: string, m: Marks) =>
    console.log(`${who.padEnd(24)} ${String(Math.round(m.seconds)).padStart(4)} s per thing in the way, ${String(Math.round((m.failures / Math.max(1e-9, m.tries)) * 100)).padStart(3)} % of his tries fail (${(m.tries * 10).toFixed(1)} tries at 10 things), gets there ${String(Math.round(m.arrived * 100)).padStart(3)} %, is wrong about himself by ${(m.selfError * 100).toFixed(1).padStart(4)} points and about the time of a walk by ${(m.misjudged * 100).toFixed(1).padStart(4)} %`);
  const curve: Array<Marks & { practised: number }> = [];
  const mark = (practised: number) => {
    const m = exam(strange, test, longWalks, { ...emptyMemory(), ...skillsOnly(memory.data) });
    curve.push({ practised, ...m });
    say(practised ? `after ${practised} exercises` : "newcomer", m);
  };
  mark(0);
  const checks = new Set([10, 30, 100, 300, 1000, lessons.length].filter((n) => n <= lessons.length));
  const rows: string[] = [];
  const practise = (trip: Trip) => {
    const o = takeTrip(world, trip, memory, 0.3);
    // What stood in the street in one lesson is not there in the next.
    memory.forgetPlacesAndPeople();
    if (log) for (const d of o.decisions) if (d.outcome) rows.push(JSON.stringify({ situation: d.situation, kind: d.kind, options: d.options, chosen: d.chosen, by: d.by, outcome: d.outcome, trip: trip.seed }));
  };
  for (const [i, trip] of lessons.entries()) {
    practise(trip);
    if (i % WALK_EVERY === 0 && walks[i / WALK_EVERY]) practise(walks[i / WALK_EVERY]);
    if (checks.has(i + 1)) mark(i + 1);
  }
  const best = exam(strange, test, longWalks, knowsHimself(skillsOnly(memory.data)));
  say("knows himself exactly", best);

  console.log("\nWhat he believes his limits are (new → practised, and how it really is):");
  const fresh = new Memory();
  for (const id of Object.keys(MOVES) as MoveId[]) {
    const s = memory.data.skills[id];
    if (s) console.log(`  ${MOVES[id].label.padEnd(30)} ${fresh.believedLimit(id).toFixed(2)} → ${memory.believedLimit(id).toFixed(2)} m, really ${MOVES[id].trueLimit.toFixed(2)} m (${s.wins} of ${s.tries} worked)`);
  }

  await fs.mkdir(DATA_DIR, { recursive: true });
  await fs.writeFile(path.join(DATA_DIR, "practice.json"), JSON.stringify({ practised: lessons.length, exam: test.length, curve, best }, null, 1));
  if (log) {
    await fs.writeFile(log, rows.map((r) => `${r}\n`).join(""));
    console.log(`${rows.length} choices written to ${log}`);
  }
  if (process.argv.includes("--save")) {
    const file = path.join(path.dirname(fileURLToPath(import.meta.url)), "trained.json");
    const about = { what: "Skills the traveller got from practice in simulation. No places, no people.", exercises: lessons.length, map: credits[0], curve, best };
    await fs.writeFile(file, `${JSON.stringify({ about, ...skillsOnly(memory.data) }, null, 1)}\n`);
    console.log(`Saved as ${file}`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
