/**
 * A walk past somebody who stands in the street: he sets out where they cannot see
 * him yet, comes right past them, and is out of sight again when he stops.
 */
import { angleDelta, dist2, headingOf, lerp, type Vec2 } from "./geo.js";
import { usable, type GEdge } from "./navgraph.js";
import { directionOk, distToRoute, edgeCost, PLAIN_BELIEFS, planRoute, type Route } from "./planner.js";
import { buildMovePath, standsWell } from "./walkpath.js";
import { isInsideHouse, lineOfSight, snap, type World } from "./world.js";

/** One end of such a walk. */
export interface PastEnd extends Vec2 {
  /** metres of street between it and them */
  metres: number;
  /** Nobody who stands there can see it. */
  hidden: boolean;
}
export interface WayPast {
  from: PastEnd;
  to: PastEnd;
  /** They stand where no way leads past: he walks up to them, and back. */
  turns: boolean;
}

interface End extends PastEnd {
  /** where they see him come from, or go to, seen from where they stand */
  bearing: number;
  lights: number;
}
/** How a street looks that somebody follows away from them, up to one point of it. */
interface Along {
  metres: number;
  /** so many metres of it in a row are out of sight */
  dark: number;
  lights: number;
  bearing: number;
  /** what has been found along it already: 1 = a spot that is far away, 2 = one they cannot see */
  found: number;
}

/** He starts and stops this far behind the corner: when they first see him he is walking already. */
const BEHIND_M = 9;
/** Not nearer than this, even if there is a corner right beside them. */
const LEAST_M = 18;
/** From here on a person is so small that hardly anybody notices him appear. */
const FAR_M = 95;
const MOST_M = 150;
const STEP_M = 3;
/** The street beside them, and not the next one. */
const PAST_M = 8;
/** Where the pavements are known: on theirs, and not on the one across the street. */
const CLOSE_M = 3.2;

/**
 * The best few walks past the spot `at`, the best one first. `facing` is where they
 * look (radians, clockwise from north): he had better come from there. `him` is
 * where he is now, if he should start right there.
 */
