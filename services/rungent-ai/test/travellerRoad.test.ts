import { beforeAll, describe, expect, it } from "vitest";
import { angleDelta, dist2, forward, rightOf, type Vec2 } from "../src/traveller/geo";
import { inTheBack, QUIET, StreetLife, type Presence } from "../src/traveller/life";
import { Memory } from "../src/traveller/memory";
import { covered, type ObstacleKind } from "../src/traveller/moves";
import { drivesOn, snapToGraph, type GEdge } from "../src/traveller/navgraph";
import { planRoute } from "../src/traveller/planner";
import { bendAt, between, BIKE_SIZE, CAR_SIZE, gapTo, giveWay, meet, passBy, PERSON_SIZE, press, scrapes, type Body, type Met, type Mover } from "../src/traveller/traffic";
import { Traveller, type MissionSpec, type TravellerEvent, type TravellerOptions } from "../src/traveller/traveller";
import { lengthOf, rolled, turnInRoad, type CarPose } from "../src/traveller/turning";
import { buildMovePath } from "../src/traveller/walkpath";
import { isInsideHouse, type World } from "../src/traveller/world";
import { driver, frame, house, rim, street, town, type Spot, type Way } from "./town";

const DT = 0.05;

/**
 * Main Street from west to east. Its middle part runs between two houses, so close
 * that whatever stands across it closes it. North of it is a street round the
 * block, and there is a loop at each end where a car can turn.
 */
let block: World;
/** The same street without the way round the block: who does not get through here has to walk. */
let single: World;
beforeAll(() => {
  const main = (way: Way) => {
    way(street("Main Street"), [-300, 0], [-200, 0], [-60, 0]);
    way(street("Main Street", { width: "5", sidewalk: "no" }), [-60, 0], [60, 0]);
    way(street("Main Street"), [60, 0], [150, 0], [200, 0], [300, 0]);
    house(way, -50, -40, 50, -3.4);
    house(way, -50, 3.4, 50, 40);
  };
  block = town((way) => {
    main(way);
    way(street("West Street"), [-60, 0], [-60, -90]);
    way(street("High Street"), [-60, -90], [60, -90]);
    way(street("East Street"), [60, -90], [60, 0]);
    way(street("West Loop"), [-300, 0], [-300, -90], [-60, -90]);
    way(street("East Loop"), [300, 0], [300, -90], [60, -90]);
    way(street("Blind Alley"), [150, 0], [150, 80]);
    way(street("Lost Lane"), [-150, 60], [-150, 110]);
  });
  single = town((way) => {
    main(way);
    way(street("West Loop"), [-300, 0], [-300, -90], [-200, -90], [-200, 0]);
    way(street("East Loop"), [300, 0], [300, -90], [200, -90], [200, 0]);
  });
});

const place = (x: number, z: number, name = "there") => ({ name, at: frame.toLatLng({ x, z }) });
const go = (x: number, z: number, more: Partial<MissionSpec> = {}): MissionSpec => ({ title: "Trip", goal: "Get there", style: "stroll", tasks: [{ verb: "go", place: place(x, z) }], ...more });

/** Somebody who set out on wheels, and a clock that watches every step. */
function ride(world: World, from: Spot, spec: MissionSpec, opts: TravellerOptions = {}) {
  const by = spec.by as "car" | "bike";
  const tr = new Traveller(world, { seed: 5, life: QUIET, memory: new Memory(), ...opts });
  expect(tr.placeAt(frame.toLatLng({ x: from[0], z: from[1] }))).toBe(true);
  tr.bringVehicle(by);
  const vehicle = tr.vehicles.find((v) => v.kind === by)!;
  tr.startMission(spec);
  const events: TravellerEvent[] = [];
  const seen = { back: 0, touched: 0, turnedStanding: 0, circle: Infinity, sideways: 0, thrown: 0, streets: new Set<string>(), status: new Set<string>(), inHouse: 0 };
  const size = by === "car" ? CAR_SIZE : { long: 0.85, wide: 0.22 };
  let last = tr.me.heading;
  let was: (Vec2 & { on: string }) | null = null;
  const run = (seconds: number, until: () => boolean = () => false) => {
    const end = tr.t + seconds;
    while (tr.t < end && !until()) {
      tr.step(DT);
      events.push(...tr.drainEvents());
      const { me } = tr;
      seen.status.add(tr.status);
      if (me.mode !== "foot") {
        if (me.speed < 0) seen.back -= me.speed * DT;
        const turned = Math.abs(angleDelta(last, me.heading));
        if (Math.abs(me.speed) < 0.05) seen.turnedStanding += turned;
        // What he feels in a bend, in m/s².
        else seen.thrown = Math.max(seen.thrown, (turned / DT) * Math.abs(me.speed));
        const moved = was && was.on === me.mode ? dist2(was, me) : 0;
        if (moved > 0.01) {
          // The circle it is driving, and how far its middle goes sideways per metre: a little of that is right, as only the front wheels turn.
          if (turned > 0.004) seen.circle = Math.min(seen.circle, moved / turned);
          const f = forward((last + angleDelta(last, me.heading) / 2 + 2 * Math.PI) % (2 * Math.PI));
          if (moved > 0.03) seen.sideways = Math.max(seen.sideways, Math.abs((me.x - was!.x) * -f.z + (me.z - was!.z) * f.x) / moved);
        }
        const corners = rim(me, size);
        if (corners.some((p) => isInsideHouse(world, p))) seen.inHouse++;
        for (const o of tr.obstacles) if (corners.some((p) => covered(o, p, p, -0.05))) seen.touched++;
        const e = snapToGraph(world.graph, me, by, 12)?.edge.name;
        if (e) seen.streets.add(e);
      }
      last = me.heading;
      was = { x: me.x, z: me.z, on: me.mode };
    }
    return until();
  };
  const finished = () => tr.mission !== null && tr.mission.state !== "running";
  const chose = () => events.flatMap((e) => (e.type === "decision" && e.decision.kind === "obstacle" ? [e.decision.chosen] : []));
  /** Something is put before him as soon as he gets there. */
  const blocked = (x: number, kind: ObstacleKind) => {
    expect(run(200, () => tr.me.mode === by && tr.me.x > x), "never got there").toBe(true);
    const o = tr.dropObstacle(kind, 18)!;
    expect(o, kind).not.toBeNull();
    return o;
  };
  return { tr, vehicle, run, seen, events, finished, chose, blocked };
}

const met = (over: Partial<Omit<Met, "body">> & { body?: Partial<Body> }): Met => ({
  at: 12,
  side: 0,
  long: CAR_SIZE.long,
  wide: CAR_SIZE.wide,
  speed: 0,
  drift: 0,
  facing: 1,
  ...over,
  body: { id: "it", kind: "thing", x: 0, y: 0, z: 0, heading: 0, speed: 0, ...CAR_SIZE, ...over.body },
});

describe("getting past what stands in the road", () => {
  const me = { ...CAR_SIZE, give: 0 };
  const room = { left: 3, right: 0.4 };

  it("steers round it in time, on the side where there is room", () => {
    const pass = passBy(me, [met({ at: 14, side: 0.8 })], room);
    expect(pass.stop).toBe(Infinity);
    expect(pass.give).toBeLessThan(-0.8);
    expect(0.8 - pass.give - 2 * CAR_SIZE.wide).toBeGreaterThan(0.12);
  });

  it("says how far to go back when it stands too close to it, and from there it works", () => {
    const close = passBy(me, [met({ at: 4.4 })], room);
    expect(close.stop).toBeLessThan(0.1);
    expect(close.behind!.body.id).toBe("it");
    expect(close.short).toBeGreaterThan(1);
    expect(close.short).toBeLessThan(8);
    const back = passBy(me, [met({ at: 4.4 + close.short + 0.8 })], room);
    expect(back.stop).toBe(Infinity);
    expect(back.short).toBe(0);
  });

  it("knows that a car which steers for a point ahead is not there yet", () => {
    // Two metres behind it, with the line already leading past it on the left.
    const ahead = met({ at: 6, side: 2.1 });
    const steering = { ...CAR_SIZE, give: -2.1, swing: 0.3, bend: 0.2, ease: 4 };
    expect(passBy(steering, [ahead], room).stop).toBe(Infinity);
    expect(passBy({ ...steering, off: 0, lead: 5 }, [ahead], room).stop).toBeLessThan(2);
  });

  it("lets a car go on whose nose is clear already", () => {
    const ahead = met({ at: 4.4, side: 1.6 });
    expect(passBy({ ...me, yaw: 0 }, [ahead], { left: 0.1, right: 0 }).stop).toBeLessThan(1);
    expect(passBy({ ...me, yaw: -0.3, bend: 0.1, swing: 0.45 }, [ahead], room).stop).toBe(Infinity);
  });

  it("tells how far apart two bodies are, whichever way they stand", () => {
    const car = { x: 0, z: 0, heading: 0, ...CAR_SIZE };
    expect(between(car, { ...car, z: -5 })).toBeCloseTo(5 - 2 * CAR_SIZE.long, 5);
    expect(between(car, { ...car, x: 3 })).toBeCloseTo(3 - 2 * CAR_SIZE.wide, 5);
    expect(between(car, { ...car, x: 3, heading: Math.PI / 2 })).toBeCloseTo(3 - CAR_SIZE.wide - CAR_SIZE.long, 5);
    expect(between(car, { ...car, x: 1 })).toBeLessThan(0);
    const post = met({ at: 2.2, body: { x: 0, z: -2.2, long: 0.1, wide: 0.1 }, long: 0.1, wide: 0.1 });
    expect(scrapes(car, { ...car, z: -0.2 }, [post])).toBe(post);
    expect(scrapes(car, { ...car, z: 0.2 }, [post])).toBeUndefined();
  });

  it("stays out until all of it has gone by, not only its first half", () => {
    const beside = (at: number) => passBy({ ...CAR_SIZE, give: -1.8 }, [met({ at, side: 1.8 })], { left: 4, right: 1 });
    for (let at = 3; at > -2 * CAR_SIZE.long - 0.4; at -= 0.5) expect(beside(at).give, `${at} m ahead`).toBeLessThan(-1.7);
    expect(beside(-2 * CAR_SIZE.long - 0.6).give).toBe(0);
  });

  it("does not go back for nothing when there is no room beside it at all", () => {
    const pass = passBy(me, [met({ at: 4.4 })], { left: 0.5, right: 0.4 });
    expect(pass.behind).not.toBeNull();
    expect(pass.short).toBe(0);
  });

  it("does not drive round somebody who walks across further ahead: they are let over", () => {
    const person = (over: Partial<Omit<Met, "body">>) => met({ at: 20, ...PERSON_SIZE, body: { kind: "person", ...PERSON_SIZE }, ...over });
    const driving = { ...me, speed: 7 };
    // Gone before he is there.
    expect(passBy(driving, [person({ side: -0.9, drift: 1.2 })], room)).toMatchObject({ give: 0, stop: Infinity, max: Infinity });
    // Right in front of him by then, so he eases off.
    const slower = passBy(driving, [person({ side: -3, drift: 1.2 })], room);
    expect(slower).toMatchObject({ give: 0, stop: Infinity });
    expect(slower.max).toBeGreaterThan(3);
    expect(slower.max).toBeLessThan(6);
    // Whoever only stands there is driven round.
    expect(passBy(driving, [person({ side: 0.5 })], room).give).toBeLessThan(-1);
  });

  it("stays in its lane when the whole street is closed: beside it there is nothing to be gained", () => {
    const wall = met({ at: 14, long: 3, wide: 4 });
    const pass = passBy(me, [wall], { left: 3, right: 0.4 });
    expect(pass.give).toBe(0);
    expect(pass.behind).toBe(wall);
    expect(pass.stop).toBeLessThan(10);
    // The same thing with a gap beside it is worth a swing.
    expect(passBy(me, [met({ at: 14, long: 3, wide: 2, side: 1.4 })], { left: 3, right: 0.4 }).give).toBeLessThan(-1);
  });

  it("counts the room beside the thing, not the room where the car is now", () => {
    const wide = { left: 3, right: 3 };
    expect(passBy(me, [met({ at: 14 })], wide).stop).toBe(Infinity);
    expect(passBy(me, [met({ at: 14, room: { left: 0.4, right: 0.2 } })], wide).stop).toBeLessThan(12);
  });

  it("sees roadworks that reach into the lane although their middle is far beside it", () => {
    const line = Array.from({ length: 24 }, (_, i) => ({ x: 0, z: -i }));
    const works: Body = { id: "works", kind: "thing", x: 6.2, y: 0, z: -10, heading: 0, speed: 0, long: 2.6, wide: 5.6 };
    const m = meet(line, works)!;
    expect(m).not.toBeNull();
    expect(m.at).toBeCloseTo(10, 1);
    expect(m.side - m.wide).toBeLessThan(CAR_SIZE.wide);
    expect(meet(line, { ...works, x: 30 })).toBeNull();
  });
});

