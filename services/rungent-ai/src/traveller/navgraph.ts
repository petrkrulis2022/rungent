/**
 * The network of places a body can move along.
 *
 * Every OSM way becomes short edges between shared nodes, each knowing who may
 * use it, how wide it is, what is underfoot and how high both ends are. Squares
 * get straight links between their entrances, because a person crosses a square
 * instead of following its outline.
 */
import {
  angleDelta,
  bboxOf,
  clamp,
  closestOnSegment,
  dist2,
  GridIndex,
  headingOf,
  lerp,
  pointInPolygon,
  segmentsCross,
  type Vec2,
} from "./geo.js";
import { kerbIndex, measuredStreet, type Kerb, type Sides } from "./kerbs.js";
import { finish, type Steps } from "./steps.js";
import type { Building, CityMap, CrossingType, PointFeature, Way, WayKind } from "./osm.js";

export type TravelMode = "foot" | "bike" | "car";

export interface GNode {
  id: number;
  /** Its number on the map, 0 for points added along a long straight stretch. */
  osm: number;
  x: number;
  z: number;
  /** metres above sea level */
  y: number;
  edges: number[];
  barrier?: PointFeature;
  /** Traffic lights or a marked crossing at this node. */
  crossing?: CrossingType;
  name?: string;
}

export interface GEdge {
  id: number;
  /** Stable across trips and restarts: this is what memory is keyed on. */
  key: string;
  a: number;
  b: number;
  len: number;
  kind: WayKind;
  way: Way | null;
  name?: string;
  width: number;
  surface: string;
  foot: boolean;
  footDir: 0 | 1 | -1;
  bike: boolean;
  bikeDir: 0 | 1 | -1;
  car: boolean;
  carDir: 0 | 1 | -1;
  carSpeed: number;
  steps: number;
  bridge: boolean;
  passage: boolean;
  underground: boolean;
  /** The straight line runs through a house, although the map does not call it a passage. */
  throughHouse: boolean;
  crossing?: CrossingType;
  /** Where its kerbs and pavements really are, seen from a to b. Missing where nobody has measured. */
  beside?: Sides;
}

export interface NavGraph {
  nodes: GNode[];
  edges: GEdge[];
  byKey: Map<string, number>;
  index: GridIndex<GEdge>;
  /**
   * Per mode, the nodes that can all reach each other. One-way streets make this
   * stricter than "connected": a car must be able to leave again, and nobody
   * should start inside a sealed courtyard.
   */
  main: Record<TravelMode, Uint8Array>;
  /** Streets a car can follow without ever having to turn round. Ask `drivesOn` and `getsOut`. */
  carLoop: Uint8Array;
  /** One-way streets near the place where they join the other carriageway. Ask `besideOther`. */
  joins: Map<number, number[]>;
}

export interface Obstacles {
  buildings: GridIndex<Building>;
}

const solid = (b: Building) => b.blocks && !b.part;

/** Is this spot inside a house a person could not be standing in? */
export function insideBuilding(p: Vec2, index: GridIndex<Building>): Building | null {
  for (const b of index.near(p, 0.01)) if (solid(b) && pointInPolygon(p, b)) return b;
  return null;
}

export function buildingIndex(map: CityMap): GridIndex<Building> {
  const g = new GridIndex<Building>(30);
  for (const b of map.buildings) g.insert(b, b.box);
  return g;
}

/** A height every so many metres is enough to follow a street up a hill. */
const PIECE_M = 18;

export const buildNavGraph = (map: CityMap, buildings = buildingIndex(map), kerbs?: readonly Kerb[]): NavGraph => finish(graphSteps(map, buildings, kerbs));

