import { describe, it, expect } from "vitest";
import { Frame, makeRng, type Vec2 } from "../src/traveller/geo";
import type { Person, Role, StreetLife } from "../src/traveller/life";
import { emptyMemory, Memory } from "../src/traveller/memory";
import { doing, checkAnswer, instinct, TEMPERAMENTS, withRetries, type Option, type Question, type Temperament } from "../src/traveller/mind";
import { covered, inWords, MOVES, OBSTACLES, thereIs, trueChance, type MoveId, type Obstacle, type ObstacleKind } from "../src/traveller/moves";
import { snapToGraph } from "../src/traveller/navgraph";
import type { OsmElement } from "../src/traveller/osm";
import { Perception } from "../src/traveller/perception";
import { crossingKey, nameRoutes, unlike, overlap, PLAIN_BELIEFS, planAlternatives, planRoute, type Beliefs, type PlanOptions, type Route } from "../src/traveller/planner";
import { buildWorld, type World } from "../src/traveller/world";

type Tags = Record<string, string>;
const DAY = 86_400_000;
const ALL_MOVES = Object.keys(MOVES) as MoveId[];

/** A little town the way the map server sends it. Corners in metres (x east, z south), streets as lists of corners. */
function town(corners: Record<string, [x: number, z: number, tags?: Tags]>, streets: Array<[corners: string, tags: Tags]>, heightAt: (p: Vec2) => number = () => 200): World {
  const origin = { lat: 50.087, lng: 14.42 };
  const frame = new Frame(origin);
  const names = Object.keys(corners);
  const elements: OsmElement[] = names.map((name, i) => {
    const [x, z, tags] = corners[name];
    const { lat, lng } = frame.toLatLng({ x, z });
    return { type: "node", id: i + 1, lat, lon: lng, tags };
  });
  streets.forEach(([via, tags], i) => elements.push({ type: "way", id: 100 + i, nodes: via.split(" ").map((c) => names.indexOf(c) + 1), tags }));
  return buildWorld({ elements }, origin, (p) => heightAt(frame.toLocal(p)), "made up", { precise: true });
}

const path = (name: string, more: Tags = {}): Tags => ({ highway: "footway", name, ...more });
const road = (name: string, more: Tags = {}): Tags => ({ highway: "residential", name, ...more });

const HOME = { x: -30, z: 0 };
const GOAL = { x: 150, z: 0 };

/** Two ways from home to the goal: 120 m straight on, or out to one side and back. */
function fork(straight: Tags, round: Tags, { out = 50, middle, heightAt }: { out?: number; middle?: Tags; heightAt?: (p: Vec2) => number } = {}): World {
  return town(
    { home: [HOME.x, HOME.z], west: [0, 0], middle: [60, 0, middle], east: [120, 0], goal: [GOAL.x, GOAL.z], side: [60, out] },
    [["home west", road("Home Lane")], ["west middle east", straight], ["west side east", round], ["east goal", road("Goal Lane")]],
    heightAt
  );
}

function plan(w: World, opts: PlanOptions = {}, from: Vec2 = HOME, to: Vec2 = GOAL): Route | null {
  const spot = (p: Vec2) => snapToGraph(w.graph, p, opts.mode ?? "foot")!;
  return planRoute(w.graph, spot(from), spot(to), opts);
}

/** What he walks along between Home Lane and Goal Lane. */
const between = (r: Route | null) => r?.streets.map((s) => s.name).filter((n) => n !== "Home Lane" && n !== "Goal Lane") ?? null;

const nameOf = (w: World, key: string) => w.graph.edges[w.graph.byKey.get(key)!].name;
/** The same walker, but these streets are closed to him. */
const closed = (w: World, names: string[], beliefs: Beliefs = PLAIN_BELIEFS): Beliefs => ({ ...beliefs, isBlocked: (key) => names.includes(nameOf(w, key) ?? "") });

const fresh = (now: () => number = () => 0) => new Memory(emptyMemory("test", 0), now);

