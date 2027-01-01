/**
 * On which side of each street he walks.
 *
 * Nobody changes sides at every corner. People stay on their pavement, cross where
 * it ends or where the way leads over, and rather at a crossing or in a quiet side
 * street than in the middle of a main road.
 */
import { angleDelta, closestOnSegment, dist2, headingOf, rightOf, type Vec2 } from "./geo.js";
import { paved, walkLine, type Side } from "./kerbs.js";
import type { GEdge, NavGraph } from "./navgraph.js";
import type { RouteStep } from "./planner.js";

/** One way to walk along a stretch: metres beside its middle, to the right if positive, and by how many metres he would rather walk than do that. */
export interface Track {
  off: number;
  cost: number;
}

/** What has a say in it: where he comes from, where he ends, and who waits for him to come past. */
export interface Wishes {
  from?: Vec2;
  to?: Vec2;
  past?: Vec2;
}

/** People walk a little inside the edge of a road. */
const EDGE_M = 0.6;
/** Further beside the middle than this is one side of the street. */
const BESIDE_M = 0.5;
/** So far before and after them he had better be on their side already. */
const IN_SIGHT_M = 60;

/** To his right (1) or to his left (-1), as he goes along this piece of street. */
export const sideOf = (e: GEdge, forwards: boolean, side: 1 | -1): Side | 0 | undefined => e.beside?.[(side > 0) === forwards ? 1 : 0];

/** The ways to walk along a street that has been measured, the best one first. */
export function tracksBeside(e: GEdge, forwards: boolean, metres: number): Track[] {
  const both = ([1, -1] as const).map((k) => ({ k, s: sideOf(e, forwards, k) }));
  const some = both.some(({ s }) => paved(s));
  return both
    .map(({ k, s }): Track => {
      if (paved(s)) return { off: k * walkLine(s), cost: 0 };
      const edge = Math.max(0.3, Math.min(s ? s[0] : Infinity, e.width / 2 + 1.5) - EDGE_M);
      // Without any pavement people walk where they see the cars come.
      return { off: k * edge, cost: metres * (some ? 0.7 : k > 0 ? 0.05 : 0) };
    })
    .sort((a, b) => a.cost - b.cost);
}

/** How many metres he would walk not to have to cross this one. */
function dread(e: GEdge): number {
  if (e.kind === "living") return 4;
  if (e.kind === "service") return 1.5;
  if (e.kind !== "road") return 0;
  const h = e.way?.tags.highway ?? "";
  return /^(primary|secondary|trunk)/.test(h) ? 40 : h.startsWith("tertiary") ? 20 : 10;
}

const turn = (a: number) => ((a % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);

/** One track for each step, so that he crosses as seldom and as well as he can. */
export function chooseSides(g: NavGraph, steps: readonly RouteStep[], tracks: readonly Track[][], { from, to, past }: Wishes = {}): number[] {
  const { nodes, edges } = g;
  const bearing = (at: number, e: GEdge) => {
    const [a, b] = [nodes[at], nodes[e.a === at ? e.b : e.a]];
    return headingOf(b.x - a.x, b.z - a.z);
  };
  const side = (off: number) => (Math.abs(off) < BESIDE_M ? 0 : Math.sign(off));
  /** Metres to the right of this step's middle. */
  const beside = (st: RouteStep, p: Vec2) => {
    const [a, b] = [nodes[st.from], nodes[st.to]];
    const r = rightOf(headingOf(b.x - a.x, b.z - a.z));
    return (p.x - a.x) * r.x + (p.z - a.z) * r.z;
  };
  const wrong = (st: RouteStep, off: number, p: Vec2 | undefined) => {
    if (!p || !side(off)) return 0;
    const own = beside(st, p);
    return Math.abs(own) > BESIDE_M && Math.abs(own) < 25 && Math.sign(own) !== side(off) ? dread(st.edge) : 0;
  };

  /** What he has to cross at a corner, from one side of the street he comes along to one side of the next. */
  const crossing = (before: RouteStep, off: number, next: RouteStep, on: number): number => {
    const n = nodes[next.from];
    const [p, q] = [bearing(n.id, before.edge), bearing(n.id, next.edge)];
    // Seen from the corner, the right-hand side of a street he comes along lies just before it, and of one he leaves by just after it.
    const tiny = 1e-4;
    const start = p - tiny * side(off);
    const round = turn(q + tiny * side(on) - start);
    let one = 0;
    let other = 0;
    for (const id of n.edges) {
      const e = edges[id];
      const cost = dread(e);
      if (!cost) continue;
      if (turn(bearing(n.id, e) - start) < round) one += cost;
      else other += cost;
    }
    return Math.min(one, other) * (n.crossing ? 0.4 : 1);
  };

  const wish = steps.map((st, k) => tracks[k].map(({ off }) => (k === 0 ? wrong(st, off, from) : 0) + (k === steps.length - 1 ? wrong(st, off, to) : 0)));
  if (past) {
    const near = steps.map((st) => closestOnSegment(past, nodes[st.from], nodes[st.to]).d);
    const at = near.indexOf(Math.min(...near));
    const own = near[at] < 20 ? beside(steps[at], past) : 0;
    if (Math.abs(own) > BESIDE_M)
      steps.forEach((st, k) => {
        const mid = { x: (nodes[st.from].x + nodes[st.to].x) / 2, z: (nodes[st.from].z + nodes[st.to].z) / 2 };
        if (dist2(mid, past) > IN_SIGHT_M) return;
        tracks[k].forEach(({ off }, i) => {
          if (side(off) && side(off) !== Math.sign(own)) wish[k][i] += k === at ? 60 : st.edge.len * 0.15;
        });
      });
  }

  let sum: number[] = [];
  const back: number[][] = [];
  steps.forEach((st, k) => {
    const came: number[] = [];
    sum = tracks[k].map(({ off, cost }, i) => {
      let least = k ? Infinity : 0;
      tracks[k - 1]?.forEach((l, j) => {
        const c = sum[j] + crossing(steps[k - 1], l.off, st, off);
        if (c < least - 1e-9) [least, came[i]] = [c, j];
      });
      return least + cost + wish[k][i];
    });
    back.push(came);
  });
  const out = new Array<number>(steps.length);
  let i = sum.indexOf(Math.min(...sum));
  for (let k = steps.length - 1; k >= 0; k--) {
    out[k] = tracks[k][i].off;
    i = back[k][i];
  }
  return out;
}

/** Does the street simply go on here, so that the pavement does, too? */
export function carriesOn(g: NavGraph, a: RouteStep, b: RouteStep): boolean {
  const way = ({ from, to }: RouteStep) => headingOf(g.nodes[to].x - g.nodes[from].x, g.nodes[to].z - g.nodes[from].z);
  return Math.abs(angleDelta(way(a), way(b))) < 0.5;
}
