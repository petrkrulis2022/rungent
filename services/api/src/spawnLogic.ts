import { haversineMeters, type LatLng } from "@rundown/shared";
import {
  SPAWN_DISTANCE_M,
  SPAWN_DESTINATION_DISTANCE_M,
  SPAWN_PATH_PROXIMITY_M,
  SPAWN_CANDIDATE_BEARINGS,
} from "@rundown/shared";

const EARTH_R_M = 6371000;

/** Project a point `distanceM` away from `origin` at compass bearing `bearingDeg`. */
export function projectPoint(origin: LatLng, distanceM: number, bearingDeg: number): LatLng {
  const brng = (bearingDeg * Math.PI) / 180;
  const lat1 = (origin.lat * Math.PI) / 180;
  const lng1 = (origin.lng * Math.PI) / 180;
  const dOverR = distanceM / EARTH_R_M;

  const lat2 = Math.asin(
    Math.sin(lat1) * Math.cos(dOverR) + Math.cos(lat1) * Math.sin(dOverR) * Math.cos(brng)
  );
  const lng2 =
    lng1 +
    Math.atan2(
      Math.sin(brng) * Math.sin(dOverR) * Math.cos(lat1),
      Math.cos(dOverR) - Math.sin(lat1) * Math.sin(lat2)
    );

  return {
    lat: (lat2 * 180) / Math.PI,
    lng: (((lng2 * 180) / Math.PI + 540) % 360) - 180, // normalize to [-180, 180]
  };
}

// Local equirectangular projection, origin pinned at `a` — fine at
// spawn-search scale (<1km) — so point-to-segment distance can use plain
// planar math instead of great-circle segment geometry.
function distanceToSegmentMeters(a: LatLng, b: LatLng, p: LatLng): number {
  const latRad = (a.lat * Math.PI) / 180;
  const toXY = (q: LatLng) => ({
    x: (q.lng - a.lng) * Math.cos(latRad) * 111320,
    y: (q.lat - a.lat) * 110540,
  });
  const B = toXY(b);
  const P = toXY(p);

  const lenSq = B.x * B.x + B.y * B.y;
  const t = lenSq === 0 ? 0 : Math.max(0, Math.min(1, (P.x * B.x + P.y * B.y) / lenSq));
  return Math.hypot(P.x - t * B.x, P.y - t * B.y);
}

/** Closest distance from `point` to any vertex/segment of `polyline`, in meters. */
export function closestDistanceToPolyline(polyline: LatLng[], point: LatLng): number {
  if (polyline.length === 0) return Infinity;
  if (polyline.length === 1) return haversineMeters(polyline[0], point);

  let min = Infinity;
  for (let i = 0; i < polyline.length - 1; i++) {
    const d = distanceToSegmentMeters(polyline[i], polyline[i + 1], point);
    if (d < min) min = d;
  }
  return min;
}

export interface ComputedRoute {
  polyline: LatLng[];
  lengthM: number;
}

/** Injectable so the candidate search is unit-testable without hitting the network. */
export type RouteComputer = (from: LatLng, to: LatLng) => Promise<ComputedRoute | null>;

/** Decode a Google encoded polyline into lat/lng pairs. Mirrors apps/web/src/lib/maps.ts's decoder. */
export function decodePolyline(encoded: string): LatLng[] {
  const points: LatLng[] = [];
  let index = 0,
    lat = 0,
    lng = 0;

  while (index < encoded.length) {
    let b: number,
      shift = 0,
      result = 0;
    do {
      b = encoded.charCodeAt(index++) - 63;
      result |= (b & 0x1f) << shift;
      shift += 5;
    } while (b >= 0x20);
    lat += result & 1 ? ~(result >> 1) : result >> 1;

    shift = 0;
    result = 0;
    do {
      b = encoded.charCodeAt(index++) - 63;
      result |= (b & 0x1f) << shift;
      shift += 5;
    } while (b >= 0x20);
    lng += result & 1 ? ~(result >> 1) : result >> 1;

    points.push({ lat: lat / 1e5, lng: lng / 1e5 });
  }
  return points;
}