describe("a foot on the pedals", () => {
  const drive = (want: (t: number) => number, v: number, seconds: number) => {
    const foot = { pedal: 0, freeS: 0 };
    const speeds = [v];
    for (let t = 0; t < seconds; t += DT) speeds.push((v = press(foot, v, want(t), DT, 1.9, 4.5)));
    return speeds;
  };

  it("brakes evenly, even if what it goes by comes in steps", () => {
    const v = drive((t) => 6 - Math.floor(t * 2) * 0.8, 6, 3.5);
    const a = v.slice(1).map((x, i) => (x - v[i]) / DT);
    expect(Math.max(...a.slice(1).map((x, i) => Math.abs(x - a[i])))).toBeLessThan(0.7);
    expect(v.at(-1)).toBeLessThan(1.5);
  });

  it("stops at once if it has to, and then stands", () => {
    const v = drive(() => 0, 7, 3);
    expect(v[1]).toBeCloseTo(7 - 4.5 * DT, 5);
    expect(v.at(-1)).toBe(0);
  });

  it("moves off when it has looked free for a moment, not into every gap", () => {
    expect(Math.max(...drive((t) => (Math.floor(t / 0.3) % 2 ? 0 : 2), 0, 6))).toBe(0);
    const off = drive(() => 2, 0, 3);
    const first = off.findIndex((x) => x > 0) * DT;
    expect(first).toBeGreaterThan(0.4);
    expect(first).toBeLessThan(0.7);
    expect(off.at(-1)).toBeGreaterThan(1.7);
  });

  it("turns the wheels less the faster it goes", () => {
    expect(bendAt(1, 0.27)).toBe(0.27);
    expect(bendAt(-1, 0.27)).toBe(0.27);
    expect(bendAt(0, 0.27)).toBe(0.27);
    expect(bendAt(8, 0.27) * 64).toBeLessThan(4);
  });
});

describe("who goes first", () => {
  const line = (x: number, z: number, h: number) => Array.from({ length: 24 }, (_, i) => ({ x: x + forward(h).x * i, z: z + forward(h).z * i }));
  const car = (id: string, over: Partial<Mover>): Mover => ({ id, speed: 0, waitedS: 0, line: [], ...CAR_SIZE, ...over });

  it("is the one that gets there first", () => {
    const north = car("n", { speed: 5, line: line(0, 6, 0) });
    const east = car("e", { speed: 5, line: line(-14, 0, Math.PI / 2) });
    expect(giveWay(north, east)).toBe(Infinity);
    expect(giveWay(east, north)).toBeLessThan(12);
  });

  it("is the one the other one waits for, however long that one has been standing", () => {
    const north = car("n", { line: line(0, 6, 0), waitedS: 30 });
    const stuck = car("e", { line: line(-5, 0, Math.PI / 2), behind: "n" });
    expect(giveWay(north, stuck)).toBe(Infinity);
  });

  it("is not the one that has a corner to turn before it gets there", () => {
    const north = car("n", { speed: 5, line: line(0, 11, 0) });
    const straight = car("e", { speed: 6, line: line(-10, 0, Math.PI / 2).map((p) => ({ ...p, h: Math.PI / 2 })) });
    expect(giveWay(north, straight)).toBeLessThan(12);
    const turns = car("e", { speed: 6, line: straight.line.map((p, i) => (i < 9 ? p : { x: -2, z: i - 9, h: Math.PI })) });
    expect(giveWay(north, turns)).toBe(Infinity);
    expect(giveWay(turns, north)).toBeLessThan(12);
  });

  it("stays the same until that one is through or stands still: nobody thinks again on the way", () => {
    for (const asked of ["ne", "en"]) {
      const life = new StreetLife(single, () => 0.5, QUIET);
      const north = car("n", { speed: 5, line: line(0, 9, 0) });
      const east = car("e", { speed: 5, line: line(-12, 0, Math.PI / 2) });
      Object.assign(life, { movers: [north, east] });
      const goes = () => [...asked].filter((id) => life.yieldOn(id === "n" ? north : east) === Infinity).join();
      expect(goes(), asked).toBe("n");
      // Now the other one would be there first. But that one is already waiting.
      north.speed = 2;
      east.speed = 9;
      expect(giveWay(east, north), asked).toBe(Infinity);
      expect(goes(), asked).toBe("n");
      north.speed = 0;
      expect(goes(), asked).toBe("e");
    }
  });
});

