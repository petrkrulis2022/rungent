/**
 * Finding a way there.
 *
 * A* over the street network where the cost is seconds as *this* traveller
 * experiences them: slopes, stairs, waiting at crossings, and whatever memory
 * says about a place. Learning therefore changes routes without any special
 * case: an edge that cost four minutes last time is simply expensive now.
 */
import { angleDelta, clamp, closestOnSegment, dist2, headingOf, lerp, type Vec2, type Vec3 } from "./geo.js";
import { alongRoad, HAIRPIN, usable, type GEdge, type NavGraph, type Snap, type TravelMode } from "./navgraph.js";
import { paved } from "./kerbs.js";
import type { CrossingType, Way } from "./osm.js";

/** What the traveller believes about its own pace and the places on the map. Memory implements this. */
export interface Beliefs {
  /** metres per second for this slope and surface */
  footSpeed(grade: number, kind: GEdge["kind"], surface: string): number;
  modeSpeed(mode: TravelMode, edge: GEdge): number;
  /** seconds usually lost at a crossing of this type, or at this very one */
  crossingWait(type: CrossingType, key: string): number;
  /** extra seconds remembered for this place (0 = nothing special) */
  placePenalty(key: string): number;
  isBlocked(key: string): boolean;
}

export type RouteStyle = "fast" | "easy" | "scenic";

export interface RouteStep {
  edge: GEdge;
  from: number;
  to: number;
  /** Portion of the edge used, measured from `from`. */
  t0: number;
  t1: number;
}

export interface Route {
  mode: TravelMode;
  style: RouteStyle;
  steps: RouteStep[];
  start: Vec3;
  end: Vec3;
  lengthM: number;
  timeS: number;
  climbM: number;
  descentM: number;
  stairs: number;
  crossings: number;
  passages: number;
  cost: number;
  /** Longest named streets on the way, in walking order. */
  via: string[];
  /** Every named street on the way with the metres walked on it, in walking order. */
  streets: Array<{ name: string; m: number }>;
}

const LOOSE = new Set(["compacted", "gravel", "fine_gravel", "dirt", "ground", "grass", "sand", "earth", "unhewn_cobblestone"]);

/** Tobler's hiking function, scaled so level ground gives the walker's own pace. */
export function toblerSpeed(base: number, grade: number): number {
  return base * Math.exp(-3.5 * Math.abs(grade + 0.05)) * Math.exp(3.5 * 0.05);
}

/** The untrained traveller: textbook human averages, no memories. */
export const PLAIN_BELIEFS: Beliefs = {
  footSpeed(grade, kind, surface) {
    if (kind === "steps") return grade >= 0 ? 0.5 : 0.62;
    return clamp(toblerSpeed(1.38, grade), 0.35, 1.6) * (LOOSE.has(surface) ? 0.93 : 1);
  },
  modeSpeed: (mode, e) => (mode === "bike" ? (e.kind === "road" || e.kind === "cycleway" ? 4.6 : 3.2) : Math.min(e.carSpeed * 0.72, 13)),
  crossingWait: (type) => (type === "signals" ? 20 : type === "zebra" ? 4 : 7),
  placePenalty: () => 0,
  isBlocked: () => false,
};

/** Discomfort multipliers: where a sensible person prefers not to walk. */
function comfort(e: GEdge, style: RouteStyle): number {
  let c = 1;
  if (e.kind === "road") {
    const major = e.way?.tags.highway?.startsWith("primary") || e.way?.tags.highway?.startsWith("secondary");
    c = e.way?.sidewalkSeparate ? 2.6 : e.way?.sidewalk !== "none" || e.beside?.some(paved) ? 1.1 : major ? 2.4 : 1.35;
  } else if (e.kind === "service") c = 1.2;
  else if (e.kind === "cycleway") c = 1.5;
  else if (e.kind === "living") c = e.way?.sidewalkSeparate ? 1.2 : 1.05;
  else if (e.kind === "path") c = 1.1;
  if (e.passage) c *= 1.7;
  if (e.throughHouse) c *= 8;
  if (style === "scenic") {
    if (e.kind === "pedestrian" || e.kind === "area" || e.bridge) c *= 0.72;
    else if (e.kind === "road") c *= 1.35;
    if (e.way?.tags.tourism || e.way?.tags.historic) c *= 0.7;
  }
  return c;
}