/**
 * Server-side walking-route lookup via Google Routes API, using the
 * server-restricted key. No CORS proxy needed (this runs server-side) and
 * the key never reaches the client. Returns null on any failure so the
 * caller can try the next candidate bearing rather than throwing.
 */
export async function computeRouteGoogle(
  from: LatLng,
  to: LatLng,
  apiKey: string
): Promise<ComputedRoute | null> {
  try {
    const res = await fetch(`https://routes.googleapis.com/directions/v2:computeRoutes?key=${apiKey}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Goog-Api-Key": apiKey,
        "X-Goog-FieldMask": "routes.polyline.encodedPolyline,routes.distanceMeters",
      },
      body: JSON.stringify({
        origin: { location: { latLng: { latitude: from.lat, longitude: from.lng } } },
        destination: { location: { latLng: { latitude: to.lat, longitude: to.lng } } },
        travelMode: "WALK",
        polylineEncoding: "ENCODED_POLYLINE",
      }),
    });
    const json: any = await res.json();
    if (!res.ok || !json.routes?.length) return null;

    const encoded = json.routes[0].polyline?.encodedPolyline as string | undefined;
    if (!encoded) return null;

    return {
      polyline: decodePolyline(encoded),
      lengthM: json.routes[0].distanceMeters ?? 0,
    };
  } catch (e) {
    console.warn("[spawn] routes lookup failed, trying next candidate", e);
    return null;
  }
}

export interface SpawnRouteResult {
  polyline: LatLng[];
  fallbackUsed: boolean;
  notice?: string;
}

export interface RouteBetweenResult {
  polyline: LatLng[];
  fallbackUsed: boolean;
}

/**
 * Real-routed A-to-B for reactive mid-session legs (Burn's re-emerge/decoy,
 * Setup's continue-past-item) — both endpoints are already known, unlike
 * findSpawnRoute's candidate-bearing search. Tries computeRoute once, falls
 * back to a straight line only if that fails, mirroring the fallback shape
 * stashLogic.ts's findApproachRoute already uses for its own reactive legs.
 */
export async function routeBetween(
  from: LatLng,
  to: LatLng,
  computeRoute: RouteComputer
): Promise<RouteBetweenResult> {
  const computed = await computeRoute(from, to).catch(() => null);
  if (computed && computed.polyline.length >= 2) {
    return { polyline: computed.polyline, fallbackUsed: false };
  }
  return { polyline: [from, to], fallbackUsed: true };
}

// Elevation API caps locations per request well above anything a route this
// app builds (spawn/reactive legs top out around a few hundred meters).
const ELEVATION_MAX_POINTS = 300;

/**
 * Attach real ground elevation to a route's points via Google's Elevation
 * API. simulator.ts's buildRoute has always accepted per-point alt and its
 * own module comment describes the route as "elevation-sampled ONCE at plan
 * time" -- until now nothing actually populated it server-side, so every
 * route defaulted every point's alt to 0. anchoring.ts works around that gap
 * by refusing to trust an all-zero altitude and instead slaving the
 * Rungent's rendered height to the hunter's own (often noisy/absent) GPS
 * altitude; giving the route real elevation is the actual fix; anchoring.ts
 * is left as-is since its "both known" guard already prefers real data the
 * moment it's available.
 *
 * Best-effort and graceful: any failure (no key, network error, bad status)
 * leaves every alt at 0, the same fallback shape computeRouteGoogle and the
 * old client-side flow's fetchElevations (apps/web/src/lib/maps.ts) already
 * use for their own failure paths.
 */
export async function attachElevation(
  points: LatLng[],
  apiKey: string
): Promise<Array<LatLng & { alt: number }>> {
  if (!apiKey || points.length === 0) {
    return points.map((p) => ({ ...p, alt: 0 }));
  }
  const capped = points.length > ELEVATION_MAX_POINTS ? points.slice(0, ELEVATION_MAX_POINTS) : points;
  try {
    const locations = capped.map((p) => `${p.lat},${p.lng}`).join("|");
    const res = await fetch(
      `https://maps.googleapis.com/maps/api/elevation/json?locations=${encodeURIComponent(locations)}&key=${apiKey}`
    );
    const json: any = await res.json();
    if (json.status !== "OK" || !Array.isArray(json.results) || json.results.length !== capped.length) {
      console.warn("[elevation] lookup failed, falling back to 0", json.status);
      return points.map((p) => ({ ...p, alt: 0 }));
    }
    const lastAlt = json.results[json.results.length - 1].elevation as number;
    return points.map((p, i) =>
      i < capped.length ? { ...p, alt: json.results[i].elevation as number } : { ...p, alt: lastAlt }
    );
  } catch (e) {
    console.warn("[elevation] lookup errored, falling back to 0", e);
    return points.map((p) => ({ ...p, alt: 0 }));
  }
}

