/**
 * From "take these streets" to the line a person would really walk.
 *
 * A map route is a zig-zag along centre lines. People keep to one side of a
 * road, cut corners a little, stay in the middle of an archway and line
 * themselves up with stairs. The result is a path addressed by distance, which
 * makes the illegal states impossible: the traveller only ever has a distance
 * along the path and a small sideways offset that was checked for walls, so it
 * cannot be inside a house, in the river or in mid-air.
 */
import { bboxOf, clamp, closestOnSegment, dist2, forward, headingOf, lerp, Path, pointInPolygon, rightOf, segmentsCross, type Vec2, type Vec3 } from "./geo.js";
import { drivable } from "./cornering.js";
import { besideOther, insideBuilding, type GEdge, type GNode, type NavGraph } from "./navgraph.js";
import { paved } from "./kerbs.js";
import type { CrossingType, WayKind } from "./osm.js";
import { crossingKey, type Route, type RouteStep } from "./planner.js";
import { carriesOn, chooseSides, sideOf, tracksBeside, type Track, type Wishes } from "./sides.js";
import { heightOn, isInsideHouse, sideRoom, toWall, wallBetween, type World } from "./world.js";

export interface PathSegment {
  s0: number;
  s1: number;
  kind: WayKind;
  edges: GEdge[];
  name?: string;
  surface: string;
  width: number;
  bridge: boolean;
  passage: boolean;
  y0: number;
  y1: number;
  /** Real stair count for a flight, so feet can land on real treads. */
  treads: number;
  crossing?: { type: CrossingType; key: string };
}

export interface MovePath {
  mode: Route["mode"];
  path: Path;
  segments: PathSegment[];
  route: Route;
  /** Room to the right (+) and left (-) of the path, filled in as the traveller gets there. */
  room(world: World, s: number, toTheKerb?: boolean): { left: number; right: number };
  segmentAt(s: number): PathSegment;
}

interface Raw extends Vec3 {
  edge: GEdge;
  from: number;
}

const KEEP_IN_LINE = new Set<WayKind>(["steps", "crossing", "elevator"]);

/** How far from the centre line people walk on this kind of way (positive = right). */
function sideOffset(e: GEdge, forwards: boolean): { preferred: number[]; width: number } {
  // An archway is narrower than the street that leads through it.
  if (e.passage || e.throughHouse) return { preferred: [0], width: 1.2 };
  const half = e.width / 2;
  if (measured(e)) return { preferred: tracksBeside(e, forwards, e.len).map((l) => l.off), width: 1.8 };
  if (e.kind === "road") {
    const sw = e.way?.sidewalk ?? "none";
    if (sw !== "none") {
      // `sidewalk` is given relative to the way's own direction.
      const right = forwards ? 1 : -1;
      const sides = sw === "both" ? [1, -1] : [sw === "right" ? right : -right];
      return { preferred: sides.map((s) => s * (half + 0.9)), width: 1.8 };
    }
    // No pavement: walk on the edge facing traffic.
    return { preferred: [-(half - 0.6), half - 0.6], width: 1.2 };
  }
  if (e.kind === "living" || e.kind === "service") return { preferred: [Math.min(1.4, half - 0.7), -Math.min(1.4, half - 0.7)], width: Math.min(3, e.width) };
  if (e.kind === "pedestrian") return { preferred: [Math.min(0.9, half * 0.25)], width: Math.min(5, e.width) };
  if (e.kind === "sidewalk" || e.kind === "footway") return { preferred: [Math.min(0.3, half * 0.3)], width: e.width };
  return { preferred: [0], width: e.width };
}

/** A street whose kerbs are known. In a lane without any pavement people walk where they like. */
const measured = (e: GEdge) => e.beside !== undefined && !e.passage && !e.throughHouse && (e.kind === "road" || e.beside.some(paved));

/** How high he stands beside a street: on the ground that is drawn there. A bridge carries its pavements with it. */
const footing = (w: World, e: GEdge, t: number, p: Vec2): number => (measured(e) && !e.bridge ? w.paved.at(p) : heightOn(w, e, t));

/** That far beside the middle of the way, or only as far as the walls allow. */
function besideMiddle(w: World, e: GEdge, middle: Vec2, heading: number, off: number, forwards = true): number {
  if (off === 0 || e.passage || e.bridge) return off;
  const side = off > 0 ? 1 : -1;
  const most = Math.abs(off) + 0.45;
  const r = rightOf(heading);
  // Between the road and its pavement there may be a railing. He does not climb over it, he comes along behind it.
  const room = paved(sideOf(e, forwards, side)) ? toWall(w, middle, { x: r.x * side, z: r.z * side }, most) : sideRoom(w, middle, heading, side, most, false);
  return Math.sign(off) * Math.min(Math.abs(off), Math.max(0, room - 0.45));
}

/** Where somebody stands on this way: on the pavement or at the edge of the road, on the side of `near`, and not in the middle of a junction. */
export function standingSpot(w: World, edge: GEdge, near: Vec2): Vec3 {
  const a = w.graph.nodes[edge.a];
  const b = w.graph.nodes[edge.b];
  const heading = headingOf(b.x - a.x, b.z - a.z);
  const r = rightOf(heading);
  const corner = (n: GNode) => (edge.kind === "road" && n.edges.length > 2 ? Math.min(0.5, 6 / edge.len) : 0);
  const t = clamp(closestOnSegment(near, a, b).t, corner(a), 1 - corner(b));
  const middle = { x: lerp(a.x, b.x, t), z: lerp(a.z, b.z, t) };
  const side = Math.sign((near.x - middle.x) * r.x + (near.z - middle.z) * r.z);
  const { preferred } = sideOffset(edge, true);
  const off = besideMiddle(w, edge, middle, heading, preferred.find((p) => Math.sign(p) === side) ?? preferred[0]);
  const p = { x: middle.x + r.x * off, z: middle.z + r.z * off };
  return { ...p, y: footing(w, edge, t, p) };
}

/**
 * Is that spot a good one? A path on the map may lead across a road, or through a wall or a tree.
 * He stands on none of these, nor on a road that has a pavement beside it. At the edge of a lane is
 * fine, however narrow its houses make it.
 */