describe("other drivers", () => {
  /** A street with one car in it, watched from the pavement. */
  function alone(world: World, x: number, still: Body[] = []) {
    let seed = 7;
    const life = new StreetLife(world, () => ((seed = (seed * 16807) % 2147483647) % 1000) / 1000, QUIET);
    life.cars.push(driver(world, x));
    life.still = still;
    const me: Presence = { x: x + 6, y: 200, z: 5.5, heading: 0, speed: 0, on: null, waitingAt: null, mode: "foot", parked: false, line: [], waitedS: 0, behind: null };
    const car = life.cars[0];
    const seen = { back: 0, least: Infinity, nearMe: Infinity };
    const run = (seconds: number, until: () => boolean = () => false) => {
      const end = life.t + seconds;
      while (life.t < end && !until()) {
        life.step(DT, me);
        if (car.speed < 0) seen.back -= car.speed * DT;
        for (const s of still) seen.least = Math.min(seen.least, between({ ...car, ...CAR_SIZE }, s));
        seen.nearMe = Math.min(seen.nearMe, gapTo(me, { ...car, ...CAR_SIZE }) - PERSON_SIZE.wide);
      }
      return until();
    };
    return { life, car, me, run, seen };
  }
  const parked = (x: number, z: number): Body => ({ id: "parked", kind: "thing", x, y: 200, z, heading: Math.PI / 2, speed: 0, ...CAR_SIZE });

  it("get past a parked car from any distance, without a scratch", () => {
    for (const gap of [0.7, 1.5, 2.5, 4, 6, 10, 16])
      for (const z of [1.75, 2.4]) {
        const what = `${gap} m behind it, ${z} m from the middle`;
        const { car, run, seen } = alone(single, -200, [parked(-200 + 2 * CAR_SIZE.long + gap, z)]);
        expect(run(40, () => car.x > -185 + gap), what).toBe(true);
        expect(seen.least, what).toBeGreaterThan(0.05);
        expect(seen.back, what).toBeLessThan(12);
        if (gap < 1) expect(seen.back, what).toBeGreaterThan(2);
        if (gap > 5) expect(seen.back, what).toBe(0);
      }
  });

  it("slow down before a corner, not in it", () => {
    const { car, run } = alone(block, 240);
    let last = car.heading;
    let turned = 0;
    let thrown = 0;
    run(60, () => {
      const by = Math.abs(angleDelta(last, car.heading));
      last = car.heading;
      turned += by;
      thrown = Math.max(thrown, (by / DT) * car.speed);
      return turned > 3;
    });
    expect(turned).toBeGreaterThan(3);
    expect(thrown).toBeLessThan(6);
  });

  it("roll on their wheels, also backwards: never sideways", () => {
    const { car, run } = alone(single, -200, [parked(-195.4, 1.75)]);
    let last = { x: car.x, z: car.z };
    let worst = 0;
    run(40, () => {
      const f = forward(car.heading);
      const across = Math.abs((car.x - last.x) * -f.z + (car.z - last.z) * f.x);
      worst = Math.max(worst, across);
      last = { x: car.x, z: car.z };
      return car.x > -185;
    });
    expect(car.x).toBeGreaterThan(-185);
    expect(worst).toBeLessThan(0.004);
  });

  it("keep their side of the road where it divides, and so does he: nobody meets anybody head-on there", () => {
    // As on real maps: both carriageways begin in the middle of the street.
    const quay = town((way) => {
      way(street("Main Street", { width: "6.2" }), [-200, 0], [0, 0]);
      way(street("Main Street", { width: "3.1", oneway: "yes" }), [0, 0], [20, 4], [60, 6], [200, 6]);
      way(street("Main Street", { width: "3.1", oneway: "yes" }), [200, -6], [60, -6], [20, -4], [0, 0]);
      way(street("East End"), [200, 6], [200, -6]);
      way(street("West Loop"), [-200, 0], [-200, -60], [-120, -60], [-120, 0]);
    });
    const { graph } = quay;
    const line = (from: Vec2, to: Vec2) => {
      const [a, b] = [from, to].map((p) => snapToGraph(graph, p, "car")!);
      return buildMovePath(quay, planRoute(graph, a, b, { mode: "car" })!).path.pts.filter((p) => p.x > -40 && p.x < 80);
    };
    const back = line({ x: 150, z: -6 }, { x: -100, z: 0 });
    for (const p of line({ x: -100, z: 0 }, { x: 150, z: 6 })) expect(Math.min(...back.map((q) => dist2(p, q))), `at ${p.x.toFixed(0)}`).toBeGreaterThan(2.8);

    const { life, car, run } = alone(quay, -50);
    const { nodes } = graph;
    const e = graph.edges.find((q) => q.carDir !== 0 && nodes[q.a].z < 0 && nodes[q.b].z < 0 && Math.min(nodes[q.a].x, nodes[q.b].x) <= 50 && Math.max(nodes[q.a].x, nodes[q.b].x) > 50)!;
    const from = nodes[e.a].x > nodes[e.b].x ? e.a : e.b;
    const at = { x: 50, y: 200, z: -5.5 };
    const other = { ...car, ...at, id: "car-2", heading: -Math.PI / 2, edge: e.id, from, along: nodes[from].x - at.x + 2.6, line: [at], past: [] };
    life.cars.push(other);
    let least = Infinity;
    let slowest = Infinity;
    const gone = run(30, () => {
      least = Math.min(least, between({ ...car, ...CAR_SIZE }, { ...other, ...CAR_SIZE }));
      if (life.t > 5) slowest = Math.min(slowest, car.speed, other.speed);
      return car.x > 40 && other.x < -40;
    });
    expect(gone).toBe(true);
    expect(least).toBeGreaterThan(0.5);
    expect(slowest).toBeGreaterThan(3);
  });

  it("back up past what stands beside them, and only wait for what is behind", () => {
    const size = CAR_SIZE;
    const thing = (at: number, side: number) => met({ at, side, long: 1, wide: 1 });
    // The middle of the thing is as far back as its rear is: beside it, not behind it.
    expect(inTheBack(thing(1.5, 2), size)).toBe(false);
    expect(inTheBack(thing(size.long + 1.5, 0.5), size)).toBe(true);
    expect(inTheBack(thing(size.long + 1.5, size.wide + 1.5), size)).toBe(false);
    expect(inTheBack(thing(size.long + 3, 0), size)).toBe(false);
  });

  it("turn away from a street that is closed from wall to wall", () => {
    const wall: Body = { id: "wall", kind: "thing", x: -10, y: 200, z: 0, heading: Math.PI / 2, speed: 0, long: 0.2, wide: 3.4 };
    const { car, me, run, seen } = alone(block, -45, [wall]);
    Object.assign(me, { x: -30, z: 2.9 });
    expect(run(60, () => car.x < -52)).toBe(true);
    expect(seen.least).toBeGreaterThan(0.05);
    expect(seen.back).toBeGreaterThan(5);
  });

  it("do not turn round where the nose would swing into the corner of a house", () => {
    for (const x of [-54, -53, -52, -51]) {
      const { car, me, run } = alone(block, x, [{ id: "wall", kind: "thing", x: x + 5, y: 200, z: 0, heading: Math.PI / 2, speed: 0, long: 0.2, wide: 3.4 }]);
      Object.assign(me, { x: x - 6 });
      let touched = 0;
      expect(run(40, () => (rim(car).some((p) => isInsideHouse(block, p)) && touched++, car.x < x - 9)), `from ${x}`).toBe(true);
      expect(touched, `from ${x}`).toBe(0);
    }
  });

  it("get out of a closed street one after the other, without a scratch and without standing there for ever", () => {
    const wall: Body = { id: "wall", kind: "thing", x: 0, y: 200, z: 0, heading: Math.PI / 2, speed: 0, long: 0.2, wide: 3.4 };
    const { life, me, run } = alone(single, -8, [wall]);
    for (const [i, x] of [-14, -20, -26].entries()) life.cars.push({ ...driver(single, x), id: `car-${i + 2}` });
    // From the pavement further back, where he sees them all and is in nobody's way.
    Object.assign(me, { x: -75, z: -5.5 });
    const cars = [...life.cars];
    const inside = new Set(cars);
    const stood = new Map(cars.map((c) => [c.id, 0]));
    let longest = 0;
    let least = Infinity;
    const out = () => {
      for (const c of [...inside]) if (c.x < -60 || !life.cars.includes(c)) inside.delete(c);
      const here = [...inside];
      for (const [i, a] of here.entries()) {
        stood.set(a.id, Math.abs(a.speed) < 0.1 ? stood.get(a.id)! + DT : 0);
        longest = Math.max(longest, stood.get(a.id)!);
        for (const b of [wall, ...here.slice(i + 1)]) least = Math.min(least, between(a, b));
      }
      return !inside.size;
    };
    expect(run(240, out)).toBe(true);
    expect(least).toBeGreaterThan(0);
    expect(longest).toBeLessThan(75);
  });

  it("back out where they cannot turn round after all, and do not change their mind for ever", () => {
    // In the lane beside it a second car: there would be room for the turn if that one were not there.
    const wall: Body = { id: "wall", kind: "thing", x: -190, y: 200, z: 0, heading: Math.PI / 2, speed: 0, long: 0.2, wide: 5 };
    const { life, car, run, seen } = alone(single, -200, [wall]);
    // It wanted to turn round, and stands as it stood.
    const e = single.graph.edges[car.edge];
    Object.assign(car, { from: e.a === car.from ? e.b : e.a, along: e.len - car.along, waitedS: 100 });
    life.still = [wall, parked(-196, -1.9), parked(-200.5, -1.9)];
    const was = car.from;
    expect(run(2, () => car.back > 0)).toBe(true);
    expect(car.from).not.toBe(was);
    expect(run(60, () => car.x < -215)).toBe(true);
    expect(seen.least).toBeGreaterThan(0);
  });

  it("look where the tail goes, also at the end of the street they came from", () => {
    // Backing out to the corner at -300, and somebody has parked right behind it.
    const behind = parked(-304, 1.75);
    const { car, run, seen } = alone(single, -290, [behind]);
    Object.assign(car, { back: 40, past: [] });
    run(15);
    expect(seen.back).toBeGreaterThan(5);
    expect(seen.least).toBeGreaterThan(0);
  });

  it("drive on when there is no room to back up any further", () => {
    // Somebody stands right behind it. Ten centimetres are not worth a wait, a few metres are worth a short one.
    for (const [back, seconds] of [[0.1, 3], [5, 9]] as const) {
      const { car, run } = alone(single, -190, [parked(-190 - 2 * CAR_SIZE.long - 0.9, 1.75)]);
      Object.assign(car, { back, along: car.along - 2.6 });
      expect(run(seconds, () => car.x > -188), `${back} m`).toBe(true);
    }
  });

  it("find their way back round a sharp corner, also when nobody saw them come from there", () => {
    // It has just turned into West Street, and the car in front of it wants to come back as far as the corner.
    const { car, me, run } = alone(block, -70);
    const { nodes, edges } = block.graph;
    const e = edges.find((q) => q.name === "West Street" && [q.a, q.b].some((n) => dist2(nodes[n], { x: -60, z: 0 }) < 1))!;
    const from = dist2(nodes[e.a], { x: -60, z: 0 }) < 1 ? e.a : e.b;
    const x = -60 + e.width / 4;
    Object.assign(car, { x, z: -4, heading: 0, edge: e.id, from, along: 6.6, line: [{ x, y: 200, z: -4 }] });
    Object.assign(me, { x, z: -8.6, mode: "car", back: 8, line: Array.from({ length: 9 }, (_, i) => ({ x, z: -8.6 + i })) });
    expect(run(20, () => dist2(car, { x, z: -4 }) > 4.5)).toBe(true);
  });

  it("go on when the street in front of them is free again and there is no way back", () => {
    const behind = parked(-190 - 2 * CAR_SIZE.long - 0.9, 1.75);
    const wall: Body = { id: "wall", kind: "thing", x: -178, y: 200, z: 0, heading: Math.PI / 2, speed: 0, long: 0.2, wide: 5 };
    const { life, car, run } = alone(single, -190, [behind, wall]);
    Object.assign(car, { back: 150, shut: car.edge, along: car.along - 2.6 });
    // As long as something stands there, it does not even try.
    run(12);
    expect(car.x).toBeLessThan(-189);
    life.still = [behind];
    expect(run(9, () => car.x > -185)).toBe(true);
  });

  it("pass somebody who stands in a wide street", () => {
    const { car, me, run, seen } = alone(single, -190);
    Object.assign(me, { x: -170, z: 1.9 });
    expect(run(20, () => car.x > -160)).toBe(true);
    expect(seen.nearMe).toBeGreaterThan(0.4);
  });

  it("stop for somebody where there is no room beside them, and let them know they are in the way", () => {
    const { life, car, me, run, seen } = alone(single, -40, [{ ...parked(-20, -1.6), long: 2.5 }]);
    Object.assign(me, { x: -20, z: 0.75 });
    run(10);
    expect(car.x).toBeLessThan(-21);
    expect(car.speed).toBeLessThan(0.2);
    expect(seen.nearMe).toBeGreaterThan(0.2);
    expect(life.inTheWay.has("me")).toBe(true);
    expect(car.back).toBe(0);
    Object.assign(me, { x: -30, z: 3 });
    expect(run(20, () => car.x > -10)).toBe(true);
    expect(seen.least).toBeGreaterThan(0.05);
  });
});

