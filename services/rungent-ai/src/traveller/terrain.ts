/**
 * Bare ground height on a regular grid.
 *
 * Survey data is a starting point, not a street: `solveHeights` in navgraph.ts
 * turns it into walkable slopes, real stairs and level bridges.
 */
import { clamp, lerp, type BBox, type Vec2 } from "./geo.js";

export interface HeightGrid {
  minX: number;
  minZ: number;
  step: number;
  cols: number;
  rows: number;
  /** metres above sea level, row by row from north-west */
  h: Float32Array;
}

export function sampleGrid(g: HeightGrid, p: Vec2): number {
  const fx = clamp((p.x - g.minX) / g.step, 0, g.cols - 1.001);
  const fz = clamp((p.z - g.minZ) / g.step, 0, g.rows - 1.001);
  const ix = Math.floor(fx);
  const iz = Math.floor(fz);
  const tx = fx - ix;
  const tz = fz - iz;
  const i = iz * g.cols + ix;
  return lerp(lerp(g.h[i], g.h[i + 1], tx), lerp(g.h[i + g.cols], g.h[i + g.cols + 1], tx), tz);
}

/** Samples along one side of a block. */
const BLOCK = 64;

/**
 * Heights over a whole city, worked out block by block when somebody first asks.
 * A trip across town needs the ground a few hundred metres to each side of its
 * streets. The rest of the rectangle around it is never looked at.
 */
export class Relief {
  readonly minX: number;
  readonly minZ: number;
  readonly step: number;
  readonly cols: number;
  readonly rows: number;
  private readonly work: (c0: number, r0: number, cols: number, rows: number) => Float32Array;
  private readonly blocks = new Map<number, Float32Array>();

  /** `work` answers for a window of the grid, row by row from north-west. */
  constructor(g: Omit<HeightGrid, "h">, work: Relief["work"]) {
    this.minX = g.minX;
    this.minZ = g.minZ;
    this.step = g.step;
    this.cols = g.cols;
    this.rows = g.rows;
    this.work = work;
  }

  /** Every block has the first row and column of its neighbours too, so one is enough for any spot. */
  private block(i: number, j: number): Float32Array {
    const k = j * 65536 + i;
    let b = this.blocks.get(k);
    if (!b) this.blocks.set(k, (b = this.work(i * BLOCK, j * BLOCK, BLOCK + 1, BLOCK + 1)));
    return b;
  }

  at(p: Vec2): number {
    const fx = clamp((p.x - this.minX) / this.step, 0, this.cols - 1.001);
    const fz = clamp((p.z - this.minZ) / this.step, 0, this.rows - 1.001);
    const ix = Math.floor(fx);
    const iz = Math.floor(fz);
    const tx = fx - ix;
    const tz = fz - iz;
    const i = Math.floor(ix / BLOCK);
    const j = Math.floor(iz / BLOCK);
    const h = this.block(i, j);
    const n = BLOCK + 1;
    const k = (iz - j * BLOCK) * n + (ix - i * BLOCK);
    return lerp(lerp(h[k], h[k + 1], tx), lerp(h[k + n], h[k + n + 1], tx), tz);
  }

  /** A window of it as a plain grid. */
  cut(c0: number, r0: number, cols: number, rows: number): HeightGrid {
    const h = new Float32Array(cols * rows);
    for (let r = 0; r < rows; r++)
      for (let c = 0; c < cols; c++) {
        const x = clamp(c0 + c, 0, this.cols - 1);
        const z = clamp(r0 + r, 0, this.rows - 1);
        const i = Math.floor(x / BLOCK);
        const j = Math.floor(z / BLOCK);
        h[r * cols + c] = this.block(i, j)[(z - j * BLOCK) * (BLOCK + 1) + (x - i * BLOCK)];
      }
    return { minX: this.minX + c0 * this.step, minZ: this.minZ + r0 * this.step, step: this.step, cols, rows, h };
  }
}

