/**
 * Getting a bike past something by hand. On the saddle it takes a few metres to
 * swing out; pushing it takes none: turn the bike where it stands, push it along,
 * turn it back into the street and get on again.
 */
import { angleDelta, dist2, forward, headingOf, lerp, type Vec2 } from "./geo.js";
import type { CarPose } from "./turning.js";

/** On which side of the bike he walks: 1 = left, -1 = right. */
export type Side = 1 | -1;

/** A place where he could get on again: so far along his way and beside its middle, and how little he would like it there. */
export interface Rejoin extends CarPose {
  s: number;
  d: number;
  cost: number;
}

/** What he can tell about the place. */
export interface Site {
  /** Out in the open, out of the question, or so tight that it depends on how the bike points. */
  at: (p: Vec2) => "open" | "tight" | "no";
  /** Is there room at such a tight place for the bike, and for him beside it? */
  fits: (p: CarPose, side: Side) => boolean;
  /** Is that in the street, so that he might get on there? */
  end: (p: Vec2) => Rejoin | null;
  /** And could he then ride on? Asked only when he gets that far in his head. */
  rides: (from: Rejoin) => boolean;
}

/** Straight on to the next place, or straight back to it with the bike pointing the other way. */
export type Stretch = Vec2 & { back: boolean };

/** How the bike points on the way from one place to the next. */
export const pointing = (from: Vec2, to: Stretch): number => (to.back ? headingOf(from.x - to.x, from.z - to.z) : headingOf(to.x - from.x, to.z - from.z));

export interface Push {
  side: Side;
  /** The bike is turned on the spot between two of these. */
  way: Stretch[];
  end: Rejoin;
  /** What it takes him, in metres of pushing. */
  cost: number;
}

/** He tries it out in his head on a grid like this, with the bike pointing in one of eight directions. */
const GRID = 0.35;
const EIGHTH = Math.PI / 4;
/** Turning it by a radian takes as long as pushing it this far, and so does every start and stop. */
const TURN_M = 0.6;
const STOP_M = 0.4;
/** Backwards is awkward. */
const BACK = 1.7;
/** So many cells he looks ahead, back and to either side: 15 m, 3 m and 7.5 m. */
const AHEAD = 43;
const BEHIND = 9;
const ASIDE = 21;
const LONG = BEHIND + AHEAD + 1;
const CELLS = (2 * ASIDE + 1) * LONG;
/** The other side of the bike has to be better by that much. */
const RATHER = 0.5;

interface Node {
  /** grid cell: to the right of where he stands, and along the street */
  x: number;
  z: number;
  /** where the bike points, in eighths */
  k: number;
  cost: number;
  /** the least it can take in the end */
  least: number;
  from: Node | null;
  back: boolean;
}

/**
 * The quickest way from `from` to a place where he can ride on. The street runs
 * in the direction `street` there. `sides`: where he may walk, his favourite first.
 */
export function pushRound(from: CarPose, street: number, sides: readonly Side[], site: Site): Push | null {
  const push = look(from, street, sides, site);
  if (push) return push;
  // Hemmed in: pull it straight back as far as that goes, and look again from there.
  const f = forward(from.heading);
  const at = (m: number) => ({ x: from.x - f.x * m, z: from.z - f.z * m, heading: from.heading });
  let m = 0;
  while (m < 1.8 && free(site, at(m + 0.2), sides[0])) m += 0.2;
  const rest = m > 0.3 ? look(at(m), street, sides, site) : null;
  return rest && { ...rest, way: [{ x: at(m).x, z: at(m).z, back: true }, ...rest.way], cost: rest.cost + m * BACK };
}

const free = (site: Site, p: CarPose, side: Side) => {
  const kind = site.at(p);
  return kind === "open" || (kind === "tight" && site.fits(p, side));
};