export function standsWell(w: World, e: GEdge, near: Vec2): boolean {
  if (e.passage || e.throughHouse || e.kind === "crossing" || (e.kind === "road" && e.way?.sidewalkSeparate)) return false;
  const { nodes, index } = w.graph;
  const p = standingSpot(w, e, near);
  const fromMiddle = (q: GEdge) => closestOnSegment(p, nodes[q.a], nodes[q.b]).d;
  const lane = e.kind === "road" ? fromMiddle(e) - 0.3 : Infinity;
  const onRoad = (q: GEdge) => q.kind === "road" && !q.passage && !q.bridge && !q.underground && fromMiddle(q) < Math.min(q.width / 2 - 0.7, lane);
  return !isInsideHouse(w, p) && !w.solid.query(bboxOf([p], 1.5)).some((f) => dist2(f, p) < f.r + 0.3) && !index.near(p, 8).some(onRoad);
}

/** Lay out the route's points, shifted to the side people use. */
function layout(w: World, g: NavGraph, steps: RouteStep[], stands?: Vec2): Raw[] {
  const pts: Raw[] = [];
  let side = 0;
  let sideKind: WayKind | null = null;
  for (const st of steps) {
    const a = g.nodes[st.from];
    const b = g.nodes[st.to];
    const h = headingOf(b.x - a.x, b.z - a.z);
    const r = rightOf(h);
    const { preferred } = sideOffset(st.edge, st.edge.a === st.from);
    const len = st.edge.len * (st.t1 - st.t0);
    const n = Math.max(1, Math.round(len / 1.1));
    // Stay on the side already chosen while the road continues.
    let choice = preferred[0];
    // He begins on the side he stands on.
    const own = stands && st === steps[0] ? (stands.x - a.x) * r.x + (stands.z - a.z) * r.z : 0;
    if (Math.abs(own) > 0.5) choice = preferred.find((p) => Math.sign(p) === Math.sign(own)) ?? choice;
    if (preferred.length > 1 && sideKind === st.edge.kind && side !== 0) choice = preferred.find((p) => Math.sign(p) === Math.sign(side)) ?? choice;
    if (preferred.length > 1) {
      const probe = (off: number) => {
        let bad = 0;
        for (const t of [0.2, 0.5, 0.8]) {
          const p = { x: lerp(a.x, b.x, t) + r.x * off, z: lerp(a.z, b.z, t) + r.z * off };
          if (isInsideHouse(w, p)) bad++;
        }
        return bad;
      };
      const other = preferred.find((p) => p !== choice);
      if (other !== undefined && probe(choice) > probe(other)) choice = other;
    }
    side = choice;
    sideKind = st.edge.kind;
    for (let i = 0; i <= n; i++) {
      const t = lerp(st.t0, st.t1, i / n);
      const c = { x: lerp(a.x, b.x, t), z: lerp(a.z, b.z, t) };
      const off = besideMiddle(w, st.edge, c, h, choice);
      const p: Raw = { x: c.x + r.x * off, z: c.z + r.z * off, y: heightOn(w, st.edge, st.from === st.edge.a ? t : 1 - t), edge: st.edge, from: st.from };
      const last = pts[pts.length - 1];
      if (last && dist2(last, p) < 0.25) {
        // The next street, or the first stair, begins right here and not a step later.
        if (i === 0) Object.assign(last, { edge: p.edge, from: p.from });
        continue;
      }
      pts.push(p);
    }
  }
  return pts;
}

/** So far on he looks for the spot where two pavements meet. */
const CORNER_M = 16;
/** A pavement that stops goes on after so many metres, or not at all. */
const GAP_M = 15;
/** Nobody walks back along his own way for longer than this because of a mistake on the map. */
const RETURN_M = 160;

/**
 * A way through streets whose pavements are known: along them, round the corners from one
 * to the next, and straight across the road where he has to.
 */
function alongPavements(w: World, g: NavGraph, steps: RouteStep[], wishes: Wishes): Raw[] {
  const inHouses = (st: RouteStep, off: number) => {
    const [a, b] = [g.nodes[st.from], g.nodes[st.to]];
    const r = rightOf(headingOf(b.x - a.x, b.z - a.z));
    return [0.2, 0.5, 0.8].filter((t) => isInsideHouse(w, { x: lerp(a.x, b.x, t) + r.x * off, z: lerp(a.z, b.z, t) + r.z * off })).length;
  };
  const tracks = steps.map((st): Track[] => {
    const forwards = st.edge.a === st.from;
    const len = st.edge.len * (st.t1 - st.t0);
    const all = measured(st.edge) ? tracksBeside(st.edge, forwards, len) : sideOffset(st.edge, forwards).preferred.map((off, i) => ({ off, cost: i * 0.05 * len }));
    return all.length > 1 ? all.map((l) => ({ ...l, cost: l.cost + len * inHouses(st, l.off) })) : all;
  });
  const offs = chooseSides(g, steps, tracks, wishes);
  /** The pavement goes on from step k - 1 to step k. */
  const goesOn = (k: number) => k > 0 && k < steps.length && offs[k] * offs[k - 1] > 0 && carriesOn(g, steps[k - 1], steps[k]);
  const onPavement = (k: number) => paved(sideOf(steps[k].edge, steps[k].edge.a === steps[k].from, offs[k] > 0 ? 1 : -1));
  // Where a drive cuts through the pavement he walks straight on.
  for (let k = 1, j = 1; k < steps.length; k = j + 1) {
    let metres = 0;
    for (j = k; goesOn(j) && !onPavement(j); j++) metres += steps[j].edge.len;
    if (j === k || !onPavement(k - 1) || !goesOn(j) || metres > GAP_M) continue;
    for (let i = k; i < j; i++) offs[i] = lerp(offs[k - 1], offs[j], (i - k + 1) / (j - k + 1));
  }
  const line: Raw[] = [];
  const corners: number[] = [];
  steps.forEach((st, k) => {
    const [a, b] = [g.nodes[st.from], g.nodes[st.to]];
    const h = headingOf(b.x - a.x, b.z - a.z);
    const r = rightOf(h);
    const [first, last] = [goesOn(k) ? (offs[k - 1] + offs[k]) / 2 : offs[k], goesOn(k + 1) ? (offs[k] + offs[k + 1]) / 2 : offs[k]];
    const n = Math.max(1, Math.round((st.edge.len * (st.t1 - st.t0)) / 1.1));
    if (k && !goesOn(k) && Math.max(Math.abs(offs[k - 1]), Math.abs(offs[k])) > 0.5) corners.push(line.length);
    for (let i = 0; i <= n; i++) {
      const t = lerp(st.t0, st.t1, i / n);
      const c = { x: lerp(a.x, b.x, t), z: lerp(a.z, b.z, t) };
      const off = besideMiddle(w, st.edge, c, h, i * 2 < n ? lerp(first, offs[k], (i * 2) / n) : lerp(offs[k], last, (i * 2) / n - 1), st.edge.a === st.from);
      const p = { x: c.x + r.x * off, z: c.z + r.z * off };
      line.push({ ...p, y: footing(w, st.edge, st.from === st.edge.a ? t : 1 - t, p), edge: st.edge, from: st.from });
    }
  });
  const out: Raw[] = [];
  let next = 0;
  for (const c of corners) {
    // The corner before this one may have cut it off already.
    if (c < next) continue;
    out.push(...line.slice(next, c));
    next = c;
    const met = meetAt(w, out, line.slice(c, c + CORNER_M * 3));
    if (!met) continue;
    out.length = met.keep;
    out.push(met.at);
    next += met.skip;
  }
  out.push(...line.slice(next));
  return cutSharp(w, withoutReturns(w, out.filter((p, i) => i === 0 || dist2(p, out[i - 1]) > 0.2)));
}