/** Can you go from `from` along this edge at all? */
export function directionOk(e: GEdge, from: number, mode: TravelMode): boolean {
  const dir = mode === "foot" ? e.footDir : mode === "bike" ? e.bikeDir : e.carDir;
  return dir === 0 || (dir === 1 ? e.a === from : e.b === from);
}

export const crossingKey = (e: GEdge) => `x${e.way?.id ?? e.key}`;

export interface EdgeCost {
  timeS: number;
  cost: number;
}

/** Everything about an edge's price that never changes, worked out once per loaded area. */
interface StaticCosts {
  comfort: Record<RouteStyle, Float32Array>;
  /** share of its crossing's waiting time that belongs to this edge */
  waitShare: Float32Array;
  /** cost of getting through whatever stands at a node */
  gate: Float32Array;
  crossKey: string[];
}
const staticCache = new WeakMap<NavGraph, StaticCosts>();

function staticCosts(g: NavGraph): StaticCosts {
  const hit = staticCache.get(g);
  if (hit) return hit;
  const m = g.edges.length;
  const s: StaticCosts = {
    comfort: { fast: new Float32Array(m), easy: new Float32Array(m), scenic: new Float32Array(m) },
    waitShare: new Float32Array(m),
    gate: new Float32Array(g.nodes.length),
    crossKey: g.edges.map(crossingKey),
  };
  const wayLen = new Map<Way, number>();
  for (const e of g.edges) if (e.way) wayLen.set(e.way, (wayLen.get(e.way) ?? 0) + e.len);
  g.edges.forEach((e, i) => {
    for (const style of ["fast", "easy", "scenic"] as const) s.comfort[style][i] = comfort(e, style);
    // The way across is usually split into several edges at the kerbs and the middle.
    if (e.kind === "crossing") s.waitShare[i] = e.way ? Math.min(1, e.len / Math.max(6, wayLen.get(e.way) ?? e.len)) : 1;
  });
  g.nodes.forEach((n, i) => {
    const t = n.barrier?.tags;
    if (!t) return;
    const shut = (t.access === "private" || t.access === "no" || t.locked === "yes") && t.foot !== "yes";
    if (shut && /gate/.test(t.barrier ?? "")) s.gate[i] = 400;
    else if (/turnstile/.test(t.barrier ?? "")) s.gate[i] = 25;
  });
  staticCache.set(g, s);
  return s;
}

export function edgeCost(g: NavGraph, e: GEdge, from: number, mode: TravelMode, style: RouteStyle, beliefs: Beliefs): EdgeCost {
  const fixed = staticCosts(g);
  const to = e.a === from ? e.b : e.a;
  const rise = g.nodes[to].y - g.nodes[from].y;
  const grade = rise / Math.max(e.len, 0.5);
  if (mode !== "foot") {
    const slope = mode === "bike" ? 1 + clamp(grade, 0, 0.2) * 14 : 1;
    let t = (e.len / beliefs.modeSpeed(mode, e)) * slope;
    // Most lights are green when he gets there. Measured on drives across Prague and Barcelona.
    if (g.nodes[to].crossing === "signals") t += mode === "car" ? 2 : 6;
    return { timeS: t, cost: t + beliefs.placePenalty(`${mode}:${e.key}`) };
  }
  let time = e.len / beliefs.footSpeed(grade, e.kind, e.surface);
  let cost = time * fixed.comfort[style][e.id];
  if (fixed.waitShare[e.id] > 0) {
    const wait = beliefs.crossingWait(e.crossing ?? "unmarked", fixed.crossKey[e.id]) * fixed.waitShare[e.id];
    time += wait;
    cost += wait * 1.2;
  }
  if (e.passage) cost += 6;
  if (e.throughHouse) cost += 90;
  if (style === "easy") {
    if (e.kind === "steps") cost *= 4;
    if (rise > 0) cost += rise * 6;
  } else if (rise > 0) cost += rise * 1.2;
  cost += fixed.gate[to];
  const penalty = beliefs.placePenalty(e.key);
  return { timeS: time + penalty * 0.8, cost: cost + penalty };
}

