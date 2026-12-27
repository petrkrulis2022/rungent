/** Somebody stands in the street with a phone and wants to see him: he walks past them, or up to them. */
import { beforeAll, describe, expect, it } from "vitest";
import { angleDelta, dist2, headingOf, inTheOpen, type Polygon, type Vec2 } from "../src/traveller/geo";
import { BUSY, QUIET } from "../src/traveller/life";
import { Memory } from "../src/traveller/memory";
import { waysPast } from "../src/traveller/passing";
import { distToRoute, planRoute } from "../src/traveller/planner";
import { Traveller, type MissionSpec, type TaskSpec, type TravellerEvent } from "../src/traveller/traveller";
import { isInsideHouse, lineOfSight, outside, snap, type World } from "../src/traveller/world";
import { frame, house, street, town, type Spot } from "./town";

const EAST = Math.PI / 2;
const at = ([x, z]: Spot): Vec2 => ({ x, z });
const geo = (p: Vec2) => frame.toLatLng(p);

/** One long street with a side street on either side of whoever stands in the middle, and a blind alley. */
let corners: World;
/** The same street without a single corner. */
let straight: World;
/** Two streets lead from one end to the other, the northern one is longer. */
let block: World;
/** A narrow pavement along houses that step forward after a few metres. */
let narrow: World;
/** A lane that is wider on the map than between its houses, and a street with pavements behind them. */
let lane: World;
/** A famous clock in a yard that opens onto the street. */
let clock: World;
/** The side street on the left leads through a house first. */
let arch: World;
beforeAll(() => {
  corners = town((way) => {
    way(street("Main Street"), [-200, 0], [-60, 0], [0, 0], [60, 0], [200, 0]);
    way(street("West Lane"), [-60, 0], [-60, -120]);
    way(street("East Lane"), [60, 0], [60, 120]);
    way({ highway: "footway", name: "Blind Alley", width: "3" }, [-60, -120], [0, -120]);
    house(way, -52, -60, 52, -9);
    house(way, -190, -60, -68, -9);
    house(way, -190, 9, 52, 60);
    house(way, 68, 9, 190, 60);
    house(way, 68, -60, 190, -9);
  });
  straight = town((way) => {
    way(street("Main Street"), [-300, 0], [0, 0], [300, 0]);
    house(way, -290, -40, 290, -9);
    house(way, -290, 9, 290, 40);
  });
  block = town((way) => {
    way(street("South Street"), [-100, 0], [100, 0]);
    way(street("North Street"), [-100, 0], [-100, -60], [100, -60], [100, 0]);
    house(way, -90, -51, 90, -9);
  });
  narrow = town((way) => {
    way({ highway: "footway", footway: "sidewalk", width: "2" }, [-60, 0], [60, 0]);
    house(way, -58, -12, 1.2, -1.6);
    house(way, 1.2, -12, 58, -0.45);
  });
  lane = town((way) => {
    way({ highway: "residential", name: "Narrow Lane", width: "6" }, [-120, 0], [-60, 0], [0, 0], [60, 0], [120, 0]);
    way(street("Wide Street"), [-120, 40], [-60, 40], [60, 40], [120, 40]);
    way(street("West Link"), [-60, 0], [-60, 40]);
    way(street("East Link"), [60, 0], [60, 40]);
    house(way, -52, -14, 52, -1.9);
    house(way, -52, 1.9, 52, 31);
  });
  clock = town((way) => {
    way(street("Main Street"), [-200, 0], [0, 0], [200, 0]);
    way({ tourism: "attraction", name: "The Clock", wikidata: "Q1" }, [4, 15], [6, 15], [6, 16], [4, 16], [4, 15]);
    house(way, -190, -40, 190, -9);
    house(way, -190, 9, -3, 40);
    house(way, 9, 9, 190, 40);
  });
  arch = town((way) => {
    way(street("Main Street"), [-200, 0], [-60, 0], [0, 0], [60, 0], [200, 0]);
    way({ highway: "footway", tunnel: "building_passage", name: "The Arch" }, [-60, 0], [-60, -40]);
    way({ highway: "footway", name: "West Lane" }, [-60, -40], [-60, -120]);
    way(street("East Lane"), [60, 0], [60, 120]);
    house(way, -190, -40, 190, -9);
    house(way, -190, 9, 52, 60);
    house(way, 68, 9, 190, 60);
  });
});

/** Somebody with a phone. The phone tells every second where they are. */
const player = (p: Vec2, id = "player-1") => ({ id, name: "You", role: "public" as const, x: p.x, y: 200, z: p.z });