export function* graphSteps(map: CityMap, buildings: GridIndex<Building>, kerbs: readonly Kerb[] = []): Steps<NavGraph> {
  const nodes: GNode[] = [];
  const edges: GEdge[] = [];
  const byOsm = new Map<number, number>();
  const byKey = new Map<string, number>();
  const index = new GridIndex<GEdge>(25);
  const pointAt = new Map<number, PointFeature>();
  for (const p of map.points) pointAt.set(Number(p.id.slice(1)), p);

  const nodeFor = (osm: number): number => {
    const seen = byOsm.get(osm);
    if (seen !== undefined) return seen;
    const n = map.nodes.get(osm)!;
    const t = n.tags;
    const g: GNode = { id: nodes.length, osm, x: n.x, z: n.z, y: 0, edges: [] };
    const pt = pointAt.get(osm);
    if (t?.barrier && pt && pt.tags.barrier !== "entrance") g.barrier = pt;
    if (t?.highway === "crossing") g.crossing = t.crossing === "traffic_signals" || t["crossing:signals"] === "yes" ? "signals" : t.crossing === "unmarked" ? "unmarked" : "zebra";
    else if (t?.highway === "traffic_signals") g.crossing = "signals";
    if (t?.name) g.name = t.name;
    nodes.push(g);
    byOsm.set(osm, g.id);
    return g.id;
  };

  const addEdge = (e: Omit<GEdge, "id" | "len">): GEdge | null => {
    const len = dist2(nodes[e.a], nodes[e.b]);
    if (len < 0.05 || byKey.has(e.key)) return null;
    const full: GEdge = { ...e, id: edges.length, len };
    edges.push(full);
    byKey.set(e.key, full.id);
    nodes[e.a].edges.push(full.id);
    nodes[e.b].edges.push(full.id);
    index.insert(full, bboxOf([nodes[e.a], nodes[e.b]], 1));
    return full;
  };

  /** The map draws a straight kilometre as two points, but the ground between them is not straight. */
  const split = (a: number, b: number): number[] => {
    const n = Math.max(1, Math.round(dist2(nodes[a], nodes[b]) / PIECE_M));
    const chain = [a];
    for (let k = 1; k < n; k++) {
      nodes.push({ id: nodes.length, osm: 0, x: lerp(nodes[a].x, nodes[b].x, k / n), z: lerp(nodes[a].z, nodes[b].z, k / n), y: 0, edges: [] });
      chain.push(nodes.length - 1);
    }
    return [...chain, b];
  };

  /** Share of a straight line that runs inside houses. */
  const inHouse = (a: Vec2, b: Vec2): number => {
    const near = buildings.query(bboxOf([a, b], 0.01)).filter(solid);
    if (!near.length) return 0;
    const n = Math.max(2, Math.ceil(dist2(a, b) / 1.5));
    let hits = 0;
    for (let i = 1; i < n; i++) {
      const p = { x: lerp(a.x, b.x, i / n), z: lerp(a.z, b.z, i / n) };
      if (near.some((h) => pointInPolygon(p, h))) hits++;
    }
    return hits / Math.max(1, n - 1);
  };

  /** Bollards and locked gates let people through, but nothing with an engine. */
  const shutToCars = (n: GNode) => {
    const t = n.barrier?.tags;
    if (!t) return false;
    return /^(bollard|block|planter|cycle_barrier|jersey_barrier|log|chain|kissing_gate|stile|turnstile)$/.test(t.barrier) || (/gate/.test(t.barrier) && (t.locked === "yes" || /^(no|private)$/.test(t.motor_vehicle ?? t.access ?? "")));
  };

  /** Nobody is sent along a main road on foot, unless somebody saw a pavement there. */
  const assumed = ({ tags: t }: Way) => /^primary/.test(t.highway) && t.foot === undefined && !/^(no|private)$/.test(t.access ?? "");

  const measured = kerbIndex(kerbs);
  let n = 0;
  for (const w of map.ways) {
    if (++n % 60 === 0) yield;
    const street = measured.size && (w.kind === "road" || w.kind === "living") ? measuredStreet(w, w.pts.slice(1).map((p, i) => dist2(w.pts[i], p)), measured) : null;
    const foot = w.foot || (street !== null && street.paved && assumed(w));
    for (let i = 0; i + 1 < w.nodes.length; i++) {
      const ends = [nodeFor(w.nodes[i]), nodeFor(w.nodes[i + 1])];
      const share = w.passage || w.underground ? 0 : inHouse(nodes[ends[0]], nodes[ends[1]]);
      const chain = w.kind === "steps" ? ends : split(ends[0], ends[1]);
      for (let k = 0; k + 1 < chain.length; k++)
        addEdge({
          key: chain.length > 2 ? `${w.id}:${w.from + i}.${k}` : `${w.id}:${w.from + i}`,
          a: chain[k],
          b: chain[k + 1],
          kind: w.kind,
          way: w,
          name: w.name,
          width: street?.widths[i] ?? w.width,
          surface: w.surface,
          foot,
          footDir: w.footDir,
          bike: w.bike,
          bikeDir: w.bikeDir,
          car: w.car && !shutToCars(nodes[chain[k]]) && !shutToCars(nodes[chain[k + 1]]),
          carDir: w.carDir,
          carSpeed: w.carSpeed,
          steps: 0,
          bridge: w.bridge,
          passage: w.passage,
          underground: w.underground,
          throughHouse: share > 0.25,
          crossing: w.crossing,
          ...(street ? { beside: street.sides[i] } : {}),
        });
    }
    if (w.steps > 0) {
      // Share the counted steps out over the way's edges by length.
      const own = w.nodes.slice(1).map((_, i) => byKey.get(`${w.id}:${w.from + i}`)).filter((x): x is number => x !== undefined);
      const total = own.reduce((s, id) => s + edges[id].len, 0) || 1;
      for (const id of own) edges[id].steps = (w.steps * edges[id].len) / total;
    }
  }

  yield;
  yield* linkSquares(map, nodes, byOsm, buildings, addEdge);
  yield;

  const none = new Uint8Array(0);
  const graph: NavGraph = { nodes, edges, byKey, index, main: { foot: none, bike: none, car: none }, carLoop: none, joins: joins(nodes, edges) };
  yield;
  graph.main.foot = largestLoop(graph, (e) => (e.foot && !e.underground ? e.footDir : null));
  yield;
  graph.main.bike = largestLoop(graph, (e) => (e.bike && !e.underground ? e.bikeDir : null));
  yield;
  graph.main.car = largestLoop(graph, (e) => (e.car && !e.underground ? e.carDir : null));
  yield;
  graph.carLoop = carLoop(graph);
  return graph;
}

