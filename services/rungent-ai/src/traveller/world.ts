/**
 * One loaded piece of the real world, and the questions a body asks of it:
 * how high is the ground here, is that a wall, can I see that person?
 */
import { bboxOf, clamp, closestOnSegment, crossingParam, dist2, distToRing, GridIndex, inTheOpen, lerp, pointInPolygon, rightOf, segmentsCross, type LatLng, type Vec2 } from "./geo.js";
import type { Kerb } from "./kerbs.js";
import { parseSteps, type Building, type CityMap, type LinearBarrier, type OsmRaw, type RoofHeights } from "./osm.js";
import { finish, type Steps } from "./steps.js";
import { buildingIndex, graphSteps, heightSteps, insideBuilding, snapToGraph, type GEdge, type GNode, type NavGraph, type Snap, type TravelMode } from "./navgraph.js";
import { fixtureIndex, fixturesOf, type Fixture } from "./fixtures.js";
import { pave, STREET_REACH_M } from "./paving.js";
import { reliefOf, type Relief } from "./terrain.js";

interface BarrierSegment {
  a: Vec2;
  b: Vec2;
  owner: LinearBarrier;
}

export interface World {
  map: CityMap;
  graph: NavGraph;
  buildings: GridIndex<Building>;
  barriers: GridIndex<BarrierSegment>;
  /** Lamps, trees, benches, statues: everything that stands in the street for good. */
  fixtures: Fixture[];
  /** The same, for looking up what is near a body. */
  solid: GridIndex<Fixture>;
  ground: Relief;
  /** The same with the streets laid into it: what is drawn, and what he stands on where there is no street. */
  paved: Relief;
  /** Where the ground heights came from, for the credit line. */
  groundSource: string;
}

/** How much more a street keeps to laser-measured ground than to its own smoothness. */
const PRECISE_TRUST = 3;

/** A measured spot on a bridge, metres above sea level. */
export interface DeckPoint extends LatLng {
  y: number;
}

export interface GroundQuality {
  /** From a laser survey: true to a hand's width, so it is used as it is. Coarser data is smoothed first. */
  precise?: boolean;
  decks?: readonly DeckPoint[];
  roofs?: RoofHeights;
  /** Where the kerbs and the pavements are. Without them every street is as wide as streets of its kind usually are. */
  kerbs?: readonly Kerb[];
  /** Is this spot part of the piece? Streets are cut off where it ends. */
  known?: (p: LatLng) => boolean;
}

/** `heightAt` answers in real metres above sea level; anything smoother than the raw data happens here. */
export const buildWorld = (raw: OsmRaw, origin: LatLng, heightAt: (p: LatLng) => number, groundSource: string, quality?: GroundQuality): World => finish(worldSteps(raw, origin, heightAt, groundSource, quality));

export function* worldSteps(raw: OsmRaw, origin: LatLng, heightAt: (p: LatLng) => number, groundSource: string, { precise = false, decks = [], roofs, kerbs, known }: GroundQuality = {}): Steps<World> {
  const map = yield* parseSteps(raw, origin, roofs, known);
  const buildings = buildingIndex(map);
  yield;
  const box = { minX: map.box.minX - 20, minZ: map.box.minZ - 20, maxX: map.box.maxX + 20, maxZ: map.box.maxZ + 20 };
  const ground = reliefOf(box, precise ? 3 : 6, (p) => heightAt(map.frame.toLatLng(p)), precise ? 0 : 3);
  const graph = yield* graphSteps(map, buildings, kerbs);
  yield* heightSteps(graph, (p) => ground.at(p), { deck: deckHeights(decks.map((d) => ({ ...map.frame.toLocal(d), y: d.y }))), trust: precise ? PRECISE_TRUST : 1 });
  yield;
  const barriers = new GridIndex<BarrierSegment>(20);
  for (const b of map.barriers) {
    if (b.kind === "kerb") continue; // a kerb is a step, not a wall
    for (let i = 1; i < b.pts.length; i++) barriers.insert({ a: b.pts[i - 1], b: b.pts[i], owner: b }, bboxOf([b.pts[i - 1], b.pts[i]], 0.2));
  }
  yield;
  const fixtures = fixturesOf(map, graph, buildings);
  return { map, graph, buildings, barriers, fixtures, solid: fixtureIndex(fixtures), ground, paved: pave(ground, graph), groundSource };
}

