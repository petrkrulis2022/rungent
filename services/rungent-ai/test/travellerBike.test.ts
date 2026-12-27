import { beforeAll, describe, expect, it } from "vitest";
import { angleDelta, dist2, forward, headingOf, Path, rightOf, type Vec2 } from "../src/traveller/geo";
import { QUIET } from "../src/traveller/life";
import { Memory } from "../src/traveller/memory";
import { snapToGraph } from "../src/traveller/navgraph";
import { planRoute } from "../src/traveller/planner";
import { between, BIKE_SIZE, CAR_SIZE, gapTo } from "../src/traveller/traffic";
import { Traveller, type MissionSpec, type TravellerEvent, type Vehicle } from "../src/traveller/traveller";
import { buildMovePath } from "../src/traveller/walkpath";
import { pointing, pushRound, type Rejoin, type Site } from "../src/traveller/wheeling";
import { isInsideHouse, type World } from "../src/traveller/world";
import { frame, house, street, town, type Spot } from "./town";

const DT = 0.05;

let open: World;
let bend: World;
let alley: World;
let fenced: World;
beforeAll(() => {
  open = town((way) => way(street("Main Street"), [-200, 0], [0, 0], [200, 0]));
  bend = town((way) => way(street("Bent Street", { width: "6" }), [-120, 0], [-20, 0], [-10, 3], [-3, 10], [0, 20], [0, 140]));
  // Between two houses, 5 m apart, and a longer way round them.
  alley = town((way) => {
    way(street("Narrow Lane", { width: "5", sidewalk: "no" }), [-60, 0], [60, 0]);
    way(street("West Street"), [-160, 0], [-60, 0]);
    way(street("East Street"), [60, 0], [160, 0]);
    way(street("Long Way"), [-60, 0], [-60, 90], [60, 90], [60, 0]);
    house(way, -50, -40, 50, -2.6);
    house(way, -50, 2.6, 50, 60);
  });
  // A wall right across the street, and no word about a gate in it.
  fenced = town((way) => {
    way(street("Main Street"), [-200, 0], [0, 0], [200, 0]);
    way({ barrier: "wall", height: "2" }, [3, -30], [3, 30]);
  });
});

const by = (x: number, z: number): MissionSpec => ({ title: "Trip", goal: "Get there", style: "courier", by: "bike", tasks: [{ verb: "go", place: { name: "there", at: frame.toLatLng({ x, z }) } }] });

/** He takes his bike, and a car stands somewhere in front of it: so far ahead on his line, so far beside it, turned by so much. */
function past(world: World, from: Spot, to: Spot, car: { ahead: number; side?: number; turn?: number }) {
  const tr = new Traveller(world, { seed: 3, life: QUIET, memory: new Memory() });
  expect(tr.placeAt(frame.toLatLng({ x: from[0], z: from[1] }))).toBe(true);
  const bike = tr.bringVehicle("bike")!;
  tr.startMission(by(to[0], to[1]));
  const ride = () => tr.legs().find((l) => l.mode === "bike")?.path.path;
  while (tr.t < 60 && !ride()) tr.step(DT);
  const p = ride()!.at(car.ahead);
  const r = rightOf(p.heading);
  const other: Vehicle = { id: "other", kind: "car", x: p.x + r.x * (car.side ?? 0), y: p.y, z: p.z + r.z * (car.side ?? 0), heading: p.heading + (car.turn ?? 0), speed: 0, steer: 0, door: 0 };
  const box = { ...CAR_SIZE, x: other.x, z: other.z, heading: other.heading };
  expect(between({ ...BIKE_SIZE, x: bike.x, z: bike.z, heading: bike.heading }, box), "the car stands on his bike").toBeGreaterThan(0.15);
  tr.vehicles.push(other);

  const seen = { least: Infinity, him: Infinity, slip: 0, pushed: 0, inHouse: 0, sides: new Set<number>(), trouble: [] as string[], onFoot: 0 };
  let was: Vec2 & { heading: number } = tr.me;
  let rode = false;
  const events: TravellerEvent[] = [];
  while (tr.t < 400 && tr.busy) {
    was = { ...tr.me };
    tr.step(DT);
    events.push(...tr.drainEvents());
    const { me } = tr;
    if (me.mode === "bike") {
      rode = true;
      const mine = { ...BIKE_SIZE, x: me.x, z: me.z, heading: me.heading };
      seen.least = Math.min(seen.least, between(mine, box));
      if (isInsideHouse(world, me)) seen.inHouse++;
      if (tr.status === "Pushing the bike past") seen.pushed += DT;
      if (me.pose === "push_bike") {
        // It rolls where it points, and never sideways.
        const f = forward((was.heading + me.heading) / 2);
        if (Math.abs(angleDelta(was.heading, me.heading)) < 0.01) seen.slip = Math.max(seen.slip, Math.abs((me.x - was.x) * -f.z + (me.z - was.z) * f.x));
        if (Math.abs(me.beside) > 0.44) {
          const q = rightOf(me.heading);
          const him = { x: me.x - q.x * me.beside, z: me.z - q.z * me.beside };
          seen.him = Math.min(seen.him, gapTo(him, box));
          if (isInsideHouse(world, him)) seen.inHouse++;
          seen.sides.add(Math.sign(me.beside));
        }
      }
    } else if (rode && dist2(me, { x: to[0], z: to[1] }) > 25) seen.onFoot += DT;
  }
  for (const e of events) if (e.type === "trouble") seen.trouble.push(e.text);
  return { tr, seen, done: tr.mission?.state === "done" };
}

