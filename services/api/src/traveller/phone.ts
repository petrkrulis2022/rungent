/**
 * Phone calls. A call rings a real person, so three things must all be true
 * before one is placed: a phone service is set up, the number is on the owner's
 * own list, and the request says it was confirmed. Anything less is a rehearsal:
 * nothing leaves this machine.
 *
 * CALL-E (https://heycall-e.com) holds a conversation, but does not phone every
 * country. Twilio (https://www.twilio.com) phones almost anywhere; there he says
 * his message and hangs up. CALL-E is asked first. The other one only gets the
 * call after a clear no: after an unclear answer the person might ring twice.
 */
import { randomUUID } from "node:crypto";

export interface CallRequest {
  phone: string;
  /** what to pass on, in his words */
  message: string;
  /** everything the caller has to know and keep to */
  task: string;
  locale?: string;
  confirmed?: boolean;
}

export interface CallState {
  live: boolean;
  status: string;
  over: boolean;
  /** last four digits only */
  to: string;
  message: string;
  /** why nobody was phoned, or what there is to know about the call */
  why?: string;
  transcript: Array<{ who: string; text: string }>;
}

/** Looks how the call stands. Null when there was no answer this time. */
type Look = () => Promise<Partial<CallState> | null>;
interface Service {
  ready(): boolean;
  /** Has the number phoned, or throws why not. */
  place(r: CallRequest): Promise<Look>;
}
/** A clear no: no call was made and none will be. */
class Refused extends Error {}

const env = process.env;
const allowed = () => (env.PHONE_ALLOWED_NUMBERS ?? "").split(",").map(plain).filter(Boolean);
const HOUR = 3_600_000;
const PER_HOUR = 6;
const rung: number[] = [];

function plain(phone: string): string {
  return phone.replace(/[\s()-]/g, "");
}

/** The number in one piece, or an error a person can read. */
export function cleanNumber(raw: string): string {
  const phone = plain(raw);
  if (!/^\+[1-9]\d{7,14}$/.test(phone)) throw new Error("Write the number with its country code, like +420…");
  return phone;
}

/** Why this number would not really ring, or undefined when it would. */
export function onlyRehearsed(phone: string, confirmed?: boolean): string | undefined {
  if (!SERVICES.some((s) => s.ready())) return "no phone service is set up";
  if (!allowed().includes(phone)) return "this number is not on the allowed list";
  return confirmed ? undefined : "it was not confirmed";
}

export async function placeCall(r: CallRequest, onChange: (c: CallState) => void): Promise<CallState> {
  const phone = cleanNumber(r.phone);
  const why = onlyRehearsed(phone, r.confirmed);
  const state: CallState = { live: !why, status: why ? "rehearsal" : "queued", over: !!why, to: `…${phone.slice(-4)}`, message: r.message, why, transcript: [] };
  if (!why) {
    const now = Date.now();
    while (rung.length && now - rung[0] > HOUR) rung.shift();
    if (rung.length >= PER_HOUR || now - (rung[rung.length - 1] ?? 0) < 30_000) throw new Error("He has just been on the phone. Give it a little time before the next call.");
    rung.push(now);
  }
  onChange(state);
  if (why) return state;
  try {
    void follow(await ring({ ...r, phone }), state, onChange);
  } catch (e) {
    Object.assign(state, { status: "failed", over: true, why: e instanceof Error ? e.message : String(e) });
    onChange(state);
  }
  return state;
}

async function ring(r: CallRequest): Promise<Look> {
  const no: string[] = [];
  for (const s of SERVICES.filter((x) => x.ready())) {
    try {
      return await s.place(r);
    } catch (e) {
      no.push(e instanceof Error ? e.message : String(e));
      if (!(e instanceof Refused)) break;
    }
  }
  throw new Error(`${no.join(". ")}.`);
}

async function follow(look: Look, state: CallState, onChange: (c: CallState) => void) {
  for (let i = 0; i < 150; i++) {
    await wait(4000);
    const seen = await look().catch(() => null);
    if (!seen) continue;
    Object.assign(state, seen);
    onChange(state);
    if (state.over) return;
  }
  Object.assign(state, { over: true, why: "the phone service never said how it ended" });
  onChange(state);
}

const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
/** The phone rang, but nobody talked. */
const UNHEARD: Record<string, string> = { no_answer: "nobody picked up", busy: "the line was busy", declined: "the call was declined", failed: "the number could not be reached", canceled: "the call was called off" };
const unheard = (word?: string | null) => UNHEARD[(word ?? "").replace("-", "_")];

/** What a service says when it does not take a call, in plain words. */
function refusal(name: string, status: number, e?: { code?: string | number; message?: string; details?: { region?: string } }): Error {
  const words =
    e?.code === "unsupported_region" ? `${name} does not phone numbers in that country yet${e.details?.region ? ` (${e.details.region})` : ""}`
    : e?.code === "insufficient_balance" ? `There is no credit left on the ${name} account`
    : status === 401 ? `${name} does not know the key`
    : `${name} answered ${status}${e?.message ? `: ${e.message.slice(0, 200).replace(/\.$/, "")}` : ""}`;
  return status >= 400 && status < 500 && status !== 408 && status !== 409 && status !== 429 ? new Refused(words) : new Error(words);
}
const unreached = (name: string, e: unknown) => new Error(`${name} ${e instanceof Error && e.name === "TimeoutError" ? "did not answer in time" : "could not be reached"}`);