/**
 * Find a spawn node ~SPAWN_DISTANCE_M from `origin` whose walking route to a
 * destination ~SPAWN_DESTINATION_DISTANCE_M beyond the user passes back
 * within SPAWN_PATH_PROXIMITY_M of them — tried at up to SPAWN_CANDIDATE_BEARINGS
 * bearings around the user. Never fails to produce a route: if every bearing
 * comes up empty (sparse roads, offline, rural), falls back to a straight
 * 3-point line through the user's exact position.
 */
export async function findSpawnRoute(
  origin: LatLng,
  computeRoute: RouteComputer
): Promise<SpawnRouteResult> {
  const startBearing = Math.random() * 360;
  const stepDeg = 360 / SPAWN_CANDIDATE_BEARINGS;

  for (let i = 0; i < SPAWN_CANDIDATE_BEARINGS; i++) {
    const bearing = (startBearing + i * stepDeg) % 360;
    const spawn = projectPoint(origin, SPAWN_DISTANCE_M, bearing);
    const destination = projectPoint(origin, SPAWN_DESTINATION_DISTANCE_M, (bearing + 180) % 360);

    const computed = await computeRoute(spawn, destination);
    if (!computed || computed.polyline.length < 2) continue;

    if (closestDistanceToPolyline(computed.polyline, origin) <= SPAWN_PATH_PROXIMITY_M) {
      return { polyline: computed.polyline, fallbackUsed: false };
    }
  }

  const spawn = projectPoint(origin, SPAWN_DISTANCE_M, startBearing);
  const destination = projectPoint(origin, SPAWN_DESTINATION_DISTANCE_M, (startBearing + 180) % 360);
  return {
    polyline: [spawn, origin, destination],
    fallbackUsed: true,
    notice: "Limited routing here — using a simplified path.",
  };
}

/**
 * A direct start→end walking route with no proximity search — for
 * Scenario 6 (Through Its Eyes) when the caller supplies an explicit start
 * and end point, rather than findSpawnRoute's random-bearing search for a
 * route that merely happens to pass near a single origin. The straight-line
 * fallback here is between exactly those two chosen points (never a
 * randomly projected pair), used only if Google's Routes API fails
 * outright — real routing (street-snapped, not through building
 * footprints) is the whole point of this path existing.
 */
export async function findDirectRoute(
  start: LatLng,
  end: LatLng,
  computeRoute: RouteComputer
): Promise<SpawnRouteResult> {
  const computed = await computeRoute(start, end);
  if (computed && computed.polyline.length >= 2) {
    return { polyline: computed.polyline, fallbackUsed: false };
  }
  return {
    polyline: [start, end],
    fallbackUsed: true,
    notice: "Limited routing here — using a simplified path.",
  };
}