describe("finding a way", () => {
  /** In the middle of the straight way, with level ground all around. */
  const hill = (p: Vec2) => 200 + 16 * Math.max(0, 1 - Math.hypot(p.x - 60, p.z) / 50);

  it("takes the shorter of two level streets, in one unbroken walk", () => {
    const r = plan(fork(path("Short Street"), path("Long Street")))!;
    expect(between(r)).toEqual(["Short Street"]);
    expect(r.lengthM).toBeCloseTo(180, 0);
    expect(r.steps.slice(1).every((s, i) => s.from === r.steps[i].to)).toBe(true);
    expect(r.start).toMatchObject({ x: expect.closeTo(HOME.x, 1), z: expect.closeTo(HOME.z, 1) });
    expect(r.end).toMatchObject({ x: expect.closeTo(GOAL.x, 1), z: expect.closeTo(GOAL.z, 1) });
  });

  it.each([
    ["a hill", path("Straight Up")],
    ["long stairs", { highway: "steps", name: "Straight Up" }],
  ])("goes round %s when that is quicker, unless he is a strong climber", (_what, straight) => {
    const w = fork(straight, path("Level Street"), { out: 60, heightAt: hill });
    const climber: Beliefs = { ...PLAIN_BELIEFS, footSpeed: (grade, kind, surface) => PLAIN_BELIEFS.footSpeed(grade, kind, surface) * (kind === "steps" || Math.abs(grade) > 0.1 ? 2.2 : 1) };
    for (const [beliefs, best, other] of [[PLAIN_BELIEFS, "Level Street", "Straight Up"], [climber, "Straight Up", "Level Street"]] as const) {
      const r = plan(w, { beliefs })!;
      expect(between(r)).toEqual([best]);
      expect(r.timeS).toBeLessThan(plan(w, { beliefs: closed(w, [best], beliefs) })!.timeS);
      expect(between(plan(w, { beliefs: closed(w, [best], beliefs) }))).toEqual([other]);
    }
  });

  it("keeps off stairs when asked for the easy way, even where they are quicker", () => {
    const w = fork({ highway: "steps", name: "Quick Stairs" }, path("Level Street"), { out: 170, heightAt: hill });
    expect(between(plan(w))).toEqual(["Quick Stairs"]);
    expect(between(plan(w, { style: "easy" }))).toEqual(["Level Street"]);
  });

  it("does not use a closed street, and finds no way when everything is closed", () => {
    const w = fork(path("Short Street"), path("Long Street"));
    expect(between(plan(w, { beliefs: closed(w, ["Short Street"]) }))).toEqual(["Long Street"]);
    expect(plan(w, { beliefs: closed(w, ["Short Street", "Long Street"]) })).toBeNull();
  });

  it("goes round a private garden gate but through an open one", () => {
    const way = (middle: Tags) => between(plan(fork(path("Garden Path"), path("Long Street"), { middle })));
    expect(way({ barrier: "gate", access: "private" })).toEqual(["Long Street"]);
    expect(way({ barrier: "gate" })).toEqual(["Garden Path"]);
  });

  it("obeys one-way streets in a car but not on foot", () => {
    const w = fork(road("One Way Street", { oneway: "yes" }), road("Back Street"));
    expect(between(plan(w, { mode: "car" }))).toEqual(["One Way Street"]);
    expect(between(plan(w, { mode: "car" }, GOAL, HOME))).toEqual(["Back Street"]);
    expect(between(plan(w, {}, GOAL, HOME))).toEqual(["One Way Street"]);
  });

  it("drives round the block after passing the door, where a walker just turns round", () => {
    const w = fork(road("One Way Street", { oneway: "yes" }), road("Back Street"));
    const past = { x: 65, z: 0 };
    const door = { x: 62, z: 0 };
    expect(plan(w, {}, past, door)!.lengthM).toBeCloseTo(3, 1);
    // The corner into Back Street is too sharp for one go. So is every other way, and then he takes it in three.
    expect(plan(w, { mode: "car" }, past, door)).toBeNull();
    expect(between(plan(w, { mode: "car", mayTurn: true }, past, door))).toContain("Back Street");
  });

  describe("at a crossing", () => {
    const withCrossing = (crossing: string, kerbToKerb = "kerb1 kerb2") =>
      town(
        { home: [-30, 0], west: [0, 0], kerb1: [54, 0], island: [60, 0], kerb2: [66, 0], east: [120, 0], goal: [150, 0], side: [60, 30] },
        [["home west", road("Home Lane")], ["west kerb1", path("Busy Street")], [kerbToKerb, { highway: "footway", footway: "crossing", crossing }], ["kerb2 east", path("Busy Street")], ["west side east", path("Quiet Street")], ["east goal", road("Goal Lane")]]
      );
    const straightOver = (w: World) => plan(w, { beliefs: closed(w, ["Quiet Street"]) })!;

    it("goes a little further to avoid traffic lights, but not to avoid a zebra crossing", () => {
      expect(between(plan(withCrossing("traffic_signals")))).toEqual(["Quiet Street"]);
      expect(between(plan(withCrossing("zebra")))).toEqual(["Busy Street"]);
    });

    it("expects to arrive later when there is a light to wait for", () => {
      expect(straightOver(withCrossing("traffic_signals")).timeS).toBeGreaterThan(straightOver(withCrossing("zebra")).timeS + 10);
    });

    it("waits once at a crossing that the map draws in two halves", () => {
      const whole = straightOver(withCrossing("traffic_signals"));
      const halves = straightOver(withCrossing("traffic_signals", "kerb1 island kerb2"));
      expect(halves.crossings).toBe(1);
      expect(halves.timeS).toBeCloseTo(whole.timeS, 1);
    });
  });

  it("offers the quick, the easy and the pretty way when they are different", () => {
    const w = town(
      { home: [-30, 0], west: [0, 0], middle: [60, 0], east: [120, 0], goal: [150, 0], north: [60, -150], south: [60, 170] },
      [["home west", road("Home Lane")], ["west middle east", { highway: "steps", name: "Quick Stairs" }], ["west north east", path("Level Street")], ["west south east", { highway: "pedestrian", historic: "yes", name: "Old Promenade" }], ["east goal", road("Goal Lane")]],
      hill
    );
    const found = planAlternatives(w.graph, snapToGraph(w.graph, HOME, "foot")!, snapToGraph(w.graph, GOAL, "foot")!, PLAIN_BELIEFS);
    expect(found.flatMap((r) => between(r)!).sort()).toEqual(["Level Street", "Old Promenade", "Quick Stairs"]);
    for (const a of found) for (const b of found) if (a !== b) expect(overlap(a, b)).toBeLessThan(0.75);
  });

  it("offers one way when the only other one is absurdly long", () => {
    const options = (out: number) => {
      const w = fork(path("Short Street"), path("Long Street"), { out });
      return planAlternatives(w.graph, snapToGraph(w.graph, HOME, "foot")!, snapToGraph(w.graph, GOAL, "foot")!, PLAIN_BELIEFS).map(between);
    };
    expect(options(60)).toEqual([["Short Street"], ["Long Street"]]);
    expect(options(900)).toEqual([["Short Street"]]);
  });

  it("names two ways by the streets that set them apart, not by the long ones they share", () => {
    const w = town(
      { home: [0, 0], fork: [40, 0], mill: [70, -30], castle: [70, 32], join: [100, 0], bridge: [400, 0], quay: [650, 0], goal: [850, 0] },
      [["home fork", path("Home Lane")], ["fork mill join", path("Mill Lane")], ["fork castle join", path("Castle Street")], ["join bridge", path("Stone Bridge")], ["bridge quay", path("Long Quay")], ["quay goal", path("Market Street")]]
    );
    const way = (shut: string) => plan(w, { beliefs: closed(w, [shut]) }, { x: 0, z: 0 }, { x: 850, z: 0 })!;
    const [byMill, byCastle] = nameRoutes([way("Castle Street"), way("Mill Lane")]);
    expect(byMill).toContain("Mill Lane");
    expect(byCastle).toContain("Castle Street");
    expect(byMill).not.toEqual(byCastle);
  });

  it("finds something to say about two ways along the same street", () => {
    const w = town(
      { home: [0, 0], fork: [40, 0], upper: [70, -30], lower: [70, 44], join: [100, 0], goal: [300, 0] },
      [["home fork", path("Long Street")], ["fork upper join", path("Long Street")], ["fork lower join", path("Long Street")], ["join goal", path("Long Street")]],
    );
    const [a, b] = planAlternatives(w.graph, snapToGraph(w.graph, { x: 0, z: 0 }, "foot")!, snapToGraph(w.graph, { x: 300, z: 0 }, "foot")!, PLAIN_BELIEFS);
    expect(nameRoutes([a, b])).toEqual([["Long Street"], ["Long Street"]]);
    expect(unlike(b, a)).toBe("the longer way");
    expect(unlike({ ...b, crossings: a.crossings + 1 }, { ...a, crossings: a.crossings + 3 })).toBe("with fewer crossings");
    expect(unlike(b, { ...a, stairs: 12 })).toBe("with fewer stairs");
  });
});

