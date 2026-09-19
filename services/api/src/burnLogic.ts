import { type LatLng } from "@rundown/shared";
import { BURN_SPAWN_DISTANCE_M, BURN_DESTINATION_DISTANCE_M } from "@rundown/shared";
import { projectPoint, type RouteComputer } from "./spawnLogic.js";
import { angularDiffDeg } from "./bearingMath.js";

/**
 * Scenario 3's spawn geometry and the two pure, load-bearing rules the spec
 * calls out explicitly: never emit an intent the movement layer can't bound,
 * and never re-emerge from hiding right on top of the hunter.
 */

export const BURN_INTENTS = ["feint", "switch_mode", "deploy_decoy", "hide", "push"] as const;
export type BurnIntent = (typeof BURN_INTENTS)[number];

/**
 * The constraint from the spec, made literal: "fall back to push on invalid
 * output." Whatever the LLM returns — malformed JSON, a coordinate, a typo,
 * an intent from a different scenario's vocabulary — anything that isn't
 * exactly one of the five named strings becomes `push`. This is the one
 * function standing between "the model said something weird" and the
 * movement layer being asked to do something it can't bound.
 */
export function validateIntent(raw: unknown): BurnIntent {
  return typeof raw === "string" && (BURN_INTENTS as readonly string[]).includes(raw) ? (raw as BurnIntent) : "push";
}

export interface BurnRouteResult {
  polyline: LatLng[];
  fallbackUsed: boolean;
  notice?: string;
}

/**
 * Spawn ~BURN_SPAWN_DISTANCE_M from the player at a random bearing, routing
 * further outward along that same bearing — no loop-back search needed
 * (mutual visibility comes from the player walking toward it, same as
 * Scenario 1; this doesn't need to pass back near them the way Takedown's
 * intercept route does).
 */
export async function findBurnRoute(player: LatLng, computeRoute: RouteComputer): Promise<BurnRouteResult> {
  const bearing = Math.random() * 360;
  const spawn = projectPoint(player, BURN_SPAWN_DISTANCE_M, bearing);
  const destination = projectPoint(player, BURN_SPAWN_DISTANCE_M + BURN_DESTINATION_DISTANCE_M, bearing);

  const computed = await computeRoute(spawn, destination);
  if (computed && computed.polyline.length >= 2) {
    return { polyline: computed.polyline, fallbackUsed: false };
  }

  return {
    polyline: [spawn, destination],
    fallbackUsed: true,
    notice: "Limited routing here — using a simplified path.",
  };
}

/**
 * A bearing "weighted away from the nearest hunter" for the post-hide
 * re-emerge: picked uniformly from the 180deg arc centered on the exact
 * opposite side from the hunter — not a uniform 0-360 pick, which would let
 * it re-emerge right on top of them as often as away from them.
 */
export function pickReemergeBearing(hunterBearingFromRungentDeg: number): number {
  const oppositeDeg = (hunterBearingFromRungentDeg + 180) % 360;
  const offset = Math.random() * 180 - 90; // [-90, +90)
  return (oppositeDeg + offset + 360) % 360;
}

/** True if `candidateDeg` falls within `arcDeg` (each side) of `awayFromDeg`. Test helper for pickReemergeBearing's contract. */
export function isWithinAwayArc(candidateDeg: number, hunterBearingFromRungentDeg: number, arcDeg = 90): boolean {
  const oppositeDeg = (hunterBearingFromRungentDeg + 180) % 360;
  return angularDiffDeg(candidateDeg, oppositeDeg) <= arcDeg;
}