/** Nobody walks into the point of a sharp corner and out again: a few steps before it he goes straight across to the other side. */
function cutSharp(w: World, pts: Raw[]): Raw[] {
  const CUT_M = 4;
  const street = (p: Raw) => p.edge.kind === "crossing" || measured(p.edge);
  const out: Raw[] = [];
  for (let i = 0; i < pts.length; i++) {
    out.push(pts[i]);
    if (i + 1 >= pts.length || !street(pts[i])) continue;
    /** The point a few metres on from here, or back from here. */
    const off = (line: readonly Raw[], k: number, by: 1 | -1) => {
      for (let s = 0; line[k + by] && s < CUT_M && !KEEP_IN_LINE.has(line[k + by].edge.kind) && !inArch(line[k + by].edge); k += by) s += dist2(line[k], line[k + by]);
      return k;
    };
    const [from, to] = [off(out, out.length - 1, -1), off(pts, i, 1)];
    const [a, p, b] = [out[from], pts[i], pts[to]];
    const [da, db] = [dist2(a, p), dist2(p, b)];
    if (da < 1 || db < 1) continue;
    const ahead = ((p.x - a.x) * (b.x - p.x) + (p.z - a.z) * (b.z - p.z)) / (da * db);
    if (ahead > -0.17 || touchesHouse(w, a, b) || wallBetween(w, a, b)) continue;
    out.length = from + 1;
    i = to - 1;
  }
  return out;
}

/**
 * Two streets can share a pavement, and the map does not know it: it sends him on to the corner
 * and back again. Once he is where he has been a moment ago, he can leave out all there was in between.
 */
function withoutReturns(w: World, pts: Raw[]): Raw[] {
  const SAME_M = 2.3;
  const key = (x: number, z: number) => Math.round(x / SAME_M) * 100_003 + Math.round(z / SAME_M);
  const been = new Map<number, number[]>();
  const out: Raw[] = [];
  /** How far along the whole line each kept point was. */
  const at: number[] = [];
  let s = 0;
  pts.forEach((p, i) => {
    if (i) s += dist2(pts[i - 1], p);
    let back = -1;
    for (let dx = -1; dx <= 1; dx++)
      for (let dz = -1; dz <= 1; dz++)
        for (const k of been.get(key(p.x + dx * SAME_M, p.z + dz * SAME_M)) ?? []) {
          const q = out[k];
          if (k >= out.length || (back >= 0 && k >= back) || s - at[k] < 4 * SAME_M || s - at[k] > RETURN_M) continue;
          if (dist2(p, q) < SAME_M && Math.abs(p.y - q.y) < 0.35 && !wallBetween(w, p, q) && !touchesHouse(w, p, q)) back = k;
        }
    if (back >= 0) out.length = at.length = back + 1;
    const cell = key(p.x, p.z);
    const list = been.get(cell);
    if (list) list.push(out.length);
    else been.set(cell, [out.length]);
    out.push(p);
    at.push(s);
  });
  return out;
}

/**
 * Where two lines meet, or would meet if both went on: the first may end too far on, and
 * the second begin too late. Keeps so many points of the first, and skips so many of the second.
 */
function meetAt(w: World, before: readonly Raw[], after: readonly Raw[]): { at: Raw; keep: number; skip: number } | null {
  /** A line from the corner outwards, and how far each point is from there. It begins with what lies beyond its end. */
  const reach = (line: readonly Raw[]) => {
    const [end, back] = line;
    const d = back ? dist2(back, end) : 0;
    const out = d > 0.01 ? [{ p: { x: end.x + ((end.x - back.x) / d) * CORNER_M, z: end.z + ((end.z - back.z) / d) * CORNER_M }, s: -CORNER_M, i: -1 }] : [];
    for (let i = 0, s = 0; i < line.length && s < CORNER_M * 1.5; i++) {
      if (i) s += dist2(line[i - 1], line[i]);
      out.push({ p: line[i], s, i });
    }
    return out;
  };
  const a = reach(before.slice(-CORNER_M * 3).reverse());
  const b = reach(after);
  let best: { x: Vec2; keep: number; skip: number } | null = null;
  const gap = dist2(before[before.length - 1], after[0]);
  // Two lines that nearly touch already do not meet anywhere else.
  let least = 2 + 2 * gap;
  for (let i = 1; i < a.length; i++)
    for (let j = 1; j < b.length; j++) {
      if (!segmentsCross(a[i - 1].p, a[i].p, b[j - 1].p, b[j].p)) continue;
      const x = meeting(a[i - 1].p, a[i].p, b[j - 1].p, b[j].p);
      const far = Math.abs(a[i].s - dist2(x, a[i].p)) + Math.abs(b[j].s - dist2(x, b[j].p));
      if (far < least) [least, best] = [far, { x, keep: before.length - a[i].i, skip: b[j].i }];
    }
  if (!best || isInsideHouse(w, best.x)) {
    // One of them turns away before it gets there, or there is a house. Then straight over where that saves a detour, which is never across a corner.
    let most = 1;
    let cut: { keep: number; skip: number } | null = null;
    for (const p of a)
      for (const q of b) {
        const saves = p.s + q.s + gap - 1.6 * dist2(p.p, q.p);
        if (p.i < 0 || q.i < 0 || saves <= most || touchesHouse(w, p.p, q.p)) continue;
        [most, cut] = [saves, { keep: before.length - p.i, skip: q.i }];
      }
    return cut && { at: after[cut.skip], keep: cut.keep, skip: cut.skip + 1 };
  }
  const next = after[0];
  const y = next.edge.bridge || before[before.length - 1].edge.bridge ? next.y : w.paved.at(best.x);
  return { at: { ...next, ...best.x, y }, keep: best.keep, skip: best.skip };
}