/**
 * Where a street divides into two carriageways, the map lets both of them begin in
 * the middle of it, and whoever drives there would meet the others head-on. In fact
 * everybody keeps his side of it, straight on until the carriageway is beside him:
 * so many metres to the right of its line, at places spread evenly along it.
 */
function joins(nodes: readonly GNode[], edges: readonly GEdge[]): Map<number, number[]> {
  const REACH_M = 40;
  const out = new Map<number, number[]>();
  const other = (e: GEdge, n: GNode) => nodes[e.a === n.id ? e.b : e.a];
  const heading = (e: GEdge, n: GNode) => headingOf(other(e, n).x - n.x, other(e, n).z - n.z);
  const cars = (n: GNode) => n.edges.map((id) => edges[id]).filter((e) => e.car && !e.underground);
  /** The one-way streets that go on from `n` in about that direction, driven away from it or towards it. */
  const ahead = (n: GNode, direction: number, away: boolean, wide: number) =>
    cars(n).filter((e) => e.carDir !== 0 && ((e.carDir === 1) === (e.a === n.id)) === away && Math.abs(angleDelta(direction, heading(e, n))) < wide);
  const follow = (first: GEdge, n: GNode, away: boolean) => {
    const way = [{ e: first, from: n }];
    for (let far = first.len; far < REACH_M; ) {
      const last = way[way.length - 1];
      const next = other(last.e, last.from);
      const on = ahead(next, heading(last.e, last.from), away, 0.8);
      if (on.length !== 1) break;
      way.push({ e: on[0], from: next });
      far += on[0].len;
    }
    return way;
  };
  for (const n of nodes) {
    for (const street of cars(n)) {
      if (street.carDir !== 0) continue;
      const on = heading(street, n) + Math.PI;
      const [to, from] = [true, false].map((away) => ahead(n, on, away, 1));
      if (to.length !== 1 || from.length !== 1) continue;
      // The one that comes back lies on the left, as seen from the street.
      const between = angleDelta(heading(from[0], n), heading(to[0], n));
      if (between <= 0 || between > 1.3) continue;
      const lane = clamp(street.width / 4, 0.4, 1.9);
      const ways = [follow(to[0], n, true), follow(from[0], n, false)];
      for (const [i, way] of ways.entries()) {
        let least = lane;
        for (const { e, from: at } of way) {
          const end = other(e, at);
          const steps = Math.max(1, Math.ceil(e.len / 2));
          const off = Array.from({ length: steps + 1 }, (_, k) => {
            const p = { x: lerp(at.x, end.x, k / steps), z: lerp(at.z, end.z, k / steps) };
            const apart = Math.min(...ways[1 - i].map((q) => closestOnSegment(p, nodes[q.e.a], nodes[q.e.b]).d));
            return (least = Math.min(least, Math.max(0, lane - apart / 2)));
          });
          out.set(e.id, e.a === at.id ? off : off.reverse());
          if (!least) break;
        }
      }
    }
  }
  return out;
}

/** Metres to the right of its line that a car keeps in a one-way street, `t` of the way from its end `from`: none, except beside the other carriageway. */
export function besideOther(g: NavGraph, e: GEdge, from: number, t: number): number {
  const off = g.joins.get(e.id);
  if (!off) return 0;
  const at = clamp(from === e.a ? t : 1 - t, 0, 1) * (off.length - 1);
  const i = Math.min(off.length - 2, Math.floor(at));
  return lerp(off[i], off[i + 1], at - i);
}

