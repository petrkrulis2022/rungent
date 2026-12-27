/**
 * What is under a foot: street, stair tread or bridge deck.
 *
 * The drawing and the walking both ask here, so a shoe always lands on what is
 * visible. Nothing is stored about Google's model; this is our own open map.
 */
import type { Scene } from "@rundown/traveller";

export interface Stair {
  ax: number;
  az: number;
  /** unit vector a→b, always uphill */
  dx: number;
  dz: number;
  len: number;
  low: number;
  high: number;
  /** number of steps */
  n: number;
  half: number;
}

export interface Under {
  y: number;
  stair: Stair | null;
}

interface Span {
  ax: number;
  ay: number;
  az: number;
  bx: number;
  by: number;
  bz: number;
  half: number;
}

/** Something to stand on: one piece of town, or all of them together. */
export interface Footing {
  /** What a foot lands on here. `near` picks the level where streets run above each other. */
  at(x: number, z: number, near: number): Under;
  /** Height of the drawn ground. */
  ground(x: number, z: number): number;
  /** Height of the bridge deck nearest to this spot, if one is within reach. */
  deck(x: number, z: number, near: number, reach?: number): number | null;
  onDeck(x: number, z: number): boolean;
  /** Is the ground drawn there at all? */
  has(x: number, z: number): boolean;
}

export interface Terrain {
  minX: number;
  minZ: number;
  step: number;
  cols: number;
  rows: number;
  h: Float32Array;
}

const CELL = 16;

/** Things looked up by the square they touch. */
class Cells<T> {
  private readonly map = new Map<number, T[]>();
  add(minX: number, minZ: number, maxX: number, maxZ: number, v: T) {
    for (let i = Math.floor(minX / CELL); i <= Math.floor(maxX / CELL); i++)
      for (let j = Math.floor(minZ / CELL); j <= Math.floor(maxZ / CELL); j++) {
        const k = i * 100003 + j;
        const list = this.map.get(k);
        if (list) list.push(v);
        else this.map.set(k, [v]);
      }
  }
  at(x: number, z: number): readonly T[] {
    return this.map.get(Math.floor(x / CELL) * 100003 + Math.floor(z / CELL)) ?? NONE;
  }
}
const NONE: readonly never[] = [];

export function decodeGround(g: Scene["ground"]): Terrain {
  const raw = atob(g.data);
  const h = new Float32Array(g.cols * g.rows);
  for (let i = 0; i < h.length; i++) h[i] = g.base + (raw.charCodeAt(i * 2) + raw.charCodeAt(i * 2 + 1) * 256) * 0.02;
  return { minX: g.minX, minZ: g.minZ, step: g.step, cols: g.cols, rows: g.rows, h };
}

export function inRing(x: number, z: number, o: readonly number[], stride = 2): boolean {
  let inside = false;
  const n = o.length / stride;
  const zi = stride - 1;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const az = o[i * stride + zi];
    const bz = o[j * stride + zi];
    if (az > z !== bz > z && x < ((o[j * stride] - o[i * stride]) * (z - az)) / (bz - az) + o[i * stride]) inside = !inside;
  }
  return inside;
}

/** The points of the ground grid inside an outline: `rings` is its edge and the edges of its holes. */
function* within(t: Terrain, rings: readonly (readonly number[])[]): Generator<number> {
  let north = Infinity;
  let south = -Infinity;
  for (let i = 1; i < rings[0].length; i += 2) {
    north = Math.min(north, rings[0][i]);
    south = Math.max(south, rings[0][i]);
  }
  const last = Math.min(t.rows - 1, Math.floor((south - t.minZ) / t.step));
  for (let r = Math.max(0, Math.ceil((north - t.minZ) / t.step)); r <= last; r++) {
    const z = t.minZ + r * t.step;
    const cuts: number[] = [];
    for (const o of rings)
      for (let i = 0, j = o.length - 2; i < o.length; j = i, i += 2) {
        if (o[i + 1] > z === o[j + 1] > z) continue;
        cuts.push(o[i] + ((z - o[i + 1]) / (o[j + 1] - o[i + 1])) * (o[j] - o[i]));
      }
    cuts.sort((a, b) => a - b);
    for (let k = 0; k + 1 < cuts.length; k += 2) for (let c = Math.max(0, Math.ceil((cuts[k] - t.minX) / t.step)); c <= Math.min(t.cols - 1, Math.floor((cuts[k + 1] - t.minX) / t.step)); c++) yield r * t.cols + c;
  }
}

/** The river bed lies below the river, or the ground would show through the water. A square built over the river stays where it is. */
function sink(t: Terrain, w: Scene["water"][number], squares: ReadonlySet<number>) {
  const wet = new Set<number>();
  for (const i of within(t, [w.o, ...(w.holes ?? [])])) if (!squares.has(i)) wet.add(i);
  // The bank itself stays as it is: only what has water on every side goes down.
  for (const i of wet) if (wet.has(i - 1) && wet.has(i + 1) && wet.has(i - t.cols) && wet.has(i + t.cols)) t.h[i] = Math.min(t.h[i], w.y - 1.5);
}

export class Surface implements Footing {
  readonly terrain: Terrain;
  readonly stairs: Stair[] = [];
  private readonly stairCells = new Cells<Stair>();
  private readonly spans = new Cells<Span>();
  private readonly decks = new Cells<number[]>();