/** Round the corners off, but never through a wall and never off the stairs. */
function relax(w: World, pts: Raw[], passes: number, maxShift: number): Raw[] {
  const orig = pts;
  let cur = pts.map((p) => ({ ...p }));
  for (let k = 0; k < passes; k++) {
    const next = cur.map((p) => ({ ...p }));
    for (let i = 1; i + 1 < cur.length; i++) {
      const stiff = KEEP_IN_LINE.has(cur[i].edge.kind) || cur[i].edge.passage ? 0.35 : 1;
      const p = {
        x: lerp(cur[i].x, (cur[i - 1].x + cur[i + 1].x) / 2, 0.5 * stiff),
        z: lerp(cur[i].z, (cur[i - 1].z + cur[i + 1].z) / 2, 0.5 * stiff),
      };
      const limit = maxShift * stiff;
      const d = dist2(p, orig[i]);
      if (d > limit) {
        p.x = orig[i].x + ((p.x - orig[i].x) * limit) / d;
        p.z = orig[i].z + ((p.z - orig[i].z) * limit) / d;
      }
      next[i].x = p.x;
      next[i].z = p.z;
    }
    cur = next;
  }
  return clearOfHouses(w, cur);
}

/** How far from the middle of an archway there is still room for somebody who goes through it. */
const halfOpen = (e: GEdge) => Math.max(0.6, Math.min(e.width, 3) / 2 - 0.5);

/** Slide any point that ended up in a house sideways to the nearest free spot. */
function clearOfHouses(w: World, pts: Raw[]): Raw[] {
  const { nodes } = w.graph;
  const free = (p: Vec2) => !isInsideHouse(w, p);
  const out = pts.map((p) => ({ ...p }));
  const legal = new Set(out.filter((p) => inArch(p.edge)));
  for (let i = 0; i < out.length; i++) {
    if (legal.has(out[i]) || free(out[i])) continue;
    // At an archway on the way the free spot is in its opening, not in front of the house beside it.
    const arch = [1, -1, 2, -2, 3, -3, 4, -4, 5, -5].map((k) => out[i + k]).find((p) => p && inArch(p.edge) && dist2(p, out[i]) < 3.5)?.edge;
    if (arch) {
      const from = nodes[arch.a];
      const side = rightOf(headingOf(nodes[arch.b].x - from.x, nodes[arch.b].z - from.z));
      const off = (out[i].x - from.x) * side.x + (out[i].z - from.z) * side.z;
      if (Math.abs(off) < 2.5) {
        const over = off - clamp(off, -halfOpen(arch), halfOpen(arch));
        out[i].x -= side.x * over;
        out[i].z -= side.z * over;
        legal.add(out[i]);
        continue;
      }
    }
    const a = out[Math.max(0, i - 1)];
    const b = out[Math.min(out.length - 1, i + 1)];
    const r = rightOf(headingOf(b.x - a.x, b.z - a.z));
    for (let d = 0.2; d <= 2.6; d += 0.2) {
      const side = [d, -d].find((k) => free({ x: out[i].x + r.x * k, z: out[i].z + r.z * k }));
      if (side === undefined) continue;
      const k = side + Math.sign(side) * 0.3; // shoulder room
      out[i].x += r.x * k;
      out[i].z += r.z * k;
      break;
    }
  }
  // Two free points can still have a house corner between them: walk each piece
  // in small steps and bend it around whatever it touches.
  const joined: Raw[] = [];
  for (const p of out) {
    const prev = joined[joined.length - 1];
    if (prev && !legal.has(p) && !legal.has(prev) && touchesHouse(w, prev, p)) {
      const len = dist2(prev, p);
      const r = rightOf(headingOf(p.x - prev.x, p.z - prev.z));
      const n = Math.ceil(len / 0.25);
      for (let k = 1; k < n; k++) {
        const t = k / n;
        const mid: Raw = { ...p, x: lerp(prev.x, p.x, t), z: lerp(prev.z, p.z, t), y: lerp(prev.y, p.y, t) };
        if (free(mid)) continue;
        for (let d = 0.2; d <= 1.8; d += 0.2) {
          const side = [d, -d].find((q) => free({ x: mid.x + r.x * q, z: mid.z + r.z * q }));
          if (side === undefined) continue;
          const q = side + Math.sign(side) * 0.25;
          joined.push({ ...mid, x: mid.x + r.x * q, z: mid.z + r.z * q });
          break;
        }
        break;
      }
    }
    joined.push(p);
  }
  return joined;
}

/** Half a body and a little air. */
const SHOULDER = 0.38;

/** Between s0 and s1 the line moves over by `push`; before and after it swings out and back. */
interface Bend {
  s0: number;
  s1: number;
  reach: number;
  push: number;
}

