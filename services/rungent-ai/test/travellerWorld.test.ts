import { beforeAll, describe, it, expect } from "vitest";
import { haversineMeters } from "@rundown/shared";
import { clipLine, clipRing } from "../src/traveller/clip";
import { angleDelta, dist2, forward, Frame, headingOf, Path, rightOf, type Vec2 } from "../src/traveller/geo";
import { parseOsm, type Building, type OsmElement, type RoofHeights, type Way } from "../src/traveller/osm";
import { groundFromSurface, reliefOf, sampleGrid } from "../src/traveller/terrain";
import { snapToGraph, type GEdge } from "../src/traveller/navgraph";
import { planRoute, type Route } from "../src/traveller/planner";
import { buildWorld, findPlaces, heightOn, isInsideHouse, isInWater, lineOfSight, onDeck, sideRoom, snap, type GroundQuality, type World } from "../src/traveller/world";

type Tags = Record<string, string>;
type Spot = [east: number, south: number];

const HERE = { lat: 50.0865, lng: 14.4114 };
const frame = new Frame(HERE);
const deg = (rad: number) => (rad * 180) / Math.PI;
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
  const way = (tags: Tags | undefined, ...line: Array<Spot | number>) => add({ type: "way", tags, nodes: line.map((p) => (typeof p === "number" ? p : (known.get(String(p)) ?? node(p)))) });
  const box = (tags: Tags | undefined, x0: number, z0: number, x1: number, z1: number) => way(tags, [x0, z0], [x1, z0], [x1, z1], [x0, z1], [x0, z0]);
  const shape = (tags: Tags, outer: number[], inner: number[]) => {
    const member = (role: string) => (ref: number) => ({ type: "way" as const, ref, role });
    return add({ type: "relation", tags: { type: "multipolygon", ...tags }, members: [...outer.map(member("outer")), ...inner.map(member("inner"))] });
  };
  return { elements, node, way, box, shape };
}

const load = (t: ReturnType<typeof town>, height: (p: Vec2) => number = () => 200, quality?: GroundQuality): World => buildWorld(t, HERE, (p) => height(frame.toLocal(p)), "test", quality);

function street(tags: Tags): Way {
  const t = town();
  t.way(tags, [0, 0], [30, 0]);
  return parseOsm(t, HERE).ways[0];
}

function house(tags: Tags, measured?: [eaves: number, top: number]): Building {
  const t = town();
  const id = t.box({ building: "yes", ...tags }, 0, 0, 12, 12);
  return parseOsm(t, HERE, measured && new Map([[`w${id}`, measured]])).buildings[0];
}

function walk(w: World, from: Vec2, to: Vec2): Route {
  return planRoute(w.graph, snapToGraph(w.graph, from, "foot")!, snapToGraph(w.graph, to, "foot")!)!;
}

/** Heights at both ends of every street piece that `these` picks. */
const heights = (w: World, these: (e: GEdge, middle: Vec2) => boolean) => {
  const { nodes, edges } = w.graph;
  return edges.filter((e) => these(e, at((nodes[e.a].x + nodes[e.b].x) / 2, (nodes[e.a].z + nodes[e.b].z) / 2))).flatMap((e) => [nodes[e.a].y, nodes[e.b].y]);
};

describe("directions", () => {
  it("counts headings clockwise from north, and north is -z", () => {
    expect(deg(headingOf(0, -1))).toBeCloseTo(0);
    expect(deg(headingOf(1, 0))).toBeCloseTo(90);
    expect(Math.abs(deg(headingOf(0, 1)))).toBeCloseTo(180);
    expect(deg(headingOf(-1, 0))).toBeCloseTo(-90);
  });

  it("steps forward the way it is heading", () => {
    for (const h of [-3, -1.2, 0, 0.4, 1.9, 3.1]) {
      const f = forward(h);
      expect(headingOf(f.x, f.z)).toBeCloseTo(h);
      expect(Math.hypot(f.x, f.z)).toBeCloseTo(1);
    }
  });

  it("has the east on the right when facing north, and the south when facing east", () => {
    const facingNorth = rightOf(0);
    expect(facingNorth.x).toBeCloseTo(1);
    expect(facingNorth.z).toBeCloseTo(0);
    const facingEast = rightOf(Math.PI / 2);
    expect(facingEast.x).toBeCloseTo(0);
    expect(facingEast.z).toBeCloseTo(1);
  });

  it("turns the short way round", () => {
    const turn = (from: number, to: number) => deg(angleDelta((from * Math.PI) / 180, (to * Math.PI) / 180));
    expect(turn(350, 10)).toBeCloseTo(20);
    expect(turn(10, 350)).toBeCloseTo(-20);
    expect(turn(170, -170)).toBeCloseTo(20);
    expect(turn(0, 3 * 360 + 90)).toBeCloseTo(90);
    expect(Math.abs(turn(90, 270))).toBeCloseTo(180);
  });
});

describe("a path", () => {
  // 30 m north climbing 3 m, then 40 m east climbing 8 m
  const path = new Path([
    { x: 0, y: 100, z: 0 },
    { x: 0, y: 103, z: -30 },
    { x: 40, y: 111, z: -30 },
  ]);

  it("is as long as it is on the map", () => {
    expect(path.length).toBeCloseTo(70);
  });

  it("knows the spot, height, heading and slope after so many metres", () => {
    const north = path.at(15);
    expect([north.x, north.y, north.z]).toEqual([0, 101.5, -15]);
    expect(deg(north.heading)).toBeCloseTo(0);
    expect(north.grade).toBeCloseTo(0.1);
    const east = path.at(50);
    expect([east.x, east.y, east.z]).toEqual([20, 107, -30]);
    expect(deg(east.heading)).toBeCloseTo(90);
    expect(east.grade).toBeCloseTo(0.2);
  });

  it("stops at both ends", () => {
    expect(path.at(-10)).toMatchObject({ x: 0, y: 100, z: 0 });
    expect(path.at(500)).toMatchObject({ x: 40, y: 111, z: -30 });
  });

  it("finds the nearest spot on the way", () => {
    const beside = path.project(at(-4, -12));
    expect(beside.s).toBeCloseTo(12);
    expect(beside.d).toBeCloseTo(4);
    expect(path.project(at(10, -33)).s).toBeCloseTo(40);
  });

  it("can stay on the stretch being walked where the way comes back right beside it", () => {
    const there = [at(0, 0), at(0, -40), at(2, -40), at(2, 0)].map((p) => ({ ...p, y: 0 }));
    const hairpin = new Path(there);
    const me = at(1.6, -20);
    expect(hairpin.project(me).s).toBeCloseTo(62);
    expect(hairpin.project(me, 10, 30).s).toBeCloseTo(20);
  });
});

