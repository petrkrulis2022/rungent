/**
 * Turns a loaded area into something a viewer can draw: houses, streets, stairs,
 * water, trees. A whole city would choke a browser, so it is handed out in square
 * pieces, and a viewer fetches those around him.
 */
import { bboxOf, clamp, clipLine, clipRing, closestOnSegment, GridIndex, headingOf, leadsUnderground, lerp, pave, paved, pointInPolygon, rightOf, type BBox, type GEdge, type Pieces, type Polygon, type Relief, type Scene, type Steps, type Vec2, type Vec3, type World } from "@rundown/rungent-ai/traveller";
import type { Area } from "./area.js";
import { shells, type Shell } from "./shells.js";
import { grown, tileAt } from "./tiles.js";

/** Side of a piece, metres: a whole number of the page's fine ground tiles. */
const PIECE_M = 384;
/** Every piece knows the ground this many samples beyond its edge, or the light on it would show a seam there. */
const APRON = 2;
/** So far beyond its edge a street can still shape a piece: a wide road, and the kerb beside it. */
const STREETS_M = 12;
/** Water is cut this far outside a piece, so that the river bed is dug on both sides of the edge. */
const WATER_M = 8;
/** Longer water than this falls on its way: it gets its own level at every corner of the pieces. */
const RIVER_M = 600;
/** So many spots on a river tell its level. */
const GAUGES = 24;

const cm = (v: number) => Math.round(v * 100) / 100;
const flat = (r: Vec2[]) => r.flatMap((p) => [cm(p.x), cm(p.z)]);
const holesOf = (p: Polygon) => (p.holes.length ? { holes: p.holes.map(flat) } : {});
const wider = (b: BBox, m: number): BBox => ({ minX: b.minX - m, minZ: b.minZ - m, maxX: b.maxX + m, maxZ: b.maxZ + m });
const middle = (b: BBox): Vec2 => ({ x: (b.minX + b.maxX) / 2, z: (b.minZ + b.maxZ) / 2 });
const EVERYWHERE: BBox = { minX: -Infinity, minZ: -Infinity, maxX: Infinity, maxZ: Infinity };
const touch = (a: BBox, b: BBox) => a.minX <= b.maxX && a.maxX >= b.minX && a.minZ <= b.maxZ && a.maxZ >= b.minZ;

/** How the drawing of this area is divided, and where there is anything to draw. */
export function piecesOf({ world, strip }: Area): Pieces {
  const { minX, minZ, step, cols, rows } = world.ground;
  const g = { minX, minZ, size: PIECE_M, cols: Math.ceil(((cols - 1) * step) / PIECE_M), rows: Math.ceil(((rows - 1) * step) / PIECE_M) };
  // Beside the way the land goes on for a bit, only without houses.
  const near = strip && grown(strip.tiles, 1);
  const has = Array.from({ length: g.cols * g.rows }, (_, k) => {
    if (!near) return 1;
    const at = [0, 0.5, 1].flatMap((u) => [0, 0.5, 1].map((v) => ({ x: minX + ((k % g.cols) + u) * PIECE_M, z: minZ + (Math.floor(k / g.cols) + v) * PIECE_M })));
    return at.some((p) => near.has(tileAt(world.map.frame.toLatLng(p)))) ? 1 : 0;
  });
  return { ...g, has: has.join("") };
}

type Water = Polygon & { box: BBox; y: number; river: boolean };

export class Drawing {
  readonly id: string;
  readonly pieces: Pieces;
  private readonly w: World;
  /** The ground as it is drawn: like the one he walks on, but out of sight under a bridge. */
  private readonly fine: Relief;
  /** The streets on top of each bridge. */
  private readonly spans: GEdge[][];
  private readonly top: Set<GEdge>;
  private readonly houses: Shell[];
  private readonly houseAt = new GridIndex<number>(64);
  private readonly water: Water[];
  private readonly levels = new Map<string, number>();
  private readonly trees: Vec2[];

  private constructor(area: Area, id: string, spans: GEdge[][], fine: Relief, houses: Shell[]) {
    this.id = id;
    this.pieces = piecesOf(area);
    this.w = area.world;
    this.spans = spans;
    this.top = new Set(spans.flat());
    this.fine = fine;
    this.houses = houses;
    houses.forEach((h, i) => this.houseAt.insert(i, h.b.box));
    this.water = this.w.map.water.map((p) => {
      const box = bboxOf(p.outer);
      return { ...p, box, y: this.lowBank(p), river: Math.max(box.maxX - box.minX, box.maxZ - box.minZ) > RIVER_M };
    });
    this.trees = this.w.fixtures.filter((f) => f.kind === "tree");
  }