  constructor(scene: Pick<Scene, "ground" | "ways" | "decks" | "water"> & { squares?: Scene["squares"] }) {
    this.terrain = decodeGround(scene.ground);
    const squares = new Set((scene.squares ?? []).flatMap((s) => [...within(this.terrain, [s.o, ...(s.holes ?? [])])]));
    for (const w of scene.water) sink(this.terrain, w, squares);
    for (const w of scene.ways) {
      const [ax, ay, az, bx, by, bz] = w.p;
      const half = w.w / 2;
      const box = [Math.min(ax, bx) - half - 1, Math.min(az, bz) - half - 1, Math.max(ax, bx) + half + 1, Math.max(az, bz) + half + 1] as const;
      if (w.k === "steps") {
        const len = Math.hypot(bx - ax, bz - az);
        if (len < 0.2) continue;
        const up = by >= ay;
        const s: Stair = {
          ax: up ? ax : bx,
          az: up ? az : bz,
          dx: ((up ? 1 : -1) * (bx - ax)) / len,
          dz: ((up ? 1 : -1) * (bz - az)) / len,
          len,
          low: Math.min(ay, by),
          high: Math.max(ay, by),
          n: Math.max(1, w.steps ?? Math.round(Math.abs(by - ay) / 0.165)),
          half,
        };
        this.stairs.push(s);
        this.stairCells.add(...box, s);
      } else if (w.b || w.d) this.spans.add(box[0] - 6, box[1] - 6, box[2] + 6, box[3] + 6, { ax, ay, az, bx, by, bz, half });
    }
    for (const d of scene.decks) {
      let x0 = Infinity;
      let z0 = Infinity;
      let x1 = -Infinity;
      let z1 = -Infinity;
      for (let i = 0; i < d.length; i += 3) {
        x0 = Math.min(x0, d[i]);
        x1 = Math.max(x1, d[i]);
        z0 = Math.min(z0, d[i + 2]);
        z1 = Math.max(z1, d[i + 2]);
      }
      this.decks.add(x0, z0, x1, z1, d);
    }
  }

  has(x: number, z: number): boolean {
    const t = this.terrain;
    return x >= t.minX && z >= t.minZ && x <= t.minX + (t.cols - 1) * t.step && z <= t.minZ + (t.rows - 1) * t.step;
  }

  /** Along the very triangles it is drawn with. */
  ground(x: number, z: number): number {
    const t = this.terrain;
    const u = Math.min(t.cols - 1.0001, Math.max(0, (x - t.minX) / t.step));
    const v = Math.min(t.rows - 1.0001, Math.max(0, (z - t.minZ) / t.step));
    const c = Math.floor(u);
    const r = Math.floor(v);
    const fu = u - c;
    const fv = v - r;
    const i = r * t.cols + c;
    const h00 = t.h[i];
    const h10 = t.h[i + 1];
    const h01 = t.h[i + t.cols];
    const h11 = t.h[i + t.cols + 1];
    // Every square is split from its north-east to its south-west corner.
    return fu + fv <= 1 ? h00 + (h10 - h00) * fu + (h01 - h00) * fv : h11 + (h01 - h11) * (1 - fu) + (h10 - h11) * (1 - fv);
  }

  /** `near` tells one bridge from another below it. */
  deck(x: number, z: number, near: number, reach = 7): number | null {
    let best = Infinity;
    let y: number | null = null;
    for (const s of this.spans.at(x, z)) {
      const dx = s.bx - s.ax;
      const dz = s.bz - s.az;
      const t = Math.min(1, Math.max(0, ((x - s.ax) * dx + (z - s.az) * dz) / Math.max(1e-6, dx * dx + dz * dz)));
      const off = Math.hypot(x - s.ax - dx * t, z - s.az - dz * t);
      const d = Math.max(0, off - s.half);
      if (d >= reach) continue;
      const h = s.ay + (s.by - s.ay) * t;
      const cost = d + off * 0.1 + Math.max(0, Math.abs(h - near) - 1.5) * 5;
      if (cost < best) {
        best = cost;
        y = h;
      }
    }
    return y;
  }

  onDeck(x: number, z: number): boolean {
    for (const d of this.decks.at(x, z)) if (inRing(x, z, d, 3)) return true;
    return false;
  }

  /** The stair tread at this spot: which step, counted from the bottom, and how high it is. */
  tread(s: Stair, x: number, z: number): { i: number; y: number } | null {
    const along = (x - s.ax) * s.dx + (z - s.az) * s.dz;
    if (along < 0 || along > s.len) return null;
    if (Math.abs((x - s.ax) * s.dz - (z - s.az) * s.dx) > s.half + 0.12) return null;
    const i = Math.min(s.n - 1, Math.floor((along / s.len) * s.n));
    return { i, y: s.low + ((s.high - s.low) * (i + 1)) / s.n };
  }

  at(x: number, z: number, near: number): Under {
    let y = this.ground(x, z);
    let stair: Stair | null = null;
    let miss = Math.abs(y - near);
    const deck = this.deck(x, z, near, this.onDeck(x, z) ? 7 : 0.35);
    if (deck !== null && Math.abs(deck - near) < miss + 0.4) {
      y = deck;
      miss = Math.abs(deck - near);
    }
    for (const s of this.stairCells.at(x, z)) {
      const t = this.tread(s, x, z);
      // Real treads win over the slope hidden under them.
      if (t && Math.abs(t.y - near) < miss + 0.9) {
        y = t.y;
        stair = s;
        miss = Math.abs(t.y - near);
      }
    }
    return { y, stair };
  }
}