describe("latitude and longitude", () => {
  it("come back unchanged from local metres", () => {
    for (const p of [HERE, { lat: 50.0911, lng: 14.4006 }, { lat: 50.0701, lng: 14.4402 }]) {
      const back = frame.toLatLng(frame.toLocal(p));
      expect(back.lat).toBeCloseTo(p.lat, 9);
      expect(back.lng).toBeCloseTo(p.lng, 9);
    }
  });

  it("give true distances, east to +x and north to -z", () => {
    const p = { lat: 50.0911, lng: 14.4006 };
    const q = { lat: 50.0801, lng: 14.4302 };
    const [a, b] = [frame.toLocal(p), frame.toLocal(q)];
    expect(dist2(a, b) / haversineMeters(p, q)).toBeCloseTo(1, 3);
    expect(b.x).toBeGreaterThan(a.x);
    expect(a.z).toBeLessThan(b.z);
  });
});

describe("streets on the map", () => {
  it("are told apart from pavements, stairs and squares", () => {
    const kinds: Array<[Tags, string]> = [
      [{ highway: "residential" }, "road"],
      [{ highway: "living_street" }, "living"],
      [{ highway: "service" }, "service"],
      [{ highway: "pedestrian" }, "pedestrian"],
      [{ highway: "footway" }, "footway"],
      [{ highway: "footway", footway: "sidewalk" }, "sidewalk"],
      [{ highway: "footway", footway: "crossing" }, "crossing"],
      [{ highway: "steps" }, "steps"],
      [{ highway: "path" }, "path"],
      [{ highway: "cycleway" }, "cycleway"],
    ];
    for (const [tags, kind] of kinds) expect(street(tags).kind, JSON.stringify(tags)).toBe(kind);
  });

  it("know who may use them", () => {
    expect(street({ highway: "residential" })).toMatchObject({ foot: true, bike: true, car: true });
    expect(street({ highway: "pedestrian" })).toMatchObject({ foot: true, car: false });
    expect(street({ highway: "cycleway" })).toMatchObject({ foot: false, bike: true, car: false });
    expect(street({ highway: "motorway" })).toMatchObject({ foot: false, bike: false, car: true });
    expect(street({ highway: "residential", motor_vehicle: "no" })).toMatchObject({ foot: true, car: false });
    expect(street({ highway: "service", access: "private", foot: "yes" })).toMatchObject({ foot: true, car: false });
  });

  it("are left out when nobody can use them", () => {
    expect(street({ highway: "service", access: "private" })).toBeUndefined();
    expect(street({ highway: "construction" })).toBeUndefined();
    expect(street({ highway: "corridor", indoor: "yes" })).toBeUndefined();
  });

  it("are as wide as mapped, else as their lanes, else as streets of their kind", () => {
    const width = (tags: Tags) => street(tags).width;
    expect(width({ highway: "residential", width: "4.5 m", lanes: "4" })).toBe(4.5);
    expect(width({ highway: "residential", lanes: "4" })).toBeGreaterThan(1.5 * width({ highway: "residential", lanes: "2" }));
    expect(width({ highway: "primary" })).toBeGreaterThan(width({ highway: "residential" }));
    expect(width({ highway: "residential" })).toBeGreaterThan(width({ highway: "footway" }));
  });

  it("are one-way for cars but not for walkers", () => {
    expect(street({ highway: "residential" })).toMatchObject({ carDir: 0, footDir: 0 });
    expect(street({ highway: "residential", oneway: "yes" })).toMatchObject({ carDir: 1, footDir: 0 });
    expect(street({ highway: "residential", oneway: "-1" })).toMatchObject({ carDir: -1, footDir: 0 });
    expect(street({ highway: "residential", oneway: "yes", "oneway:bicycle": "no" })).toMatchObject({ carDir: 1, bikeDir: 0 });
  });

  it("have their pavement on the mapped side", () => {
    expect(street({ highway: "residential", sidewalk: "left" }).sidewalk).toBe("left");
    expect(street({ highway: "residential", "sidewalk:right": "yes" }).sidewalk).toBe("right");
    expect(street({ highway: "residential", sidewalk: "both" }).sidewalk).toBe("both");
    expect(street({ highway: "residential", sidewalk: "no" }).sidewalk).toBe("none");
    expect(street({ highway: "residential", sidewalk: "separate" }).sidewalkSeparate).toBe(true);
    expect(street({ highway: "residential", sidewalk: "both" }).sidewalkSeparate).toBe(false);
  });

  it("tell an archway through a house from a tunnel under the ground", () => {
    expect(street({ highway: "footway", tunnel: "building_passage" })).toMatchObject({ passage: true, underground: false });
    expect(street({ highway: "footway", covered: "yes" })).toMatchObject({ passage: true, underground: false });
    expect(street({ highway: "footway", tunnel: "yes" })).toMatchObject({ passage: false, underground: true });
    expect(street({ highway: "footway", covered: "no", tunnel: "no" })).toMatchObject({ passage: false, underground: false });
  });

  it("have stairs with counted steps that go up or down", () => {
    expect(street({ highway: "steps", step_count: "24", incline: "up" })).toMatchObject({ steps: 24, incline: 1 });
    expect(street({ highway: "steps", incline: "down" })).toMatchObject({ steps: 0, incline: -1 });
    expect(street({ highway: "steps" }).incline).toBe(0);
  });
});

