/**
 * What a viewer gets to see. One traveller runs on the server; web pages, phones
 * and headsets all watch the same one through these messages.
 *
 * Positions are metres in the area's own frame: x east, y up (above sea level),
 * z south, measured from `origin`. Headings are radians clockwise from north.
 */
import type { LatLng } from "./geo.js";
import type { FixtureKind } from "./fixtures.js";
import type { Person, Role } from "./life.js";
import type { Lesson } from "./memory.js";
import type { Decision, Style } from "./mind.js";
import type { MoveId, Obstacle, Pose } from "./moves.js";
import type { TravelMode } from "./navgraph.js";
import type { ItemKind, OutfitId, TravellerEvent, Vehicle } from "./traveller.js";
import type { WayKind } from "./osm.js";

export interface WireMe {
  x: number;
  y: number;
  z: number;
  h: number;
  v: number;
  pose: Pose;
  /** progress through the pose, 0..1 */
  u: number;
  /** eyes against body: turn and tilt */
  gy: number;
  gp: number;
  outfit: OutfitId;
  mode: TravelMode;
  /** in his hand right now */
  holds?: ItemKind;
  /** pushing his bike, and this far to the left of it (+) or to the right (-) */
  beside?: number;
}

/** How far beside the bike he walks when he pushes it. */
export const BESIDE_M = 0.45;

export interface WirePerson {
  id: string;
  name: string;
  role: Role;
  x: number;
  y: number;
  z: number;
  h: number;
  v: number;
  pose: Person["pose"];
  seed: number;
  real: boolean;
  /** what they are saying right now */
  say?: string;
}

export interface WireCar {
  id: string;
  x: number;
  y: number;
  z: number;
  h: number;
  v: number;
  steer: number;
  braking: boolean;
  seed: number;
}

/** Many times a second. */
export interface Tick {
  type: "tick";
  /** simulation seconds */
  t: number;
  /** simulation seconds per real second */
  speed: number;
  me: WireMe;
  people: WirePerson[];
  cars: WireCar[];
  vehicles: Vehicle[];
}

export interface WireSight {
  id: string;
  kind: "person" | "car" | "obstacle" | "landmark";
  label: string;
  x: number;
  y: number;
  z: number;
  dist: number;
  /** what it takes this person for, and why */
  role?: Role;
  sure?: number;
  because?: string[];
}

/** A few times a second: everything a person reads rather than watches. */
export interface Info {
  type: "info";
  at: LatLng;
  altitude: number;
  street: string;
  status: string;
  energy: number;
  style: Style;
  outfit: OutfitId;
  outfits: OutfitId[];
  items: string[];
  speech: { text: string; to: string } | null;
  thinking: { situation: string; options: string[] } | null;
  mission: {
    title: string;
    goal: string;
    state: "running" | "done" | "failed";
    index: number;
    tasks: string[];
    /** Somebody is waiting: until when, how long that still is, and whether he will be late. */
    due?: { by: string; leftS: number; late: boolean };
  } | null;
  progress: { to: string; doneM: number; totalM: number; etaS: number; elapsedS: number; expectedS: number; modes: TravelMode[] } | null;
  sights: WireSight[];
  obstacles: Obstacle[];
}

export interface WireStretch {
  s0: number;
  s1: number;
  kind: WayKind;
  /** stairs in this flight */
  treads: number;
  name?: string;
  bridge: boolean;
}

/** The way it plans to go. Sent whenever it changes its mind. */
export interface Plan {
  type: "plan";
  legs: Array<{ mode: TravelMode; pts: Array<[number, number, number]>; stretches: WireStretch[] }>;
}

export interface MemoryView {
  type: "memory";
  born: "remembered" | "trained" | "new";
  trips: number;
  metres: number;
  attempts: number;
  failures: number;
  lessons: Lesson[];
  skills: Array<{ move: MoveId; label: string; limit: number; untrained: number; tries: number; wins: number }>;
  pace: Array<{ kind: string; ratio: number; n: number }>;
  people: Array<{ label: string; role: Role; trust: number; met: number }>;
  closed: number;
  /** recent trips: what it expected against what happened */
  history: Array<{ to: string; expectedS: number; actualS: number; problems: number; at: number }>;
}