export interface PlanOptions {
  mode?: TravelMode;
  style?: RouteStyle;
  beliefs?: Beliefs;
  /** Multiplies the cost of edges, used to find genuinely different alternatives. */
  extraCost?: Map<number, number>;
  /** Only leave the first edge through this node, and do not come back over it: something blocks the other way. */
  leaveVia?: number;
  /** By car: turning round in the road is allowed, though it takes a while. */
  mayTurn?: boolean;
  /** Only reach the last edge through this node, for the same reason. */
  enterVia?: number;
}

/** Binary heap of [priority, node]. */
class Heap {
  private readonly p: number[] = [];
  private readonly v: number[] = [];
  get size() {
    return this.p.length;
  }
  push(pri: number, val: number) {
    let i = this.p.length;
    this.p.push(pri);
    this.v.push(val);
    while (i > 0) {
      const up = (i - 1) >> 1;
      if (this.p[up] <= pri) break;
      this.p[i] = this.p[up];
      this.v[i] = this.v[up];
      i = up;
    }
    this.p[i] = pri;
    this.v[i] = val;
  }
  pop(): number {
    const top = this.v[0];
    const pri = this.p.pop()!;
    const val = this.v.pop()!;
    const n = this.p.length;
    if (n > 0) {
      let i = 0;
      for (;;) {
        let c = 2 * i + 1;
        if (c >= n) break;
        if (c + 1 < n && this.p[c + 1] < this.p[c]) c++;
        if (this.p[c] >= pri) break;
        this.p[i] = this.p[c];
        this.v[i] = this.v[c];
        i = c;
      }
      this.p[i] = pri;
      this.v[i] = val;
    }
    return top;
  }
}

/** Marks every node from which one of `goals` can be reached at all. One-way streets are left to the planner. */
export function reaching(g: NavGraph, goals: number[], mode: TravelMode, isBlocked: (key: string) => boolean): Uint8Array {
  const seen = new Uint8Array(g.nodes.length);
  const todo = [...goals];
  for (const n of goals) seen[n] = 1;
  while (todo.length) {
    const cur = todo.pop()!;
    for (const id of g.nodes[cur].edges) {
      const e = g.edges[id];
      const m = e.a === cur ? e.b : e.a;
      if (seen[m] || !usable(e, mode) || isBlocked(e.key)) continue;
      seen[m] = 1;
      todo.push(m);
    }
  }
  return seen;
}

const TOP_SPEED: Record<TravelMode, number> = { foot: 1.7, bike: 6, car: 16 };

