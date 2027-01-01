/**
 * OpenStreetMap → the things a person on foot cares about.
 *
 * Raw OSM is a bag of tagged nodes and ways. This turns it into typed features
 * in local metres: what you can walk on, what you can drive on, what you must
 * never walk through, and what is in the way.
 *
 * Data © OpenStreetMap contributors, ODbL.
 */
import { Frame, bboxOf, clamp, pointInPolygon, pointInRing, ringArea, ringCentroid, dist2, type BBox, type LatLng, type Polygon, type Vec2 } from "./geo.js";
import { finish, type Steps } from "./steps.js";

export interface OsmElement {
  type: "node" | "way" | "relation";
  id: number;
  lat?: number;
  lon?: number;
  nodes?: number[];
  members?: Array<{ type: "node" | "way" | "relation"; ref: number; role: string }>;
  tags?: Record<string, string>;
}

export interface OsmRaw {
  elements: OsmElement[];
}

export type RoofShape = "flat" | "gabled" | "hipped" | "pyramidal" | "skillion" | "dome" | "onion" | "mansard" | "round";

export interface Building extends Polygon {
  id: string;
  /** Height of the lowest part above ground: > 0 for overhangs and bridges between houses. */
  minH: number;
  /** Total height above ground, roof included. */
  height: number;
  roofH: number;
  roof: RoofShape;
  /** The map says nothing about the roof, so `roof` is only a placeholder. */
  roofUnknown: boolean;
  levels: number;
  colour?: string;
  roofColour?: string;
  name?: string;
  nameEn?: string;
  kind: string;
  /** What the walls look like, as far as the map tells. */
  fabric: "plaster" | "stone" | "glass" | "plain";
  /** A detailed piece (building:part) rather than a whole footprint. */
  part: boolean;
  /** True when finer parts exist, so this outline is for collisions, not for drawing. */
  hasParts: boolean;
  /** Can a person walk into it at ground level? Canopies and high overhangs do not block. */
  blocks: boolean;
  box: BBox;
}

export type WayKind =
  | "sidewalk"
  | "footway"
  | "crossing"
  | "steps"
  | "pedestrian"
  | "path"
  | "living"
  | "road"
  | "service"
  | "cycleway"
  | "area"
  | "elevator";

export type CrossingType = "signals" | "zebra" | "unmarked";

export interface Way {
  id: string;
  nodes: number[];
  pts: Vec2[];
  /** Which point of the street on the map its first one is: more than 0 where the loaded piece begins half way along it. */
  from: number;
  tags: Record<string, string>;
  kind: WayKind;
  name?: string;
  width: number;
  surface: string;
  foot: boolean;
  /** 1 = only along the way, -1 = only against it, 0 = both. */
  footDir: 0 | 1 | -1;
  car: boolean;
  carDir: 0 | 1 | -1;
  carSpeed: number;
  bike: boolean;
  bikeDir: 0 | 1 | -1;
  bridge: boolean;
  /** Goes through a building (archway, arcade, corridor). Legal, but it looks like walking through a house. */
  passage: boolean;
  underground: boolean;
  layer: number;
  steps: number;
  /** +1 if the way climbs in its drawing direction, -1 if it descends, 0 unknown. */
  incline: -1 | 0 | 1;
  lit: boolean;
  /** Its pavement is mapped as a separate way, so walkers belong there instead. */
  sidewalkSeparate: boolean;
  /** Which side has a pavement when it is part of this way. */
  sidewalk: "both" | "left" | "right" | "none";
  crossing?: CrossingType;
}

export interface WalkArea extends Polygon {
  id: string;
  nodes: number[];
  name?: string;
  nameEn?: string;
  surface: string;
  box: BBox;
}

export type BarrierKind = "wall" | "fence" | "hedge" | "retaining_wall" | "city_wall" | "kerb" | "chain" | "guard_rail";

export interface LinearBarrier {
  id: string;
  kind: BarrierKind;
  pts: Vec2[];
  height: number;
  box: BBox;
}

export interface PointFeature {
  id: string;
  kind: string;
  x: number;
  z: number;
  tags: Record<string, string>;
}