/** Sends him from one spot to do something, with one person in the street, and watches how close he comes to them. */
function send(world: World, from: Spot, them: Vec2, tasks: TaskSpec[], { seed = 5, memory = new Memory(), ...more }: Partial<MissionSpec> & { seed?: number; memory?: Memory } = {}, move?: (t: number) => Vec2) {
  const tr = new Traveller(world, { seed, life: QUIET, memory });
  expect(tr.placeAt(geo(at(from)))).toBe(true);
  tr.life.setPlayer(player(them));
  tr.startMission({ title: "Walk", goal: "Walk", style: "stroll", by: "foot", tasks, ...more });
  const events: TravellerEvent[] = [];
  const seen = { closest: Infinity, side: new Set<number>(), streets: new Set<string>() };
  let now = them;
  const run = (seconds: number, until: () => boolean = () => false) => {
    const end = tr.t + seconds;
    for (let i = 1; tr.t < end && !until(); i++) {
      tr.step(0.05);
      events.push(...tr.drainEvents());
      if (i % 20 === 0) tr.life.setPlayer(player((now = move?.(tr.t) ?? them)));
      const d = dist2(tr.me, now);
      seen.closest = Math.min(seen.closest, d);
      if (d < 1.5) seen.side.add(Math.sign(tr.me.z - now.z));
      const { name } = (tr.stage as { leg?: { path: { segmentAt(s: number): { name?: string } }; s: number } } | null)?.leg?.path.segmentAt(tr.s) ?? {};
      if (name) seen.streets.add(name);
    }
    return until();
  };
  const says = (text: string) => events.filter((e) => e.type === "say" && e.text.includes(text)).length;
  return { tr, run, seen, events, says, there: () => now, done: () => run(400, () => tr.mission?.state === "done") };
}
const walk = (to: Spot): TaskSpec => ({ verb: "go", place: { name: "there", at: geo(at(to)) } });
const come = (p: Vec2, id = "player-1"): TaskSpec => ({ verb: "go", place: { name: "you", at: geo(p), person: id } });

