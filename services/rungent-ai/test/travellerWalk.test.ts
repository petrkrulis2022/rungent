import { describe, it, expect } from "vitest";
import { closestOnSegment, dist2, Frame, lerp, Path, segmentsCross, type Vec2, type Vec3 } from "../src/traveller/geo";
import type { OsmElement } from "../src/traveller/osm";
import { snapToGraph, type TravelMode } from "../src/traveller/navgraph";
import { planRoute } from "../src/traveller/planner";
import { buildWorld, isInsideHouse, isInWater, type World } from "../src/traveller/world";
import { auditPath, buildMovePath, type MovePath } from "../src/traveller/walkpath";
import { wayAcross, type Nearby } from "../src/traveller/nearby";

type Tags = Record<string, string>;
type Spot = [east: number, south: number];

const HERE = { lat: 50.0865, lng: 14.4114 };
const frame = new Frame(HERE);
const at = (x: number, z: number): Vec2 => ({ x, z });

/** A small map in raw Overpass form, drawn in metres east and south of HERE. The same spot is the same node. */
function town() {
  const elements: OsmElement[] = [];
  const known = new Map<string, number>();
  const add = (e: Omit<OsmElement, "id">) => elements.push({ ...e, id: elements.length + 1 });
  const node = (spot: Spot, tags?: Tags) => {
    const p = frame.toLatLng(at(...spot));
    const id = add({ type: "node", lat: p.lat, lon: p.lng, tags });
    known.set(String(spot), id);
    return id;
  };
  const way = (tags: Tags, ...line: Spot[]) => add({ type: "way", tags, nodes: line.map((p) => known.get(String(p)) ?? node(p)) });
  const box = (tags: Tags, x0: number, z0: number, x1: number, z1: number) => way(tags, [x0, z0], [x1, z0], [x1, z1], [x0, z1], [x0, z0]);
  return { elements, node, way, box };
}

/** A street from south to north with its kerbs 3 m left and right of x = 0. */
function street(tags: Tags) {
  const t = town();
  t.way({ highway: "residential", width: "6", ...tags }, [0, 40], [0, -40]);
  return t;
}

const load = (t: ReturnType<typeof town>, height: (p: Vec2) => number = () => 200, precise = false): World => buildWorld(t, HERE, (p) => height(frame.toLocal(p)), "test", { precise });

function walk(w: World, from: Vec2, to: Vec2, { mode = "foot" as TravelMode, ...ends }: { mode?: TravelMode; from?: Vec3; to?: Vec3 } = {}): MovePath {
  return buildMovePath(w, planRoute(w.graph, snapToGraph(w.graph, from, mode)!, snapToGraph(w.graph, to, mode)!, { mode })!, ends);
}

/** Spots a few centimetres apart along a path. */
function spots(path: Path, step = 0.05): Vec3[] {
  return Array.from({ length: Math.floor(path.length / step) + 1 }, (_, i) => path.at(i * step));
}

const range = (values: number[]) => ({ min: Math.min(...values), max: Math.max(...values) });
const nearest = (path: Path, p: Vec2) => range(spots(path).map((q) => dist2(p, q))).min;