describe("remembering", () => {
  const keyAt = (w: World, p: Vec2) => snapToGraph(w.graph, p, "foot")!.edge.key;

  it("trusts himself less after a failure and more after a success, for every kind of move", () => {
    for (const move of ALL_MOVES) {
      const edge = fresh().believedLimit(move); // he thinks he manages this every other time
      const [failed, managed] = [false, true].map((worked) => {
        const m = fresh();
        m.learnMove(move, edge, 0, worked, 5);
        return m;
      });
      expect(failed.believedLimit(move), move).toBeLessThan(edge);
      expect(failed.chance(move, edge), move).toBeLessThan(0.45);
      expect(managed.believedLimit(move), move).toBeGreaterThan(edge);
      expect(managed.chance(move, edge), move).toBeGreaterThan(0.55);
    }
  });

  it("trusts himself only a little further than what he has just managed", () => {
    const rand = makeRng(3);
    for (const move of ALL_MOVES) {
      const m = fresh();
      for (let i = 0; i < 40; i++) {
        const before = m.believedLimit(move);
        const height = MOVES[move].trueLimit * (0.4 + 1.2 * rand());
        m.learnMove(move, height, 0, true, 5);
        expect(m.believedLimit(move), move).toBeLessThan(Math.max(before, height + 1.5 * MOVES[move].assumedSlope) + 0.001);
      }
    }
  });

  it("finds out his real limits by trying", () => {
    for (const move of ["step_over", "vault", "climb", "jump"] as const) {
      const { trueLimit, assumedLimit } = MOVES[move];
      let off = 0;
      for (let seed = 1; seed <= 20; seed++) {
        const rand = makeRng(seed);
        const m = fresh();
        for (let i = 0; i < 80; i++) {
          const height = trueLimit * (0.6 + 0.8 * rand());
          m.learnMove(move, height, 0, rand() < trueChance(move, height, 0), 5);
        }
        off += Math.abs(m.believedLimit(move) - trueLimit) / 20;
      }
      expect(off, move).toBeLessThan(Math.abs(assumedLimit - trueLimit) / 2);
    }
  });

  it("is unsure at first and sure of himself after many tries", () => {
    // How far his estimates are from the truth, on walls like those he has tried.
    const off = (tries: number) => {
      let sum = 0;
      for (let seed = 1; seed <= 20; seed++) {
        const rand = makeRng(seed);
        const m = fresh();
        const wall = () => MOVES.climb.trueLimit + (rand() - 0.5) * 1.6;
        for (let i = 0; i < tries; i++) {
          const height = wall();
          m.learnMove("climb", height, 0, rand() < trueChance("climb", height, 0), 8);
        }
        for (let i = 0; i < 40; i++) {
          const height = wall();
          sum += Math.abs(m.chance("climb", height) - trueChance("climb", height, 0)) / 800;
        }
      }
      return sum;
    };
    const [beginner, tried, experienced] = [0, 10, 60].map(off);
    expect(tried).toBeLessThan(beginner * 0.6);
    expect(experienced).toBeLessThan(0.07);
  });

  it("learns more from a surprise than from a failure he expected", () => {
    const drop = (height: number) => {
      const m = fresh();
      const before = m.believedLimit("climb");
      m.learnMove("climb", height, 0, false, 5);
      return before - m.believedLimit("climb");
    };
    expect(drop(2.2)).toBeGreaterThan(0.2);
    expect(drop(4.5)).toBeLessThan(0.05);
  });

  it("learns that tired legs climb worse", () => {
    const m = fresh();
    expect(m.chance("climb", 2, 1)).toBe(m.chance("climb", 2, 0));
    for (let i = 0; i < 10; i++) {
      m.learnMove("climb", 2, 0, true, 6);
      m.learnMove("climb", 2, 1, false, 9);
    }
    expect(m.chance("climb", 2, 0)).toBeGreaterThan(m.chance("climb", 2, 1) + 0.2);
  });

  it("learns how long a climb really takes him", () => {
    const m = fresh();
    expect(m.moveSeconds("climb", 2, 0.3)).toBeLessThan(8);
    for (let i = 0; i < 10; i++) m.learnMove("climb", 2, 0, true, 14);
    expect(m.moveSeconds("climb", 2, 0.3)).toBeGreaterThan(11);
  });

  it("says what he learned in sizes a person can measure", () => {
    const wall = fresh().learnMove("climb", 2.4, 0, false, 5)!.text;
    const gap = fresh().learnMove("squeeze", 0.6 - 0.3, 0, false, 5)!.text;
    const numbers = (s: string) => (s.match(/\d+\.\d+/g) ?? []).map(Number);
    const [height, lower, higher] = numbers(wall);
    expect(height).toBe(2.4);
    expect(lower).toBeLessThan(higher);
    const [width, wider, narrower] = numbers(gap);
    expect(width).toBe(0.3);
    expect(wider).toBeGreaterThan(narrower);
  });

  it("learns how fast he really walks, for each kind of ground on its own", () => {
    const m = fresh();
    const textbook = PLAIN_BELIEFS.footSpeed(0, "footway", "asphalt");
    for (let i = 0; i < 80; i++) m.learnPace("level", textbook * 0.8, textbook);
    expect(m.footSpeed(0, "footway", "asphalt")).toBeCloseTo(textbook * 0.8, 2);
    expect(m.footSpeed(0.2, "footway", "asphalt")).toBe(PLAIN_BELIEFS.footSpeed(0.2, "footway", "asphalt"));
    expect(m.footSpeed(0.4, "steps", "asphalt")).toBe(PLAIN_BELIEFS.footSpeed(0.4, "steps", "asphalt"));
  });

  it("ignores speeds that cannot be, and shrugs off a single wild one", () => {
    const m = fresh();
    for (let i = 0; i < 20; i++) m.learnPace("level", 1.2, 1.38);
    const known = m.footSpeed(0, "footway", "asphalt");
    for (const [actual, textbook] of [[NaN, 1.38], [0, 1.38], [-2, 1.38], [1.2, 0], [1.2, NaN]]) m.learnPace("level", actual, textbook);
    expect(m.footSpeed(0, "footway", "asphalt")).toBe(known);
    m.learnPace("level", 300, 1.38);
    expect(m.footSpeed(0, "footway", "asphalt") / known).toBeLessThan(1.1);
  });

  it("keeps away from a closed street until its time is up", () => {
    let now = 0;
    const m = fresh(() => now);
    const w = fork(path("Short Street"), path("Long Street"), { out: 90 });
    m.learnPlace(keyAt(w, { x: 60, z: 0 }), 10, "roadworks", { blockedForMs: 2 * DAY });
    expect(between(plan(w, { beliefs: m }))).toEqual(["Long Street"]);
    now = 2 * DAY - 1000;
    expect(between(plan(w, { beliefs: m }))).toEqual(["Long Street"]);
    now = 2 * DAY + 1000;
    expect(between(plan(w, { beliefs: m }))).toEqual(["Short Street"]);
  });

  it("avoids a street that cost him minutes, until it goes well again", () => {
    const m = fresh();
    const w = fork(path("Short Street"), path("Long Street"));
    const key = keyAt(w, { x: 60, z: 0 });
    m.learnPlace(key, 150, "a crowd");
    expect(between(plan(w, { beliefs: m }))).toEqual(["Long Street"]);
    for (let i = 0; i < 5; i++) m.clearPlace(key);
    expect(between(plan(w, { beliefs: m }))).toEqual(["Short Street"]);
  });

  it("forgives a slow street as the weeks go by", () => {
    let now = 0;
    const m = fresh(() => now);
    m.learnPlace("w1:0", 120, "a crowd");
    const after = [0, 7, 30, 365].map((days) => {
      now = days * DAY;
      return m.placePenalty("w1:0");
    });
    expect(after).toEqual([...after].sort((a, b) => b - a));
    expect(after[2]).toBeLessThan(after[0] / 2);
    expect(after[3]).toBeLessThan(1);
  });

  it("expects a long wait at the crossing that made him wait, not at every crossing", () => {
    const m = fresh();
    const usual = m.crossingWait("signals", "x1");
    m.learnCrossing("signals", "x1", 70);
    const once = m.crossingWait("signals", "x1");
    m.learnCrossing("signals", "x1", 70);
    expect(once).toBeGreaterThan(usual);
    expect(once).toBeLessThan(70);
    expect(m.crossingWait("signals", "x1")).toBeGreaterThan(once);
    expect(m.crossingWait("signals", "x2")).toBe(usual);
  });

  it("walks straight on again once he knows the light is always green for him", () => {
    const w = town(
      { home: [-30, 0], west: [0, 0], kerb1: [54, 0], kerb2: [66, 0], east: [120, 0], goal: [150, 0], side: [60, 30] },
      [["home west", road("Home Lane")], ["west kerb1", path("Busy Street")], ["kerb1 kerb2", { highway: "footway", footway: "crossing", crossing: "traffic_signals" }], ["kerb2 east", path("Busy Street")], ["west side east", path("Quiet Street")], ["east goal", road("Goal Lane")]]
    );
    const m = fresh();
    expect(between(plan(w, { beliefs: m }))).toEqual(["Quiet Street"]);
    for (let i = 0; i < 5; i++) m.learnCrossing("signals", crossingKey(snapToGraph(w.graph, { x: 60, z: 0 }, "foot")!.edge), 0);
    expect(between(plan(w, { beliefs: m }))).toEqual(["Busy Street"]);
  });

  it("believes another agent less than his own eyes", () => {
    const own = fresh();
    own.learnPlace("w1:0", 60, "a crowd");
    const told = fresh();
    expect(told.absorb(own.shareable(), "Mira")).toBe(1);
    expect(told.placePenalty("w1:0")).toBeGreaterThan(0);
    expect(told.placePenalty("w1:0")).toBeLessThan(own.placePenalty("w1:0"));
  });

  it("takes over a closed street from another agent, but no news older than his own", () => {
    let now = 0;
    const mira = fresh(() => now);
    mira.learnPlace("w1:0", 60, "roadworks", { blockedForMs: DAY });
    mira.learnPlace("w2:0", 200, "a crowd");
    now = 1000;
    const m = fresh(() => now);
    m.learnPlace("w2:0", 20, "a puddle");
    const own = m.placePenalty("w2:0");
    m.absorb(mira.shareable(), "Mira");
    expect(m.isBlocked("w1:0")).toBe(true);
    expect(m.placePenalty("w2:0")).toBe(own);
  });

  it("passes on what he knows about streets, never about people", () => {
    const m = fresh();
    m.learnPlace("w1:0", 60, "a crowd");
    m.meet("p7", "Eva Novakova", "public", -0.6, "denounced me");
    expect(Object.keys(m.shareable())).toEqual(["w1:0"]);
    expect(JSON.stringify(m.shareable())).not.toMatch(/Eva|p7|denounced/);
  });

  it("trusts people who give him something and distrusts people who denounce him", () => {
    const m = fresh();
    expect(m.person("eva")).toBeUndefined();
    expect(m.meet("eva", "Eva", "public", 0.35, "gave me a snack").trust).toBeGreaterThan(0);
    expect(m.meet("oto", "Oto", "public", -0.6, "denounced me").trust).toBeLessThan(0);
    m.meet("eva", "Eva", "public", -0.6, "denounced me");
    expect(m.person("eva")).toMatchObject({ met: 2, events: ["gave me a snack", "denounced me"] });
    expect(m.person("eva")!.trust).toBeLessThan(0);
    for (let i = 0; i < 50; i++) m.meet("ida", "Ida", "public", 0.35);
    m.meet("ida", "Ida", "public", -0.6);
    expect(m.person("ida")!.trust).toBeLessThan(0.5); // no store of goodwill that outlives a betrayal
  });

  describe("across a restart", () => {
    const NOW = 5 * DAY;
    const lived = () => {
      const m = fresh(() => NOW);
      for (const move of ALL_MOVES) for (const worked of [true, false, false]) m.learnMove(move, MOVES[move].trueLimit, 0.4, worked, 7);
      for (const kind of ["level", "up", "stairs_up"] as const) for (let i = 0; i < 4; i++) m.learnPace(kind, 1.1, 1.38);
      for (let i = 0; i < 4; i++) m.learnCrossing("signals", "x1", 50);
      m.learnMode("car", 300, 420, 60);
      m.learnPlace("w1:0", 90, "a crowd");
      m.learnPlace("w2:0", 60, "roadworks", { blockedForMs: DAY });
      m.meet("eva", "Eva", "public", 0.35, "gave me a snack");
      return m;
    };
    const w = fork(road("Short Street"), road("Long Street"));
    const skills = (m: Memory) => [
      ...ALL_MOVES.flatMap((move) => [m.chance(move, 1, 0), m.chance(move, 1, 1), m.believedLimit(move), m.moveSeconds(move, 1, 0.3)]),
      ...[-0.1, 0, 0.1].flatMap((grade) => [m.footSpeed(grade, "footway", "asphalt"), m.footSpeed(grade, "steps", "asphalt")]),
      m.crossingWait("signals", "somewhere else"),
      m.modeSpeed("car", w.graph.edges[0]),
      m.modeOverhead("car"),
    ];
    const places = (m: Memory) => [m.placePenalty("w1:0"), m.isBlocked("w1:0"), m.placePenalty("w2:0"), m.isBlocked("w2:0"), m.crossingWait("signals", "x1"), m.person("eva")];

    it("believes the same things after being saved and loaded", () => {
      const old = lived();
      const loaded = new Memory(JSON.parse(JSON.stringify(old.data)), () => NOW);
      expect(skills(loaded)).toEqual(skills(old));
      expect(places(loaded)).toEqual(places(old));
      expect(skills(loaded)).not.toEqual(skills(fresh()));
    });

    it("can keep his skills and still arrive as a stranger, or forget everything", () => {
      const { skills: moves, pace, modes, crossings } = lived().data;
      const { x1: _here, ...general } = crossings;
      const newcomer = new Memory({ ...emptyMemory("test", 0), skills: moves, pace, modes, crossings: general }, () => NOW);
      expect(skills(newcomer)).toEqual(skills(lived()));
      for (const m of [newcomer, fresh(() => NOW)]) {
        expect(m.placePenalty("w1:0")).toBe(0);
        expect(m.isBlocked("w2:0")).toBe(false);
        expect(m.person("eva")).toBeUndefined();
      }
      expect(fresh().believedLimit("climb")).toBeCloseTo(MOVES.climb.assumedLimit);
    });
  });

  it("holds sane beliefs after hundreds of random experiences", () => {
    for (let seed = 1; seed <= 5; seed++) {
      const rand = makeRng(seed);
      const pick = <T>(list: readonly T[]) => list[Math.floor(rand() * list.length)];
      let now = 0;
      const m = fresh(() => now);
      for (let i = 0; i < 800; i++) {
        now += rand() * DAY;
        const key = `w${Math.floor(rand() * 9)}:0`;
        const move = pick(ALL_MOVES);
        pick([
          () => m.learnMove(move, rand() * 4, rand(), rand() < 0.5, rand() * 40),
          () => m.learnPace(pick(["level", "up", "down", "stairs_up", "stairs_down", "rough"] as const), rand() * 9, rand() * 2),
          () => m.learnCrossing(pick(["signals", "zebra", "unmarked"] as const), key, rand() * 300),
          () => m.learnMode(pick(["car", "bike"] as const), rand() * 900, rand() * 900, rand() * 90),
          () => m.learnPlace(key, rand() * 600, "a crowd", rand() < 0.3 ? { blockedForMs: rand() * 9 * DAY } : {}),
          () => m.clearPlace(key),
          () => m.absorb({ [key]: { delayS: rand() * 600, n: 1, blockedUntil: 0, what: "a van", lastAt: now * rand() } }, "Mira"),
          () => m.meet(key, "Eva", "public", rand() * 2 - 1),
        ])();
        const c = m.chance(move, rand() * 4, rand());
        expect(c >= 0 && c <= 1, `chance ${c}`).toBe(true);
        for (const seconds of [m.moveSeconds(move, 1, 1), m.crossingWait("signals", key), m.placePenalty(key), m.modeOverhead("car")]) expect(seconds >= 0 && seconds < 3600, `seconds ${seconds}`).toBe(true);
        const pace = m.footSpeed(rand() * 0.6 - 0.3, pick(["footway", "steps"] as const), "asphalt");
        expect(pace > 0.05 && pace < 5, `pace ${pace}`).toBe(true);
      }
      expect(JSON.stringify(m.data)).not.toContain("null"); // how JSON writes NaN and Infinity
    }
  });
});