/** How high the bridge is here, from the measured spots around: their middle value, so a lamp or a bus on it does not count. */
function deckHeights(spots: ReadonlyArray<Vec2 & { y: number }>): (p: Vec2) => number | null {
  if (!spots.length) return () => null;
  const index = new GridIndex<Vec2 & { y: number }>(25);
  for (const s of spots) index.insert(s, { minX: s.x, maxX: s.x, minZ: s.z, maxZ: s.z });
  return (p) => {
    const near = index
      .near(p, 14)
      .map((s) => ({ y: s.y, w: 1 - dist2(s, p) / 15 }))
      .filter((s) => s.w > 0)
      .sort((a, b) => a.y - b.y);
    let half = near.reduce((sum, s) => sum + s.w, 0) / 2;
    for (const s of near) if ((half -= s.w) <= 0) return s.y;
    return null;
  };
}

/** Height of a point on a street piece, `t` from its start to its end. */
export function heightOn(w: World, e: GEdge, t: number): number {
  const a = w.graph.nodes[e.a];
  const b = w.graph.nodes[e.b];
  if (e.kind !== "area") return lerp(a.y, b.y, t);
  // Straight across a square he walks on the ground as it lies. Both ends are part of a street, so there he meets its height.
  const near = Math.min(3, e.len);
  const meet = (n: GNode, m: number) => (m < near ? (n.y - w.paved.at(n)) * (1 - m / near) : 0);
  return w.paved.at({ x: lerp(a.x, b.x, t), z: lerp(a.z, b.z, t) }) + meet(a, e.len * t) + meet(b, e.len * (1 - t));
}

/** Closer than this to the edge of a bridge stands its parapet. */
const PARAPET_M = 0.45;

/** Is this spot on the bridge? Up to the parapet where the map has its outline, otherwise as far as the streets on it are wide. */
export function onDeck(w: World, p: Vec2, y: number): boolean {
  let near = false;
  for (const e of w.graph.index.near(p, 12)) {
    if (!e.bridge) continue;
    const h = closestOnSegment(p, w.graph.nodes[e.a], w.graph.nodes[e.b]);
    if (h.d > 12 || Math.abs(lerp(w.graph.nodes[e.a].y, w.graph.nodes[e.b].y, h.t) - y) > 0.6) continue;
    if (h.d < e.width / 2 - 0.35) return true;
    near = true;
  }
  // Between the pavement and the road the map often leaves a strip that belongs to neither.
  return near && w.map.bridgeDecks.some((d) => p.x > d.box.minX && p.x < d.box.maxX && p.z > d.box.minZ && p.z < d.box.maxZ && pointInPolygon(p, d) && [d.outer, ...d.holes].every((ring) => distToRing(p, ring) > PARAPET_M));
}

/** Ground height including streets and stairs, for things that are not on a planned path. */
export function groundAt(w: World, p: Vec2): number {
  const base = w.ground.at(p);
  let best = Infinity;
  let y = base;
  for (const e of w.graph.index.near(p, 7)) {
    if (e.bridge || e.underground || e.kind === "area") continue;
    const a = w.graph.nodes[e.a];
    const b = w.graph.nodes[e.b];
    const h = closestOnSegment(p, a, b);
    const d = Math.max(0, h.d - e.width / 2);
    if (d < best) {
      best = d;
      y = lerp(a.y, b.y, h.t);
    }
  }
  return best === Infinity ? base : lerp(y, base, clamp(best / STREET_REACH_M, 0, 1));
}

export const isInsideHouse = (w: World, p: Vec2) => insideBuilding(p, w.buildings) !== null;

/** Where somebody really stands whose phone says they are in a wall. */
export const outside = (w: World, p: Vec2): Vec2 => inTheOpen(p, w.buildings.query(bboxOf([p], 4)).filter((h) => h.blocks && !h.part));

export function isInWater(w: World, p: Vec2): boolean {
  for (const poly of w.map.water) if (pointInPolygon(p, poly)) return true;
  return false;
}

/** Does a wall or a fence stand between two points? */
export function wallBetween(w: World, a: Vec2, b: Vec2): boolean {
  return w.barriers.query(bboxOf([a, b])).some((s) => segmentsCross(a, b, s.a, s.b));
}

/** Can someone standing at `a` see `b`? Houses block; everything lower than a person does not. */
export function lineOfSight(w: World, a: Vec2, b: Vec2): boolean {
  for (const h of w.buildings.query(bboxOf([a, b]))) {
    if (h.part || !h.blocks || h.height < 2) continue;
    const r = h.outer;
    for (let i = 0, j = r.length - 1; i < r.length; j = i++) if (segmentsCross(a, b, r[j], r[i])) return false;
  }
  return true;
}