describe("a car stands in front of his bike", () => {
  it("is no reason to leave the bike, whatever way it stands", () => {
    for (const ahead of [3.2, 4, 5.5, 8, 14])
      for (const turn of [-1.2, -0.5, 0, 0.3, 0.9, 1.5]) {
        const { seen, done } = past(open, [-100, 5], [120, 5], { ahead, turn });
        const what = `${ahead} m ahead, turned by ${turn}`;
        expect(done, what).toBe(true);
        expect(seen, what).toMatchObject({ trouble: [], onFoot: 0 });
        expect(seen.least, what).toBeGreaterThan(0.05);
        expect(seen.him, what).toBeGreaterThan(0.2);
        expect(seen.slip, what).toBeLessThan(0.01);
      }
  });

  it("is passed on the saddle from far enough, and by hand from close behind it", () => {
    expect(past(open, [-100, 5], [120, 5], { ahead: 14 }).seen.pushed).toBe(0);
    const close = past(open, [-100, 5], [120, 5], { ahead: 3 }).seen;
    expect(close.pushed).toBeGreaterThan(1);
    expect(close.pushed).toBeLessThan(12);
  });

  it("is passed in a bend, where his line bends round it", () => {
    for (const ahead of [97, 104, 110, 116])
      for (const turn of [-0.6, 0, 0.8]) {
        const { seen, done } = past(bend, [-118, 4], [3, 130], { ahead, turn });
        const what = `${ahead} m ahead, turned by ${turn}`;
        expect(done, what).toBe(true);
        expect(seen, what).toMatchObject({ trouble: [], onFoot: 0 });
        expect(seen.least, what).toBeGreaterThan(0.05);
        expect(seen.him, what).toBeGreaterThan(0.2);
      }
  });

  it("sends him round the block where it fills the lane between two houses, and he never goes through a wall", () => {
    const { seen, done } = past(alley, [-150, 5], [150, 5], { ahead: 130, side: -1.6, turn: 1.4 });
    expect(done).toBe(true);
    expect(seen.pushed).toBe(0);
    expect(seen.trouble.length).toBeGreaterThan(0);
    expect(seen.inHouse).toBe(0);
    expect(seen.least).toBeGreaterThan(0.05);
  });

  it("does not make him afraid of a wall his street leads through", () => {
    for (const ahead of [92, 97, 105]) {
      const { seen, done } = past(fenced, [-100, 5], [120, 5], { ahead, side: 0.6 });
      expect(done, `${ahead} m ahead`).toBe(true);
      expect(seen, `${ahead} m ahead`).toMatchObject({ trouble: [], onFoot: 0 });
    }
  });
});