/** The ground inside a box, asked of `heightAt` spot by spot, with the DEM's stair-steps blurred away. */
export function reliefOf(box: BBox, step: number, heightAt: (p: Vec2) => number, blurM: number): Relief {
  const g = { minX: box.minX, minZ: box.minZ, step, cols: Math.max(2, Math.ceil((box.maxX - box.minX) / step) + 1), rows: Math.max(2, Math.ceil((box.maxZ - box.minZ) / step) + 1) };
  /** The blur looks twice as far as it reaches, so it needs some ground around the window. */
  const pad = blurM > 0 ? 2 * blurCells(blurM / step) : 0;
  return new Relief(g, (c0, r0, cols, rows) => {
    const west = Math.min(pad, c0);
    const north = Math.min(pad, r0);
    const n = Math.min(g.cols, c0 + cols + pad) - c0 + west;
    const m = Math.min(g.rows, r0 + rows + pad) - r0 + north;
    const h = new Float32Array(n * m);
    for (let r = 0; r < m; r++) for (let c = 0; c < n; c++) h[r * n + c] = heightAt({ x: g.minX + (c0 - west + c) * step, z: g.minZ + (r0 - north + r) * step });
    const soft = blurM > 0 ? blur({ ...g, cols: n, rows: m, h }, blurM / step) : h;
    const out = new Float32Array(cols * rows);
    for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) out[r * cols + c] = soft[Math.min(m - 1, r + north) * n + Math.min(n - 1, c + west)];
    return out;
  });
}

const blurCells = (sigmaCells: number) => Math.max(1, Math.round(sigmaCells));

/** Two passes of a separable box blur: close enough to a gaussian, and linear in the grid size. */
function blur(g: HeightGrid, sigmaCells: number): Float32Array {
  const r = blurCells(sigmaCells);
  let src = g.h;
  for (let pass = 0; pass < 2; pass++) {
    const tmp = new Float32Array(src.length);
    for (let y = 0; y < g.rows; y++) {
      for (let x = 0; x < g.cols; x++) {
        let s = 0;
        let n = 0;
        for (let k = -r; k <= r; k++) {
          const xx = x + k;
          if (xx < 0 || xx >= g.cols) continue;
          s += src[y * g.cols + xx];
          n++;
        }
        tmp[y * g.cols + x] = s / n;
      }
    }
    const out = new Float32Array(src.length);
    for (let y = 0; y < g.rows; y++) {
      for (let x = 0; x < g.cols; x++) {
        let s = 0;
        let n = 0;
        for (let k = -r; k <= r; k++) {
          const yy = y + k;
          if (yy < 0 || yy >= g.rows) continue;
          s += tmp[yy * g.cols + x];
          n++;
        }
        out[y * g.cols + x] = s / n;
      }
    }
    src = out;
  }
  return src;
}

/**
 * Open worldwide elevation maps see roofs, not streets: in a dense old town they
 * are ten metres too high. The lowest value nearby is usually a street or a yard,
 * so take that, then smooth. Good to a few metres; a laser survey is far better.
 */
export function groundFromSurface(g: HeightGrid, reachM = 36, blurM = 24): HeightGrid {
  const r = Math.max(1, Math.round(reachM / g.step));
  const pass = (src: Float32Array, pick: (a: number, b: number) => number) => {
    const across = new Float32Array(src.length);
    const out = new Float32Array(src.length);
    for (let y = 0; y < g.rows; y++)
      for (let x = 0; x < g.cols; x++) {
        let v = src[y * g.cols + x];
        for (let k = -r; k <= r; k++) if (x + k >= 0 && x + k < g.cols) v = pick(v, src[y * g.cols + x + k]);
        across[y * g.cols + x] = v;
      }
    for (let y = 0; y < g.rows; y++)
      for (let x = 0; x < g.cols; x++) {
        let v = across[y * g.cols + x];
        for (let k = -r; k <= r; k++) if (y + k >= 0 && y + k < g.rows) v = pick(v, across[(y + k) * g.cols + x]);
        out[y * g.cols + x] = v;
      }
    return out;
  };
  // Lowest nearby, then highest of those: takes houses off without shaving hills.
  const opened = pass(pass(g.h, Math.min), Math.max);
  return { ...g, h: blur({ ...g, h: opened }, blurM / g.step) };
}

/** Terrarium tiles store metres as R*256 + G + B/256 - 32768. */
export const decodeTerrarium = (r: number, g: number, b: number) => r * 256 + g + b / 256 - 32768;
