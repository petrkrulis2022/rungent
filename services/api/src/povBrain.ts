import { validateNarrationIntent, type PovNarrationIntent } from "./povLogic.js";

/**
 * Mirrors burnBrain.ts's/setupBrain.ts's shape exactly (system-prompt-plus-
 * JSON Claude call, hard fallback on missing key / network error / bad
 * JSON) but its own contract: a narration intent plus the rationale that IS
 * the HUD text, not a separate log-only field. Always has something to say
 * — nearbyHunter is frequently null (desk-mode sessions have no one walking
 * around with a phone at all), so the prompt is written to narrate mood/
 * progress on its own, with hunter awareness as a bonus when present.
 */

export interface ThinkParams {
  distanceRemainingM: number;
  etaSeconds: number | null;
  elapsedS: number;
  nearbyHunter: { distanceM: number; headingDeg: number | null } | null;
}

export interface ThinkResult {
  intent: PovNarrationIntent;
  rationale: string;
}

export async function think(params: ThinkParams): Promise<ThinkResult> {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) {
    return { intent: "push", rationale: "STEADY PACE — NO SIGNAL." };
  }

  try {
    const res = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-api-key": apiKey,
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify({
        model: "claude-opus-5-5-20250929",
        max_tokens: 200,
        system: [
          {
            type: "text",
            text:
              `You are narrating the live internal state of the Rungent, an autonomous runner in ` +
              `the game RUNDOWN, for a spectator watching its point of view. You may choose exactly ` +
              `one intent: "push" (continue at a calm, steady pace), "alert" (something gives you ` +
              `pause — hesitate briefly), or "hurry" (switch to a faster pace). You never choose your ` +
              `own coordinates — a separate system executes your chosen intent on real road geometry ` +
              `and enforces your speed limits.\n\n` +
              `Your rationale is displayed on screen VERBATIM as a short HUD readout, in the style of ` +
              `a machine-vision status line — terse, present tense, all caps, under 60 characters, e.g. ` +
              `"HUNTER CLOSING 140M — BREAKING EAST" or "STREET QUIET — HOLDING COURSE". A hunter may or ` +
              `may not be nearby; when none is, narrate your own progress and mood instead of inventing one.\n\n` +
              `Respond ONLY with JSON, no prose, no markdown: {"intent":"push|alert|hurry","rationale":"..."}`,
            cache_control: { type: "ephemeral" },
          },
        ],
        messages: [
          {
            role: "user",
            content:
              `Distance to destination: ${params.distanceRemainingM.toFixed(0)}m` +
              (params.etaSeconds !== null ? ` (~${params.etaSeconds.toFixed(0)}s at current pace)` : "") +
              `. Elapsed: ${params.elapsedS.toFixed(0)}s.\n` +
              (params.nearbyHunter
                ? `A hunter is ${params.nearbyHunter.distanceM.toFixed(0)}m away` +
                  (params.nearbyHunter.headingDeg !== null
                    ? `, moving on a heading of ${params.nearbyHunter.headingDeg.toFixed(0)} degrees`
                    : "") +
                  `.\n`
                : `No hunter is currently nearby.\n`),
          },
        ],
      }),
    });

    const data = await res.json();
    const text = (data.content ?? [])
      .filter((c: any) => c.type === "text")
      .map((c: any) => c.text)
      .join("");
    const parsed = JSON.parse(text.replace(/```json|```/g, "").trim());

    const intent = validateNarrationIntent(parsed?.intent);
    const rationale =
      typeof parsed?.rationale === "string" && parsed.rationale.trim() ? parsed.rationale.trim().slice(0, 80) : "HOLDING COURSE.";
    return { intent, rationale };
  } catch (e) {
    console.error("[pov-brain] falling back to push", e);
    return { intent: "push", rationale: "STEADY PACE — SIGNAL LOST." };
  }
}
