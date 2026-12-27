/** Numbers as people say them. */
import type { MemoryView, WireSight } from "@rundown/traveller";
import { inWords } from "@rundown/traveller";

export const far = (m: number) => (m < 995 ? `${Math.max(0, Math.round(m))} m` : `${(m / 1000).toFixed(1)} km`);

export function span(s: number): string {
  if (s < 50) return `${Math.max(1, Math.round(s))} s`;
  const m = Math.round(s / 60);
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, "0")} min`;
}

/** "By 18:00: 25 min left" */
export function timeLeft(due: { by: string; leftS: number; late: boolean }): string {
  const by = due.by.charAt(0).toUpperCase() + due.by.slice(1);
  if (due.leftS < 0) return `${by}: ${span(-due.leftS)} late`;
  return `${by}: ${span(due.leftS)} left${due.late ? ", he will be late" : ""}`;
}

/** "+8 min": what something costs him, compared with a clear way. */
export const extra = (s: number) => (s < -30 ? `−${span(-s)}` : s < 1 ? "no delay" : `+${span(s)}`);

/** "2 min longer than planned" */
export function against(actual: number, expected: number): string {
  const d = actual - expected;
  if (Math.abs(d) < Math.max(20, expected * 0.06)) return "as planned";
  return `${span(Math.abs(d))} ${d > 0 ? "longer" : "faster"} than planned`;
}

export const clock = (at: number) => new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

/** The hardest version of a move he trusts himself with, and what he thought before he tried. */
export function reach(s: MemoryView["skills"][number]): { now: string; before: string | null; further: string; doing: string } {
  const now = inWords(s.move, s.limit);
  const before = inWords(s.move, s.untrained).size;
  return { now: now.size, before: before === now.size ? null : before, further: now.further, doing: now.doing };
}

const WHERE: Record<string, string> = { level: "On the flat", up: "Uphill", down: "Downhill", rough: "On rough ground", stairs_up: "Up stairs", stairs_down: "Down stairs" };

/** `ratio` is his real speed against the usual one. */
export function pace(kind: string, ratio: number): string {
  const pct = Math.round(Math.abs(ratio - 1) * 100);
  const name = WHERE[kind] ?? kind;
  return pct < 3 ? `${name}: as fast as he expected` : `${name}: ${pct}% ${ratio > 1 ? "faster" : "slower"} than he expected`;
}

export function trust(t: number): string {
  return t > 0.5 ? "trusts" : t > 0.1 ? "likes" : t < -0.3 ? "is wary of" : "knows";
}

export const ROLE_WORD: Record<string, string> = { public: "passer-by", hunter: "hunter", agent: "agent" };

export const byDistance = (a: WireSight, b: WireSight) => a.dist - b.dist;