describe("houses on the map", () => {
  it("are as high as their tags say, in metres, feet or storeys", () => {
    expect(house({ height: "12.5 m" }).height).toBe(12.5);
    expect(house({ height: "12,5" }).height).toBe(12.5);
    expect(house({ height: "40'" }).height).toBeCloseTo(12.2, 1);
    const four = house({ "building:levels": "4" }).height;
    expect(four).toBeGreaterThan(4 * 2.8);
    expect(four).toBeLessThan(4 * 4);
    expect(house({ height: "15", "building:levels": "2" }).height).toBe(15);
  });

  it("without a height are as high as the houses around them", () => {
    const t = town();
    for (const [i, levels] of ["5", "6", "7"].entries()) t.box({ building: "yes", "building:levels": levels }, i * 20, 0, i * 20 + 15, 15);
    t.box({ building: "yes" }, 60, 0, 75, 15);
    const [low, middle, high, unknown] = parseOsm(t, HERE).buildings.map((b) => b.height);
    expect(unknown).toBe(middle);
    expect(low).toBeLessThan(middle);
    expect(high).toBeGreaterThan(middle);
  });

  it("are as high as measured, whatever the map says", () => {
    const measured = house({ height: "7", "building:levels": "2" }, [14, 20]);
    expect(measured.height).toBe(20);
    expect(measured.height - measured.roofH).toBeCloseTo(14); // walls up to the eaves
  });

  it("keep their mapped height when only another house was measured", () => {
    const t = town();
    const id = t.box({ building: "yes", height: "7" }, 0, 0, 12, 12);
    t.box({ building: "yes", height: "8" }, 20, 0, 32, 12);
    const roofs: RoofHeights = new Map([[`w${id}`, [14, 20]]]);
    expect(parseOsm(t, HERE, roofs).buildings.map((b) => b.height)).toEqual([20, 8]);
  });

  it("get their roof from the measurement only where the map has none", () => {
    expect(house({}, [14, 14.4]).roof).toBe("flat");
    expect(house({}, [14, 20]).roof).not.toBe("flat");
    expect(house({ "roof:shape": "gabled" }, [14, 20]).roof).toBe("gabled");
    expect(house({ "roof:shape": "flat" }, [14, 20])).toMatchObject({ roof: "flat", roofH: 0, height: 20 });
  });

  it("are drawn by their parts but solid by their outline", () => {
    const t = town();
    t.box({ building: "yes", height: "10" }, 0, 0, 20, 10);
    t.box({ "building:part": "yes", height: "14" }, 0, 0, 12, 10);
    t.box({ "building:part": "yes", height: "8" }, 12, 0, 25, 10); // sticks out 5 m
    const w = load(t);
    expect(w.map.buildings.map((b) => [b.part, b.hasParts])).toEqual([[false, true], [true, false], [true, false]]);
    expect(isInsideHouse(w, at(6, 5))).toBe(true);
    expect(isInsideHouse(w, at(23, 5))).toBe(false);
  });

  it("still stand under turrets that are mapped only high up", () => {
    const t = town();
    t.box({ building: "tower", height: "60" }, 0, 0, 10, 10);
    for (const [x, z] of [[0, 0], [8, 0], [0, 8], [8, 8]]) t.box({ "building:part": "yes", min_height: "40", height: "60" }, x, z, x + 2, z + 2);
    const tower = parseOsm(t, HERE).buildings[0];
    expect(tower.hasParts).toBe(false);
    expect(tower.height).toBe(40);
  });

  it("can be walked under when they begin above your head", () => {
    expect(house({ building: "yes" }).blocks).toBe(true);
    expect(house({ building: "roof" }).blocks).toBe(false);
    expect(house({ building: "yes", min_height: "4" }).blocks).toBe(false);
  });
});

describe("ground heights", () => {
  const field = { minX: 0, minZ: 0, maxX: 400, maxZ: 400 };
  const slope = (p: Vec2) => 200 + p.x * 0.08 + p.z * 0.03;
  /** Houses 15 m high in blocks of 30 m, with streets of 10 m between them. */
  const roofs = (p: Vec2) => (p.x % 40 >= 10 && p.z % 40 >= 10 ? 15 : 0);

  it("are filled in between the measured points", () => {
    const g = reliefOf(field, 10, slope, 0);
    for (const p of [at(0, 0), at(3, 7), at(155.5, 212.25), at(399, 398)]) expect(g.at(p)).toBeCloseTo(slope(p), 2);
  });

  it("go on level outside the measured area", () => {
    const g = reliefOf(field, 10, slope, 0);
    expect(g.at(at(-80, 100))).toBeCloseTo(g.at(at(0, 100)), 1);
    expect(g.at(at(900, 100))).toBeCloseTo(g.at(at(400, 100)), 1);
  });

  it("lose the stair-steps of coarse data", () => {
    const stepped = (p: Vec2) => 200 + Math.floor(p.x / 50) * 5;
    const biggestStep = (blurM: number) => {
      const g = reliefOf(field, 5, stepped, blurM);
      let most = 0;
      for (let x = 20; x < 380; x += 5) most = Math.max(most, Math.abs(g.at(at(x + 5, 200)) - g.at(at(x, 200))));
      return most;
    };
    expect(biggestStep(0)).toBeCloseTo(5);
    expect(biggestStep(14)).toBeLessThan(1.5);
  });

  it("come down from the roofs to the street in a surface model", () => {
    const seen = reliefOf(field, 10, (p) => 200 + roofs(p), 0);
    const ground = groundFromSurface(seen.cut(0, 0, seen.cols, seen.rows));
    expect(seen.at(at(140, 140))).toBeCloseTo(215);
    for (const p of [at(140, 140), at(200, 200), at(260, 105)]) expect(Math.abs(sampleGrid(ground, p) - 200)).toBeLessThan(1);
  });

  it("are worked out only where somebody asks, and are the same whoever asks first", () => {
    const wide = { minX: 0, minZ: 0, maxX: 4000, maxZ: 3000 };
    const bumpy = (p: Vec2) => 200 + 6 * Math.sin(p.x / 23) * Math.cos(p.z / 17);
    const asked = new Set<string>();
    const g = reliefOf(wide, 5, (p) => (asked.add(`${p.x},${p.z}`), bumpy(p)), 14);
    const spots = [at(1590, 1601), at(1599.9, 1600.1), at(1600, 1600), at(1610, 1590)]; // where four blocks meet
    const first = spots.map((p) => g.at(p));
    expect(asked.size).toBeLessThan(4000 * 3000 / 25 / 10);
    const other = reliefOf(wide, 5, bumpy, 14);
    expect([...spots].reverse().map((p) => other.at(p)).reverse()).toEqual(first);
    // Blurred over the seams of the blocks as well: no step there.
    for (let x = 1580; x < 1620; x += 1) expect(Math.abs(g.at(at(x + 1, 1600)) - g.at(at(x, 1600)))).toBeLessThan(0.25);
    const cut = g.cut(318, 318, 5, 5);
    expect(sampleGrid(cut, at(1600, 1600))).toBeCloseTo(g.at(at(1600, 1600)), 4);
  });

  it("keep the hill the houses stand on", () => {
    const seen = reliefOf(field, 10, (p) => slope(p) + roofs(p), 0);
    const ground = groundFromSurface(seen.cut(0, 0, seen.cols, seen.rows));
    for (const p of [at(100, 100), at(200, 200), at(300, 280)]) expect(Math.abs(sampleGrid(ground, p) - slope(p))).toBeLessThan(1.5);
  });
});

