import type { LatLng } from "@rundown/shared";

/** Compass bearing from a to b, in degrees clockwise from true north. */
export function bearingDeg(a: LatLng, b: LatLng): number {
  const p = Math.PI / 180;
  const y = Math.sin((b.lng - a.lng) * p) * Math.cos(b.lat * p);
  const x =
    Math.cos(a.lat * p) * Math.sin(b.lat * p) -
    Math.sin(a.lat * p) * Math.cos(b.lat * p) * Math.cos((b.lng - a.lng) * p);
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}

/** Smallest angle between two compass bearings, in [0, 180] degrees. */
export function angularDiffDeg(a: number, b: number): number {
  const diff = Math.abs(a - b) % 360;
  return diff > 180 ? 360 - diff : diff;
}