describe("choosing", () => {
  const option = (id: string, more: Partial<Option> = {}): Option => ({ id, label: `Take way ${id}`, timeS: 60, risk: 0.1, effort: 1, rude: 0, joy: 0, ...more });
  const question = (...options: Option[]): Question => ({ id: "q1", kind: "trip", situation: "I need to get to the bridge.", facts: [], options });
  const choose = (options: Option[], t: Temperament = TEMPERAMENTS.stroll, fatigue = 0) => instinct(question(...options), t, fatigue);

  it("takes the quicker way when all else is equal, whatever the character", () => {
    for (const t of Object.values(TEMPERAMENTS)) {
      expect(choose([option("slow", { timeS: 90 }), option("quick", { timeS: 60 })], t).option).toBe("quick");
      expect(choose([option("quick", { timeS: 60 }), option("slow", { timeS: 90 })], t).option).toBe("quick");
    }
  });

  it("keeps out of danger when careful and takes the risk when bold", () => {
    const options = [option("shortcut", { timeS: 20, risk: 0.5 }), option("safe", { timeS: 45, risk: 0.02 })];
    expect(choose(options, { ...TEMPERAMENTS.stroll, caution: 1 }).option).toBe("safe");
    expect(choose(options, { ...TEMPERAMENTS.stroll, caution: 0 }).option).toBe("shortcut");
  });

  it("takes the stairs when fresh and the level street when tired", () => {
    const options = [option("stairs", { timeS: 60, effort: 3 }), option("level", { timeS: 100, effort: 0.5 })];
    expect(choose(options, TEMPERAMENTS.stroll, 0).option).toBe("stairs");
    expect(choose(options, TEMPERAMENTS.stroll, 1).option).toBe("level");
  });

  it("climbs over a fence only when he does not care what people think", () => {
    const options = [option("fence", { timeS: 8, rude: 0.6 }), option("round", { timeS: 50 })];
    expect(choose(options, { ...TEMPERAMENTS.stroll, manners: 1 }).option).toBe("round");
    expect(choose(options, { ...TEMPERAMENTS.stroll, manners: 0 }).option).toBe("fence");
  });

  it("sends a tourist the pretty way and a courier the quick way", () => {
    const options = [option("pretty", { timeS: 420, joy: 0.6 }), option("quick", { timeS: 300 })];
    expect(choose(options, TEMPERAMENTS.tourist).option).toBe("pretty");
    expect(choose(options, TEMPERAMENTS.courier).option).toBe("quick");
  });

  it("copes with a choice of one", () => {
    const a = instinct(question(option("only", { timeS: 900, risk: 0.9 })), TEMPERAMENTS.tourist, 1, 1);
    expect(a.option).toBe("only");
    expect(a.reason).toMatch(/only way/);
  });

  it("tries the second best for practice, never the worst", () => {
    const options = [option("worst", { timeS: 900 }), option("best", { timeS: 60 }), option("second", { timeS: 80 })];
    expect(instinct(question(...options), TEMPERAMENTS.stroll, 0, 0.3, () => 0.29).option).toBe("second");
    expect(instinct(question(...options), TEMPERAMENTS.stroll, 0, 0.3, () => 0.31).option).toBe("best");
  });

  it("gives a reason that is true of the way he chose and names the one he left", () => {
    // each phrase, and what has to hold between the chosen way and the other one
    const claims: Array<[RegExp, (chosen: Option, other: Option) => boolean]> = [
      [/quicker than/, (a, b) => a.timeS < b.timeS],
      [/safer than/, (a, b) => a.risk < b.risk],
      [/less tiring than/, (a, b) => a.effort < b.effort],
      [/enjoy it more than/, (a, b) => a.joy > b.joy],
      [/takes .* longer/, (a, b) => a.timeS > b.timeS],
      [/is riskier/, (a, b) => a.risk > b.risk],
      [/is harder work/, (a, b) => a.effort > b.effort],
      [/is less fun/, (a, b) => a.joy < b.joy],
    ];
    const heard = claims.map(() => 0);
    const rand = makeRng(5);
    for (let i = 0; i < 600; i++) {
      const [north, south] = ["north", "south"].map((id) => option(id, { label: `Walk by the ${id} bridge`, timeS: 20 + rand() * 300, risk: rand(), effort: rand() * 8, joy: rand() - 0.5 }));
      const t = { urgency: rand(), caution: rand(), manners: rand(), curiosity: rand(), stamina: rand() };
      const { option: id, reason } = choose([north, south], t, rand());
      const [chosen, other] = id === "north" ? [north, south] : [south, north];
      expect(reason).toContain(`walking by the ${other.id} bridge`);
      expect(reason).not.toContain(chosen.id);
      claims.forEach(([said, isTrue], k) => {
        if (!said.test(reason)) return;
        heard[k]++;
        expect(isTrue(chosen, other), reason).toBe(true);
      });
      const [, n, unit] = /(\d+) (s|min)/.exec(reason) ?? [];
      if (n) expect(Math.abs(Math.abs(chosen.timeS - other.timeS) - Number(n) * (unit === "min" ? 60 : 1)), reason).toBeLessThanOrEqual(30);
    }
    expect(Math.min(...heard)).toBeGreaterThan(5);
  });

  it("does what it takes to be in time, and says so", () => {
    const [walk, run] = [option("walk", { label: "Walk there", timeS: 600, lateS: 120 }), option("ride", { label: "Take the bike", timeS: 590, risk: 0.5, effort: 6 })];
    for (const [name, t] of Object.entries(TEMPERAMENTS)) expect(choose([walk, run], t), name).toMatchObject({ option: "ride", reason: expect.stringMatching(/^Walking there would make me late/) });
    expect(choose([{ ...walk, lateS: 0 }, run]).option).toBe("walk");
    // Late either way: then as little as possible.
    expect(choose([walk, { ...run, lateS: 60 }])).toMatchObject({ option: "ride", reason: expect.stringMatching(/even later/) });
  });

  it("says so when politeness decided it", () => {
    const a = choose([option("climb", { label: "Climb over it", timeS: 40, rude: 0.8 }), option("round", { label: "Go round" })], TEMPERAMENTS.tourist);
    expect(a).toMatchObject({ option: "round", reason: expect.stringMatching(/does not bother anyone/) });
  });

  it("expects something he may fail at to take longer, but never forever", () => {
    expect(withRetries(10, 1)).toBe(10);
    const chances = [1, 0.8, 0.5, 0.2, 0.05, 0].map((c) => withRetries(10, c));
    expect(chances).toEqual([...chances].sort((a, b) => a - b));
    expect(withRetries(10, 0.2)).toBeGreaterThan(withRetries(10, 0.8) + 10);
    expect(Number.isFinite(withRetries(10, 0))).toBe(true);
  });

  it("accepts an outside answer only if it was on offer", () => {
    const q = question(option("north"), option("south"));
    expect(checkAnswer(q, { option: "south", reason: "  Nice\nview. ", say: "" })).toEqual({ option: "south", reason: "Nice view.", say: undefined, by: "claude" });
    for (const bad of [{ option: "teleport", reason: "Faster." }, { reason: "No idea." }, { option: ["north"] }, "north", null, undefined]) expect(checkAnswer(q, bad)).toBeNull();
    expect(checkAnswer(q, { option: "north", reason: "x".repeat(5000), say: "y".repeat(5000) })!.reason.length).toBeLessThan(500);
  });
});