describe("the line a walker takes", () => {
  it("keeps to the pavement, whichever way it goes", () => {
    for (const [sidewalk, side] of [["right", 1], ["left", -1]] as const) {
      const w = load(street({ sidewalk }));
      for (const mp of [walk(w, at(0, 35), at(0, -35)), walk(w, at(0, -35), at(0, 35))]) {
        const x = range(spots(mp.path).map((p) => p.x * side));
        expect(x.min).toBeGreaterThan(3);
        expect(x.max).toBeLessThan(5);
      }
    }
  });

  it("stays on its pavement through a bend", () => {
    const t = town();
    const line: Spot[] = [[0, 60], [0, 0], [-25, -50]];
    t.way({ highway: "residential", width: "6", sidewalk: "both" }, ...line);
    const middle = new Path(line.map(([x, z]) => ({ x, y: 0, z })));
    const mp = walk(load(t), at(0, 55), at(-23, -46));
    expect(range(spots(mp.path).map((p) => middle.project(p).d)).min).toBeGreaterThan(3);
  });

  it("keeps to the edge, facing the traffic, where there is no pavement", () => {
    const w = load(street({ sidewalk: "no" }));
    const north = range(spots(walk(w, at(0, 35), at(0, -35)).path).map((p) => p.x));
    expect(north.min).toBeGreaterThan(-3);
    expect(north.max).toBeLessThan(-1.5);
    const south = range(spots(walk(w, at(0, -35), at(0, 35)).path).map((p) => p.x));
    expect(south.min).toBeGreaterThan(1.5);
    expect(south.max).toBeLessThan(3);
  });

  it("takes the other pavement when a house stands on this one", () => {
    const t = street({ sidewalk: "both" });
    expect(walk(load(t), at(0, 35), at(0, -35)).path.at(35).x).toBeGreaterThan(3);
    t.box({ building: "yes" }, 3.2, -40, 15, 40);
    expect(walk(load(t), at(0, 35), at(0, -35)).path.at(35).x).toBeLessThan(-3);
  });

  it("goes through the middle of an archway", () => {
    const t = town();
    t.way({ highway: "residential", width: "6", sidewalk: "both" }, [-40, 0], [0, 0], [40, 0]);
    t.way({ highway: "footway" }, [0, 0], [0, -7]);
    t.way({ highway: "footway", tunnel: "building_passage" }, [0, -7], [0, -19]);
    t.way({ highway: "footway" }, [0, -19], [0, -50]);
    t.box({ building: "yes" }, -30, -19.5, 30, -6.5);
    const mp = walk(load(t), at(-35, 0), at(0, -45));
    const inside = spots(mp.path).filter((p) => p.z < -8 && p.z > -18);
    expect(inside.length).toBeGreaterThan(150);
    expect(range(inside.map((p) => Math.abs(p.x))).max).toBeLessThan(0.3);
  });

  it("never cuts through the sharp corner of a house", () => {
    // from a right angle to a wedge of 37 degrees, on a footpath and on a street with a pavement
    for (const [x, z] of [[40, 0], [40, 20], [40, -20], [30, 40]] as Spot[])
      for (const [tags, gap] of [[{ highway: "footway" }, 1.4], [{ highway: "residential", width: "6", sidewalk: "right" }, 4.6]] as Array<[Tags, number]>) {
        const t = town();
        t.way(tags, [0, 45], [0, 0]);
        t.way(tags, [0, 0], [x, z]);
        const f = at(x / Math.hypot(x, z), z / Math.hypot(x, z));
        const wall = (along: number): Spot => [f.x * along - f.z * gap, f.z * along + f.x * gap];
        const corner = wall((gap * (1 + f.z)) / f.x);
        t.way({ building: "yes" }, corner, wall(Math.hypot(x, z)), [50, 60], [gap, 60], corner);
        const w = load(t);
        const { path } = walk(w, at(0, 40), at(x * 0.95, z * 0.95));
        expect(nearest(path, at(...corner))).toBeLessThan(2);
        expect(spots(path, 0.02).filter((p) => isInsideHouse(w, p))).toEqual([]);
      }
  });

  it("goes round a lamp post in the way, and back to its line", () => {
    const free = walk(load(street({ sidewalk: "right" })), at(0, 35), at(0, -35)).path;
    const line = free.at(35).x;
    const t = street({ sidewalk: "right" });
    t.node([line, 0], { highway: "street_lamp" });
    const w = load(t);
    const { path } = walk(w, at(0, 35), at(0, -35));
    expect(nearest(free, w.fixtures[0])).toBeLessThan(0.05);
    expect(nearest(path, w.fixtures[0])).toBeGreaterThan(w.fixtures[0].r + 0.3);
    expect(path.length - free.length).toBeLessThan(0.5);
    for (const p of spots(path)) if (Math.abs(p.z) > 4) expect(Math.abs(p.x - line)).toBeLessThan(0.05);
  });

  it("goes round a bollard on the open side when there is a wall on the other", () => {
    const t = street({ sidewalk: "right" });
    t.way({ highway: "residential" }, [0, 40], [20, 40]);
    t.box({ building: "yes" }, 4.2, -40, 15, 35);
    t.node([3.8, 0], { barrier: "bollard" });
    const w = load(t);
    const { path } = walk(w, at(0, 30), at(0, -35));
    expect(nearest(path, w.fixtures[0])).toBeGreaterThan(w.fixtures[0].r + 0.3);
    expect(spots(path).filter((p) => isInsideHouse(w, p))).toEqual([]);
    expect(path.at(path.project(w.fixtures[0]).s).x).toBeLessThan(3.8);
  });

  it("goes between the bollards of a row", () => {
    const t = street({ sidewalk: "right" });
    for (const x of [3.2, 4.6, 6]) t.node([x, 0], { barrier: "bollard" });
    const w = load(t);
    const { path } = walk(w, at(0, 35), at(0, -35));
    const x = path.at(path.project(at(3.9, 0)).s).x;
    expect(x).toBeGreaterThan(3.2);
    expect(x).toBeLessThan(4.6);
    for (const f of w.fixtures) expect(nearest(path, f)).toBeGreaterThan(f.r + 0.3);
  });

  it("begins where the body stands and ends where it wants to go", () => {
    const w = load(street({ sidewalk: "right" }));
    const from = { x: 1, y: 200, z: 32 };
    const to = { x: 7, y: 200, z: -30 };
    const { path } = walk(w, from, to, { from, to });
    expect(path.at(0)).toMatchObject(from);
    expect(path.at(path.length)).toMatchObject(to);
  });

  it("keeps a car in the right-hand lane, or in the middle of a one-way street", () => {
    const lane = (tags: Tags) => {
      const t = street(tags);
      t.way({ highway: "residential" }, [0, -40], [60, -40], [60, 40], [0, 40]); // round the block, so that a one-way car can come back
      return walk(load(t), at(0, 20), at(0, -20), { mode: "car" }).path.at(20).x;
    };
    expect(lane({})).toBeGreaterThan(1);
    expect(lane({})).toBeLessThan(2.5);
    expect(Math.abs(lane({ oneway: "yes" }))).toBeLessThan(0.1);
  });
});