describe("the street network", () => {
  it("lets you turn where two streets share a point", () => {
    const t = town();
    t.way({ highway: "residential" }, [-60, 0], [0, 0], [60, 0]);
    t.way({ highway: "residential" }, [0, -60], [0, 0], [0, 60]);
    expect(walk(load(t), at(-10, 0), at(0, 10)).lengthM).toBeCloseTo(20);
  });

  it("makes you take the stairs from a bridge to the street below it", () => {
    const t = town();
    t.way({ highway: "residential" }, [0, -60], [0, 0], [0, 60]);
    t.way({ highway: "footway", bridge: "yes", layer: "1" }, [-60, 0], t.node([0, 0]), [60, 0]); // its own point, right above the street's
    t.way({ highway: "steps" }, [60, 0], [60, 20]);
    t.way({ highway: "footway" }, [60, 20], [60, 60], [0, 60]);
    const route = walk(load(t), at(-10, 0), at(0, 10));
    expect(route.lengthM).toBeCloseTo(10 + 60 + 60 + 60 + 50);
    expect(route.steps.some((s) => s.edge.kind === "steps")).toBe(true);
  });

  it("goes straight over a square and not along its edge", () => {
    const t = town();
    t.way({ highway: "pedestrian", area: "yes", name: "Square" }, [0, 0], [50, 0], [50, 50], [0, 50], [0, 0]);
    t.way({ highway: "footway" }, [-40, 0], [0, 0]);
    t.way({ highway: "footway" }, [50, 50], [90, 50]);
    expect(walk(load(t), at(-20, 0), at(70, 50)).lengthM).toBeCloseTo(20 + Math.hypot(50, 50) + 20);
  });

  it("goes round a house that stands on the square", () => {
    const across = (built: boolean) => {
      const t = town();
      t.way({ highway: "footway" }, [-40, 30], [0, 30]);
      t.way({ highway: "footway" }, [30, -40], [30, 0]);
      t.way({ highway: "footway" }, [60, 30], [100, 30]);
      t.way({ highway: "pedestrian", area: "yes" }, [0, 0], [30, 0], [60, 0], [60, 30], [60, 60], [0, 60], [0, 30], [0, 0]);
      if (built) t.box({ building: "yes" }, 20, 20, 40, 40);
      return walk(load(t), at(-20, 30), at(80, 30)).lengthM;
    };
    expect(across(false)).toBeCloseTo(20 + 60 + 20);
    expect(across(true)).toBeCloseTo(20 + 2 * Math.hypot(30, 30) + 20);
  });

  it("tells traffic lights, a zebra and a bare crossing apart", () => {
    const crossing = (tags: Tags) => {
      const t = town();
      t.way({ highway: "footway", footway: "crossing", ...tags }, [0, 0], [0, 8]);
      return load(t).graph.edges[0].crossing;
    };
    expect(crossing({ crossing: "traffic_signals" })).toBe("signals");
    expect(crossing({ crossing: "uncontrolled" })).toBe("zebra");
    expect(crossing({ crossing: "zebra", "crossing:signals": "yes" })).toBe("signals");
    expect(crossing({ crossing: "unmarked" })).toBe("unmarked");
    expect(crossing({})).toBe("unmarked");
  });

  it("shares the counted steps out over the pieces of a flight by their length", () => {
    const t = town();
    t.way({ highway: "steps", step_count: "40" }, [0, 0], [0, -3], [0, -12]);
    const steps = load(t).graph.edges.map((e) => e.steps);
    expect(steps).toHaveLength(2);
    expect(steps[0]).toBeCloseTo(10);
    expect(steps[1]).toBeCloseTo(30);
  });

  it("marks a way that is drawn through a house, and never starts a trip there", () => {
    const t = town();
    t.way({ highway: "footway" }, [-60, 0], [0, 0], [60, 0]);
    t.way({ highway: "footway", name: "Shortcut" }, [0, 0], [0, -20], [0, -34], [0, -60]);
    t.box({ building: "yes" }, -15, -34, 15, -20);
    const w = load(t);
    expect(w.graph.edges.filter((e) => e.throughHouse).map((e) => [w.graph.nodes[e.a].z, w.graph.nodes[e.b].z].map(Math.round))).toEqual([[-20, -34]]);
    const start = snap(w, frame.toLatLng(at(1, -27)), "foot")!;
    expect(isInsideHouse(w, start) && start.z > -33 && start.z < -21).toBe(false);
  });

  it("snaps to the pavement rather than to the road beside it", () => {
    const t = town();
    t.way({ highway: "residential" }, [-40, 0], [40, 0]);
    t.way({ highway: "footway", footway: "sidewalk" }, [-40, 5], [40, 5]);
    t.way({ highway: "footway" }, [-40, 0], [-40, 5]);
    const { graph } = load(t);
    expect(snapToGraph(graph, at(0, 2), "foot")!.edge.kind).toBe("sidewalk");
    expect(snapToGraph(graph, at(0, 4.5), "car")!.edge.kind).toBe("road");
  });

  it("does not start in a yard that has no way out", () => {
    const t = town();
    t.way({ highway: "residential" }, [-60, 0], [0, 0], [60, 0], [60, 40]);
    t.way({ highway: "footway" }, [-5, 20], [5, 20]);
    const start = snapToGraph(load(t).graph, at(0, 19), "foot")!;
    expect(start.edge.kind).toBe("road");
    expect(start.d).toBeGreaterThan(15);
  });
});