/** The smallest move to one side that clears everything standing on this bit of the line. */
function bendRound(w: World, path: Path, s0: number, s1: number): Bend {
  const things: Array<{ s: number; side: number; clear: number }> = [];
  const pts = [path.at(s0), path.at((s0 + s1) / 2), path.at(s1)];
  for (const f of w.solid.query(bboxOf(pts, 3.5))) {
    const on = path.project(f, s0 - 1.2, s1 + 1.2);
    const p = path.at(on.s);
    const r = rightOf(p.heading);
    const clear = f.r + SHOULDER;
    if (on.d > 3.4 || dist2(p, f) - Math.abs((f.x - p.x) * r.x + (f.z - p.z) * r.z) > clear) continue;
    things.push({ s: on.s, side: (f.x - p.x) * r.x + (f.z - p.z) * r.z, clear });
  }
  const free = (push: number) => things.every((k) => Math.abs(push - k.side) >= k.clear - 0.02);
  const open = (push: number) =>
    pts.every((p) => {
      const r = rightOf(p.heading);
      const k = push + Math.sign(push) * 0.28;
      return !isInsideHouse(w, { x: p.x + r.x * k, z: p.z + r.z * k });
    });
  const ways = things.flatMap((k) => [k.side - k.clear, k.side + k.clear]).filter((x) => Math.abs(x) < 3 && free(x));
  ways.sort((a, b) => Math.abs(a) - Math.abs(b));
  const push = ways.find(open) ?? ways[0] ?? 0;
  return { s0, s1, reach: Math.min(3.4, 1.5 + Math.abs(push) * 1.1), push };
}

/**
 * Walk round lamps, trees, benches and statues. The line swings out a step or
 * two before the thing and comes back after it, the way people pass a lamp post
 * without thinking.
 */
function aroundFixtures(w: World, pts: Raw[]): Raw[] {
  let cur = pts;
  for (let pass = 0; pass < 5; pass++) {
    const path = new Path(cur);
    const hits: number[] = [];
    for (let i = 0; i + 1 < cur.length; i++) {
      if (cur[i + 1].edge.passage) continue;
      for (const f of w.solid.query(bboxOf([cur[i], cur[i + 1]], SHOULDER))) {
        const h = closestOnSegment(f, cur[i], cur[i + 1]);
        if (h.d < f.r + SHOULDER - 0.015) hits.push(path.cum[i] + h.t * (path.cum[i + 1] - path.cum[i]));
      }
    }
    if (!hits.length) break;
    // Two benches in a row are passed in one go, on the same side.
    hits.sort((a, b) => a - b);
    const groups: Array<[from: number, to: number]> = [];
    for (const s of hits) {
      const last = groups[groups.length - 1];
      if (last && s - last[1] < 2.4) last[1] = s;
      else groups.push([s, s]);
    }
    const bends = groups.map(([s0, s1]): Bend => bendRound(w, path, s0, s1));
    // Points close enough together to draw the swing, then the swing itself.
    const fine: Raw[] = [cur[0]];
    for (let i = 0; i + 1 < cur.length; i++) {
      const a = cur[i];
      const b = cur[i + 1];
      const s0 = path.cum[i];
      const s1 = path.cum[i + 1];
      const n = bends.some((k) => s1 > k.s0 - k.reach && s0 < k.s1 + k.reach) ? Math.ceil((s1 - s0) / 0.4) : 1;
      for (let k = 1; k <= n; k++) fine.push(k === n ? b : { x: lerp(a.x, b.x, k / n), y: lerp(a.y, b.y, k / n), z: lerp(a.z, b.z, k / n), edge: b.edge, from: b.from });
    }
    const line = new Path(fine);
    cur = fine.map((p, i) => {
      const s = line.cum[i];
      let most = 0;
      let least = 0;
      for (const k of bends) {
        const q = Math.max(0, k.s0 - s, s - k.s1) / k.reach;
        if (q >= 1) continue;
        const v = k.push * Math.cos((q * Math.PI) / 2) ** 2;
        most = Math.max(most, v);
        least = Math.min(least, v);
      }
      const shift = (most + least) * clamp(Math.min(s, line.length - s), 0, 1);
      if (Math.abs(shift) < 1e-4) return p;
      const r = rightOf(line.at(s).heading);
      const q = { ...p, x: p.x + r.x * shift, z: p.z + r.z * shift };
      return isInsideHouse(w, q) ? p : q;
    });
    cur = cutLoops(cur);
  }
  return cur;
}

/**
 * Round the inner side of a corner, one pavement ends where it meets the next,
 * not where the middles of the two streets meet. Laid out street by street the
 * line runs on past that spot and has to come back: cut that loop off.
 */
function cutLoops(pts: Raw[]): Raw[] {
  const REACH_M = 26;
  const out: Raw[] = [];
  for (const p of pts) {
    const a = out[out.length - 1];
    if (a) {
      let back = 0;
      for (let i = out.length - 2; i > 0 && back < REACH_M; i--) {
        const q = out[i];
        const o = out[i - 1];
        back += dist2(q, out[i + 1]);
        if (Math.abs(q.y - p.y) > 1.2 || q.edge.kind === "steps") break;
        if (Math.abs(q.x - p.x) > 3 || Math.abs(q.z - p.z) > 3 || !segmentsCross(o, q, a, p)) continue;
        out.length = i;
        const x = meeting(o, q, a, p);
        out.push({ ...q, x: x.x, z: x.z });
        break;
      }
    }
    out.push(p);
  }
  return out;
}

/** Points a hand's width apart only make the slope between them jumpy. */
const spaced = (pts: Raw[]): Raw[] => pts.filter((p, i) => i === 0 || i === pts.length - 1 || dist2(p, pts[i - 1]) > 0.1);

/** Where two crossing lines meet. */
function meeting(a: Vec2, b: Vec2, c: Vec2, d: Vec2): Vec2 {
  const den = (b.x - a.x) * (d.z - c.z) - (b.z - a.z) * (d.x - c.x);
  if (Math.abs(den) < 1e-9) return { x: b.x, z: b.z };
  const t = clamp(((c.x - a.x) * (d.z - c.z) - (c.z - a.z) * (d.x - c.x)) / den, 0, 1);
  return { x: lerp(a.x, b.x, t), z: lerp(a.z, b.z, t) };
}

/** Drop points where the line doubles back on itself, which offsets can cause at sharp corners. */
function unfold(pts: Raw[]): Raw[] {
  const out: Raw[] = [];
  for (const p of pts) {
    while (out.length >= 2) {
      const a = out[out.length - 2];
      const b = out[out.length - 1];
      const h1 = forward(headingOf(b.x - a.x, b.z - a.z));
      const h2 = forward(headingOf(p.x - b.x, p.z - b.z));
      if (h1.x * h2.x + h1.z * h2.z > -0.35 || dist2(a, p) > 2.4) break;
      out.pop();
    }
    if (!out.length || dist2(out[out.length - 1], p) > 0.12) out.push(p);
  }
  return out;
}

