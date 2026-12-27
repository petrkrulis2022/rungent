/** What Claude is asked, and what happens when it refuses. Nothing here leaves the computer. */
import Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it, vi } from "vitest";
import { Brain, type SelfReport } from "../src/traveller/brain.js";

const me: SelfReport = { character: "stroll", status: "Standing", street: "Celetná", energy: 1, wearing: "everyday", carrying: [], mission: null, lessons: [], sees: [] };
const question = { id: "q1", kind: "trip", situation: "The bridge is 900 m away.", facts: [], options: ["foot", "car"].map((id) => ({ id, label: id, timeS: 600, risk: 0, effort: 1, rude: 0, joy: 0 })) } as unknown as Parameters<Brain["decide"]>[0];

type Schema = { type?: unknown; enum?: unknown[]; anyOf?: Schema[]; properties?: Record<string, Schema>; items?: Schema; required?: string[]; additionalProperties?: unknown };
function brain(answer: () => unknown) {
  const b = new Brain("not-a-key");
  const create = vi.fn(async (_: { output_config: { format: { schema: Schema } } }) => ({ stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify(answer()) }] }));
  (b as unknown as { client: unknown }).client = { messages: { create } };
  return { b, create };
}
const refusal = (status: number, message: string) => Anthropic.APIError.generate(status, { type: "error", error: { type: "invalid_request_error", message } }, message, new Headers());

describe("asking Claude", () => {
  it("tries once more by itself when the connection breaks", async () => {
    const answer = { type: "message", id: "m", role: "assistant", model: "x", stop_reason: "end_turn", stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 }, content: [{ type: "text", text: JSON.stringify({ option: "foot", reason: "It is near.", say: null }) }] };
    const net = vi.spyOn(globalThis, "fetch").mockRejectedValueOnce(new TypeError("fetch failed")).mockImplementation(async () => new Response(JSON.stringify(answer), { status: 200, headers: { "content-type": "application/json" } }));
    try {
      const b = new Brain("not-a-key");
      expect(await b.decide(question, me)).toMatchObject({ option: "foot" });
      expect(net).toHaveBeenCalledTimes(2);
      expect(b.health.state).toBe("ok");
    } finally {
      net.mockRestore();
    }
  });

  /** Claude turns the whole question down if one of these is not kept. */
  const check = (s: Schema, at: string) => {
    if (s.enum) {
      expect(typeof s.type, `${at}: one type only beside a list of words`).toBe("string");
      for (const v of s.enum) expect(typeof v, `${at}: ${v}`).toBe(s.type);
    }
    if (s.type === "object") {
      expect(s.additionalProperties, at).toBe(false);
      for (const k of s.required ?? []) expect(s.properties, at).toHaveProperty(k);
    }
    for (const [k, v] of Object.entries(s.properties ?? {})) check(v, `${at}.${k}`);
    s.anyOf?.forEach((v, i) => check(v, `${at}|${i}`));
    if (s.items) check(s.items, `${at}[]`);
  };

  it("describes the answers in a form that Claude accepts", async () => {
    const { b, create } = brain(() => ({ say: "On my way.", tasks: [{ verb: "go", place: "Charles Bridge", item: null }], stop: false, style: "tourist", outfit: null, by: "foot" }));
    expect(await b.listen("Walk to Charles Bridge", me, [])).toMatchObject({ say: "On my way.", tasks: [{ verb: "go", place: "Charles Bridge" }], style: "tourist", outfit: undefined, by: "foot" });
    await b.decide(question, me);
    expect(create).toHaveBeenCalledTimes(2);
    for (const [q] of create.mock.calls) check(q.output_config.format.schema, "answer");
  });

  it("waits long after a refusal that will not pass by itself, and only a moment after any other", async () => {
    vi.useFakeTimers();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      for (const [e, minutes] of [[refusal(400, "Your credit balance is too low to access the Anthropic API."), 10], [refusal(401, "invalid x-api-key"), 10], [refusal(400, "Invalid schema"), 0.2], [refusal(529, "Overloaded"), 0.2]] as const) {
        const { b } = brain(() => {
          throw e;
        });
        expect(await b.decide(question, me)).toBe(null);
        expect(b.health.state).toBe("failing");
        expect(b.available).toBe(false);
        vi.advanceTimersByTime(minutes * 60_000 - 1000);
        if (minutes > 1) expect(b.available, `${e.message}: still waiting`).toBe(false);
        vi.advanceTimersByTime(2000);
        expect(b.available, `${e.message}: tries again`).toBe(true);
        // The page may say so as long as it is true, and no longer.
        expect(b.health.state, e.message).toBe(minutes > 1 ? "failing" : "ok");
      }
    } finally {
      vi.useRealTimers();
      vi.restoreAllMocks();
    }
  });
});