describe("the way past somebody", () => {
  it("begins and ends where they cannot see him, and leads right past them", () => {
    const them = { x: 2, z: 4.4 };
    const ways = waysPast(corners, them);
    expect(ways.length).toBeGreaterThan(1);
    for (const w of ways.slice(0, 2)) {
      expect(w.turns).toBe(false);
      for (const end of [w.from, w.to]) {
        expect(end.hidden).toBe(true);
        expect(lineOfSight(corners, them, end)).toBe(false);
        expect(end.metres).toBeGreaterThan(18);
        expect(end.metres).toBeLessThan(160);
      }
      const [a, b] = [w.from, w.to].map((p) => snap(corners, geo(p), "foot")!);
      expect(distToRoute(corners.graph, planRoute(corners.graph, a, b)!, them)).toBeLessThan(8);
    }
  });

  it("comes from where they look, or from where he is", () => {
    const them = { x: 2, z: 4.4 };
    expect(waysPast(corners, them, { facing: EAST })[0].from.x).toBeGreaterThan(50);
    expect(waysPast(corners, them, { facing: -EAST })[0].from.x).toBeLessThan(-50);
    const [way] = waysPast(corners, them, { him: { x: -30, z: 4.4 } });
    expect(way.from).toMatchObject({ x: -30, z: 4.4, hidden: false });
    expect(way.to.x).toBeGreaterThan(50);
  });

  it("begins far away where there is no corner to come from", () => {
    const [way] = waysPast(straight, { x: 0, z: 4.4 });
    expect(way).toMatchObject({ turns: false, from: { hidden: false }, to: { hidden: false } });
    expect(Math.min(way.from.metres, way.to.metres)).toBeGreaterThan(90);
    expect(Math.sign(way.from.x)).toBe(-Math.sign(way.to.x));
  });

  it("leads up to them and back where the street ends behind them, and nowhere without a street", () => {
    const [way] = waysPast(corners, { x: -1, z: -120 });
    expect(way.turns).toBe(true);
    expect(waysPast(corners, { x: 0, z: -200 })).toEqual([]);
    expect(waysPast(corners, { x: 2, z: 4.4 }, { him: { x: 0, z: -200 } })).toEqual([]);
  });

  it("begins where he can really stand, also between houses that leave no pavement", () => {
    const tr = new Traveller(lane, { seed: 1, life: QUIET, memory: new Memory() });
    for (const x of [-40, -2, 2, 40]) {
      expect(tr.placeAt(geo({ x, z: 0 }))).toBe(true);
      expect(dist2(tr.me, { x, z: 0 }), `x ${x}`).toBeLessThan(2);
    }
    for (const [world, them] of [[lane, { x: 0, z: 0 }], [corners, { x: 2, z: 4.4 }]] as const) {
      const ways = waysPast(world, them);
      expect(ways.length).toBeGreaterThan(0);
      for (const { from } of ways) {
        const him = new Traveller(world, { seed: 1, life: QUIET, memory: new Memory() });
        him.placeAt(geo(from));
        expect(dist2(him.me, from)).toBeLessThan(5);
      }
    }
  });

  it("does not begin or end under a house", () => {
    const ways = waysPast(arch, { x: 2, z: 4.4 });
    expect(ways.length).toBeGreaterThan(1);
    for (const end of ways.flatMap((w) => [w.from, w.to])) expect(isInsideHouse(arch, end), `${end.x},${end.z}`).toBe(false);
    // He may well come from behind it.
    expect(ways.some((w) => w.from.z < -40 || w.to.z < -40)).toBe(true);
  });

  it("only counts what he walks of a street", () => {
    // He sets out in the middle of the block and walks away from whoever stands at its other end.
    const [a, b] = [{ x: 30, z: 0 }, { x: 60, z: 80 }].map((p) => snap(corners, geo(p), "foot")!);
    const away = planRoute(corners.graph, a, b)!;
    expect(distToRoute(corners.graph, away, { x: 2, z: 0 })).toBeGreaterThan(25);
    expect(distToRoute(corners.graph, away, { x: 45, z: 0 })).toBeLessThan(5);
    expect(distToRoute(corners.graph, away, { x: 60, z: 110 })).toBeGreaterThan(25);
  });

  it("leads past them even where he remembers that a street was closed", () => {
    const them = { x: 0, z: 4.4 };
    const closed = () => {
      const memory = new Memory();
      for (const e of block.graph.edges) if (e.name === "South Street") memory.learnPlace(e.key, 200, "a fence", { blockedForMs: 3_600_000 });
      return memory;
    };
    const plain = send(block, [-98, 2], them, [walk([98, 2])], { memory: closed() });
    expect(plain.done()).toBe(true);
    expect(plain.seen.closest).toBeGreaterThan(40);
    const asked = send(block, [-98, 2], them, [walk([98, 2])], { memory: closed(), past: geo(them) });
    expect(asked.done()).toBe(true);
    expect(asked.seen.closest).toBeLessThan(3);
  });

  it("is the way he takes, even when another one is shorter", () => {
    const them = { x: 0, z: -64 };
    const plain = send(block, [-98, 2], them, [walk([98, 2])]);
    expect(plain.done()).toBe(true);
    expect(plain.seen.streets).not.toContain("North Street");
    const asked = send(block, [-98, 2], them, [walk([98, 2])], { past: geo(them) });
    expect(asked.done()).toBe(true);
    expect(asked.seen.streets).toContain("North Street");
    expect(asked.seen.closest).toBeLessThan(10);
  });
});

describe("somebody who leans on a wall", () => {
  const box = (x0: number, z0: number, x1: number, z1: number): Vec2[] => [{ x: x0, z: z0 }, { x: x1, z: z0 }, { x: x1, z: z1 }, { x: x0, z: z1 }];

  it("stands in front of it, even if the map has them inside the house", () => {
    for (const z of [8.8, 9, 9.1, 10.5]) {
      const p = outside(corners, { x: 3, z });
      expect(p.x).toBeCloseTo(3, 3);
      expect(p.z).toBeCloseTo(8.7, 3);
      expect(lineOfSight(corners, p, { x: -20, z: 4.4 })).toBe(true);
    }
    // In the open, or in the middle of a house: that is where they are.
    for (const z of [4.4, 8.6, 30]) expect(outside(corners, { x: 3, z })).toEqual({ x: 3, z });
  });

  it("comes out on the street and not in the house next door, or in the yard if that is nearer", () => {
    const row: Polygon[] = [{ outer: box(-10, 0, 0, 12), holes: [] }, { outer: box(0, 0, 10, 12), holes: [box(3, 5, 7, 9)] }];
    for (const [from, to] of [[[0.05, 0.6], [0.05, -0.3]], [[-0.05, 0.6], [-0.05, -0.3]], [[5, 4.6], [5, 5.3]], [[-5, 6], [-5, 6]]]) {
      const p = inTheOpen({ x: from[0], z: from[1] }, row);
      expect([p.x, p.z].map((v) => +v.toFixed(3)), String(from)).toEqual(to);
    }
  });

  it("is greeted like anybody else", () => {
    const s = send(corners, [-40, 4.4], outside(corners, { x: 0, z: 9.4 }), [walk([40, 4.4])], { past: geo({ x: 0, z: 9.4 }) });
    expect(s.done()).toBe(true);
    expect(s.says("Hello!")).toBe(1);
  });
});