  /** Looks at every house once, so it takes a while. */
  static *of(area: Area, id: string): Steps<Drawing> {
    const w = area.world;
    const spans: GEdge[][] = [];
    for (const d of w.map.bridgeDecks) {
      spans.push(deckWays(w, d));
      yield;
    }
    const top = new Set(spans.flat());
    // A bridge is drawn as a slab, so the ground underneath stays out of sight.
    const fine = pave(w.ground, w.graph, (e) => (top.has(e) ? 0.06 : 0));
    const foot = new Map<object, number>();
    for (const [i, b] of w.map.buildings.entries()) {
      if (i % 50 === 0) yield;
      foot.set(b, Math.min(...b.outer.map((p) => fine.at(p))));
    }
    const houses = yield* shells(w.map.buildings, (b) => foot.get(b)!);
    yield;
    return new Drawing(area, id, spans, fine, houses);
  }

  /** One piece with everything it takes to draw it. Null where there is none. */
  piece(i: number, j: number): Scene | null {
    const { minX, minZ, size, cols, has } = this.pieces;
    if (!(i >= 0 && i < cols) || has[j * cols + i] !== "1") return null;
    const x = minX + i * size;
    const z = minZ + j * size;
    const n = size / this.fine.step;
    const core = { minX: x, minZ: z, maxX: x + size, maxZ: z + size };
    const own = (p: Vec2) => p.x >= core.minX && p.x < core.maxX && p.z >= core.minZ && p.z < core.maxZ;
    const { bridgeDecks } = this.w.map;
    return {
      ...this.near(core, own),
      core: [x, z, x + size, z + size],
      ground: this.ground(i * n - APRON, j * n - APRON, n + 1 + 2 * APRON, n + 1 + 2 * APRON),
      walls: this.w.map.barriers.filter((b) => b.kind !== "kerb" && touch(b.box, core)).flatMap((b) => clipLine(b.pts, core).map((p) => ({ k: b.kind, p: flat(p), h: cm(b.height) }))),
      water: this.wet(core, true),
      // A bridge is longer than a piece, and its arches stand in the river: it brings along all it needs.
      bridges: bridgeDecks.flatMap((d, k) => (own(middle(d.box)) ? [this.bridge(k)] : [])),
    };
  }

  private bridge(k: number): NonNullable<Scene["bridges"]>[number] {
    const box = wider(this.w.map.bridgeDecks[k].box, 16);
    const { minX, minZ, step } = this.fine;
    const c = Math.floor((box.minX - minX) / step);
    const r = Math.floor((box.minZ - minZ) / step);
    return { ground: this.ground(c, r, Math.ceil((box.maxX - minX) / step) + 1 - c, Math.ceil((box.maxZ - minZ) / step) + 1 - r), ways: this.ways(wider(box, STREETS_M)), decks: [this.deck(k)], water: this.wet(box, false) };
  }

  /** Everything within a box, all of it, or simply everything there is. */
  cut(box?: BBox): Scene {
    const { minX, minZ, step, cols, rows } = this.fine;
    const span = (from: number, to: number, min: number, n: number): [number, number] => {
      const a = clamp(Math.floor((from - min) / step), 0, n - 2);
      return [a, clamp(Math.ceil((to - min) / step) + 1 - a, 2, n - a)];
    };
    const [c, nc] = box ? span(box.minX, box.maxX, minX, cols) : [0, cols];
    const [r, nr] = box ? span(box.minZ, box.maxZ, minZ, rows) : [0, rows];
    const b = box ?? EVERYWHERE;
    return {
      ...this.near(b, () => true),
      ground: this.ground(c, r, nc, nr),
      walls: this.w.map.barriers.filter((v) => v.kind !== "kerb" && touch(v.box, b)).map((v) => ({ k: v.kind, p: flat(v.pts), h: cm(v.height) })),
      water: this.water.filter((v) => touch(v.box, b)).map((v) => ({ o: flat(v.outer), ...holesOf(v), y: cm(v.y) })),
    };
  }