describe("heights of streets", () => {
  /** A street from west to east with a bridge from -40 to 40. */
  const bridged = () => {
    const t = town();
    t.way({ highway: "pedestrian", width: "8" }, [-120, 0], [-40, 0]);
    t.way({ highway: "pedestrian", width: "8", bridge: "yes" }, [-40, 0], [40, 0]);
    t.way({ highway: "pedestrian", width: "8" }, [40, 0], [120, 0]);
    return t;
  };

  it("follow the hill under a long straight street", () => {
    const hill = (p: Vec2) => 200 + 12 * Math.sin((Math.PI * p.x) / 300);
    const t = town();
    t.way({ highway: "residential" }, [0, 0], [300, 0]);
    const top = heights(load(t, hill), (_, middle) => Math.abs(middle.x - 150) < 15);
    expect(top.length).toBeGreaterThan(0);
    for (const y of top) expect(Math.abs(y - 212)).toBeLessThan(1);
  });

  it("stay level on a bridge over a river, and low on the street under it", () => {
    const t = bridged();
    t.way({ highway: "footway", name: "Embankment" }, [20, -90], [20, 90]);
    const w = load(t, (p) => (Math.abs(p.x) < 32 ? 190 : 200));
    const deck = heights(w, (e) => e.bridge);
    expect(deck.length).toBeGreaterThan(4);
    for (const y of deck) expect(Math.abs(y - 200)).toBeLessThan(1);
    for (const y of heights(w, (e) => e.name === "Embankment")) expect(Math.abs(y - 190)).toBeLessThan(1);
  });

  it("take a bridge from its measured points where there are some", () => {
    const arch = (x: number) => 200 + 4 * Math.cos((Math.PI * x) / 80);
    const decks = Array.from({ length: 41 }, (_, i) => i * 2 - 40).map((x) => ({ ...frame.toLatLng(at(x, 1)), y: arch(x) }));
    const top = heights(load(bridged(), () => 200, { decks }), (_, middle) => Math.abs(middle.x) < 12);
    expect(top.length).toBeGreaterThan(0);
    for (const y of top) expect(y).toBeGreaterThan(202.5);
  });

  it("climb the counted steps even where the ground data is flat", () => {
    const climb = (incline: string) => {
      const t = town();
      t.way({ highway: "footway" }, [0, 60], [0, 5]);
      t.way({ highway: "steps", step_count: "40", incline }, [0, 5], [0, -5]);
      t.way({ highway: "footway" }, [0, -5], [0, -60]);
      const w = load(t);
      const flight = w.graph.edges.find((e) => e.kind === "steps")!;
      return w.graph.nodes[flight.b].y - w.graph.nodes[flight.a].y;
    };
    expect(climb("up")).toBeGreaterThan(40 * 0.1);
    expect(climb("up")).toBeLessThan(40 * 0.2);
    expect(climb("down")).toBeLessThan(-40 * 0.1);
  });

  it("never make a street steeper than people can walk, even with a cliff in the data", () => {
    const t = town();
    t.way({ highway: "residential" }, [-150, 0], [150, 0]);
    const w = load(t, (p) => (p.x > 0 ? 215 : 200));
    const steepest = Math.max(...w.graph.edges.map((e) => Math.abs(w.graph.nodes[e.a].y - w.graph.nodes[e.b].y) / e.len));
    expect(steepest).toBeGreaterThan(0.1);
    expect(steepest).toBeLessThan(0.2);
  });

  it("follow the ground that is drawn, all the way across a square", () => {
    const t = town();
    t.way({ highway: "pedestrian", area: "yes" }, [0, 0], [60, 0], [60, 60], [0, 60], [0, 0]);
    t.way({ highway: "footway" }, [-40, 0], [0, 0]);
    t.way({ highway: "footway" }, [60, 60], [100, 60]);
    // A lane along the edge, cut deeper into the slope than the square beside it.
    t.way({ highway: "residential" }, [-40, 24], [30, 24], [30, 90]);
    const w = load(t, (p) => 200 + p.x * 0.03 + 0.8 * Math.sin(p.x / 9) * Math.cos(p.z / 7), { precise: true });
    const { nodes, edges } = w.graph;
    const lines = edges.filter((e) => e.kind === "area");
    expect(lines.length).toBeGreaterThan(0);
    for (const e of lines) {
      const [a, b] = [nodes[e.a], nodes[e.b]];
      expect(heightOn(w, e, 0)).toBeCloseTo(a.y, 5);
      expect(heightOn(w, e, 1)).toBeCloseTo(b.y, 5);
      for (let m = 3; m < e.len - 3; m++) {
        const spot = at(a.x + ((b.x - a.x) * m) / e.len, a.z + ((b.z - a.z) * m) / e.len);
        expect(heightOn(w, e, m / e.len)).toBeCloseTo(w.paved.at(spot), 5);
      }
    }
  });

  it("have the pavement carry on over stairs that only go down to the metro", () => {
    const pit = (metro: boolean) => {
      const t = town();
      t.way({ highway: "footway" }, [-60, 30], [60, 30]);
      t.way({ highway: "steps", step_count: "30", incline: "down" }, [0, 0], [10, 0]);
      if (metro) t.way({ highway: "footway", tunnel: "yes" }, [10, 0], [60, 0]);
      else t.way({ highway: "footway" }, [10, 0], [60, 0], [60, 30]);
      if (!metro) t.way({ highway: "footway" }, [0, 30], [0, 0]);
      const w = load(t);
      return 200 - w.paved.at(at(8, 0));
    };
    expect(pit(true)).toBeCloseTo(0, 2);
    expect(pit(false)).toBeGreaterThan(1);
  });
});

