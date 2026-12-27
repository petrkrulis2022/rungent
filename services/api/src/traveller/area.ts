/**
 * The real world, one piece at a time.
 *
 * Streets, houses and stairs come from OpenStreetMap; ground heights from a laser
 * survey where one is open (Czech Republic), otherwise from worldwide elevation
 * tiles. Each piece is fetched once and kept on disk: these are free public
 * servers, and a character that walks the same quarter every day has no business
 * asking them again. One ready-made piece ships with the code so the first run
 * needs no network at all.
 *
 * Deliberately no Google data in here. Their terms do not allow storing it or
 * learning from it, and this is what the traveller plans with and learns on.
 */
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { gunzip, gzip } from "node:zlib";
import { buildWorld, decodeTerrarium, groundFromSurface, parseOsm, pointInPolygon, sampleGrid, type HeightGrid, type LatLng, type OsmRaw, type World } from "@rundown/rungent-ai/traveller";
import { decodePng } from "./png.js";

export interface Box {
  south: number;
  west: number;
  north: number;
  east: number;
}

interface GroundData {
  source: string;
  credit: string;
  cols: number;
  rows: number;
  /** metres = base + value * 0.02; rows north to south, each value stored as the step from its left neighbour */
  base: number;
  data: string;
}

interface AreaFile {
  v: 1;
  box: Box;
  fetchedAt: string;
  osm: OsmRaw;
  ground: GroundData;
  /** Measured spots on bridges: lat, lng, metres. Ground surveys leave bridges out. Missing where nobody has measured. */
  decks?: Array<[number, number, number]>;
  /** Measured houses: id on the map, eaves and top in metres above the ground. */
  roofs?: Array<[string, number, number]>;
}

export interface Area {
  box: Box;
  world: World;
  credits: string[];
}

const here = path.dirname(fileURLToPath(import.meta.url));
const SHIPPED = path.join(here, "areas");
export const DATA_DIR = process.env.TRAVELLER_DATA_DIR || path.join(here, "../../.data/traveller");
const AGENT = { "User-Agent": "ar-walker/0.1 (research prototype)", Accept: "application/json" };
const MIRRORS = ["https://overpass-api.de/api/interpreter", "https://z.overpass-api.de/api/interpreter", "https://overpass.private.coffee/api/interpreter", "https://overpass.kumi.systems/api/interpreter"];
const M_PER_LAT = 111_320;
const LASER = "ČÚZK DMR 5G laser survey";
const MAX_SIDE_M = 3400;
const MIN_SIDE_M = 1500;

const zip = promisify(gzip);
const unzip = promisify(gunzip);
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
const lngM = (lat: number) => M_PER_LAT * Math.cos((lat * Math.PI) / 180);

export function boxAround(points: LatLng[], marginM: number): Box {
  const lat = points.map((p) => p.lat);
  const lng = points.map((p) => p.lng);
  const mid = (Math.min(...lat) + Math.max(...lat)) / 2;
  const dLat = marginM / M_PER_LAT;
  const dLng = marginM / lngM(mid);
  return { south: Math.min(...lat) - dLat, north: Math.max(...lat) + dLat, west: Math.min(...lng) - dLng, east: Math.max(...lng) + dLng };
}
export const contains = (a: Box, b: Box) => a.south <= b.south && a.north >= b.north && a.west <= b.west && a.east >= b.east;
const sides = (b: Box) => ({ h: (b.north - b.south) * M_PER_LAT, w: (b.east - b.west) * lngM((b.north + b.south) / 2) });
const nameOf = (b: Box) => [b.south, b.west, b.north, b.east].map((v) => v.toFixed(5)).join("_");

const fetched: number[] = [];
let loaded: Area | null = null;
let loading: Promise<Area> | null = null;

/** Are all these points well inside this area? */
export const holds = (a: Area, points: LatLng[], marginM = 180) => contains(a.box, boxAround(points, marginM));