  /** What stands and lies here. What only reaches in from next door is marked, or left out if it does not matter. */
  private near(box: BBox, own: (p: Vec2) => boolean): Omit<Scene, "ground" | "walls" | "water"> {
    const { map, fixtures } = this.w;
    const houses = (box === EVERYWHERE ? this.houses.map((_, i) => i) : this.houseAt.query(wider(box, 3)).sort((a, b) => a - b)).map((i) => this.houses[i]);
    // The way through a house has to be there wherever its front is drawn.
    const drawn = houses.filter((h) => own(middle(h.b.box))).reduce((all, { b }) => ({ minX: Math.min(all.minX, b.box.minX), minZ: Math.min(all.minZ, b.box.minZ), maxX: Math.max(all.maxX, b.box.maxX), maxZ: Math.max(all.maxZ, b.box.maxZ) }), box);
    const here = wider(box, STREETS_M);
    return {
      id: this.id,
      origin: map.frame.origin,
      buildings: houses.map(({ b, ...ring }) => ({
        o: flat(ring.outer),
        ...holesOf(ring),
        y: cm(Math.min(...b.outer.map((p) => this.fine.at(p)))),
        min: cm(b.minH),
        h: cm(b.height),
        roof: b.roofUnknown ? "unknown" : b.roof,
        rh: cm(b.roofH),
        c: b.colour,
        rc: b.roofColour,
        name: b.name,
        ...(b.fabric === "plaster" ? {} : { s: b.fabric }),
        ...(own(middle(b.box)) ? {} : { n: 1 as const }),
      })),
      ways: this.ways(wider(drawn, STREETS_M), (e) => e.passage || e.throughHouse || touch(this.boxOf(e), here)),
      walks: this.walks(here),
      squares: map.areas.filter((a) => touch(a.box, wider(box, 4))).map((a) => ({ o: flat(a.outer), ...holesOf(a), s: a.surface })),
      decks: map.bridgeDecks.flatMap((d, i) => (touch(d.box, here) ? [this.deck(i)] : [])),
      green: map.green.filter((g) => touch(bboxOf(g.outer), wider(box, 4))).map((g) => ({ o: flat(g.outer), k: g.kind })),
      trees: this.trees.flatMap((t, i) => (own(t) ? [cm(t.x), cm(this.fine.at(t)), cm(t.z), i % 9 === 0 ? 1 : 0] : [])),
      props: fixtures.filter((f) => f.kind !== "tree" && own(f)).map((f) => ({ k: f.kind, x: cm(f.x), y: cm(this.thingHeight(f)), z: cm(f.z), h: cm(f.heading), ...(f.name ? { name: f.name } : {}) })),
      labels: map.landmarks.filter((l) => (l.tags.wikidata || l.tags.wikipedia) && own(l)).map((l) => ({ name: l.tags["name:en"] ?? l.tags.name, kind: l.kind, x: cm(l.x), y: cm(this.w.ground.at(l)), z: cm(l.z) })),
    };
  }

  private boxOf(e: GEdge): BBox {
    const { nodes } = this.w.graph;
    return bboxOf([nodes[e.a], nodes[e.b]]);
  }

  private ways(box: BBox, wanted: (e: GEdge) => boolean = () => true): Scene["ways"] {
    const { graph } = this.w;
    return (box.minX === -Infinity ? graph.edges : graph.index.query(box).sort((p, q) => p.id - q.id))
      .filter((e) => e.kind !== "area" && !e.underground && e.kind !== "elevator" && !leadsUnderground(graph, e) && wanted(e))
      .map((e) => {
        const a = graph.nodes[e.a];
        const b = graph.nodes[e.b];
        // From kerb to kerb, which is seldom as far to the left as to the right of its line on the map.
        const [left, right] = this.open(e) ? e.beside!.map((s) => (s ? s[0] : e.width / 2)) : [e.width / 2, e.width / 2];
        const r = rightOf(headingOf(b.x - a.x, b.z - a.z));
        const [dx, dz] = [(r.x * (right - left)) / 2, (r.z * (right - left)) / 2];
        return { k: e.kind, p: [a.x + dx, a.y, a.z + dz, b.x + dx, b.y, b.z + dz].map(cm), w: cm(left + right), s: e.surface, ...(e.bridge ? { b: 1 as const } : {}), ...(this.top.has(e) ? { d: 1 as const } : {}), ...(e.passage || e.throughHouse ? { t: 1 as const } : {}), ...(e.kind === "steps" ? { steps: Math.max(1, Math.round(e.steps > 0 ? e.steps : Math.abs(b.y - a.y) / 0.165)) } : {}) };
      });
  }

  /** A street with its kerbs measured, under the open sky and on firm ground. */
  private open = (e: GEdge) => e.beside !== undefined && !e.bridge && !e.passage && !e.throughHouse && !e.underground && !this.top.has(e);

