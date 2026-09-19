import { describe, it, expect } from "vitest";
import { toMicros, fromMicros, computeRake, evaluateBuy, validateDecision } from "../src/setupLogic";

describe("toMicros / fromMicros", () => {
  it("round-trips whole dollars, sub-cent amounts, and zero back to the same string", () => {
    const cases = ["5", "1.5", "0.02", "0", "0.000001", "123.456789"];
    for (const s of cases) {
      expect(fromMicros(toMicros(s))).toBe(s);
    }
  });

  it("converts known amounts to exact micro-unit values", () => {
    expect(toMicros("1.5")).toBe(1_500_000n);
    expect(toMicros("0.02")).toBe(20_000n);
    expect(toMicros("5")).toBe(5_000_000n);
    expect(toMicros("0")).toBe(0n);
  });

  it("formats back to the shortest exact decimal string, never trailing zeros or '-0'", () => {
    expect(fromMicros(1_500_000n)).toBe("1.5");
    expect(fromMicros(20_000n)).toBe("0.02");
    expect(fromMicros(5_000_000n)).toBe("5");
    expect(fromMicros(0n)).toBe("0");
  });

  it("rejects malformed input", () => {
    expect(() => toMicros("abc")).toThrow();
    expect(() => toMicros("1.2345678")).toThrow(); // more than 6 decimals
  });
});

describe("computeRake", () => {
  it("splits a price into owner amount + rake with no lost or invented micros", () => {
    for (const price of ["1.0", "0.3", "5.55", "100", "0.000001"]) {
      for (const bps of [0, 250, 1000, 5000, 10000]) {
        const { ownerAmount, rakeAmount } = computeRake(price, bps);
        expect(toMicros(ownerAmount) + toMicros(rakeAmount)).toBe(toMicros(price));
      }
    }
  });

  it("takes exactly the configured percentage", () => {
    expect(computeRake("1.0", 1000)).toEqual({ ownerAmount: "0.9", rakeAmount: "0.1" }); // 10%
    expect(computeRake("1.0", 0)).toEqual({ ownerAmount: "1", rakeAmount: "0" });
    expect(computeRake("1.0", 10000)).toEqual({ ownerAmount: "0", rakeAmount: "1" });
  });
});

describe("evaluateBuy", () => {
  it("buys a cheap bike that saves a lot of time", () => {
    const result = evaluateBuy({
      priceDecimalString: "0.10",
      walletBalanceDecimalString: "5.0",
      secondsSaved: 40,
      nearestHunterDistanceM: null,
    });
    expect(result.decision).toBe("buy");
  });

  it("skips an overpriced bike even with an affordable wallet balance", () => {
    const result = evaluateBuy({
      priceDecimalString: "5.00",
      walletBalanceDecimalString: "10.0",
      secondsSaved: 12,
      nearestHunterDistanceM: null,
    });
    expect(result.decision).toBe("skip");
  });

  it("skips when the price exceeds the wallet balance, even if otherwise worth it", () => {
    const result = evaluateBuy({
      priceDecimalString: "6.0",
      walletBalanceDecimalString: "5.0",
      secondsSaved: 1000,
      nearestHunterDistanceM: null,
    });
    expect(result.decision).toBe("skip");
  });

  it("every rationale is a non-empty string", () => {
    const buy = evaluateBuy({ priceDecimalString: "0.10", walletBalanceDecimalString: "5.0", secondsSaved: 40, nearestHunterDistanceM: null });
    const skip = evaluateBuy({ priceDecimalString: "5.0", walletBalanceDecimalString: "5.0", secondsSaved: 1, nearestHunterDistanceM: null });
    expect(buy.rationale.length).toBeGreaterThan(0);
    expect(skip.rationale.length).toBeGreaterThan(0);
  });
});

describe("validateDecision", () => {
  it("accepts exactly 'buy' and 'skip'", () => {
    expect(validateDecision("buy")).toBe("buy");
    expect(validateDecision("skip")).toBe("skip");
  });

  it("falls back to 'skip' for anything else — spending money is never the ambiguous default", () => {
    expect(validateDecision("")).toBe("skip");
    expect(validateDecision("Buy")).toBe("skip"); // wrong case
    expect(validateDecision("maybe")).toBe("skip");
    expect(validateDecision({ decision: "buy" })).toBe("skip");
    expect(validateDecision(null)).toBe("skip");
    expect(validateDecision(undefined)).toBe("skip");
    expect(validateDecision(1)).toBe("skip");
  });
});
