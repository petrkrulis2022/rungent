/**
 * A strip of city along the way of a long trip, out of small squares. Whatever is
 * not on the disk yet is fetched, measured and kept.
 */
import fs from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { gunzip, gzip } from "node:zlib";
import { parseOsm, type Kerb, type LatLng, type OsmRaw, type TravelMode } from "@rundown/rungent-ai/traveller";
import { courses } from "./course.js";
import { kerbsOf } from "./kerbs.js";
import { czech, czechDecks, czechGround, czechRoofs, fetchOsm, fewAtOnce, LASER, packGround, unpackGround, unpackHeights, worldTiles, type Box, type Deck, type GroundData, type Roof } from "./sources.js";
import { along, around, blocksOf, boundsOf, boxOf, cornerOf, groundOver, grown, join, metres, PX, sampled, share, sizeOf, tileAt, tilesOf, type Block, type Tiles } from "./tiles.js";

/** So far to each side of the way he may look for a better one. */
const BESIDE_M: Record<TravelMode, number> = { foot: 300, bike: 250, car: 250 };
/** At a stop he looks for the door, a place to park, or just around. */
const STOP_M = 450;
/** Further than this he only walks if he is told to. */
const WALK_M = 8000;
/** Straight from stop to stop, all together. */
export const FAR_M = 16_000;
/** More city than this at once is too much for this server and for the screen. */
const MOST_KM2 = 34;
/** The hills go on for so many squares beyond the last house. */
const HILLS = 2;
/** One question to a public map server covers no more than this. */
const ASK_KM2 = 6.5;

export interface Route {
  tiles: Tiles;
  /** The lines it was cut along. */
  lines: LatLng[][];
  /** One of them is a way to walk. */
  walk: boolean;
}

/** Which part of the city a trip through all these stops needs. */
export async function routeFor(stops: readonly LatLng[], walk: boolean): Promise<Route> {
  const straight = stops.reduce((sum, p, i) => (i ? sum + metres(stops[i - 1], p) : 0), 0);
  const found = await courses(stops, walk || straight < WALK_M ? ["foot", "bike", "car"] : ["bike", "car"]);
  // Nobody answers: then straight ahead, with more room for the way he will find.
  const lines: Array<[LatLng[], number]> = found.size ? [...found].map(([mode, line]) => [line, BESIDE_M[mode]]) : [[[...stops], 600]];
  for (const less of [1, 0.6]) {
    const tiles = new Set(lines.flatMap(([line, m]) => [...along(line, m * less)]).concat(stops.flatMap((p) => around(p, STOP_M))));
    if (sizeOf(tiles) <= MOST_KM2) return { tiles, lines: lines.map(([line]) => line), walk: walk || !found.size || found.has("foot") };
  }
  throw new Error("That way leads through more of the city than I can take in at once. Send him there in two parts.");
}

/** Can he get from stop to stop on this strip without a long way round? */
export function covers(r: Route, stops: readonly LatLng[], marginM: number, walk = false): boolean {
  if (walk && !r.walk) return false;
  if (!stops.every((p) => around(p, marginM).every((t) => r.tiles.has(t)))) return false;
  return stops.every((b, i) => {
    if (!i) return true;
    const a = stops[i - 1];
    const direct = metres(a, b);
    return along([a, b], 60).size === [...along([a, b], 60)].filter((t) => r.tiles.has(t)).length || r.lines.some((line) => betweenOn(line, a, b) < 1.5 * direct + 400);
  });
}

/** How long the line is between the spots closest to a and to b. */
function betweenOn(line: readonly LatLng[], a: LatLng, b: LatLng): number {
  const on = [a, b].map((p) => {
    let best = Infinity;
    let at = 0;
    let s = 0;
    line.forEach((q, i) => {
      if (i) s += metres(line[i - 1], q);
      const d = metres(p, q);
      if (d < best) [best, at] = [d, s];
    });
    return { best, at };
  });
  return on.some((o) => o.best > 700) ? Infinity : Math.abs(on[0].at - on[1].at) + on[0].best + on[1].best;
}

export interface Strip {
  box: Box;
  osm: OsmRaw;
  heights: (p: LatLng) => number;
  known: (p: LatLng) => boolean;
  precise: boolean;
  source: string;
  credit: string;
  decks: Deck[];
  roofs: Roof[];
  kerbs: Kerb[];
}

