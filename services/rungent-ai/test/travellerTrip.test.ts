import { beforeAll, describe, expect, it } from "vitest";
import { angleDelta, dist2, forward, Frame, headingOf, rightOf, type Vec2 } from "../src/traveller/geo";
import { BUSY, QUIET, type LifeOptions } from "../src/traveller/life";
import { Memory } from "../src/traveller/memory";
import type { Question } from "../src/traveller/mind";
import type { TravelMode } from "../src/traveller/navgraph";
import type { OsmElement } from "../src/traveller/osm";
import { covered, type ObstacleKind } from "../src/traveller/moves";
import { ITEM_LABELS, Traveller, type ItemKind, type MissionSpec, type TravellerEvent, type TravellerOptions } from "../src/traveller/traveller";
import { buildWorld, groundAt, isInsideHouse, type World } from "../src/traveller/world";

type Tags = Record<string, string>;
type Spot = [east: number, south: number];

const HERE = { lat: 50.0865, lng: 14.4114 };
const frame = new Frame(HERE);
const DT = 0.05;

/**
 * Blocks of houses round a crossroads, with a zebra on each arm, a lane that runs
 * from one street to the other behind the houses, a narrow alley between two of
 * them with a long way round it, and a hill in the east.
 */
function crossroads(): World {
  const elements: OsmElement[] = [];
  const known = new Map<string, number>();
  const add = (e: Omit<OsmElement, "id">) => elements.push({ ...e, id: elements.length + 1 });
  const node = (spot: Spot, tags?: Tags) => {
    const p = frame.toLatLng({ x: spot[0], z: spot[1] });
    const id = add({ type: "node", lat: p.lat, lon: p.lng, tags });
    known.set(String(spot), id);
    return id;
  };
  const way = (tags: Tags, ...line: Spot[]) => add({ type: "way", tags, nodes: line.map((p) => known.get(String(p)) ?? node(p)) });
  for (const p of [[-14, 0], [14, 0], [0, -14], [0, 14]] as Spot[]) node(p, { highway: "crossing", crossing: "zebra" });
  way({ highway: "residential", name: "Long Street", sidewalk: "both", width: "7" }, [-260, 0], [-120, 0], [-60, 0], [-14, 0], [0, 0], [14, 0], [120, 0], [260, 0]);
  way({ highway: "residential", name: "Cross Street", sidewalk: "both", width: "7" }, [0, -160], [0, -90], [0, -14], [0, 0], [0, 14], [0, 60], [0, 160]);
  way({ highway: "footway", name: "Back Lane", width: "3" }, [-120, 0], [-120, 60], [0, 60]);
  way({ highway: "footway", name: "The Alley", width: "3" }, [-60, 0], [-60, -90]);
  way({ highway: "footway", name: "North Lane", width: "3" }, [-60, -90], [0, -90]);
  for (const [x0, z0, x1, z1] of [[-110, 10, -10, 54], [-110, -60, -61.8, -10], [-58.2, -60, -10, -10], [10, -60, 110, -10], [10, 10, 110, 60]])
    way({ building: "yes", "building:levels": "4" }, [x0, z0], [x1, z0], [x1, z1], [x0, z1], [x0, z0]);
  return buildWorld({ elements }, HERE, (p) => height(frame.toLocal(p)), "made up", { precise: true });
}
const height = (p: Vec2) => 200 + Math.max(0, p.x - 60) * 0.05;

let world: World;
beforeAll(() => {
  world = crossroads();
});

const place = (x: number, z: number, name = "there") => ({ name, at: frame.toLatLng({ x, z }) });
const mission = (tasks: MissionSpec["tasks"], more: Partial<MissionSpec> = {}): MissionSpec => ({ title: "Trip", goal: "Get there", style: "stroll", tasks, ...more });
const go = (x: number, z: number, more: Partial<MissionSpec> = {}) => mission([{ verb: "go", place: place(x, z) }], more);