  /** The pavements beside measured streets. */
  private walks(box: BBox): number[][] {
    const { graph } = this.w;
    return (box.minX === -Infinity ? graph.edges : graph.index.query(box).sort((p, q) => p.id - q.id)).filter((e) => this.open(e) && touch(this.boxOf(e), box)).flatMap((e) => {
      const [a, b] = [graph.nodes[e.a], graph.nodes[e.b]];
      const r = rightOf(headingOf(b.x - a.x, b.z - a.z));
      return e.beside!.flatMap((s, k) => {
        if (!paved(s)) return [];
        const off = ((k ? 1 : -1) * (s[1] + s[2])) / 2;
        return [[a.x + r.x * off, a.z + r.z * off, b.x + r.x * off, b.z + r.z * off, s[2] - s[1]].map(cm)];
      });
    });
  }

  private ground(c: number, r: number, cols: number, rows: number): Scene["ground"] {
    const { h, ...g } = this.fine.cut(c, r, cols, rows);
    return { ...g, ...packHeights(h) };
  }

  // ------------------------------------------------------------------ bridges

  private deck(i: number): number[] {
    return this.w.map.bridgeDecks[i].outer.flatMap((p) => [cm(p.x), cm(this.deckHeight(p, this.spans[i])), cm(p.z)]);
  }

  /** Height of the street on this bridge, next to p. */
  private deckHeight(p: Vec2, ways: readonly GEdge[]): number {
    const { graph } = this.w;
    let best = Infinity;
    let y = this.w.ground.at(p);
    for (const e of ways.length ? ways : graph.index.near(p, 80).filter((e) => e.bridge)) {
      const a = graph.nodes[e.a];
      const b = graph.nodes[e.b];
      const h = closestOnSegment(p, a, b);
      if (h.d < best) {
        best = h.d;
        y = lerp(a.y, b.y, h.t);
      }
    }
    return y;
  }

  private thingHeight(p: Vec2): number {
    const i = this.w.map.bridgeDecks.findIndex((d) => p.x >= d.box.minX && p.x <= d.box.maxX && p.z >= d.box.minZ && p.z <= d.box.maxZ && pointInPolygon(p, d));
    return i < 0 ? this.fine.at(p) : this.deckHeight(p, this.spans[i]);
  }

  // ------------------------------------------------------------------ water

  /** Still water lies as low as its lowest banks. */
  private lowBank(p: Polygon): number {
    const { box } = this.w.map;
    const inside = p.outer.filter((q) => q.x > box.minX && q.x < box.maxX && q.z > box.minZ && q.z < box.maxZ);
    const h = (inside.length ? inside : p.outer).map((q) => this.w.ground.at(q)).sort((a, b) => a - b);
    return h[Math.floor(h.length * 0.1)];
  }

  /** A river lies as high as the survey saw its surface next to that spot. Its banks say less: in a city they are walls. */
  private level(k: number, x: number, z: number): number {
    const key = `${k}:${x}:${z}`;
    let y = this.levels.get(key);
    if (y === undefined) this.levels.set(key, (y = this.surface(this.water[k], { x, z }) ?? this.water[k].y));
    return y;
  }

  private surface(river: Water, at: Vec2): number | null {
    const { box } = this.w.map;
    const middle = (all: Vec2[], part: number) => {
      const near = all.map((p) => ({ p, d: Math.hypot(p.x - at.x, p.z - at.z) })).sort((a, b) => a.d - b.d).slice(0, GAUGES);
      return near.map(({ p }) => this.w.ground.at(p)).sort((a, b) => a - b)[Math.floor(near.length * part)];
    };
    const known = (p: Vec2) => p.x > box.minX && p.x < box.maxX && p.z > box.minZ && p.z < box.maxZ;
    for (const [reach, step] of [[360, 40], [1200, 100]]) {
      const wet: Vec2[] = [];
      for (let u = -reach; u <= reach; u += step)
        for (let v = -reach; v <= reach; v += step) {
          const p = { x: at.x + u, z: at.z + v };
          if (known(p) && touch(river.box, { minX: p.x, maxX: p.x, minZ: p.z, maxZ: p.z }) && pointInPolygon(p, river)) wet.push(p);
        }
      if (wet.length >= GAUGES) return middle(wet, 0.4);
    }
    // Too narrow for that: then the lowest spots on its banks.
    const banks = river.outer.filter((p) => known(p) && Math.hypot(p.x - at.x, p.z - at.z) < 1200);
    return banks.length ? middle(banks, 0.1) : null;
  }