/** Metres from p to the first house wall in a direction (a unit vector), `max` if there is none. */
export function toWall(w: World, p: Vec2, dir: Vec2, max: number): number {
  const end = { x: p.x + dir.x * max, z: p.z + dir.z * max };
  let free = max;
  for (const h of w.buildings.query(bboxOf([p, end]))) {
    if (!h.blocks || h.part) continue;
    for (const ring of [h.outer, ...h.holes]) for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) free = Math.min(free, (crossingParam(p, end, ring[j], ring[i]) ?? 1) * max);
  }
  return free;
}

/** Free room to one side of a walker, up to `max` metres: stops at houses, walls and, if asked, lamps and trees. */
export function sideRoom(w: World, p: Vec2, heading: number, side: 1 | -1, max: number, fixtures = true): number {
  const r = rightOf(heading);
  const end = { x: p.x + r.x * side * max, z: p.z + r.z * side * max };
  let free = max;
  for (let d = 0.4; d <= max; d += 0.4) {
    if (insideBuilding({ x: p.x + r.x * side * d, z: p.z + r.z * side * d }, w.buildings)) {
      free = d - 0.4;
      break;
    }
  }
  for (const s of w.barriers.query(bboxOf([p, end], 0.2))) {
    if (!segmentsCross(p, end, s.a, s.b)) continue;
    // Distance along our sideways ray to the wall.
    const dx = s.b.x - s.a.x;
    const dz = s.b.z - s.a.z;
    const den = r.x * side * dz - r.z * side * dx;
    if (Math.abs(den) < 1e-6) continue;
    const t = ((s.a.x - p.x) * dz - (s.a.z - p.z) * dx) / den;
    if (t >= 0) free = Math.min(free, Math.max(0, t - 0.25));
  }
  if (fixtures)
    for (const f of w.solid.query(bboxOf([p, end], 0.9))) {
      const lateral = ((f.x - p.x) * r.x + (f.z - p.z) * r.z) * side;
      const ahead = Math.abs((f.x - p.x) * -r.z + (f.z - p.z) * r.x);
      if (lateral > 0 && ahead < f.r + 0.4) free = Math.min(free, Math.max(0, lateral - f.r));
    }
  return free;
}

/** On a square or another place where people walk in any direction. */
export function onSquare(w: World, p: Vec2): boolean {
  for (const a of w.map.areas) {
    if (p.x < a.box.minX || p.x > a.box.maxX || p.z < a.box.minZ || p.z > a.box.maxZ) continue;
    if (pointInPolygon(p, a)) return true;
  }
  return false;
}

/** Room beside a walker where there is really ground to walk on: a whole square counts, a road does not. */
export function openRoom(w: World, p: Vec2, heading: number, side: 1 | -1, max: number): number {
  const r = rightOf(heading);
  const free = sideRoom(w, p, heading, side, max);
  for (let d = 0.5; d <= free; d += 0.5) if (!onSquare(w, { x: p.x + r.x * side * d, z: p.z + r.z * side * d })) return d - 0.5;
  return free;
}

/** Metres from a spot to a place on the map. Of a house it is the nearest wall that counts. */
export function distToPlace(w: World, at: Vec2, place: Vec2): number {
  const house = insideBuilding(place, w.buildings);
  if (!house) return dist2(at, place);
  return pointInPolygon(at, house) ? 0 : distToRing(at, house.outer);
}

export function snap(w: World, at: LatLng, mode: TravelMode, maxM = 200): Snap | null {
  return snapToGraph(w.graph, w.map.frame.toLocal(at), mode, maxM, (e) => !e.passage && !e.throughHouse);
}

/** Words people put around a name that the map leaves out. */
const FILLER = new Set(["the", "of", "metro", "station", "tram", "stop", "stanice", "zastavka"]);
/** What people call a kind of place, in English and in Czech, and how the map marks it. */
const KINDS_OF_PLACE: Array<[RegExp, RegExp, string[]]> = [
  [/^(?:cafe|coffee ?(?:shop|house|bar))$/, /^kavarn[aeyu]$/, ["cafe"]],
  [/^church$/, /^(?:kostel[eau]?|chram[eu]?)$/, ["place_of_worship", "church"]],
  [/^museum$/, /^muze(?:um|a|u)$/, ["museum"]],
  [/^gallery$/, /^galeri[ei]$/, ["gallery"]],
  [/^library$/, /^knihovn[aeyu]$/, ["library"]],
  [/^hotel$/, /^hotelu$/, ["hotel"]],
  [/^restaurant$/, /^restaurac[ei]$/, ["restaurant"]],
  [/^(?:viewpoint|lookout)$/, /^vyhlid(?:k[ayu]|ce)$/, ["viewpoint"]],
  [/^tram ?stop$/, /^zastav(?:k[ayu]|ce)$/, ["tram_stop"]],
];
/** Whoever says a name means the church or the house, not the statue or the board that carries it too. */
const SHOWS = new Set(["memorial", "artwork", "information", "wayside_shrine"]);
/** "Charles Bridge" may be a hotel, but nobody means it by "the bridge". */
const CALLS_ITSELF = new Set(["hotel", "hostel", "guest_house", "apartment", "cafe", "restaurant", "parking_entrance"]);
const SQUARE = /\b(?:square|namesti|platz|piazza|plaza)\b/;