/** A traveller at a spot, and a clock for him that watches every single step he takes. */
function send(from: Spot, spec: MissionSpec | null, opts: TravellerOptions & { life?: LifeOptions } = {}) {
  const tr = new Traveller(world, { seed: 5, life: QUIET, memory: new Memory(), ...opts });
  expect(tr.placeAt(frame.toLatLng({ x: from[0], z: from[1] }))).toBe(true);
  const events: TravellerEvent[] = [];
  const seen = { poses: new Set<string>(), modes: new Set<TravelMode>(), fastest: 0, inHouse: 0, offGround: 0, metres: 0, held: new Map<string, Set<ItemKind>>() };
  let last = { ...tr.me };
  const run = (seconds: number, until: () => boolean = () => false) => {
    const end = tr.t + seconds;
    while (tr.t < end && !until()) {
      tr.step(DT);
      events.push(...tr.drainEvents());
      const { me } = tr;
      const moved = dist2(me, last);
      seen.metres += moved;
      seen.poses.add(me.pose);
      seen.modes.add(me.mode);
      if (me.mode === "foot") {
        seen.fastest = Math.max(seen.fastest, moved / DT);
        if (isInsideHouse(world, me)) seen.inHouse++;
        if (!/vault|climb|jump|step_over/.test(me.pose)) seen.offGround = Math.max(seen.offGround, Math.abs(me.y - groundAt(world, me)));
      }
      if (me.holds) seen.held.set(me.pose, (seen.held.get(me.pose) ?? new Set()).add(me.holds));
      last = { ...me };
    }
    // Nobody can choose between two things that are called the same.
    for (const d of tr.decisions) expect(new Set(d.options.map((o) => o.label)).size, d.situation).toBe(d.options.length);
    return until();
  };
  if (spec) tr.startMission(spec);
  const finished = () => tr.mission !== null && tr.mission.state !== "running";
  return { tr, run, seen, events, finished, said: () => events.flatMap((e) => (e.type === "say" ? [e.text] : [])) };
}
const near = (tr: Traveller, x: number, z: number) => dist2(tr.me, { x, z });

describe("a trip on foot", () => {
  it("goes from one place to the other on the ground, round the houses, at the pace of a person", () => {
    const { tr, run, seen, finished } = send([-115, 0], go(0, 130));
    expect(run(400, finished)).toBe(true);
    expect(tr.mission!.state).toBe("done");
    expect(near(tr, 0, 130)).toBeLessThan(6);
    expect(seen.inHouse).toBe(0);
    expect(seen.offGround).toBeLessThan(0.35);
    expect(seen.fastest).toBeLessThan(2.2);
    expect(seen.metres).toBeGreaterThan(200);
    expect(seen.metres).toBeLessThan(320);
    expect([...seen.modes]).toEqual(["foot"]);
  });

  it("climbs a hill with his feet on it", () => {
    const { tr, run, seen, finished } = send([20, 4], go(240, 4, { by: "foot" }));
    expect(run(400, finished)).toBe(true);
    expect(tr.me.y).toBeGreaterThan(208);
    expect(seen.offGround).toBeLessThan(0.35);
  });

  it("is the same trip again with the same seed", () => {
    const [a, b] = [0, 1].map(() => {
      const s = send([-115, 0], go(0, 130), { life: BUSY, seed: 9 });
      s.run(60);
      return [s.tr.me.x, s.tr.me.z, s.tr.me.heading];
    });
    expect(a).toEqual(b);
  });

  it("stops when he is told to, and stands on the ground", () => {
    const { tr, run, seen } = send([-115, 0], go(0, 130));
    run(20);
    tr.stop();
    run(5);
    const at = { ...tr.me };
    run(10);
    expect(dist2(tr.me, at)).toBeLessThan(0.05);
    expect(tr.mission?.state).not.toBe("running");
    expect(seen.offGround).toBeLessThan(0.35);
  });
});