// ================================================================ CALL-E

/** What CALL-E writes down after the call. Every call has to ask for something like this. */
const RESULT = {
  type: "object",
  additionalProperties: false,
  properties: {
    delivered: { type: "boolean", description: "True when the person heard the message." },
    summary: { type: "string", description: "One short sentence about what the person said or asked. Use 'nothing' when they said nothing." },
  },
  required: ["delivered", "summary"],
} as const;

interface CalleError {
  code?: string;
  message?: string;
  details?: { reason_code?: string; region?: string };
}

const calle: Service = {
  ready: () => !!env.CALLE_API_KEY,
  /**
   * Preparing a call may take them 25 seconds. When no clear answer comes, the same
   * request goes out again under the same key: a new key could ring the person twice.
   */
  async place(r) {
    const url = `${env.CALLE_BASE_URL || "https://api.heycall-e.com"}/v2/calls`;
    const headers = { Authorization: `Bearer ${env.CALLE_API_KEY}`, "Content-Type": "application/json" };
    const body = JSON.stringify({ task: r.task.replace(/\s+/g, " ").trim().slice(0, 1200), phone: r.phone, locale: r.locale ?? "en-US", result_schema: RESULT });
    const once = randomUUID();
    let last = new Error("CALL-E did not answer");
    for (let round = 0; round < 4; round++) {
      if (round) await wait(1500 * round);
      let res: Response;
      try {
        res = await fetch(url, { method: "POST", headers: { ...headers, "Idempotency-Key": once }, body, signal: AbortSignal.timeout(40_000) });
      } catch (e) {
        last = unreached("CALL-E", e);
        continue;
      }
      const made = (await res.json().catch(() => ({}))) as { id?: string; error?: CalleError };
      if (res.ok && made.id) return () => lookAt(`${url}/${encodeURIComponent(made.id!)}`, headers);
      last = refusal("CALL-E", res.status, made.error);
      // It is still busy with the first request: the same one again finds the call it made.
      if (last instanceof Refused || (res.status === 409 && made.error?.details?.reason_code !== "creation_in_progress")) break;
    }
    throw last;
  },
};

async function lookAt(url: string, headers: Record<string, string>): Promise<Partial<CallState> | null> {
  const res = await fetch(url, { headers, signal: AbortSignal.timeout(15_000) });
  if (!res.ok) return null;
  const c = (await res.json()) as { status?: string; call_outcome?: string | null; result_status?: string; error?: CalleError | null; transcript?: Array<{ role?: string; speaker?: string; text?: string; content?: string }> };
  return {
    ...(c.status ? { status: c.status } : {}),
    ...(Array.isArray(c.transcript) ? { transcript: c.transcript.slice(0, 200).map((l) => ({ who: String(l.role ?? l.speaker ?? "?"), text: String(l.text ?? l.content ?? "") })) } : {}),
    over: !!c.result_status && c.result_status !== "pending",
    why: unheard(c.call_outcome) ?? c.error?.message?.slice(0, 200),
  };
}

// ================================================================ Twilio

const VOICE = "Polly.Matthew-Neural";
const say = (text: string) => `<Say voice="${VOICE}" language="en-US">${text.replace(/[<>&"']/g, (c) => `&#${c.charCodeAt(0)};`)}</Say>`;

const twilio: Service = {
  ready: () => !!(env.TWILIO_ACCOUNT_SID && env.TWILIO_AUTH_TOKEN && env.TWILIO_FROM),
  /** One try only: it cannot tell a repeated request from a second call. */
  async place(r) {
    const url = `https://api.twilio.com/2010-04-01/Accounts/${env.TWILIO_ACCOUNT_SID}/Calls`;
    const headers = { Authorization: `Basic ${Buffer.from(`${env.TWILIO_ACCOUNT_SID}:${env.TWILIO_AUTH_TOKEN}`).toString("base64")}` };
    const message = r.message.replace(/\s+/g, " ").trim().slice(0, 300);
    const words = [say("Hello! This is Rungent. I am an A.I. character, and I have a message for you."), say(message), say("Once more:"), say(message), say("That is all. Goodbye!")];
    const body = new URLSearchParams({ To: r.phone, From: plain(env.TWILIO_FROM!), Twiml: `<Response><Pause length="1"/>${words.join('<Pause length="1"/>')}</Response>`, Timeout: "40" });
    let res: Response;
    try {
      res = await fetch(`${url}.json`, { method: "POST", headers, body, signal: AbortSignal.timeout(40_000) });
    } catch (e) {
      throw unreached("Twilio", e);
    }
    const made = (await res.json().catch(() => ({}))) as { sid?: string; code?: number; message?: string };
    if (!res.ok || !made.sid) throw refusal("Twilio", res.status, made);
    return async () => {
      const seen = await fetch(`${url}/${encodeURIComponent(made.sid!)}.json`, { headers, signal: AbortSignal.timeout(15_000) });
      if (!seen.ok) return null;
      const { status = "queued" } = (await seen.json()) as { status?: string };
      return { status, over: status === "completed" || !!unheard(status), why: unheard(status) ?? "he says his message and hangs up: on this line he cannot hear an answer" };
    };
  },
};

const SERVICES: readonly Service[] = [calle, twilio];