/** The piece of the world that holds all these points. */
export async function areaFor(points: LatLng[], onStatus: (text: string) => void = () => {}, marginM = 180): Promise<Area> {
  const need = boxAround(points, marginM);
  // Another city may be loading for minutes: nobody has to wait for that to walk in this one.
  if (loaded && contains(loaded.box, need)) return loaded;
  while (loading) await loading.catch(() => {});
  if (loaded && contains(loaded.box, need)) return loaded;
  loading = (async () => {
    const file = (await findStored(need)) ?? (await fetchArea(need, onStatus));
    onStatus("Learning the streets");
    await pause(20); // let that message out before the heavy part
    loaded = build(file);
    return loaded;
  })();
  try {
    return await loading;
  } finally {
    loading = null;
  }
}

function build(f: AreaFile): Area {
  const heights = unpackGround(f);
  const centre = { lat: (f.box.south + f.box.north) / 2, lng: (f.box.west + f.box.east) / 2 };
  const world = buildWorld(f.osm, centre, heights, f.ground.source, { precise: f.ground.source === LASER, decks: (f.decks ?? []).map(([lat, lng, y]) => ({ lat, lng, y })), roofs: f.roofs && new Map(f.roofs.map(([id, eaves, top]) => [id, [eaves, top] as const])) });
  return { box: f.box, world, credits: ["© OpenStreetMap contributors", f.ground.credit] };
}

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
  if (Math.max(s.h, s.w) > MAX_SIDE_M) throw new Error(`That is ${(Math.max(s.h, s.w) / 1000).toFixed(1)} km across. I can take in about ${(MAX_SIDE_M / 1000).toFixed(1)} km of city at a time.`);
  const mid = (need.north + need.south) / 2;
  const growH = Math.max(0, MIN_SIDE_M - s.h) / 2 / M_PER_LAT;
  const growW = Math.max(0, MIN_SIDE_M - s.w) / 2 / lngM(mid);
  const f = await download({ south: need.south - growH, north: need.north + growH, west: need.west - growW, east: need.east + growW }, onStatus);
  await store(f);
  return f;
}

async function download(box: Box, onStatus: (text: string) => void): Promise<AreaFile> {
  // These servers are a gift to everybody. Nobody here gets to hammer them by clicking around the globe.
  const now = Date.now();
  while (fetched.length && now - fetched[0] > 600_000) fetched.shift();
  if (fetched.length >= 8) throw new Error("I have asked the public map servers for a lot of cities just now. Try again in ten minutes.");
  fetched.push(now);
  onStatus("Fetching the street map");
  const quit = new AbortController();
  // When one half fails, the other must not go on asking public servers for nothing.
  const [osm, ground] = await Promise.all([fetchOsm(box, onStatus, quit.signal), fetchGround(box)]).finally(() => quit.abort());
  const f: AreaFile = { v: 1, box, fetchedAt: new Date().toISOString(), osm, ground };
  return measured(f, onStatus);
}

/** Adds the heights of bridges and roofs where a survey has them. Without it they are estimated from the map. */
async function measured(f: AreaFile, onStatus: (text: string) => void = () => {}): Promise<AreaFile> {
  if (!czech(f.box)) return f;
  const bare = unpackGround(f);
  const out = { ...f };
  onStatus("Measuring bridges and roofs");
  try {
    out.decks = await czechDecks(f.osm, bare);
    out.roofs = await czechRoofs(f.osm, f.box, bare);
  } catch (e) {
    console.warn("[traveller] measured heights not available, estimating them:", e instanceof Error ? e.message : e);
  }
  return out;
}

/** Measure ground, bridges and roofs of every stored area again, without fetching the map again. */
export async function measureStored(): Promise<string[]> {
  const done: string[] = [];
  for (const dir of [SHIPPED, path.join(DATA_DIR, "areas")])
    for (const name of await fs.readdir(dir).catch(() => [] as string[])) {
      if (!name.endsWith(".json.gz")) continue;
      const f = JSON.parse((await unzip(await fs.readFile(path.join(dir, name)))).toString("utf8")) as AreaFile;
      const g = await measured({ ...f, ground: await fetchGround(f.box), decks: undefined, roofs: undefined });
      done.push(`${await store(g, dir)}: ${g.ground.source}, ${g.decks?.length ?? 0} spots on bridges, ${g.roofs?.length ?? 0} roofs`);
    }
  return done;
}

