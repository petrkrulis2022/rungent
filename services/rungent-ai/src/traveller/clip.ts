/** Cuts lines and outlines at the edge of a box. */
import { lerp, type BBox, type Vec2 } from "./geo.js";

/** The parts of a line inside the box. */
export function clipLine(pts: readonly Vec2[], b: BBox): Vec2[][] {
  const out: Vec2[][] = [];
  for (let i = 1; i < pts.length; i++) {
    const [p, q] = [pts[i - 1], pts[i]];
    let [from, to] = [0, 1];
    for (const [d, room] of [[p.x - q.x, p.x - b.minX], [q.x - p.x, b.maxX - p.x], [p.z - q.z, p.z - b.minZ], [q.z - p.z, b.maxZ - p.z]]) {
      if (d === 0 && room < 0) to = -1;
      else if (d < 0) from = Math.max(from, room / d);
      else if (d > 0) to = Math.min(to, room / d);
    }
    if (from >= to) continue;
    const at = (t: number): Vec2 => (t === 0 ? p : t === 1 ? q : { x: lerp(p.x, q.x, t), z: lerp(p.z, q.z, t) });
    const last = out[out.length - 1];
    if (from === 0 && last && last[last.length - 1] === p) last.push(at(to));
    else out.push([at(from), at(to)]);
  }
  return out;
}

/** The part of an outline inside the box, as one outline. Where it leaves and comes back it runs along the edge. */
export function clipRing(ring: readonly Vec2[], b: BBox): Vec2[] {
  let out = [...ring];
  const sides: Array<[(p: Vec2) => number]> = [[(p) => p.x - b.minX], [(p) => b.maxX - p.x], [(p) => p.z - b.minZ], [(p) => b.maxZ - p.z]];
  for (const [room] of sides) {
    const kept: Vec2[] = [];
    out.forEach((q, i) => {
      const p = out[(i + out.length - 1) % out.length];
      const [u, v] = [room(p), room(q)];
      if (u >= 0 !== v >= 0) kept.push({ x: lerp(p.x, q.x, u / (u - v)), z: lerp(p.z, q.z, u / (u - v)) });
      if (v >= 0) kept.push(q);
    });
    out = kept;
  }
  return out;
}
