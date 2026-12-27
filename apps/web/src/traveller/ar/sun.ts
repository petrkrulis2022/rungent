/** Where the sun stands, so that his shadow falls the way all the others in the street do. */
import { RAD } from "./pose";

/** Clockwise from north, and above the horizon, both in radians. Good to a tenth of a degree, which is plenty for a shadow. */
export function sunAt(when: Date, lat: number, lng: number): { bearing: number; up: number } {
  const days = when.getTime() / 86_400_000 - 10_957.5; // since noon on 1 January 2000
  const anomaly = (357.529 + 0.98560028 * days) * RAD;
  const along = (280.459 + 0.98564736 * days + 1.915 * Math.sin(anomaly) + 0.02 * Math.sin(2 * anomaly)) * RAD;
  const tilt = (23.439 - 0.00000036 * days) * RAD;
  const right = Math.atan2(Math.cos(tilt) * Math.sin(along), Math.cos(along));
  const north = Math.asin(Math.sin(tilt) * Math.sin(along));
  const hour = (280.46061837 + 360.98564736629 * days + lng) * RAD - right;
  const φ = lat * RAD;
  return {
    bearing: Math.atan2(-Math.sin(hour), Math.tan(north) * Math.cos(φ) - Math.sin(φ) * Math.cos(hour)),
    up: Math.asin(Math.sin(φ) * Math.sin(north) + Math.cos(φ) * Math.cos(north) * Math.cos(hour)),
  };
}