describe("questions a body asks", () => {
  /** A block of 40 by 30 m round a yard of 20 by 10 m. */
  const block = () => {
    const t = town();
    t.shape({ building: "yes", height: "15" }, [t.box(undefined, 0, 0, 40, 30)], [t.box(undefined, 10, 10, 30, 20)]);
    return t;
  };

  it("is a courtyard inside the house around it? no", () => {
    const w = load(block());
    expect(isInsideHouse(w, at(20, 15))).toBe(false);
    expect(isInsideHouse(w, at(5, 15))).toBe(true);
    expect(isInsideHouse(w, at(-1, 15))).toBe(false);
  });

  it("can I see past a house? only beside it", () => {
    const w = load(block());
    expect(lineOfSight(w, at(20, -10), at(20, 40))).toBe(false);
    expect(lineOfSight(w, at(20, 15), at(20, 40))).toBe(false);
    expect(lineOfSight(w, at(-5, -10), at(-5, 40))).toBe(true);
    expect(lineOfSight(w, at(12, 15), at(28, 15))).toBe(true);
  });

  it("can I see under a canopy or over a wall? yes", () => {
    const t = town();
    t.box({ building: "roof", height: "5" }, 0, 0, 20, 10);
    t.way({ barrier: "wall", height: "1" }, [0, 20], [20, 20]);
    expect(lineOfSight(load(t), at(10, -5), at(10, 30))).toBe(true);
  });

  it("am I in the river? not on its island", () => {
    const t = town();
    // the banks come in two pieces, drawn against each other
    const west = t.way(undefined, [0, -50], [-20, -50], [-20, 50], [0, 50]);
    const east = t.way(undefined, [0, -50], [20, -50], [20, 50], [0, 50]);
    t.shape({ natural: "water" }, [west, east], [t.box(undefined, -5, -10, 5, 10)]);
    const w = load(t);
    expect(isInWater(w, at(0, 30))).toBe(true);
    expect(isInWater(w, at(-15, 0))).toBe(true);
    expect(isInWater(w, at(15, 0))).toBe(true);
    expect(isInWater(w, at(0, 0))).toBe(false);
    expect(isInWater(w, at(25, 0))).toBe(false);
  });

  it("am I on the bridge? not beside it or under it", () => {
    const t = town();
    t.way({ highway: "pedestrian", width: "8" }, [-90, 0], [-40, 0]);
    t.way({ highway: "pedestrian", width: "8", bridge: "yes" }, [-40, 0], [40, 0]);
    t.way({ highway: "pedestrian", width: "8" }, [40, 0], [90, 0]);
    const w = load(t, (p) => (Math.abs(p.x) < 35 ? 190 : 200));
    expect(onDeck(w, at(0, 0), 200.3)).toBe(true);
    expect(onDeck(w, at(0, 3), 200.3)).toBe(true);
    expect(onDeck(w, at(0, 4.5), 200.3)).toBe(false);
    expect(onDeck(w, at(0, 0), 190)).toBe(false);
    expect(onDeck(w, at(60, 0), 200)).toBe(false);
  });

  it("am I on the bridge? also between its road and its pavement, up to the parapet", () => {
    const t = town();
    const both = (tags: Tags, z: number) => {
      t.way(tags, [-90, z], [-40, z]);
      t.way({ ...tags, bridge: "yes" }, [-40, z], [40, z]);
      t.way(tags, [40, z], [90, z]);
    };
    both({ highway: "residential", width: "6", sidewalk: "separate" }, 0);
    both({ highway: "footway", width: "2" }, -8);
    t.box({ man_made: "bridge" }, -40, -9.5, 40, 9.5);
    const w = load(t, (p) => (Math.abs(p.x) < 35 ? 190 : 200));
    expect(onDeck(w, at(0, -5), 200.3)).toBe(true);
    expect(onDeck(w, at(0, 8.5), 200.3)).toBe(true);
    expect(onDeck(w, at(0, -9.3), 200.3)).toBe(false);
    expect(onDeck(w, at(0, -11), 200.3)).toBe(false);
    expect(onDeck(w, at(0, -5), 190)).toBe(false);
  });

  it("how much room is there beside me? up to the house, the fence or the lamp", () => {
    const t = town();
    t.way({ highway: "footway" }, [0, 40], [0, -40]);
    t.box({ building: "yes" }, 3, -40, 15, 0);
    t.way({ barrier: "fence" }, [-2, 40], [-2, -40]);
    t.node([2, 20], { highway: "street_lamp" });
    const w = load(t);
    const [north, right, left] = [0, 1 as const, -1 as const];
    const besideHouse = sideRoom(w, at(0, -20), north, right, 6);
    expect(besideHouse).toBeGreaterThan(2.5);
    expect(besideHouse).toBeLessThanOrEqual(3);
    const besideFence = sideRoom(w, at(0, -20), north, left, 6);
    expect(besideFence).toBeGreaterThan(1.5);
    expect(besideFence).toBeLessThanOrEqual(2);
    const besideLamp = sideRoom(w, at(0, 20), north, right, 6);
    expect(besideLamp).toBeGreaterThan(1.5);
    expect(besideLamp).toBeLessThan(2);
    expect(sideRoom(w, at(0, 20), north, right, 6, false)).toBe(6); // lamps do not count
    expect(sideRoom(w, at(0, 10), north, right, 6)).toBe(6);
    expect(sideRoom(w, at(0, -20), Math.PI, left, 6)).toBeCloseTo(besideHouse); // facing south, the house is on the left
  });

  it("where is that place? by any part of its name, without accents", () => {
    const t = town();
    t.way({ highway: "pedestrian", name: "Karlův most", "name:en": "Charles Bridge" }, [0, 0], [50, 0], [100, 0]);
    t.way({ highway: "residential", name: "Malá Karlova" }, [0, 90], [40, 90], [80, 90]);
    const w = load(t);
    expect(findPlaces(w, "karl").map((p) => p.name)).toEqual(["Karlův most", "Malá Karlova"]);
    expect(findPlaces(w, "charles bridge")[0].name).toBe("Charles Bridge");
    expect(frame.toLocal(findPlaces(w, "karluv most")[0].at).x).toBeCloseTo(50);
    expect(findPlaces(w, "hrad")).toEqual([]);
  });

  it("knows the big sights and houses by name, and prefers the sight to a hotel named after it", () => {
    const t = town();
    t.way({ highway: "residential" }, [-200, 0], [200, 0]);
    t.node([5, 5], { tourism: "hotel", name: "Prague Castle Apartments", "name:en": "Prague Castle" });
    const north = t.way(undefined, [100, 20], [140, 20], [140, 60]);
    const south = t.way(undefined, [140, 60], [100, 60], [100, 20]);
    t.shape({ building: "castle", historic: "castle", name: "Pražský hrad", "name:en": "Prague Castle", wikidata: "Q193369" }, [north, south], []);
    t.box({ building: "yes", name: "Městská knihovna", "name:en": "City Library" }, -60, 10, -40, 30);
    const w = load(t);
    expect(findPlaces(w, "prague castle").map((p) => p.kind)).toEqual(["castle", "hotel"]);
    expect(frame.toLocal(findPlaces(w, "hrad")[0].at)).toMatchObject({ x: expect.closeTo(120, 0), z: expect.closeTo(40, 0) });
    expect(findPlaces(w, "City Library")[0].name).toBe("City Library");
    expect(findPlaces(w, "library of the city")[0].name).toBe("City Library");
  });

  describe("somebody who says a name means the place around here", () => {
    const load2 = () => {
      const t = town();
      t.way({ highway: "residential", name: "Long Street" }, [-2500, 0], [2500, 0]);
      t.node([0, 5], { historic: "city_gate", name: "Prašná brána", "name:en": "Powder Gate Tower", wikidata: "Q1" });
      t.box({ building: "yes", name: "Prašná věž", "name:en": "Powder Tower" }, 1990, 10, 2010, 30);
      for (const x of [-2000, 600, 2000]) t.node([x, 5], { amenity: "cafe", name: "Starbucks" });
      t.node([-300, 5], { amenity: "cafe", name: "Slavia" });
      t.node([200, 5], { tourism: "hotel", name: "By the Castle" });
      t.node([1200, 5], { historic: "castle", name: "Pražský hrad", "name:en": "Prague Castle", wikidata: "Q2" });
      t.node([100, 5], { historic: "memorial", name: "svatý Vít", "name:en": "Saint Vitus", wikidata: "Q3" });
      t.node([1250, 5], { tourism: "attraction", name: "Katedrála svatého Víta", "name:en": "Saint Vitus Cathedral", wikidata: "Q4" });
      t.node([-400, 5], { historic: "church", name: "svatý Mikuláš", "name:en": "Saint Nicholas", wikidata: "Q5" });
      t.node([-420, 5], { tourism: "viewpoint", name: "Bell tower by St. Nicholas Church" });
      t.node([-520, 5], { historic: "church", name: "Little Chapel Church" });
      t.way({ highway: "residential", name: "Loretánská" }, [900, 50], [940, 50], [980, 50]);
      t.way({ highway: "residential", name: "Karlova" }, [300, 60], [340, 60], [380, 60]);
      t.node([310, 80], { amenity: "university", tourism: "attraction", name: "Fakulta Univerzity Karlovy", "name:en": "Faculty of Charles University", wikidata: "Q6" });
      t.way({ highway: "residential", name: "Karlův most", "name:en": "Charles Bridge" }, [700, 60], [740, 60], [780, 60]);
      for (const x of [-900, -860, -820, -780, -740]) t.way({ highway: "pedestrian", name: "Staroměstské náměstí", "name:en": "Old Town Square" }, [x - 20, -90], [x, -90], [x + 20, -90]);
      return load(t);
    };
    let w: World;
    const first = (q: string, x: number) => findPlaces(w, q, 6, { x, z: 0 })[0];
    const xOf = (q: string, x: number) => frame.toLocal(first(q, x).at).x;
    beforeAll(() => {
      w = load2();
    });

    it("of two towers with nearly the same name, the near one", () => {
      expect(first("Powder Tower", 150).name).toBe("Powder Gate Tower");
      expect(first("Powder Tower", 1800).name).toBe("Powder Tower");
      expect(first("Powder Tower", 150).d).toBeCloseTo(150, 0);
    });

    it("of a chain of cafés, the nearest", () => {
      expect(xOf("Starbucks", 500)).toBeCloseTo(600, 0);
      expect(xOf("Starbucks", -1500)).toBeCloseTo(-2000, 0);
    });

    it("any café, when somebody only wants a coffee", () => {
      for (const q of ["café", "a cafe", "the nearest café", "coffee shop", "kavárna"]) expect(first(q, -100).name, q).toBe("Slavia");
    });

    it("the nearest, even if another one is better known", () => {
      expect(first("church", -560).name).toBe("Saint Nicholas");
      expect(first("the nearest church", -560).name).toBe("Little Chapel Church");
    });

    it("the castle itself, not the hotel that is called after it", () => {
      expect(first("the castle", 150).name).toBe("Prague Castle");
      expect(first("hrad", 150).name).toBe("Pražský hrad");
    });

    it("the cathedral, not the statue of its saint", () => {
      expect(first("St Vitus", 120).name).toBe("Saint Vitus Cathedral");
    });

    it("a church that the map only knows by its saint", () => {
      expect(first("St Nicholas Church", -100).name).toBe("Saint Nicholas");
      expect(first("kostel sv. Mikuláše", -100).name).toBe("svatý Mikuláš");
    });

    it("a Czech name with another ending", () => {
      expect(first("Prašné brány", 150).name).toBe("Prašná brána");
      expect(first("Karlově mostě", 150).name).toBe("Karlův most");
      expect(first("Karlova", 150).name).toBe("Karlova");
    });

    it("the middle of a square, wherever he comes from", () => {
      expect(xOf("Old Town Square", 0)).toBeCloseTo(-820, 0);
      expect(xOf("Staroměstském náměstí", -2000)).toBeCloseTo(-820, 0);
    });

    it("what somebody meant who slipped on the keys", () => {
      expect(first("Charels Bridge", 0).name).toBe("Charles Bridge");
      expect(first("prague castel", 0).name).toBe("Prague Castle");
      expect(findPlaces(w, "Trafalgar", 6, { x: 0, z: 0 })).toEqual([]);
    });

    it("but knows when it is only a guess", () => {
      expect(first("Loreta", 0)).toMatchObject({ name: "Loretánská", sure: false });
      expect(first("Loretánská", 0).sure).toBe(true);
      expect(first("the castle", 0).sure).toBe(true);
    });
  });
});