describe("walking past somebody who stands still", () => {
  it("leaves them room wherever they stand on the pavement", () => {
    for (const z of [3.6, 4.1, 4.4, 4.8, 5.3]) {
      const s = send(corners, [-40, 4.4], { x: 0, z }, [walk([40, 4.4])]);
      expect(s.done(), `z ${z}`).toBe(true);
      expect(s.seen.closest, `z ${z}`).toBeGreaterThan(0.75);
      expect(s.seen.closest, `z ${z}`).toBeLessThan(3);
      expect(s.seen.side.size, `z ${z}`).toBe(1);
    }
  });

  it("looks at them and says hello, and does not stop for that", () => {
    const them = { x: 0, z: 5.2 };
    const s = send(corners, [-40, 4.4], them, [walk([40, 4.4])]);
    expect(s.run(60, () => s.says("Hello!") > 0)).toBe(true);
    expect(dist2(s.tr.me, them)).toBeLessThan(4.6);
    s.run(0.6);
    const { me } = s.tr;
    expect(Math.abs(angleDelta(me.heading + me.gazeYaw, headingOf(them.x - me.x, them.z - me.z)))).toBeLessThan(0.35);
    expect(me.speed).toBeGreaterThan(0.9);
    expect(s.done()).toBe(true);
    expect(s.says("Hello!")).toBe(1);
  });

  it("says hello across the street when he comes no nearer, but only to whoever waits for him", () => {
    const them = { x: 0, z: -4.4 };
    const s = send(corners, [-40, 4.4], them, [walk([40, 4.4])], { past: geo(them) });
    expect(s.run(60, () => s.says("Hello!") > 0)).toBe(true);
    expect(dist2(s.tr.me, them)).toBeGreaterThan(8);
    expect(dist2(s.tr.me, them)).toBeLessThan(12);
    expect(s.done()).toBe(true);
    expect(s.says("Hello!")).toBe(1);
    const stranger = send(corners, [-40, 4.4], them, [walk([40, 4.4])]);
    expect(stranger.done()).toBe(true);
    expect(stranger.says("Hello!")).toBe(0);
  });

  it("says no more than hello and goodbye to them, whether he walks past or up to them first", () => {
    const them = { x: 0, z: 4.4 };
    for (const [tasks, words] of [
      [[walk([40, 4.4])], ["Hello!"]],
      [[come(them), walk([40, 4.4])], ["Hello! Here I am.", "See you!"]],
      [[walk([-40, -4.4]), come(them), walk([40, 4.4])], ["Hello! Here I am.", "See you!"]],
    ] as Array<[TaskSpec[], string[]]>) {
      const s = send(corners, [-20, 4.4], them, tasks, { past: geo(them) });
      expect(s.done()).toBe(true);
      s.run(5);
      const said = s.events.flatMap((e) => (e.type === "say" ? [e.text] : []));
      expect(said[0]).toMatch(/^I will /);
      expect(said.slice(1)).toEqual(words);
    }
    // On an errand of his own he still says how it went.
    const s = send(corners, [-20, 4.4], { x: -190, z: 4.4 }, [walk([40, 4.4])]);
    expect(s.done()).toBe(true);
    expect(s.says("I made it.")).toBe(1);
  });

  it("has eyes for them and not for the famous clock across the street", () => {
    const them = { x: 0, z: 1 };
    let [looks, near] = [0, 0];
    for (let seed = 1; seed <= 12; seed++) {
      const s = send(clock, [-60, 4.4], them, [walk([40, 4.4])], { past: geo(them), seed });
      const { me } = s.tr;
      s.run(60, () => dist2(me, them) < 10);
      s.run(20, () => {
        near++;
        if (Math.abs(angleDelta(me.heading + me.gazeYaw, headingOf(them.x - me.x, them.z - me.z))) < 0.4) looks++;
        return me.x > them.x - 1.5;
      });
      expect(s.done()).toBe(true);
      expect([s.says("Hello!"), s.says("The Clock")], `seed ${seed}`).toEqual([1, 0]);
    }
    expect(looks / near).toBeGreaterThan(0.62);
  });

  it("points out the famous clock when nobody waits for him there", () => {
    const s = send(clock, [-60, 4.4], { x: -190, z: 4.4 }, [walk([60, 4.4])]);
    expect(s.done()).toBe(true);
    expect(s.says("The Clock")).toBe(1);
  });

  it("does not run into them because it gets narrow right behind them", () => {
    for (const z of [0.4, 0.5, 0.6, 0.7]) {
      const s = send(narrow, [-40, 0], { x: 0, z }, [walk([40, 0])]);
      expect(s.done(), `z ${z}`).toBe(true);
      expect(s.seen.closest, `z ${z}`).toBeGreaterThan(0.6);
      expect(s.seen.side.size, `z ${z}`).toBe(1);
    }
  });
});