describe("the road ahead of him is closed", () => {
  it("backs out and drives round the block, without touching anything", () => {
    const { tr, run, seen, finished, chose, blocked, vehicle } = ride(block, [-250, 5], go(250, 5, { by: "car" }));
    // Just past the corner, so that backing out to it is quicker than turning round between the houses.
    const o = blocked(-54, "high_wall");
    expect(run(500, finished)).toBe(true);
    expect(tr.mission!.state).toBe("done");
    expect(chose()).toEqual(["around"]);
    expect(seen.back).toBeGreaterThan(5);
    expect([...seen.streets]).toContain("High Street");
    expect(seen.touched).toBe(0);
    expect(seen.inHouse).toBe(0);
    expect(dist2(vehicle, { x: 250, z: 5 })).toBeLessThan(40);
    expect(Object.keys(tr.memory.data.places)).toContain(o.edgeKey);
  });

  it("remembers it: the next time he takes the other street at once", () => {
    const memory = new Memory();
    const first = ride(block, [-250, 5], go(250, 5, { by: "car" }), { memory });
    const wall = first.blocked(-45, "high_wall");
    expect(first.run(500, first.finished)).toBe(true);
    const later = ride(block, [-250, 5], go(250, 5, { by: "car" }), { memory });
    later.tr.obstacles.push(wall);
    let closest = Infinity;
    expect(later.run(500, () => (closest = Math.min(closest, dist2(later.tr.me, wall))) < 0 || later.finished())).toBe(true);
    expect(closest).toBeGreaterThan(20);
    expect(later.seen.back).toBe(0);
  });

  it("leaves the car and walks on where there is no other street", () => {
    const { tr, run, seen, finished, chose, blocked, vehicle } = ride(single, [-180, 5], go(170, 5, { by: "car" }));
    blocked(-45, "high_wall");
    expect(run(900, finished)).toBe(true);
    expect(tr.mission!.state).toBe("done");
    expect(chose()[0]).toBe("walk");
    expect(seen.touched).toBe(0);
    expect(tr.me.mode).toBe("foot");
    expect(dist2(tr.me, { x: 170, z: 5 })).toBeLessThan(6);
    expect(vehicle.x).toBeLessThan(0);
    expect(vehicle.speed).toBe(0);
  });

  it("does not leave it in the middle of the road where there is an edge to leave it at", () => {
    const { tr, run, seen, finished, chose, blocked, vehicle } = ride(single, [-180, 5], go(170, 5, { by: "car" }));
    blocked(-120, "high_wall");
    expect(run(900, finished)).toBe(true);
    expect(tr.mission!.state).toBe("done");
    expect(chose()[0]).toBe("walk");
    // The lane runs at 1.75 m, the street ends at 3.5 m.
    expect(vehicle.z + CAR_SIZE.wide).toBeGreaterThan(3.2);
    expect(vehicle.z + CAR_SIZE.wide).toBeLessThan(3.6);
    expect(Math.abs(angleDelta(vehicle.heading, Math.PI / 2))).toBeLessThan(0.1);
    expect(seen).toMatchObject({ touched: 0, inHouse: 0 });
  });

  it("is patient with a crowd once, not again and again", () => {
    for (let seed = 1; seed < 9; seed++) {
      const { tr, run, finished, events, blocked, seen } = ride(single, [-180, 5], go(170, 5, { by: "car" }), { seed });
      const o = blocked(-45, "crowd");
      o.until = Infinity;
      expect(run(900, finished), `seed ${seed}`).toBe(true);
      expect(tr.mission!.state).toBe("done");
      expect(seen.touched, `seed ${seed}`).toBe(0);
      // In the car or on foot. When there is nothing else left to do, waiting is no choice.
      const waited = events.filter((e) => e.type === "decision" && e.decision.chosen === "wait" && e.decision.options.length > 1);
      expect(waited.length, `seed ${seed}`).toBe(1);
    }
  });

  it("turns his bike round by hand, and never rides it through the thing", () => {
    const { tr, run, seen, finished, blocked } = ride(block, [-250, 5], go(250, 5, { by: "bike" }));
    blocked(-45, "high_wall");
    expect(run(900, finished)).toBe(true);
    expect(tr.mission!.state).toBe("done");
    expect(seen.touched).toBe(0);
    expect([...seen.status]).toContain("Turning the bike round");
    expect([...seen.streets]).toContain("High Street");
  });

  /** By bike between two houses, past something that stands there, and right behind it the street is closed. */
  function trapped(thing: { z: number; width: number }, wallBehind: number) {
    const { tr, run, finished, chose } = ride(block, [-250, 5], go(250, 5, { by: "bike" }));
    expect(run(200, () => tr.me.mode === "bike" && tr.me.x > -60)).toBe(true);
    tr.addObstacle("van", { x: -20, y: 200, z: thing.z }, Math.PI / 2, "", "user", { width: thing.width, depth: 4.6, until: Infinity });
    tr.addObstacle("high_wall", { x: -20 + wallBehind, y: 200, z: 0 }, Math.PI / 2, "", "user", { width: 6.8, depth: 0.3, until: Infinity });
    const seen = { least: Infinity, waited: 0, turned: false, back: 0 };
    const arrived = run(900, () => {
      const { me } = tr;
      if (me.mode === "bike") for (const b of tr.life.still) seen.least = Math.min(seen.least, between({ ...me, ...BIKE_SIZE }, b));
      if (tr.status === "Waiting to back up") seen.waited += DT;
      if (me.speed < 0) seen.back -= me.speed * DT;
      seen.turned ||= tr.status === "Turning the bike round";
      return finished();
    });
    return { ...seen, arrived: arrived && tr.mission!.state === "done", chose: chose() };
  }

  it("rides back past what he has just passed, and does not cut in too early", () => {
    for (const wall of [3.5, 5, 6.5]) {
      const seen = trapped({ z: -1.7, width: 1.9 }, wall);
      expect(seen, `wall ${wall} m on`).toMatchObject({ arrived: true, turned: true, chose: ["around"] });
      expect(seen.least, `wall ${wall} m on`).toBeGreaterThan(0.2);
    }
  });

  it("pushes his bike back first where it is too tight to turn it, and never swings it into anything", () => {
    for (const [wall, tight] of [[3.5, true], [5.5, false], [6.5, false]] as const) {
      const seen = trapped({ z: -0.4, width: 3.6 }, wall);
      expect(seen, `wall ${wall} m on`).toMatchObject({ arrived: true, turned: true, waited: 0, chose: ["around"] });
      expect(seen.least, `wall ${wall} m on`).toBeGreaterThan(0.05);
      if (tight) expect(seen.back, `wall ${wall} m on`).toBeGreaterThan(1);
      else expect(seen.back, `wall ${wall} m on`).toBe(0);
    }
  });

  it("does not ride up and down between two closed ends for ever: he gets off and climbs out", () => {
    for (const by of ["bike", "car"] as const) {
      const { tr, run, finished, chose } = ride(block, [-250, 5], go(250, 5, { by }));
      expect(run(200, () => tr.me.mode === by && tr.me.x > -20)).toBe(true);
      for (const x of [tr.me.x - 14, tr.me.x + 18]) tr.addObstacle("low_wall", { x, y: 200, z: 0 }, Math.PI / 2, "", "user", { width: 6.8, depth: 0.3, height: 1, until: Infinity });
      expect(run(900, finished), by).toBe(true);
      expect(tr.mission!.state, by).toBe("done");
      expect(tr.me.mode, by).toBe("foot");
      expect(chose().filter((c) => c === "around").length, by).toBeLessThan(3);
      expect(chose(), by).toContain("walk");
    }
  });

  it("goes on as soon as somebody opens the street", () => {
    const { tr, run, finished, blocked } = ride(single, [-180, 5], go(170, 5, { by: "car" }));
    const o = blocked(-45, "high_wall");
    expect(run(20, () => tr.me.mode === "car" && tr.me.speed === 0)).toBe(true);
    tr.removeObstacle(o.id);
    expect(run(120, finished)).toBe(true);
    expect(tr.mission!.state).toBe("done");
  });
});

