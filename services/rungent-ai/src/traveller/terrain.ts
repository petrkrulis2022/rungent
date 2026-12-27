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

/** Build a regular grid by asking `heightAt` for each vertex, then blur away the DEM's stair-steps. */
export function makeGrid(box: BBox, step: number, heightAt: (p: Vec2) => number, blurM = 14): HeightGrid {
  const cols = Math.max(2, Math.ceil((box.maxX - box.minX) / step) + 1);
  const rows = Math.max(2, Math.ceil((box.maxZ - box.minZ) / step) + 1);
  const h = new Float32Array(cols * rows);
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) h[r * cols + c] = heightAt({ x: box.minX + c * step, z: box.minZ + r * step });
  const g: HeightGrid = { minX: box.minX, minZ: box.minZ, step, cols, rows, h };
  return blurM > 0 ? { ...g, h: blur(g, blurM / step) } : g;
}

/** Two passes of a separable box blur: close enough to a gaussian, and linear in the grid size. */
function blur(g: HeightGrid, sigmaCells: number): Float32Array {
  const r = Math.max(1, Math.round(sigmaCells));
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