describe("the line on wheels between houses", () => {
  /** Mapped 6 m wide, but the houses leave less, and the line on the map runs along one of them. */
  const lane = (west: number, east: number) => {
    const t = street({ sidewalk: "no" });
    t.box({ building: "yes" }, west - 10, -15, west, 15);
    t.box({ building: "yes" }, east, -15, east + 10, 15);
    return load(t);
  };

  it("keeps clear of both walls", () => {
    for (const [mode, need] of [["bike", 0.6], ["car", 1.1]] as const)
      for (const [west, east] of [[-3.4, 0.1], [-0.1, 3.4], [-1.9, 1.7]])
        for (const mp of [walk(lane(west, east), at(0, 35), at(0, -35), { mode }), walk(lane(west, east), at(0, -35), at(0, 35), { mode })]) {
          const x = range(spots(mp.path).filter((p) => Math.abs(p.z) < 14).map((p) => p.x));
          expect(x.min - west, `${mode} ${west} ${east}`).toBeGreaterThan(need);
          expect(east - x.max, `${mode} ${west} ${east}`).toBeGreaterThan(need);
        }
  });

  it("takes the middle where there is no room to keep clear", () => {
    const mp = walk(lane(-1.2, 0.9), at(0, 35), at(0, -35), { mode: "car" });
    const x = range(spots(mp.path).filter((p) => Math.abs(p.z) < 12).map((p) => p.x));
    expect(Math.abs((x.min + x.max) / 2 + 0.15)).toBeLessThan(0.1);
  });

  it("does not jump sideways into it", () => {
    const { path } = walk(lane(-3.4, 0.1), at(0, 35), at(0, -35), { mode: "car" });
    for (const [i, p] of spots(path, 0.5).entries()) if (i) expect(Math.abs(p.x - path.at(i * 0.5 - 0.5).x)).toBeLessThan(0.35);
  });
});

