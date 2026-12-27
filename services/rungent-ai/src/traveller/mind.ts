/**
 * Choosing.
 *
 * Every real choice the traveller makes is a `Question`: a situation and a short
 * list of things that are actually possible, each with what it expects them to
 * cost. The answer is one of those ids. That is the whole contract with a
 * language model: it can weigh and explain, but it cannot invent a move, a place
 * or a position.
 *
 * `instinct` answers any question at once and needs no network, so the character
 * never freezes. A language model may answer instead when one is available.
 */
import { clamp } from "./geo.js";

export type QuestionKind = "trip" | "obstacle" | "hunter" | "agent" | "gift" | "rest" | "denounced";

export interface Option {
  id: string;
  label: string;
  /** Expected seconds, failed tries included. */
  timeS: number;
  /** Chance that something goes wrong, 0..1. */
  risk: number;
  /** Energy points out of 100. */
  effort: number;
  /** How bad it looks to others, 0..1. */
  rude: number;
  /** How much it would enjoy it, -1..1. */
  joy: number;
  /** Seconds he would be late with this one, when somebody is waiting for him. */
  lateS?: number;
  /** One line of evidence shown to whoever decides. */
  detail?: string;
}

export interface Question {
  id: string;
  kind: QuestionKind;
  situation: string;
  /** What it knows that bears on this, from memory. */
  facts: string[];
  options: Option[];
}

export interface Answer {
  option: string;
  reason: string;
  say?: string;
  by: "instinct" | "claude";
}

export interface Decision {
  id: string;
  t: number;
  kind: QuestionKind;
  situation: string;
  options: Option[];
  chosen: string;
  reason: string;
  by: Answer["by"];
  outcome?: { ok: boolean; seconds: number; note?: string };
}

export type Style = "stroll" | "courier" | "tourist" | "athlete";

/** 0..1 each. The same city feels different to different characters. */
export interface Temperament {
  urgency: number;
  caution: number;
  manners: number;
  curiosity: number;
  stamina: number;
}

export const TEMPERAMENTS: Record<Style, Temperament> = {
  stroll: { urgency: 0.25, caution: 0.5, manners: 0.7, curiosity: 0.5, stamina: 0.5 },
  courier: { urgency: 0.9, caution: 0.4, manners: 0.5, curiosity: 0.1, stamina: 0.7 },
  tourist: { urgency: 0.1, caution: 0.65, manners: 0.85, curiosity: 1, stamina: 0.4 },
  athlete: { urgency: 0.65, caution: 0.15, manners: 0.35, curiosity: 0.25, stamina: 1 },
};

/** What an option costs, in seconds as this character feels them. Lower is better. */
export function feltCost(o: Option, t: Temperament, fatigue: number): number {
  return (
    o.timeS * (0.55 + 0.75 * t.urgency) +
    o.risk * (18 + 70 * t.caution) +
    o.effort * (3 + 14 * (1 - t.stamina) * (1 + fatigue)) +
    o.rude * (8 + 75 * t.manners) +
    (o.lateS ? 90 + 3 * o.lateS : 0) -
    o.joy * (30 + 330 * t.curiosity)
  );
}

export function instinct(q: Question, t: Temperament, fatigue: number, explore = 0, rand: () => number = Math.random): Answer {
  const ranked = q.options.map((o) => ({ o, c: feltCost(o, t, fatigue) })).sort((a, b) => a.c - b.c);
  // Practice: now and then try the second-best to find out how it really goes.
  const pick = explore > 0 && ranked.length > 1 && rand() < explore ? ranked[1] : ranked[0];
  const other = ranked.find((r) => r !== pick);
  return { option: pick.o.id, reason: explain(pick.o, other?.o, t, fatigue), by: "instinct" };
}

const mins = (s: number) => (s < 90 ? `${Math.max(1, Math.round(s))} s` : `${Math.round(s / 60)} min`);

/** Say why, using the difference that mattered most. */
export function explain(a: Option, b: Option | undefined, t: Temperament, fatigue: number): string {
  if (!b) return "It is the only way that works.";
  const zero: Option = { id: "", label: "", timeS: 0, risk: 0, effort: 0, rude: 0, joy: 0 };
  const part = (k: "timeS" | "risk" | "effort" | "rude" | "joy" | "lateS") => feltCost({ ...zero, [k]: b[k] }, t, fatigue) - feltCost({ ...zero, [k]: a[k] }, t, fatigue);
  const gains = (["timeS", "risk", "effort", "rude", "joy", "lateS"] as const).map((k) => ({ k, g: part(k) })).sort((x, y) => y.g - x.g);
  const other = doing(b.label);
  const say = (k: (typeof gains)[number]["k"]): string => {
    if (k === "lateS") return `${other} would make me ${a.lateS ? "even later" : "late"}`;
    if (k === "timeS") return `it is about ${mins(b.timeS - a.timeS)} quicker than ${other}`;
    if (k === "risk") return `it is safer than ${other}`;
    if (k === "effort") return `it is less tiring than ${other}`;
    if (k === "rude") return `it does not bother anyone`;
    return `I would enjoy it more than ${other}`;
  };
  const best = gains[0];
  const price = gains[gains.length - 1];
  let s = cap(best.g > 0.5 ? say(best.k) : `it is as good as ${other}`);
  if (price.g < -8 && price.k !== best.k) {
    const cost = price.k === "timeS" ? `takes ${mins(a.timeS - b.timeS)} longer` : price.k === "lateS" ? "makes me late" : price.k === "risk" ? "is riskier" : price.k === "effort" ? "is harder work" : price.k === "rude" ? "is less polite" : "is less fun";
    s += `, even though it ${cost}`;
  }
  return `${s}.`;
}

/** "Leave the car here and walk" → "leaving the car here and walking". */
export function doing(label: string): string {
  const ing = (v: string) => (/^(put|get|step|run)$/.test(v) ? `${v}${v.slice(-1)}ing` : /[^e]e$/.test(v) ? `${v.slice(0, -1)}ing` : `${v}ing`);
  const [verb, ...rest] = label.split(" ");
  return [ing(verb.toLowerCase()), ...rest].join(" ").replace(/\band (walk|take|ride|keep|see|go|say)\b/g, (_, v: string) => `and ${ing(v)}`);
}

export const lower = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);
export const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** Accept an outside answer only if it names something that was on offer. */
export function checkAnswer(q: Question, raw: unknown): Answer | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const option = typeof r.option === "string" ? r.option : "";
  if (!q.options.some((o) => o.id === option)) return null;
  const text = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "");
  const say = text(r.say, 160);
  return { option, reason: text(r.reason, 240) || "No reason given.", say: say || undefined, by: "claude" };
}

/** Expected seconds for something that may fail and then has to be tried again or given up. */
export const withRetries = (seconds: number, chance: number, penaltyS = 9) => {
  const p = clamp(chance, 0.02, 1);
  return seconds + ((1 - p) / p) * penaltyS;
};
