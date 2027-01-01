/**
 * The real world, one piece at a time.
 *
 * Streets, houses and stairs come from OpenStreetMap, ground heights from open
 * surveys: see sources.ts, and kerbs from a technical map: see kerbs.ts. A walk takes one square piece of a city; a trip across
 * town takes a strip along the way, see strip.ts. Everything is fetched once and
 * kept on disk: these are free public servers, and a character that walks the same
 * quarter every day has no business asking them again. One ready-made piece ships
 * with the code so the first run needs no network at all.
 */
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { gunzip, gzip } from "node:zlib";
import { calmly, parseOsm, worldSteps, type Kerb, type LatLng, type OsmRaw, type World } from "@rundown/rungent-ai/traveller";
import { KERB_CREDIT, kerbsOf } from "./kerbs.js";
import { covers, FAR_M, loadStrip, routeFor, type Route } from "./strip.js";
import { metres } from "./tiles.js";
import { boxAround, czech, czechDecks, czechRoofs, fetchGround, fetchOsm, LASER, lngM, M_PER_LAT, pause, sides, unpackGround, type Box, type Deck, type GroundData, type Roof } from "./sources.js";

interface AreaFile {
  v: 1;
  box: Box;
  fetchedAt: string;
  osm: OsmRaw;
  ground: GroundData;
  /** Ground surveys leave bridges out. Missing where nobody has measured. */
  decks?: Deck[];
  roofs?: Roof[];
  /** Kerbs and pavements. Missing where nobody has measured. */
  kerbs?: Kerb[];
}

export interface Area {
  box: Box;
  world: World;
  credits: string[];
  /** Not the whole box, only a strip through it. */
  strip?: Route;
}

const here = path.dirname(fileURLToPath(import.meta.url));
const SHIPPED = path.join(here, "areas");
export const DATA_DIR = process.env.TRAVELLER_DATA_DIR || path.join(here, "../../.data/traveller");
const MAX_SIDE_M = 3400;
const MIN_SIDE_M = 1500;
/** To the map servers, within ten minutes. */
const MOST_QUESTIONS = 14;

const zip = promisify(gzip);
const unzip = promisify(gunzip);
export const contains = (a: Box, b: Box) => a.south <= b.south && a.north >= b.north && a.west <= b.west && a.east >= b.east;
const centreOf = (b: Box): LatLng => ({ lat: (b.south + b.north) / 2, lng: (b.west + b.east) / 2 });
const nameOf = (b: Box) => [b.south, b.west, b.north, b.east].map((v) => v.toFixed(5)).join("_");

const fetched: number[] = [];
let loaded: Area | null = null;
let loading: Promise<Area> | null = null;

/** Are all these points well inside this area, and can he get from one to the next? `walk`: on foot, all the way. */
export const holds = (a: Area, points: LatLng[], marginM = 180, walk = false) => (a.strip ? covers(a.strip, points, marginM, walk) : contains(a.box, boxAround(points, marginM)));

/** The piece of the world that holds all these points. */
export async function areaFor(points: LatLng[], onStatus: (text: string) => void = () => {}, marginM = 180, walk = false): Promise<Area> {
  // Another city may be loading for minutes: nobody has to wait for that to walk in this one.
  if (loaded && holds(loaded, points, marginM, walk)) return loaded;
  while (loading) await loading.catch(() => {});
  if (loaded && holds(loaded, points, marginM, walk)) return loaded;
  loading = (async () => {
    const need = boxAround(points, marginM);
    const s = sides(need);
    const work = Math.max(s.h, s.w) > MAX_SIDE_M ? await strip(points, walk, onStatus) : await square(need, onStatus);
    onStatus("Learning the streets");
    await pause(20); // let that message out before the heavy part
    loaded = await work();
    return loaded;
  })();
  try {
    return await loading;
  } finally {
    loading = null;
  }
}

async function square(need: Box, onStatus: (text: string) => void): Promise<() => Promise<Area>> {
  const file = (await findStored(need)) ?? (await fetchArea(need, onStatus));
  return () => build(file);
}

/** Across town: only what lies along the way. */
async function strip(points: LatLng[], walk: boolean, onStatus: (text: string) => void): Promise<() => Promise<Area>> {
  const far = points.reduce((sum, p, i) => (i ? sum + metres(points[i - 1], p) : 0), 0);
  if (far > FAR_M) throw new Error(`That is ${Math.round(far / 1000)} km away. I can take in trips of about ${FAR_M / 1000} km at a time.`);
  onStatus("Looking for the way");
  const route = await routeFor(points, walk);
  const s = await loadStrip(route, DATA_DIR, onStatus, allow);
  return async () => {
    const world = await calmly(worldSteps(s.osm, centreOf(s.box), s.heights, s.source, { precise: s.precise, decks: s.decks.map(([lat, lng, y]) => ({ lat, lng, y })), roofs: new Map(s.roofs.map(([id, eaves, top]) => [id, [eaves, top] as const])), kerbs: s.kerbs, known: s.known }));
    return { box: s.box, world, credits: credits(s.credit, s.kerbs), strip: route };
  };
}