describe("a closed road with others on it", () => {
  it("is never closed on top of somebody: things turn up where nobody stands, and where a car can still stop", () => {
    for (const ahead of [14, 18, 22])
      for (const speed of [0, 7]) {
        const { tr, run } = ride(single, [-280, 5], go(170, 5, { by: "car" }));
        expect(run(60, () => tr.me.mode === "car" && tr.me.x > -240)).toBe(true);
        tr.life.cars.push(driver(single, tr.me.x + ahead, speed));
        run(DT);
        const other = tr.life.cars[0];
        const o = tr.dropObstacle("roadworks", 18)!;
        const works = { x: o.x, z: o.z, heading: o.heading, long: o.depth / 2, wide: o.width / 2 };
        expect(between(works, { ...other, ...CAR_SIZE }), `${ahead} m ahead, ${speed} m/s`).toBeGreaterThan(speed ? 3 : 0);
        let least = Infinity;
        run(15, () => (least = Math.min(least, between(works, { ...other, ...CAR_SIZE }))) < 0);
        expect(least, `${ahead} m ahead, ${speed} m/s`).toBeGreaterThan(0);
      }
  });

  /** He comes up behind a car that stands between the houses, with a van beside it, so that nobody gets past. */
  function behindAnother(world: World) {
    const trip = ride(world, [-180, 5], go(170, 5, { by: "car" }));
    const { tr, run } = trip;
    expect(run(90, () => tr.me.mode === "car" && tr.me.x > -50)).toBe(true);
    const x = tr.me.x + 18;
    tr.addObstacle("van", { x, y: 200, z: -1.45 }, Math.PI / 2, "", "user", { width: 1.9, depth: 4.6, until: Infinity });
    tr.life.cars.push(driver(world, x));
    const other = tr.life.cars[0];
    expect(run(25, () => Object.assign(other, { x, speed: 0 }) && tr.me.speed < 0.05 && x - tr.me.x < 8)).toBe(true);
    const seen = { least: Infinity };
    const watch = (seconds: number, until: () => boolean) =>
      run(seconds, () => {
        if (tr.me.mode === "car") seen.least = Math.min(seen.least, between({ ...tr.me, ...CAR_SIZE }, { ...other, ...CAR_SIZE }));
        return until();
      });
    return { ...trip, other, watch, seen };
  }

  it("makes room for a car in front that has to come back a little", () => {
    const { tr, other, watch, seen } = behindAnother(single);
    const from = tr.me.x;
    other.back = 3.5;
    expect(watch(12, () => other.back === 0)).toBe(true);
    expect(tr.me.x).toBeLessThan(from - 1);
    expect(seen.least).toBeGreaterThan(0);
  });

  it("understands that there is no getting through when the car in front wants all the way back", () => {
    const { tr, other, watch, seen, events, chose } = behindAnother(block);
    tr.addObstacle("high_wall", { x: other.x + 7, y: 200, z: 0 }, Math.PI / 2, "", "user", { width: 6.8, depth: 0.3, until: Infinity });
    expect(watch(20, () => other.back > 0)).toBe(true);
    const from = tr.t;
    expect(watch(15, () => events.some((e) => e.type === "decision" && e.decision.situation.includes("wants to come back out")))).toBe(true);
    expect(tr.t - from).toBeLessThan(6);
    // He clears the street, and so the other one gets out as well.
    expect(watch(120, () => other.x < -56)).toBe(true);
    expect(chose()).toEqual(["around"]);
    expect(seen.least).toBeGreaterThan(0);
  });

  it("does not leave his car for somebody who can go on again in a moment", () => {
    const { tr, other, watch, seen, chose, finished } = behindAnother(single);
    const from = tr.me.x;
    Object.assign(other, { back: 150, shut: other.edge, along: other.along - 2.6 });
    expect(watch(25, () => tr.me.x > from + 10)).toBe(true);
    expect(chose()).toEqual([]);
    expect(watch(900, finished)).toBe(true);
    expect(tr.me.mode).toBe("foot");
    expect(tr.vehicles[0].x).toBeGreaterThan(120);
    expect(seen.least).toBeGreaterThan(0);
  });

  it("backs into a narrower street beside another car: the one further back goes first", () => {
    const funnel = town((way) => {
      way(street("Main Street"), [-200, 0], [-120, 0]);
      way(street("Main Street", { width: "3.5", sidewalk: "no" }), [-120, 0], [-40, 0], [0, 0]);
      way(street("Main Street"), [0, 0], [60, 0], [120, 0]);
    });
    const { nodes, edges } = funnel.graph;
    const west = (e: GEdge) => (nodes[e.a].x < nodes[e.b].x ? e.a : e.b);
    const past = edges.filter((e) => e.name === "Main Street" && e.kind === "road" && nodes[west(e)].x < 0).sort((p, q) => nodes[west(p)].x - nodes[west(q)].x).map((e) => ({ edge: e.id, from: west(e) }));
    for (const [mine, his, first] of [[10, 7, "other"], [7, 9, "he"], [8, 7.5, "either"]] as const) {
      const { tr, run } = ride(funnel, [-160, 5], go(100, 5, { by: "car" }));
      expect(run(90, () => tr.me.mode === "car" && tr.me.x > mine)).toBe(true);
      const other = driver(funnel, his);
      Object.assign(other, { z: -1.4, give: -3.15, back: 40, along: other.along - 2.6, past: [...past] });
      tr.life.cars.push(other);
      tr.me.speed = 0;
      Object.assign(tr, { back: { to: tr.s - 30, then: null } });
      const seen = { least: Infinity, stood: 0 };
      const both = () => {
        seen.least = Math.min(seen.least, between({ ...tr.me, ...CAR_SIZE }, { ...other, ...CAR_SIZE }));
        seen.stood = Math.abs(tr.me.speed) < 0.05 && Math.abs(other.speed) < 0.05 ? seen.stood + DT : 0;
        return seen.stood > 3 || (tr.me.x < -6 && other.x < -6);
      };
      const what = `he at ${mine}, the other one at ${his}`;
      expect(run(40, both), what).toBe(true);
      expect(seen.stood, what).toBeLessThan(3);
      if (first !== "either") expect(tr.me.x < other.x ? "he" : "other", what).toBe(first);
      expect(seen.least, what).toBeGreaterThan(0.3);
    }
  });

  it("gets out with others right behind him: they make room, turn round or back out, and everybody keeps a distance", () => {
    for (const [n, x, gap, limit] of [[1, 20, 3, 45], [3, -20, 0.6, 60], [4, 20, 0.6, 90]] as const) {
      const { tr, run, chose, finished } = ride(block, [-180, 5], go(170, 5, { by: "car" }));
      expect(run(90, () => tr.me.mode === "car" && tr.me.x > x - 18)).toBe(true);
      tr.dropObstacle("high_wall", 16);
      const cars = Array.from({ length: n }, (_, i) => ({ ...driver(block, tr.me.x - (i + 1) * (2 * CAR_SIZE.long + gap), tr.me.speed), id: `car-${i + 1}` }));
      tr.life.cars.push(...cars);
      expect(run(60, () => chose().length > 0)).toBe(true);
      const from = tr.t;
      let least = Infinity;
      const out = () => {
        const all = [tr.me, ...cars].map((c) => ({ ...c, ...CAR_SIZE }));
        // Only where they really move: they stood closer than that to begin with.
        if (tr.t > from + 8) for (const [i, a] of all.entries()) for (const b of all.slice(i + 1)) least = Math.min(least, between(a, b));
        return tr.me.speed > 4 && !tr.back && !tr.turn;
      };
      const what = `${n} behind him, ${x - -60} m from the corner`;
      expect(run(limit, out), what).toBe(true);
      expect(chose(), what).toEqual(["around"]);
      expect(least, what).toBeGreaterThan(0.13);
      expect(run(900, finished), what).toBe(true);
      expect(tr.mission!.state, what).toBe("done");
    }
  });

  it("waits for a car he stands nose to nose with when that one is backing away from him", () => {
    const { tr, run, finished, chose } = ride(single, [-180, 5], go(170, 5, { by: "car" }));
    expect(run(90, () => tr.me.mode === "car" && tr.me.x > -50)).toBe(true);
    const { nodes, edges } = single.graph;
    const x = tr.me.x + 18;
    // It came from the east, in his lane because a van stands in its own, and has the street behind it to back up.
    tr.addObstacle("van", { x, y: 200, z: -1.45 }, Math.PI / 2, "", "user", { width: 1.9, depth: 4.6, until: Infinity });
    const east = (e: GEdge) => (nodes[e.a].x > nodes[e.b].x ? e.a : e.b);
    const main = edges.filter((e) => e.name === "Main Street" && e.kind === "road" && nodes[east(e)].x > x && nodes[east(e)].x < 90).sort((p, q) => nodes[east(q)].x - nodes[east(p)].x);
    const here = main.pop()!;
    const other = { ...driver(single, x), heading: -Math.PI / 2, edge: here.id, from: east(here), along: nodes[east(here)].x - x, give: -2.5, past: main.map((e) => ({ edge: e.id, from: east(e) })) };
    tr.life.cars.push(other);
    expect(run(25, () => Object.assign(other, { x, speed: 0 }) && tr.me.speed < 0.05 && x - tr.me.x < 8)).toBe(true);
    // For a few seconds somebody behind it holds it up.
    run(8, () => !Object.assign(other, { x, speed: 0, back: 45, shut: here.id }));
    let least = Infinity;
    const past = () => (least = Math.min(least, between({ ...tr.me, ...CAR_SIZE }, { ...other, ...CAR_SIZE }))) < 0 || tr.me.x > x + 10;
    expect(run(60, past)).toBe(true);
    expect(least).toBeGreaterThan(0);
    expect(chose()).toEqual([]);
    expect(run(900, finished)).toBe(true);
    expect(tr.mission!.state).toBe("done");
  });

  it("gives up a turn for which there is no room any more, and does not hang there", () => {
    const { tr, run, seen, finished } = ride(block, [-250, 5], go(250, 5, { by: "car" }));
    expect(run(200, () => tr.me.x > -175)).toBe(true);
    tr.dropObstacle("high_wall", 18);
    expect(run(60, () => tr.status === "Turning the car round")).toBe(true);
    // Somebody parks right in front of him and right behind him.
    for (const k of [1, -1]) {
      const f = forward(tr.me.heading);
      const m = k * (CAR_SIZE.long + 2.3 + 0.35);
      tr.addObstacle("van", { x: tr.me.x + f.x * m, y: 200, z: tr.me.z + f.z * m }, tr.me.heading, "", "user", { width: 1.9, depth: 4.6, until: Infinity });
    }
    expect(run(90, () => tr.status !== "Turning the car round")).toBe(true);
    // The line he goes on along points where the car points.
    const { leg } = tr;
    if (leg?.mode === "car") expect(Math.abs(angleDelta(leg.path.path.at(leg.s).heading, tr.me.heading))).toBeLessThan(Math.PI / 2);
    expect(run(900, finished)).toBe(true);
    expect(tr.mission!.state).toBe("done");
    expect(seen.touched).toBe(0);
  });

  it("does not drive back to the wall he has just turned away from", () => {
    const { tr, run, finished, chose, blocked, seen } = ride(block, [-250, 5], go(250, 5, { by: "car" }));
    const first = blocked(-110, "high_wall");
    const west = () => tr.me.mode === "car" && tr.me.speed > 2 && forward(tr.me.heading).x < -0.95;
    expect(run(120, west)).toBe(true);
    // And now the other end of the same bit of street is closed as well.
    const second = tr.dropObstacle("high_wall", 18)!;
    expect(second.x).toBeLessThan(tr.me.x);
    let nearest = Infinity;
    const met2 = () => chose().length > 1;
    expect(run(120, met2)).toBe(true);
    run(900, () => (nearest = Math.min(nearest, tr.me.mode === "car" ? dist2(tr.me, first) : Infinity)) < 0 || finished());
    expect(tr.mission!.state).toBe("done");
    expect(chose().slice(0, 2)).toEqual(["around", "walk"]);
    expect(nearest).toBeGreaterThan(8);
    expect(seen.touched).toBe(0);
  });

  it("is followed on the pavement, not down the middle of the road, and whoever stands there steps aside", () => {
    let seed = 7;
    const life = new StreetLife(single, () => ((seed = (seed * 16807) % 2147483647) % 1000) / 1000, QUIET);
    const me: Presence = { x: -260, y: 200, z: 1.75, heading: Math.PI / 2, speed: 5, on: null, waitingAt: null, mode: "car", parked: false, line: [], waitedS: 0, behind: null };
    const hunter = life.spawnNear("hunter", me, 20)! as StreetLife["people"][number];
    Object.assign(hunter, { x: -268, z: 1.75, tail: true });
    for (let i = 0; i < 14 / DT; i++) {
      me.x += 5 * DT;
      life.step(DT, me);
    }
    expect(Math.abs(hunter.z)).toBeGreaterThan(3);
    // Now he backs up to where they have stopped in the road.
    Object.assign(hunter, { x: me.x - 5, z: 1.75 });
    me.speed = 0;
    const line = Array.from({ length: 16 }, (_, i) => ({ x: me.x - i, z: me.z }));
    for (let i = 0; i < 4 / DT; i++) {
      const m = life.metOn(line, me.y, "me").find((q) => q.body.id === hunter.id);
      if (m && Math.abs(m.side) < 1.6) life.letThrough(m, line);
      life.step(DT, me);
    }
    expect(Math.abs(hunter.z - me.z)).toBeGreaterThan(1.3);
  });
});