export function planRoute(g: NavGraph, from: Snap, to: Snap, opts: PlanOptions = {}): Route | null {
  const mode = opts.mode ?? "foot";
  const style = opts.style ?? "fast";
  const beliefs = opts.beliefs ?? PLAIN_BELIEFS;
  const n = g.nodes.length;
  // On foot from a road without a footway: along its edge, until there is one.
  const verge = mode === "foot" && !(usable(from.edge, mode) && usable(to.edge, mode));
  const fits = (e: GEdge) => usable(e, mode) || (verge && alongRoad(e));
  const price = (e: GEdge, node: number) => {
    const c = edgeCost(g, e, node, mode, style, beliefs).cost;
    return c * (opts.extraCost?.get(e.id) ?? 1) * (verge && !e.foot ? 3 : 1);
  };
  const open = (e: GEdge) => fits(e) && !beliefs.isBlocked(e.key);

  const ends = (s: Snap) => ({ a: g.nodes[s.edge.a], b: g.nodes[s.edge.b] });
  const pointOn = (s: Snap): Vec3 => ({ x: s.x, z: s.z, y: lerp(ends(s).a.y, ends(s).b.y, s.t) });
  const start = pointOn(from);
  const end = pointOn(to);

  // Both on the same stretch: just go.
  if (from.edge.id === to.edge.id && opts.leaveVia === undefined && opts.enterVia === undefined) {
    const forwards = to.t >= from.t;
    const node = forwards ? from.edge.a : from.edge.b;
    if (directionOk(from.edge, node, mode) && fits(from.edge)) {
      const t0 = forwards ? from.t : 1 - from.t;
      const t1 = forwards ? to.t : 1 - to.t;
      return summarise(g, mode, style, beliefs, [{ edge: from.edge, from: node, to: forwards ? from.edge.b : from.edge.a, t0, t1 }], start, end, 0);
    }
  }

  if (mode === "car") {
    const steps = driveTo(g, from, to, opts, price, open);
    return steps && summarise(g, mode, style, beliefs, steps, start, end, 0);
  }

  const gScore = new Float64Array(n).fill(Infinity);
  const via = new Int32Array(n).fill(-1);
  const prev = new Int32Array(n).fill(-1);
  const done = new Uint8Array(n);
  const h = (i: number) => dist2(g.nodes[i], end) / TOP_SPEED[mode];
  const heap = new Heap();

  const seed = (node: number, enterFrom: number, share: number) => {
    // Memories of closed streets do not count here: it is standing on this one.
    if (opts.leaveVia !== undefined ? node !== opts.leaveVia : !fits(from.edge) || !directionOk(from.edge, enterFrom, mode)) return;
    const c = price(from.edge, enterFrom) * share;
    if (c < gScore[node]) {
      gScore[node] = c;
      heap.push(c + h(node), node);
    }
  };
  seed(from.edge.b, from.edge.a, 1 - from.t);
  seed(from.edge.a, from.edge.b, from.t);

  let best = Infinity;
  let bestNode = -1;
  const finishCost = (node: number): number => {
    if (!fits(to.edge) || (opts.enterVia !== undefined && node !== opts.enterVia)) return Infinity;
    let c = Infinity;
    if (node === to.edge.a && directionOk(to.edge, to.edge.a, mode)) c = Math.min(c, price(to.edge, to.edge.a) * to.t);
    if (node === to.edge.b && directionOk(to.edge, to.edge.b, mode)) c = Math.min(c, price(to.edge, to.edge.b) * (1 - to.t));
    return c;
  };

  while (heap.size) {
    const cur = heap.pop();
    if (done[cur]) continue;
    done[cur] = 1;
    if (gScore[cur] + h(cur) >= best) break;
    if (cur === to.edge.a || cur === to.edge.b) {
      const total = gScore[cur] + finishCost(cur);
      if (total < best) {
        best = total;
        bestNode = cur;
      }
    }
    for (const id of g.nodes[cur].edges) {
      const e = g.edges[id];
      const m = e.a === cur ? e.b : e.a;
      if (done[m] || !open(e) || !directionOk(e, cur, mode)) continue;
      if (id === from.edge.id && cur === opts.leaveVia) continue;
      const c = gScore[cur] + price(e, cur);
      if (c < gScore[m]) {
        gScore[m] = c;
        via[m] = id;
        prev[m] = cur;
        heap.push(c + h(m), m);
      }
    }
  }
  if (bestNode < 0) return null;

  const steps: RouteStep[] = [];
  let node = bestNode;
  while (via[node] >= 0) {
    steps.push({ edge: g.edges[via[node]], from: prev[node], to: node, t0: 0, t1: 1 });
    node = prev[node];
  }
  steps.reverse();
  // `node` is now the end of the start edge we left through.
  const leftVia = node;
  const s0: RouteStep = leftVia === from.edge.b ? { edge: from.edge, from: from.edge.a, to: from.edge.b, t0: from.t, t1: 1 } : { edge: from.edge, from: from.edge.b, to: from.edge.a, t0: 1 - from.t, t1: 1 };
  if (s0.t1 - s0.t0 > 1e-6) steps.unshift(s0);
  const s1: RouteStep = bestNode === to.edge.a ? { edge: to.edge, from: to.edge.a, to: to.edge.b, t0: 0, t1: to.t } : { edge: to.edge, from: to.edge.b, to: to.edge.a, t0: 0, t1: 1 - to.t };
  // Already there: a route of no length still says which street it is on.
  if (s1.t1 - s1.t0 > 1e-6 || !steps.length) steps.push(s1);
  return summarise(g, mode, style, beliefs, steps, start, end, best);
}

