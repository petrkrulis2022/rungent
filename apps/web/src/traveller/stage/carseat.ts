/**
 * In and out of a car, the way people do it.
 *
 * He turns to the open door, puts one foot on the street, ducks under the edge
 * of the roof and brings the other leg out over the sill. Then he steps back to
 * where the closing door cannot touch him. Getting in is the same backwards, so
 * it is written down only once.
 *
 * All of it is measured in the car: metres to its left, up from the street and
 * ahead of its middle. `out` runs from 0 (at the wheel) to 1 (on the street).
 */
import { BESIDE_CAR } from "@rundown/traveller";

type Key = readonly [out: number, ...values: number[]];

/** A smooth line through all keys that never swings past one of them. */
function through(keys: readonly Key[], at: number, j: number): number {
  let i = 0;
  while (i < keys.length - 2 && at > keys[i + 1][0]) i++;
  const slope = (n: number) => (n < 0 || n > keys.length - 2 ? 0 : (keys[n + 1][j] - keys[n][j]) / (keys[n + 1][0] - keys[n][0]));
  const tangent = (n: number) => {
    const [a, b] = [slope(n - 1), slope(n)];
    return a * b <= 0 ? 0 : (2 * a * b) / (a + b);
  };
  const [a, b] = [keys[i], keys[i + 1]];
  const span = b[0] - a[0];
  const t = Math.min(1, Math.max(0, (at - a[0]) / span));
  const s = 1 - t;
  return s * s * (1 + 2 * t) * a[j] + s * s * t * span * tangent(i) + t * t * (3 - 2 * t) * b[j] - t * t * s * span * tangent(i + 1);
}

/** His hips, how far he has turned to the door, and how far he bends forward (radians). */
const HIPS: readonly Key[] = [
  // out, left, up, ahead, turned, bent
  [0, 0.36, 0.52, -0.16, 0, 0],
  [0.12, 0.39, 0.525, -0.16, 0.32, 0.28],
  [0.28, 0.5, 0.54, -0.13, 0.9, 0.74],
  [0.44, 0.78, 0.66, -0.05, 1.1, 0.95],
  [0.6, 1.02, 0.83, 0.02, 1.05, 0.52],
  [0.74, 1.14, 0.94, 0, 0.75, 0.1],
  [1, BESIDE_CAR.left, 0.953, BESIDE_CAR.ahead, 0, 0],
];
export const hips = (out: number) => ({ left: through(HIPS, out, 1), up: through(HIPS, out, 2), ahead: through(HIPS, out, 3), turned: through(HIPS, out, 4), bent: through(HIPS, out, 5) });

/** What each foot does: out over the sill, a stand beside the car, and one step back. The left one goes first. */
export const FEET = [
  { over: [0.08, 0.3], back: [0.66, 0.86], left: 1.1, ahead: -0.02, turned: 1.05 },
  { over: [0.36, 0.63], back: [0.82, 1], left: 1.0, ahead: 0.24, turned: 0.7 },
] as const;
/** How high an ankle has to be over the sill, and where that is. */
export const SILL = { left: 0.83, up: 0.5, ahead: 0.24 };
/** The front edge of the seat, where a hand pushes him up. */
export const SEAT_EDGE = { left: 0.62, up: 0.45, ahead: -0.1 };