describe("a car somebody gives him", () => {
  const somewhere = (world: World, x: number, z: number) => {
    const tr = new Traveller(world, { seed: 5, life: QUIET, memory: new Memory() });
    expect(tr.placeAt(frame.toLatLng({ x, z }))).toBe(true);
    return tr;
  };

  it("turns up where nobody stands, and never right behind a car that has just stopped there", () => {
    const tr = somewhere(single, -100, 5);
    const first = { ...tr.bringVehicle("car", 60)! };
    for (const [x, speed] of [[first.x, 0], [first.x + 4.6, 0], [first.x - 9, 6]]) {
      tr.life.cars.splice(0, 9, driver(single, x, speed));
      tr.step(DT);
      const other = { ...tr.life.cars[0], ...CAR_SIZE };
      const car = tr.bringVehicle("car", 60)!;
      const what = `a car at ${x.toFixed(0)}, ${speed} m/s`;
      expect(between({ ...CAR_SIZE, ...car }, other), what).toBeGreaterThan(2.5);
      expect(dist2(car, first), what).toBeLessThan(60);
    }
  });

  it("does not take away the one he has got where no street is near enough for it", () => {
    const park = town((way) => {
      way(street("Main Street"), [-100, 0], [0, 0], [100, 0]);
      way({ highway: "footway" }, [0, 0], [0, 700]);
    });
    const tr = somewhere(park, 5, 5);
    const car = tr.bringVehicle("car")!;
    tr.placeAt(frame.toLatLng({ x: 0, z: 680 }));
    expect(tr.bringVehicle("car", 60)).toBe(car);
    expect(tr.vehicles).toEqual([car]);
  });
});

describe("a car is not a tank", () => {
  it("never turns on the spot, whichever way it stands when he gets in", () => {
    for (const heading of [Math.PI / 2, -Math.PI / 2]) {
      const { tr, vehicle, run, seen, finished } = ride(block, [-200, 5], go(250, 5, { by: "car" }));
      vehicle.heading = heading;
      expect(run(600, finished)).toBe(true);
      expect(tr.mission!.state).toBe("done");
      expect(seen.turnedStanding).toBeLessThan(0.05);
      expect(seen.inHouse).toBe(0);
    }
  });

  it("is never taken into a street that does not lead anywhere: he walks the last bit", () => {
    const { run, finished, vehicle, tr } = ride(block, [-200, 5], go(150, 74, { by: "car" }));
    expect(run(900, finished)).toBe(true);
    expect(dist2(tr.me, { x: 150, z: 74 })).toBeLessThan(6);
    const { edge } = snapToGraph(block.graph, vehicle, "car", 20)!;
    expect(edge.name).toBe("Main Street");
    expect(drivesOn(block.graph, edge, edge.a) || drivesOn(block.graph, edge, edge.b)).toBe(true);
  });

  it("says so when no street leads to the place, before he sets out and when he gets there", () => {
    const { run, finished, tr, events } = ride(block, [-200, 5], go(-150, 100, { by: "car" }));
    expect(run(600, finished)).toBe(true);
    const said = events.flatMap((e) => (e.type === "say" ? [e.text] : [])).join(" ");
    const missing = dist2(tr.me, { x: -150, z: 100 });
    expect(missing).toBeGreaterThan(60);
    expect(said).toMatch(/No street leads right up to it, but I can get within \d+ m/);
    expect(said).toMatch(/This is as close as I can get\. There is another \d+ m from here/);
    expect(Math.abs(missing - Number(/another (\d+) m/.exec(said)![1]))).toBeLessThan(8);
    expect(said).not.toContain("I made it");
  });

  it("starts where it stands, and not a metre behind itself", () => {
    const g = block.graph;
    for (const mode of ["car", "bike"] as const)
      for (const x of [-203.3, -200, -196.7]) {
        const from = { x, y: 200, z: 2.6 };
        const route = planRoute(g, snapToGraph(g, from, mode)!, snapToGraph(g, { x: 100, z: 0 }, mode)!, { mode })!;
        const { path } = buildMovePath(block, route, { from });
        expect(dist2(path.at(0), from)).toBeLessThan(0.05);
        for (let s = 0; s < 6; s += 0.25) expect(path.at(s + 0.25).x, `${mode} ${x} ${s}`).toBeGreaterThan(path.at(s).x);
      }
  });

  it("never stands in his bike, not even where a cycle path runs right beside the road", () => {
    const w = town((way) => {
      way(street("Wide Road", { width: "10", sidewalk: "no" }), [-200, 0], [0, 0], [200, 0], [200, 90], [-200, 90], [-200, 0]);
      for (const side of [-1, 1]) way({ highway: "cycleway", width: "2" }, [-200, 0], [-200, 5.5 * side], [0, 5.5 * side], [200, 5.5 * side], [200, 0]);
      way({ highway: "footway" }, [-200, 9], [0, 9], [200, 9], [200, 0]);
      way({ highway: "footway" }, [-200, -9], [0, -9], [200, -9], [200, 0]);
    });
    for (const kinds of [["bike", "car"], ["car", "bike"]] as const)
      for (const [x, z] of [[-120, 9], [-31, -9], [14, 9], [77, -9]]) {
        const tr = new Traveller(w, { seed: 5, life: QUIET, memory: new Memory() });
        tr.placeAt(frame.toLatLng({ x, z }));
        const [a, b] = kinds.map((kind) => ({ ...(kind === "car" ? CAR_SIZE : BIKE_SIZE), ...tr.bringVehicle(kind)! }));
        expect(between(a, b), `${kinds} at ${x},${z}`).toBeGreaterThan(2);
      }
  });

  it("is not got into through another one that has stopped right beside it", () => {
    for (const [gap, waits] of [[0.4, true], [0.7, false]] as const) {
      const { tr, run, vehicle } = ride(single, [-120, 5], go(170, 5, { by: "car" }));
      expect(run(30, () => tr.me.pose === "walk" && gapTo(tr.me, { ...vehicle, ...CAR_SIZE }) < 1.6)).toBe(true);
      const other = driver(single, vehicle.x);
      tr.life.cars.push(other);
      const from = tr.t;
      const said = new Set<string>();
      let least = Infinity;
      const gotIn = () => {
        if (tr.t < from + 9) Object.assign(other, { x: vehicle.x, z: vehicle.z - 2 * CAR_SIZE.wide - gap, heading: Math.PI / 2, speed: 0 });
        if (tr.me.pose === "walk" || tr.me.pose === "stand") least = Math.min(least, gapTo(tr.me, { ...other, ...CAR_SIZE }));
        said.add(tr.status);
        return tr.me.mode === "car";
      };
      expect(run(30, gotIn), `${gap} m`).toBe(true);
      expect(least, `${gap} m`).toBeGreaterThan(0.15);
      expect(said.has("Letting a car pass"), `${gap} m`).toBe(waits);
    }
  });

  it("is reached the other way round when the one beside it does not move away", () => {
    const { tr, run, vehicle } = ride(single, [-120, 5], go(170, 5, { by: "car" }));
    expect(run(30, () => tr.me.pose === "walk" && gapTo(tr.me, { ...vehicle, ...CAR_SIZE }) < 1.6)).toBe(true);
    const other = driver(single, vehicle.x);
    tr.life.cars.push(other);
    let least = Infinity;
    const gotIn = () => {
      Object.assign(other, { x: vehicle.x - 3, z: vehicle.z - 2 * CAR_SIZE.wide - 0.4, heading: Math.PI / 2, speed: 0 });
      if (tr.me.pose === "walk" || tr.me.pose === "stand") least = Math.min(least, gapTo(tr.me, { ...other, ...CAR_SIZE }));
      return tr.me.mode === "car";
    };
    expect(run(35, gotIn)).toBe(true);
    // Nor does he squeeze through between the two.
    expect(least).toBeGreaterThan(0.3);
  });

  it("waits at the kerb until the car that comes along has gone by", () => {
    const { tr, run, vehicle } = ride(single, [-120, 5], go(170, 5, { by: "car" }));
    expect(run(60, () => tr.me.mode === "car")).toBe(true);
    tr.life.cars.push(driver(single, vehicle.x - 24, 7));
    const other = tr.life.cars[0];
    const start = { x: vehicle.x, z: vehicle.z };
    let least = Infinity;
    const passed = () => {
      least = Math.min(least, between({ ...vehicle, ...CAR_SIZE }, { ...other, ...CAR_SIZE }));
      return other.x > start.x + 4;
    };
    expect(run(20, passed)).toBe(true);
    expect(dist2(vehicle, start)).toBeLessThan(1);
    expect(least).toBeGreaterThan(0.1);
    expect(run(20, () => dist2(vehicle, start) > 10)).toBe(true);
  });

  it("just goes when somebody is already waiting for him to go", () => {
    for (const [by, width] of [["bike", 3.4], ["bike", 4], ["car", 4.6]] as const) {
      const w = town((way) => {
        way(street("Main Street", { oneway: "yes", width: String(width), sidewalk: "no" }), [-150, 0], [0, 0], [200, 0]);
        way(street("Loop"), [200, 0], [200, 80], [-150, 80], [-150, 0]);
      });
      const what = `by ${by} in a lane of ${width} m`;
      const { tr, run, vehicle } = ride(w, [-100, 1], go(120, 0, { by }));
      const start = { x: vehicle.x, z: vehicle.z };
      expect(run(60, () => /^(mount|enter_car)$/.test(tr.me.pose)), what).toBe(true);
      tr.life.cars.push(driver(w, start.x - (by === "car" ? 5.4 : 4), 0));
      expect(run(20, () => tr.me.mode === by), what).toBe(true);
      const sat = tr.t;
      const said: string[] = [];
      const off = run(20, () => {
        const now = tr.status.replace(/,.*/, "");
        if (said[said.length - 1] !== now) said.push(now);
        return dist2(vehicle, start) > 1.5;
      });
      expect(off, `${what}: ${said.join(" | ")}`).toBe(true);
      expect(tr.t - sat, what).toBeLessThan(5);
      expect(said.filter((s) => /gap/.test(s)).length, `${what}: ${said.join(" | ")}`).toBeLessThan(2);
    }
  });
});

