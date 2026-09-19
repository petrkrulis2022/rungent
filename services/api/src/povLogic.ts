/**
 * Scenario 6's own standalone strategy layer (§7.5) — through_its_eyes
 * sessions only, never first_contact. Deliberately does NOT spectate a live
 * Burn/Setup session or read their decision_log: that would reopen the
 * exact self-cheat vector get_rungent_spectator_view's scenario allow-list
 * exists to close (a player using the spectator feature on their own
 * session to see hidden state). This gets its own decisions instead,
 * mirroring burnLogic.ts's validation shape.
 */

export const POV_NARRATION_INTENTS = ["push", "alert", "hurry"] as const;
export type PovNarrationIntent = (typeof POV_NARRATION_INTENTS)[number];

/**
 * Same constraint as Burn's validateIntent: anything not exactly one of the
 * three named strings falls back to "push" (continue calm) — the model
 * never gets to emit anything the movement layer can't bound.
 */
export function validateNarrationIntent(raw: unknown): PovNarrationIntent {
  return typeof raw === "string" && (POV_NARRATION_INTENTS as readonly string[]).includes(raw) ? (raw as PovNarrationIntent) : "push";
}
