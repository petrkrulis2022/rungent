/** Turns a loaded area into something a viewer can draw: houses, streets, stairs, water, trees. */
import { closestOnSegment, leadsUnderground, lerp, pave, pointInPolygon, sampleGrid, type GEdge, type Polygon, type Scene, type Vec2, type Vec3, type World } from "@rundown/rungent-ai/traveller";
import type { Area } from "./area.js";
import { shells } from "./shells.js";

const cm = (v: number) => Math.round(v * 100) / 100;
const flat = (r: Vec2[]) => r.flatMap((p) => [cm(p.x), cm(p.z)]);
const holesOf = (p: Polygon) => (p.holes.length ? { holes: p.holes.map(flat) } : {});

export function buildScene(area: Area, id: string): Scene {
  const w = area.world;
  const { map, graph } = w;
  const spans = map.bridgeDecks.map((d) => deckWays(w, d));
  const top = new Set(spans.flat());
  // A bridge is drawn as a slab, so the ground underneath stays out of sight.
  const fine = pave(w.ground, graph, (e) => (top.has(e) ? 0.06 : 0));
  const lowest = (r: Vec2[]) => Math.min(...r.map((p) => sampleGrid(fine, p)));
  const average = (r: Vec2[]) => r.reduce((s, p) => s + sampleGrid(w.ground, p), 0) / r.length;

  const anyBridge = graph.edges.filter((e) => e.bridge);
  /** Height of the street on this bridge, next to p. */
  const deckHeight = (p: Vec2, ways: readonly GEdge[]) => {
    let best = Infinity;
    let y = sampleGrid(w.ground, p);
    for (const e of ways.length ? ways : anyBridge) {
      const a = graph.nodes[e.a];
      const b = graph.nodes[e.b];
      const h = closestOnSegment(p, a, b);
      if (h.d < best) {
        best = h.d;
        y = lerp(a.y, b.y, h.t);
      }
    }
    return y;
  };

  const deckAt = (p: Vec2) => map.bridgeDecks.findIndex((d) => pointInPolygon(p, d));
  const thingHeight = (p: Vec2) => {
    const i = deckAt(p);
    return i < 0 ? sampleGrid(fine, p) : deckHeight(p, spans[i]);
  };

  return {
    id,
    origin: map.frame.origin,
    ground: { minX: fine.minX, minZ: fine.minZ, step: fine.step, cols: fine.cols, rows: fine.rows, ...packHeights(fine.h) },
    buildings: shells(map.buildings, (b) => lowest(b.outer))
      .map(({ b, ...ring }) => ({ o: flat(ring.outer), ...holesOf(ring), y: cm(lowest(b.outer)), min: cm(b.minH), h: cm(b.height), roof: b.roofUnknown ? "unknown" : b.roof, rh: cm(b.roofH), c: b.colour, rc: b.roofColour, name: b.name, ...(b.fabric === "plaster" ? {} : { s: b.fabric }) })),
    ways: graph.edges
      .filter((e) => e.kind !== "area" && !e.underground && e.kind !== "elevator" && !leadsUnderground(graph, e))
      .map((e) => {
        const a = graph.nodes[e.a];
        const b = graph.nodes[e.b];
        return { k: e.kind, p: [a.x, a.y, a.z, b.x, b.y, b.z].map(cm), w: cm(e.width), s: e.surface, ...(e.bridge ? { b: 1 as const } : {}), ...(top.has(e) ? { d: 1 as const } : {}), ...(e.passage || e.throughHouse ? { t: 1 as const } : {}), ...(e.kind === "steps" ? { steps: Math.max(1, Math.round(e.steps > 0 ? e.steps : Math.abs(b.y - a.y) / 0.165)) } : {}) };
      }),
    squares: map.areas.map((a) => ({ o: flat(a.outer), ...holesOf(a), s: a.surface })),
    decks: map.bridgeDecks.map((d, i) => d.outer.flatMap((p) => [cm(p.x), cm(deckHeight(p, spans[i])), cm(p.z)])),
    water: map.water.map((p) => ({ o: flat(p.outer), ...holesOf(p), y: cm(waterLevel(w, p)) })),
    green: map.green.map((g) => ({ o: flat(g.outer), k: g.kind })),
    walls: map.barriers.filter((b) => b.kind !== "kerb").map((b) => ({ k: b.kind, p: flat(b.pts), h: cm(b.height) })),
    trees: w.fixtures.filter((f) => f.kind === "tree").flatMap((t, i) => [cm(t.x), cm(sampleGrid(fine, t)), cm(t.z), i % 9 === 0 ? 1 : 0]),
    props: w.fixtures.filter((f) => f.kind !== "tree").map((f) => ({ k: f.kind, x: cm(f.x), y: cm(thingHeight(f)), z: cm(f.z), h: cm(f.heading), ...(f.name ? { name: f.name } : {}) })),
    labels: map.landmarks.filter((l) => l.tags.wikidata || l.tags.wikipedia).map((l) => ({ name: l.tags["name:en"] ?? l.tags.name, kind: l.kind, x: cm(l.x), y: cm(average([l])), z: cm(l.z) })),
  };
}