/** What it costs to turn round in the road, or to get round a corner that is too sharp to drive in one go, where that is the only way: time, and nerves. */
const TURN_ROUND_S = 45;
/** ... and how wide the street has to be for it. */
const TURN_ROUND_M = 4.5;

/**
 * By car a way is a chain of streets, not of corners: whether one can turn into
 * a street depends on the street one comes from. So this search goes from street
 * to street, and turning round is not a corner like any other.
 */
function driveTo(g: NavGraph, from: Snap, to: Snap, opts: PlanOptions, price: (e: GEdge, node: number) => number, open: (e: GEdge) => boolean): RouteStep[] | null {
  const { nodes, edges } = g;
  // Driving edge i from a to b is number 2i, from b to a it is 2i + 1. The two halves of the first street come last.
  const own = edges.length * 2;
  const edgeOf = (v: number) => (v >= own ? from.edge : edges[v >> 1]);
  const start = (v: number) => (v & 1 ? edgeOf(v).b : edgeOf(v).a);
  const end = (v: number) => (v & 1 ? edgeOf(v).a : edgeOf(v).b);
  const heading = (a: number, b: number) => headingOf(nodes[b].x - nodes[a].x, nodes[b].z - nodes[a].z);
  const goal = nodes[to.edge.a];
  const goalB = nodes[to.edge.b];
  const aim = { x: lerp(goal.x, goalB.x, to.t), z: lerp(goal.z, goalB.z, to.t) };
  const h = (v: number) => dist2(nodes[end(v)], aim) / TOP_SPEED.car;
  /** Seconds for turning from one street into the next, or null where nobody does that. */
  const turn = (v: number, e: GEdge, node: number): number | null => {
    const before = edgeOf(v);
    if (before.id !== e.id && Math.abs(angleDelta(heading(start(v), node), heading(node, e.a === node ? e.b : e.a))) < HAIRPIN) return 0;
    return opts.mayTurn && Math.max(before.width, e.width) >= TURN_ROUND_M ? TURN_ROUND_S : null;
  };

  const cost = new Float64Array(own + 2).fill(Infinity);
  const prev = new Int32Array(own + 2).fill(-1);
  const done = new Uint8Array(own + 2);
  const heap = new Heap();
  let best = Infinity;
  let last = -1;
  let lastFrom = -1;
  const arrive = (sofar: number, v: number, node: number) => {
    if (!usable(to.edge, "car") || !directionOk(to.edge, node, "car") || (opts.enterVia !== undefined && node !== opts.enterVia)) return;
    const c = sofar + price(to.edge, node) * (node === to.edge.a ? to.t : 1 - to.t);
    if (c < best) [best, last, lastFrom] = [c, v, node];
  };

  for (const [v, node, share] of [[own, from.edge.a, 1 - from.t], [own + 1, from.edge.b, from.t]] as const) {
    if (opts.leaveVia !== undefined ? end(v) !== opts.leaveVia : !usable(from.edge, "car") || !directionOk(from.edge, node, "car")) continue;
    const c = price(from.edge, node);
    // Further along the same street already.
    const ahead = from.edge.id === to.edge.id ? (node === from.edge.a ? to.t - from.t : from.t - to.t) : -1;
    if (ahead >= 0 && (opts.enterVia === undefined || opts.enterVia === node) && c * ahead < best) [best, last, lastFrom] = [c * ahead, -2, node];
    cost[v] = c * share;
    heap.push(cost[v] + h(v), v);
  }
  while (heap.size) {
    const v = heap.pop();
    if (done[v]) continue;
    done[v] = 1;
    if (cost[v] + h(v) >= best) break;
    const node = end(v);
    for (const id of nodes[node].edges) {
      const e = edges[id];
      const extra = turn(v, e, node);
      if (extra === null) continue;
      if (id === to.edge.id) arrive(cost[v] + extra, v, node);
      const m = 2 * id + (e.a === node ? 0 : 1);
      if (done[m] || !open(e) || !directionOk(e, node, "car")) continue;
      const c = cost[v] + extra + price(e, node);
      if (c >= cost[m]) continue;
      cost[m] = c;
      prev[m] = v;
      heap.push(c + h(m), m);
    }
  }
  if (last === -1) return null;

  const other = (e: GEdge, node: number) => (e.a === node ? e.b : e.a);
  const part = (e: GEdge, node: number, a: number, b: number): RouteStep => ({ edge: e, from: node, to: other(e, node), t0: node === e.a ? a : 1 - a, t1: node === e.a ? b : 1 - b });
  if (last === -2) return [part(from.edge, lastFrom, from.t, to.t)];
  const steps: RouteStep[] = [part(to.edge, lastFrom, lastFrom === to.edge.a ? 0 : 1, to.t)];
  for (let v = last; v >= 0; v = prev[v]) steps.push(v >= own ? part(edgeOf(v), start(v), from.t, v & 1 ? 0 : 1) : { edge: edgeOf(v), from: start(v), to: end(v), t0: 0, t1: 1 });
  const real = steps.reverse().filter((s) => s.t1 - s.t0 > 1e-6);
  return real.length ? real : steps.slice(-1);
}