/** People walk straight across a square, so its entrances see each other directly. */
function* linkSquares(
  map: CityMap,
  nodes: GNode[],
  byOsm: Map<number, number>,
  buildings: GridIndex<Building>,
  addEdge: (e: Omit<GEdge, "id" | "len">) => GEdge | null
): Steps<void> {
  const mapped = new GridIndex<GNode>(50);
  for (const n of nodes) if (n.osm) mapped.insert(n, bboxOf([n], 0));
  for (const area of map.areas) {
    yield;
    const doors = new Map<number, GNode>();
    for (const osm of area.nodes) {
      const id = byOsm.get(osm);
      if (id !== undefined) doors.set(id, nodes[id]);
    }
    // Ways that end inside the square count as doors too.
    for (const n of mapped.query(area.box).sort((p, q) => p.id - q.id)) {
      if (doors.size > 60) break;
      if (!doors.has(n.id) && pointInPolygon(n, area)) doors.set(n.id, n);
    }
    const list = [...doors.values()];
    const rings = [area.outer, ...area.holes];
    /** Does the straight line leave the square anywhere? Its ends may touch the edge. */
    const leaves = (a: Vec2, b: Vec2, len: number) => {
      const t = Math.min(0.45, 0.3 / len);
      const p = { x: lerp(a.x, b.x, t), z: lerp(a.z, b.z, t) };
      const q = { x: lerp(b.x, a.x, t), z: lerp(b.z, a.z, t) };
      const box = bboxOf([p, q]);
      for (const r of rings)
        for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
          const u = r[j];
          const v = r[i];
          if (Math.max(u.x, v.x) < box.minX || Math.min(u.x, v.x) > box.maxX || Math.max(u.z, v.z) < box.minZ || Math.min(u.z, v.z) > box.maxZ) continue;
          if (segmentsCross(p, q, u, v)) return true;
        }
      return !pointInPolygon({ x: (a.x + b.x) / 2, z: (a.z + b.z) / 2 }, area);
    };
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        const a = list[i];
        const b = list[j];
        const len = dist2(a, b);
        if (len < 2 || len > 220) continue;
        // Straight through another entrance: those two shorter links already cover it.
        if (list.some((c) => c !== a && c !== b && dist2(a, c) + dist2(c, b) < len * 1.004 + 0.05)) continue;
        if (leaves(a, b, len)) continue;
        const n = Math.ceil(len / 1.5);
        let free = true;
        for (let k = 1; k < n && free; k++) free = !insideBuilding({ x: lerp(a.x, b.x, k / n), z: lerp(a.z, b.z, k / n) }, buildings);
        if (!free) continue;
        addEdge({
          key: `a${area.id}:${Math.min(a.osm, b.osm)}-${Math.max(a.osm, b.osm)}`,
          a: a.id,
          b: b.id,
          kind: "area",
          way: null,
          name: area.name,
          width: 6,
          surface: area.surface,
          foot: true,
          footDir: 0,
          bike: false,
          bikeDir: 0,
          car: false,
          carDir: 0,
          carSpeed: 0,
          steps: 0,
          bridge: false,
          passage: false,
          underground: false,
          throughHouse: false,
        });
      }
    }
  }
}

/** Nodes that can all reach each other. `dirOf` returns null for an edge this mode cannot use, otherwise its one-way direction. */
function largestLoop(g: NavGraph, dirOf: (e: GEdge) => 0 | 1 | -1 | null): Uint8Array {
  const dirs = g.edges.map(dirOf);
  const step = (reversed: boolean) => (v: number) => {
    const out: number[] = [];
    for (const id of g.nodes[v].edges) {
      const d = dirs[id];
      const e = g.edges[id];
      const along = e.a === v;
      if (d !== null && (d === 0 || (d === 1) === (reversed ? !along : along))) out.push(along ? e.b : e.a);
    }
    return out;
  };
  return largestPart(g.nodes.length, step(false), step(true));
}

/** Sharper than this is not a corner any more but turning round: where a road splits in two, nobody goes back down the other half in one go. */
export const HAIRPIN = 2.4;

/**
 * The same for cars, one street and direction at a time: from each of these a
 * car can get to all the others without turning round anywhere. Bit 1 stands for
 * driving from a to b, bit 2 for b to a. Bits 4 and 8 say the same about streets
 * that lead there, such as a dead end on the way out.
 */