describe("somebody wants to drive where he stands", () => {
  it("takes a step aside, stays off the walls, and the car gets by", () => {
    for (const z of [0.6, 0.9, 1.4]) {
      const tr = new Traveller(single, { seed: 5, life: QUIET, memory: new Memory() });
      expect(tr.placeAt(frame.toLatLng({ x: -10, z }))).toBe(true);
      Object.assign(tr.me, { x: -10, z });
      // A van on the other side of the street leaves no room to drive round him.
      tr.addObstacle("van", { x: -10, y: 200, z: -1.45 }, Math.PI / 2, "", "user", { width: 1.9, depth: 4.6, until: Infinity });
      tr.life.cars.push(driver(single, -40, 5));
      const car = tr.life.cars[0];
      let least = Infinity;
      for (let i = 0; i < 40 / DT && car.x < 0; i++) {
        tr.step(DT);
        least = Math.min(least, gapTo(tr.me, { ...car, ...CAR_SIZE }) - PERSON_SIZE.wide);
      }
      expect(car.x, `standing at ${z}`).toBeGreaterThanOrEqual(0);
      expect(least, `standing at ${z}`).toBeGreaterThan(0);
      expect(dist2(tr.me, { x: -10, z }), `standing at ${z}`).toBeGreaterThan(0.4);
      expect(isInsideHouse(single, tr.me), `standing at ${z}`).toBe(false);
    }
  });
});

describe("getting off where there is no footway", () => {
  /** A road below a wall. The path on top of the wall is nearer than any pavement, and four metres higher. */
  const terrace = (p: Vec2) => (p.z < -6 ? 204 : 200);
  const below = town((way) => {
    way(street("Low Road", { foot: "no", sidewalk: "no" }), [-150, 0], [0, 0], [150, 0]);
    way(street("West End"), [-150, 0], [-150, 90]);
    way(street("East End"), [150, 0], [150, 90]);
    way({ highway: "footway", name: "Wall Walk", width: "2" }, [-300, -9], [-150, -9], [150, -9], [300, -9]);
    way({ highway: "footway", name: "Far Path" }, [-300, -9], [-300, 90], [-150, 90], [150, 90], [300, 90], [300, -9]);
  }, terrace);

  it("walks along the edge of the road to the next pavement, and not up through the wall", () => {
    const { tr, run, finished } = ride(below, [-145, 40], go(145, 80, { by: "bike" }));
    expect(run(200, () => tr.me.mode === "bike" && tr.me.x > -90)).toBe(true);
    tr.startMission(go(-145, 80, { by: "foot" }));
    const seen = { onFoot: 0, off: 0, wall: 0, slid: 0 };
    let last = { x: tr.me.x, z: tr.me.z };
    const arrived = run(600, () => {
      const { me } = tr;
      const moved = dist2(me, last) / DT;
      last = { x: me.x, z: me.z };
      if (me.mode === "foot" && tr.busy) {
        seen.onFoot += moved * DT;
        seen.off = Math.max(seen.off, Math.abs(me.y - terrace(me)));
        if (me.z < -5) seen.wall++;
        if (me.pose === "walk" && Math.abs(moved - me.speed) > 0.35) seen.slid += DT;
      }
      return finished();
    });
    expect(arrived).toBe(true);
    expect(tr.mission!.state).toBe("done");
    expect(dist2(tr.me, { x: -145, z: 80 })).toBeLessThan(8);
    expect(seen.onFoot).toBeGreaterThan(80);
    expect(seen.wall).toBe(0);
    expect(seen.off).toBeLessThan(0.3);
    expect(seen.slid).toBeLessThan(0.5);
  });

  it("parks where he can step onto a pavement", () => {
    // The nearest bit of street to the goal up on the wall is the road below it.
    const { tr, run, finished, vehicle } = ride(below, [145, 80], go(-200, -9, { by: "bike" }));
    expect(run(900, finished)).toBe(true);
    expect(tr.mission!.state).toBe("done");
    expect(dist2(tr.me, { x: -200, z: -9 })).toBeLessThan(4);
    expect(tr.me.y).toBeCloseTo(204, 0);
    expect(snapToGraph(below.graph, vehicle, "bike", 20)!.edge.name).toBe("West End");
  });
});

describe("turning a car round in the road", () => {
  /** In the right-hand lane of a street from west to east, on the way east. */
  const start = (width: number): CarPose => ({ x: 0, z: Math.min(width / 4, 2), heading: Math.PI / 2 });
  const between_ = (width: number) => (p: CarPose) => rim(p, { long: 1.2, wide: 0.76 }).every((q) => Math.abs(q.z) <= width / 2);

  it("takes the more sweeps the narrower the street is, and is not begun where it cannot be done", () => {
    const sweeps = [16, 9, 5, 4.5, 3].map((width) => turnInRoad(start(width), -Math.PI / 2, between_(width))?.length ?? null);
    expect(sweeps).toEqual([1, 2, 4, 5, null]);
  });

  it("rolls from the first metre to the last: no jumps, no sharper than the wheels allow, and off forwards", () => {
    for (const width of [4.5, 6, 8]) {
      const sweeps = turnInRoad(start(width), -Math.PI / 2, between_(width))!;
      let at = start(width);
      for (const s of sweeps) {
        const from = at;
        for (let m = 0.05; m <= lengthOf(s) + 1e-9; m += 0.05) {
          const next = rolled(from, s, m);
          expect(dist2(next, at)).toBeLessThan(0.07);
          expect(Math.abs(angleDelta(at.heading, next.heading))).toBeLessThan(0.05 / 3.8);
          at = next;
        }
      }
      expect(Math.abs(angleDelta(at.heading, -Math.PI / 2))).toBeLessThan(0.05);
      expect(sweeps[sweeps.length - 1].dir).toBe(1);
    }
  });
});