/** A place to set off from by car: that far along a street and out of it at its end `leaveVia`, after `lead` seconds. */
export interface SetOff {
  edge: GEdge;
  t: number;
  leaveVia: number;
  lead: number;
}

/**
 * How soon can a car be anywhere, if it may choose where to set off? For every
 * street and direction (2i is street i from a to b, 2i + 1 from b to a) the
 * seconds to its far end, and from which of the places. Turning round on the way
 * does not count.
 */
export function driveReach(g: NavGraph, starts: readonly SetOff[], beliefs: Beliefs): { cost: Float64Array; via: Int32Array } {
  const { nodes, edges } = g;
  const cost = new Float64Array(edges.length * 2).fill(Infinity);
  const via = new Int32Array(edges.length * 2).fill(-1);
  const done = new Uint8Array(edges.length * 2);
  const heap = new Heap();
  const other = (e: GEdge, node: number) => (e.a === node ? e.b : e.a);
  const heading = (a: number, b: number) => headingOf(nodes[b].x - nodes[a].x, nodes[b].z - nodes[a].z);
  const goOn = (sofar: number, e: GEdge, node: number, place: number) => {
    const h = heading(other(e, node), node);
    for (const id of nodes[node].edges) {
      const o = edges[id];
      if (id === e.id || !usable(o, "car") || beliefs.isBlocked(o.key) || !directionOk(o, node, "car")) continue;
      if (Math.abs(angleDelta(h, heading(node, other(o, node)))) >= HAIRPIN) continue;
      const v = 2 * id + (o.a === node ? 0 : 1);
      const c = sofar + edgeCost(g, o, node, "car", "fast", beliefs).cost;
      if (c >= cost[v]) continue;
      cost[v] = c;
      via[v] = place;
      heap.push(c, v);
    }
  };
  starts.forEach((s, i) => goOn(s.lead + edgeCost(g, s.edge, other(s.edge, s.leaveVia), "car", "fast", beliefs).cost * (s.leaveVia === s.edge.b ? 1 - s.t : s.t), s.edge, s.leaveVia, i));
  while (heap.size) {
    const v = heap.pop();
    if (done[v]) continue;
    done[v] = 1;
    const e = edges[v >> 1];
    goOn(cost[v], e, v & 1 ? e.a : e.b, via[v]);
  }
  return { cost, via };
}