describe("things standing in the street", () => {
  const furnished = (put: (t: ReturnType<typeof town>) => void) => {
    const t = town();
    t.way({ highway: "residential", width: "6" }, [0, 40], [0, 0], [0, -40]);
    t.box({ building: "yes" }, 6, -40, 20, 40);
    put(t);
    return load(t);
  };

  it("are where the map has them, each once", () => {
    const w = furnished((t) => {
      t.node([4, 10], { highway: "street_lamp" });
      t.node([4.1, 10], { highway: "street_lamp" });
      t.node([4, -10], { natural: "tree" });
      t.node([-5, 0], { amenity: "waste_basket" });
    });
    expect(w.fixtures.map((f) => f.kind).sort()).toEqual(["basket", "lamp", "tree"]);
    const lamp = w.fixtures.find((f) => f.kind === "lamp")!;
    expect(dist2(lamp, at(4, 10))).toBeLessThan(0.01);
    expect(w.solid.near(at(4, 10), 0.1)).toEqual([lamp]);
  });

  it("have a lamp on a house wall out of everybody's way", () => {
    const w = furnished((t) => t.node([5.8, 10], { highway: "street_lamp" }));
    expect(w.fixtures.map((f) => f.kind)).toEqual(["wall_lamp"]);
    expect(w.solid.near(at(5.8, 10), 2)).toEqual([]);
  });

  it("do not include trees inside houses or plaques on them", () => {
    const w = furnished((t) => {
      t.node([12, 0], { natural: "tree" });
      t.node([5.9, 5], { historic: "memorial", memorial: "plaque", name: "Here lived a poet" });
      t.node([-6, 5], { historic: "memorial", memorial: "statue", name: "The poet" });
    });
    expect(w.fixtures.map((f) => [f.kind, f.name])).toEqual([["statue", "The poet"]]);
  });

  it("have benches that look at the street", () => {
    const w = furnished((t) => {
      t.node([4.5, 10], { amenity: "bench" });
      t.node([-4.5, 10], { amenity: "bench" });
    });
    const [east, west] = w.fixtures.map((f) => deg(f.heading));
    expect(east).toBeCloseTo(-90);
    expect(west).toBeCloseTo(90);
  });

  it("have traffic lights at the kerb, one for each direction, facing the traffic", () => {
    const w = furnished((t) => t.node([0, 0], { highway: "traffic_signals" }));
    // The road node was drawn first, so the light needs its own spot on the road.
    expect(w.fixtures.map((f) => f.kind)).toEqual(["signal", "signal"]);
    for (const f of w.fixtures) {
      expect(Math.abs(f.x)).toBeGreaterThan(3);
      expect(Math.abs(f.x)).toBeLessThan(4.5);
      // Traffic on the right-hand side comes towards the light.
      const comingFrom = f.x > 0 ? at(f.x, 30) : at(f.x, -30);
      const towards = headingOf(comingFrom.x - f.x, comingFrom.z - f.z);
      expect(Math.abs(angleDelta(f.heading, towards))).toBeLessThan(0.1);
    }
  });
});