function look(from: CarPose, street: number, sides: readonly Side[], site: Site): Push | null {
  const f = forward(street);
  const place = (x: number, z: number): Vec2 => ({ x: from.x + (f.x * z - f.z * x) * GRID, z: from.z + (f.z * z + f.x * x) * GRID });
  const cell = (x: number, z: number) => (x + ASIDE) * LONG + z + BEHIND;
  const inside = (x: number, z: number) => Math.abs(x) <= ASIDE && z >= -BEHIND && z <= AHEAD;

  /** What every place is like: 1 = open, 2 = tight, 3 = no. 0 = he has not looked yet. */
  const kinds = new Uint8Array(CELLS);
  const kindAt = (x: number, z: number) => (kinds[cell(x, z)] ||= { open: 1, tight: 2, no: 3 }[site.at(place(x, z))]);
  // How far it is from everywhere to the nearest place where he might get on, as the crow flies.
  const ends: Array<Rejoin | null> = new Array(CELLS).fill(null);
  const rides = new Map<Rejoin, boolean>();
  const togo = new Float64Array(CELLS).fill(Infinity);
  const wave = new Heap<{ x: number; z: number; least: number }>();
  for (let x = -ASIDE; x <= ASIDE; x++)
    for (let z = -BEHIND; z <= AHEAD; z++) {
      const end = x || z ? (ends[cell(x, z)] = site.end(place(x, z))) : null;
      if (end) wave.push({ x, z, least: (togo[cell(x, z)] = end.cost) });
    }
  for (let q = wave.pop(); q; q = wave.pop()) {
    if (q.least > togo[cell(q.x, q.z)]) continue;
    for (let dx = -1; dx <= 1; dx++)
      for (let dz = -1; dz <= 1; dz++) {
        const [x, z] = [q.x + dx, q.z + dz];
        const least = q.least + GRID * Math.hypot(dx, dz);
        if (!inside(x, z) || least >= togo[cell(x, z)]) continue;
        wave.push({ x, z, least: (togo[cell(x, z)] = least) });
      }
  }
  if (togo[cell(0, 0)] === Infinity) return null;

  let best: Push | null = null;
  for (const side of sides) {
    const push = search(side, (best?.cost ?? Infinity) - (best ? RATHER : 0));
    if (push) best = push;
  }
  return best;

  function search(side: Side, limit: number): Push | null {
    const heading = (k: number) => street + k * EIGHTH;
    const room = (p: CarPose) => free(site, p, side);
    /** For every place and sixteenth of a turn: 1 = it fits, 2 = it does not. */
    const known = new Uint8Array(CELLS * 16);
    /** `k` may lie half way between two directions. */
    const stands = (x: number, z: number, k: number) => {
      const kind = kindAt(x, z);
      if (kind !== 2) return kind === 1;
      const i = cell(x, z) * 16 + ((k * 2 + 16) & 15);
      known[i] ||= site.fits({ ...place(x, z), heading: heading(k) }, side) ? 1 : 2;
      return known[i] === 1;
    };
    const done = new Uint8Array(CELLS * 8);
    const isDone = (x: number, z: number, k: number) => done[cell(x, z) * 8 + k] === 1;
    const open = new Heap<Node>();
    const add = (n: Omit<Node, "least">) => {
      const least = n.cost + togo[cell(n.x, n.z)];
      if (least < limit) open.push({ ...n, least });
    };
    for (let k = 0; k < 8; k++) if (turns(room, from, from.heading, heading(k))) add({ x: 0, z: 0, k, cost: Math.abs(angleDelta(from.heading, heading(k))) * TURN_M + STOP_M, from: null, back: false });

    let last: { node: Node; end: Rejoin } | null = null;
    for (let node = open.pop(); node && node.least < limit; node = open.pop()) {
      const { x, z, k } = node;
      if (isDone(x, z, k)) continue;
      done[cell(x, z) * 8 + k] = 1;

      const end = ends[cell(x, z)];
      const cost = end ? node.cost + Math.abs(angleDelta(heading(k), end.heading)) * TURN_M + end.cost : Infinity;
      if (end && cost < limit) {
        if (!rides.has(end)) rides.set(end, site.rides(end));
        if (rides.get(end) && turns(room, place(x, z), heading(k), end.heading)) [last, limit] = [{ node, end }, cost];
      }

      const dx = Math.round(Math.sin(k * EIGHTH));
      const dz = Math.round(Math.cos(k * EIGHTH));
      for (const back of [false, true]) {
        const i = x + (back ? -dx : dx);
        const j = z + (back ? -dz : dz);
        if (!inside(i, j) || isDone(i, j, k) || !stands(i, j, k)) continue;
        const change = node.from && node.from.k === k && node.back !== back;
        add({ x: i, z: j, k, cost: node.cost + GRID * Math.hypot(dx, dz) * (back ? BACK : 1) + (change ? STOP_M : 0), from: node, back });
      }
      for (const turn of [1, -1]) {
        const to = (k + turn + 8) % 8;
        // Half way round it has to fit in as well.
        if (isDone(x, z, to) || !stands(x, z, to) || !stands(x, z, k + turn / 2)) continue;
        add({ x, z, k: to, cost: node.cost + EIGHTH * TURN_M + STOP_M / 2, from: node, back: false });
      }
    }
    if (!last) return null;

    const nodes: Node[] = [];
    for (let q: Node | null = last.node; q; q = q.from) nodes.unshift(q);
    const way: Stretch[] = [];
    /** Which way the last stretch went. Turning the bike ends it. */
    let run = "";
    nodes.forEach((q, i) => {
      const p = nodes[i - 1];
      const goes = !p || (p.x === q.x && p.z === q.z) ? "" : `${q.k}${q.back}`;
      if (goes && goes === run) way.pop();
      if (goes) way.push({ ...place(q.x, q.z), back: q.back });
      run = goes;
    });
    return { side, way: straighten(from, way, last.end, room), end: last.end, cost: limit };
  }
}