function carLoop(g: NavGraph): Uint8Array {
  const { nodes, edges } = g;
  const open = (e: GEdge, from: number) => e.car && !e.underground && (e.carDir === 0 || (e.carDir === 1) === (e.a === from)) && g.main.car[e.a] === 1 && g.main.car[e.b] === 1;
  // Driving edge i from a to b is number 2i, from b to a it is 2i + 1.
  const start = (v: number) => (v & 1 ? edges[v >> 1].b : edges[v >> 1].a);
  const end = (v: number) => (v & 1 ? edges[v >> 1].a : edges[v >> 1].b);
  const headings = edges.map((e) => headingOf(nodes[e.b].x - nodes[e.a].x, nodes[e.b].z - nodes[e.a].z));
  const heading = (v: number) => headings[v >> 1] + (v & 1 ? Math.PI : 0);
  const goesOn = (v: number, m: number) => v >> 1 !== m >> 1 && Math.abs(angleDelta(heading(v), heading(m))) < HAIRPIN;
  const usable = edges.flatMap((e) => [open(e, e.a), open(e, e.b)]);
  const next = (v: number) => nodes[end(v)].edges.map((id) => 2 * id + (edges[id].a === end(v) ? 0 : 1)).filter((m) => usable[m] && goesOn(v, m));
  const before = (v: number) => nodes[start(v)].edges.map((id) => 2 * id + (edges[id].b === start(v) ? 0 : 1)).filter((m) => usable[m] && goesOn(m, v));
  let part = largestPart(edges.length * 2, next, before, usable);
  // A village with a single road has no way round: there everybody turns at the end of it.
  const metres = (of: ArrayLike<unknown>) => edges.reduce((sum, e, i) => sum + e.len * ((of[2 * i] ? 1 : 0) + (of[2 * i + 1] ? 1 : 0)), 0);
  if (metres(part) < 0.25 * metres(usable)) part = Uint8Array.from(usable, Number);
  const out = Uint8Array.from(part);
  const todo = [...part.keys()].filter((v) => part[v]);
  while (todo.length)
    for (const v of before(todo.pop()!))
      if (!out[v]) {
        out[v] = 1;
        todo.push(v);
      }
  return Uint8Array.from(edges, (_, i) => part[2 * i] | (part[2 * i + 1] << 1) | (out[2 * i] << 2) | (out[2 * i + 1] << 3));
}

/** The street a car would have come through into `e` at its end `node`: the one that runs straightest into it, and not at more than `most`. */
export function cameFrom(g: NavGraph, e: GEdge, node: number, most = 1): { edge: GEdge; from: number } | null {
  const way = (o: GEdge, from: number) => {
    const a = g.nodes[from];
    const b = g.nodes[o.a === from ? o.b : o.a];
    return headingOf(b.x - a.x, b.z - a.z);
  };
  const h = way(e, node);
  let best: { edge: GEdge; from: number } | null = null;
  let least = most;
  for (const id of g.nodes[node].edges) {
    const o = g.edges[id];
    const from = o.a === node ? o.b : o.a;
    if (o.id === e.id || !o.car || o.underground || (o.carDir !== 0 && (o.carDir === 1 ? o.a : o.b) !== from)) continue;
    const turn = Math.abs(angleDelta(way(o, from), h));
    if (turn < least) [least, best] = [turn, { edge: o, from }];
  }
  return best;
}

/** Can a car set off along this street from its end `from` and always find a way on? */
export const drivesOn = (g: NavGraph, e: GEdge, from: number): boolean => (g.carLoop[e.id] & (e.a === from ? 1 : 2)) !== 0;
/** The same, or at least out of a dead end without turning round. */
export const getsOut = (g: NavGraph, e: GEdge, from: number): boolean => (g.carLoop[e.id] & (e.a === from ? 4 : 8)) !== 0;

/**
 * Largest strongly connected part of a network of n points (Kosaraju, iterative).
 * `next` says where one can go from a point, `before` where one can come from.
 */
function largestPart(n: number, next: (v: number) => number[], before: (v: number) => number[], use?: readonly boolean[]): Uint8Array {
  const walk = (start: number, seen: Uint8Array, step: (v: number) => number[], onDone: (v: number) => void) => {
    const stack: Array<{ v: number; list: number[]; i: number }> = [{ v: start, list: step(start), i: 0 }];
    seen[start] = 1;
    while (stack.length) {
      const top = stack[stack.length - 1];
      while (top.i < top.list.length && seen[top.list[top.i]]) top.i++;
      if (top.i < top.list.length) {
        const m = top.list[top.i++];
        seen[m] = 1;
        stack.push({ v: m, list: step(m), i: 0 });
      } else {
        stack.pop();
        onDone(top.v);
      }
    }
  };
  const order: number[] = [];
  const seen = new Uint8Array(n);
  for (let i = 0; i < n; i++) if (!seen[i] && (!use || use[i])) walk(i, seen, next, (v) => order.push(v));
  const back = new Uint8Array(n);
  let best: number[] = [];
  for (let k = order.length - 1; k >= 0; k--) {
    if (back[order[k]]) continue;
    const group: number[] = [];
    walk(order[k], back, before, (v) => group.push(v));
    if (group.length > best.length) best = group;
  }
  const out = new Uint8Array(n);
  for (const v of best) out[v] = 1;
  return out;
}