export interface CityMap {
  frame: Frame;
  box: BBox;
  nodes: Map<number, { x: number; z: number; tags?: Record<string, string> }>;
  buildings: Building[];
  ways: Way[];
  areas: WalkArea[];
  barriers: LinearBarrier[];
  water: Polygon[];
  green: Array<Polygon & { kind: string }>;
  bridgeDecks: Array<Polygon & { name?: string; box: BBox }>;
  trees: Vec2[];
  /** Benches, lamps, bollards, gates, crossings, tram stops, cafés… */
  points: PointFeature[];
  landmarks: PointFeature[];
  tram: Vec2[][];
}

/** "12.5 m", "40'", "3;4" → metres (first value). Undefined when unusable. */
export function parseMetres(v: string | undefined): number | undefined {
  if (!v) return undefined;
  const m = /^\s*(-?\d+(?:[.,]\d+)?)\s*(m|ft|')?/.exec(v);
  if (!m) return undefined;
  const n = Number(m[1].replace(",", "."));
  if (!Number.isFinite(n)) return undefined;
  return m[2] === "ft" || m[2] === "'" ? n * 0.3048 : n;
}

const NOT_WALKABLE = new Set(["construction", "proposed", "motorway", "motorway_link", "trunk", "trunk_link", "raceway", "bus_guideway", "busway", "corridor", "elevator", "no", "platform", "razed", "abandoned"]);
const CAR_SPEED: Record<string, number> = {
  motorway: 110,
  motorway_link: 60,
  trunk: 80,
  trunk_link: 50,
  primary: 50,
  primary_link: 40,
  secondary: 50,
  secondary_link: 40,
  tertiary: 45,
  tertiary_link: 35,
  unclassified: 40,
  residential: 30,
  living_street: 20,
  service: 15,
};
const DEFAULT_WIDTH: Record<WayKind, number> = {
  sidewalk: 2,
  footway: 2.2,
  crossing: 3,
  steps: 2.4,
  pedestrian: 6,
  path: 1.5,
  living: 5.5,
  road: 6.5,
  service: 3.5,
  cycleway: 2.2,
  area: 8,
  elevator: 1.5,
};
const ROAD_WIDTH: Record<string, number> = { primary: 11, secondary: 9, tertiary: 7.5, unclassified: 6, residential: 6 };

const denied = (v: string | undefined) => v === "no" || v === "private" || v === "use_sidepath" || v === "permit" || v === "customers" || v === "delivery";
const allowed = (v: string | undefined) => v === "yes" || v === "designated" || v === "permissive" || v === "destination" || v === "official";

/** Decide who may use a way and how. Returns null when no one can. */
export function classifyWay(id: number, tags: Record<string, string>): Omit<Way, "nodes" | "pts" | "from"> | null {
  const h = tags.highway;
  if (!h || h === "construction" || h === "proposed") return null;
  if (tags.indoor === "yes" || h === "corridor") return null;
  const level = tags.level !== undefined ? Number(tags.level.split(";")[0]) : 0;
  const layer = Number(tags.layer ?? 0) || 0;
  if (level <= -2 || layer <= -2) return null; // deep metro levels: nobody on the street sees them

  const kind: WayKind =
    h === "steps"
      ? "steps"
      : h === "footway"
        ? tags.footway === "sidewalk"
          ? "sidewalk"
          : tags.footway === "crossing"
            ? "crossing"
            : "footway"
        : h === "pedestrian"
          ? "pedestrian"
          : h === "path"
            ? "path"
            : h === "living_street"
              ? "living"
              : h === "cycleway"
                ? tags.cycleway === "crossing"
                  ? "crossing"
                  : "cycleway"
                : h === "service" || h === "track"
                  ? "service"
                  : h === "elevator"
                    ? "elevator"
                    : "road";

  // --- on foot
  let foot = !NOT_WALKABLE.has(h);
  if (denied(tags.access) && !allowed(tags.foot)) foot = false;
  if (denied(tags.foot)) foot = false;
  if (h === "cycleway" && !allowed(tags.foot) && tags.segregated === undefined) foot = false;
  if ((h === "trunk" || h === "primary") && tags.foot === undefined && tags.sidewalk === undefined && tags["sidewalk:both"] === undefined) foot = false;

  // --- by car
  let car = h in CAR_SPEED;
  const motor = tags.motorcar ?? tags.motor_vehicle ?? tags.vehicle ?? tags.access;
  if (motor === "no" || motor === "private" || motor === "permit" || motor === "delivery" || motor === "agricultural" || motor === "forestry") car = false;
  if (h === "service" && (tags.service === "emergency_access" || tags.service === "drive-through")) car = false;
  const oneway = tags.oneway === "yes" || tags.oneway === "1" || tags.junction === "roundabout" ? 1 : tags.oneway === "-1" ? -1 : 0;

  // --- by bike
  const b = tags.bicycle;
  let bike = h === "cycleway" || (h in CAR_SPEED && !h.startsWith("motorway") && !h.startsWith("trunk")) || h === "path" || h === "track";
  if (h === "footway" || h === "pedestrian") bike = allowed(b);
  if (denied(b) || b === "dismount" || h === "steps") bike = false;
  if (denied(tags.access) && !allowed(b)) bike = false;
  if ((tags.vehicle === "no" || tags.vehicle === "private") && !allowed(b)) bike = false;

  if (!foot && !car && !bike) return null;

  const lanes = Number(tags.lanes);
  const width =
    parseMetres(tags.width) ??
    (kind === "road" ? (lanes ? lanes * 3.1 : ROAD_WIDTH[h.replace("_link", "")]) : undefined) ??
    DEFAULT_WIDTH[kind];

  const sw = tags["sidewalk:both"] ?? tags.sidewalk;
  const left = tags["sidewalk:left"];
  const right = tags["sidewalk:right"];
  const sidewalkSeparate = sw === "separate" || left === "separate" || right === "separate" || tags.foot === "use_sidepath";
  const sidewalk: Way["sidewalk"] =
    sw === "both" || sw === "yes"
      ? "both"
      : sw === "left" || left === "yes"
        ? "left"
        : sw === "right" || right === "yes"
          ? "right"
          : "none";

  let crossing: CrossingType | undefined;
  if (kind === "crossing") {
    const c = `${tags.crossing ?? ""} ${tags["crossing:signals"] ?? ""} ${tags["crossing:markings"] ?? ""}`;
    crossing = c.includes("traffic_signals") || tags["crossing:signals"] === "yes" ? "signals" : /zebra|marked|uncontrolled/.test(c) && !c.includes("unmarked") ? "zebra" : "unmarked";
  }

  const maxspeed = Number(/\d+/.exec(tags.maxspeed ?? "")?.[0]);
  const inc = tags.incline ?? "";
  return {
    id: `w${id}`,
    tags,
    kind,
    name: tags.name,
    width: Math.max(0.8, Math.min(width, 30)),
    surface: tags.surface ?? (kind === "road" ? "asphalt" : "paving_stones"),
    foot,
    footDir: tags["oneway:foot"] === "yes" || tags["foot:backward"] === "no" || (tags.conveying === "forward" && h === "steps") ? 1 : tags["foot:forward"] === "no" ? -1 : 0,
    car,
    carDir: oneway as 0 | 1 | -1,
    carSpeed: (Number.isFinite(maxspeed) ? Math.min(maxspeed, CAR_SPEED[h] ?? 30) : (CAR_SPEED[h] ?? 30)) / 3.6,
    bike,
    bikeDir: tags["oneway:bicycle"] === "no" ? 0 : (oneway as 0 | 1 | -1),
    bridge: !!tags.bridge && tags.bridge !== "no",
    passage: tags.tunnel === "building_passage" || (tags.covered !== undefined && tags.covered !== "no"),
    underground: (tags.tunnel !== undefined && tags.tunnel !== "no" && tags.tunnel !== "building_passage") || level < 0 || (layer < 0 && tags.tunnel !== "building_passage"),
    layer,
    steps: kind === "steps" ? Number(tags.step_count) || 0 : 0,
    incline: inc === "up" || /^\d/.test(inc) ? 1 : inc === "down" || inc.startsWith("-") ? -1 : 0,
    lit: tags.lit === "yes",
    sidewalkSeparate,
    sidewalk,
    crossing,
  };
}

const ROOFS: Record<string, RoofShape> = {
  flat: "flat",
  gabled: "gabled",
  "half-hipped": "gabled",
  saltbox: "gabled",
  gambrel: "mansard",
  mansard: "mansard",
  hipped: "hipped",
  side_hipped: "hipped",
  many: "hipped",
  pyramidal: "pyramidal",
  cone: "pyramidal",
  skillion: "skillion",
  dome: "dome",
  round: "round",
  onion: "onion",
};
const OPEN_BELOW = new Set(["roof", "carport", "canopy", "bridge", "no"]);
const TALL: Record<string, number> = { church: 20, cathedral: 34, chapel: 9, tower: 28, synagogue: 14, palace: 18, castle: 18 };
const LOW: Record<string, number> = { garage: 2.8, garages: 2.8, shed: 2.6, kiosk: 3, hut: 2.8, greenhouse: 3, service: 3.2, toilets: 3, transformer_tower: 6 };

const SACRED = new Set(["church", "cathedral", "chapel", "basilica", "monastery", "religious", "tower", "bell_tower", "buttress", "gate", "fort", "city_wall"]);
const SHEDS = new Set(["garage", "garages", "shed", "service", "roof", "hut", "transformer_tower", "warehouse", "industrial", "carport", "wall"]);
function fabricOf(tags: Record<string, string>, kind: string, levels: number): Building["fabric"] {
  const m = tags["building:material"] ?? "";
  if (/glass/.test(m) || kind === "greenhouse") return "glass";
  if (/stone|granite|marble|rock/.test(m)) return "stone";
  if (SACRED.has(kind) || tags.amenity === "place_of_worship" || /^(tower|buttress)$/.test(tags.man_made ?? "")) return m ? "plain" : "stone";
  // A palace is a "castle" on the map too, but it has storeys and windows.
  if (!levels && /^(castle|city_gate|tower|fort|church|ruins|monument|memorial|citywalls)$/.test(tags.historic ?? "")) return "stone";
  return SHEDS.has(kind) ? "plain" : "plaster";
}

function buildingFrom(id: string, tags: Record<string, string>, outer: Vec2[], holes: Vec2[][]): Building {
  const part = tags["building:part"] !== undefined && tags.building === undefined;
  const kind = (part ? tags["building:part"] : tags.building) ?? "yes";
  const levels = Number((tags["building:levels"] ?? "").split(";")[0]) || 0;
  const roofLevels = Number(tags["roof:levels"]) || 0;
  const roof = ROOFS[tags["roof:shape"] ?? ""] ?? undefined;
  const minLevel = Number(tags["building:min_level"]) || 0;
  const minH = parseMetres(tags.min_height) ?? minLevel * 3.1;
  let height = parseMetres(tags.height) ?? 0;
  if (!height && levels) height = levels * 3.2 + 0.6 + (roof && roof !== "flat" ? Math.max(roofLevels, 1) * 2.6 : roofLevels * 2.6);
  // 0 = unknown: filled in from the neighbours once every building is read.
  const box = bboxOf(outer);
  const span = Math.min(box.maxX - box.minX, box.maxZ - box.minZ);
  const roofGuess = !roof || roof === "flat" ? 0 : roof === "dome" ? span / 2 : roof === "onion" ? span * 1.1 : roof === "pyramidal" ? Math.min(span, 14) : Math.min(span * 0.42, 7);
  return {
    id,
    outer,
    holes,
    minH,
    height: height || (TALL[kind] ?? LOW[kind] ?? 0),
    roofH: parseMetres(tags["roof:height"]) ?? (roofLevels ? roofLevels * 2.8 : roofGuess),
    roof: roof ?? "flat",
    roofUnknown: roof === undefined,
    levels,
    colour: tags["building:colour"],
    roofColour: tags["roof:colour"],
    name: tags.name,
    nameEn: tags["name:en"],
    kind,
    fabric: fabricOf(tags, kind, levels),
    part,
    hasParts: false,
    blocks: !OPEN_BELOW.has(kind) && minH < 2.2 && Number(tags.layer ?? 0) >= 0 && tags.location !== "underground",
    box,
  };
}

const BARRIER_HEIGHT: Record<BarrierKind, number> = { wall: 1.8, fence: 1.5, hedge: 1.2, retaining_wall: 1.6, city_wall: 6, kerb: 0.12, chain: 0.6, guard_rail: 0.8 };
const SIGHTS = new Set<string | undefined>(["attraction", "museum", "gallery", "viewpoint", "zoo", "aquarium"]);
const PUBLIC = new Set<string | undefined>(["place_of_worship", "theatre", "arts_centre", "concert_hall", "townhall", "library", "university"]);
const POINT_KEYS = ["highway", "barrier", "amenity", "railway"] as const;

/** Stitch a multipolygon's member ways into closed rings. */
function stitchRings(parts: number[][]): number[][] {
  const open = parts.filter((p) => p.length > 1).map((p) => p.slice());
  const rings: number[][] = [];
  while (open.length) {
    const ring = open.pop()!;
    while (ring[0] !== ring[ring.length - 1]) {
      const end = ring[ring.length - 1];
      const i = open.findIndex((p) => p[0] === end || p[p.length - 1] === end);
      if (i < 0) break;
      const next = open.splice(i, 1)[0];
      if (next[0] !== end) next.reverse();
      ring.push(...next.slice(1));
    }
    if (ring.length > 3 && ring[0] === ring[ring.length - 1]) rings.push(ring);
  }
  return rings;
}

/** Where the roof begins and where it ends, metres above the ground, for houses that have been measured. */
export type RoofHeights = ReadonlyMap<string, readonly [eaves: number, top: number]>;

/** `known`: is this spot part of the loaded piece? A street that runs out of it ends there. */
export const parseOsm = (raw: OsmRaw, origin: LatLng, roofs?: RoofHeights, known?: (p: LatLng) => boolean): CityMap => finish(parseSteps(raw, origin, roofs, known));

export function* parseSteps(raw: OsmRaw, origin: LatLng, roofs?: RoofHeights, known: (p: LatLng) => boolean = () => true): Steps<CityMap> {
  const frame = new Frame(origin);
  const nodes: CityMap["nodes"] = new Map();
  const wayById = new Map<number, OsmElement>();
  let n = 0;
  for (const e of raw.elements) {
    if (++n % 4000 === 0) yield;
    if (e.type === "node" && e.lat !== undefined && e.lon !== undefined) {
      const prev = nodes.get(e.id);
      nodes.set(e.id, { ...frame.toLocal({ lat: e.lat, lng: e.lon }), tags: e.tags ?? prev?.tags });
    } else if (e.type === "way") {
      // The same way can arrive twice: once tagged, once as a bare skeleton.
      const prev = wayById.get(e.id);
      if (!prev || (!prev.tags && e.tags)) wayById.set(e.id, e);
    }
  }
  const toPts = (ids: number[]): Vec2[] => {
    const out: Vec2[] = [];
    for (const id of ids) {
      const n = nodes.get(id);
      if (n) out.push({ x: n.x, z: n.z });
    }
    return out;
  };
  const closed = (ids: number[] | undefined): ids is number[] => !!ids && ids.length > 3 && ids[0] === ids[ids.length - 1];
  const openRing = (pts: Vec2[]) => (pts.length > 1 && dist2(pts[0], pts[pts.length - 1]) < 0.01 ? pts.slice(0, -1) : pts);

  const map: CityMap = {
    frame,
    box: { minX: 0, minZ: 0, maxX: 0, maxZ: 0 },
    nodes,
    buildings: [],
    ways: [],
    areas: [],
    barriers: [],
    water: [],
    green: [],
    bridgeDecks: [],
    trees: [],
    points: [],
    landmarks: [],
    tram: [],
  };

  const addArea = (id: string, tags: Record<string, string>, ids: number[], outer: Vec2[], holes: Vec2[][]) => {
    if (denied(tags.access) || denied(tags.foot) || tags.indoor === "yes" || Number(tags.layer ?? 0) < 0 || Number((tags.level ?? "0").split(";")[0]) < 0) return;
    map.areas.push({ id, nodes: ids, outer, holes, name: tags.name, nameEn: tags["name:en"], surface: tags.surface ?? "paving_stones", box: bboxOf(outer) });
  };
  /** Houses that the map puts one level above the street. */
  const upstairs = new Set<string>();
  const addPolygon = (id: string, tags: Record<string, string>, ids: number[], outer: Vec2[], holes: Vec2[][]) => {
    if (outer.length < 3) return;
    if (Number(tags.layer) >= 1) upstairs.add(id);
    if (tags.building !== undefined || tags["building:part"] !== undefined) {
      // A chapel under the square is no house on it.
      const below = tags.location === "underground" || Number(tags.layer ?? 0) < 0;
      if (!below && tags.building !== "no" && tags["building:part"] !== "no") map.buildings.push(buildingFrom(id, tags, outer, holes));
    } else if (tags.natural === "water") map.water.push({ outer, holes });
    else if (tags.man_made === "bridge") map.bridgeDecks.push({ outer, holes, name: tags.name, box: bboxOf(outer) });
    else if (tags.highway === "pedestrian" || (tags.highway === "footway" && tags.area === "yes")) addArea(id, tags, ids, outer, holes);
    else if (tags.leisure || tags.landuse || tags.natural) map.green.push({ outer, holes, kind: tags.leisure ?? tags.landuse ?? tags.natural });
  };

  /** Anything somebody would travel to see. A single house of note is only found by its name. */
  const addSight = (id: string, t: Record<string, string>, outer: Vec2[]) => {
    const noted = t.wikidata || t.wikipedia;
    if (!t.name || t.highway || t["building:part"] || outer.length < 3) return;
    if (!SIGHTS.has(t.tourism) && !t.historic && !(noted && PUBLIC.has(t.amenity))) return;
    map.landmarks.push({ id, kind: t.historic && t.historic !== "yes" ? t.historic : (t.tourism ?? t.amenity ?? "historic"), ...ringCentroid(outer), tags: t });
  };

  const usedInRelation = new Set<number>();
  for (const e of raw.elements) {
    if (e.type !== "relation" || !e.tags || !e.members) continue;
    if (++n % 50 === 0) yield;
    if (e.tags.type !== "multipolygon" && e.tags.type !== "building") continue;
    if (e.tags.type === "building") continue; // a grouping of parts; the outline arrives as its own way
    const outerIds = stitchRings(e.members.filter((m) => m.type === "way" && m.role !== "inner").map((m) => wayById.get(m.ref)?.nodes ?? []));
    const inner = stitchRings(e.members.filter((m) => m.type === "way" && m.role === "inner").map((m) => wayById.get(m.ref)?.nodes ?? [])).map((r) => openRing(toPts(r)));
    outerIds.forEach((ids, i) => {
      const outer = openRing(toPts(ids));
      addPolygon(`r${e.id}${i ? `_${i}` : ""}`, e.tags!, ids, outer, inner.filter((h) => h.length > 2 && pointInRing(h[0], outer)));
    });
    for (const m of e.members) if (m.type === "way" && m.role !== "inner") usedInRelation.add(m.ref);
    const rings = outerIds.map(toPts).sort((a, b) => Math.abs(ringArea(b)) - Math.abs(ringArea(a)));
    if (rings.length) addSight(`r${e.id}`, e.tags, openRing(rings[0]));
  }

  for (const e of wayById.values()) {
    const tags = e.tags;
    if (!tags || !e.nodes) continue;
    if (++n % 400 === 0) yield;
    const isClosed = closed(e.nodes);
    if (isClosed && (tags.building !== undefined || tags["building:part"] !== undefined)) {
      addPolygon(`w${e.id}`, tags, e.nodes, openRing(toPts(e.nodes)), []);
      continue;
    }
    if (tags.highway) {
      if (isClosed && tags.area === "yes") {
        addPolygon(`w${e.id}`, tags, e.nodes, openRing(toPts(e.nodes)), []);
        continue;
      }
      const c = classifyWay(e.id, tags);
      if (c) {
        const ids = e.nodes.filter((id) => nodes.has(id));
        const inside = ids.map((id) => known(frame.toLatLng(nodes.get(id)!)));
        for (let from = 0; from + 1 < ids.length; from++) {
          let to = from;
          while (to + 1 < ids.length && (inside[to] || inside[to + 1])) to++;
          if (to === from) continue;
          const part = ids.slice(from, to + 1);
          map.ways.push({ ...c, nodes: part, pts: toPts(part), from });
          from = to;
        }
      }
      continue;
    }
    if (tags.railway === "tram") {
      map.tram.push(toPts(e.nodes));
      continue;
    }
    if (tags.barrier) {
      const k = tags.barrier as BarrierKind;
      if (k in BARRIER_HEIGHT) {
        const pts = toPts(e.nodes);
        if (pts.length > 1) map.barriers.push({ id: `w${e.id}`, kind: k, pts, height: parseMetres(tags.height) ?? BARRIER_HEIGHT[k], box: bboxOf(pts, 0.5) });
      }
      if (!tags.natural && !tags.leisure && !tags.landuse) continue;
    }
    if (isClosed && !usedInRelation.has(e.id)) addPolygon(`w${e.id}`, tags, e.nodes, openRing(toPts(e.nodes)), []);
  }

  yield;
  for (const [id, { x, z, tags: t }] of nodes) {
    if (!t) continue;
    if (++n % 4000 === 0) yield;
    if (t.natural === "tree") map.trees.push({ x, z });
    for (const k of POINT_KEYS) if (t[k]) map.points.push({ id: `n${id}`, kind: t[k] === "yes" ? k : t[k], x, z, tags: t });
    if (t.name && (t.tourism || t.historic)) map.landmarks.push({ id: `n${id}`, kind: t.tourism ?? t.historic, x, z, tags: t });
  }
  yield;
  for (const e of wayById.values()) if (e.tags && e.nodes) addSight(`w${e.id}`, e.tags, openRing(toPts(e.nodes)));

  yield;
  if (roofs) useMeasured(map.buildings, roofs);
  finishBuildings(map.buildings);
  raiseBridges(map, upstairs);
  yield;
  const all: Vec2[] = [];
  for (const w of map.ways) all.push(...w.pts);
  for (const b of map.buildings) all.push({ x: b.box.minX, z: b.box.minZ }, { x: b.box.maxX, z: b.box.maxZ });
  map.box = all.length ? bboxOf(all) : map.box;
  return map;
}

/** So high above the street a passage from house to house begins. */
const HEADROOM_M = 4.2;
/** Larger than this is no passage but a house of its own, which stands on the ground next to the street. */
const PASSAGE_M2 = 400;
/** A passage is mostly above the street: so many square metres of it at most for every metre of street below. */
const PER_M = 20;

/** A small house one level up with a street below it is a bridge from one house to the next: people walk and drive through under it. */
function raiseBridges(map: CityMap, upstairs: ReadonlySet<string>) {
  for (const b of map.buildings) {
    const size = Math.abs(ringArea(b.outer));
    if (!upstairs.has(b.id) || !b.blocks || b.minH > 0 || size > PASSAGE_M2) continue;
    let below = 0;
    for (const w of map.ways) {
      if (w.layer >= 1 || w.passage || w.underground) continue;
      for (let i = 1; i < w.pts.length; i++) {
        const [p, q] = [w.pts[i - 1], w.pts[i]];
        if (Math.max(p.x, q.x) < b.box.minX || Math.min(p.x, q.x) > b.box.maxX || Math.max(p.z, q.z) < b.box.minZ || Math.min(p.z, q.z) > b.box.maxZ) continue;
        const d = dist2(p, q);
        const n = Math.ceil(d * 2);
        for (let k = 0.5; k < n; k++) if (pointInPolygon({ x: p.x + ((q.x - p.x) * k) / n, z: p.z + ((q.z - p.z) * k) / n }, b)) below += d / n;
      }
    }
    if (below < 3 || size > PER_M * below) continue;
    b.blocks = false;
    b.minH = HEADROOM_M;
    b.height = Math.max(b.height, HEADROOM_M + 3);
  }
}

/** A measured height beats a counted storey: old towns are full of houses with "2 levels" that are 20 m tall. */
function useMeasured(list: Building[], roofs: RoofHeights) {
  for (const b of list) {
    const m = roofs.get(b.id);
    if (!m) continue;
    const [eaves, top] = m;
    const rise = top - eaves;
    b.height = top;
    b.levels ||= Math.max(1, Math.round(eaves / 3.6));
    if (b.roofUnknown) {
      b.roof = rise < 1.6 ? "flat" : "hipped";
      b.roofUnknown = false;
    }
    if (b.roof === "flat") b.roofH = 0;
    else if (b.roof !== "dome" && b.roof !== "onion" && b.roof !== "pyramidal") b.roofH = clamp(rise, 1.2, 10);
  }
}

/** Give unknown heights their neighbours' median, and mark outlines that have finer parts. */
function finishBuildings(list: Building[]) {
  const cells = new Map<string, Building[]>();
  const cell = 80;
  const key = (x: number, z: number) => `${Math.floor(x / cell)}:${Math.floor(z / cell)}`;
  for (const b of list) {
    const k = key(b.box.minX, b.box.minZ);
    const l = cells.get(k);
    if (l) l.push(b);
    else cells.set(k, [b]);
  }
  const around = (b: Building): Building[] => {
    const out: Building[] = [];
    const cx = Math.floor(b.box.minX / cell);
    const cz = Math.floor(b.box.minZ / cell);
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) out.push(...(cells.get(`${cx + i}:${cz + j}`) ?? []));
    return out;
  };
  for (const b of list) {
    if (b.height > 0) continue;
    const area = Math.abs(ringArea(b.outer));
    const known = around(b)
      .filter((o) => !o.part && o.levels > 0 && o.height > 0)
      .map((o) => o.height)
      .sort((p, q) => p - q);
    b.height = area < 30 ? 3.2 : known.length >= 3 ? known[known.length >> 1] : 9;
  }
  const parts = list.filter((b) => b.part);
  const outlines = list.filter((b) => !b.part);
  const inside = new Map<Building, Set<Building>>();
  for (const p of parts) {
    const c = ringCentroid(p.outer);
    for (const o of around(p).concat(outlines.length < 400 ? outlines : [])) {
      if (o.part || o.box.minX > c.x || o.box.maxX < c.x || o.box.minZ > c.z || o.box.maxZ < c.z) continue;
      if (!pointInRing(c, o.outer)) continue;
      const own = inside.get(o);
      if (own) own.add(p);
      else inside.set(o, new Set([p]));
      // The towers of a stone church are stone, even where only the church says so.
      if (o.fabric === "stone" && p.fabric === "plaster" && !p.levels) p.fabric = "stone";
    }
  }
  // A part without a whole around it is a house of its own.
  const owned = new Set([...inside.values()].flatMap((own) => [...own]));
  for (const p of parts) if (!owned.has(p) && p.blocks) p.part = false;
  for (const [o, own] of inside) {
    // Parts replace the outline only where they stand on the ground. Four turrets forty metres up need the tower under them.
    const whole = Math.abs(ringArea(o.outer));
    let standing = 0;
    let raised = 0;
    let lowest = Infinity;
    for (const p of own) {
      const a = Math.abs(ringArea(p.outer));
      if (p.minH <= 3) standing += a;
      else {
        raised += a;
        lowest = Math.min(lowest, p.minH);
      }
    }
    if (standing >= whole * 0.5) o.hasParts = true;
    else if (raised > 0) {
      // One wing on pillars does not make the whole house a ground floor.
      const most = raised >= whole * 0.4;
      if (lowest < o.height && (most || lowest > o.height * 0.5)) o.height = lowest;
      if (most) {
        // The parts are its roof.
        o.roof = "flat";
        o.roofUnknown = false;
        o.roofH = 0;
      }
    }
  }
  for (const b of list) b.roofH = Math.min(b.roofH, Math.max(0, b.height - b.minH) * (b.part ? 1 : 0.75));
}