/** Fetch an area ahead of time, so a demo does not depend on anybody's server. */
export async function prepare(box: Box, ship: boolean, onStatus: (text: string) => void): Promise<string> {
  return store(await download(box, onStatus), ship ? SHIPPED : undefined);
}

const query = (b: Box) => `[out:json][timeout:90][bbox:${b.south.toFixed(6)},${b.west.toFixed(6)},${b.north.toFixed(6)},${b.east.toFixed(6)}];
(
  way["highway"];
  relation["highway"]["type"="multipolygon"];
  way["building"];
  way["building:part"];
  relation["building"];
  relation["building:part"];
  way["barrier"];
  way["natural"~"^(water|wood|scrub|grassland)$"];
  relation["natural"="water"];
  way["leisure"~"^(park|garden|playground|pitch)$"];
  way["landuse"~"^(grass|forest|meadow|flowerbed)$"];
  way["area:highway"];
  way["man_made"="bridge"];
  way["railway"="tram"];
  way["tourism"]["name"];
  way["historic"]["name"];
  node["highway"~"^(crossing|traffic_signals|elevator|street_lamp)$"];
  node["barrier"];
  node["natural"="tree"];
  node["amenity"~"^(bench|bicycle_rental|parking|parking_entrance|cafe|fountain|waste_basket)$"];
  node["railway"="tram_stop"];
  node["tourism"]["name"];
  node["historic"]["name"];
);
out body;
>;
out skel qt;`;