export interface Snap {
  edge: GEdge;
  /** 0..1 from edge.a to edge.b */
  t: number;
  x: number;
  z: number;
  d: number;
}

/** Nearest usable edge to a point, for one way of travelling. */
export function snapToGraph(g: NavGraph, p: Vec2, mode: TravelMode, maxM = 150, accept: (e: GEdge) => boolean = () => true): Snap | null {
  let best: Snap | null = null;
  for (let r = Math.min(12, maxM); ; r *= 2) {
    for (const e of g.index.near(p, r)) {
      if (!usable(e, mode) || !accept(e)) continue;
      const main = g.main[mode];
      if (!main[e.a] || !main[e.b]) continue;
      const h = closestOnSegment(p, g.nodes[e.a], g.nodes[e.b]);
      // Prefer real pavements over a road's centre line when both are close.
      const bias = mode === "foot" && (e.kind === "road" || e.kind === "service") ? 3 : 0;
      if (!best || h.d + bias < best.d) best = { edge: e, t: h.t, x: h.x, z: h.z, d: h.d + bias };
    }
    if (r >= maxM || (best && best.d <= r)) break;
  }
  return best && best.d <= maxM ? best : null;
}

export function usable(e: GEdge, mode: TravelMode): boolean {
  if (mode === "foot") return e.foot && !e.underground;
  if (mode === "bike") return e.bike && !e.underground;
  return e.car && !e.underground;
}

/** A road without a footway. Nobody goes for a walk there, but whoever gets off there walks along its edge to the next one. */
export const alongRoad = (e: GEdge) => !e.foot && (e.car || e.bike) && !e.underground && !e.throughHouse;

// ---------------------------------------------------------------- heights

export interface HeightHints {
  /** Height of a bridge here, if somebody has measured it. */
  deck?: (p: Vec2) => number | null;
  /** How firmly streets hold on to the ground data, 1 for ordinary data. */
  trust?: number;
  iterations?: number;
}

/**
 * Give every node a believable height.
 *
 * Ground data alone makes streets ripple, and it knows nothing about bridges or
 * stairs. So this solves for the smoothest profile that still respects what we
 * know: streets stay near the ground and change slope gently, stairs take the
 * climb their step count says, and bridges ignore the river underneath.
 */
export const solveHeights = (g: NavGraph, ground: (p: Vec2) => number, hints?: HeightHints): void => finish(heightSteps(g, ground, hints));

