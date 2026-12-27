import { describe, expect, it } from "vitest";
import { angleDelta, closestOnSegment, dist2, forward, headingOf, rightOf } from "../src/traveller/geo";
import { QUIET, StreetLife, type Presence } from "../src/traveller/life";
import { Memory } from "../src/traveller/memory";
import type { GEdge } from "../src/traveller/navgraph";
import { CAR_SIZE, gapTo, PERSON_SIZE } from "../src/traveller/traffic";
import { Traveller, type MissionSpec, type TravellerOptions } from "../src/traveller/traveller";
import { isInsideHouse, toWall, type World } from "../src/traveller/world";
import { driver, frame, house, rim, street, town, type Spot, type Tags } from "./town";

const DT = 0.05;
const PAVEMENT: Tags = { highway: "footway", footway: "sidewalk" };
const ZEBRA: Tags = { highway: "footway", footway: "crossing", crossing: "zebra" };

/** A road with pavements of their own, three zebras and a crossing without stripes. One path ends after 4 m, two others lead nowhere after 25 and 30 m. */
const paved = town((way) => {
  way(street("Main Street", { sidewalk: "separate" }), [-150, 0], [0, 0], [40, 0], [80, 0], [150, 0]);
  for (const z of [-5, 5]) way(PAVEMENT, [-150, z], [0, z], [80, z], [150, z]);
  for (const x of [-150, 0, 150]) way(ZEBRA, [x, -5], [x, 0], [x, 5]);
  way({ highway: "footway", footway: "crossing" }, [80, -5], [80, 0], [80, 5]);
  way({ highway: "footway" }, [40, 0], [40, 4]);
  way({ highway: "footway" }, [80, 5], [80, 30]);
  way(PAVEMENT, [150, 5], [180, 5]);
});
/** A passage between two houses, just wide enough for one: 1.1 m. */
const narrow = town((way) => {
  way({ highway: "footway", width: "1" }, [-60, 0], [60, 0]);
  way({ highway: "footway" }, [-60, 0], [-60, 60], [60, 60], [60, 0]);
  house(way, -55, -20, 55, -0.55);
  house(way, -55, 0.55, 55, 20);
});
/** Old streets without pavements. The houses stand right at the corners. */
const old = town((way) => {
  const lane = (name: string) => street(name, { sidewalk: "no", width: "4" });
  way(lane("Narrow Street"), [-100, 0], [0, 0], [100, 0]);
  way(lane("Cross Street"), [0, -80], [0, 0], [0, 80]);
  way(street("Ring", { sidewalk: "no" }), [-100, 0], [-100, 80], [0, 80], [100, 80], [100, 0], [100, -80], [0, -80], [-100, -80], [-100, 0]);
  for (const [x0, x1] of [[-90, -2.6], [2.6, 90]]) for (const [z0, z1] of [[-40, -2.6], [2.6, 40]]) house(way, x0, z0, x1, z1);
});

/** A street with a pier in front of the wall: beside it there is 40 cm less room. */
const pier = town((way) => {
  way(street("Narrow Street", { sidewalk: "no", width: "4" }), [-100, 0], [100, 0]);
  way(street("Ring", { sidewalk: "no" }), [-100, 0], [-100, 80], [100, 80], [100, 0]);
  house(way, -90, 2.6, 90, 40);
  house(way, 27.6, 2.2, 28.4, 2.7);
  house(way, -90, -40, 90, -2.6);
});

const walks = new Set(["sidewalk", "footway", "pedestrian", "road"]);
const random = (seed: number) => () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const watching: Presence = { x: -8, y: 200, z: 9, heading: 0, speed: 0, on: null, waitingAt: null, mode: "foot", parked: false, line: [], waitedS: 0, behind: null };

/** The piece of street that begins at a corner and leads this way. */
const leading = (w: World, [x, z]: Spot, to: Spot): GEdge => {
  const { nodes, edges } = w.graph;
  const n = nodes.find((q) => dist2(q, { x, z }) < 0.1)!;
  const way = headingOf(to[0] - x, to[1] - z);
  return edges.find((e) => (e.a === n.id || e.b === n.id) && Math.abs(angleDelta(way, headingOf(nodes[e.a === n.id ? e.b : e.a].x - x, nodes[e.a === n.id ? e.b : e.a].z - z))) < 0.1)!;
};

/** Somebody who walks along a path in this direction, and is just here. */
function somebody(life: StreetLife, w: World, [x, z]: Spot, to: Spot, more: Partial<StreetLife["people"][number]> = {}) {
  let p: ReturnType<StreetLife["spawnNear"]> = null;
  for (let i = 0; i < 40 && !p; i++) p = life.spawnNear("public", { ...watching, x, z }, 20);
  const { nodes, edges } = w.graph;
  const heading = headingOf(to[0] - x, to[1] - z);
  const f = forward(heading);
  const r = rightOf(heading);
  const { side = 0 } = more;
  const e = edges.filter((q) => walks.has(q.kind) && Math.abs(Math.sin(headingOf(nodes[q.b].x - nodes[q.a].x, nodes[q.b].z - nodes[q.a].z) - heading)) < 0.1).sort((q, o) => closestOnSegment({ x, z }, nodes[q.a], nodes[q.b]).d - closestOnSegment({ x, z }, nodes[o.a], nodes[o.b]).d)[0];
  const from = (nodes[e.b].x - nodes[e.a].x) * f.x + (nodes[e.b].z - nodes[e.a].z) * f.z > 0 ? e.a : e.b;
  // The point somebody makes for is a step or two ahead.
  const along = Math.min(e.len, dist2(nodes[from], { x, z }) + 1.6);
  return Object.assign(p as StreetLife["people"][number], { visits: 0, x: x + r.x * side, z: z + r.z * side, y: 200, edge: e.id, from, along, heading, speed: 1.2, pace: 1.2, side, pose: "walk", pauseUntil: 0, next: -1, past: [], ...more });
}

