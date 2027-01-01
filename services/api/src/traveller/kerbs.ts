/**
 * Where the roadway really ends and where the pavement runs.
 *
 * The map of the world draws a street as one line and often does not say whether it
 * has a pavement. Every Czech region keeps a technical map with each kerb in it, to
 * a hand's width, and the survey office shows all of them as one public plan: white
 * is roadway, pale yellow is pavement. Here that plan is read across every street.
 */
import type { Kerb, LatLng, OsmRaw, Side } from "@rundown/rungent-ai/traveller";
import { decodePlan } from "./png.js";
import { AGENT, boxAround, fewAtOnce, lngM, M_PER_LAT, pause, type Box } from "./sources.js";

export const KERB_CREDIT = "Kerbs and pavements: technical map of the Czech regions, © ČÚZK";
const PLAN = "https://dmvs.cuzk.gov.cz/api/wms/dtm_zps_plochy_bar?service=WMS&version=1.3.0&request=GetMap&layers=dopr_st&styles=&crs=EPSG:4326&format=image/png&transparent=true";
/** Side of a pixel, metres. */
const PX_M = 0.25;
/** One picture covers no more than this. */
const SHEET_M = 800;
/** So far to each side of the line he looks. */
const LOOK_M = 20;
/** A look across every so many metres. */
const EVERY_M = 2;
/** The line on the map may lie so far beside the real roadway. */
const BESIDE_M = 4;
/** Wider than this on one side is a side street or a car park, not this street. */
const WIDE_M = 13;
/** Between kerb and pavement there may be grass and trees. */
const VERGE_M = 7;
/** Less than this is no pavement but an edge. */
const LEAST_M = 0.75;
/** Of a whole square only the edge along the street counts. */
const MOST_M = 5;

const ROADWAY = 1;
const PAVEMENT = 2;
const OTHER = 3;
const meaning = (r: number, g: number, b: number, a: number) => (a < 128 ? 0 : Math.min(r, g) < 250 ? OTHER : b > 243 ? ROADWAY : b > 220 ? PAVEMENT : OTHER);

const STREETS = /^(primary|secondary|tertiary|unclassified|residential|living_street)(_link)?$/;

type Look = { road: number; from: number; to: number } | "open" | null;

/** What lies to one side: `at` tells what the plan shows so many pixels out, `start` is the last pixel known to be roadway. */
function side(at: (i: number) => number, start: number): Look {
  let end = start;
  for (let i = start + 1; i * PX_M < WIDE_M + 1; i++) {
    if (at(i) === ROADWAY) end = i;
    else if ((i - end) * PX_M > 0.5) break;
  }
  const road = (end + 0.5) * PX_M;
  if (road > WIDE_M) return "open";
  let first = -1;
  let last = -1;
  let other = 0;
  for (let i = end + 1; i * PX_M < road + VERGE_M + (first < 0 ? 0 : MOST_M + 2); i++) {
    const what = at(i);
    if (what === PAVEMENT) {
      if (first < 0) first = i;
      last = i;
    } else if (first >= 0 && (i - last) * PX_M > 0.3) {
      if ((last - first + 1) * PX_M >= LEAST_M) break;
      first = -1;
    }
    // Beyond another roadway lies the pavement of another street.
    other = what === ROADWAY ? other + PX_M : 0;
    if (other > 1.5) break;
  }
  const wide = first < 0 ? 0 : (last - first + 1) * PX_M;
  return wide < LEAST_M ? { road, from: 0, to: 0 } : { road, from: (first - 0.5) * PX_M, to: (first - 0.5) * PX_M + Math.min(wide, MOST_M) };
}

interface Cut {
  way: number;
  /** the point on the map where this stretch of the street begins */
  start: number;
  at: LatLng;
  /** unit vector to the right, metres east and north */
  east: number;
  north: number;
  left: Look;
  right: Look;
}

