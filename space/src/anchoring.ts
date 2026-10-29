// Geo -> AR scene placement. Ported from apps/web/src/ar/anchoring.ts, which
// is already proven on real streets, so the maths is deliberately unchanged.
//
// Viro's AR scene uses the same handedness as the web build: +x right/east,
// +y up, -z forward/north once the containing node is rotated by the compass
// heading. The one real difference is that Viro takes rotations in DEGREES,
// not radians — see headingRotationDeg.

export interface LatLng {
  lat: number;
  lng: number;
}

export interface ScenePlacement {
  x: number;
  y: number;
  z: number;
  distanceM: number;
}

const EYE_HEIGHT_M = 1.6;

export function geoToScene(
  hunter: LatLng & { alt?: number | null },
  target: LatLng & { alt?: number | null },
  eyeHeight = EYE_HEIGHT_M
): ScenePlacement {
  const latRad = (hunter.lat * Math.PI) / 180;
  const east = (target.lng - hunter.lng) * Math.cos(latRad) * 111320;
  const north = (target.lat - hunter.lat) * 110540;

  // Only trust an altitude difference when both ends genuinely have one.
  // Server routes now carry real elevation, but a failed lookup degrades to 0
  // on either side, and differencing a real value against a stale 0 would bury
  // the figure underground or launch it. Unknown altitude means "same ground
  // level as me", which keeps it standing on the street.
  const targetAlt = target.alt;
  const hunterAlt = hunter.alt;
  const bothKnown =
    typeof targetAlt === "number" &&
    targetAlt !== 0 &&
    typeof hunterAlt === "number" &&
    hunterAlt !== 0;

  return {
    x: east,
    y: (bothKnown ? targetAlt - hunterAlt : 0) - eyeHeight,
    z: -north,
    distanceM: Math.hypot(east, north),
  };
}

/**
 * Compass heading -> rotation for the world node, in degrees (Viro's unit).
 * Heading 0 means the device faces true north; the AR camera looks down -z,
 * which we treat as scene-north, so heading 0 needs no rotation.
 */
export function headingRotationDeg(headingDeg: number): number {
  return headingDeg;
}

/** Bearing from one point to another, degrees clockwise from true north. */
export function bearingTo(from: LatLng, to: LatLng): number {
  const latRad = (from.lat * Math.PI) / 180;
  const east = (to.lng - from.lng) * Math.cos(latRad);
  const north = to.lat - from.lat;
  const deg = (Math.atan2(east, north) * 180) / Math.PI;
  return (deg + 360) % 360;
}

/**
 * Where to point an on-screen arrow: the target's bearing minus where the
 * device is facing, normalised to (-180, 180] so 0 is straight ahead and the
 * arrow turns the short way round rather than spinning through north.
 */
export function relativeBearing(targetBearingDeg: number, headingDeg: number): number {
  return ((targetBearingDeg - headingDeg + 540) % 360) - 180;
}

/** Great-circle distance in metres. */
export function haversineMeters(a: LatLng, b: LatLng): number {
  const R = 6371000;
  const dLat = ((b.lat - a.lat) * Math.PI) / 180;
  const dLng = ((b.lng - a.lng) * Math.PI) / 180;
  const lat1 = (a.lat * Math.PI) / 180;
  const lat2 = (b.lat * Math.PI) / 180;
  const h =
    Math.sin(dLat / 2) ** 2 + Math.sin(dLng / 2) ** 2 * Math.cos(lat1) * Math.cos(lat2);
  return 2 * R * Math.asin(Math.sqrt(h));
}

/** Low-pass filter on the circle, so the 359->1 wrap doesn't spin the world. */
export function smoothHeading(prev: number | null, next: number, alpha = 0.12): number {
  if (prev === null || Number.isNaN(prev)) return next;
  const diff = ((next - prev + 540) % 360) - 180;
  return (prev + alpha * diff + 360) % 360;
}
