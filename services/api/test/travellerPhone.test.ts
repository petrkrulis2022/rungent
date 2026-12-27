import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CallState } from "../src/traveller/phone";

/** Nothing here rings anybody: the phone service is played by the test. */
const NUMBER = "+420600123456";
type Sent = { url: string; key?: string; auth: string; body?: any };
let sent: Sent[];
let answers: Array<{ status: number; body: unknown } | Error>;
let phone: typeof import("../src/traveller/phone");

const wish = (more: object = {}) => ({ phone: "+420 600 123 456", message: "I have arrived.", task: "Say that\n  you have arrived.", confirmed: true, ...more });
const accepted = { status: 202, body: { id: "call_1", status: "queued" } };
const how = (c: object) => ({ status: 200, body: { id: "call_1", status: "completed", result_status: "available", ...c } });

/** Places the call and lets all waiting go by at once. */
async function call(more?: object) {
  const seen: CallState[] = [];
  const placed = phone.placeCall(wish(more), (c) => seen.push(structuredClone(c)));
  await vi.runAllTimersAsync();
  await placed;
  return seen;
}

beforeEach(async () => {
  sent = [];
  answers = [];
  vi.useFakeTimers();
  vi.stubEnv("CALLE_API_KEY", "a-key");
  vi.stubEnv("PHONE_ALLOWED_NUMBERS", "+420 600 123 456, +34 600 123 456");
  for (const k of ["TWILIO_ACCOUNT_SID", "TWILIO_AUTH_TOKEN", "TWILIO_FROM", "CALLE_BASE_URL"]) vi.stubEnv(k, "");
  vi.stubGlobal("fetch", async (url: string, o: RequestInit) => {
    const { Authorization: auth, "Idempotency-Key": key } = o.headers as Record<string, string>;
    sent.push({ url, key, auth, body: o.body instanceof URLSearchParams ? Object.fromEntries(o.body) : o.body ? JSON.parse(String(o.body)) : undefined });
    const a = answers.shift();
    if (!a) throw new Error("nobody answers");
    if (a instanceof Error) throw a;
    return new Response(JSON.stringify(a.body), { status: a.status });
  });
  vi.resetModules();
  phone = await import("../src/traveller/phone");
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("phone calls", () => {
  it("only rehearses without a key, for a stranger's number, or when nobody confirmed it", async () => {
    vi.stubEnv("CALLE_API_KEY", "");
    expect((await call())[0]).toMatchObject({ live: false, status: "rehearsal", over: true, why: "no phone service is set up" });
    vi.stubEnv("CALLE_API_KEY", "a-key");
    expect((await call({ phone: "+420600123457" }))[0]).toMatchObject({ live: false, why: "this number is not on the allowed list" });
    expect((await call({ confirmed: false }))[0]).toMatchObject({ live: false, why: "it was not confirmed" });
    expect(sent).toEqual([]);
  });

  it("asks for the call the way the service wants it, and passes on what was said", async () => {
    answers = [accepted, how({ status: "in_progress", result_status: "pending", transcript: [{ offset_seconds: 0, speaker: "agent", text: "Hello!" }] }), how({ call_outcome: "completed", transcript: [{ offset_seconds: 0, speaker: "agent", text: "Hello!" }, { offset_seconds: 2, speaker: "user", text: "Hi." }] })];
    const seen = await call();
    expect(sent[0].url).toBe("https://api.heycall-e.com/v2/calls");
    expect(sent[0].body).toMatchObject({ phone: NUMBER, task: "Say that you have arrived.", locale: "en-US", result_schema: { type: "object", additionalProperties: false } });
    const { properties, required } = sent[0].body.result_schema;
    expect(Object.keys(properties).sort()).toEqual([...required].sort());
    expect(sent.slice(1).map((s) => s.url)).toEqual(Array(2).fill("https://api.heycall-e.com/v2/calls/call_1"));
    expect(seen.at(-1)).toMatchObject({ live: true, over: true, status: "completed", to: "…3456", transcript: [{ who: "agent", text: "Hello!" }, { who: "user", text: "Hi." }] });
    expect(seen.at(-1)!.why).toBeUndefined();
  });

  it("asks again under the same key while it is not clear whether the call exists", async () => {
    answers = [new Error("connection lost"), { status: 503, body: { error: { code: "provider_unavailable" } } }, { status: 409, body: { error: { code: "idempotency_conflict", details: { reason_code: "creation_in_progress" } } } }, accepted, how({ call_outcome: "completed" })];
    const seen = await call();
    const asked = sent.filter((s) => s.key);
    expect(asked.length).toBe(4);
    expect(new Set(asked.map((s) => s.key)).size).toBe(1);
    expect(asked.every((s) => JSON.stringify(s.body) === JSON.stringify(asked[0].body))).toBe(true);
    expect(seen.at(-1)).toMatchObject({ over: true, status: "completed" });
  });

  it("does not insist when the service says no, and says why in plain words", async () => {
    answers = [{ status: 422, body: { error: { code: "unsupported_region", message: "Region 'CZ' is not supported.", details: { field: "region", region: "CZ" } } } }];
    const seen = await call();
    expect(sent.length).toBe(1);
    expect(seen.at(-1)).toMatchObject({ over: true, status: "failed", why: "CALL-E does not phone numbers in that country yet (CZ)." });
  });

  it.each([
    [402, "insufficient_balance", "There is no credit left on the CALL-E account."],
    [401, "unauthorized", "CALL-E does not know the key."],
    [400, "result_schema_invalid", "CALL-E answered 400: Something is wrong."],
  ])("explains a refusal with %i", async (status, code, why) => {
    answers = [{ status, body: { error: { code, message: "Something is wrong." } } }];
    expect((await call()).at(-1)!.why).toBe(why);
    expect(sent.length).toBe(1);
  });

  it.each([
    ["no_answer", "nobody picked up"],
    ["busy", "the line was busy"],
    ["declined", "the call was declined"],
  ])("tells when nobody talked: %s", async (call_outcome, why) => {
    answers = [accepted, how({ call_outcome, result_status: "not_applicable" })];
    expect((await call()).at(-1)).toMatchObject({ over: true, why });
  });

  describe("where CALL-E does not phone", () => {
    const no = { status: 422, body: { error: { code: "unsupported_region", details: { region: "CZ" } } } };
    const taken = { status: 201, body: { sid: "CA1", status: "queued" } };
    beforeEach(() => {
      vi.stubEnv("TWILIO_ACCOUNT_SID", "AC1");
      vi.stubEnv("TWILIO_AUTH_TOKEN", "a-token");
      vi.stubEnv("TWILIO_FROM", "+1 (555) 010-0001");
    });

    it("has Twilio say the message, after saying who is calling", async () => {
      answers = [no, taken, { status: 200, body: { status: "in-progress" } }, { status: 200, body: { status: "completed" } }];
      const seen = await call({ message: "I am at <Petřín> & it is \"nice\"." });
      expect(sent.map((s) => s.url)).toEqual(["https://api.heycall-e.com/v2/calls", "https://api.twilio.com/2010-04-01/Accounts/AC1/Calls.json", ...Array(2).fill("https://api.twilio.com/2010-04-01/Accounts/AC1/Calls/CA1.json")]);
      expect(sent[1].auth).toBe(`Basic ${Buffer.from("AC1:a-token").toString("base64")}`);
      expect(sent[1].body).toMatchObject({ To: NUMBER, From: "+15550100001" });
      const words: string = sent[1].body.Twiml;
      expect(words.indexOf("A.I. character")).toBeGreaterThan(0);
      expect(words.indexOf("A.I. character")).toBeLessThan(words.indexOf("I am at &#60;Petřín&#62; &#38; it is &#34;nice&#34;."));
      expect(words.replace(/<\/?(Response|Say|Pause)\b[^<>]*>/g, "")).not.toMatch(/[<>]/);
      expect(words.length).toBeLessThan(4000);
      expect(seen.at(-1)).toMatchObject({ live: true, over: true, status: "completed", transcript: [], why: expect.stringContaining("cannot hear an answer") });
    });

    it("also fits into one request when the message is long and full of signs", async () => {
      answers = [no, taken, { status: 200, body: { status: "completed" } }];
      await call({ message: "&".repeat(5000) });
      expect(sent[1].body.Twiml.length).toBeLessThan(4000);
    });

    it("does not hand the call on while CALL-E may still be making it", async () => {
      answers = Array(4).fill(new Error("connection lost"));
      const seen = await call();
      expect(sent.every((s) => s.url.startsWith("https://api.heycall-e.com"))).toBe(true);
      expect(seen.at(-1)).toMatchObject({ over: true, status: "failed", why: "CALL-E could not be reached." });
    });

    it("asks Twilio once only, even when no answer comes", async () => {
      answers = [no, new Error("connection lost")];
      const seen = await call();
      expect(sent.length).toBe(2);
      expect(seen.at(-1)).toMatchObject({ over: true, status: "failed", why: "CALL-E does not phone numbers in that country yet (CZ). Twilio could not be reached." });
    });

    it("works with Twilio alone, and not with half of its settings", async () => {
      vi.stubEnv("CALLE_API_KEY", "");
      vi.stubEnv("TWILIO_FROM", "");
      expect((await call())[0].why).toBe("no phone service is set up");
      vi.stubEnv("TWILIO_FROM", "+15550100001");
      answers = [{ status: 400, body: { code: 21219, message: "The number +420600123456 is unverified." } }];
      expect((await call()).at(-1)!.why).toBe("Twilio answered 400: The number +420600123456 is unverified.");
    });

    it.each([
      ["no-answer", "nobody picked up"],
      ["busy", "the line was busy"],
      ["failed", "the number could not be reached"],
    ])("tells when nobody talked: %s", async (status, why) => {
      answers = [no, taken, { status: 200, body: { status } }];
      expect((await call()).at(-1)).toMatchObject({ over: true, status, why });
    });
  });

  it("does not ring somebody twice in a row", async () => {
    answers = [accepted, how({ call_outcome: "completed" })];
    const before = Date.now();
    await call();
    vi.setSystemTime(before + 10_000);
    await expect(phone.placeCall(wish(), () => {})).rejects.toThrow("just been on the phone");
  });
});