/** Only what is within r metres of a spot, for the phone of somebody who stands there. Real trees and lamps are in its camera picture already; what it needs instead are street names, to find the spot on a map. */
export function around(s: Scene, w: World, at: Vec2, r: number): Scene {
  const near = (v: number[], step = 2) => {
    let [x0, x1, z0, z1] = [Infinity, -Infinity, Infinity, -Infinity];
    for (let i = 0; i + step <= v.length; i += step) {
      const [x, z] = [v[i], v[i + step - 1]];
      [x0, x1, z0, z1] = [Math.min(x0, x), Math.max(x1, x), Math.min(z0, z), Math.max(z1, z)];
    }
    return x0 < at.x + r && x1 > at.x - r && z0 < at.z + r && z1 > at.z - r;
  };
  const { ground: g } = s;
  const cut = (mid: number, min: number, n: number) => {
    const from = Math.min(n - 2, Math.max(0, Math.floor((mid - r - min) / g.step)));
    return { from, n: Math.min(n - from, Math.max(2, Math.ceil((mid + r - min) / g.step) + 1 - from)) };
  };
  const c = cut(at.x, g.minX, g.cols);
  const q = cut(at.z, g.minZ, g.rows);
  const all = Buffer.from(g.data, "base64");
  const data = Buffer.concat(Array.from({ length: q.n }, (_, i) => ((q.from + i) * g.cols + c.from) * 2).map((i) => all.subarray(i, i + c.n * 2)));
  return {
    id: s.id,
    origin: s.origin,
    ground: { minX: g.minX + c.from * g.step, minZ: g.minZ + q.from * g.step, step: g.step, cols: c.n, rows: q.n, base: g.base, data: data.toString("base64") },
    buildings: s.buildings.filter((b) => near(b.o)),
    ways: s.ways.filter((w) => near(w.p, 3)),
    squares: s.squares.filter((a) => near(a.o)),
    decks: s.decks.filter((d) => near(d, 3)),
    water: s.water.filter((a) => near(a.o)),
    green: s.green.filter((a) => near(a.o)),
    walls: s.walls.filter((a) => near(a.p)),
    trees: [],
    props: [],
    labels: streetNames(w, at, r),
  };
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
function deckWays(w: World, deck: Polygon): GEdge[] {
  const { nodes, edges } = w.graph;
  const middle = (e: GEdge) => ({ x: (nodes[e.a].x + nodes[e.b].x) / 2, y: (nodes[e.a].y + nodes[e.b].y) / 2, z: (nodes[e.a].z + nodes[e.b].z) / 2 });
  const inside = edges.filter((e) => e.kind !== "area" && e.kind !== "steps" && e.kind !== "elevator" && !e.underground && pointInPolygon(middle(e), deck)).map((e) => ({ e, m: middle(e) }));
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

/** Rivers lie flat at the lowest bank. */
function waterLevel(w: World, p: Polygon): number {
  const inside = p.outer.filter((q) => q.x > w.map.box.minX && q.x < w.map.box.maxX && q.z > w.map.box.minZ && q.z < w.map.box.maxZ);
  const h = (inside.length ? inside : p.outer).map((q) => sampleGrid(w.ground, q)).sort((a, b) => a - b);
  return h[Math.floor(h.length * 0.1)] ?? 0;
}

function packHeights(h: Float32Array): { base: number; data: string } {
  let base = Infinity;
  for (const v of h) base = Math.min(base, v);
  base = Math.floor(base);
  const out = Buffer.alloc(h.length * 2);
  h.forEach((v, i) => out.writeUInt16LE(Math.min(65535, Math.max(0, Math.round((v - base) / 0.02))), i * 2));
  return { base, data: out.toString("base64") };
}