describe("the way he travels", () => {
  const withVehicles = (spec: MissionSpec) => {
    const s = send([-200, 4], null);
    s.tr.bringVehicle("bike");
    s.tr.bringVehicle("car");
    s.tr.startMission(spec);
    return s;
  };

  it("takes the car, the bike or his feet, whatever they asked for", () => {
    for (const by of ["car", "bike", "foot"] as const) {
      const { tr, run, seen, finished } = withVehicles(go(200, 4, { by }));
      expect(run(600, finished), by).toBe(true);
      expect(tr.mission!.state, by).toBe("done");
      expect([...seen.modes].sort(), by).toEqual([...new Set<TravelMode>(["foot", by])].sort());
      expect(near(tr, 200, 4), by).toBeLessThan(15);
      expect(tr.me.mode, "in the end he stands on his own feet").toBe("foot");
    }
  });

  it("leaves what he drove at the kerb, clear of the houses and off the middle of the road", () => {
    for (const by of ["car", "bike"] as const) {
      const { tr, run, finished } = withVehicles(go(90, 6, { by }));
      expect(run(600, finished), by).toBe(true);
      const v = tr.vehicles.find((x) => x.kind === by)!;
      expect(Math.abs(v.z), by).toBeGreaterThan(1.5);
      expect(Math.abs(v.z), by).toBeLessThan(9);
      expect(isInsideHouse(world, v), by).toBe(false);
      expect(v.speed).toBe(0);
    }
  });

  it("ends beside what he drove, never inside it, even when that stands on the very spot he was sent to", () => {
    for (const by of ["car", "bike"] as const)
      for (const z of [-2.4, 0, 2.4, 4]) {
        const { tr, run, finished } = withVehicles(go(90, z, { by }));
        expect(run(600, finished), `${by} ${z}`).toBe(true);
        const v = tr.vehicles.find((x) => x.kind === by)!;
        const across = Math.abs((tr.me.x - v.x) * Math.cos(v.heading) + (tr.me.z - v.z) * Math.sin(v.heading));
        const along = Math.abs((tr.me.x - v.x) * Math.sin(v.heading) - (tr.me.z - v.z) * Math.cos(v.heading));
        expect(across > (by === "car" ? 0.95 : 0.3) || along > (by === "car" ? 2.1 : 0.95), `${by} ${z}: ${across.toFixed(2)} ${along.toFixed(2)}`).toBe(true);
        expect(near(tr, 90, z), `${by} ${z}`).toBeLessThan(9);
      }
  });

  it("says so when there is no such thing here, and goes anyway", () => {
    const { tr, run, finished } = send([-115, 0], go(0, 130, { by: "car" }));
    tr.vehicles = [];
    expect(run(500, finished)).toBe(true);
    expect(tr.mission!.state).toBe("done");
  });
});

describe("things in his way", () => {
  /** Into the alley, and as soon as he is in it something stands before him. */
  const alley = (kind: ObstacleKind, more: TravellerOptions = {}) => {
    const s = send([-60, -4], go(-60, -92), more);
    expect(s.run(60, () => s.tr.me.z < -13)).toBe(true);
    const o = s.tr.dropObstacle(kind, 14)!;
    expect(o, kind).not.toBeNull();
    expect(o.z).toBeGreaterThan(-60);
    return { ...s, o };
  };

  it("simply steps over a chain, even where he could walk round it", () => {
    const { tr, run, seen, finished } = send([-120, 20], go(-20, 60));
    run(4);
    tr.dropObstacle("chain", 12);
    expect(run(60, () => tr.status === "Going to step over it" && tr.me.pose !== "step_over"), tr.status).toBe(true);
    expect(run(20, () => tr.me.pose === "step_over")).toBe(true);
    expect(tr.status).toBe("Stepping over it");
    expect(run(400, finished)).toBe(true);
    expect([...seen.poses]).toContain("step_over");
  });

  it("walks round the end of a wall where there is room, and gets over it where there is none", () => {
    const open = send([-120, 20], go(-20, 60));
    open.run(4);
    open.tr.dropObstacle("low_wall", 12);
    expect(open.run(400, open.finished)).toBe(true);
    expect([...open.seen.poses].join(" ")).not.toMatch(/vault|climb/);
    const { tr, run, seen, finished } = alley("low_wall");
    expect(run(400, finished)).toBe(true);
    expect([...seen.poses].join(" ")).toMatch(/vault|climb/);
    expect(near(tr, -60, -92)).toBeLessThan(6);
  });

  it("gets to his goal whatever stands in the alley, and never through a house", () => {
    for (const kind of ["chain", "high_wall", "locked_gate", "roadworks", "scaffold", "crowd", "van", "puddle"] as const) {
      const { tr, run, seen, finished } = alley(kind);
      expect(run(900, finished), kind).toBe(true);
      expect(tr.mission!.state, kind).toBe("done");
      expect(near(tr, -60, -92), kind).toBeLessThan(6);
      expect(seen.inHouse, kind).toBe(0);
    }
  });

  it("does not walk through a thing it stands before", () => {
    for (const kind of ["high_wall", "van", "roadworks"] as const) {
      const { tr, run, o, finished } = alley(kind);
      let through = 0;
      run(900, () => {
        if (/^(walk|run|stand|think)$/.test(tr.me.pose) && covered(o, tr.me, tr.me, -0.1)) through++;
        return finished();
      });
      expect(through, kind).toBe(0);
    }
  });

  it("remembers a wall he could not get over, and next time goes the other way at once", () => {
    const memory = new Memory();
    const first = alley("high_wall", { memory });
    first.o.height = 3.4;
    expect(first.run(900, first.finished)).toBe(true);
    expect(Object.values(memory.data.places).some((p) => /wall/i.test(p.what))).toBe(true);
    const later = send([-60, -4], go(-60, -92), { memory });
    later.tr.obstacles.push(first.o);
    let closest = Infinity;
    later.run(900, () => {
      closest = Math.min(closest, dist2(later.tr.me, first.o));
      return later.finished();
    });
    expect(later.tr.mission!.state).toBe("done");
    expect(closest).toBeGreaterThan(12);
  });

  it("goes on as soon as somebody clears the way", () => {
    const { tr, run, o, finished } = alley("high_wall");
    run(2);
    tr.removeObstacle(o.id);
    expect(tr.obstacles).toHaveLength(0);
    expect(run(120, finished)).toBe(true);
  });
});