/** The nearest spot outside a house for a point inside it, a shoulder's width off the wall. */
function beside(w: World, p: Vec2): Vec2 | null {
  const house = insideBuilding(p, w.buildings);
  if (!house) return null;
  let best: { d: number; x: number; z: number } | null = null;
  for (const ring of [house.outer, ...house.holes])
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const h = closestOnSegment(p, ring[j], ring[i]);
      if (!best || h.d < best.d) best = h;
    }
  if (!best || best.d > 2.5) return null;
  // Exactly on the wall there is no direction to it: take the one across it.
  const k = 0.3 / Math.max(best.d, 1e-3);
  const q = { x: best.x + (best.x - p.x) * k, z: best.z + (best.z - p.z) * k };
  return isInsideHouse(w, q) ? null : q;
}

/** Does the straight line from a to b touch a house at all? */
function touchesHouse(w: World, a: Vec2, b: Vec2): boolean {
  return w.buildings.query(bboxOf([a, b])).some((h) => {
    if (!h.blocks || h.part) return false;
    for (const r of [h.outer, ...h.holes]) for (let i = 0, j = r.length - 1; i < r.length; j = i++) if (segmentsCross(a, b, r[j], r[i])) return true;
    return pointInPolygon(b, h);
  });
}

/** The last look along the finished line: wherever it still cuts a corner of a house, bend it round. */
function offTheWalls(w: World, pts: Raw[]): Raw[] {
  let cur = pts;
  const { nodes } = w.graph;
  // The mouth of an archway is as wide as the archway, not as wide as the front of the house.
  const legal = (p: Raw, near: Raw) => [p.edge, near.edge].some((e) => inArch(e) && closestOnSegment(p, nodes[e.a], nodes[e.b]).d < halfOpen(e) + 0.01);
  for (let pass = 0; pass < 4; pass++) {
    const out: Raw[] = [cur[0]];
    let bent = false;
    for (let i = 1; i < cur.length; i++) {
      const a = cur[i - 1];
      const b = cur[i];
      if ((inArch(a.edge) && inArch(b.edge)) || !touchesHouse(w, a, b)) {
        out.push(b);
        continue;
      }
      const n = Math.ceil(dist2(a, b) / 0.2);
      for (let k = 1; k <= n; k++) {
        const p: Raw = k === n ? b : { ...b, x: lerp(a.x, b.x, k / n), y: lerp(a.y, b.y, k / n), z: lerp(a.z, b.z, k / n) };
        const q = legal(p, a) ? null : beside(w, p);
        if (q) {
          out.push({ ...p, ...q });
          bent = true;
        } else if (k === n) out.push(p);
      }
    }
    if (!bent) break;
    cur = out.filter((p, i) => i === 0 || i === out.length - 1 || dist2(p, out[i - 1]) > 0.05);
  }
  return cur;
}

/**
 * `lead` is ground to cover before the route begins: the way back out of a dead end.
 * `aside` begins a ride in its lane, level with `from`: whoever rides comes over when there is room.
 * `past`: somebody waits there for him, so he had better come by on their side of the street.
 */
export function buildMovePath(w: World, route: Route, opts: { from?: Vec3; to?: Vec3; aside?: boolean; lead?: Array<Vec3 & { edge: GEdge }>; past?: Vec2 } = {}): MovePath {
  const g = w.graph;
  let raw: Raw[];
  if (route.mode === "foot") {
    const line = route.steps.some((st) => measured(st.edge)) ? alongPavements(w, g, route.steps, opts) : layout(w, g, route.steps, opts.from);
    raw = relax(w, unfold(cutLoops(line)), 9, 1.5);
    if (opts.from && !opts.lead) raw = cutIn(w, raw, opts.from);
  }
  else raw = wheelPath(w, route);

  // Join up with where the body really stands, and where it really wants to end.
  if (opts.lead) raw.unshift(...opts.lead.map((p) => ({ ...p, from: p.edge.a })));
  if (route.mode !== "foot") {
    if (opts.from) raw = beginAt(raw, opts.from);
    if (opts.from && !opts.aside) raw = slant(w, raw, opts.from, route.mode);
    if (opts.to) raw = slant(w, beginAt(raw.reverse(), opts.to), opts.to, route.mode).reverse();
  }
  const first = raw[0];
  const last = raw[raw.length - 1];
  if (opts.from && !opts.aside && first && dist2(opts.from, first) > 0.3) raw.unshift({ ...opts.from, edge: first.edge, from: first.from });
  if (opts.to && last && dist2(opts.to, last) > 0.3) raw.push({ ...opts.to, edge: last.edge, from: last.from });
  const free = clearOfHouses(w, clearOfHouses(w, densify(raw)));
  const dense = levelOut(route.mode === "foot" ? spaced(cutLoops(offTheWalls(w, aroundFixtures(w, free)))) : free);

  const path = new Path(dense.map(({ x, y, z }) => ({ x, y, z })));
  const segments = segment(dense, path);
  const rooms = new Map<number, { left: number; right: number }>();
  return {
    mode: route.mode,
    path,
    segments,
    route,
    room(world, s, toTheKerb = false) {
      const k = Math.round(s);
      const key = toTheKerb ? -1 - k : k;
      let r = rooms.get(key);
      if (!r) {
        const seg = this.segmentAt(s);
        const p = path.at(k);
        const inside = seg.passage || seg.bridge;
        const half = seg.passage ? 0.6 : seg.kind === "road" ? 1 : Math.max(0.3, Math.min(seg.width / 2, 3) - (toTheKerb && !inside ? 0 : 0.3));
        r = {
          left: inside ? half : Math.max(0, Math.min(half, sideRoom(world, p, p.heading, -1, half + 0.4) - 0.35)),
          right: inside ? half : Math.max(0, Math.min(half, sideRoom(world, p, p.heading, 1, half + 0.4) - 0.35)),
        };
        rooms.set(key, r);
      }
      return r;
    },
    segmentAt(s) {
      let lo = 0;
      let hi = segments.length - 1;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (segments[mid].s0 <= s) lo = mid;
        else hi = mid - 1;
      }
      return segments[lo];
    },
  };
}

