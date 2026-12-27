/** Little towns drawn by hand, for tests: metres east and south of one place in Prague. */
import { forward, Frame, rightOf, type Vec2 } from "../src/traveller/geo";
import type { StreetLife } from "../src/traveller/life";
import type { OsmElement } from "../src/traveller/osm";
import { CAR_SIZE } from "../src/traveller/traffic";
import { buildWorld, type World } from "../src/traveller/world";

export type Tags = Record<string, string>;
export type Spot = [east: number, south: number];

export const HERE = { lat: 50.0865, lng: 14.4114 };
export const frame = new Frame(HERE);
export type Way = (tags: Tags, ...line: Spot[]) => void;

export function town(draw: (way: Way) => void, height: (p: Vec2) => number = () => 200): World {
  const elements: OsmElement[] = [];
  const known = new Map<string, number>();
  const add = (e: Omit<OsmElement, "id">) => elements.push({ ...e, id: elements.length + 1 });
  const node = (spot: Spot, tags?: Tags) => {
    const p = frame.toLatLng({ x: spot[0], z: spot[1] });
    const id = add({ type: "node", lat: p.lat, lon: p.lng, tags });
    known.set(String(spot), id);
    return id;
  };
  draw((tags, ...line) => void add({ type: "way", tags, nodes: line.map((p) => known.get(String(p)) ?? node(p)) }));
  return buildWorld({ elements }, HERE, (at) => height(frame.toLocal(at)), "made up", { precise: true });
}
export const street = (name: string, more: Tags = {}): Tags => ({ highway: "residential", name, sidewalk: "both", width: "7", ...more });
export const house = (way: Way, x0: number, z0: number, x1: number, z1: number) => way({ building: "yes", "building:levels": "4" }, [x0, z0], [x1, z0], [x1, z1], [x0, z1], [x0, z0]);

/** The corners of a vehicle and the middle of each side. */
export function rim(v: Vec2 & { heading: number }, { long, wide } = CAR_SIZE): Vec2[] {
  const f = forward(v.heading);
  const r = rightOf(v.heading);
  return [[1, 1], [1, -1], [-1, 1], [-1, -1], [1, 0], [-1, 0], [0, 1], [0, -1]].map(([a, b]) => ({ x: v.x + f.x * a * long + r.x * b * wide, z: v.z + f.z * a * long + r.z * b * wide }));
}

/** A car on its way east along Main Street. */
export function driver(world: World, x: number, speed = 0): StreetLife["cars"][number] {
  const { nodes } = world.graph;
  const e = world.graph.edges.find((q) => q.name === "Main Street" && q.kind === "road" && Math.min(nodes[q.a].x, nodes[q.b].x) <= x && Math.max(nodes[q.a].x, nodes[q.b].x) > x)!;
  const from = nodes[e.a].x < nodes[e.b].x ? e.a : e.b;
  const at = { x, y: 200, z: e.width / 4 };
  return { ...at, ...CAR_SIZE, id: "car-1", heading: Math.PI / 2, speed, steer: 0, pedal: 0, freeS: 0, braking: false, seed: 1, edge: e.id, from, along: x - nodes[from].x + 2.6, polite: 1, give: 0, line: [at], waitedS: 0, behind: null, past: [], back: 0, shut: -1, short: 0, askedS: 0, calm: false, patience: 45, lets: null, letsS: 0 };
}