/** The same way with no more corners than it takes: he goes straight to the furthest one he can reach. */
function straighten(from: CarPose, way: Stretch[], end: CarPose, free: (p: CarPose) => boolean): Stretch[] {
  const out: Stretch[] = [];
  let here: CarPose = from;
  for (let i = 0; i < way.length; i++) {
    const stop = way.findIndex((p, k) => k >= i && p.back);
    for (let to = stop < 0 ? way.length - 1 : stop - 2; to > i; to--) {
      const h = pointing(here, way[to]);
      const next = to === way.length - 1 ? end.heading : pointing(way[to], way[to + 1]);
      if (dist2(here, way[to]) < 0.2 || !turns(free, here, here.heading, h) || !rolls(free, here, way[to], h) || !turns(free, way[to], h, next)) continue;
      i = to;
      break;
    }
    out.push(way[i]);
    here = { x: way[i].x, z: way[i].z, heading: pointing(here, way[i]) };
  }
  return out;
}

/** Can the bike be turned there from one direction to the other, the short way round? */
function turns(free: (p: CarPose) => boolean, at: Vec2, a: number, b: number): boolean {
  const off = angleDelta(a, b);
  const n = Math.ceil(Math.abs(off) / 0.27);
  for (let i = 1; i <= n; i++) if (!free({ x: at.x, z: at.z, heading: a + (off * i) / n })) return false;
  return true;
}

/** Can it be pushed straight from one place to the other? */
function rolls(free: (p: CarPose) => boolean, a: Vec2, b: Vec2, heading: number): boolean {
  const n = Math.max(1, Math.ceil(dist2(a, b) / 0.16));
  for (let i = 1; i <= n; i++) if (!free({ x: lerp(a.x, b.x, i / n), z: lerp(a.z, b.z, i / n), heading })) return false;
  return true;
}

/** Gives back the most promising first. */
class Heap<T extends { least: number }> {
  private readonly a: T[] = [];

  push(n: T) {
    const { a } = this;
    let i = a.push(n) - 1;
    while (i > 0) {
      const up = (i - 1) >> 1;
      if (a[up].least <= a[i].least) break;
      [a[up], a[i]] = [a[i], a[up]];
      i = up;
    }
  }

  pop(): T | undefined {
    const { a } = this;
    const top = a[0];
    const last = a.pop();
    if (!last || !a.length) return top;
    a[0] = last;
    for (let i = 0; ; ) {
      const l = 2 * i + 1;
      let least = i;
      if (l < a.length && a[l].least < a[least].least) least = l;
      if (l + 1 < a.length && a[l + 1].least < a[least].least) least = l + 1;
      if (least === i) return top;
      [a[least], a[i]] = [a[i], a[least]];
      i = least;
    }
  }
}