function summarise(g: NavGraph, mode: TravelMode, style: RouteStyle, beliefs: Beliefs, steps: RouteStep[], start: Vec3, end: Vec3, cost: number): Route {
  const r: Route = { mode, style, steps, start, end, lengthM: 0, timeS: 0, climbM: 0, descentM: 0, stairs: 0, crossings: 0, passages: 0, cost, via: [], streets: [] };
  const names = new Map<string, number>();
  let lastCrossing = "";
  for (const s of steps) {
    const part = s.t1 - s.t0;
    const a = g.nodes[s.from];
    const b = g.nodes[s.to];
    r.lengthM += s.edge.len * part;
    r.timeS += edgeCost(g, s.edge, s.from, mode, style, beliefs).timeS * part;
    const dy = (b.y - a.y) * part;
    if (dy > 0) r.climbM += dy;
    else r.descentM -= dy;
    if (s.edge.kind === "steps") r.stairs += s.edge.steps > 0 ? s.edge.steps * part : Math.abs(dy) / 0.165;
    if (s.edge.kind === "crossing") {
      const k = crossingKey(s.edge);
      if (k !== lastCrossing) r.crossings++;
      lastCrossing = k;
    } else lastCrossing = "";
    if (s.edge.passage) r.passages++;
    if (s.edge.name) names.set(s.edge.name, (names.get(s.edge.name) ?? 0) + s.edge.len * part);
  }
  r.stairs = Math.round(r.stairs);
  r.streets = [...names.entries()].filter(([, m]) => m > 25).map(([name, m]) => ({ name, m }));
  const top = new Set([...r.streets].sort((p, q) => q.m - p.m).slice(0, 4).map((x) => x.name));
  r.via = r.streets.map((x) => x.name).filter((k) => top.has(k));
  if (r.cost === 0) r.cost = r.timeS;
  return r;
}

/** How much of route a is also in route b (0..1, by length). */
export function overlap(a: Route, b: Route): number {
  const own = new Set(b.steps.map((s) => s.edge.id));
  let shared = 0;
  for (const s of a.steps) if (own.has(s.edge.id)) shared += s.edge.len * (s.t1 - s.t0);
  return a.lengthM ? shared / a.lengthM : 1;
}

/** Up to `max` genuinely different ways to walk there. */
export function planAlternatives(g: NavGraph, from: Snap, to: Snap, beliefs: Beliefs, max = 3): Route[] {
  const out: Route[] = [];
  const offer = (r: Route | null) => {
    if (r && out.every((o) => overlap(r, o) < 0.72 || Math.abs(r.stairs - o.stairs) > 60)) out.push(r);
  };
  const first = planRoute(g, from, to, { style: "fast", beliefs });
  offer(first);
  offer(planRoute(g, from, to, { style: "easy", beliefs }));
  offer(planRoute(g, from, to, { style: "scenic", beliefs }));
  if (out.length < max && first) {
    const extra = new Map(first.steps.map((s) => [s.edge.id, 2.2]));
    offer(planRoute(g, from, to, { style: "fast", beliefs, extraCost: extra }));
  }
  const fastest = Math.min(...out.map((r) => r.timeS));
  return out.filter((r) => r.timeS <= fastest * 1.9 + 60).slice(0, max);
}

/**
 * Name each route by what sets it apart. Two ways that share a famous bridge are
 * told apart by the stairs one of them takes, not by the bridge.
 */
export function nameRoutes(routes: Route[], perName = 3): string[][] {
  return routes.map((r) => {
    const others = routes.filter((o) => o !== r).map((o) => new Set(o.streets.map((x) => x.name)));
    const own = r.streets.filter((x) => others.some((o) => !o.has(x.name))).sort((a, b) => b.m - a.m).slice(0, perName - 1);
    const shared = r.streets.filter((x) => !own.includes(x)).sort((a, b) => b.m - a.m).slice(0, perName - own.length);
    const keep = new Set([...own, ...shared].map((x) => x.name));
    return r.streets.map((x) => x.name).filter((n) => keep.has(n));
  });
}

/** Two ways along the same streets: what sets this one apart from the other. */
export function unlike(r: Route, other: Route): string {
  if (r.stairs !== other.stairs) return r.stairs < other.stairs ? "with fewer stairs" : "up the stairs";
  if (r.crossings < other.crossings) return "with fewer crossings";
  return r.lengthM < other.lengthM ? "the shorter way" : "the longer way";
}

/** Distance from a point to a route, for "is this on my way?" questions. Of its first and last street only the part that is walked counts. */
export function distToRoute(g: NavGraph, r: Route, p: Vec2): number {
  let best = Infinity;
  for (const s of r.steps) {
    const [a, b] = [g.nodes[s.from], g.nodes[s.to]];
    const at = (t: number) => ({ x: lerp(a.x, b.x, t), z: lerp(a.z, b.z, t) });
    best = Math.min(best, closestOnSegment(p, at(s.t0), at(s.t1)).d);
  }
  return best;
}