  /** The water in this box. A river falls evenly from corner to corner, so that the next piece carries on where this one ends. */
  private wet(box: BBox, falls: boolean): Scene["water"] {
    const cutter = wider(box, WATER_M);
    return this.water.flatMap((v, k) => {
      if (!touch(v.box, cutter)) return [];
      const o = clipRing(v.outer, cutter);
      if (o.length < 3) return [];
      const holes = v.holes.map((h) => clipRing(h, cutter)).filter((h) => h.length > 2);
      const shape = { o: flat(o), ...(holes.length ? { holes: holes.map(flat) } : {}) };
      if (!v.river) return [{ ...shape, y: cm(v.y) }];
      if (!falls) return [{ ...shape, y: cm(this.level(k, (box.minX + box.maxX) / 2, (box.minZ + box.maxZ) / 2)) }];
      const at = [this.level(k, box.minX, box.minZ), this.level(k, box.maxX, box.minZ), this.level(k, box.minX, box.maxZ), this.level(k, box.maxX, box.maxZ)].map(cm) as [number, number, number, number];
      return [{ ...shape, y: Math.min(...at), at }];
    });
  }
}

/** Only what is within r metres of a spot, for the phone of somebody who stands there. Real trees and lamps are in its camera picture already; what it needs instead are street names, to find the spot on a map. */
export function around(d: Drawing, w: World, at: Vec2, r: number): Scene {
  return { ...d.cut({ minX: at.x - r, minZ: at.z - r, maxX: at.x + r, maxZ: at.z + r }), trees: [], props: [], labels: streetNames(w, at, r) };
}

/** Where to write the names: on the longest straight stretches, and again further along. */
function streetNames(w: World, at: Vec2, r: number): Scene["labels"] {
  const { nodes, edges } = w.graph;
  const out: Scene["labels"] = [];
  for (const e of edges.filter((e) => e.name && e.len > 6).sort((a, b) => b.len - a.len)) {
    const [x, y, z] = (["x", "y", "z"] as const).map((k) => cm((nodes[e.a][k] + nodes[e.b][k]) / 2));
    if (Math.hypot(x - at.x, z - at.z) < r && !out.some((l) => l.name === e.name && Math.hypot(l.x - x, l.z - z) < 70)) out.push({ name: e.name!, kind: "street", x, y, z });
  }
  return out;
}

/**
 * The streets that run on top of a bridge's outline. The outline often reaches
 * past the last arch onto firm ground, so not every one is called a bridge on
 * the map; and what passes underneath has to be left out.
 */
function deckWays(w: World, deck: World["map"]["bridgeDecks"][number]): GEdge[] {
  const { nodes } = w.graph;
  const middle = (e: GEdge) => ({ x: (nodes[e.a].x + nodes[e.b].x) / 2, y: (nodes[e.a].y + nodes[e.b].y) / 2, z: (nodes[e.a].z + nodes[e.b].z) / 2 });
  const inside = w.graph.index.query(deck.box).sort((p, q) => p.id - q.id).filter((e) => e.kind !== "area" && e.kind !== "steps" && e.kind !== "elevator" && !e.underground && pointInPolygon(middle(e), deck)).map((e) => ({ e, m: middle(e) }));
  const near = (m: Vec3, list: typeof inside) => {
    let best = Infinity;
    let y = m.y;
    for (const { e } of list) {
      const h = closestOnSegment(m, nodes[e.a], nodes[e.b]);
      if (h.d >= best) continue;
      best = h.d;
      y = lerp(nodes[e.a].y, nodes[e.b].y, h.t);
    }
    return { d: best, y };
  };
  const bridges = inside.filter((i) => i.e.bridge);
  const upper = bridges.filter((i) => !bridges.some((o) => o !== i && o.m.y > i.m.y + 3 && Math.hypot(o.m.x - i.m.x, o.m.z - i.m.z) < 14));
  if (!upper.length) return inside.map((i) => i.e);
  const kept = [...upper];
  // Outwards from the bridge, street by street, as long as they carry on at its height.
  let rest = inside.filter((i) => !i.e.bridge);
  for (let grew = true; grew; ) {
    grew = false;
    rest = rest.filter((i) => {
      const n = near(i.m, kept);
      if (Math.abs(n.y - i.m.y) > 0.6 + 0.12 * n.d || n.d > 22) return true;
      kept.push(i);
      grew = true;
      return false;
    });
  }
  return kept.map((i) => i.e);
}

function packHeights(h: Float32Array): { base: number; data: string } {
  let base = Infinity;
  for (const v of h) base = Math.min(base, v);
  base = Math.floor(base);
  const out = Buffer.alloc(h.length * 2);
  h.forEach((v, i) => out.writeUInt16LE(Math.min(65535, Math.max(0, Math.round((v - base) / 0.02))), i * 2));
  return { base, data: out.toString("base64") };
}
