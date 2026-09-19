import { describe, it, expect } from "vitest";
import { isTier1Eligible, selectTier } from "../src/lib/povCoverage";

describe("isTier1Eligible", () => {
  it("requires all three conditions", () => {
    expect(isTier1Eligible({ tier1Configured: true, tier1Enabled: true, quotaRemaining: true })).toBe(true);
    expect(isTier1Eligible({ tier1Configured: false, tier1Enabled: true, quotaRemaining: true })).toBe(false);
    expect(isTier1Eligible({ tier1Configured: true, tier1Enabled: false, quotaRemaining: true })).toBe(false);
    expect(isTier1Eligible({ tier1Configured: true, tier1Enabled: true, quotaRemaining: false })).toBe(false);
  });
});

describe("selectTier", () => {
  it("picks tier 1 once it's actually loaded", () => {
    expect(selectTier({ tier1Available: true, streetViewCoverage: false })).toBe(1);
    expect(selectTier({ tier1Available: true, streetViewCoverage: "pending" })).toBe(1);
  });

  it("stays pending while tier 1 is still trying, regardless of street view state", () => {
    expect(selectTier({ tier1Available: "pending", streetViewCoverage: false })).toBe("pending");
    expect(selectTier({ tier1Available: "pending", streetViewCoverage: true })).toBe("pending");
    expect(selectTier({ tier1Available: "pending", streetViewCoverage: "pending" })).toBe("pending");
  });

  it("falls back to tier 2 once tier 1 is known unavailable and street view covers the point", () => {
    expect(selectTier({ tier1Available: false, streetViewCoverage: true })).toBe(2);
  });

  it("stays pending on the street view check when tier 1 already failed", () => {
    expect(selectTier({ tier1Available: false, streetViewCoverage: "pending" })).toBe("pending");
  });

  it("falls back to tier 3 once both checks resolve negatively", () => {
    expect(selectTier({ tier1Available: false, streetViewCoverage: false })).toBe(3);
  });

  it("never resolves early — a 'pending' input at any stage never returns a concrete non-1 tier", () => {
    const pendingInputs = [
      { tier1Available: "pending" as const, streetViewCoverage: false as const },
      { tier1Available: "pending" as const, streetViewCoverage: true as const },
      { tier1Available: false as const, streetViewCoverage: "pending" as const },
    ];
    for (const input of pendingInputs) {
      expect(selectTier(input)).toBe("pending");
    }
  });
});