/** What everybody watching may know about a phone call: that he is making one. */
export interface CallView {
  type: "call";
  id: string;
  /** false: a rehearsal, nobody was phoned */
  live: boolean;
  status: string;
  over: boolean;
}

/** The rest is only for whoever gave him the number, and needs the key they got for it. */
export interface CallDetail extends CallView {
  /** last four digits */
  to: string;
  message: string;
  why?: string;
  transcript: Array<{ who: string; text: string }>;
}

export interface BrainView {
  state: "off" | "ok" | "failing";
  model: string;
  why?: string;
}

/** The drawing comes in square pieces, so that a viewer fetches only those around him. */
export interface Pieces {
  minX: number;
  minZ: number;
  /** metres along one side */
  size: number;
  cols: number;
  rows: number;
  /** row by row from north-west: 1 where there is something to draw */
  has: string;
}

/** First message on every connection, and again when it moves to another part of the world. */
export interface Hello {
  type: "hello";
  origin: LatLng;
  box: { south: number; west: number; north: number; east: number };
  /** changes with the area; fetch the scene again when it does */
  scene: string;
  pieces: Pieces;
  credits: string[];
  groundSource: string;
  brain: BrainView;
  events: Array<TravellerEvent & { at: number }>;
  decisions: Decision[];
}

export type Message =
  | Hello
  | Tick
  | Info
  | Plan
  | MemoryView
  | CallView
  | { type: "event"; event: TravellerEvent & { at: number } }
  | { type: "brain"; brain: BrainView }
  | { type: "notice"; text: string; busy: boolean };

/** Everything needed to draw the area without any map provider. Flat arrays keep it small. */
export interface Scene {
  id: string;
  origin: LatLng;
  ground: { minX: number; minZ: number; step: number; cols: number; rows: number; base: number; /** base64 of uint16, metres = base + v * 0.02 */ data: string };
  buildings: Array<{
    /** outline x,z,x,z… */
    o: number[];
    holes?: number[][];
    /** ground height at its lowest corner */
    y: number;
    min: number;
    h: number;
    /** "unknown" when the map does not say; the viewer may guess */
    roof: string;
    rh: number;
    c?: string;
    rc?: string;
    name?: string;
    /** what the walls are made of; plaster with windows when missing */
    s?: "stone" | "glass" | "plain";
    /** stands in the next piece and is drawn there; here it only shades the ground */
    n?: 1;
  }>;
  /** p = ax,ay,az,bx,by,bz; b = a bridge; d = runs on top of a bridge's outline, which reaches past the bridge itself; t = through a house, under an arch */
  ways: Array<{ k: WayKind; p: number[]; w: number; s: string; b?: 1; d?: 1; t?: 1; steps?: number }>;
  /** Pavements that were measured beside a street, each as ax, az, bx, bz and its width. */
  walks?: number[][];
  squares: Array<{ o: number[]; holes?: number[][]; s: string }>;
  decks: number[][];
  /** at = where it falls: its height in the four corners of the piece, north-west, north-east, south-west, south-east */
  water: Array<{ o: number[]; holes?: number[][]; y: number; at?: [number, number, number, number] }>;
  green: Array<{ o: number[]; k: string }>;
  walls: Array<{ k: string; p: number[]; h: number }>;
  /** x,y,z,kind (0 broadleaf, 1 conifer) */
  trees: number[];
  /** what stands in the street and is walked round; h = where it faces, radians clockwise from north */
  props: Array<{ k: FixtureKind; x: number; y: number; z: number; h: number; name?: string }>;
  labels: Array<{ name: string; kind: string; x: number; y: number; z: number }>;
  /** Only in a piece: west, north, east and south edge of what is its own. What lies beyond only helps to draw it. */
  core?: [number, number, number, number];
  /** Only in a piece: the bridges it draws, each with the ground and the water below the whole of it. */
  bridges?: Array<Pick<Scene, "ground" | "ways" | "decks" | "water">>;
}