describe("heights along the way", () => {
  /** A low street, a flight of steps 12 m long and a high street, on a slope of 6 m. */
  const upstairs = (steps: Tags = {}) => {
    const t = town();
    t.way({ highway: "footway" }, [0, 60], [0, 6]);
    t.way({ highway: "steps", ...steps }, [0, 6], [0, -6]);
    t.way({ highway: "footway" }, [0, -6], [0, -60]);
    return load(t, (p) => 200 + 6 * lerp(1, 0, Math.min(1, Math.max(0, (p.z + 6) / 12))), true);
  };

  it("change by no more than a step from one footfall to the next", () => {
    const { path } = walk(upstairs(), at(0, 55), at(0, -55));
    const y = spots(path, 0.3).map((p) => p.y);
    expect(y[0]).toBeCloseTo(200, 0);
    expect(y[y.length - 1]).toBeCloseTo(206, 0);
    expect(range(y.slice(1).map((v, i) => Math.abs(v - y[i]))).max).toBeLessThan(0.3);
  });

  it("stay on the bridge and out of the river", () => {
    const t = town();
    t.way({ highway: "pedestrian" }, [-100, 0], [-40, 0]);
    t.way({ highway: "pedestrian", bridge: "yes" }, [-40, 0], [40, 0]);
    t.way({ highway: "pedestrian" }, [40, 0], [100, 0]);
    const mp = walk(load(t, (p) => (Math.abs(p.x) < 32 ? 190 : 200)), at(-90, 0), at(90, 0));
    expect(range(spots(mp.path, 0.5).map((p) => p.y)).min).toBeGreaterThan(199);
    expect(mp.segments.map((s) => s.bridge)).toEqual([false, true, false]);
  });

  it("have as many treads as the map counts", () => {
    const flight = (from: number) => walk(upstairs({ step_count: "36" }), at(0, from), at(0, -55)).segments.find((s) => s.kind === "steps")!;
    expect(flight(55).treads).toBe(36);
    expect(flight(0).treads).toBeCloseTo(18, -1); // begun half way up
  });

  it("have treads of a height people build where nobody counted them", () => {
    const flight = walk(upstairs(), at(0, 55), at(0, -55)).segments.find((s) => s.kind === "steps")!;
    const riser = (flight.y1 - flight.y0) / flight.treads;
    expect(riser).toBeGreaterThan(0.13);
    expect(riser).toBeLessThan(0.2);
  });
});

describe("the pieces of a walk", () => {
  it("follow each other without a gap and know what they are", () => {
    const t = town();
    t.way({ highway: "footway", name: "Low Lane" }, [0, 60], [0, 10]);
    t.way({ highway: "footway", footway: "crossing", crossing: "traffic_signals" }, [0, 10], [0, 0]);
    t.way({ highway: "steps" }, [0, 0], [0, -10]);
    t.way({ highway: "footway", name: "High Lane" }, [0, -10], [0, -60]);
    const mp = walk(load(t), at(0, 55), at(0, -55));
    expect(mp.segments.map((s) => [s.kind, s.name, s.crossing?.type])).toEqual([
      ["footway", "Low Lane", undefined],
      ["crossing", undefined, "signals"],
      ["steps", undefined, undefined],
      ["footway", "High Lane", undefined],
    ]);
    expect(mp.segments[0].s0).toBe(0);
    expect(mp.segments[3].s1).toBeCloseTo(mp.path.length);
    for (const i of [1, 2, 3]) expect(mp.segments[i].s0).toBeCloseTo(mp.segments[i - 1].s1);
    expect(mp.segmentAt(50).kind).toBe("crossing");
    expect(mp.path.at(mp.segments[1].s0).z).toBeCloseTo(10, 0);
  });

  it("have room to step aside, but not into a house", () => {
    const t = street({ sidewalk: "right" });
    const open = load(t);
    t.box({ building: "yes" }, 4.6, -40, 15, 40);
    const built = load(t);
    const room = (w: World) => walk(w, at(0, 35), at(0, -35)).room(w, 35);
    expect(room(open).right).toBeGreaterThan(0.5);
    expect(room(built).right).toBeLessThan(0.4);
    expect(room(built).left).toBeCloseTo(room(open).left);
  });
});