/** `wanted`: only the stretches that begin there. */
export async function kerbsOf(osm: OsmRaw, wanted: (p: LatLng) => boolean = () => true): Promise<Kerb[]> {
  const nodes = new Map<number, LatLng>();
  for (const e of osm.elements) if (e.type === "node" && e.lat !== undefined && e.lon !== undefined) nodes.set(e.id, { lat: e.lat, lng: e.lon });
  const cuts: Cut[] = [];
  for (const w of osm.elements) {
    if (w.type !== "way" || !w.nodes || !STREETS.test(w.tags?.highway ?? "") || (w.tags!.tunnel && w.tags!.tunnel !== "no")) continue;
    for (let i = 0; i + 1 < w.nodes.length; i++) {
      const [a, b] = [nodes.get(w.nodes[i]), nodes.get(w.nodes[i + 1])];
      if (!a || !b || !wanted(a)) continue;
      const k = lngM(a.lat);
      const [dx, dy] = [(b.lng - a.lng) * k, (b.lat - a.lat) * M_PER_LAT];
      const len = Math.hypot(dx, dy);
      const n = Math.max(1, Math.round(len / EVERY_M));
      for (let j = 0; len > 0.3 && j < n; j++) {
        const at = { lat: a.lat + ((b.lat - a.lat) * (j + 0.5)) / n, lng: a.lng + ((b.lng - a.lng) * (j + 0.5)) / n };
        cuts.push({ way: w.id, start: w.nodes[i], at, east: dy / len, north: -dx / len, left: null, right: null });
      }
    }
  }
  const sheets = new Map<string, Cut[]>();
  for (const c of cuts) {
    const row = Math.floor((c.at.lat * M_PER_LAT) / SHEET_M);
    const key = `${row}_${Math.floor((c.at.lng * lngM((row * SHEET_M) / M_PER_LAT)) / SHEET_M)}`;
    const list = sheets.get(key);
    if (list) list.push(c);
    else sheets.set(key, [c]);
  }
  await fewAtOnce([...sheets.values()], 3, async (list) => {
    const box = boxAround(list.map((c) => c.at), LOOK_M + 2);
    const plan = await sheet(box);
    for (const c of list) {
      const east = c.east / lngM(c.at.lat);
      const north = c.north / M_PER_LAT;
      const at = (i: number) => plan(c.at.lat + north * i * PX_M, c.at.lng + east * i * PX_M);
      let on = 0;
      for (let i = 0; i * PX_M <= BESIDE_M && at(on) !== ROADWAY; i++) on = at(i) === ROADWAY ? i : at(-i) === ROADWAY ? -i : 0;
      if (at(on) !== ROADWAY) continue;
      c.right = side(at, on);
      c.left = side((i) => at(-i), -on);
    }
  });
  return stretches(cuts);
}

const middle = (v: number[]) => v.sort((a, b) => a - b)[v.length >> 1];
const dm = (v: number) => Math.round(v * 10) / 10;

/** All looks across one stretch, put together. */
function stretches(cuts: readonly Cut[]): Kerb[] {
  const out: Kerb[] = [];
  for (let i = 0, j = 0; i < cuts.length; i = j) {
    while (j < cuts.length && cuts[j].way === cuts[i].way && cuts[j].start === cuts[i].start) j++;
    const own = cuts.slice(i, j);
    const sum = (k: "left" | "right"): Side | 0 => {
      const seen = own.map((c) => c[k]).filter((s) => s !== null && s !== "open");
      if (!seen.length) return 0;
      const walk = seen.filter((s) => s.to);
      const road = dm(middle(seen.map((s) => s.road)));
      return walk.length * 2 >= seen.length ? [road, dm(middle(walk.map((s) => s.from))), dm(middle(walk.map((s) => s.to)))] : [road, 0, 0];
    };
    const [left, right] = [sum("left"), sum("right")];
    if (left || right) out.push([cuts[i].way, cuts[i].start, left, right]);
  }
  return out;
}

/** The plan of a piece of land: what is at a spot on it. */
async function sheet(box: Box): Promise<(lat: number, lng: number) => number> {
  const cols = Math.ceil(((box.east - box.west) * lngM((box.north + box.south) / 2)) / PX_M);
  const rows = Math.ceil(((box.north - box.south) * M_PER_LAT) / PX_M);
  let last = "";
  for (let round = 0; round < 3; round++) {
    if (round) await pause(600 * 2 ** round);
    try {
      const res = await fetch(`${PLAN}&bbox=${box.south},${box.west},${box.north},${box.east}&width=${cols}&height=${rows}`, { headers: AGENT, signal: AbortSignal.timeout(25_000) });
      const buf = Buffer.from(await res.arrayBuffer());
      if (res.ok && /png/.test(res.headers.get("content-type") ?? "")) {
        const plan = decodePlan(buf, meaning);
        return (lat, lng) => {
          const c = Math.floor(((lng - box.west) / (box.east - box.west)) * cols);
          const r = Math.floor(((box.north - lat) / (box.north - box.south)) * rows);
          return c < 0 || r < 0 || c >= cols || r >= rows ? 0 : plan.at[r * cols + c];
        };
      }
      last = `it answered ${res.status}`;
    } catch (e) {
      last = e instanceof Error ? e.message : String(e);
    }
  }
  throw new Error(`the technical map does not help: ${last}`);
}