/** `allow` says no when the public servers have been asked too often. */
export async function loadStrip({ tiles }: Route, dir: string, onStatus: (text: string) => void, allow: (questions: number) => void): Promise<Strip> {
  const disk = new Shelf(path.join(dir, "tiles"));
  const maps = await disk.all<OsmRaw>("map", tiles);
  const missing = [...tiles].filter((t) => !maps.has(t));
  const asks = questions(missing);
  allow(asks.length);
  const quit = new AbortController();
  // When one half fails, the other must not go on asking public servers for nothing.
  const [, ground] = await Promise.all([
    (async () => {
      let done = 0;
      const tell = () => onStatus(asks.length > 1 ? `Fetching the street map, ${done + 1} of ${asks.length}` : "Fetching the street map");
      if (asks.length) tell();
      await fewAtOnce(asks, 2, async (blocks) => {
        const mine = new Set(blocks.flatMap(tilesOf));
        const parts = share(await fetchOsm(blocks.map(boxOf), onStatus, quit.signal, true), mine);
        for (const [t, part] of parts) maps.set(t, part);
        await disk.keep("map", parts);
        if (++done < asks.length) tell();
      });
    })(),
    groundFor(grown(tiles, HILLS), disk),
  ]).finally(() => quit.abort());

  const osm = join([...tiles].map((t) => maps.get(t)!));
  const box = boundsOf(tiles);
  const heights = groundOver(ground.heights);
  const precise = [...tiles].every((t) => ground.laser.has(t));
  const known = (p: LatLng) => tiles.has(tileAt(p));
  const [built, kerbs] = await Promise.all([precise ? measured(tiles, osm, box, heights, disk, onStatus) : [], czech(box) ? pavements(tiles, osm, disk, onStatus) : []]);
  return { box, osm, heights, known, precise, source: precise ? LASER : ground.source, credit: ground.credit, decks: built.flatMap((b) => b.decks), roofs: built.flatMap((b) => b.roofs), kerbs };
}

/** As few questions as the servers can answer in a few seconds each. */
function questions(tiles: readonly number[]): Block[][] {
  const out: Block[][] = [];
  let room = 0;
  for (const b of blocksOf(tiles, 5)) {
    const size = sizeOf(new Set(tilesOf(b)));
    if (size > room || !out.length) {
      out.push([]);
      room = ASK_KM2;
    }
    out[out.length - 1].push(b);
    room -= size;
  }
  return out;
}

async function groundFor(tiles: Tiles, disk: Shelf): Promise<{ heights: Map<number, Float32Array>; laser: Set<number>; source: string; credit: string }> {
  const kept = await disk.all<GroundData>("ground", tiles);
  const missing = [...tiles].filter((t) => !kept.has(t));
  const fresh = new Map<number, GroundData>();
  const pack = (b: Block, at: (p: LatLng) => number, from: GroundData) => {
    for (const [t, h] of sampled(b, at)) fresh.set(t, packGround(h, PX, PX, from.source, from.credit));
  };
  let store = true;
  if (missing.length && czech(boundsOf(tiles))) {
    try {
      await fewAtOnce(blocksOf(missing, 4), 3, async (b) => {
        // A little more than the block, so that the last heights lie between two known ones.
        const box = boxOf({ x: b.x - 0.1, y: b.y - 0.1, w: b.w + 0.2, h: b.h + 0.2 });
        const g = await czechGround(box);
        pack(b, unpackGround(box, g), g);
      });
    } catch (e) {
      console.warn("[traveller] laser survey not available here, using worldwide tiles:", e instanceof Error ? e.message : e);
      // Only for today: tomorrow the survey office may answer again.
      store = false;
    }
  }
  const rest = missing.filter((t) => !fresh.has(t));
  await fewAtOnce(blocksOf(rest, 8), 2, async (b) => {
    // Houses are taken off by looking at what is around them.
    const box = boxOf({ x: b.x - 0.4, y: b.y - 0.4, w: b.w + 0.8, h: b.h + 0.8 });
    const g = await worldTiles(box);
    pack(b, unpackGround(box, g), g);
  });
  if (store) await disk.keep("ground", fresh);
  const all = new Map([...kept, ...fresh]);
  const laser = new Set([...all].filter(([, g]) => g.source === LASER).map(([t]) => t));
  const other = [...all.values()].find((g) => g.source !== LASER);
  const say = other ?? all.values().next().value!;
  return { heights: new Map([...all].map(([t, g]) => [t, unpackHeights(g)])), laser, source: say.source, credit: say.credit };
}

