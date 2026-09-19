import { SETUP_TIME_VALUE_USDC_PER_S } from "@rundown/shared";

/**
 * Scenario 4's pure, Supabase-free pieces: the money math (no floats
 * anywhere — everything routes through integer micro-units) and the
 * deterministic BUY/SKIP heuristic that stands in for the strategy layer
 * when no ANTHROPIC_API_KEY is configured, or as the hard fallback when the
 * model's raw output can't be trusted. Spawn geometry is NOT duplicated here
 * — findApproachRoute from stashLogic.ts is reused unmodified, since a
 * placed item and a placed stash are exactly the same "spawn away from a
 * fixed target and route straight to it" problem.
 */

const MICROS_PER_UNIT = 1_000_000n;

/** A decimal USDC string ("1.5", "0.02", "5") to integer micro-units. */
export function toMicros(decimalString: string): bigint {
  const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(decimalString.trim());
  if (!match) throw new Error(`Not a valid decimal amount: ${decimalString}`);
  const [, sign, whole, frac = ""] = match;
  if (frac.length > 6) throw new Error(`More precision than 6 decimals: ${decimalString}`);
  const micros = BigInt(whole) * MICROS_PER_UNIT + BigInt(frac.padEnd(6, "0") || "0");
  return sign === "-" && micros !== 0n ? -micros : micros;
}

/** The inverse of toMicros — always the shortest exact decimal string, never "-0". */
export function fromMicros(micros: bigint): string {
  const sign = micros < 0n ? "-" : "";
  const abs = micros < 0n ? -micros : micros;
  const whole = abs / MICROS_PER_UNIT;
  const frac = (abs % MICROS_PER_UNIT).toString().padStart(6, "0").replace(/0+$/, "");
  return frac ? `${sign}${whole}.${frac}` : `${sign}${whole}`;
}

export interface RakeSplit {
  ownerAmount: string;
  rakeAmount: string;
}

/**
 * Splits `price` into the owner's cut and the platform's rake, in basis
 * points. Integer math throughout, so ownerAmount + rakeAmount always equals
 * price exactly — no micro-unit can be lost or invented by the split.
 */
export function computeRake(priceDecimalString: string, rakeBps: number): RakeSplit {
  const priceMicros = toMicros(priceDecimalString);
  const rakeMicros = (priceMicros * BigInt(rakeBps)) / 10_000n;
  return { ownerAmount: fromMicros(priceMicros - rakeMicros), rakeAmount: fromMicros(rakeMicros) };
}

export interface EvaluateBuyInput {
  priceDecimalString: string;
  walletBalanceDecimalString: string;
  secondsSaved: number;
  /**
   * Surfaced for parity with the strategy layer's own input list (and for
   * decision_log context) — a live LLM can weigh urgency from this, but the
   * deterministic heuristic below deliberately doesn't: it's a pure
   * afford/worth-it gate, nothing more, so its output stays predictable.
   */
  nearestHunterDistanceM: number | null;
}

export interface BuyDecision {
  decision: "buy" | "skip";
  rationale: string;
}

/**
 * The deterministic stand-in for the strategy layer: BUY iff the price is
 * affordable AND the value of the time saved (at a flat $/s rate) is at
 * least the price. Used whenever ANTHROPIC_API_KEY is unset, so "an
 * overpriced bike gets skipped" is verifiable without a live model call.
 */
export function evaluateBuy(input: EvaluateBuyInput): BuyDecision {
  const priceMicros = toMicros(input.priceDecimalString);
  const balanceMicros = toMicros(input.walletBalanceDecimalString);
  const secondsSaved = Math.max(0, Math.round(input.secondsSaved));
  const valueMicros = toMicros(SETUP_TIME_VALUE_USDC_PER_S) * BigInt(secondsSaved);
  const priceDisplay = fromMicros(priceMicros);

  if (priceMicros > balanceMicros) {
    return { decision: "skip", rationale: `Can't afford $${priceDisplay} on a $${fromMicros(balanceMicros)} balance — skipping.` };
  }
  if (valueMicros < priceMicros) {
    return { decision: "skip", rationale: `$${priceDisplay} for ${secondsSaved}s saved isn't worth it — skipping.` };
  }
  return { decision: "buy", rationale: `Saves ~${secondsSaved}s for $${priceDisplay} — renting.` };
}

/**
 * The constraint made literal: spending money is the one outcome that must
 * never happen on an ambiguous signal, so anything that isn't exactly "buy"
 * falls back to "skip" — never "buy" by default, unlike Burn's validateIntent
 * (whose safe default, "push", is a no-op the movement layer already does).
 */
export function validateDecision(raw: unknown): "buy" | "skip" {
  return raw === "buy" || raw === "skip" ? raw : "skip";
}
