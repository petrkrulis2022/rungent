/**
 * A city in small squares, the ones every web map uses: about 400 m wide in
 * Prague. A trip across town needs only the squares along the way, and the next
 * trip finds most of them on the disk.
 */
import type { LatLng, OsmRaw } from "@rundown/rungent-ai/traveller";
import { M_PER_LAT, lngM, type Box } from "./sources.js";

/** So many squares lie side by side around the whole earth. */
const N = 2 ** 16;
/** Heights along one side of a square: one every 3 m. */
export const PX = 128;

/** Squares by their number. */
export type Tiles = ReadonlySet<number>;
const idOf = (x: number, y: number) => x * N + y;
export const cornerOf = (id: number) => ({ x: Math.floor(id / N), y: id % N });

/** A spot on the earth, counted in squares from the north-west. */
const spot = (p: LatLng) => ({ x: ((p.lng + 180) / 360) * N, y: ((1 - Math.asinh(Math.tan((p.lat * Math.PI) / 180)) / Math.PI) / 2) * N });
const latAt = (y: number) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / N))) * 180) / Math.PI;
const lngAt = (x: number) => (x / N) * 360 - 180;

export function tileAt(p: LatLng): number {
  const s = spot(p);
  return idOf(Math.floor(s.x), Math.floor(s.y));
}

/** Several squares side by side. */
export interface Block {
  x: number;
  y: number;
  w: number;
  h: number;
}
export const boxOf = (b: Block): Box => ({ north: latAt(b.y), south: latAt(b.y + b.h), west: lngAt(b.x), east: lngAt(b.x + b.w) });
export const tilesOf = (b: Block) => Array.from({ length: b.w * b.h }, (_, i) => idOf(b.x + (i % b.w), b.y + Math.floor(i / b.w)));

export function boundsOf(tiles: Tiles): Box {
  const at = [...tiles].map(cornerOf);
  const x = Math.min(...at.map((t) => t.x));
  const y = Math.min(...at.map((t) => t.y));
  return boxOf({ x, y, w: Math.max(...at.map((t) => t.x)) + 1 - x, h: Math.max(...at.map((t) => t.y)) + 1 - y });
}

/** Square kilometres. */
export function sizeOf(tiles: Tiles): number {
  let sum = 0;
  for (const id of tiles) {
    const b = boxOf({ ...cornerOf(id), w: 1, h: 1 });
    sum += ((b.north - b.south) * M_PER_LAT * (b.east - b.west) * lngM(b.north)) / 1e6;
  }
  return sum;
}

/** Every square that comes closer than this to a spot. */
export function around(p: LatLng, marginM: number): number[] {
  const nw = spot({ lat: p.lat + marginM / M_PER_LAT, lng: p.lng - marginM / lngM(p.lat) });
  const se = spot({ lat: p.lat - marginM / M_PER_LAT, lng: p.lng + marginM / lngM(p.lat) });
  const [x, y] = [Math.floor(nw.x), Math.floor(nw.y)];
  return tilesOf({ x, y, w: Math.floor(se.x) + 1 - x, h: Math.floor(se.y) + 1 - y });
}

/** The same along a line. */
export function along(line: readonly LatLng[], marginM: number): Set<number> {
  const out = new Set<number>();
  line.forEach((b, i) => {
    const a = line[Math.max(0, i - 1)];
    const n = Math.max(1, Math.ceil(metres(a, b) / 60));
    for (let k = 1; k <= n; k++) for (const t of around({ lat: a.lat + ((b.lat - a.lat) * k) / n, lng: a.lng + ((b.lng - a.lng) * k) / n }, marginM)) out.add(t);
  });
  return out;
}

export const metres = (a: LatLng, b: LatLng) => Math.hypot((a.lat - b.lat) * M_PER_LAT, (a.lng - b.lng) * lngM((a.lat + b.lat) / 2));

/** These squares and the ones up to `by` around them. */
export function grown(tiles: Tiles, by: number): Set<number> {
  const out = new Set<number>();
  for (const id of tiles) {
    const { x, y } = cornerOf(id);
    for (const t of tilesOf({ x: x - by, y: y - by, w: 2 * by + 1, h: 2 * by + 1 })) out.add(t);
  }
  return out;
}

/** The same squares as few rectangles, none longer than `side`. */
export function blocksOf(tiles: Iterable<number>, side: number): Block[] {
  const left = new Set(tiles);
  const out: Block[] = [];
  for (const id of [...left].map(cornerOf).sort((a, b) => a.y - b.y || a.x - b.x)) {
    const { x, y } = id;
    if (!left.has(idOf(x, y))) continue;
    let w = 1;
    while (w < side && left.has(idOf(x + w, y))) w++;
    let h = 1;
    while (h < side && Array.from({ length: w }, (_, i) => idOf(x + i, y + h)).every((t) => left.has(t))) h++;
    const b = { x, y, w, h };
    for (const t of tilesOf(b)) left.delete(t);
    out.push(b);
  }
  return out;
}

// ==================================================================== the map

