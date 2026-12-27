/**
 * Things that stand in the street and never move: lamps, trees, benches,
 * bollards, statues. A map draws them as dots; a body has to walk round them.
 *
 * The viewer draws exactly this list, so what the traveller avoids and what
 * people see it avoiding are the same thing.
 */
import { bboxOf, closestOnSegment, dist2, GridIndex, headingOf, rightOf, type Vec2 } from "./geo.js";
import { insideBuilding, type GEdge, type NavGraph } from "./navgraph.js";
import type { Building, CityMap } from "./osm.js";

export type FixtureKind = "lamp" | "wall_lamp" | "tree" | "bench" | "basket" | "bollard" | "fountain" | "statue" | "signal" | "planter" | "stop" | "column" | "sign";

export interface Fixture extends Vec2 {
  kind: FixtureKind;
  /** Nobody gets closer to the middle than this. 0 = out of reach, up on a wall. */
  r: number;
  /** Where it faces. */
  heading: number;
  name?: string;
}

const RADIUS: Record<FixtureKind, number> = { lamp: 0.14, wall_lamp: 0, tree: 0.27, bench: 0.62, basket: 0.27, bollard: 0.12, fountain: 1.35, statue: 0.75, signal: 0.12, planter: 0.5, stop: 0.1, column: 0.8, sign: 0.12 };

const BY_TAG: Record<string, FixtureKind> = {
  street_lamp: "lamp",
  bench: "bench",
  waste_basket: "basket",
  bollard: "bollard",
  block: "planter",
  planter: "planter",
  fountain: "fountain",
  clock: "column",
};
const FLAT = /plaque|stolperstein|blue|stone|board|plate|graffiti|mural|relief|mosaic|painting/;

export function fixturesOf(map: CityMap, graph: NavGraph, houses: GridIndex<Building>): Fixture[] {
  const out: Fixture[] = [];
  const seen = new GridIndex<Fixture>(10);
  const inHouse = (p: Vec2) => insideBuilding(p, houses) !== null;
  const nearWall = (p: Vec2, d: number) => {
    for (let i = 0; i < 8; i++) if (inHouse({ x: p.x + Math.cos((i * Math.PI) / 4) * d, z: p.z + Math.sin((i * Math.PI) / 4) * d })) return true;
    return false;
  };
  const street = (p: Vec2, reach: number, ok: (e: GEdge) => boolean) => {
    let best: { e: GEdge; d: number; x: number; z: number } | null = null;
    for (const e of graph.index.near(p, reach)) {
      if (e.kind === "area" || e.underground || !ok(e)) continue;
      const h = closestOnSegment(p, graph.nodes[e.a], graph.nodes[e.b]);
      if (h.d <= reach && (!best || h.d < best.d)) best = { e, d: h.d, x: h.x, z: h.z };
    }
    return best;
  };
  const add = (kind: FixtureKind, p: Vec2, heading: number, name?: string) => {
    const f: Fixture = { kind, x: p.x, z: p.z, r: RADIUS[kind], heading, ...(name ? { name } : {}) };
    // The same thing is often mapped twice, as a lamp and as a node of something else.
    if (seen.near(f, 0.3).some((o) => dist2(o, f) < 0.3)) return;
    seen.insert(f, bboxOf([f]));
    out.push(f);
  };
  /** Lamps and benches face the street. */
  const facing = (p: Vec2) => {
    const s = street(p, 14, () => true);
    return s && s.d > 0.15 ? headingOf(s.x - p.x, s.z - p.z) : 0;
  };

  for (const t of map.trees) if (!inHouse(t)) add("tree", t, (Math.abs(Math.sin(t.x * 12.9 + t.z * 78.2)) * 43758) % 6.283);
  for (const p of map.points) {
    if (p.kind === "traffic_signals") {
      // The map puts the light on the road itself; the pole stands at the kerb, one for each direction.
      const s = street(p, 3, (e) => e.kind === "road");
      if (!s) continue;
      const a = graph.nodes[s.e.a];
      const b = graph.nodes[s.e.b];
      const h = headingOf(b.x - a.x, b.z - a.z);
      const r = rightOf(h);
      const off = s.e.width / 2 + 0.55;
      const only = p.tags["traffic_signals:direction"] ?? p.tags.direction;
      if (only !== "backward") add("signal", { x: p.x + r.x * off, z: p.z + r.z * off }, h + Math.PI);
      if (only === "backward" || (only !== "forward" && s.e.carDir === 0)) add("signal", { x: p.x - r.x * off, z: p.z - r.z * off }, h);
      continue;
    }
    if (p.kind === "tram_stop" || p.kind === "bus_stop") {
      const s = street(p, 9, (e) => e.kind === "road");
      if (!s) continue;
      const a = graph.nodes[s.e.a];
      const b = graph.nodes[s.e.b];
      const h = headingOf(b.x - a.x, b.z - a.z);
      const r = rightOf(h);
      const side = (p.x - s.x) * r.x + (p.z - s.z) * r.z >= 0 ? 1 : -1;
      const off = (s.e.width / 2 + 0.7) * side;
      const at = { x: s.x + r.x * off, z: s.z + r.z * off };
      if (!inHouse(at)) add("stop", at, h, p.tags.name);
      continue;
    }
    const kind = BY_TAG[p.kind];
    if (!kind) continue;
    if (inHouse(p) || (kind === "lamp" && nearWall(p, 0.55))) {
      if (kind === "lamp") add("wall_lamp", p, facing(p));
      continue;
    }
    add(kind, p, facing(p), p.tags.name);
  }
  for (const l of map.landmarks) {
    const t = l.tags;
    const what = `${t.memorial ?? ""} ${t.artwork_type ?? ""}`;
    const upright = /statue|sculpture|bust|obelisk|column|cross|stele|war_memorial|installation/.test(what) || t.location === "bridge" || t.historic === "monument";
    if (!/^(memorial|monument|artwork|wayside_shrine|wayside_cross)$/.test(l.kind) || !l.id.startsWith("n")) continue;
    if (FLAT.test(what) || inHouse(l) || (!upright && nearWall(l, 1.5))) continue;
    add("statue", l, facing(l), t["name:en"] ?? t.name);
  }
  return out;
}

export function fixtureIndex(list: Fixture[]): GridIndex<Fixture> {
  const g = new GridIndex<Fixture>(12);
  for (const f of list) if (f.r > 0) g.insert(f, bboxOf([f], f.r));
  return g;
}
