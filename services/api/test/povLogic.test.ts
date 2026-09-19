import { describe, it, expect } from "vitest";
import { validateNarrationIntent, POV_NARRATION_INTENTS } from "../src/povLogic";

describe("validateNarrationIntent", () => {
  it("accepts exactly the three named intents", () => {
    for (const intent of POV_NARRATION_INTENTS) {
      expect(validateNarrationIntent(intent)).toBe(intent);
    }
  });

  it("falls back to push on anything not in the enum", () => {
    expect(validateNarrationIntent("")).toBe("push");
    expect(validateNarrationIntent("Push")).toBe("push"); // wrong case
    expect(validateNarrationIntent("feint")).toBe("push"); // Burn's vocabulary, not this one's
    expect(validateNarrationIntent({ intent: "hurry" })).toBe("push");
    expect(validateNarrationIntent(null)).toBe("push");
    expect(validateNarrationIntent(undefined)).toBe("push");
    expect(validateNarrationIntent(1)).toBe("push");
  });
});