/** How often somebody swings from one side to the other within two seconds. Less than three degrees nobody sees. */
function swings() {
  let last: number | null = null;
  let [h, top, way] = [0, 0, 0];
  let at: number[] = [];
  const seen = { most: 0, sum: 0 };
  const look = (heading: number, t: number) => {
    h += last === null ? 0 : angleDelta(last, heading);
    last = heading;
    const back = way ? (top - h) * way : Math.abs(h);
    if (way && back < 0) top = h;
    if (back < 0.05) return;
    if (way) {
      at = [...at.filter((q) => q > t - 2), t];
      seen.most = Math.max(seen.most, at.length);
      seen.sum += back;
    }
    [way, top] = [way ? -way : Math.sign(h), h];
  };
  return { seen, look };
}

describe("at a crossing", () => {
  const east: Spot = [100, 5];
  const over = leading(paved, [0, 5], [0, 0]).id;

  it("people who only pass by walk on, whatever comes along the road", () => {
    const life = new StreetLife(paved, random(7), QUIET);
    const p = somebody(life, paved, [-8, 5], east, { next: leading(paved, [0, 5], east).id });
    life.cars.push(driver(paved, -30, 7), { ...driver(paved, -55, 7), id: "car-2" });
    for (let i = 0; i < 12 / DT; i++) {
      life.step(DT, watching);
      expect(p.speed, `at ${p.x.toFixed(1)}`).toBeGreaterThan(1);
    }
    expect(p.x).toBeGreaterThan(3);
    expect(Math.abs(p.z - 5)).toBeLessThan(1);
  });

  it("people who want to cross stand at the kerb and look at the road, and a polite driver lets them go first", () => {
    for (const polite of [1, 0.1]) {
      const life = new StreetLife(paved, random(7), QUIET);
      const p = somebody(life, paved, [-4, 5], east, { next: over });
      const car = { ...driver(paved, -38, 8), polite };
      life.cars.push(car);
      let [stood, looked, passed, across] = [0, 9, 0, 0];
      let least = Infinity;
      for (let i = 1; i < 30 / DT && !(passed && across); i++) {
        life.step(DT, watching);
        const t = i * DT;
        if (p.speed < 0.05 && !across) {
          stood += DT;
          expect(p.pose).toBe("stand");
          looked = Math.abs(angleDelta(p.heading, 0));
        }
        if (!across && p.z < -2.5) across = t;
        if (!passed && car.x > 3) passed = t;
        least = Math.min(least, gapTo(p, { ...car, ...CAR_SIZE }) - PERSON_SIZE.wide);
      }
      const what = polite > 0.5 ? "polite" : "in a hurry";
      expect(stood, what).toBeGreaterThan(0.8);
      expect(stood, what).toBeLessThan(6);
      expect(looked, what).toBeLessThan(0.6);
      expect(across, what).toBeGreaterThan(0);
      expect(passed, what).toBeGreaterThan(0);
      expect(across < passed, what).toBe(polite > 0.5);
      expect(least, what).toBeGreaterThan(1);
    }
  });

  it("people at the kerb do not set off at the first glance", () => {
    const life = new StreetLife(paved, random(7), QUIET);
    const p = somebody(life, paved, [-4, 5], east, { next: over });
    let clear = false;
    life.carGap = () => (clear || life.t % 1 < 0.2 ? Infinity : 3);
    for (let i = 0; i < 10 / DT; i++) {
      life.step(DT, watching);
      if (i * DT > 5) expect([p.speed, p.pose], `after ${(i * DT).toFixed(1)} s`).toEqual([0, "stand"]);
    }
    clear = true;
    for (let i = 0; i < 6 / DT; i++) life.step(DT, watching);
    expect(p.z).toBeLessThan(1);
  });

  it("a driver does not let one after another cross for ever", () => {
    const life = new StreetLife(paved, random(7), QUIET);
    const car = driver(paved, -30, 8);
    life.cars.push(car);
    let came = 0;
    let gone = 0;
    let least = Infinity;
    for (let i = 0; i < 60 / DT && !gone; i++) {
      // Every other second somebody else comes to the kerb.
      if (i % (2 / DT) === 0) {
        somebody(life, paved, [-3, 5], east, { next: over, id: `one-${came++}` });
        if (life.people.length > 9) life.people.shift();
      }
      life.step(DT, watching);
      for (const p of life.people) least = Math.min(least, gapTo(p, { ...car, ...CAR_SIZE }) - PERSON_SIZE.wide);
      if (car.x > 4) gone = i * DT;
    }
    expect(gone).toBeGreaterThan(8);
    expect(gone).toBeLessThan(30);
    expect(least).toBeGreaterThan(0.1);
  });

  /** Cars in a row behind him, and he wants to come back. The first one stands on the zebra, the second one in front of it. */
  function rowBehind(back: number, n = 3) {
    const life = new StreetLife(paved, random(7), QUIET);
    const next = 2 * CAR_SIZE.long + 0.5;
    const cars = [1, 2, 3].slice(0, n).map((i) => ({ ...driver(paved, 5 - i * next), id: `car-${i}` }));
    life.cars.push(...cars);
    const me: Presence = { ...watching, x: 5, z: cars[0].z, heading: Math.PI / 2, mode: "car", back, line: Array.from({ length: 16 }, (_, i) => ({ x: 5 - i, z: cars[0].z })) };
    return { life, cars, me, next, at: cars.map((c) => c.x) };
  }

  it("drivers make room for a car that wants to come back before they let anybody cross, and just as much as it needs", () => {
    const { life, cars, me, next, at } = rowBehind(5);
    const p = somebody(life, paved, [-3, 5], east, { next: over });
    let least = Infinity;
    const run = (seconds: number, until: () => boolean) => {
      for (let i = 0; i < seconds / DT && !until(); i++) {
        life.step(DT, me);
        for (const [i, c] of cars.entries()) least = Math.min(least, gapTo(p, { ...c, ...CAR_SIZE }) - PERSON_SIZE.wide, ...cars.slice(i + 1).map((o) => Math.abs(c.x - o.x) - 2 * CAR_SIZE.long));
      }
      return until();
    };
    expect(run(14, () => cars[0].x < 5 - next - 5 && cars.every((c) => !c.back))).toBe(true);
    const gone = cars.map((c, i) => at[i] - c.x);
    for (const g of gone) expect(g, String(gone.map((q) => q.toFixed(1)))).toBeLessThan(9);
    expect(cars.map((c) => c.shut)).toEqual([-1, -1, -1]);
    // As long as he has not come back they stay where they are.
    const there = cars.map((c) => c.x);
    expect(run(6, () => cars.some((c, i) => Math.abs(c.x - there[i]) > 0.15))).toBe(false);
    // He is out of the way, and now it is the turn of whoever wants to cross.
    Object.assign(me, { x: 40, back: 0, line: [] });
    expect(run(15, () => p.z < -2.5)).toBe(true);
    expect(cars[0].x).toBeLessThan(0);
    expect(run(20, () => cars.every((c) => c.x > 5))).toBe(true);
    expect(least).toBeGreaterThan(0);
  });

  it("drivers see at once that somebody wants to come back, and whoever is turning round already goes on with that", () => {
    for (const [back, limit] of [[5, 7.3], [60, 15]] as const) {
      const { life, cars: [car], me, next } = rowBehind(back, 1);
      const gone = () => (back < 10 ? car.x < 5 - next - back && !car.back : forward(car.heading).x < -0.9);
      while (life.t < 60 && !gone()) life.step(DT, me);
      expect(life.t, `${back} m`).toBeLessThan(limit);
    }
  });

  it("drivers leave the street when the car in front of them wants all the way out of it", () => {
    const { life, cars, me, at } = rowBehind(60);
    const gone = (c: (typeof cars)[number], i: number) => c.x < at[i] - 25 || forward(c.heading).x < -0.9;
    let t = 0;
    while (t < 40 && !cars.every(gone)) {
      life.step(DT, me);
      t += DT;
      // They do not come back to have another look.
      for (const [i, c] of cars.entries()) if (c.x < at[i] - 3) expect(c.speed * forward(c.heading).x, `${c.id} after ${t.toFixed(1)} s`).toBeLessThan(0.5);
    }
    expect(t).toBeLessThan(35);
  });

  const go = (x: number, z: number, by: MissionSpec["by"]): MissionSpec => ({ title: "Trip", goal: "Get there", style: "stroll", by, tasks: [{ verb: "go", place: { name: "there", at: frame.toLatLng({ x, z }) } }] });

  it("he lets people cross, too, when he drives, and nobody steps out right in front of him", () => {
    // At the crossing without stripes it is his turn.
    for (const [by, before, x, first] of [["car", 40, 0, true], ["bike", 25, 0, true], ["car", 9, 0, false], ["car", 22, 80, false]] as const) {
      const tr = new Traveller(paved, { seed: 5, life: QUIET, memory: new Memory() });
      tr.placeAt(frame.toLatLng({ x: -110, z: 5 }));
      tr.bringVehicle(by);
      tr.startMission(go(130, 5, by));
      for (let i = 0; i < 90 / DT && !(tr.me.mode === by && tr.me.x > x - before); i++) tr.step(DT);
      expect(tr.me.x).toBeGreaterThan(x - before);
      const p = somebody(tr.life, paved, [x - 3, 5], [x + 60, 5], { next: leading(paved, [x, 5], [x, 0]).id });
      const what = `by ${by}, ${before} m away${x ? ", no stripes" : ""}`;
      let [across, passed] = [0, 0];
      let least = Infinity;
      const said = new Set<string>();
      for (let i = 1; i < 40 / DT && !(across && passed); i++) {
        tr.step(DT);
        said.add(tr.status);
        if (!across && p.z < -2.5) across = tr.t;
        if (!passed && tr.me.x > x + 3) passed = tr.t;
        least = Math.min(least, gapTo(p, { ...tr.me, ...CAR_SIZE }) - PERSON_SIZE.wide);
      }
      expect(across, what).toBeGreaterThan(0);
      expect(passed, what).toBeGreaterThan(0);
      expect(across < passed, what).toBe(first);
      expect(said.has("Letting somebody cross"), what).toBe(first);
      expect(least, what).toBeGreaterThan(0.8);
    }
  });

  it("he does not swing round somebody into a house that stands out a little further on", () => {
    const bay = town((way) => {
      way(street("Main Street", { sidewalk: "no", width: "4" }), [-160, 0], [-100, 0], [100, 0], [160, 0]);
      way(street("West Loop"), [-160, 0], [-160, -90], [-100, -90], [-100, 0]);
      way(street("East Loop"), [160, 0], [160, -90], [100, -90], [100, 0]);
      house(way, -90, 2.9, 90, 40);
      house(way, -90, -40, 90, -2.9);
      house(way, 20, -3, 26, -0.6);
    });
    for (const x of [12, 14, 16, 18]) {
      const tr = new Traveller(bay, { seed: 5, life: QUIET, memory: new Memory() });
      tr.placeAt(frame.toLatLng({ x: -130, z: 3 }));
      tr.bringVehicle("car");
      tr.startMission(go(130, 0, "car"));
      while (tr.t < 200 && !(tr.me.mode === "car" && tr.me.x > -30)) tr.step(DT);
      const p = somebody(tr.life, bay, [x, 1.6], [90, 1.6], { speed: 0, pose: "stand", pauseUntil: 1e9 });
      const from = tr.t;
      let [touched, least] = [0, Infinity];
      while (tr.t < from + 40 && tr.me.x < 40) {
        tr.step(DT);
        if (rim(tr.me).some((q) => isInsideHouse(bay, q))) touched++;
        least = Math.min(least, gapTo(p, { ...tr.me, ...CAR_SIZE }) - PERSON_SIZE.wide);
      }
      expect(touched, `somebody at ${x}`).toBe(0);
      expect(least, `somebody at ${x}`).toBeGreaterThan(0);
      expect(tr.me.x, `somebody at ${x}`).toBeGreaterThanOrEqual(40);
    }
  });
});