/**
 * No sudden steps in height. Cutting a corner squeezes a street's climb into
 * less distance than it really has, so spread any excess over the neighbours.
 */
function levelOut(pts: Raw[]): Raw[] {
  const out = pts.map((p) => ({ ...p }));
  const limit = (i: number) => (out[i].edge.kind === "steps" || out[i - 1].edge.kind === "steps" ? 1 : 0.3) * dist2(out[i - 1], out[i]) + 0.004;
  for (let pass = 0; pass < 60; pass++) {
    let worst = 0;
    for (let i = 1; i < out.length; i++) {
      const d = out[i].y - out[i - 1].y;
      const over = Math.abs(d) - limit(i);
      if (over <= 0) continue;
      worst = Math.max(worst, over);
      out[i].y -= (Math.sign(d) * over) / 2;
      out[i - 1].y += (Math.sign(d) * over) / 2;
    }
    if (worst < 0.01) break;
  }
  return out;
}

/** Long straight pieces get intermediate points so heights and offsets stay smooth. */
function densify(pts: Raw[]): Raw[] {
  const out: Raw[] = [];
  for (let i = 0; i < pts.length; i++) {
    if (i > 0) {
      const a = pts[i - 1];
      const b = pts[i];
      const n = Math.floor(dist2(a, b) / 2.2);
      for (let k = 1; k <= n; k++) {
        const t = k / (n + 1);
        out.push({ x: lerp(a.x, b.x, t), y: lerp(a.y, b.y, t), z: lerp(a.z, b.z, t), edge: b.edge, from: b.from });
      }
    }
    out.push(pts[i]);
  }
  return out;
}

/** Where on the street something on wheels would like to be: `lane` metres to the right of p. */
interface Lane {
  p: Raw;
  right: Vec2;
  lane: number;
}

const inArch = (e: GEdge) => e.passage || e.throughHouse;

/** Cars and bikes keep to the right-hand lane. */
function lanes(g: NavGraph, route: Route): Lane[] {
  const out: Lane[] = [];
  for (const st of route.steps) {
    const a = g.nodes[st.from];
    const b = g.nodes[st.to];
    const right = rightOf(headingOf(b.x - a.x, b.z - a.z));
    const half = st.edge.width / 2;
    const free = (t: number) => (route.mode === "bike" ? clamp(half - 0.9, 0, 2.4) : st.edge.carDir === 0 ? clamp(half / 2, 0, 1.9) : besideOther(g, st.edge, st.from, t));
    const len = st.edge.len * (st.t1 - st.t0);
    const n = Math.max(1, Math.round(len / 1.6));
    for (let i = 0; i <= n; i++) {
      const t = lerp(st.t0, st.t1, i / n);
      out.push({ p: { x: lerp(a.x, b.x, t), z: lerp(a.z, b.z, t), y: lerp(a.y, b.y, t), edge: st.edge, from: st.from }, right, lane: inArch(st.edge) ? Math.min(free(t), 0.4) : free(t) });
    }
  }
  return out;
}

/**
 * On the map an old street is often wider than the gap between its houses. There
 * they keep clear of both walls, or to the middle where there is no room to.
 * `early`: how many points ahead of the narrow place they begin to move over.
 */
function betweenWalls(w: World, line: Lane[], wide: number, early: number): Raw[] {
  const need = wide + 0.3;
  const wish = line.map(({ p, right: r, lane }) => {
    if (inArch(p.edge) || p.edge.bridge || isInsideHouse(w, p)) return 0;
    const most = toWall(w, p, r, Math.max(lane, need) + need) - need;
    const least = need - toWall(w, p, { x: -r.x, z: -r.z }, need * 2);
    return (least > most ? (least + most) / 2 : clamp(lane, least, most)) - lane;
  });
  const at = (l: number[], i: number) => l[clamp(i, 0, l.length - 1)];
  let push = wish.map((_, i) => wish.slice(Math.max(0, i - early), i + early + 1).reduce((a, b) => (Math.abs(b) > Math.abs(a) ? b : a)));
  for (let k = 0; k < early; k++) push = push.map((v, i) => (at(push, i - 1) + 2 * v + at(push, i + 1)) / 4);
  const out: Raw[] = [];
  for (const [i, { p, right: r, lane }] of line.entries()) {
    const q = { ...p, x: p.x + r.x * (lane + push[i]), z: p.z + r.z * (lane + push[i]) };
    if (!out.length || dist2(out[out.length - 1], q) >= 0.5) out.push(q);
  }
  return out;
}

/** A line that starts behind the vehicle starts beside it instead: nobody rides back a metre first, or past his parking space. */
function beginAt(line: Raw[], p: Vec2): Raw[] {
  let least = Infinity;
  let at = 0;
  let t = 0;
  for (let i = 0, s = 0; i + 1 < line.length && s < 8; i++) {
    const hit = closestOnSegment(p, line[i], line[i + 1]);
    if (hit.d < least - 1e-6) [least, at, t] = [hit.d, i, hit.t];
    s += dist2(line[i], line[i + 1]);
  }
  // The last point always stays, however short the ride is.
  if (at + t < 0.05 || (at + 2 === line.length && t > 0.95)) return line;
  const a = line[at];
  const b = line[at + 1];
  return [{ ...a, x: lerp(a.x, b.x, t), y: lerp(a.y, b.y, t), z: lerp(a.z, b.z, t) }, ...line.slice(at + 1)].filter((q, i, all) => i === 0 || i === all.length - 1 || dist2(q, all[i - 1]) > 0.05);
}

/** From where he stands into his line: at a slant, the way people join a street, if no house is in between. */
function cutIn(w: World, line: Raw[], from: Vec2): Raw[] {
  const s = [0];
  for (let i = 1; i < line.length; i++) s.push(s[i - 1] + dist2(line[i - 1], line[i]));
  let near = 0;
  for (let i = 1; i < line.length && s[i] < 12 && !KEEP_IN_LINE.has(line[i].edge.kind); i++) if (dist2(from, line[i]) < dist2(from, line[near]) - 1e-6) near = i;
  const off = dist2(from, line[near]);
  let i = near;
  while (i + 2 < line.length && s[i] - s[near] < off && !KEEP_IN_LINE.has(line[i + 1].edge.kind)) i++;
  while (i > near && touchesHouse(w, from, line[i])) i--;
  return line.slice(i);
}

