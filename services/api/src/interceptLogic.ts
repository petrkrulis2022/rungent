import { haversineMeters, type LatLng } from "@rundown/shared";
import {
  INTERCEPT_SPAWN_DISTANCE_M,
  INTERCEPT_DESTINATION_DISTANCE_M,
  INTERCEPT_PATH_PROXIMITY_M,
  INTERCEPT_DETOUR_TRIGGER_M,
  INTERCEPT_REAPPEAR_PROXIMITY_M,
  INTERCEPT_DETOUR_BEARING_EXCLUSION_DEG,
  INTERCEPT_CANDIDATE_BEARINGS,
} from "@rundown/shared";
import { projectPoint, closestDistanceToPolyline, type RouteComputer, type ComputedRoute } from "./spawnLogic.js";
import { angularDiffDeg } from "./bearingMath.js";

/**
 * Scenario 2's spawn geometry: the Rungent starts ~200m out on a route that
 * runs directly at the player (not Scenario 1's "loop back nearby"), then
 * deliberately detours onto a second route at ~40m — the "cuts behind a
 * building, disappears" beat — reappearing at ~25m on a different bearing.
 * Real building-avoidance pathfinding is out of scope (that's Scenario 6's
 * job); the detour is a geometry splice plus a reveal-suppression window
 * (see runTakedownSession.ts), not literal occlusion.
 */

const NOTICE = "Limited routing here — using a simplified path.";

interface LegResult {
  polyline: LatLng[];
  bearing: number;
  fallbackUsed: boolean;
  notice?: string;
}

/**
 * Leg 1: spawn ~INTERCEPT_SPAWN_DISTANCE_M from `player` at some bearing,
 * destination ~INTERCEPT_DESTINATION_DISTANCE_M beyond `player` on the
 * opposite side — same shape as Scenario 1's findSpawnRoute, tighter
 * proximity requirement. Guaranteed straight-line fallback.
 */
async function searchLeg1(player: LatLng, computeRoute: RouteComputer): Promise<LegResult> {
  const startBearing = Math.random() * 360;
  const stepDeg = 360 / INTERCEPT_CANDIDATE_BEARINGS;

  for (let i = 0; i < INTERCEPT_CANDIDATE_BEARINGS; i++) {
    const bearing = (startBearing + i * stepDeg) % 360;
    const spawn = projectPoint(player, INTERCEPT_SPAWN_DISTANCE_M, bearing);
    const destination = projectPoint(player, INTERCEPT_DESTINATION_DISTANCE_M, (bearing + 180) % 360);
    const computed = await computeRoute(spawn, destination);
    if (!computed || computed.polyline.length < 2) continue;

    if (closestDistanceToPolyline(computed.polyline, player) <= INTERCEPT_PATH_PROXIMITY_M) {
      return { polyline: computed.polyline, bearing, fallbackUsed: false };
    }
  }

  const spawn = projectPoint(player, INTERCEPT_SPAWN_DISTANCE_M, startBearing);
  const destination = projectPoint(player, INTERCEPT_DESTINATION_DISTANCE_M, (startBearing + 180) % 360);
  return { polyline: [spawn, player, destination], bearing: startBearing, fallbackUsed: true, notice: NOTICE };
}

/**
 * Leg 2: starts exactly at `detourPoint` (fixed — not a projected candidate),
 * routes to a destination projected ~INTERCEPT_DESTINATION_DISTANCE_M beyond
 * `player` on a bearing excluding the arc around leg 1's approach bearing, so
 * the reappearance reads as a genuinely new direction. Proximity is judged
 * against `player`, not the detour point.
 */
async function searchLeg2(
  detourPoint: LatLng,
  player: LatLng,
  computeRoute: RouteComputer,
  excludeBearingDeg: number
): Promise<LegResult> {
  const startBearing = Math.random() * 360;
  const stepDeg = 360 / INTERCEPT_CANDIDATE_BEARINGS;
  const tried: number[] = [];

  for (let pass = 0; pass < 2; pass++) {
    // Relax the exclusion arc on a second pass if every candidate on the
    // first pass was filtered out or failed to route close enough.
    const excludeArcDeg = pass === 0 ? INTERCEPT_DETOUR_BEARING_EXCLUSION_DEG : INTERCEPT_DETOUR_BEARING_EXCLUSION_DEG / 2;

    for (let i = 0; i < INTERCEPT_CANDIDATE_BEARINGS; i++) {
      const bearing = (startBearing + i * stepDeg) % 360;
      if (angularDiffDeg(bearing, excludeBearingDeg) <= excludeArcDeg) continue;
      tried.push(bearing);

      const destination = projectPoint(player, INTERCEPT_DESTINATION_DISTANCE_M, bearing);
      const computed: ComputedRoute | null = await computeRoute(detourPoint, destination);
      if (!computed || computed.polyline.length < 2) continue;

      if (closestDistanceToPolyline(computed.polyline, player) <= INTERCEPT_REAPPEAR_PROXIMITY_M) {
        return { polyline: computed.polyline, bearing, fallbackUsed: false };
      }
    }
  }

  // Guaranteed fallback: force a bearing 90 degrees off leg 1's, straight
  // line through the player, so it's provably a "different direction."
  const fallbackBearing = (excludeBearingDeg + 90) % 360;
  const destination = projectPoint(player, INTERCEPT_DESTINATION_DISTANCE_M, fallbackBearing);
  return {
    polyline: [detourPoint, player, destination],
    bearing: fallbackBearing,
    fallbackUsed: true,
    notice: NOTICE,
  };
}