describe("what people give him and ask of him", () => {
  it("takes a present, shows it in his hand and keeps it", () => {
    const { tr, run, seen, said } = send([-115, 0], go(0, 130));
    run(10);
    tr.offer("snack", null, "Eva");
    run(20);
    expect(tr.items.map((i) => i.kind)).toContain("snack");
    expect(seen.held.get("hand_over")).toEqual(new Set(["snack"]));
    expect(tr.me.holds).toBeNull();
    expect(said().join(" ")).toMatch(new RegExp(ITEM_LABELS.snack, "i"));
  });

  it("turns to whoever hands him something, and they hold it out to him", () => {
    const { tr, run, said } = send([-115, 0], go(0, 130));
    run(10);
    // Beside the way, a few steps ahead of him.
    const f = forward(tr.me.heading);
    const r = rightOf(tr.me.heading);
    tr.life.setPlayer({ id: "player-1", name: "Eva", role: "public", x: tr.me.x + f.x * 3 + r.x, y: tr.me.y, z: tr.me.z + f.z * 3 + r.z });
    const eva = tr.life.people.find((p) => p.id === "player-1")!;
    tr.offer("snack", "player-1", "You");
    let least = Infinity;
    let held = 0;
    const taken = run(20, () => {
      if (tr.me.pose !== "hand_over") return held > 0;
      least = Math.min(least, Math.abs(angleDelta(tr.me.heading, headingOf(eva.x - tr.me.x, eva.z - tr.me.z))));
      if (eva.pose === "give" && Math.abs(angleDelta(eva.heading, headingOf(tr.me.x - eva.x, tr.me.z - eva.z))) < 0.3) held += DT;
      return false;
    });
    expect(taken).toBe(true);
    expect(least).toBeLessThan(0.1);
    expect(held).toBeGreaterThan(1);
    run(6);
    expect(eva.pose).toBe("stand");
    expect(said().join(" ")).not.toMatch(/hello/i);
    expect(tr.memory.person("player-1")?.label).toBe("Eva");
  });

  it("has one key to his car, however often he is given it, but takes every snack", () => {
    const { tr, run } = send([-115, 0], go(0, 130));
    run(10);
    for (const kind of ["car_key", "snack", "car_key", "snack"] as const) {
      tr.offer(kind, null, "Eva");
      run(12);
    }
    expect(tr.items.map((i) => i.kind).sort()).toEqual(["car_key", "snack", "snack"]);
    expect(tr.vehicles).toHaveLength(1);
  });

  it("does not forget a present that comes while he drives", () => {
    const s = send([-200, 4], null);
    s.tr.bringVehicle("car");
    s.tr.startMission(go(200, 4, { by: "car" }));
    expect(s.run(120, () => s.tr.me.mode === "car" && s.tr.me.speed > 3)).toBe(true);
    s.tr.offer("umbrella", null, "Eva");
    s.run(400, s.finished);
    expect(s.tr.items.map((i) => i.kind)).toContain("umbrella");
  });

  it("fetches a parcel and brings it to where it belongs", () => {
    const errand = mission([
      { verb: "pick_up", item: "old map", place: place(-60, 4) },
      { verb: "deliver", item: "old map", place: place(0, 90) },
    ]);
    const { tr, run, seen, finished } = send([-115, 0], errand);
    expect(run(200, () => tr.items.some((i) => i.label === "Old map"))).toBe(true);
    expect(near(tr, -60, 4)).toBeLessThan(10);
    expect(run(400, finished)).toBe(true);
    expect(tr.mission!.state).toBe("done");
    expect(near(tr, 0, 90)).toBeLessThan(10);
    expect(tr.items).toHaveLength(0);
    expect(seen.held.get("pick_up")).toEqual(new Set(["parcel"]));
    expect(seen.held.get("hand_over")).toEqual(new Set(["parcel"]));
  });

  it("does the next thing at the same house at once, without setting off again", () => {
    const theatre = place(60, -35, "the theatre"); // the middle of a house: nobody can stand on that
    const { tr, events, run } = send([20, -5], mission([{ verb: "go", place: theatre }, { verb: "call", place: theatre }, { verb: "look", place: theatre }]));
    run(240, () => tr.mission?.state === "done");
    expect(tr.mission?.state).toBe("done");
    expect(events.filter((e) => e.type === "arrived")).toHaveLength(1);
    expect(events.filter((e) => e.type === "decision" && e.decision.kind === "trip")).toHaveLength(1);
    expect(events.filter((e) => e.type === "call")).toHaveLength(1);
  });

  it("does not take the street under a place for the place itself", () => {
    const { tr } = send([20, -5], null);
    const there = place(tr.me.x, tr.me.z);
    const isAt = () => (tr as unknown as { isAt(p: typeof there): boolean }).isAt(there);
    expect(isAt()).toBe(true);
    tr.me.y -= 6;
    expect(isAt()).toBe(false);
  });

  it("is handed a coffee, and does not pick it up from the ground", () => {
    const { tr, run, seen, finished, said } = send([-115, 0], mission([{ verb: "pick_up", item: "coffee", place: place(-60, 4, "Slavia") }]));
    expect(run(300, finished)).toBe(true);
    expect(tr.items.map((i) => [i.kind, i.label])).toEqual([["snack", "Coffee"]]);
    expect(seen.poses.has("pick_up")).toBe(false);
    expect(seen.held.get("hand_over")).toEqual(new Set(["snack"]));
    expect(said()).toContain("A coffee, please.");
  });

  it("asks a mind from outside, and decides himself when that has no answer", () => {
    const asked: Question[] = [];
    const { tr, run, finished } = send([-115, 0], go(0, 130), { brain: "outside", patienceS: 6, onQuestion: (q) => asked.push(q) });
    expect(run(30, () => asked.length > 0)).toBe(true);
    const from = { ...tr.me };
    run(3);
    expect(dist2(tr.me, from)).toBeLessThan(1);
    tr.answer(asked[0].id, null);
    expect(run(500, finished)).toBe(true);
    expect(tr.decisions[0].by).toBe("instinct");
  });
});

