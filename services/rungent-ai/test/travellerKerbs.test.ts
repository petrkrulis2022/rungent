import { describe, it, expect } from "vitest";
import { angleDelta, dist2, Frame, headingOf, type Vec2 } from "../src/traveller/geo";
import { kerbIndex, measuredStreet, type Kerb, type Side } from "../src/traveller/kerbs";
import { snapToGraph } from "../src/traveller/navgraph";
import type { OsmElement, Way } from "../src/traveller/osm";
import { waysPast } from "../src/traveller/passing";
import { planRoute } from "../src/traveller/planner";
import { buildMovePath, type MovePath } from "../src/traveller/walkpath";
import { buildWorld, isInsideHouse, type World } from "../src/traveller/world";

type Tags = Record<string, string>;
type Spot = [east: number, south: number];

const HERE = { lat: 50.0865, lng: 14.4114 };
const frame = new Frame(HERE);
const at = (x: number, z: number): Vec2 => ({ x, z });

/** Streets in metres east and south of HERE, and what was measured beside them. The same spot is the same point. */
function town() {
  const elements: OsmElement[] = [];
  const kerbs: Kerb[] = [];
  const known = new Map<string, number>();
  const add = (e: Omit<OsmElement, "id">) => elements.push({ ...e, id: elements.length + 1 });
  const node = (spot: Spot) => {
    if (!known.has(String(spot))) known.set(String(spot), add({ type: "node", ...(({ lat, lng }) => ({ lat, lon: lng }))(frame.toLatLng(at(...spot))) }));
    return known.get(String(spot))!;
  };
  const way = (tags: Tags, line: Spot[], left: Side | 0 = 0, right: Side | 0 = 0) => {
    const nodes = line.map(node);
    const id = add({ type: "way", tags, nodes });
    if (left || right) for (const n of nodes.slice(0, -1)) kerbs.push([id, n, left, right]);
  };
  const house = (tags: Tags, x0: number, z0: number, x1: number, z1: number) => way({ building: "yes", ...tags }, [[x0, z0], [x1, z0], [x1, z1], [x0, z1], [x0, z0]]);
  const load = (): World => buildWorld({ elements }, HERE, () => 200, "test", { precise: true, kerbs });
  return { way, house, load };
}

const walk = (w: World, from: Vec2, to: Vec2, past?: Vec2): MovePath => buildMovePath(w, planRoute(w.graph, snapToGraph(w.graph, from, "foot")!, snapToGraph(w.graph, to, "foot")!, {})!, { past });
const spots = ({ path }: MovePath, step = 0.25) => Array.from({ length: Math.floor(path.length / step) + 1 }, (_, i) => path.at(i * step));
/** The sharpest turn within three metres of walking, degrees. */
const sharpest = ({ path }: MovePath) => {
  let most = 0;
  for (let s = 1.5; s < path.length - 1.5; s += 0.25) {
    const [a, b, c] = [path.at(s - 1.5), path.at(s), path.at(s + 1.5)];
    most = Math.max(most, Math.abs(angleDelta(headingOf(b.x - a.x, b.z - a.z), headingOf(c.x - b.x, c.z - b.z))));
  }
  return (most * 180) / Math.PI;
};

const STREET = { highway: "residential", width: "6" };
const NONE: Side = [3, 0, 0];
const WALK: Side = [4, 4, 6];

describe("what was measured beside a street", () => {
  const street = (sidewalk: Way["sidewalk"], n: number) => ({ id: "w7", nodes: Array.from({ length: n + 1 }, (_, i) => 100 + i), width: 6, sidewalk }) as unknown as Way;
  const read = (right: Array<Side | 0>, lens: number[], sidewalk: Way["sidewalk"] = "none") => measuredStreet(street(sidewalk, lens.length), lens, kerbIndex(right.map((r, i) => [7, 100 + i, NONE, r])))!;
  const rights = (m: ReturnType<typeof read>) => m.sides.map(([, r]) => r);

  it("is nothing where nobody has measured", () => {
    expect(measuredStreet(street("both", 2), [20, 20], kerbIndex([[8, 100, WALK, WALK]]))).toBeNull();
  });

  it("carries on across the mouth of a side street and across a drive", () => {
    expect(rights(read([WALK, 0, WALK], [40, 20, 40]))).toEqual([WALK, WALK, WALK]);
    expect(rights(read([WALK, NONE, WALK], [40, 6, 40]))).toEqual([WALK, WALK, WALK]);
  });

  it("does not make up a pavement where there is a long stretch without one", () => {
    expect(rights(read([WALK, NONE, WALK], [40, 50, 40]))[1]).toEqual(NONE);
  });

  it("corrects one short stretch that lies far off the others", () => {
    expect(rights(read([WALK, [9, 9, 12], WALK], [40, 8, 40]))[1]).toEqual(WALK);
  });

  it("believes the map where it says there is a pavement that nobody has measured", () => {
    const [side] = rights(read([NONE], [40], "right"));
    expect(side && side[2]).toBeGreaterThan(3);
  });

  it("takes the nearer kerb for the width of the lanes", () => {
    expect(read([[5, 5, 7]], [40]).widths[0]).toBe(6);
  });
});