describe("walking up to somebody", () => {
  /** How far he has turned away from them. */
  const away = ({ me }: Traveller, p: Vec2) => Math.abs(angleDelta(me.heading, headingOf(p.x - me.x, p.z - me.z)));

  it("stops in front of them, turns to them, greets them and looks at them", () => {
    for (const [from, them] of [[[-40, 4.4], { x: 0, z: 4.4 }], [[40, -4.4], { x: 0, z: 5.2 }], [[-60, -50], { x: 5, z: 3.8 }]] as Array<[Spot, Vec2]>) {
      const s = send(corners, from, them, [come(them)]);
      expect(s.done()).toBe(true);
      expect(dist2(s.tr.me, them)).toBeGreaterThan(1.4);
      expect(dist2(s.tr.me, them)).toBeLessThan(1.8);
      expect(s.seen.closest).toBeGreaterThan(1.4);
      expect(away(s.tr, them)).toBeLessThan(0.1);
      expect(s.events.some((e) => e.type === "say" && e.text.includes("Hello"))).toBe(true);
      expect(s.tr.status).toBe("Standing with you");
      let looks = 0;
      for (let k = 0; k < 40; k++) {
        s.run(0.5);
        if (Math.abs(angleDelta(s.tr.me.heading + s.tr.me.gazeYaw, headingOf(them.x - s.tr.me.x, them.z - s.tr.me.z))) < 0.25) looks++;
      }
      expect(looks).toBeGreaterThan(20);
      expect(dist2(s.tr.me, them)).toBeLessThan(1.8);
    }
  });

  it("goes after them when they have moved in the meantime", () => {
    const s = send(corners, [-40, 4.4], { x: 0, z: 4.4 }, [come({ x: 0, z: 4.4 })], {}, (t) => (t < 12 ? { x: 0, z: 4.4 } : { x: Math.min(14, t - 12), z: 4.4 }));
    expect(s.done()).toBe(true);
    expect(s.there().x).toBeGreaterThan(8);
    expect(dist2(s.tr.me, s.there())).toBeLessThan(2.1);
  });

  it("does not wait for them where they are no longer, and says so nowhere", () => {
    // Their phone has gone: he walks to the spot where they stood.
    const s = send(corners, [-40, 4.4], { x: 0, z: 4.4 }, [come({ x: 0, z: 4.4 }, "player-2")]);
    expect(s.done()).toBe(true);
    expect(dist2(s.tr.me, { x: 0, z: 4.4 })).toBeLessThan(1.8);
  });
});

describe("a quiet street", () => {
  it("has real people in it and nobody else, and fills again at once", () => {
    const tr = new Traveller(corners, { seed: 5, life: BUSY, memory: new Memory() });
    tr.placeAt(geo({ x: 0, z: 4.4 }));
    tr.life.setPlayer(player({ x: 10, z: 4.4 }));
    for (let i = 0; i < 60; i++) tr.step(0.05);
    expect(tr.life.people.length).toBeGreaterThan(5);
    expect(tr.life.cars.length).toBeGreaterThan(0);
    tr.life.setCrowd(QUIET);
    expect(tr.life.people.map((p) => p.id)).toEqual(["player-1"]);
    expect(tr.life.cars).toEqual([]);
    for (let i = 0; i < 200; i++) tr.step(0.05);
    expect(tr.life.people.map((p) => p.id)).toEqual(["player-1"]);
    expect(tr.life.cars).toEqual([]);
    tr.life.setCrowd(BUSY);
    for (let i = 0; i < 30; i++) tr.step(0.05);
    expect(tr.life.people.length).toBeGreaterThan(5);
  });
});