describe("passers-by", () => {
  it("who are on their way across walk on when a driver wants to get by, instead of going back and forth", () => {
    const { nodes, edges } = paved.graph;
    // The last one wants to get to him, and he stands on the other side.
    for (const [from, visits] of [[5, 0], [-5, 0], [5, 75]])
      for (const ahead of [8, 11, 14, 19, 24]) {
        const what = `from ${from}${visits ? " to him" : ""}, a car ${ahead} m away`;
        const life = new StreetLife(paved, random(7), QUIET);
        const me = { ...watching, z: -from * 1.8 };
        const p = life.spawnNear("public", me, 20)!;
        const e = edges.find((q) => q.kind === "crossing" && [q.a, q.b].some((n) => dist2(nodes[n], { x: 0, z: from }) < 0.1))!;
        Object.assign(p, { visits, x: 0, z: from * 0.7, edge: e.id, from: Math.abs(nodes[e.a].z) > 1 ? e.a : e.b, along: 2.5, speed: 1.1, pace: 1.1, heading: from > 0 ? 0 : Math.PI });
        life.cars.push(driver(paved, -ahead, 5));
        const car = life.cars[0];
        let least = Infinity;
        let [over, on] = [0, false];
        for (let i = 0; i < 25 / DT && (car.x < 12 || !over); i++) {
          life.step(DT, me);
          if (!over && p.z * Math.sign(from) < -2.5) over = i * DT;
          least = Math.min(least, gapTo(p, { ...car, ...CAR_SIZE }) - PERSON_SIZE.wide);
          // Its front stays off the stripes until they are over.
          on ||= !over && car.x + CAR_SIZE.long > -1.2;
        }
        if (ahead > 10) expect(on, what).toBe(false);
        expect(over, what).toBeGreaterThan(2);
        expect(over, what).toBeLessThan(8);
        expect(car.x, what).toBeGreaterThanOrEqual(12);
        expect(least, what).toBeGreaterThan(0.1);
      }
  });

  it("keep a hand's width from the walls, also at the corners", () => {
    const life = new StreetLife(old, random(3), { ...QUIET, people: 40, cars: 5 });
    const around = Array.from({ length: 16 }, (_, i) => forward((i * Math.PI) / 8));
    let [seen, least] = [0, Infinity];
    for (let i = 0; i < 60 / DT; i++) {
      life.step(DT, { ...watching, x: 4, z: 6 });
      if (i % 4) continue;
      for (const p of life.people) {
        if (Math.abs(p.x) > 8 && Math.abs(p.z) > 8) continue;
        seen++;
        least = Math.min(least, ...around.map((d) => toWall(old, p, d, 0.5)));
      }
    }
    expect(seen).toBeGreaterThan(2000);
    expect(least).toBeGreaterThan(0.12);
  });

  it("walk evenly along walls that run askew, and round a bend", () => {
    const uneven = town((way) => {
      way({ highway: "footway", width: "4" }, [-100, 0], [-60, 0], [0, 0], [20, 0], [21, 0.6], [22, 1.6], [70, 60]);
      way({ building: "yes" }, [-40, 2.4], [-28, 0.9], [-16, 2.4], [-4, 0.9], [8, 2.4], [8, 12], [-40, 12], [-40, 2.4]);
    });
    for (const [from, to] of [[-43, 8], [10, 27]]) {
      const life = new StreetLife(uneven, random(9), QUIET);
      const p = somebody(life, uneven, [from, 0], [100, 0], { side: 1.6 });
      const { seen, look } = swings();
      for (let i = 0; p.x < to && i < 60 / DT; i++) {
        life.step(DT, { ...watching, x: p.x, z: -20 });
        look(p.heading, life.t);
      }
      expect(p.x).toBeGreaterThanOrEqual(to);
      expect(seen.most).toBeLessThan(3);
    }
  });

  it("do not start out on a scrap of path that leads nowhere", () => {
    const life = new StreetLife(paved, random(3), { ...QUIET, people: 40 });
    const me = { ...watching, x: 30, z: 7 };
    let seen = 0;
    for (let i = 0; i < 30 / DT; i++) {
      life.step(DT, me);
      seen = Math.max(seen, life.people.length);
      for (const p of life.people) expect(Math.abs(p.x - 40) < 1 && p.z < 3.6 && p.z > 0.5, `${p.name} at ${p.x.toFixed(1)}, ${p.z.toFixed(1)}`).toBe(false);
    }
    expect(seen).toBeGreaterThan(20);
  });
});