describe("pushing a bike", () => {
  /** A street to the north, `wide` metres to either side of him, with something standing in it. He himself may walk on the pavement beside it. */
  const site = (wide: number, thing: { x: number; z: number; long: number; wide: number; heading: number }, pavement = 0): Site => {
    const him = (p: Vec2 & { heading: number }, side: number) => ({ x: p.x - rightOf(p.heading).x * 0.45 * side, z: p.z - rightOf(p.heading).z * 0.45 * side });
    const inside = (p: Vec2, r: number) => Math.abs(p.x) < wide - r;
    return {
      at: () => "tight",
      fits: (p, side) => {
        const f = forward(p.heading);
        const ends = [0.85, -0.85].map((l) => ({ x: p.x + f.x * l, z: p.z + f.z * l }));
        const walks = him(p, side);
        return ends.every((q) => inside(q, 0.22)) && inside(walks, 0.25 - pavement) && between({ ...BIKE_SIZE, ...p }, thing) > 0.1 && gapTo(walks, thing) > 0.25;
      },
      end: (p) => (Math.abs(p.x) < 1.2 && p.z < -1 ? { ...p, heading: 0, s: -p.z, d: p.x, cost: 0.3 * Math.abs(p.x) } : null),
      rides: (e: Rejoin) => e.z < thing.z - thing.long - 0.5 || Math.abs(e.x - thing.x) > thing.wide + 0.4,
    };
  };
  const here = { x: 0, z: 0, heading: 0 };

  it("goes straight, turns on the spot, and never slips sideways", () => {
    const push = pushRound(here, 0, [1], site(3, { x: 0, z: -3, long: 1.9, wide: 0.9, heading: 0 }))!;
    expect(push).not.toBeNull();
    expect(push.way.length).toBeLessThan(5);
    expect(push.end.z).toBeLessThan(-0.9);
    // Whoever follows it leg by leg fits everywhere.
    const { fits } = site(3, { x: 0, z: -3, long: 1.9, wide: 0.9, heading: 0 });
    let from: Vec2 = here;
    for (const to of push.way) {
      const heading = pointing(from, to);
      for (let k = 0; k <= 1; k += 0.1) expect(fits({ x: from.x + (to.x - from.x) * k, z: from.z + (to.z - from.z) * k, heading }, 1)).toBe(true);
      from = to;
    }
  });

  it("points away from where it goes when it is pulled backwards", () => {
    expect(pointing({ x: 0, z: 0 }, { x: 0, z: 2, back: true })).toBeCloseTo(0, 6);
    expect(Math.abs(angleDelta(pointing({ x: 0, z: 0 }, { x: 0, z: 2, back: false }), Math.PI))).toBeCloseTo(0, 6);
  });

  it("is done from the side where there is room for him", () => {
    // The car leaves a gap on the right that is just wide enough for the bike. He can only walk on the pavement beside it.
    const car = { x: -0.6, z: -3, long: 1.9, wide: 0.9, heading: 0 };
    const push = pushRound(here, 0, [1, -1], site(1.6, car, 1.5))!;
    expect(push.side).toBe(-1);
    expect(push.way.some((p) => p.back)).toBe(false);
    // From the other side it would take him more than twice as long.
    expect(pushRound(here, 0, [1], site(1.6, car, 1.5))!.cost).toBeGreaterThan(2 * push.cost);
    // Where both sides are as good, he stays on his favourite one.
    expect(pushRound(here, 0, [1, -1], site(3, { ...car, x: 0 }))!.side).toBe(1);
    expect(pushRound(here, 0, [-1, 1], site(3, { ...car, x: 0 }))!.side).toBe(-1);
  });

  it("starts with a pull backwards where it cannot be turned", () => {
    // Its wheel almost touches what stands in front of it.
    const wall = { x: 0, z: -1.38, long: 0.45, wide: 1, heading: 0 };
    const push = pushRound(here, 0, [1], site(2.6, wall))!;
    expect(push).not.toBeNull();
    expect(push.way[0].back).toBe(true);
    expect(push.way[0].z).toBeGreaterThan(0.2);
  });

  it("is not begun where there is no way through", () => {
    expect(pushRound(here, 0, [1, -1], site(1.6, { x: 0, z: -3, long: 0.3, wide: 1.6, heading: 0 }))).toBeNull();
  });
});

describe("what he parked last time", () => {
  /** He comes back to this world, and these are the places where he left his bike and his car. */
  const back = (world: World, from: Spot, left: Record<string, { at: Spot; headingDeg: number; altM?: number }>) => {
    const memory = new Memory();
    for (const [id, { at, ...rest }] of Object.entries(left)) memory.data.parked[id] = { ...frame.toLatLng({ x: at[0], z: at[1] }), ...rest };
    const tr = new Traveller(world, { seed: 3, life: QUIET, memory });
    expect(tr.placeAt(frame.toLatLng({ x: from[0], z: from[1] }))).toBe(true);
    tr.recallVehicles();
    return (kind: Vehicle["kind"]) => tr.vehicles.find((v) => v.kind === kind)!;
  };

  it("stands where he left it, and at the next kerb if no street leads there any more", () => {
    const find = back(bend, [-60, 4], { "my-bike": { at: [-50, 32], headingDeg: 90 }, "my-car": { at: [-90, 1.7], headingDeg: 85 } });
    expect(Math.abs(find("bike").z)).toBeLessThan(4);
    expect(Math.abs(find("bike").x + 50)).toBeLessThan(15);
    expect(dist2(find("car"), { x: -90, z: 1.7 })).toBeLessThan(0.01);
    expect(find("car").heading).toBeCloseTo((85 * Math.PI) / 180, 6);
  });

  it("stands on the bridge if he left it there, and not on the road below", () => {
    const cut = town(
      (way) => {
        way(street("High Street"), [-120, 0], [-30, 0]);
        way(street("High Street", { bridge: "yes", layer: "1" }), [-30, 0], [30, 0]);
        way(street("High Street"), [30, 0], [120, 0]);
        way(street("Low Road"), [0, -120], [0, 120]);
        way(street("Way Up"), [0, 120], [120, 120], [120, 0]);
      },
      (p) => (Math.abs(p.x) < 22 ? 192 : 200),
    );
    const up = back(cut, [-60, 5], { "my-bike": { at: [1, 2], headingDeg: 90, altM: 200 } })("bike");
    const down = back(cut, [-60, 5], { "my-bike": { at: [1, 2], headingDeg: 0, altM: 192 } })("bike");
    expect(up.y).toBeCloseTo(200, 0);
    expect(down.y).toBeCloseTo(192, 0);
    for (const v of [up, down]) expect(dist2(v, { x: 1, z: 2 })).toBeLessThan(0.01);
  });
});