describe("the audit of a walk", () => {
  const oldTown = () => {
    const t = town();
    t.way({ highway: "residential", width: "6", sidewalk: "both", name: "Long Street" }, [0, 80], [0, 0]);
    t.way({ highway: "footway" }, [0, 0], [-20, -8]);
    t.way({ highway: "footway", tunnel: "building_passage" }, [-20, -8], [-20, -20]);
    t.way({ highway: "steps", step_count: "30" }, [-20, -20], [-20, -30]);
    t.way({ highway: "pedestrian", name: "Upper Street" }, [-20, -30], [-60, -50]);
    t.box({ building: "yes" }, 5, 0, 20, 80);
    t.box({ building: "yes" }, -40, -20.5, -5, -7.5);
    t.node([4, 40], { highway: "street_lamp" });
    t.node([3.5, 20], { amenity: "waste_basket" });
    return load(t, (p) => 200 + 5 * Math.min(1, Math.max(0, (-p.z - 20) / 10)));
  };

  it("finds nothing wrong with a walk through town", () => {
    const w = oldTown();
    const found = auditPath(w, walk(w, at(0, 75), at(-55, -48)));
    expect(found).toMatchObject({ insideHouse: 0, bumps: 0, jumps: 0, worst: null });
    expect(found.steepest).toBeLessThan(0.3);
  });

  it("notices a line through a house, a lamp post and a sudden drop", () => {
    const w = oldTown();
    const mp = walk(w, at(0, 75), at(0, 5));
    const along = (x: number, drop = 0) => ({ ...mp, path: new Path([{ x, y: 200, z: 75 }, { x, y: 200, z: 30 }, { x, y: 200 - drop, z: 29.8 }, { x, y: 200 - drop, z: 5 }]) });
    expect(auditPath(w, along(0))).toMatchObject({ insideHouse: 0, bumps: 0, jumps: 0 });
    expect(auditPath(w, along(10)).insideHouse).toBeGreaterThan(100);
    expect(auditPath(w, along(4)).bumps).toBeGreaterThan(0);
    expect(auditPath(w, along(0, 3)).jumps).toBeGreaterThan(0);
  });
});