export function* heightSteps(g: NavGraph, ground: (p: Vec2) => number, { deck = () => null, trust = 1, iterations = 260 }: HeightHints = {}): Steps<void> {
  const n = g.nodes.length;
  const y0 = new Float64Array(n);
  const y = new Float64Array(n);
  const pull = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    y0[i] = y[i] = ground(g.nodes[i]);
    pull[i] = trust;
    if (i % 200 === 0) yield;
  }
  for (const i of landings(g)) pull[i] = Math.min(trust, 0.6);

  // Ground data has no bridges in it: under a deck it reports the river, and at
  // the ends the bank or the road below. Those nodes take their height from the
  // streets they connect to, not from what is underneath.
  const onBridge = new Uint8Array(n);
  const offBridge = new Uint8Array(n);
  for (const e of g.edges) {
    const flag = e.bridge ? onBridge : offBridge;
    flag[e.a] = 1;
    flag[e.b] = 1;
  }
  /** A bridge is stiff, but where it was measured the measurement knows its shape better. */
  const MEASURED_DECK = 45;
  const measured = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    if (!onBridge[i]) continue;
    const y1 = deck(g.nodes[i]);
    if (y1 === null) {
      pull[i] = offBridge[i] ? 0.02 : 0;
      continue;
    }
    // Where a bridge stands on the street, both have a say. Stairs can also join it high above the bank.
    const standing = offBridge[i] && Math.abs(y1 - y0[i]) < 1.5;
    y0[i] = y[i] = y1;
    pull[i] = standing ? 1.5 : MEASURED_DECK;
    measured[i] = 1;
    if (standing) continue;
    // The landing between those stairs and the bridge hangs in the air with it.
    const landing: Array<[node: number, m: number]> = [[i, 0]];
    for (const [at, m] of landing)
      for (const id of g.nodes[at].edges) {
        const e = g.edges[id];
        const o = e.a === at ? e.b : e.a;
        if (e.bridge || e.kind === "steps" || m + e.len > 12 || onBridge[o] || pull[o] === MEASURED_DECK || y1 - y0[o] < 1.5) continue;
        y0[o] = y[o] = y1;
        pull[o] = MEASURED_DECK;
        landing.push([o, m + e.len]);
      }
  }

  const RISER = 0.165;
  const target = new Map<number, number>();
  for (const e of g.edges) {
    if (e.kind !== "steps" || !e.way) continue;
    const dem = y0[e.b] - y0[e.a];
    const sign = e.way.incline !== 0 ? e.way.incline : Math.sign(dem) || 1;
    if (e.steps > 0) target.set(e.id, sign * e.steps * RISER);
  }

  // Flat neighbour lists: the solver visits every link hundreds of times, so
  // the lookups are done once up front instead of inside the loop.
  const first = new Int32Array(n + 1);
  for (let i = 0; i < n; i++) first[i + 1] = first[i] + g.nodes[i].edges.length;
  const other = new Int32Array(first[n]);
  const weight = new Float64Array(first[n]);
  const offset = new Float64Array(first[n]); // height we expect to gain coming from the neighbour
  const totalWeight = new Float64Array(n);
  const surface = g.nodes.map((v) => v.edges.some((id) => !g.edges[id].underground));
  for (let i = 0; i < n; i++) {
    let k = first[i];
    totalWeight[i] = pull[i] * 0.35;
    for (const id of g.nodes[i].edges) {
      const e = g.edges[id];
      const t = target.get(id);
      other[k] = e.a === i ? e.b : e.a;
      if (t !== undefined) {
        weight[k] = 0.8 / trust; // counted steps are a good guess, measured ground is better
        offset[k] = e.a === i ? -t : t;
      } else if (e.underground && surface[i]) {
        // A tunnel starts at the street; it does not drag the street down with it.
        weight[k] = 0;
      } else {
        const stiffness = e.kind === "steps" ? 0.15 : e.bridge ? 6 : e.kind === "area" ? 0.4 : 1;
        weight[k] = (stiffness * 6) / clamp(e.len, 1, 60);
      }
      totalWeight[i] += weight[k++];
    }
  }
  const pinned = new Uint8Array(n);
  const relax = (i: number) => {
    if (pinned[i] || totalWeight[i] <= 0) return;
    let sum = pull[i] * 0.35 * y0[i];
    for (let k = first[i]; k < first[i + 1]; k++) sum += weight[k] * (y[other[k]] + offset[k]);
    y[i] = sum / totalWeight[i];
  };
  const settle = function* (rounds: number): Steps<void> {
    for (let it = 0; it < rounds; it++) {
      if (it % 8 === 0) yield;
      if (it % 2 === 0) for (let i = 0; i < n; i++) relax(i);
      else for (let i = n - 1; i >= 0; i--) relax(i);
    }
  };
  yield* settle(iterations);
  // Bridges get their final shape first, then everything attached to them
  // (stairs down to the bank, ramps) settles against it.
  archBridges(g, y, pinned, measured);
  yield* settle(iterations >> 1);
  yield;
  limitSlopes(g, y, pinned);
  for (let i = 0; i < n; i++) g.nodes[i].y = y[i];
  // Fewer steps on the map than the climb needs: somebody counted one flight of two.
  for (const e of g.edges) {
    const climb = Math.abs(y[e.b] - y[e.a]);
    if (e.kind === "steps" && e.steps > 0 && climb / e.steps > 0.21) e.steps = climb / RISER;
  }
}

/**
 * Points between two flights of stairs, alone or with a few metres of paving.
 * They can be masonry high above anything a survey would call ground.
 */
function landings(g: NavGraph): number[] {
  const out: number[] = [];
  const seen = new Uint8Array(g.nodes.length);
  for (const start of g.nodes) {
    if (seen[start.id] || !start.edges.some((id) => g.edges[id].kind === "steps")) continue;
    const patch = [start.id];
    seen[start.id] = 1;
    let paving = 0;
    let flights = 0;
    for (const at of patch) {
      for (const id of g.nodes[at].edges) {
        const e = g.edges[id];
        if (e.kind === "steps") {
          flights++;
          continue;
        }
        paving += e.len / 2; // seen from both ends
        const o = e.a === at ? e.b : e.a;
        if (seen[o]) continue;
        seen[o] = 1;
        patch.push(o);
      }
      if (paving > 12) break;
    }
    if (paving <= 12 && flights > 1) out.push(...patch);
  }
  return out;
}