describe("the line he rides along", () => {
  /** It, how much it turns altogether, and how much at one point at the most. */
  function lineFor(world: World, from: Spot, to: Spot) {
    const [a, b] = [from, to].map(([x, z]) => snapToGraph(world.graph, { x, z }, "bike")!);
    const { path } = buildMovePath(world, planRoute(world.graph, a, b, { mode: "bike" })!);
    const { pts } = path;
    const headings = pts.slice(1).map((p, i) => headingOf(p.x - pts[i].x, p.z - pts[i].z));
    const turns = headings.slice(1).map((h, i) => Math.abs(angleDelta(headings[i], h)));
    return { path, turned: turns.reduce((sum, t) => sum + t, 0), sharpest: Math.max(...turns) };
  }

  it("goes through the opening of an archway, and does not swing out in front of the house beside it", () => {
    const front = street("Front Street", { width: "8", sidewalk: "no" });
    const world = town((way) => {
      // As on real maps: the archway begins a little behind the front of the house.
      way(front, [-60, 0], [-5.4, 0]);
      way({ ...front, tunnel: "building_passage" }, [-5.4, 0], [5, 0]);
      way(front, [5, 0], [60, 0]);
      house(way, -6.6, -20, 6.4, 20);
    });
    const { path, turned, sharpest } = lineFor(world, [-55, 0], [55, 0]);
    expect(sharpest).toBeLessThan(0.7);
    expect(turned).toBeLessThan(3.5);
    for (const p of path.pts) if (isInsideHouse(world, p)) expect(Math.abs(p.z)).toBeLessThan(1.05);
  });

  it("turns back in one clean bend where two ways meet at a sharp corner", () => {
    const track = { highway: "cycleway", width: "3", surface: "asphalt" };
    const world = town((way) => {
      way(track, [-60, -6], [0, 0]);
      way(track, [0, 0], [-60, 8]);
      way(track, [0, 0], [40, 0]);
    });
    const { path, turned } = lineFor(world, [-55, -5.5], [-55, 7.3]);
    expect(turned).toBeLessThan(5);
    path.pts.slice(1).forEach((p, i) => expect(dist2(p, path.pts[i])).toBeGreaterThan(0.2));
  });

  it("does not keep him going round in circles, however crooked it is", () => {
    for (const [step, side] of [[0.6, 1], [0.5, 1.4], [0.3, 0.8], [0.8, 2], [0.4, 2]]) {
      const tr = new Traveller(open, { seed: 3, life: QUIET, memory: new Memory() });
      tr.placeAt(frame.toLatLng({ x: -100, z: 5 }));
      tr.bringVehicle("bike");
      tr.startMission(by(120, 5));
      while (tr.t < 60 && tr.me.mode !== "bike") tr.step(DT);
      const line = tr.legs().find((l) => l.mode === "bike")!.path as { path: Path };
      const { pts } = line.path;
      const i = pts.findIndex((p) => p.x > -40);
      const crooked = Array.from({ length: Math.floor(12 / step) }, (_, k) => ({ x: pts[i].x + k * step, y: pts[i].y, z: pts[i].z + (k % 2 ? side : -side) }));
      line.path = new Path([...pts.slice(0, i), ...crooked, ...pts.filter((p) => p.x > pts[i].x + 13)]);
      while (tr.t < 300 && tr.busy) tr.step(DT);
      expect(tr.mission?.state, `a corner every ${step} m, ${side} m to each side`).toBe("done");
    }
  });
});
