import { type LatLng } from "@rundown/shared";
import { STASH_SPAWN_MIN_DISTANCE_M, STASH_SPAWN_MAX_DISTANCE_M } from "@rundown/shared";
import { projectPoint, type RouteComputer } from "./spawnLogic.js";

/**
 * Scenario 5's approach geometry — the simplest of the three spawn shapes in
 * this codebase. Unlike Scenario 1 (loop back near the player) or Scenario 2
 * (route through the player, then detour), the destination here just *is*
 * the target (the stash, or the player's own position for CARRIED) — no
 * proximity search needed at all, since there's nothing to search for.
 */

export interface ApproachRouteResult {
  polyline: LatLng[];
  fallbackUsed: boolean;
  notice?: string;
}

/**
 * Spawn the Rungent 250-400m from `target` at a random bearing and route
 * directly to it. Never fails to produce a route: a straight two-point line
 * is used if the routing call itself fails.
 */
export async function findApproachRoute(target: LatLng, computeRoute: RouteComputer): Promise<ApproachRouteResult> {
  const bearing = Math.random() * 360;
  const distanceM = STASH_SPAWN_MIN_DISTANCE_M + Math.random() * (STASH_SPAWN_MAX_DISTANCE_M - STASH_SPAWN_MIN_DISTANCE_M);
  const spawn = projectPoint(target, distanceM, bearing);

  const computed = await computeRoute(spawn, target);
  if (computed && computed.polyline.length >= 2) {
    return { polyline: computed.polyline, fallbackUsed: false };
  }

  return {
    polyline: [spawn, target],
    fallbackUsed: true,
    notice: "Limited routing here — using a simplified path.",
  };
}

/**
 * §6.2's visibility triangle: is the player currently detectable by the
 * Rungent? A boolean, not a distance — the caller decides what to do with
 * it (abort an ambush, or just surface a live gauge). Reused identically by
 * the SQL RPC (see scenarios_schema.sql's get_rungent_stash_view) and by
 * runStashSession.ts's own abort check — keep both hand-synced with this
 * formula if it ever changes.
 */
export function isDetected(distanceM: number, awarenessRadiusM: number, signatureRadiusM: number): boolean {
  return distanceM <= Math.min(awarenessRadiusM, signatureRadiusM);
}