interface Built {
  decks: Deck[];
  roofs: Roof[];
}

/** Heights of bridges and roofs, where a survey has them. Without it they are estimated from the map. */
async function measured(tiles: Tiles, osm: OsmRaw, box: Box, bare: (p: LatLng) => number, disk: Shelf, onStatus: (text: string) => void): Promise<Built[]> {
  const kept = await disk.all<Built>("built", tiles);
  const missing = new Set([...tiles].filter((t) => !kept.has(t)));
  if (!missing.size) return [...kept.values()];
  onStatus("Measuring roofs and pavements");
  const fresh = new Map([...missing].map((t): [number, Built] => [t, { decks: [], roofs: [] }]));
  try {
    const map = parseOsm(osm, { lat: (box.south + box.north) / 2, lng: (box.west + box.east) / 2 });
    const [decks] = await Promise.all([
      czechDecks(osm, bare, (p) => missing.has(tileAt(p))),
      fewAtOnce(blocksOf(missing, 4), 2, async (b) => {
        const mine = new Set(tilesOf(b));
        const home = new Map(map.buildings.map((h) => [h, tileAt(map.frame.toLatLng({ x: (h.box.minX + h.box.maxX) / 2, z: (h.box.minZ + h.box.maxZ) / 2 }))]));
        const tile = new Map([...home].map(([h, t]) => [h.id, t]));
        for (const r of await czechRoofs(osm, map, boxOf({ x: b.x - 0.15, y: b.y - 0.15, w: b.w + 0.3, h: b.h + 0.3 }), bare, (h) => mine.has(home.get(h)!))) fresh.get(tile.get(r[0])!)!.roofs.push(r);
      }),
    ]);
    for (const d of decks) fresh.get(tileAt({ lat: d[0], lng: d[1] }))?.decks.push(d);
    await disk.keep("built", fresh);
  } catch (e) {
    console.warn("[traveller] measured heights not available, estimating them:", e instanceof Error ? e.message : e);
    return [...kept.values()];
  }
  return [...kept.values(), ...fresh.values()];
}

/** Kerbs and pavements, where a survey has them. Without it he goes by the map. Each stretch of a street belongs to the square it begins in. */
async function pavements(tiles: Tiles, osm: OsmRaw, disk: Shelf, onStatus: (text: string) => void): Promise<Kerb[]> {
  const kept = await disk.all<Kerb[]>("kerbs", tiles);
  const fresh = new Map([...tiles].filter((t) => !kept.has(t)).map((t): [number, Kerb[]] => [t, []]));
  if (fresh.size) {
    onStatus("Measuring roofs and pavements");
    try {
      const home = new Map(osm.elements.flatMap((e) => (e.type === "node" && e.lat !== undefined && e.lon !== undefined ? [[e.id, tileAt({ lat: e.lat, lng: e.lon })] as const] : [])));
      for (const k of await kerbsOf(osm, (p) => fresh.has(tileAt(p)))) fresh.get(home.get(k[1])!)!.push(k);
      await disk.keep("kerbs", fresh);
    } catch (e) {
      console.warn("[traveller] measured pavements not available, going by the map:", e instanceof Error ? e.message : e);
      fresh.clear();
    }
  }
  return [...kept.values(), ...fresh.values()].flat();
}

const zip = promisify(gzip);
const unzip = promisify(gunzip);

/** The squares on the disk, a small file for each kind of knowledge. */
class Shelf {
  private readonly dir: string;
  constructor(dir: string) {
    this.dir = dir;
  }

  private file(kind: string, id: number) {
    const { x, y } = cornerOf(id);
    return path.join(this.dir, `${x}_${y}.${kind}.json.gz`);
  }

  async all<T>(kind: string, tiles: Iterable<number>): Promise<Map<number, T>> {
    const out = new Map<number, T>();
    await fewAtOnce([...tiles], 8, async (id) => {
      const packed = await fs.readFile(this.file(kind, id)).catch(() => null);
      if (packed) out.set(id, JSON.parse((await unzip(packed)).toString("utf8")) as T);
    });
    return out;
  }

  async keep(kind: string, parts: ReadonlyMap<number, unknown>): Promise<void> {
    await fs.mkdir(this.dir, { recursive: true });
    await fewAtOnce([...parts], 8, async ([id, part]) => {
      const file = this.file(kind, id);
      await fs.writeFile(`${file}.part`, await zip(JSON.stringify(part)));
      await fs.rename(`${file}.part`, file);
    });
  }
}