describe("a time to keep", () => {
  const walk = (more: Partial<MissionSpec> = {}) => {
    const s = send([-200, 4], go(200, 4, { by: "foot", ...more }));
    expect(s.run(900, s.finished)).toBe(true);
    return { ...s, took: s.tr.t };
  };

  it("hurries when it gets tight, strolls when there is time, and tells how it went", () => {
    const easy = walk();
    expect(easy.seen.poses.has("run")).toBe(false);
    expect(easy.said().at(-1)).toBe("I made it.");
    const tight = walk({ deadlineS: easy.took * 0.8, due: "by 18:00" });
    expect(tight.seen.poses.has("run")).toBe(true);
    expect(tight.took).toBeLessThan(easy.took * 0.88);
    expect(tight.said()[0]).toMatch(/too late, so I will hurry/);
    const plenty = walk({ deadlineS: easy.took + 300 });
    expect(plenty.seen.poses.has("run")).toBe(false);
    expect(plenty.said()[0]).toMatch(/leaves [456] minutes to spare/);
    expect(plenty.said().at(-1)).toMatch(/^I made it\. [456] minutes early\.$/);
    expect(walk({ deadlineS: 60 }).said().at(-1)).toMatch(/Sorry, I am \d minutes late/);
  });

  it("thinks of what comes after the next stop", () => {
    const errand = (deadlineS?: number) => send([-115, 0], mission([{ verb: "pick_up", place: place(-60, 4) }, { verb: "deliver", place: place(200, 4) }], { by: "foot", deadlineS }));
    const picked = (s: ReturnType<typeof errand>) => s.run(200, () => s.tr.items.length > 0);
    const calm = errand();
    expect(picked(calm)).toBe(true);
    expect(calm.seen.poses.has("run")).toBe(false);
    const late = errand(200);
    expect(picked(late)).toBe(true);
    expect(late.seen.poses.has("run")).toBe(true);
  });

  it("shows whoever watches how much time is left", () => {
    const s = send([-200, 4], go(200, 4, { by: "foot", deadlineS: 900, due: "by 18:00" }));
    s.run(20);
    expect(s.tr.due()).toMatchObject({ by: "by 18:00", late: false });
    expect(s.tr.due()!.leftS).toBeCloseTo(880, 0);
    s.run(900, s.finished);
    expect(s.tr.due()).toBeNull();
    expect(send([-200, 4], go(200, 4)).tr.due()).toBeNull();
  });

  it("takes the bike when walking would be too late", () => {
    const ride = (deadlineS?: number) => {
      const s = send([-200, 4], null);
      s.tr.bringVehicle("bike");
      s.tr.startMission(go(200, 4, { style: "tourist", deadlineS }));
      s.run(30, () => s.tr.decisions.length > 0);
      return s.tr.decisions[0];
    };
    const free = ride();
    const [walking, cycling] = [free.options.find((o) => o.id === "walk_1")!, free.options.find((o) => o.id === "cycle")!];
    expect(cycling.timeS).toBeLessThan(walking.timeS - 30);
    expect(free.options.every((o) => o.lateS === undefined)).toBe(true);
    const due = ride((cycling.timeS + walking.timeS) / 2);
    expect(due.chosen).toBe("cycle");
    expect(due.options.find((o) => o.id === "walk_1")!.lateS).toBeGreaterThan(10);
    expect(due.options.find((o) => o.id === "cycle")!.lateS).toBe(0);
  });
});

