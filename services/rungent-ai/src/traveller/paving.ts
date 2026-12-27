/**
 * The ground as a foot and a viewer meet it.
 *
 * Streets were smoothed so that they can be walked, so the terrain beside them
 * has to follow, or feet would float or sink. Walking across a square and
 * drawing it both use this one grid.
 */
import { clamp, lerp } from "./geo.js";
import type { GEdge, NavGraph } from "./navgraph.js";
import { Relief } from "./terrain.js";

/** A street shapes the ground this far beyond its own edge, metres. */
export const STREET_REACH_M = 5;
/** Stairs are drawn step by step, so the ground right under them stays out of sight. */
const UNDER_STAIRS_M = 0.35;

/** `sunk` tells how far the ground stays below a street that is drawn on its own, like a bridge. */
export function pave(ground: Relief, graph: NavGraph, sunk: (e: GEdge) => number = () => 0, step = 2): Relief {
  const { minX, minZ } = ground;
  const g = { minX, minZ, step, cols: Math.floor(((ground.cols - 1) * ground.step) / step) + 1, rows: Math.floor(((ground.rows - 1) * ground.step) / step) + 1 };
  const widest = graph.edges.reduce((w, e) => Math.max(w, e.width), 0) / 2 + STREET_REACH_M;
  return new Relief(g, (left, top, cols, rows) => {
    const street = new Float32Array(cols * rows);
    const near = new Float32Array(cols * rows).fill(Infinity);
    const best = new Float32Array(cols * rows).fill(Infinity);
    const x0 = minX + left * step;
    const z0 = minZ + top * step;
    // Always in the same order, so that a street which runs through two blocks looks the same in both.
    const streets = graph.index.query({ minX: x0 - widest, minZ: z0 - widest, maxX: x0 + (cols - 1) * step + widest, maxZ: z0 + (rows - 1) * step + widest }).sort((p, q) => p.id - q.id);
    for (const e of streets) {
      if (e.bridge || e.underground || e.kind === "area" || e.kind === "elevator" || leadsUnderground(graph, e)) continue;
      const a = graph.nodes[e.a];
      const b = graph.nodes[e.b];
      const pad = e.width / 2 + STREET_REACH_M;
      const low = sunk(e);
      const c0 = Math.max(0, Math.floor((Math.min(a.x, b.x) - pad - x0) / step));
      const c1 = Math.min(cols - 1, Math.ceil((Math.max(a.x, b.x) + pad - x0) / step));
      const r0 = Math.max(0, Math.floor((Math.min(a.z, b.z) - pad - z0) / step));
      const r1 = Math.min(rows - 1, Math.ceil((Math.max(a.z, b.z) + pad - z0) / step));
      const dx = b.x - a.x;
      const dz = b.z - a.z;
      const long = dx * dx + dz * dz || 1;
      // There are a million of these spots in a big town, so nothing in here makes an object.
      for (let r = r0; r <= r1; r++) {
        const z = minZ + (top + r) * step - a.z;
        for (let c = c0; c <= c1; c++) {
          const x = minX + (left + c) * step - a.x;
          const t = clamp((x * dx + z * dz) / long, 0, 1);
          const off = Math.sqrt((x - dx * t) ** 2 + (z - dz * t) ** 2);
          // Under a house nobody sees the ground but him, so there it gives way to the streets outside.
          const d = Math.max(0, off - e.width / 2) + (e.throughHouse ? 1.5 : 0);
          const i = r * cols + c;
          // Of two streets that both cover this spot, the one whose middle is closer decides.
          const claim = d + off * 0.1;
          if (d >= STREET_REACH_M || claim >= best[i]) continue;
          best[i] = claim;
          near[i] = d;
          const treads = e.kind === "steps" && d === 0 && t > 0 && t < 1;
          street[i] = lerp(a.y, b.y, t) - (treads ? UNDER_STAIRS_M : low);
        }
      }
    }
    const h = new Float32Array(cols * rows);
    for (let r = 0; r < rows; r++)
      for (let c = 0; c < cols; c++) {
        const i = r * cols + c;
        const base = ground.at({ x: minX + (left + c) * step, z: minZ + (top + r) * step });
        h[i] = near[i] === Infinity ? base : lerp(street[i], base, clamp(near[i] / STREET_REACH_M, 0, 1));
      }
    return h;
  });
}

/** Stairs that only go down to a metro or a passage. He never uses them, and the pavement carries on over them. */
export const leadsUnderground = ({ nodes, edges, main }: NavGraph, e: GEdge): boolean =>
  e.kind === "steps" && !(main.foot[e.a] && main.foot[e.b]) && [e.a, e.b].some((n) => nodes[n].edges.some((id) => edges[id].underground));