describe("moving", () => {
  it("manages less the harder it is and the more tired he gets, for every move", () => {
    for (const move of ALL_MOVES) {
      const limit = MOVES[move].trueLimit;
      const byDifficulty = [0.5, 0.8, 1, 1.2, 1.5].map((k) => trueChance(move, limit * k, 0));
      expect(byDifficulty, move).toEqual([...byDifficulty].sort((a, b) => b - a));
      expect(byDifficulty[0], move).toBeGreaterThan(0.9);
      expect(byDifficulty[4], move).toBeLessThan(0.1);
      const byTiredness = [0, 0.3, 0.6, 1].map((f) => trueChance(move, limit, f));
      expect(byTiredness, move).toEqual([...byTiredness].sort((a, b) => b - a));
      expect(byTiredness[3], move).toBeLessThan(byTiredness[0] * 0.8);
    }
  });

  it("starts out believing he can do more than he can", () => {
    for (const move of ["step_over", "vault", "climb", "jump", "duck", "squeeze"] as const) expect(fresh().chance(move, MOVES[move].trueLimit), move).toBeGreaterThan(trueChance(move, MOVES[move].trueLimit, 0));
  });

  describe("the ground an obstacle covers", () => {
    // 6 m wide and 2 m deep, across a path that heads north-east
    const van = { x: 10, z: 20, heading: Math.PI / 4, width: 6, depth: 2 };
    /** So many metres along that path and to its right, from the middle of the obstacle. */
    const at = (along: number, right: number): Vec2 => ({ x: van.x + (along + right) * Math.SQRT1_2, z: van.z + (right - along) * Math.SQRT1_2 });

    it("is the part of a line that passes over it", () => {
      const [t0, t1] = covered(van, at(-5, 0), at(5, 0), 0)!;
      expect(t0).toBeCloseTo(0.4);
      expect(t1).toBeCloseTo(0.6);
      const [s0, s1] = covered(van, at(0, -6), at(0, 6), 0)!;
      expect(s0).toBeCloseTo(0.25);
      expect(s1).toBeCloseTo(0.75);
    });

    it("counts from the start when he already stands on it, and to the end when he stops on it", () => {
      expect(covered(van, at(0, 0), at(5, 0), 0)).toEqual([0, expect.closeTo(0.2)]);
      expect(covered(van, at(-5, 0), at(0, 0), 0)).toEqual([expect.closeTo(0.8), 1]);
      expect(covered(van, at(0, 0), at(0, 0), 0)).toEqual([0, 1]);
    });

    it("is nothing for a line that goes past the corner or stops short", () => {
      expect(covered(van, at(-5, 3.2), at(5, 3.2), 0)).toBeNull();
      expect(covered(van, at(-5, 0), at(-1.2, 0), 0)).toBeNull();
      expect(covered(van, at(-3, 2.5), at(1, 6.5), 0)).toBeNull();
      expect(covered(van, at(4, 0), at(4, 0), 0)).toBeNull();
    });

    it("grows by the margin a body needs", () => {
      expect(covered(van, at(-5, 3.2), at(5, 3.2), 0.3)).not.toBeNull();
      const [t0, t1] = covered(van, at(-5, 0), at(5, 0), 1)!;
      expect(t1 - t0).toBeCloseTo(0.4);
    });

    it("just reaches a line that touches its edge", () => {
      expect(covered(van, at(-5, 2.9999), at(5, 2.9999), 0)).not.toBeNull();
      expect(covered(van, at(-5, 3.0001), at(5, 3.0001), 0)).toBeNull();
    });
  });

  it("weighs one thing against doing another", () => {
    expect(doing("Take the car via Karlova and Husova")).toBe("taking the car via Karlova and Husova");
    expect(doing("Leave the car here and walk")).toBe("leaving the car here and walking");
    expect(doing("Turn round and ride another way (+300 m)")).toBe("turning round and riding another way (+300 m)");
    expect(doing("Carry on and see for myself")).toBe("carrying on and seeing for myself");
    expect(doing("Squeeze past")).toBe("squeezing past");
  });

  it("speaks of what stands in the way in whole sentences", () => {
    expect(thereIs(OBSTACLES.crowd.phrase)).toBe("There is a crowd filling the pavement");
    expect(thereIs(OBSTACLES.roadworks.phrase)).toBe("There are roadworks closing the way");
    expect(thereIs(OBSTACLES.roadworks.onRoad)).toBe("There are roadworks closing the road");
  });

  it("puts every difficulty back into the size of the thing in the way", () => {
    const size: Record<ObstacleKind, (o: Obstacle) => number> = {
      chain: (o) => o.height,
      low_wall: (o) => o.height,
      high_wall: (o) => o.height,
      locked_gate: (o) => o.height,
      roadworks: (o) => o.gap!,
      van: (o) => o.gap!,
      scaffold: (o) => o.under!,
      crowd: (o) => o.depth,
      puddle: (o) => o.depth,
    };
    const rand = makeRng(9);
    for (const kind of Object.keys(OBSTACLES) as ObstacleKind[])
      for (let i = 0; i < 20; i++) {
        const o = OBSTACLES[kind].make(rand) as unknown as Obstacle;
        for (const { move, difficulty } of OBSTACLES[kind].moves(o)) expect(Math.abs(parseFloat(inWords(move, difficulty).size) - size[kind](o)), `${kind}, ${move}`).toBeLessThan(0.006);
      }
  });

  it("knows which way is harder when he talks about a limit", () => {
    expect(inWords("climb", 2)).toEqual({ doing: "climb over something", size: "2.00 m high", further: "up to" });
    expect(inWords("duck", 0.6)).toEqual({ doing: "duck under something", size: "1.20 m above the ground", further: "down to" });
    expect(inWords("squeeze", 0.2).further).toBe("down to");
    expect(inWords("squeeze", 9).size).toBe("0.00 m");
  });
});