describe("traffic and people", () => {
  it("never walks into a car, nor a car into him", () => {
    let closest = Infinity;
    for (let seed = 1; seed <= 2; seed++) {
      const { tr, run } = send([-60, 6], mission([{ verb: "go", place: place(60, -6) }, { verb: "go", place: place(-60, 6) }]), { life: { people: 6, cars: 9, hunters: 0, agents: 0 }, seed });
      run(300, () => {
        const { me } = tr;
        if (me.mode === "foot")
          for (const c of tr.life.cars) {
            // Distance to the car's body, a box four metres long.
            const dx = me.x - c.x;
            const dz = me.z - c.z;
            const along = Math.abs(dx * Math.sin(c.heading) - dz * Math.cos(c.heading));
            const across = Math.abs(dx * Math.cos(c.heading) + dz * Math.sin(c.heading));
            closest = Math.min(closest, Math.hypot(Math.max(0, along - 2), Math.max(0, across - 0.85)));
          }
        return tr.mission?.state !== "running";
      });
      expect(tr.mission?.state, `seed ${seed}`).toBe("done");
    }
    expect(closest).toBeGreaterThan(0.2);
    expect(closest).toBeLessThan(30);
  });

  it("fills the street again at once when he is put down somewhere else", () => {
    const { tr, run } = send([-200, 4], null, { life: { people: 12, cars: 0, hunters: 0, agents: 0 } });
    run(3);
    const before = new Set(tr.life.people.map((p) => p.id));
    expect(before.size).toBeGreaterThan(6);
    tr.placeAt(frame.toLatLng({ x: 200, z: 4 }));
    run(1.2);
    const here = tr.life.people.filter((p) => dist2(p, tr.me) < 110);
    expect(here.length).toBeGreaterThan(6);
    expect(here.some((p) => dist2(p, tr.me) < 45)).toBe(true);
  });

  it("knows a stranger who comes back, but never tells a real player he is a hunter", () => {
    const { tr, run, events } = send([-115, 0], go(0, 130));
    tr.life.setPlayer({ id: "player-1", name: "Quidnunc", role: "hunter", x: -100, y: 200, z: 3 });
    run(60);
    const words = events.flatMap((e) => ("text" in e ? [e.text] : [])).join(" ");
    expect(words).not.toMatch(/Quidnunc/);
  });
});