async function fetchOsm(box: Box, onStatus: (text: string) => void, quit: AbortSignal): Promise<OsmRaw> {
  let last = "";
  for (let round = 0; round < 7; round++) {
    const url = MIRRORS[round % MIRRORS.length];
    try {
      const res = await fetch(url, { method: "POST", headers: { ...AGENT, "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ data: query(box) }), signal: AbortSignal.any([quit, AbortSignal.timeout(120_000)]) });
      if (res.ok) {
        const raw = (await res.json()) as OsmRaw & { remark?: string };
        // A timeout inside the query still answers 200, with a remark and half the city.
        if (raw.remark && /error|timed out/i.test(raw.remark)) last = raw.remark;
        else if (raw.elements?.length) return slim(raw);
        else throw new Error("There are no streets on the map here.");
      } else last = `${new URL(url).host} answered ${res.status}`;
    } catch (e) {
      last = e instanceof Error ? e.message : String(e);
      if (last.startsWith("There are no streets") || quit.aborted) throw e;
    }
    onStatus("The public map server is busy, trying another");
    await pause(700 * 1.7 ** round);
    if (quit.aborted) break;
  }
  throw new Error(`The public map servers are all busy right now (${last}). Try again in a minute.`);
}

const KEEP = /^(highway|footway|area|area:highway|building|building:(part|levels|min_level|colour|material)|height|min_height|roof:(shape|height|levels|colour)|name|name:en|surface|width|lanes|oneway(:\w+)?|sidewalk(:\w+)?|segregated|foot(:\w+)?|bicycle|motor_vehicle|motorcar|vehicle|access|service|bridge(:structure)?|tunnel|layer|level|covered|indoor|location|step_count|incline|barrier|locked|natural|leisure|landuse|man_made|amenity|railway|tourism|historic|memorial|artwork_type|conveying|direction|traffic_signals:direction|wikidata|wikipedia|crossing(:markings|:signals|:island)?|maxspeed|lit|junction|cycleway|type|underground)$/;

/** Keep only what is read later. A city is mostly tags nobody here asks about. */
export function slim(raw: OsmRaw): OsmRaw {
  return {
    elements: raw.elements.map((e) => {
      const tags = e.tags ? Object.fromEntries(Object.entries(e.tags).filter(([k]) => KEEP.test(k))) : undefined;
      const out = { type: e.type, id: e.id } as OsmRaw["elements"][number];
      if (e.type === "node") Object.assign(out, { lat: e.lat, lon: e.lon });
      if (e.nodes) out.nodes = e.nodes;
      if (e.members) out.members = e.members.map((m) => ({ type: m.type, ref: m.ref, role: m.role }));
      if (tags && Object.keys(tags).length) out.tags = tags;
      return out;
    }),
  };
}

// ==================================================================== ground heights

function czech(box: Box): boolean {
  const mid = { lat: (box.south + box.north) / 2, lng: (box.west + box.east) / 2 };
  return mid.lat > 48.5 && mid.lat < 51.1 && mid.lng > 12 && mid.lng < 18.9;
}

async function fetchGround(box: Box): Promise<GroundData> {
  if (czech(box)) {
    try {
      return await czechLaserSurvey(box);
    } catch (e) {
      console.warn("[traveller] laser survey not available here, using worldwide tiles:", e instanceof Error ? e.message : e);
    }
  }
  return worldTiles(box);
}

/**
 * One picture of heights from the Czech survey office, 4 bytes a value, rows north
 * to south. Its server stretches the box to make the pixels square unless told not
 * to, and says nothing about it: half the town ends up on somebody else's hill.
 */
async function czechRaster(model: "dmr5g" | "dmp1g", box: Box, cols: number, rows: number): Promise<Buffer> {
  const url = `https://ags.cuzk.gov.cz/arcgis2/rest/services/${model}/ImageServer/exportImage?bbox=${box.west},${box.south},${box.east},${box.north}&bboxSR=4326&imageSR=4326&size=${cols},${rows}&pixelType=F32&interpolation=RSP_BilinearInterpolation&adjustAspectRatio=false&f=image&format=bip`;
  let last = "";
  for (let round = 0; round < 4; round++) {
    if (round) await pause(600 * 2 ** round);
    try {
      const res = await fetch(url, { headers: AGENT, signal: AbortSignal.timeout(60_000) });
      const buf = Buffer.from(await res.arrayBuffer());
      if (res.ok && buf.length >= cols * rows * 4) return buf;
      last = res.ok ? "it sent too little data" : `it answered ${res.status}`;
    } catch (e) {
      last = e instanceof Error ? e.message : String(e);
    }
  }
  throw new Error(`the survey server does not help: ${last}`);
}

/**
 * Heights of bridges from DMP 1G, the laser survey with everything that stands on
 * the ground left in. That includes towers and trees over a bridge, and beside it
 * the river, so each spot has to be reachable from where the bridge stands on the
 * ground, at a slope a bridge can have.
 */
async function czechDecks(osm: OsmRaw, bare: (p: LatLng) => number): Promise<Array<[number, number, number]>> {
  const nodes = new Map<number, LatLng>();
  for (const e of osm.elements) if (e.type === "node" && e.lat !== undefined && e.lon !== undefined) nodes.set(e.id, { lat: e.lat, lng: e.lon });
  const ways = osm.elements.filter((e) => e.type === "way" && e.nodes && e.tags?.highway);
  const isBridge = (t: Record<string, string>) => !!t.bridge && t.bridge !== "no";
  const bridges = ways.filter((w) => isBridge(w.tags!));
  if (!bridges.length) return [];

  // Bridges are often drawn in pieces: join the pieces, and find where they meet the street.
  const group = new Map<number, number>();
  const root = (n: number): number => {
    let r = n;
    while (group.get(r) !== r) r = group.get(r)!;
    group.set(n, r);
    return r;
  };
  for (const w of bridges) {
    for (const n of w.nodes!) if (!group.has(n)) group.set(n, n);
    for (const n of w.nodes!) group.set(root(n), root(w.nodes![0]));
  }
  const ends = new Map<number, LatLng[]>();
  for (const w of ways) {
    if (isBridge(w.tags!) || w.tags!.highway === "steps") continue;
    for (const n of w.nodes!) {
      if (!group.has(n) || !nodes.has(n)) continue;
      const list = ends.get(root(n));
      if (list) list.push(nodes.get(n)!);
      else ends.set(root(n), [nodes.get(n)!]);
    }
  }

  const metres = (a: LatLng, b: LatLng) => Math.hypot((a.lat - b.lat) * M_PER_LAT, (a.lng - b.lng) * lngM(a.lat));
  const spots: Array<LatLng & { ux: number; uy: number; g: number }> = [];
  for (const w of bridges) {
    const p = w.nodes!.map((n) => nodes.get(n)).filter((q): q is LatLng => !!q);
    for (let i = 1; i < p.length; i++) {
      const d = metres(p[i - 1], p[i]);
      if (d < 0.5) continue;
      const k = Math.max(1, Math.round(d / 4));
      for (let j = 0; j < k; j++) {
        const t = (j + 0.5) / k;
        spots.push({ lat: p[i - 1].lat + (p[i].lat - p[i - 1].lat) * t, lng: p[i - 1].lng + (p[i].lng - p[i - 1].lng) * t, ux: ((p[i].lng - p[i - 1].lng) * lngM(p[i].lat)) / d, uy: ((p[i].lat - p[i - 1].lat) * M_PER_LAT) / d, g: root(w.nodes![0]) });
      }
    }
  }

  // Fetch windows of a few hundred metres instead of the whole city.
  const windows: Box[] = [];
  for (const s of spots) {
    const own = boxAround([s], 8);
    const w = windows.find((q) => {
      const u = { south: Math.min(q.south, own.south), north: Math.max(q.north, own.north), west: Math.min(q.west, own.west), east: Math.max(q.east, own.east) };
      const side = sides(u);
      if (side.h > 600 || side.w > 600) return false;
      Object.assign(q, u);
      return true;
    });
    if (!w) windows.push(own);
  }
  const surface: Array<(p: LatLng) => number> = [];
  for (const w of windows) {
    const side = sides(w);
    const cols = Math.max(2, Math.round(side.w));
    const rows = Math.max(2, Math.round(side.h));
    const buf = await czechRaster("dmp1g", w, cols, rows);
    surface.push((p) => {
      const c = Math.floor(((p.lng - w.west) / (w.east - w.west)) * cols);
      const r = Math.floor(((w.north - p.lat) / (w.north - w.south)) * rows);
      const h = c < 0 || r < 0 || c >= cols || r >= rows ? NaN : buf.readFloatLE((r * cols + c) * 4);
      return h > 50 && h < 1700 ? h : NaN;
    });
  }
  const top = (p: LatLng): number => {
    for (const at of surface) {
      const h = at(p);
      if (h > 0) return h;
    }
    return NaN;
  };
  // Stairs that climb up to a bridge half way across are not where it stands.
  for (const [g, list] of ends) ends.set(g, list.filter((e) => !(Math.abs(top(e) - bare(e)) > 1.5)));

  const out: Array<[number, number, number]> = [];
  for (const s of spots) {
    const v = [-2, -1, 0, 1, 2]
      .map((k) => top({ lat: s.lat + (s.ux * k) / M_PER_LAT, lng: s.lng - (s.uy * k) / lngM(s.lat) }))
      .filter((h) => h > 0)
      .sort((a, b) => a - b);
    const from = ends.get(s.g) ?? [];
    if (v.length < 3 || !from.length) continue;
    const y = v[v.length >> 1];
    const near = Math.min(...from.map((e) => metres(e, s)));
    const levels = from.map(bare);
    // A bridge may rise from both ends, but it does not hang: far below them is the river.
    if (y < bare(s) - 0.5 || y > Math.max(...levels) + 1.2 + 0.075 * near || y < Math.min(...levels) - 1 - 0.02 * near) continue;
    out.push([Math.round(s.lat * 1e6) / 1e6, Math.round(s.lng * 1e6) / 1e6, Math.round(y * 100) / 100]);
  }
  return out;
}

const LOW_THINGS = new Set(["garage", "garages", "shed", "kiosk", "hut", "service", "toilets", "roof", "carport", "greenhouse"]);
const share = (sorted: number[], q: number) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];

/**
 * How tall every house really is: the same survey minus the bare earth, read
 * inside each outline. The lower part of what stands there is the eaves, the
 * upper part the ridge. Houses built since the survey keep what the map says.
 */
async function czechRoofs(osm: OsmRaw, box: Box, bare: (p: LatLng) => number): Promise<Array<[string, number, number]>> {
  const map = parseOsm(osm, { lat: (box.south + box.north) / 2, lng: (box.west + box.east) / 2 });
  const { frame } = map;
  const nw = frame.toLocal({ lat: box.north, lng: box.west });
  const se = frame.toLocal({ lat: box.south, lng: box.east });
  const cols = Math.round((se.x - nw.x) / 1.5);
  const rows = Math.round((se.z - nw.z) / 1.5);
  const dx = (se.x - nw.x) / cols;
  const dz = (se.z - nw.z) / rows;
  // A few hundred rows at a time: the survey server does not like big questions.
  const bands: Buffer[] = [];
  const TALL = 400;
  const latAt = (r: number) => box.north - ((box.north - box.south) * r) / rows;
  for (let r = 0; r < rows; r += TALL) bands.push(await czechRaster("dmp1g", { ...box, north: latAt(r), south: latAt(Math.min(rows, r + TALL)) }, cols, Math.min(TALL, rows - r)));
  const height = (c: number, r: number): number => {
    const h = bands[Math.floor(r / TALL)].readFloatLE(((r % TALL) * cols + c) * 4);
    if (!(h > 50 && h < 1700)) return NaN;
    return h - bare(frame.toLatLng({ x: nw.x + (c + 0.5) * dx, z: nw.z + (r + 0.5) * dz }));
  };
  const said = new Set(osm.elements.filter((e) => e.tags?.height).map((e) => `${e.type === "way" ? "w" : "r"}${e.id}`));

  const out: Array<[string, number, number]> = [];
  for (const b of map.buildings) {
    // Upper parts float above others, and somebody has measured the parts that have a height of their own.
    if (b.minH > 1 || (b.part && said.has(b.id))) continue;
    const inside = (x: number, z: number) => pointInPolygon({ x, z }, b);
    const all: number[] = [];
    const inner: number[] = [];
    for (let r = Math.max(0, Math.floor((b.box.minZ - nw.z) / dz)); r <= Math.min(rows - 1, (b.box.maxZ - nw.z) / dz); r++)
      for (let c = Math.max(0, Math.floor((b.box.minX - nw.x) / dx)); c <= Math.min(cols - 1, (b.box.maxX - nw.x) / dx); c++) {
        const x = nw.x + (c + 0.5) * dx;
        const z = nw.z + (r + 0.5) * dz;
        if (!inside(x, z)) continue;
        const h = height(c, r);
        if (Number.isNaN(h)) continue;
        all.push(h);
        // At the very edge the picture is half roof, half street.
        if (inside(x + 1.3, z) && inside(x - 1.3, z) && inside(x, z + 1.3) && inside(x, z - 1.3)) inner.push(h);
      }
    const v = (inner.length >= 5 ? inner : all).sort((p, q) => p - q);
    if (v.length < 3) continue;
    const most = share(v, 0.92);
    if (most < 2.2) continue;
    // Yards inside the outline are not the house.
    const built = v.filter((h) => h > Math.max(2.2, most * 0.45));
    const low = share(built, 0.12);
    const top = Math.min(share(built, 0.95), low + 10);
    const eaves = Math.max(2.2, low - (top - low) * 0.12);
    // A garage as tall as a house is a garage under a tree.
    if (top > 8 && (LOW_THINGS.has(b.kind) || all.length < 12)) continue;
    out.push([b.id, Math.round(eaves * 10) / 10, Math.round(top * 10) / 10]);
  }
  return out;
}

/** DMR 5G: bare earth from an airborne laser survey, about 0.2 m accurate on open ground. */
async function czechLaserSurvey(box: Box): Promise<GroundData> {
  const s = sides(box);
  const cols = Math.round(s.w / 3);
  const rows = Math.round(s.h / 3);
  const buf = await czechRaster("dmr5g", box, cols, rows);
  const h = new Float32Array(cols * rows);
  let missing = 0;
  for (let i = 0; i < h.length; i++) {
    const v = buf.readFloatLE(i * 4);
    if (v > 50 && v < 1700) h[i] = v;
    else {
      h[i] = NaN;
      missing++;
    }
  }
  if (missing > h.length * 0.02) throw new Error("outside the surveyed country");
  for (let i = 0; i < h.length; i++) if (Number.isNaN(h[i])) h[i] = i > 0 && !Number.isNaN(h[i - 1]) ? h[i - 1] : (h.find((v) => !Number.isNaN(v)) ?? 0);
  return packGround(h, cols, rows, LASER, `Terrain: ČÚZK, ${new Date().getFullYear()}`);
}

async function worldTiles(box: Box): Promise<GroundData> {
  const z = 14;
  const n = 2 ** z;
  const tx = (lng: number) => ((lng + 180) / 360) * n;
  const ty = (lat: number) => ((1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) / 2) * n;
  const tiles = new Map<string, Awaited<ReturnType<typeof decodePng>>>();
  const wanted: Array<[number, number]> = [];
  for (let x = Math.floor(tx(box.west)); x <= Math.floor(tx(box.east)); x++) for (let y = Math.floor(ty(box.north)); y <= Math.floor(ty(box.south)); y++) wanted.push([x, y]);
  await Promise.all(
    wanted.map(async ([x, y]) => {
      const res = await fetch(`https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${z}/${x}/${y}.png`, { headers: { "User-Agent": AGENT["User-Agent"] }, signal: AbortSignal.timeout(30_000) });
      if (!res.ok) throw new Error(`elevation tiles answered ${res.status}`);
      tiles.set(`${x}/${y}`, decodePng(Buffer.from(await res.arrayBuffer())));
    })
  );
  const pixel = (px: number, py: number) => {
    const t = tiles.get(`${Math.floor(px / 256)}/${Math.floor(py / 256)}`);
    if (!t) return NaN;
    const i = ((py % 256) * t.width + (px % 256)) * 3;
    return decodeTerrarium(t.rgb[i], t.rgb[i + 1], t.rgb[i + 2]);
  };
  const s = sides(box);
  const step = 8;
  const cols = Math.round(s.w / step);
  const rows = Math.round(s.h / step);
  const h = new Float32Array(cols * rows);
  for (let r = 0; r < rows; r++)
    for (let c = 0; c < cols; c++) {
      const px = tx(box.west + ((c + 0.5) / cols) * (box.east - box.west)) * 256 - 0.5;
      const py = ty(box.north - ((r + 0.5) / rows) * (box.north - box.south)) * 256 - 0.5;
      const ix = Math.floor(px);
      const iy = Math.floor(py);
      const [a, b, d, e] = [pixel(ix, iy), pixel(ix + 1, iy), pixel(ix, iy + 1), pixel(ix + 1, iy + 1)].map((v, _i, all) => (Number.isNaN(v) ? (all.find((q) => !Number.isNaN(q)) ?? 0) : v));
      const u = px - ix;
      const v = py - iy;
      h[r * cols + c] = (a * (1 - u) + b * u) * (1 - v) + (d * (1 - u) + e * u) * v;
    }
  const grid: HeightGrid = groundFromSurface({ minX: 0, minZ: 0, step, cols, rows, h });
  return packGround(grid.h, cols, rows, "worldwide elevation tiles, a few metres off in dense cities", "Terrain: Mapzen / AWS Terrain Tiles");
}

function packGround(h: Float32Array, cols: number, rows: number, source: string, credit: string): GroundData {
  let base = Infinity;
  for (const v of h) base = Math.min(base, v);
  const out = Buffer.alloc(cols * rows * 2);
  for (let r = 0; r < rows; r++) {
    let left = 0;
    for (let c = 0; c < cols; c++) {
      const v = Math.min(65535, Math.round((h[r * cols + c] - base) / 0.02));
      out.writeUInt16LE((v - left) & 0xffff, (r * cols + c) * 2);
      left = v;
    }
  }
  return { source, credit, cols, rows, base, data: out.toString("base64") };
}

function unpackGround(f: AreaFile): (p: LatLng) => number {
  const { cols, rows, base, data } = f.ground;
  const buf = Buffer.from(data, "base64");
  const h = new Float32Array(cols * rows);
  for (let r = 0; r < rows; r++) {
    let left = 0;
    for (let c = 0; c < cols; c++) {
      left = (left + buf.readUInt16LE((r * cols + c) * 2)) & 0xffff;
      h[r * cols + c] = base + left * 0.02;
    }
  }
  const grid: HeightGrid = { minX: 0, minZ: 0, step: 1, cols, rows, h };
  const { box } = f;
  return (p) => sampleGrid(grid, { x: ((p.lng - box.west) / (box.east - box.west)) * cols - 0.5, z: ((box.north - p.lat) / (box.north - box.south)) * rows - 0.5 });
}