/** Which things on the map belong to which square: a street to each one it runs through, a house or a lake to each one it could touch. */
export function share(raw: OsmRaw, tiles: Tiles): Map<number, OsmRaw> {
  const nodes = new Map<number, { x: number; y: number }>();
  const ways = new Map<number, OsmRaw["elements"][number]>();
  for (const e of raw.elements) {
    if (e.type === "node" && e.lat !== undefined && e.lon !== undefined) nodes.set(e.id, spot({ lat: e.lat, lng: e.lon }));
    // The same way can arrive twice: once tagged, once as a bare skeleton.
    else if (e.type === "way" && (e.tags || !ways.has(e.id))) ways.set(e.id, e);
  }
  const out = new Map<number, { nodes: Set<number>; ways: Set<number>; relations: OsmRaw["elements"] }>();
  for (const t of tiles) out.set(t, { nodes: new Set(), ways: new Set(), relations: [] });
  const over = (ids: readonly number[]) => {
    let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
    for (const id of ids) {
      const p = nodes.get(id);
      if (p) [x0, y0, x1, y1] = [Math.min(x0, p.x), Math.min(y0, p.y), Math.max(x1, p.x), Math.max(y1, p.y)];
    }
    if (x1 < x0) return [];
    // A lake can be larger than the whole trip: then going through our own squares is quicker.
    const b = { x: Math.floor(x0), y: Math.floor(y0), w: Math.floor(x1) + 1 - Math.floor(x0), h: Math.floor(y1) + 1 - Math.floor(y0) };
    if (b.w * b.h <= tiles.size) return tilesOf(b).filter((t) => tiles.has(t));
    return [...tiles].filter((t) => {
      const c = cornerOf(t);
      return c.x >= b.x && c.x < b.x + b.w && c.y >= b.y && c.y < b.y + b.h;
    });
  };
  for (const [id, w] of ways) {
    if (!w.tags || !w.nodes?.length) continue;
    const open = w.nodes[0] !== w.nodes[w.nodes.length - 1];
    const touched = open ? new Set(w.nodes.slice(1).flatMap((n, i) => over([w.nodes![i], n]))) : over(w.nodes);
    for (const t of touched) out.get(t)!.ways.add(id);
  }
  for (const e of raw.elements) {
    if (e.type === "node" && e.tags) out.get(idOf(Math.floor(nodes.get(e.id)!.x), Math.floor(nodes.get(e.id)!.y)))?.nodes.add(e.id);
    if (e.type !== "relation") continue;
    const members = (e.members ?? []).filter((m) => m.type === "way" && ways.has(m.ref)).map((m) => m.ref);
    for (const t of over(members.flatMap((m) => ways.get(m)!.nodes ?? []))) {
      const mine = out.get(t)!;
      mine.relations.push(e);
      for (const m of members) mine.ways.add(m);
    }
  }
  const node = new Map(raw.elements.filter((e) => e.type === "node").map((e) => [e.id, e]));
  // Of a node that came twice the one with tags counts.
  for (const e of raw.elements) if (e.type === "node" && e.tags) node.set(e.id, e);
  return new Map(
    [...out].map(([t, m]) => {
      for (const w of m.ways) for (const n of ways.get(w)!.nodes ?? []) m.nodes.add(n);
      return [t, { elements: [...[...m.nodes].flatMap((n) => node.get(n) ?? []), ...[...m.ways].map((w) => ways.get(w)!), ...m.relations] }];
    })
  );
}

/** The other way round: one map out of many squares, always in the same order. */
export function join(parts: Iterable<OsmRaw>): OsmRaw {
  const kinds = { node: new Map<number, OsmRaw["elements"][number]>(), way: new Map<number, OsmRaw["elements"][number]>(), relation: new Map<number, OsmRaw["elements"][number]>() };
  for (const p of parts) for (const e of p.elements) if (e.tags || !kinds[e.type].has(e.id)) kinds[e.type].set(e.id, e);
  return { elements: Object.values(kinds).flatMap((k) => [...k.values()].sort((a, b) => a.id - b.id)) };
}

// ==================================================================== the ground

/** Heights anywhere on these squares. Beyond them the ground goes on as it was at the edge. */
export function groundOver(tiles: ReadonlyMap<number, Float32Array>): (p: LatLng) => number {
  const nearest = new Map<number, number>();
  const instead = (id: number): number => {
    let best = nearest.get(id);
    if (best === undefined) {
      const { x, y } = cornerOf(id);
      let d = Infinity;
      for (const t of tiles.keys()) {
        const c = cornerOf(t);
        const far = Math.hypot(c.x - x, c.y - y);
        if (far < d) [d, best] = [far, t];
      }
      nearest.set(id, best!);
    }
    return best!;
  };
  const pixel = (px: number, py: number): number => {
    let id = idOf(Math.floor(px / PX), Math.floor(py / PX));
    let h = tiles.get(id);
    if (!h) h = tiles.get((id = instead(id)))!;
    const c = cornerOf(id);
    return h[Math.min(PX - 1, Math.max(0, py - c.y * PX)) * PX + Math.min(PX - 1, Math.max(0, px - c.x * PX))];
  };
  return (p) => {
    const s = spot(p);
    const px = s.x * PX - 0.5;
    const py = s.y * PX - 0.5;
    const ix = Math.floor(px);
    const iy = Math.floor(py);
    const u = px - ix;
    const v = py - iy;
    return (pixel(ix, iy) * (1 - u) + pixel(ix + 1, iy) * u) * (1 - v) + (pixel(ix, iy + 1) * (1 - u) + pixel(ix + 1, iy + 1) * u) * v;
  };
}

/** The heights of every square in a block, asked of `at` where groundOver expects them. */
export function sampled(b: Block, at: (p: LatLng) => number): Map<number, Float32Array> {
  return new Map(
    tilesOf(b).map((id) => {
      const { x, y } = cornerOf(id);
      const h = new Float32Array(PX * PX);
      for (let r = 0; r < PX; r++) {
        const lat = latAt(y + (r + 0.5) / PX);
        for (let c = 0; c < PX; c++) h[r * PX + c] = at({ lat, lng: lngAt(x + (c + 0.5) / PX) });
      }
      return [id, h];
    })
  );
}