/** Steepest slope each kind of way really has. Beyond that it is a data error, or stairs nobody mapped. */
const MAX_GRADE: Record<WayKind, number> = {
  sidewalk: 0.16,
  footway: 0.27,
  crossing: 0.1,
  steps: 1.1,
  pedestrian: 0.18,
  path: 0.4,
  living: 0.18,
  road: 0.16,
  service: 0.22,
  cycleway: 0.16,
  area: 0.14,
  elevator: 9,
};

/** Nudge both ends of every too-steep edge together until the whole network is walkable. */
function limitSlopes(g: NavGraph, y: Float64Array, pinned: Uint8Array) {
  const steep = g.edges.filter((e) => Math.abs(y[e.b] - y[e.a]) > MAX_GRADE[e.kind] * e.len);
  if (!steep.length) return;
  // Fixing one edge can overload its neighbours, so work on everything nearby.
  const near = new Set<number>();
  let ring = new Set<number>(steep.flatMap((e) => [e.a, e.b]));
  for (let hop = 0; hop < 12; hop++) {
    const next = new Set<number>();
    for (const v of ring) for (const id of g.nodes[v].edges) {
      if (near.has(id)) continue;
      near.add(id);
      next.add(g.edges[id].a).add(g.edges[id].b);
    }
    ring = next;
  }
  const work = [...near].filter((id) => !(pinned[g.edges[id].a] && pinned[g.edges[id].b]));
  const ea = Int32Array.from(work, (id) => g.edges[id].a);
  const eb = Int32Array.from(work, (id) => g.edges[id].b);
  const max = Float64Array.from(work, (id) => MAX_GRADE[g.edges[id].kind] * g.edges[id].len);
  for (let it = 0; it < 400; it++) {
    let worst = 0;
    for (let k = 0; k < work.length; k++) {
      const a = ea[k];
      const b = eb[k];
      const d = y[b] - y[a];
      const over = Math.abs(d) - max[k];
      if (over <= 0) continue;
      if (over > worst) worst = over;
      const fix = d > 0 ? over : -over;
      if (pinned[a]) y[b] -= fix;
      else if (pinned[b]) y[a] += fix;
      else {
        y[a] += fix / 2;
        y[b] -= fix / 2;
      }
    }
    if (worst < 0.02) break;
  }
}

/** Old stone bridges rise toward the middle; a straight line between the banks would sink into the arches. */
function archBridges(g: NavGraph, y: Float64Array, pinned: Uint8Array, measured: Uint8Array) {
  const seen = new Set<number>();
  for (const start of g.edges) {
    if (!start.bridge || seen.has(start.id) || !start.foot) continue;
    const members: GEdge[] = [];
    const stack = [start];
    seen.add(start.id);
    while (stack.length) {
      const e = stack.pop()!;
      members.push(e);
      for (const v of [e.a, e.b]) for (const id of g.nodes[v].edges) {
        const o = g.edges[id];
        if (o.bridge && !seen.has(id)) {
          seen.add(id);
          stack.push(o);
        }
      }
    }
    const ids = new Set<number>();
    for (const e of members) ids.add(e.a).add(e.b);
    if ([...ids].filter((v) => measured[v]).length * 2 >= ids.size) {
      for (const v of ids) pinned[v] = 1; // no need to guess its shape
      continue;
    }
    const ends = [...ids].filter((v) => g.nodes[v].edges.some((id) => !g.edges[id].bridge));
    if (ends.length < 2) continue;
    let a = ends[0];
    let b = ends[1];
    let span = 0;
    for (const p of ends) for (const q of ends) {
      const d = dist2(g.nodes[p], g.nodes[q]);
      if (d > span) {
        span = d;
        a = p;
        b = q;
      }
    }
    const structure = members.find((e) => e.way?.tags["bridge:structure"])?.way?.tags["bridge:structure"];
    const camber = clamp(span * (structure === "arch" ? 0.012 : 0.006), 0, 6.5);
    if (camber < 0.4) continue;
    const A = g.nodes[a];
    const B = g.nodes[b];
    for (const v of ids) {
      const h = closestOnSegment(g.nodes[v], A, B);
      if (h.t <= 0.001 || h.t >= 0.999) continue; // the ends stay on the bank
      y[v] = lerp(y[a], y[b], h.t) + camber * Math.sin(Math.PI * h.t) ** 0.8;
      pinned[v] = 1;
    }
  }
}