interface Called {
  plain: string;
  words: string[];
  stems: string[];
  /** What the thing is: a tower in "powder gate tower", a church in "church of saint nicholas". */
  what: string | undefined;
}
const names = new WeakMap<World, Map<string, Called>>();

/** Without accents and capitals, and with the saints written out. */
function plainName(s: string): string {
  return s
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\bst\b\.?/g, "saint")
    .replace(/\bsv(?:at(?:y|a|e|eho|ou|ych))?\b\.?/g, "svat")
    .replace(/\s+/g, " ")
    .trim();
}

const wordsOf = (s: string) => s.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
/** Czech names change their endings: "u Prašné brány" is at "Prašná brána". */
const stem = (s: string) => (s.length > 4 ? s.replace(/uv$/, "ov").replace(/(?:ovi|emu|eho|ach|ami|ich|ym|em|um|ou|[aeiouy])$/, "") : s);

function called(name: string): Called {
  const plain = plainName(name);
  const words = wordsOf(plain);
  return { plain, words, stems: words.map(stem), what: whatIsIt(plain) };
}
const whatIsIt = (v: string) => wordsOf(v.split(/ (?:of|by|at|in|on|near|before|u|na|v|ve|pod|pred|nad) /)[0]).at(-1);

/** One slip of the finger: a letter wrong, missing or too many, or two the wrong way round. */
function slipped(a: string, b: string): boolean {
  if (a === b) return true;
  if (Math.min(a.length, b.length) < 4 || Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  const rest = (s: string, from: number) => s.slice(from);
  return rest(a, i + 1) === rest(b, i + 1) || rest(a, i) === rest(b, i + 1) || rest(a, i + 1) === rest(b, i) || (a[i] === b[i + 1] && a[i + 1] === b[i] && rest(a, i + 2) === rest(b, i + 2));
}

export interface FoundPlace {
  name: string;
  kind: string;
  at: LatLng;
  /** Metres from where he stands, or from the middle of the map. */
  d: number;
  /** This is what was meant. Otherwise it only looks similar, as while somebody is still typing. */
  sure: boolean;
}

/**
 * Named places, best match first: "charles bridge", "hrad", "a café", a street, a
 * landmark. Somebody who says a name means the place around here, so with `from`
 * the near one of two that would both fit comes first.
 */
export function findPlaces(w: World, query: string, limit = 6, from?: Vec2): FoundPlace[] {
  const asked = plainName(query);
  const q = asked.replace(/^(?:the |an? )?(?:nearest |closest |next |nejblizsi )?/, "");
  if (q.length < 2) return [];
  const nearest = /^(?:the |an? )?(?:nearest|closest|next|nejblizsi) /.test(asked);
  const words = wordsOf(q).filter((s) => s.length > 1 && !FILLER.has(s));
  const [, czech, only] = KINDS_OF_PLACE.find(([en, cs]) => en.test(q) || cs.test(q)) ?? [];
  // "Týn church": the map calls it by its saint and says elsewhere that it is a church.
  const sort = words.length > 1 ? KINDS_OF_PLACE.find(([en, cs]) => words.some((s) => en.test(s) || cs.test(s))) : undefined;
  const besides = sort ? words.filter((s) => !sort[0].test(s) && !sort[1].test(s)) : [];
  let known = names.get(w);
  if (!known) names.set(w, (known = new Map()));
  const look = (s: string) => {
    let c = known.get(s);
    if (!c) known.set(s, (c = called(s)));
    return c;
  };
  const places = new Map<string, FoundPlace & { score: number }>();
  let forgiving = false;
  /** How well it fits what was said, 0 not at all. A long street has the same name on every piece. */
  const judged = new Map<string, { fit: number; same: boolean; sure: boolean; best: string }>();
  const judge = (name: string, kind: string, alt?: string) => {
    let fit = only?.includes(kind) ? 7 : 0;
    let same = fit > 0;
    let sure = same;
    let best = czech?.test(q) ? name : (alt ?? name);
    // Answer in the language it was asked in.
    for (const n of [name, alt]) {
      if (!n) continue;
      const c = look(n);
      const whole = (l: string[]) => l.length > 0 && l.every((s) => c.words.includes(s) || c.stems.includes(stem(s)));
      const meant = forgiving ? words.map((s) => c.words.find((o) => slipped(s, o)) ?? s) : words;
      const said = forgiving ? meant.join(" ") : q;
      const entire = whole(meant);
      // In "Obrazárna Pražského hradu" the last word is not what it is. Short local names and English ones end with it.
      const what = CALLS_ITSELF.has(kind) || (n === name && alt && c.words.length > 2) ? undefined : c.what;
      // The same kind of thing with one word more or less in its name, not something else that is called after it.
      const alike = (entire && what !== undefined && stem(what) === stem(whatIsIt(said) ?? "")) || (sort !== undefined && sort[2].includes(kind) && whole(besides));
      const f = c.plain === said ? 11 : entire && c.words.length === meant.length ? 10 : alike ? 7 : c.plain.startsWith(said) ? (entire ? 6 : 4) : c.plain.includes(` ${said}`) ? 3 : entire ? 2 : meant.length && meant.every((s) => c.plain.includes(s)) ? 1 : 0;
      if (f <= fit) continue;
      fit = f;
      same ||= f >= 10 || alike;
      sure ||= same || (entire && !CALLS_ITSELF.has(kind));
      best = n;
    }
    return { fit, same, sure, best };
  };
  /** `weight`: how much sooner somebody means this place than another one of the same name. */
  const offer = (name: string | undefined, kind: string, p: Vec2, alt?: string, weight = 0) => {
    if (!name) return;
    const key = `${kind}|${name}|${alt}`;
    let j = judged.get(key);
    if (!j) judged.set(key, (j = judge(name, kind, alt)));
    if (!j.fit) return;
    const d = dist2(p, from ?? { x: 0, z: 0 });
    const close = from ? clamp((1500 - d) / 1200, 0, 1) : 0;
    const score = nearest && j.same ? 100 - d / 100 : j.fit + weight + close * (j.same && !SHOWS.has(kind) ? 5 : 1);
    const prev = places.get(name);
    if (prev && prev.score >= score) return;
    places.set(name, { name: j.best, kind, at: w.map.frame.toLatLng(p), d, sure: j.sure, score });
  };
  const middle = (way: World["map"]["ways"][number]) => way.pts[way.pts.length >> 1];
  const all = () => {
    for (const l of w.map.landmarks) offer(l.tags.name, l.kind, l, l.tags["name:en"], SHOWS.has(l.kind) ? -7 : l.tags.wikidata || l.tags.wikipedia ? 2 : 0.5);
    for (const p of w.map.points) offer(p.tags.name, p.kind, p, p.tags["name:en"]);
    for (const a of w.map.areas) offer(a.name, "square", { x: (a.box.minX + a.box.maxX) / 2, z: (a.box.minZ + a.box.maxZ) / 2 }, a.nameEn, 1);
    for (const b of w.map.buildings) if (b.name) offer(b.name, "building", { x: (b.box.minX + b.box.maxX) / 2, z: (b.box.minZ + b.box.maxZ) / 2 }, b.nameEn);
    for (const way of w.map.ways) offer(way.name, "street", middle(way), way.tags["name:en"]);
  };
  all();
  if (!places.size && words.length) {
    forgiving = true;
    judged.clear();
    all();
  }
  // A square is where its middle is, not its nearest corner.
  for (const [name, p] of places) {
    if (p.kind !== "street" || !SQUARE.test(`${look(name).plain} ${look(p.name).plain}`)) continue;
    const parts = w.map.ways.filter((way) => way.name === name).map(middle);
    const c = { x: parts.reduce((s, v) => s + v.x, 0) / parts.length, z: parts.reduce((s, v) => s + v.z, 0) / parts.length };
    const best = parts.reduce((a, b) => (dist2(b, c) < dist2(a, c) ? b : a));
    Object.assign(p, { at: w.map.frame.toLatLng(best), d: dist2(best, from ?? { x: 0, z: 0 }) });
  }
  return [...places.values()]
    .sort((a, b) => b.score - a.score || a.d - b.d)
    .slice(0, limit)
    .map(({ score: _s, ...r }) => r);
}