describe("cutting at the edge of a square", () => {
  const box = { minX: 0, minZ: 0, maxX: 100, maxZ: 100 };
  const long = (line: Vec2[]) => line.slice(1).reduce((sum, p, i) => sum + dist2(line[i], p), 0);
  const area = (r: Vec2[]) => Math.abs(r.reduce((sum, p, i) => sum + p.x * r[(i + 1) % r.length].z - r[(i + 1) % r.length].x * p.z, 0)) / 2;

  it("keeps the part of a line that is inside, also when it leaves and comes back", () => {
    expect(clipLine([at(-50, 50), at(50, 50), at(50, 80)], box)).toEqual([[at(0, 50), at(50, 50), at(50, 80)]]);
    expect(clipLine([at(20, 50), at(20, -40), at(60, -40), at(60, 30)], box)).toEqual([[at(20, 50), at(20, 0)], [at(60, 0), at(60, 30)]]);
    expect(clipLine([at(-10, 5), at(-10, 90)], box)).toEqual([]);
  });

  it("loses and doubles nothing of a wall that runs through several squares", () => {
    const wall = Array.from({ length: 40 }, (_, i) => at(i * 13 - 60, 150 + 120 * Math.sin(i / 3)));
    const parts = [-1, 0, 1, 2, 3, 4].flatMap((i) => [0, 1, 2, 3].flatMap((j) => clipLine(wall, { minX: i * 100, minZ: j * 100, maxX: i * 100 + 100, maxZ: j * 100 + 100 })));
    expect(parts.reduce((sum, p) => sum + long(p), 0)).toBeCloseTo(long(wall), 6);
  });

  it("keeps the part of a lake that is inside", () => {
    const lake = [at(-40, 20), at(140, 20), at(140, 60), at(50, 90), at(-40, 60)];
    const pieces = [-1, 0, 1].map((i) => clipRing(lake, { minX: i * 100, minZ: 0, maxX: i * 100 + 100, maxZ: 100 }));
    expect(pieces.reduce((sum, r) => sum + area(r), 0)).toBeCloseTo(area(lake), 6);
    expect(clipRing(lake, { minX: 300, minZ: 0, maxX: 400, maxZ: 100 })).toEqual([]);
    expect(clipRing([at(10, 10), at(20, 10), at(20, 20)], box)).toEqual([at(10, 10), at(20, 10), at(20, 20)]);
  });
});