export function waysPast(w: World, at: Vec2, { facing, him, most = 5 }: { facing?: number; him?: Vec2; most?: number } = {}): WayPast[] {
  const g = w.graph;
  const spot = (p: Vec2, maxM: number) => snap(w, w.map.frame.toLatLng(p), "foot", maxM);
  const here = spot(at, 30);
  if (!here) return [];
  // Somebody close to a wall may stand inside it on the map. The street beside them sees the same.
  const eye = isInsideHouse(w, at) ? here : at;
  const own = here.edge;
  const ends: End[] = [];
  const cost = new Float64Array(g.nodes.length).fill(Infinity);
  const reached = new Map<number, Along>();
  const via = new Map<number, { edge: GEdge; from: number }>();
  const open = new Set<number>();

  /** Follows one street away from them, and notes the first spots on it that are far enough or out of sight. */
  const follow = (e: GEdge, from: Vec2, to: Vec2, len: number, start: Along): Along => {
    const s = { ...start };
    const steps = Math.max(1, Math.ceil(len / STEP_M));
    for (let i = 1; i <= steps; i++) {
      const p = { x: lerp(from.x, to.x, i / steps), z: lerp(from.z, to.z, i / steps) };
      s.metres += len / steps;
      s.dark = lineOfSight(w, eye, p) ? 0 : s.dark + len / steps;
      if (Number.isNaN(s.bearing) && s.metres > 10) s.bearing = headingOf(p.x - eye.x, p.z - eye.z);
      if (s.found === 2 || s.metres < LEAST_M || e.kind === "steps") continue;
      const hidden = s.dark >= BEHIND_M;
      if (!hidden && (s.found || s.metres < FAR_M || dist2(eye, p) < FAR_M * 0.8)) continue;
      if (!standsWell(w, e, p)) continue;
      ends.push({ ...p, metres: s.metres, hidden, bearing: s.bearing, lights: s.lights });
      s.found = hidden ? 2 : 1;
    }
    return s;
  };

  for (const [node, other, share] of [[own.a, own.b, here.t], [own.b, own.a, 1 - here.t]] as const) {
    cost[node] = edgeCost(g, own, other, "foot", "fast", PLAIN_BELIEFS).cost * share;
    reached.set(node, follow(own, here, g.nodes[node], own.len * share, { metres: 0, dark: 0, lights: 0, bearing: NaN, found: 0 }));
    open.add(node);
  }
  while (open.size) {
    let cur = -1;
    for (const i of open) if (cur < 0 || cost[i] < cost[cur]) cur = i;
    open.delete(cur);
    const came = via.get(cur);
    if (came) {
      const before = reached.get(came.from)!;
      reached.set(cur, follow(came.edge, g.nodes[came.from], g.nodes[cur], came.edge.len, came.edge.crossing === "signals" ? { ...before, lights: before.lights + 1 } : before));
    }
    if (reached.get(cur)!.metres > MOST_M) continue;
    for (const id of g.nodes[cur].edges) {
      const e = g.edges[id];
      if (e === own || !usable(e, "foot") || !directionOk(e, cur, "foot")) continue;
      const next = e.a === cur ? e.b : e.a;
      const c = cost[cur] + edgeCost(g, e, cur, "foot", "fast", PLAIN_BELIEFS).cost;
      if (c >= cost[next]) continue;
      cost[next] = c;
      via.set(next, { edge: e, from: cur });
      open.add(next);
    }
  }

  let starts = ends;
  if (him) {
    const now = spot(him, 15);
    if (!now) return [];
    const { a, b, len } = now.edge;
    const [byA, byB] = [[a, now.t], [b, 1 - now.t]].map(([node, part]) => (reached.get(node)?.metres ?? Infinity) + part * len);
    const metres = now.edge === own ? dist2(now, here) : Math.min(byA, byB);
    if (metres === Infinity) return [];
    const seen = lineOfSight(w, eye, him);
    const bearing = seen ? NaN : (reached.get(byA < byB ? a : b)?.bearing ?? NaN);
    starts = [{ x: him.x, z: him.z, metres, hidden: !seen, bearing: Number.isNaN(bearing) ? headingOf(him.x - eye.x, him.z - eye.z) : bearing, lights: 0 }];
  }

  const price = (a: End, b: End) => {
    const back = Math.PI - Math.abs(angleDelta(a.bearing, b.bearing));
    const beside = facing === undefined ? 0 : Math.max(0, Math.abs(angleDelta(facing, a.bearing)) - 0.6);
    const seen = (e: End) => (e.hidden ? 0 : 40);
    return back * 16 + beside * 9 + seen(b) + (him ? 0 : seen(a)) + Math.abs(a.metres - 45) * 0.35 + Math.abs(b.metres - 35) * 0.35 + (a.lights + b.lights) * 25;
  };
  const pairs = starts.flatMap((a) => ends.map((b) => ({ a, b, cost: price(a, b) }))).sort((x, y) => x.cost - y.cost);
  const plain = ({ x, z, metres, hidden }: End): PastEnd => ({ x, z, metres, hidden });
  const out: WayPast[] = [];
  /** Past them, but on the other side of the street. */
  const across: WayPast[] = [];
  const close = (route: Route) => !route.steps.some((s) => s.edge.beside) || buildMovePath(w, route, { past: at }).path.project(at).d < CLOSE_M;
  for (const { a, b } of pairs.slice(0, 80)) {
    if (out.length >= most || out.length + across.length >= 3 * most) break;
    // The way from one to the other may lead round the block instead.
    const [from, to] = [spot(a, 15), spot(b, 15)];
    const route = from && to && dist2(a, b) > 12 && planRoute(g, from, to);
    if (route && distToRoute(g, route, at) < Math.max(PAST_M, here.d + 4) && !route.steps.some((s) => s.edge.throughHouse)) (close(route) ? out : across).push({ from: plain(a), to: plain(b), turns: false });
  }
  out.push(...across.slice(0, most - out.length));
  if (!out.length) for (const { a, b } of pairs.slice(0, most)) out.push({ from: plain(a), to: plain(b), turns: true });
  return out;
}
