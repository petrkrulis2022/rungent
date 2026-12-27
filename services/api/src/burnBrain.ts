import { validateIntent, type BurnIntent } from "./burnLogic.js";

/**
 * The strategy layer: structurally mirrors services/rungent-ai/src/runLeg.ts's
 * think() (same system-prompt-plus-JSON shape, same hard fallback on a
 * missing key / network error / bad JSON) but a different contract — a
 * single intent enum, not {mode, direction, say}. Never imported from
 * runLeg.ts: that file is tightly coupled to the legs/rungent_state tables,
 * this one to nothing but its own inputs.
 */

export interface ThinkParams {
  distanceToDestinationM: number;
  etaSeconds: number | null;
  nearbyHunter: { distanceM: number; headingDeg: number | null } | null;
  energy: number;
  personality: string;
  justSpotted: boolean;
}

export interface ThinkResult {
  /** The validated, always-safe-to-execute intent. */
  intent: BurnIntent;
  /** Whatever the model actually said, verbatim — for decision_log, not for execution. */
  rawIntent: unknown;
}

const PERSONALITY_DEFAULT = "Cunning, but bounded by what a human could do.";

export async function think(params: ThinkParams): Promise<ThinkResult> {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) {
    return { intent: "push", rawIntent: null };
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
              `You are the Rungent, an autonomous runner in the game RUNDOWN.\n` +
              `Personality: ${params.personality || PERSONALITY_DEFAULT}\n\n` +
              `You are trying to reach your destination without being caught. A hunter ` +
              `is trying to find and catch you. You may choose exactly one intent per turn:\n` +
              `- push: continue toward your destination at your current pace.\n` +
              `- switch_mode: change pace (walk<->run).\n` +
              `- feint: hesitate briefly, as if uncertain, then continue.\n` +
              `- deploy_decoy: drop a false trail heading a different way while you keep moving for real.\n` +
              `- hide: go to ground and stop broadcasting your position entirely for about a minute.\n\n` +
              `You have no items available. You never choose your own coordinates — a separate ` +
              `system executes your chosen intent on real road geometry and enforces your speed limits. ` +
              `Respond ONLY with JSON, no prose, no markdown: {"intent":"push|switch_mode|feint|deploy_decoy|hide"}`,
            cache_control: { type: "ephemeral" },
          },
        ],
        messages: [
          {
            role: "user",
            content:
              `Distance to destination: ${params.distanceToDestinationM.toFixed(0)}m` +
              (params.etaSeconds !== null ? ` (~${params.etaSeconds.toFixed(0)}s at current pace)` : "") +
              `.\nEnergy: ${params.energy.toFixed(0)}%. Items: none.\n` +
              (params.nearbyHunter
                ? `A hunter is ${params.nearbyHunter.distanceM.toFixed(0)}m away` +
                  (params.nearbyHunter.headingDeg !== null
                    ? `, moving on a heading of ${params.nearbyHunter.headingDeg.toFixed(0)} degrees`
                    : "") +
                  `.\n${params.justSpotted ? "You have just noticed them for the first time." : ""}`
                : "No hunter is currently within your awareness."),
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

    return { intent: validateIntent(parsed?.intent), rawIntent: parsed?.intent };
  } catch (e) {
    console.error("[burn-brain] falling back to push", e);
    return { intent: "push", rawIntent: null };
  }
}