describe("somebody comes to see him", () => {
  /** Watches one person: how near they came, whether they went through a house, and what they said. */
  const watch = (s: ReturnType<typeof send>, id: string) => {
    const w = { nearest: Infinity, inHouse: 0, words: [] as string[], poses: new Set<string>(), last: Infinity };
    const run = (seconds: number, until?: () => boolean) =>
      s.run(seconds, () => {
        const p = s.tr.life.people.find((q) => q.id === id);
        if (p) {
          w.last = dist2(p, s.tr.me);
          w.nearest = Math.min(w.nearest, w.last);
          w.poses.add(p.pose);
          if (isInsideHouse(world, p)) w.inHouse++;
          if (p.says && w.words.at(-1) !== p.says) w.words.push(p.says);
        }
        return until?.() ?? false;
      });
    return { w, run };
  };

  it("lets another agent walk up to him, talk with him and go on", () => {
    for (const seed of [1, 2, 3, 4]) {
      const s = send([-60, -30], null, { seed });
      s.run(1);
      const ada = s.tr.life.spawnNear("agent", s.tr.me, 30, "Ada")!;
      const { w, run } = watch(s, ada.id);
      const met = run(60, () => s.said().length >= 2);
      expect(met, `seed ${seed}`).toBe(true);
      expect(s.said()[0]).toContain("Ada");
      expect(w.words.join(" ")).toContain("Rungent");
      expect(w.nearest).toBeGreaterThan(0.7);
      expect(w.nearest).toBeLessThan(3);
      expect(w.inHouse).toBe(0);
      // They face each other while they talk.
      const p = s.tr.life.people.find((q) => q.id === ada.id)!;
      const facing = Math.cos(s.tr.me.heading - Math.atan2(p.x - s.tr.me.x, -(p.z - s.tr.me.z)));
      expect(facing).toBeGreaterThan(0.9);
      run(30);
      expect(w.last, `seed ${seed}`).toBeGreaterThan(6);
      expect(s.said().length).toBe(2);
    }
  });

  it("stops for a word on his way and still gets there", () => {
    const s = send([-115, 0], go(0, 130));
    s.run(12);
    const ada = s.tr.life.spawnNear("agent", s.tr.me, 20, "Ada")!;
    const { w, run } = watch(s, ada.id);
    expect(run(400, s.finished)).toBe(true);
    expect(s.tr.mission!.state).toBe("done");
    expect(w.words.length).toBeGreaterThan(0);
    expect(s.seen.poses).toContain("talk");
    expect(near(s.tr, 0, 130)).toBeLessThan(6);
  });

  it("hears from another agent what stands in his way", () => {
    let warned = 0;
    for (let seed = 1; seed <= 6; seed++) {
      const s = send([-250, 4], go(-20, 4, { by: "foot" }), { seed });
      s.run(6);
      expect(s.tr.dropObstacle("high_wall", 110)).not.toBeNull();
      const ada = s.tr.life.spawnNear("agent", s.tr.me, 16, "Ada");
      if (!ada) continue;
      const { w, run } = watch(s, ada.id);
      run(40, () => w.words.length > 1);
      const news = w.words.find((t) => t.includes("wall"));
      if (!news) continue;
      warned++;
      expect(news).toMatch(/on Long Street, about \d+0 m ahead/);
      run(400, s.finished);
      expect(s.tr.mission!.state).toBe("done");
    }
    expect(warned).toBeGreaterThan(1);
  });

  it("is watched by a hunter from some way off", () => {
    const s = send([-60, -30], null);
    s.run(1);
    const hunter = s.tr.life.spawnNear("hunter", s.tr.me, 30)!;
    const { w, run } = watch(s, hunter.id);
    run(45);
    expect(w.nearest).toBeGreaterThan(9);
    expect(w.last).toBeLessThan(18);
    expect(w.poses).toContain("scan");
    expect(w.inHouse).toBe(0);
  });

  it("is passed closely by a passer-by, who then walks on", () => {
    const s = send([-60, -30], null);
    s.run(1);
    const eva = s.tr.life.spawnNear("public", s.tr.me, 30)!;
    const { w, run } = watch(s, eva.id);
    run(80, () => w.nearest < 3);
    expect(w.nearest).toBeLessThan(3);
    run(25);
    expect(w.last).toBeGreaterThan(8);
    expect(w.words).toEqual([]);
  });
});
