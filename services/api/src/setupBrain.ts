import { validateDecision } from "./setupLogic.js";

/**
 * Scenario 4's strategy layer: only ever called when ANTHROPIC_API_KEY is
 * configured (runSetupSession.ts calls evaluateBuy directly otherwise — see
 * setupLogic.ts for why that fallback is a real heuristic, not a flat
 * default). Mirrors burnBrain.ts's shape (system-prompt-plus-JSON Claude
 * call, hard-validated output) but a different contract: a single BUY/SKIP
 * decision plus a one-line rationale, not a five-word intent enum.
 */

export interface ThinkParams {
  priceDecimalString: string;
  walletBalanceDecimalString: string;
  secondsSaved: number;
  distanceRemainingM: number;
  nearestHunterDistanceM: number | null;
  personality: string;
}

export interface ThinkResult {
  decision: "buy" | "skip";
  rationale: string;
}

const PERSONALITY_DEFAULT = "Cunning, but bounded by what a human could do.";

export async function think(params: ThinkParams): Promise<ThinkResult> {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) {
    return { decision: "skip", rationale: "No strategy layer configured — skipping." };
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
              `You have just reached an item for sale on your route: a bike that would let you ` +
              `travel faster for the rest of your trip. You decide for yourself whether to buy it ` +
              `with your own wallet balance. You may choose exactly one decision: "buy" or "skip".\n\n` +
              `Respond ONLY with JSON, no prose, no markdown: ` +
              `{"decision":"buy|skip","rationale":"one short sentence explaining the decision"}`,
            cache_control: { type: "ephemeral" },
          },
        ],
        messages: [
          {
            role: "user",
            content:
              `Price: $${params.priceDecimalString}. Your wallet balance: $${params.walletBalanceDecimalString}.\n` +
              `Buying would save you approximately ${params.secondsSaved.toFixed(0)}s over the ` +
              `${params.distanceRemainingM.toFixed(0)}m remaining on your route.\n` +
              (params.nearestHunterDistanceM !== null
                ? `A hunter is ${params.nearestHunterDistanceM.toFixed(0)}m away.\n`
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

    const decision = validateDecision(parsed?.decision);
    const rationale =
      typeof parsed?.rationale === "string" && parsed.rationale.trim()
        ? parsed.rationale.trim()
        : decision === "buy"
          ? "Worth it."
          : "Not worth it — skipping.";
    return { decision, rationale };
  } catch (e) {
    console.error("[setup-brain] falling back to skip", e);
    return { decision: "skip", rationale: "Strategy call failed — skipping." };
  }
}