/** Out of a parking space, or seen backwards into one: at a slant over a few metres, never sideways. */
function slant(w: World, line: Raw[], kerb: Vec2, mode: "car" | "bike"): Raw[] {
  if (line.length < 2) return line;
  const right = rightOf(headingOf(line[1].x - line[0].x, line[1].z - line[0].z));
  const off = (kerb.x - line[0].x) * right.x + (kerb.z - line[0].z) * right.z;
  if (Math.abs(off) < 0.05 || Math.abs(off) > 5) return line;
  const need = (mode === "car" ? 0.88 : 0.35) + 0.3;
  const total = line.reduce((sum, p, i) => sum + (i ? dist2(line[i - 1], p) : 0), 0);
  const reach = Math.min(mode === "car" ? 9 : 4, total / 2);
  let s = 0;
  return line.map((p, i) => {
    if (i) s += dist2(line[i - 1], p);
    if (s >= reach) return p;
    const k = Math.min(i, line.length - 2);
    const r = rightOf(headingOf(line[k + 1].x - line[k].x, line[k + 1].z - line[k].z));
    const t = s / reach;
    let d = off * (1 - t * t * (3 - 2 * t));
    // The house next door may stand further out than the one he parked at.
    if (i) d = Math.sign(d) * Math.min(Math.abs(d), Math.max(0, toWall(w, p, { x: r.x * Math.sign(d), z: r.z * Math.sign(d) }, Math.abs(d) + need) - need));
    return { ...p, x: p.x + r.x * d, z: p.z + r.z * d };
  });
}

function wheelPath(w: World, route: Route): Raw[] {
  const car = route.mode === "car";
  const wide = car ? 0.88 : 0.35;
  // Turning right, one lane ends where it meets the next, before the middles of the streets do.
  const line = relax(w, unfold(cutLoops(betweenWalls(w, lanes(w.graph, route), wide, 5))), car ? 26 : 16, car ? 2.6 : 2);
  // Rounding a corner off can bring it back to the wall.
  const clear = betweenWalls(w, line.map((p, i) => {
    const a = line[Math.max(0, i - 1)];
    const b = line[Math.min(line.length - 1, i + 1)];
    return { p, right: rightOf(headingOf(b.x - a.x, b.z - a.z)), lane: 0 };
  }), wide, 2);
  return drivable(w, clear, car ? { radius: 4.2, step: 1, wide } : { radius: 1.8, step: 0.6, wide });
}

function segment(pts: Raw[], path: Path): PathSegment[] {
  const out: PathSegment[] = [];
  const same = (s: PathSegment, e: GEdge) => {
    const l = s.edges[s.edges.length - 1];
    return l.id === e.id || (l.kind === e.kind && l.bridge === e.bridge && l.passage === e.passage && l.name === e.name && (e.kind !== "crossing" || crossingKey(l) === crossingKey(e)));
  };
  pts.forEach((p, i) => {
    const s = path.cum[i];
    const cur = out[out.length - 1];
    if (cur && same(cur, p.edge)) {
      cur.s1 = s;
      cur.y1 = p.y;
      if (cur.edges[cur.edges.length - 1].id !== p.edge.id) cur.edges.push(p.edge);
      return;
    }
    if (cur) {
      // Segments meet at the point where the new one begins.
      cur.s1 = s;
      cur.y1 = p.y;
    }
    out.push({
      s0: s,
      s1: s,
      kind: p.edge.kind,
      edges: [p.edge],
      name: p.edge.name,
      surface: p.edge.surface,
      width: p.edge.width,
      bridge: p.edge.bridge,
      passage: p.edge.passage,
      y0: p.y,
      y1: p.y,
      treads: 0,
      crossing: p.edge.kind === "crossing" ? { type: p.edge.crossing ?? "unmarked", key: crossingKey(p.edge) } : undefined,
    });
  });
  for (const s of out) {
    if (s.kind !== "steps") continue;
    const len = s.s1 - s.s0;
    const mapped = s.edges.reduce((sum, e) => sum + (e.steps > 0 ? e.steps : 0), 0);
    const mappedLen = s.edges.reduce((sum, e) => sum + e.len, 0) || 1;
    const rise = Math.abs(s.y1 - s.y0);
    const count = mapped > 0 ? mapped * Math.min(1, len / mappedLen) : Math.max(rise / 0.165, len / 0.9);
    s.treads = Math.max(1, Math.round(clamp(count, len / 1.1, len / 0.24)));
  }
  const long = out.filter((s) => s.s1 > s.s0);
  return long.length ? long : out.slice(-1);
}

/** Every place where a planned path is somewhere a body must not be. Used by tests and the benchmark. */
export function auditPath(w: World, mp: MovePath, stepM = 0.5): { insideHouse: number; bumps: number; steepest: number; jumps: number; worst: Vec2 | null } {
  let insideHouse = 0;
  let bumps = 0;
  let steepest = 0;
  let jumps = 0;
  let worst: Vec2 | null = null;
  let prev = mp.path.at(0);
  for (let s = stepM; s <= mp.path.length; s += stepM) {
    const p = mp.path.at(s);
    const seg = mp.segmentAt(s);
    // The mapped archway starts a step or so inside the facade, so its mouth is fine.
    // Same for archways the map draws but does not tag.
    const arch = (q: number) => {
      const near = mp.segmentAt(clamp(q, 0, mp.path.length));
      return near.passage || near.edges.some((e) => e.throughHouse);
    };
    if (!arch(s) && !arch(s - 1.6) && !arch(s + 1.6) && isInsideHouse(w, p)) {
      insideHouse++;
      worst ??= { x: p.x, z: p.z };
    }
    if (mp.mode === "foot" && s > 1.5 && s < mp.path.length - 1.5 && w.solid.near(p, 0.25).some((f) => dist2(f, p) < f.r + 0.2)) bumps++;
    if (seg.kind !== "steps" && s > 2 && s < mp.path.length - 2) steepest = Math.max(steepest, Math.abs(p.grade));
    if (Math.abs(p.y - prev.y) > stepM * 1.2) jumps++;
    prev = p;
  }
  return { insideHouse, bumps, steepest, jumps, worst };
}