describe("on wheels he moves the way wheels do", () => {
  it("goes round every corner without swinging about or sliding", () => {
    for (const by of ["car", "bike"] as const) {
      const { run, seen, finished, blocked, tr } = ride(block, [-250, 5], go(250, 5, { by }));
      blocked(-45, "high_wall");
      expect(run(900, finished), by).toBe(true);
      expect(tr.mission!.state, by).toBe("done");
      expect([...seen.streets], by).toEqual(expect.arrayContaining(["West Street", "High Street", "East Street"]));
      expect(seen.circle, by).toBeGreaterThan(by === "car" ? 2.6 : 0.9);
      expect(seen.sideways, by).toBeLessThan(0.32);
      expect(seen.thrown, by).toBeLessThan(5);
    }
  });

  it("turns round in the road where that is the quickest way out, and the car behind leaves him room for it", () => {
    const { tr, run, seen, finished, chose, blocked, vehicle } = ride(block, [-250, 5], go(250, 5, { by: "car" }));
    blocked(-175, "high_wall");
    tr.life.cars.push(driver(block, tr.me.x - 16, 5));
    const other = tr.life.cars[0];
    let least = Infinity;
    let began = 0;
    let took = 0;
    const ends = () => {
      if (tr.status === "Turning the car round") {
        began ||= tr.t;
        took = tr.t - began;
        least = Math.min(least, between({ ...tr.me, ...CAR_SIZE }, { ...other, ...CAR_SIZE }));
      }
      return finished();
    };
    expect(run(900, ends)).toBe(true);
    expect(tr.mission!.state).toBe("done");
    expect(chose()).toEqual(["around"]);
    expect(began).toBeGreaterThan(0);
    expect(took).toBeLessThan(30);
    expect(least).toBeGreaterThan(0.4);
    expect(seen.touched).toBe(0);
    expect(seen.circle).toBeGreaterThan(2.6);
    expect([...seen.streets]).toContain("West Loop");
    expect(dist2(vehicle, { x: 250, z: 5 })).toBeLessThan(40);
  });

  /** One way from west to east, with a side street at -150 that leads round the block. The houses stand close. */
  const oneWay = () =>
    town((way) => {
      way(street("Main Street", { oneway: "yes", width: "5" }), [-300, 0], [-150, 0], [100, 0], [300, 0]);
      way(street("Side Street"), [-150, 0], [-150, -90]);
      way(street("High Street"), [-150, -90], [100, -90]);
      way(street("Cross Street"), [100, -90], [100, 0]);
      way(street("Ring"), [300, 0], [300, -140], [-300, -140], [-300, 0]);
      house(way, -140, -40, 90, -5.5);
      house(way, -140, 5.5, 90, 40);
    });

  it("backs out past the place where he set off, when the only way out is behind it", () => {
    const { tr, run, seen, finished, chose, blocked, vehicle } = ride(oneWay(), [-110, 4], go(250, 4, { by: "car" }));
    const from = vehicle.x;
    blocked(from + 12, "high_wall");
    let west = Infinity;
    expect(run(900, () => (west = Math.min(west, tr.me.mode === "car" ? tr.me.x : Infinity)) < -1e9 || finished())).toBe(true);
    expect(tr.mission!.state).toBe("done");
    expect(chose()).toEqual(["around"]);
    expect(west).toBeLessThan(from - 15);
    expect(seen.back).toBeGreaterThan(30);
    expect([...seen.streets]).toEqual(expect.arrayContaining(["Side Street", "High Street"]));
    expect(seen).toMatchObject({ touched: 0, inHouse: 0 });
  });

  it("parks somewhere else and walks the rest, when no street leads to the place he had in mind any more", () => {
    // The last bit of Main Street can only be reached through the bit that is closed.
    const w = town((way) => {
      way(street("Main Street", { oneway: "yes", width: "5" }), [-300, 0], [-150, 0], [700, 0]);
      way(street("Ring"), [700, 0], [700, -140], [-150, -140], [-300, -140], [-300, 0]);
      way(street("Ring"), [700, 0], [900, 0], [900, -140], [700, -140]);
      way(street("Side Street"), [-150, 0], [-150, -140]);
      house(way, -140, -40, 690, -5.5);
      house(way, -140, 5.5, 690, 40);
    });
    const { tr, run, seen, finished, chose, blocked, vehicle } = ride(w, [-250, 5], go(640, 4, { by: "car" }));
    blocked(-140, "high_wall");
    expect(run(1500, finished)).toBe(true);
    expect(tr.mission!.state).toBe("done");
    expect(chose()).toEqual(["around"]);
    expect(tr.me.mode).toBe("foot");
    expect(dist2(tr.me, { x: 640, z: 4 })).toBeLessThan(6);
    expect(snapToGraph(w.graph, vehicle, "car", 20)!.edge.name).toBe("Ring");
    expect(seen).toMatchObject({ touched: 0, inHouse: 0 });
  });

  it("keeps off the houses where he turns into a narrow lane, and where he backs out of it again", () => {
    // Main Street, and a lane that leaves it between two houses: to the right, or to the left.
    const corner = (wide: number, lane: number, air: number, side: 1 | -1) =>
      town((way) => {
        way(street("Main Street", { width: String(wide), sidewalk: "no" }), [-120, 0], [0, 0], [120, 0]);
        way(street("Narrow Lane", { width: String(lane), sidewalk: "no" }), [0, 0], [0, side * 90]);
        way(street("Far Street"), [0, side * 90], [-60, side * 90]);
        way(street("Other Street"), [120, 0], [120, side * 90], [0, side * 90]);
        way(street("West Loop"), [-120, 0], [-120, -side * 60], [120, -side * 60], [120, 0]);
        const [near, far] = [side * (wide / 2 + air), side * 80].sort((a, b) => a - b);
        house(way, -40, near, -lane / 2 - air, far);
        house(way, lane / 2 + air, near, 40, far);
      });
    for (const [wide, lane, air, side, closed] of [[5, 3.5, 0.3, 1, false], [5, 3.5, 0.3, 1, true], [4, 3.5, 0.4, -1, true]] as const) {
      const what = `${wide} m into ${lane} m, ${side > 0 ? "right" : "left"}${closed ? ", closed" : ""}`;
      const { tr, run, seen, finished } = ride(corner(wide, lane, air, side), [-90, -4 * side], go(-50, 95 * side, { by: "car" }));
      expect(run(120, () => tr.me.mode === "car" && tr.me.z * side > 6), what).toBe(true);
      if (closed) tr.dropObstacle("high_wall", 9);
      expect(run(600, finished), what).toBe(true);
      expect(tr.mission!.state, what).toBe("done");
      expect(seen.back > 5, what).toBe(closed);
      expect(seen.inHouse, what).toBe(0);
    }
  });

  it("goes round his car to the driver's door, whichever side he comes from and whatever stands beside it", () => {
    const w = town((way) => way(street("The Lane", { width: "6", sidewalk: "no" }), [0, 200], [0, 0], [0, -200]));
    // Where he comes from, and where another car stands, seen from his own.
    for (const [from, east, south] of [[25, null, 0], [25, -1.9, 5], [25, 1.9, 0], [25, -2.3, 2], [-25, null, 0], [-25, -1.9, -5], [-25, -2.2, -1]] as const) {
      const what = `from ${from > 0 ? "behind" : "the front"}${east === null ? "" : `, another car at ${east}, ${south}`}`;
      const tr = new Traveller(w, { seed: 5, life: QUIET, memory: new Memory() });
      expect(tr.placeAt(frame.toLatLng({ x: 0, z: from }))).toBe(true);
      // Right on the line he walks.
      const mine = Object.assign(tr.bringVehicle("car")!, { x: tr.me.x + 0.3, z: 0, heading: 0 });
      tr.startMission(go(0, -150, { by: "car" }));
      while (tr.t < 20 && !tr.legs().length) tr.step(DT);
      if (east !== null) tr.vehicles.push({ ...mine, id: "other", x: mine.x + east, z: south });
      let least = Infinity;
      while (tr.t < 120 && tr.me.pose !== "enter_car") {
        tr.step(DT);
        for (const v of tr.vehicles) least = Math.min(least, gapTo(tr.me, { ...v, ...CAR_SIZE }));
      }
      expect(tr.me.pose, what).toBe("enter_car");
      expect(least, what).toBeGreaterThan(0.15);
      // Beside the front seat, on the left.
      expect(mine.x - tr.me.x, what).toBeGreaterThan(CAR_SIZE.wide + 0.15);
      expect(mine.x - tr.me.x, what).toBeLessThan(1.4);
      expect(Math.abs(tr.me.z), what).toBeLessThan(1);
    }
  });

  it("pulls out from the kerb and past a car that stands in the middle of the street, where there is room for him", () => {
    for (const width of [5.5, 6.2, 7]) {
      const w = town((way) => {
        way(street("Main Street", { width: String(width), sidewalk: "no" }), [-150, 0], [150, 0]);
        way(street("Loop"), [-150, 0], [-150, 80], [150, 80], [150, 0]);
      });
      const { tr, run, chose } = ride(w, [-100, 4], go(120, 4, { by: "car" }));
      expect(run(200, () => tr.me.mode === "car")).toBe(true);
      const p = tr.legs().find((l) => l.mode === "car")!.path.path.at(7);
      const r = rightOf(p.heading);
      const other = { id: "other", kind: "car" as const, x: p.x - r.x * 1.8, y: p.y, z: p.z - r.z * 1.8, heading: p.heading, speed: 0, steer: 0, door: 0, ...CAR_SIZE };
      tr.vehicles.push(other);
      let least = Infinity;
      const past = run(60, () => {
        least = Math.min(least, between({ ...tr.me, ...CAR_SIZE }, other));
        return dist2(tr.me, other) > 9;
      });
      expect(past, `a street of ${width} m`).toBe(true);
      expect(chose(), `a street of ${width} m`).toEqual([]);
      expect(least, `a street of ${width} m`).toBeGreaterThan(0.1);
    }
  });

  it("gets round a corner that is too sharp for one go: stop, back, and on", () => {
    // Two streets that part like the prongs of a fork, one of them one way: whoever wants to go back has to go round the tip.
    const w = town((way) => {
      way(street("Out Street", { oneway: "yes" }), [-300, 0], [-100, 0], [100, 0]);
      way(street("Back Street"), [100, 0], [-60, -70]);
      way(street("Back Street"), [-60, -70], [-300, -70], [-300, 0]);
    });
    const { tr, run, seen, finished } = ride(w, [-140, 5], go(-90, -76, { by: "car" }));
    expect(run(900, finished)).toBe(true);
    expect(tr.mission!.state).toBe("done");
    expect([...seen.status]).toContain("Turning the car round");
    expect([...seen.streets]).toEqual(expect.arrayContaining(["Out Street", "Back Street"]));
    expect(seen.circle).toBeGreaterThan(2.6);
  });
});