describe("seeing", () => {
  const LOOK_S = 0.2;
  // a lane going north past a house on its right-hand side
  const lane = town({ south: [0, 90], north: [0, -90], a: [8, -5], b: [28, -5], c: [28, -20], d: [8, -20] }, [["south north", path("Lane")], ["a b c d a", { building: "yes", height: "12" }]]);

  const someone = (role: Role, x: number, z: number, more: Partial<Person> = {}): Person => ({ id: "p1", name: "Eva", role, x, y: 200, z, heading: 0, speed: 0, pose: "stand", seed: 1, real: false, seenAt: 0, ...more });

  /** He stands at the origin, facing north unless told otherwise. */
  function eyes(seed = 1, memory = fresh()) {
    const p = new Perception(lane, memory, makeRng(seed));
    let t = 0;
    const watch = (people: Person[], seconds = LOOK_S, { heading = 0, gaze = heading, each = () => {} }: { heading?: number; gaze?: number; each?: () => void } = {}) => {
      for (const end = t + seconds - 1e-9; t < end; t += LOOK_S) {
        each();
        p.update(LOOK_S, { x: 0, y: 200, z: 0 }, heading, gaze, { t, people, cars: [] } as unknown as StreetLife, []);
      }
      return p.sightings;
    };
    return { watch, sure: () => p.threat() !== null };
  }

  const SEEDS = Array.from({ length: 200 }, (_, i) => i + 1);
  const share = (happens: (seed: number) => boolean) => SEEDS.filter(happens).length / SEEDS.length;

  it("does not see somebody behind a house until they step out", () => {
    const { watch } = eyes();
    expect(watch([someone("public", 34, -20)])).toHaveLength(0);
    expect(watch([someone("public", 4, -20)])).toHaveLength(1);
  });

  it("does not see what is behind his back until he looks round", () => {
    const { watch } = eyes();
    const follower = someone("public", 0, 12);
    expect(watch([follower])).toHaveLength(0);
    expect(watch([follower], LOOK_S, { gaze: Math.PI * 0.6 })).toHaveLength(1);
  });

  it("tells near from far and left from right", () => {
    const seen = eyes().watch([someone("public", 0, -30, { id: "far" }), someone("public", -10, -10, { id: "left" }), someone("public", 5, -4, { id: "right" }), someone("public", 0, -80, { id: "too far" })]);
    expect(seen.map((s) => s.id)).toEqual(["right", "left", "far"]);
    expect(seen.map((s) => Math.sign(s.bearing))).toEqual([1, -1, 0]);
    expect(seen[1]).toMatchObject({ bearing: -45, dist: expect.closeTo(Math.hypot(10, 10)) });
  });

  it("needs time to become sure of a hunter", () => {
    const sureAfter = (seconds: number) =>
      share((seed) => {
        const e = eyes(seed);
        e.watch([someone("hunter", 0, -8, { pose: "scan" })], seconds);
        return e.sure();
      });
    expect(sureAfter(LOOK_S)).toBeLessThan(0.05);
    expect(sureAfter(2)).toBeLessThan(0.8);
    expect(sureAfter(15)).toBeGreaterThan(0.95);
  });

  it("needs to be close to become sure of a hunter", () => {
    const sureAt = (dist: number) =>
      share((seed) => {
        const e = eyes(seed);
        e.watch([someone("hunter", 0, -dist, { pose: "scan" })], 5);
        return e.sure();
      });
    expect(sureAt(8)).toBeGreaterThan(sureAt(33) + 0.3);
    expect(sureAt(50)).toBe(0);
  });

  it("gives reasons and odds that add up", () => {
    const [s] = eyes().watch([someone("hunter", 0, -8, { pose: "scan" })], 20);
    expect(s.recognition).toMatchObject({ role: "hunter", because: expect.arrayContaining(["carries a scanner"]) });
    const { chances, confidence } = s.recognition!;
    expect(chances.public + chances.hunter + chances.agent).toBeCloseTo(1);
    expect(confidence).toBe(Math.max(...Object.values(chances)));
  });

  it("knows a hunter he has met before from far away, but not a new one", () => {
    const memory = fresh();
    memory.meet("p1", "Hunter", "hunter", 0);
    const far = [someone("hunter", 0, -45, { pose: "scan" })];
    const [old, stranger] = [eyes(1, memory), eyes(1)];
    old.watch(far);
    stranger.watch(far, 30);
    expect(old.sure()).toBe(true);
    expect(stranger.sure()).toBe(false);
  });

  it("greets a friend by name", () => {
    const memory = fresh();
    memory.meet("p1", "Eva", "public", 0.35, "gave me a snack");
    const [s] = eyes(1, memory).watch([someone("public", 0, -20)]);
    expect(s.label).toMatch(/Eva.*friend/);
    expect(s.recognition).toMatchObject({ role: "public", known: { label: "Eva" }, because: ["helped me before"] });
  });

  it("does not take a jogger who comes up fast and stays behind him for a hunter", () => {
    const mistaken = (role: Role) =>
      share((seed) => {
        const p = someone(role, 0, -24, { speed: 5 });
        const e = eyes(seed);
        e.watch([p], 3.6, { each: () => (p.z += 5 * LOOK_S) });
        Object.assign(p, { x: 6, z: 7 });
        e.watch([p], 15, { heading: 0, gaze: 1.3 });
        return e.sure();
      });
    expect(mistaken("public")).toBeLessThan(0.02);
    expect(mistaken("hunter")).toBeGreaterThan(0.95); // the same behaviour, but with a scanner in the hand
  });
});