describe("people in each other's way", () => {
  type Walker = StreetLife["people"][number];
  /** Let them walk, and watch how near two of them come to each other. */
  function meet(life: StreetLife, a: Walker, b: Walker, seconds: number, until: () => boolean) {
    let least = Infinity;
    let took = 0;
    for (; took < seconds && !until(); took += DT) {
      life.step(DT, watching);
      least = Math.min(least, dist2(a, b));
    }
    return { least, took };
  }
  const stands = { speed: 0, pose: "stand" as const, pauseUntil: 1e9 };

  it("step aside in good time for somebody who stands there", () => {
    // On a wide pavement, and in an old street where the wall is right beside them.
    for (const [w, x, z] of [[paved, -60, 5], [old, 40, 2.15]] as const)
      for (const off of [-0.4, -0.2, -0.1, -0.06, -0.02, 0, 0.02, 0.06, 0.08, 0.1, 0.14, 0.2, 0.4]) {
        const life = new StreetLife(w, random(7), QUIET);
        const line = w === old ? 0 : z;
        const p = somebody(life, w, [x - 7, line], [x + 20, line], { side: z - line });
        const q = somebody(life, w, [x, z + off], [x + 20, z + off], stands);
        const { seen, look } = swings();
        const { least, took } = meet(life, p, q, 12, () => (look(p.heading, life.t), p.x > x + 4));
        const what = `${w === old ? "between houses" : "on the pavement"}, ${off} m beside the line`;
        expect(p.x, what).toBeGreaterThan(x + 4);
        expect(least, what).toBeGreaterThan(0.5);
        expect(took, what).toBeLessThan(11 / 1.2 + 1.5);
        expect(seen.most, what).toBeLessThan(4);
      }
  });

  it("pass each other, and pass somebody slower, without a touch", () => {
    for (const [x, to, speed] of [[-52, -100, 1.2], [-58, 0, 0.8]] as const) {
      const life = new StreetLife(paved, random(7), QUIET);
      const p = somebody(life, paved, [-61, 5], [0, 5], { speed: 1.4, pace: 1.4 });
      const q = somebody(life, paved, [x, 5], [to, 5], { speed, pace: speed });
      const { least } = meet(life, p, q, 25, () => p.x > q.x + 2);
      const what = to < x ? "face to face" : "overtaking";
      expect(p.x, what).toBeGreaterThan(q.x + 2);
      expect(least, what).toBeGreaterThan(0.45);
    }
  });

  it("go with the side that somebody has chosen who comes towards them", () => {
    for (const side of [1, -1]) {
      const life = new StreetLife(paved, random(7), QUIET);
      // By themselves they would step to the other side, for there is more room.
      const p = somebody(life, paved, [-61, 5], [0, 5], { side: 0.12 * side });
      const q = somebody(life, paved, [-57.6, 5], [-100, 5], { side: 0.12 * side });
      q.passes = { id: p.id, side: -side, t: 0 };
      const { least, took } = meet(life, p, q, 12, () => p.x > q.x + 2);
      expect(least).toBeGreaterThan(0.6);
      expect(took).toBeLessThan(3);
    }
  });

  it("wait behind somebody where there is no way past", () => {
    const life = new StreetLife(narrow, random(7), QUIET);
    const p = somebody(life, narrow, [-8, 0], [60, 0]);
    const q = somebody(life, narrow, [0, 0], [60, 0], { ...stands, pauseUntil: 9 });
    const { least } = meet(life, p, q, 8.5, () => false);
    expect(least).toBeGreaterThan(0.5);
    expect(p.speed).toBeLessThan(0.3);
    expect(p.x).toBeLessThan(q.x);
  });

  it("do not stop for a rest where nobody could get past them", () => {
    const life = new StreetLife(narrow, random(5), { ...QUIET, people: 40 });
    let inside = 0;
    const rests = new Set<string>();
    for (let i = 0; i < 300 / DT; i++) {
      life.step(DT, { ...watching, x: 0, z: 40 });
      for (const p of life.people) {
        if (Math.abs(p.x) > 50 || Math.abs(p.z) > 0.55) continue;
        inside += DT;
        // Whoever turns back there stops for a moment before that.
        if (p.pauseUntil > life.t + 2.9) rests.add(p.id);
      }
    }
    expect(inside).toBeGreaterThan(400);
    expect(rests.size).toBe(0);
  });

  it("stand still when something holds them up, instead of treading on the spot, and turn back", () => {
    const life = new StreetLife(narrow, random(7), QUIET);
    const p = somebody(life, narrow, [-8, 0], [60, 0]);
    life.still = [{ id: "van", kind: "thing", x: 2, y: 200, z: 0, heading: Math.PI / 2, speed: 0, ...CAR_SIZE }];
    let [treads, back] = [0, 0];
    let last = { x: p.x, z: p.z };
    for (let i = 0; i < 25 / DT && !back; i++) {
      life.step(DT, watching);
      if (p.pose === "walk" && p.speed > 0.4 && dist2(p, last) < 0.2 * p.speed * DT) treads += DT;
      expect(p.x).toBeLessThan(0.2);
      expect(Math.abs(p.z), `at ${p.x.toFixed(2)}`).toBeLessThan(0.45);
      last = { x: p.x, z: p.z };
      if (i * DT > 6 && p.x < -9) back = i * DT;
    }
    expect(back).toBeGreaterThan(0);
    expect(treads).toBeLessThan(0.6);
  });

  it("walk round a car that stands in their way, whichever way it stands there", () => {
    const across = leading(paved, [0, 5], [0, 0]);
    const kerb = Math.abs(paved.graph.nodes[across.a].z) > 1 ? across.a : across.b;
    for (const turn of [0, 0.5, -0.5])
      for (const x of [-2, -1.5, -0.5, 0, 0.5, 1.5, 2]) {
        const life = new StreetLife(paved, random(7), QUIET);
        const p = somebody(life, paved, [0, 4.4], [0, 0], { edge: across.id, from: kerb, along: 2 });
        const car = { x, y: 200, z: 1.8, heading: Math.PI / 2 + turn, speed: 0, ...CAR_SIZE };
        life.still = [{ id: "car", kind: "thing", ...car }];
        const { seen, look } = swings();
        let [least, treads, t] = [Infinity, 0, 0];
        for (; t < 15 && p.z > -2.5; t += DT) {
          const { x, z } = p;
          life.step(DT, watching);
          look(p.heading, t);
          least = Math.min(least, gapTo(p, car));
          if (dist2(p, { x, z }) < 0.3 * DT) treads += DT;
        }
        const what = `turned by ${turn}, ${x} m to the side`;
        // Straight across takes 5.7 s.
        expect(t, what).toBeLessThan(9);
        expect(treads, what).toBeLessThan(0.2);
        expect(least, what).toBeGreaterThan(0.3);
        expect(seen.most, what).toBeLessThan(4);
      }
  });

  it("walk round the other side where a car stands close to the wall", () => {
    for (const gap of [0.1, 0.3, 0.9]) {
      const life = new StreetLife(old, random(7), QUIET);
      const p = somebody(life, old, [20, 0], [60, 0], { side: 2.1 });
      const car = { x: 28, y: 200, z: 2.6 - gap - CAR_SIZE.wide, heading: Math.PI / 2, speed: 0, ...CAR_SIZE };
      life.still = [{ id: "car", kind: "thing", ...car }];
      let [least, beside] = [Infinity, 0];
      for (let t = 0; t < 16 && p.x < 33; t += DT) {
        life.step(DT, watching);
        least = Math.min(least, gapTo(p, car));
        if (Math.abs(p.x - 28) < 1) beside = p.z;
      }
      const what = `${gap} m between the car and the wall`;
      expect(p.x, what).toBeGreaterThanOrEqual(33);
      expect(beside > car.z, what).toBe(gap > 0.5);
      expect(least, what).toBeGreaterThan(0.2);
    }
  });

  it("see that the gap beside a car is too narrow further on, although it looks wide enough where it begins", () => {
    for (const [world, right] of [[old, true], [pier, false]] as const) {
      const life = new StreetLife(world, random(7), QUIET);
      const p = somebody(life, world, [20, 0], [60, 0], { side: 1.9 });
      const car = { x: 28, y: 200, z: 2.6 - 0.7 - CAR_SIZE.wide, heading: Math.PI / 2, speed: 0, ...CAR_SIZE };
      life.still = [{ id: "car", kind: "thing", ...car }];
      let beside = 0;
      for (let t = 0; t < 18 && p.x < 33; t += DT) {
        life.step(DT, watching);
        if (Math.abs(p.x - 28) < 1) beside = p.z;
      }
      const what = right ? "a straight wall" : "a pier in the middle";
      expect(p.x, what).toBeGreaterThanOrEqual(33);
      expect(beside > car.z, what).toBe(right);
    }
  });

  it("let a car that drives past go first, and do not run along with it", () => {
    const across = leading(paved, [0, 5], [0, 0]);
    const kerb = Math.abs(paved.graph.nodes[across.a].z) > 1 ? across.a : across.b;
    for (const [from, v] of [[-3.5, 3], [3.5, -3], [-2.5, 1.5], [2.5, -1.5]]) {
      const life = new StreetLife(paved, random(7), QUIET);
      const p = somebody(life, paved, [0, 4.4], [0, 0], { edge: across.id, from: kerb, along: 2 });
      const car = { id: "car", kind: "car" as const, x: from, y: 200, z: 1.8, heading: (Math.sign(v) * Math.PI) / 2, speed: Math.abs(v), ...CAR_SIZE };
      life.still = [car];
      let [least, off, t] = [Infinity, 0, 0];
      for (; t < 15 && p.z > -2.5; t += DT) {
        life.step(DT, watching);
        car.x += v * DT;
        least = Math.min(least, gapTo(p, car));
        off = Math.max(off, Math.abs(p.x));
      }
      const what = `from ${from} at ${v} m/s`;
      expect(t, what).toBeLessThan(11);
      expect(least, what).toBeGreaterThan(0.25);
      expect(off, what).toBeLessThan(0.7);
    }
  });

  it("walk along a wall without bouncing off it", () => {
    const life = new StreetLife(old, random(7), QUIET);
    const p = somebody(life, old, [20, 0], [60, 0], { side: 2.1 });
    const { seen, look } = swings();
    for (let i = 0; i < 6 / DT; i++) {
      // A driver wants them nearer to the wall than they can go.
      life.inTheWay.set(p.id, { x: 0, z: 1 });
      life.step(DT, watching);
      look(p.heading, i * DT);
    }
    expect(p.z).toBeGreaterThan(2.3);
    expect(p.z).toBeLessThan(2.61);
    expect(p.x).toBeGreaterThan(23);
    expect(seen.most).toBeLessThan(3);
  });

  it("get past two or three others at once, however they meet", () => {
    // Each of them stands there, comes towards them or goes the same way more slowly.
    const square = town((way) => way({ highway: "pedestrian", width: "8" }, [-100, 0], [0, 0], [100, 0]));
    const rand = random(4242);
    let [near, nearest, swung, worst] = [0, Infinity, 0, 0];
    for (let n = 0; n < 300; n++) {
      const life = new StreetLife(square, random(7), QUIET);
      const p = somebody(life, square, [-16, 0], [60, 0], { side: rand() * 1.4 });
      const others = Array.from({ length: 2 + (n % 2) }, () => {
        const [kind, t, side, v] = [Math.floor(rand() * 3), 3 + rand() * 3, (rand() - 0.5) * 2, 0.7 + rand() * 0.8];
        const x = -16 + 1.2 * t;
        if (kind === 0) return somebody(life, square, [x, 0], [60, 0], { side, ...stands });
        return kind === 1 ? somebody(life, square, [x + v * t, 0], [-60, 0], { side, speed: v, pace: v }) : somebody(life, square, [x, 0], [60, 0], { side, speed: v / 2, pace: v / 2 });
      });
      const { seen, look } = swings();
      let least = Infinity;
      for (let t = 0; t < 10; t += DT) {
        life.step(DT, watching);
        look(p.heading, t);
        least = Math.min(least, ...others.map((o) => dist2(p, o)));
      }
      if (least < 0.45) near++;
      nearest = Math.min(nearest, least);
      if (seen.most > 4) swung++;
      worst = Math.max(worst, seen.most);
    }
    expect(nearest).toBeGreaterThan(0.3);
    expect(near).toBeLessThan(4);
    expect(swung).toBeLessThan(9);
    expect(worst).toBeLessThan(12);
  });

  it("make up their mind once when a driver keeps asking them to step aside", () => {
    const life = new StreetLife(paved, random(7), QUIET);
    const p = somebody(life, paved, [-60, 5], [0, 5]);
    const { seen, look } = swings();
    for (let i = 0; i < 6 / DT; i++) {
      // The question comes and goes several times a second.
      if (i % 9 < 3) life.inTheWay.set(p.id, { x: 0, z: 1 });
      else life.inTheWay.delete(p.id);
      life.step(DT, watching);
      look(p.heading, i * DT);
    }
    expect(p.z).toBeGreaterThan(5.4);
    expect(seen.most).toBeLessThan(4);
  });

  it("do not step into a parked car when a driver asks them to step aside right there", () => {
    for (const [turn, begins] of [[0, 25.6], [0, 27.5], [0.4, 25.6], [0.4, 28], [-0.4, 25.6], [-0.4, 28]]) {
      const life = new StreetLife(old, random(7), QUIET);
      const p = somebody(life, old, [20, 0], [60, 0]);
      const car = { x: 28, y: 200, z: 1.5, heading: Math.PI / 2 + turn, speed: 0, ...CAR_SIZE };
      life.still = [{ id: "car", kind: "thing", ...car }];
      let [least, asked] = [Infinity, 0];
      for (let t = 0; t < 20 && p.x < 33; t += DT) {
        if (p.x > begins && asked < 1.5) {
          life.inTheWay.set(p.id, { x: 0, z: 1 });
          asked += DT;
        }
        life.step(DT, watching);
        least = Math.min(least, gapTo(p, car));
      }
      const what = `turned by ${turn}, asked at ${begins}`;
      // On past it, or back: whichever they choose, not through it.
      expect(least, what).toBeGreaterThan(0.12);
      expect(Math.abs(p.x - 28), what).toBeGreaterThan(5);
    }
  });

  it("do not stroll into a path that leads nowhere after a few metres", () => {
    // One turns off the pavement, the other one goes straight on where the pavement ends at a crossing.
    for (const [x, z, inside] of [[70, 12, (p: Walker) => Math.abs(p.x - 80) < 3 && p.z > 8], [140, 12, (p: Walker) => p.x > 153]] as const) {
      const life = new StreetLife(paved, random(3), { ...QUIET, people: 40 });
      let near = 0;
      for (let i = 0; i < 90 / DT; i++) {
        life.step(DT, { ...watching, x, z });
        for (const p of life.people) {
          if (Math.abs(p.x - x - 10) < 3) near += DT;
          expect(inside(p), `${p.name} at ${p.x.toFixed(1)}, ${p.z.toFixed(1)}`).toBe(false);
        }
      }
      expect(near).toBeGreaterThan(20);
    }
  });

  it("do not go round and round a monument", () => {
    // Eight short paths round it. The two ways out leave it at a right angle.
    const round = Array.from({ length: 8 }, (_, i): Spot => [Math.round(700 * Math.sin((i * Math.PI) / 4)) / 100, Math.round(-700 * Math.cos((i * Math.PI) / 4)) / 100]);
    const square = town((way) => {
      way({ highway: "footway" }, ...round, round[0]);
      way({ highway: "footway" }, round[0], [0, -120], [90, -120]);
      way({ highway: "footway" }, round[4], [0, 120], [90, 120], [90, -120]);
    });
    for (let seed = 1; seed <= 12; seed++) {
      const life = new StreetLife(square, random(seed * 77), QUIET);
      const p = somebody(life, square, [0, -20], [0, 0]);
      let [t, inside] = [0, 0];
      for (; t < 200 && (t < 15 || dist2(p, { x: 0, z: 0 }) < 12); t += DT) {
        life.step(DT, { ...watching, x: 30, z: 0 });
        if (dist2(p, { x: 0, z: 0 }) < 9) inside += DT;
      }
      // Once round is 43 m, 36 s.
      expect(inside, `seed ${seed}`).toBeLessThan(65);
    }
  });
});