async function build(f: AreaFile): Promise<Area> {
  const heights = unpackGround(f.box, f.ground);
  const world = await calmly(worldSteps(f.osm, centreOf(f.box), heights, f.ground.source, { precise: f.ground.source === LASER, decks: (f.decks ?? []).map(([lat, lng, y]) => ({ lat, lng, y })), roofs: f.roofs && new Map(f.roofs.map(([id, eaves, top]) => [id, [eaves, top] as const])), kerbs: f.kerbs }));
  return { box: f.box, world, credits: credits(f.ground.credit, f.kerbs) };
}

const credits = (ground: string, kerbs: readonly Kerb[] = []) => ["© OpenStreetMap contributors", ground, ...(kerbs.length ? [KERB_CREDIT] : [])];

// ==================================================================== disk

async function findStored(need: Box): Promise<AreaFile | null> {
  for (const dir of [SHIPPED, path.join(DATA_DIR, "areas")]) {
    for (const name of await fs.readdir(dir).catch(() => [] as string[])) {
      const m = /^(-?[\d.]+)_(-?[\d.]+)_(-?[\d.]+)_(-?[\d.]+)\.json\.gz$/.exec(name);
      if (!m) continue;
      const [south, west, north, east] = m.slice(1).map(Number);
      if (!contains({ south, west, north, east }, need)) continue;
      return JSON.parse((await unzip(await fs.readFile(path.join(dir, name)))).toString("utf8"));
    }
  }
  return null;
}

async function store(f: AreaFile, dir = path.join(DATA_DIR, "areas")): Promise<string> {
  await fs.mkdir(dir, { recursive: true });
  const file = path.join(dir, `${nameOf(f.box)}.json.gz`);
  await fs.writeFile(`${file}.part`, await zip(JSON.stringify(f), { level: 9 }));
  await fs.rename(`${file}.part`, file);
  return file;
}

// ==================================================================== fetching

async function fetchArea(need: Box, onStatus: (text: string) => void): Promise<AreaFile> {
  const s = sides(need);
  const mid = (need.north + need.south) / 2;
  const growH = Math.max(0, MIN_SIDE_M - s.h) / 2 / M_PER_LAT;
  const growW = Math.max(0, MIN_SIDE_M - s.w) / 2 / lngM(mid);
  const f = await download({ south: need.south - growH, north: need.north + growH, west: need.west - growW, east: need.east + growW }, onStatus);
  await store(f);
  return f;
}

/** These servers are a gift to everybody. Nobody here gets to hammer them by clicking around the globe. */
function allow(questions: number) {
  const now = Date.now();
  while (fetched.length && now - fetched[0] > 600_000) fetched.shift();
  if (questions && fetched.length + questions > MOST_QUESTIONS) throw new Error("I have asked the public map servers for a lot of cities just now. Try again in ten minutes.");
  for (let i = 0; i < questions; i++) fetched.push(now);
}

async function download(box: Box, onStatus: (text: string) => void): Promise<AreaFile> {
  allow(1);
  onStatus("Fetching the street map");
  const quit = new AbortController();
  // When one half fails, the other must not go on asking public servers for nothing.
  const [osm, ground] = await Promise.all([fetchOsm([box], onStatus, quit.signal), fetchGround(box)]).finally(() => quit.abort());
  const f: AreaFile = { v: 1, box, fetchedAt: new Date().toISOString(), osm, ground };
  return measured(f, onStatus);
}

/** Adds the heights of bridges and roofs, and the kerbs, where a survey has them. Without it they are estimated from the map. */
async function measured(f: AreaFile, onStatus: (text: string) => void = () => {}): Promise<AreaFile> {
  if (!czech(f.box)) return f;
  const bare = unpackGround(f.box, f.ground);
  const out = { ...f };
  onStatus("Measuring roofs and pavements");
  const heights = async () => {
    out.decks = await czechDecks(f.osm, bare);
    out.roofs = await czechRoofs(f.osm, parseOsm(f.osm, centreOf(f.box)), f.box, bare);
  };
  // Two different servers: when one is down, the other still helps.
  await Promise.all([
    heights().catch((e) => console.warn("[traveller] measured heights not available, estimating them:", e instanceof Error ? e.message : e)),
    kerbsOf(f.osm).then((k) => void (out.kerbs = k), (e) => console.warn("[traveller] measured pavements not available, going by the map:", e instanceof Error ? e.message : e)),
  ]);
  return out;
}

/** Measure ground, bridges, roofs and kerbs of every stored area again, without fetching the map again. */
export async function measureStored(): Promise<string[]> {
  const done: string[] = [];
  for (const dir of [SHIPPED, path.join(DATA_DIR, "areas")])
    for (const name of await fs.readdir(dir).catch(() => [] as string[])) {
      if (!name.endsWith(".json.gz")) continue;
      const f = JSON.parse((await unzip(await fs.readFile(path.join(dir, name)))).toString("utf8")) as AreaFile;
      const g = await measured({ ...f, ground: await fetchGround(f.box), decks: undefined, roofs: undefined, kerbs: undefined });
      done.push(`${await store(g, dir)}: ${g.ground.source}, ${g.decks?.length ?? 0} spots on bridges, ${g.roofs?.length ?? 0} roofs, ${g.kerbs?.length ?? 0} stretches of street with their kerbs`);
    }
  return done;
}

/** Fetch an area ahead of time, so a demo does not depend on anybody's server. */
export async function prepare(box: Box, ship: boolean, onStatus: (text: string) => void): Promise<string> {
  return store(await download(box, onStatus), ship ? SHIPPED : undefined);
}