describe("the way across a few metres of open ground", () => {
  const stand = (x: number, z: number, y = 200): Vec3 => ({ x, z, y });
  const free: Nearby = { things: [], bridge: false, maxM: 60 };
  const length = (way: Vec3[]) => new Path(way).length;
  const crosses = (way: Vec3[], a: Vec2, b: Vec2) => way.slice(1).some((p, i) => segmentsCross(way[i], p, a, b));
  /** Nothing but grass, with a footpath far away to make it a place on the map. */
  const meadow = () => {
    const t = town();
    t.way({ highway: "footway" }, [-50, 40], [50, 40]);
    return t;
  };

  it("is a straight line when nothing is in between", () => {
    const way = wayAcross(load(meadow()), stand(-6, 0), stand(5, 3), free)!;
    expect(way[0]).toEqual(stand(-6, 0));
    expect(way[way.length - 1]).toMatchObject({ x: expect.closeTo(5, 6), y: 200, z: expect.closeTo(3, 6) });
    for (const p of way) expect(Math.abs((p.x + 6) * 3 - p.z * 11)).toBeLessThan(1e-6);
  });

  it("leads round the nearer end of a wall", () => {
    const t = meadow();
    t.way({ barrier: "wall" }, [-20, 0], [5, 0]);
    const way = wayAcross(load(t), stand(0, 3), stand(0, -3), free)!;
    expect(way[0]).toEqual(stand(0, 3));
    expect(way[way.length - 1]).toEqual(stand(0, -3));
    expect(crosses(way, at(-20, 0), at(5, 0))).toBe(false);
    expect(nearest(new Path(way), at(5, 0))).toBeGreaterThan(0.15);
    const shortest = 2 * Math.hypot(5, 3);
    expect(length(way)).toBeGreaterThan(shortest);
    expect(length(way)).toBeLessThan(shortest * 1.15);
  });

  it("leads round the corner of a house", () => {
    const t = meadow();
    t.box({ building: "yes" }, -20, -4, 3, 4);
    const w = load(t);
    const way = wayAcross(w, stand(-2, 7), stand(-2, -7), free)!;
    expect(spots(new Path(way)).filter((p) => isInsideHouse(w, p))).toEqual([]);
    expect(length(way)).toBeLessThan(22);
  });

  it("does not lead into a closed yard, but through its gate when there is one", () => {
    const closed = meadow();
    closed.box({ barrier: "wall" }, -5, -5, 5, 5);
    expect(wayAcross(load(closed), stand(0, 9), stand(0, 0), free)).toBeNull();
    const gate = meadow();
    gate.way({ barrier: "wall" }, [5, 1], [5, 5], [-5, 5], [-5, -5], [5, -5], [5, -1]);
    const way = wayAcross(load(gate), stand(0, 9), stand(0, 0), free)!;
    expect(crosses(way, at(5, -1), at(5, 1))).toBe(true);
    expect(crosses(way, at(-5, 5), at(5, 5))).toBe(false);
  });

  it("does not lead across a river, but round a pond", () => {
    const river = meadow();
    river.box({ natural: "water" }, -50, -3, 50, 3);
    expect(wayAcross(load(river), stand(0, 7), stand(0, -7), free)).toBeNull();
    const pond = meadow();
    pond.box({ natural: "water" }, -5, -3, 4.1, 3);
    const w = load(pond);
    const way = wayAcross(w, stand(0, 7), stand(0, -7), free)!;
    expect(spots(new Path(way)).filter((p) => isInWater(w, p))).toEqual([]);
    expect(length(way)).toBeGreaterThan(15);
  });

  it("leads round a van that stands there today", () => {
    const van = { x: 0, z: 0, heading: 0, width: 4, depth: 2 };
    const way = wayAcross(load(meadow()), stand(0, 5), stand(0, -5), { ...free, things: [van] })!;
    const inVan = spots(new Path(way)).filter((p) => Math.abs(p.x) < 2 && Math.abs(p.z) < 1);
    expect(inVan).toEqual([]);
    expect(length(way)).toBeLessThan(13);
  });

  it("does not lead down an embankment", () => {
    const quay = (drop: number) => load(meadow(), (p) => (p.z > 0 ? 200 : 200 - drop), true);
    expect(wayAcross(quay(6), stand(0, 6), stand(0, -6, 194), free)).toBeNull();
    expect(wayAcross(quay(0.5), stand(0, 6), stand(0, -6, 199.5), free)).not.toBeNull();
  });

  it("stays on the deck of a bridge", () => {
    const t = town();
    t.way({ highway: "pedestrian", width: "8" }, [-80, 0], [-30, 0]);
    t.way({ highway: "pedestrian", width: "8", bridge: "yes" }, [-30, 0], [30, 0]);
    t.way({ highway: "pedestrian", width: "8" }, [30, 0], [80, 0]);
    t.box({ natural: "water" }, -28, -60, 28, 60);
    const w = load(t, (p) => (Math.abs(p.x) < 28 ? 190 : 200));
    const past = (stall: number) => wayAcross(w, stand(-6, 0), stand(6, 0), { ...free, bridge: true, things: [{ x: 0, z: 0, heading: Math.PI / 2, width: stall, depth: 3 }] });
    const way = past(4)!;
    expect(range(spots(new Path(way)).map((p) => Math.abs(p.z))).max).toBeLessThan(4);
    expect(range(way.map((p) => p.y)).min).toBeGreaterThan(199);
    expect(past(7.5)).toBeNull(); // too little room left on either side, and none beyond the railings
  });

  it("is no way at all when it is longer than allowed", () => {
    const t = meadow();
    t.way({ barrier: "wall" }, [-30, 0], [6, 0]);
    const w = load(t);
    const way = (maxM: number) => wayAcross(w, stand(0, 2), stand(0, -2), { ...free, maxM });
    expect(length(way(30)!)).toBeGreaterThan(12);
    expect(way(12)).toBeNull();
  });
});