describe("his own walk", () => {
  /** A crooked passage, 1.6 m wide. */
  const alley = town((way) => {
    way({ highway: "footway", width: "1.6" }, [0, 0], [20, 0], [20, 20], [40, 20]);
    for (const [x0, z0, x1, z1] of [[2, 1, 18.9, 30], [-10, -20, 40, -1], [21.1, 0, 40, 18.9], [19, 21.1, 50, 40]]) house(way, x0, z0, x1, z1);
  });
  const go = (x: number, z: number): MissionSpec => ({ title: "Trip", goal: "Get there", style: "stroll", by: "foot", tasks: [{ verb: "go", place: { name: "there", at: frame.toLatLng({ x, z }) } }] });
  function stroll(w: World, from: Spot, to: Spot, opts: TravellerOptions, seconds = 200) {
    const tr = new Traveller(w, { memory: new Memory(), life: QUIET, ...opts });
    tr.placeAt(frame.toLatLng({ x: from[0], z: from[1] }));
    tr.startMission(go(...to));
    const { seen, look } = swings();
    let [creeps, fastest] = [0, 0];
    while (tr.t < seconds && (tr.t < 2 || tr.mission!.state === "running")) {
      const { heading } = tr.me;
      tr.step(DT);
      if (tr.me.pose === "walk" || tr.me.pose === "stand") look(tr.me.heading, tr.t);
      if (tr.me.speed > 0.6) fastest = Math.max(fastest, Math.abs(angleDelta(heading, tr.me.heading)) / DT);
      if (tr.me.speed > 0.05 && tr.me.speed < 0.35) creeps += DT;
    }
    return { tr, creeps, fastest, ...seen };
  }

  it("begins on the pavement or at the edge of the road, on the side somebody points at, and not on a junction", () => {
    const kerbs = town((way) => {
      way(street("Main Street"), [-100, 0], [0, 0], [100, 0]);
      way(street("Side Street"), [0, 0], [0, 60], [100, 60], [100, 0]);
    });
    const put = (w: World, x: number, z: number) => {
      const tr = new Traveller(w, { seed: 1, life: QUIET, memory: new Memory() });
      expect(tr.placeAt(frame.toLatLng({ x, z }))).toBe(true);
      return tr.me;
    };
    for (const [z, side] of [[0.8, 1], [6, 1], [-0.8, -1], [-6, -1]]) {
      expect(put(kerbs, -50, z).z, `${z}`).toBeCloseTo(4.4 * side, 1);
      // No pavement here, and the wall is 2.6 m from the middle.
      expect(put(old, -50, z / 4).z, `${z}`).toBeCloseTo(1.4 * side, 1);
    }
    for (const [x, z] of [[0, 0], [1, -1], [-1, 1], [0.5, 2]]) {
      const me = put(kerbs, x, z);
      expect(Math.max(Math.abs(me.x), Math.abs(me.z)), `${x},${z}`).toBeGreaterThan(4.3);
      expect(Math.min(Math.abs(me.x), Math.abs(me.z)), `${x},${z}`).toBeGreaterThan(4.3);
    }
    // Neither on the zebra nor on the road: the pavement has a line of its own here.
    for (const [x, z] of [[0, 1], [40, -1], [-60, 0.5]]) expect(Math.abs(put(paved, x, z).z), `${x},${z}`).toBeGreaterThan(4.6);
    // A path drawn through the corner of a house.
    const corner = town((way) => {
      way({ highway: "footway" }, [-60, 0], [60, 0], [60, 60], [-60, 60], [-60, 0]);
      house(way, -0.7, -8, 0.7, 0.8);
    });
    const me = put(corner, 0, 0);
    expect(isInsideHouse(corner, me)).toBe(false);
    expect(dist2(me, { x: 0, z: 0 })).toBeLessThan(62);
  });

  it("goes round sharp corners in one go, at a walk", () => {
    for (const [w, from, to, much] of [[old, [-80, 0], [0, 70], 0.3], [alley, [0, 0], [39, 20], 0.35]] as const)
      for (const seed of [1, 2, 3]) {
        const s = stroll(w, [...from], [...to], { seed });
        const what = `${w === old ? "old town" : "alley"}, seed ${seed}`;
        expect(s.tr.mission!.state, what).toBe("done");
        expect(s.creeps, what).toBeLessThan(0.8);
        expect(s.most, what).toBeLessThan(3);
        expect(s.sum, what).toBeLessThan(much);
        // He sees the corner coming and begins to turn before it, instead of spinning round on it.
        expect(s.fastest, what).toBeLessThan(1.6);
      }
  });

  it("does not waver among people and cars", () => {
    for (const [w, from, to, seeds] of [[old, [-80, 0], [0, 70], [3, 4]], [paved, [-60, 5], [100, -5], [1]]] as const)
      for (const seed of seeds) {
        const s = stroll(w, [...from], [...to], { seed, life: { ...QUIET, people: 26, cars: 12 } }, 110);
        expect(s.most, `seed ${seed}`).toBeLessThan(6);
      }
  });
});