describe("walking where the pavements are known", () => {
  it("keeps to the middle of the only pavement, both ways", () => {
    const t = town();
    t.way(STREET, [[0, 60], [0, -60]], NONE, WALK); // the pavement lies to the east
    const w = t.load();
    for (const mp of [walk(w, at(0, 50), at(0, -50)), walk(w, at(0, -50), at(0, 50))]) for (const p of spots(mp).slice(8, -8)) expect(Math.abs(p.x - 5)).toBeLessThan(0.5);
  });

  it("leaves a street alone that nobody has measured", () => {
    const line = (measured: boolean) => {
      const t = town();
      t.way({ ...STREET, sidewalk: "both" }, [[0, 60], [0, -60]]);
      t.way(STREET, [[0, 60], [300, 60]], measured ? WALK : 0, measured ? WALK : 0);
      return walk(t.load(), at(0, 50), at(0, -50)).path.pts;
    };
    expect(line(true)).toEqual(line(false));
  });

  it("turns a corner without stepping onto the road", () => {
    const t = town();
    t.way(STREET, [[0, 60], [0, 0]], WALK, WALK);
    t.way(STREET, [[0, 0], [60, 0]], WALK, WALK);
    const mp = walk(t.load(), at(0, 50), at(50, 0));
    for (const p of spots(mp).slice(4, -4)) expect(Math.min(p.z > 0 ? Math.abs(p.x) : Infinity, p.x > 0 ? Math.abs(p.z) : Infinity)).toBeGreaterThan(3.5);
    expect(sharpest(mp)).toBeLessThan(95);
  });

  it("crosses once, and goes on along the other side, where his pavement ends", () => {
    const t = town();
    t.way(STREET, [[0, 100], [0, 0]], NONE, WALK);
    t.way(STREET, [[0, 0], [0, -100]], WALK, NONE);
    const sides = spots(walk(t.load(), at(0, 90), at(0, -90))).map((p) => (p.x > 4 ? 1 : p.x < -4 ? -1 : 0)).filter(Boolean);
    expect(sides.filter((s, i) => i && s !== sides[i - 1])).toHaveLength(1);
    expect([sides[0], sides[sides.length - 1]]).toEqual([1, -1]);
  });

  it("comes by on the side where somebody waits for him", () => {
    const t = town();
    t.way(STREET, [[0, 100], [0, 50], [0, 0], [0, -50], [0, -100]], WALK, WALK);
    const w = t.load();
    for (const x of [5, -5]) expect(Math.min(...spots(walk(w, at(0, 95), at(0, -95), at(x, 0))).map((p) => dist2(p, at(x, 0))))).toBeLessThan(1);
  });

  it("finds a walk past somebody that leads along their pavement", () => {
    const t = town();
    const line: Spot[] = [[0, 150], [0, 50], [0, 0], [0, -50], [0, -150]];
    t.way(STREET, line, WALK, WALK);
    const w = t.load();
    for (const x of [5, -5]) {
      const [way] = waysPast(w, at(x, 10));
      expect(way.turns).toBe(false);
      expect(Math.min(...spots(walk(w, way.from, way.to, at(x, 10))).map((p) => dist2(p, at(x, 10))))).toBeLessThan(1);
    }
  });

  it("cuts a sharp corner instead of walking into its point and back", () => {
    const t = town();
    t.way(STREET, [[0, 80], [0, 0]], WALK, WALK);
    t.way(STREET, [[0, 0], [30, 80]], WALK, WALK);
    for (const [a, b] of [[at(0, 70), at(26, 70)], [at(26, 70), at(0, 70)]]) expect(sharpest(walk(t.load(), a, b))).toBeLessThan(105);
  });

  it("is kept off the road by houses, but not by the fence between road and pavement", () => {
    const t = town();
    t.way(STREET, [[0, 60], [0, -60]], NONE, WALK);
    t.way({ barrier: "fence" }, [[4, 30], [4, -30]]);
    t.house({}, 7, -30, 20, 30);
    const w = t.load();
    for (const p of spots(walk(w, at(0, 50), at(0, -50))).slice(8, -8)) {
      expect(p.x).toBeGreaterThan(4);
      expect(isInsideHouse(w, p)).toBe(false);
    }
  });
});

describe("a passage from house to house above the street", () => {
  const load = (tags: Tags) => {
    const t = town();
    t.way(STREET, [[0, 60], [0, -60]]);
    t.house(tags, -8, -4, 8, 4);
    t.house({ layer: "1" }, 30, -4, 40, 4); // one that stands beside the street
    return t.load();
  };

  it("lets him walk through under it", () => {
    const { map } = load({ layer: "1" });
    const [above, beside] = map.buildings;
    expect(above.blocks).toBe(false);
    expect(above.minH).toBeGreaterThan(3);
    expect(above.height).toBeGreaterThan(above.minH + 2);
    expect(beside).toMatchObject({ blocks: true, minH: 0 });
  });

  it("is no such passage when only a corner of a large house reaches over the street", () => {
    const t = town();
    t.way(STREET, [[0, 60], [0, -60]]);
    t.house({ layer: "1" }, -1, -4, 60, 2);
    t.house({ layer: "1" }, -40, 20, 40, 50);
    expect(t.load().map.buildings.map((b) => [b.blocks, b.minH])).toEqual([[true, 0], [true, 0]]);
  });

  it("is a house like any other when the map does not put it above the street", () => {
    expect(load({}).map.buildings[0]).toMatchObject({ blocks: true, minH: 0 });
  });
});
