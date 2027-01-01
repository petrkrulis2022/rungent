/**
 * Streets as they were measured: how far the roadway reaches to each side, and
 * where the pavement runs beside it.
 *
 * The map draws a street as one line and often forgets to say that it has a
 * pavement. Where a survey knows every kerb, he walks on the real one and not
 * along the edge of the road.
 */
import { clamp } from "./geo.js";
import type { Way } from "./osm.js";

/** One side of a street, metres from its line on the map: the end of the roadway, and the pavement from here to there, 0 if there is none. */
export type Side = readonly [road: number, from: number, to: number];
/** Both sides as seen along the street. 0 = nobody could tell. */
export type Sides = readonly [left: Side | 0, right: Side | 0];
/** One stretch of a street: the way on the map, and the point on it where the stretch begins. */
export type Kerb = readonly [way: number, start: number, left: Side | 0, right: Side | 0];

/** Where a side street opens, nobody can say where the kerb is. Up to here the pavement is taken to carry on. */
const MOUTH_M = 30;
/** The same where a drive or a gate cuts through it. */
const DRIVE_M = 12;
/** A pavement at the very end of a street that stops so close to the corner goes on up to it. */
const CORNER_M = 6;
/** People keep to the middle of a pavement, but not further than this from the kerb. */
const MOST_IN_M = 2.2;
const LEAST_IN_M = 0.6;

export const paved = (s: Side | 0 | undefined): s is Side => !!s && s[2] > 0;
/** Metres from the line of the street to where people walk on this side of it. */
export const walkLine = ([, from, to]: Side): number => from + clamp((to - from) / 2, LEAST_IN_M, MOST_IN_M);

/** What was measured, for looking up one stretch of a street. */
export const kerbIndex = (kerbs: readonly Kerb[]): ReadonlyMap<string, Sides> => new Map(kerbs.map(([way, start, left, right]) => [`w${way}:${start}`, [left, right]]));

export interface Measured {
  /** one for each stretch of the street */
  sides: Sides[];
  widths: number[];
  /** Most of it has a pavement on one side at least. */
  paved: boolean;
}

/** Both sides of every stretch of a street, gaps closed, or null if nobody has measured it. `lens`: metres of each stretch. */
export function measuredStreet(w: Way, lens: readonly number[], index: ReadonlyMap<string, Sides>): Measured | null {
  const seen = lens.map((_, i) => index.get(`${w.id}:${w.nodes[i]}`));
  if (!seen.some(Boolean)) return null;
  const half = w.width / 2;
  const [left, right] = ([0, 1] as const).map((k) => {
    const tagged = w.sidewalk === "both" || w.sidewalk === (k ? "right" : "left");
    return closed(seen.map((s) => s?.[k] ?? 0), lens).map((s): Side | 0 => {
      if (paved(s) || !tagged) return s;
      // Somebody saw a pavement there. Where it runs is a guess, then.
      const road = s ? Math.min(s[0], half + 2) : half;
      return [road, road + 0.1, road + 1.9];
    });
  });
  const sides = left.map((l, i): Sides => [l, right[i]]);
  const metres = (of: (s: Sides) => boolean) => lens.reduce((sum, m, i) => sum + (of(sides[i]) ? m : 0), 0);
  return {
    sides,
    widths: sides.map(([l, r]) => driven(w.width, l, r)),
    paved: metres(([l, r]) => paved(l) || paved(r)) > 0.5 * metres(() => true),
  };
}

/**
 * How wide the street is for whoever drives there. The line on the map follows the
 * lanes, and beside them cars are parked: the nearer kerb says more than the other.
 */
function driven(usual: number, left: Side | 0, right: Side | 0): number {
  const reach = Math.min(left ? left[0] : Infinity, right ? right[0] : Infinity);
  return reach === Infinity ? usual : clamp(2 * reach, Math.min(3, usual), Math.max(8, 1.5 * usual));
}

/** One side of a street with its gaps closed. */
function closed(side: ReadonlyArray<Side | 0>, lens: readonly number[]): Array<Side | 0> {
  const out = [...side];
  const close = (gap: (s: Side | 0) => boolean, fill: (metres: number, before: Side | 0 | undefined, after: Side | 0 | undefined) => Side | 0 | null) => {
    for (let i = 0, j = 0; i < out.length; i = j) {
      let metres = 0;
      const open = gap(out[i]);
      for (j = i; j < out.length && gap(out[j]) === open; j++) metres += lens[j];
      const s = open ? fill(metres, out[i - 1], out[j]) : null;
      if (s) out.fill(s, i, j);
    }
  };
  // The mouth of a side street: straight across from pavement to pavement.
  close(
    (s) => s === 0,
    (metres, before, after) => {
      const beside = [before, after].filter((s) => s !== undefined && s !== 0);
      const walks = beside.filter(paved);
      if (metres > MOUTH_M || !beside.length) return null;
      return walks.length === beside.length || (walks.length && metres < DRIVE_M) ? between(walks) : beside.find((s) => !paved(s))!;
    },
  );
  close(
    (s) => s !== 0 && !paved(s),
    (metres, before, after) => {
      if (paved(before) && paved(after)) return metres <= DRIVE_M ? between([before, after]) : null;
      const end = before === undefined ? after : after === undefined ? before : 0;
      return paved(end) && metres <= CORNER_M ? end : null;
    },
  );
  // A short piece far off the pavement before and after it was seen wrongly.
  return out.map((s, i) => {
    const [before, after] = [out[i - 1], out[i + 1]];
    if (!paved(s) || !paved(before) || !paved(after) || lens[i] > DRIVE_M) return s;
    const mean = between([before, after]);
    return Math.abs(walkLine(before) - walkLine(after)) < 2 && Math.abs(walkLine(s) - walkLine(mean)) > 1.5 ? mean : s;
  });
}

const between = (all: readonly Side[]): Side => [0, 1, 2].map((k) => all.reduce((sum, s) => sum + s[k], 0) / all.length) as unknown as Side;