/**
 * Walk `polyline` from its start and return the cumulative distance (meters)
 * at which distance-to-`point` first drops to `targetDistanceM` or less.
 * Considers the full segment geometry, not just vertices — critical for the
 * straight-line fallback (2-3 long segments where the closest approach to
 * `point` typically falls mid-segment, not at an endpoint). Returns null if
 * the polyline never gets that close.
 */
export function progressAtDistanceFromPoint(
  polyline: LatLng[],
  point: LatLng,
  targetDistanceM: number
): number | null {
  if (polyline.length === 0) return null;
  if (haversineMeters(polyline[0], point) <= targetDistanceM) return 0;
  if (polyline.length === 1) return null;

  let cumulative = 0;
  const targetSq = targetDistanceM * targetDistanceM;

  for (let i = 1; i < polyline.length; i++) {
    const a = polyline[i - 1];
    const b = polyline[i];
    const segLen = haversineMeters(a, b);

    // Local planar projection, origin pinned at `a` — fine at this scale
    // (<1km), same technique as spawnLogic.ts's distanceToSegmentMeters.
    // Parametrize the segment as Q(t) = t*B for t in [0,1] (B = b-a in local
    // meters) and solve |Q(t) - P|^2 = targetDistanceM^2, a quadratic in t.
    const latRad = (a.lat * Math.PI) / 180;
    const toXY = (q: LatLng) => ({
      x: (q.lng - a.lng) * Math.cos(latRad) * 111320,
      y: (q.lat - a.lat) * 110540,
    });
    const B = toXY(b);
    const P = toXY(point);

    const coeffA = B.x * B.x + B.y * B.y;
    const coeffB = -2 * (B.x * P.x + B.y * P.y);
    const coeffC = P.x * P.x + P.y * P.y - targetSq;

    if (coeffA > 0) {
      const discriminant = coeffB * coeffB - 4 * coeffA * coeffC;
      if (discriminant >= 0) {
        const sqrtDisc = Math.sqrt(discriminant);
        const roots = [(-coeffB - sqrtDisc) / (2 * coeffA), (-coeffB + sqrtDisc) / (2 * coeffA)]
          .filter((t) => t >= 0 && t <= 1)
          .sort((x, y) => x - y);
        if (roots.length > 0) {
          return cumulative + segLen * roots[0];
        }
      }
    }

    cumulative += segLen;
  }
  return null;
}

/** Truncate `polyline` to end at cumulative distance `progressM`, interpolating the final point. */
export function truncatePolylineAtProgress(polyline: LatLng[], progressM: number): LatLng[] {
  if (polyline.length === 0) return [];

  const out: LatLng[] = [polyline[0]];
  let cumulative = 0;

  for (let i = 1; i < polyline.length; i++) {
    const segLen = haversineMeters(polyline[i - 1], polyline[i]);
    if (cumulative + segLen >= progressM) {
      const t = segLen === 0 ? 0 : (progressM - cumulative) / segLen;
      out.push({
        lat: polyline[i - 1].lat + (polyline[i].lat - polyline[i - 1].lat) * t,
        lng: polyline[i - 1].lng + (polyline[i].lng - polyline[i - 1].lng) * t,
      });
      return out;
    }
    cumulative += segLen;
    out.push(polyline[i]);
  }
  return out;
}

export interface InterceptRouteResult {
  polyline: LatLng[];
  /** Cumulative distance along `polyline` at which the detour begins; null if leg 1 never closed to the trigger distance. */
  detourTriggerProgressM: number | null;
  fallbackUsed: boolean;
  notice?: string;
}

/**
 * Find an intercept route: ~200m out, running directly at the player, with a
 * mid-route detour onto a second leg approaching from a different bearing —
 * never fails to produce a route (same guaranteed-fallback philosophy as
 * Scenario 1's findSpawnRoute).
 */
export async function findInterceptRoute(
  player: LatLng,
  computeRoute: RouteComputer
): Promise<InterceptRouteResult> {
  const leg1 = await searchLeg1(player, computeRoute);

  const triggerProgress = progressAtDistanceFromPoint(leg1.polyline, player, INTERCEPT_DETOUR_TRIGGER_M);
  if (triggerProgress === null) {
    // Leg 1 never closed to the detour trigger distance (shouldn't happen
    // given how it was accepted, but stay honest rather than splicing a
    // leg 2 onto a route that never earns it).
    return {
      polyline: leg1.polyline,
      detourTriggerProgressM: null,
      fallbackUsed: leg1.fallbackUsed,
      notice: leg1.notice,
    };
  }

  const truncatedLeg1 = truncatePolylineAtProgress(leg1.polyline, triggerProgress);
  const detourPoint = truncatedLeg1[truncatedLeg1.length - 1];

  const leg2 = await searchLeg2(detourPoint, player, computeRoute, leg1.bearing);

  // leg2's polyline starts at detourPoint, already the last point of
  // truncatedLeg1 — drop the duplicate before splicing.
  const spliced = [...truncatedLeg1, ...leg2.polyline.slice(1)];

  return {
    polyline: spliced,
    detourTriggerProgressM: triggerProgress,
    fallbackUsed: leg1.fallbackUsed || leg2.fallbackUsed,
    notice: leg1.notice ?? leg2.notice,
  };
}
