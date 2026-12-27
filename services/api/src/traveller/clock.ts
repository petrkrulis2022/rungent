/**
 * "By six", "in half an hour", "do šesti": until when something has to be done.
 * Arithmetic with the clock is no job for a language model, so this is done here
 * whether Claude is listening or not.
 */

export interface TimeLimit {
  /** seconds from now */
  s: number;
  /** "by 18:00", "within 20 min" */
  says: string;
  /** What was said, without the time. */
  rest: string;
}

const COUNT: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, fifteen: 15, twenty: 20, "twenty-five": 25, thirty: 30, forty: 40, "forty-five": 45, fifty: 50, sixty: 60, ninety: 90,
  // As they are said after "do", "za" and "v".
  jedné: 1, jednu: 1, dvou: 2, dvě: 2, tří: 3, tři: 3, čtyř: 4, čtyři: 4, pěti: 5, pět: 5, šesti: 6, šest: 6, sedmi: 7, sedm: 7, osmi: 8, osm: 8, devíti: 9, devět: 9, desíti: 10, deseti: 10, deset: 10, jedenácti: 11, jedenáct: 11, dvanácti: 12, dvanáct: 12, patnácti: 15, patnáct: 15, dvaceti: 20, dvacet: 20, třiceti: 30, třicet: 30, čtyřiceti: 40, čtyřicet: 40, padesáti: 50, padesát: 50,
};
/** "Do půl šesté" is half past five. */
const HALF_TO: Record<string, number> = { jedné: 1, druhé: 2, třetí: 3, čtvrté: 4, páté: 5, šesté: 6, sedmé: 7, osmé: 8, deváté: 9, desáté: 10, jedenácté: 11, dvanácté: 12 };

const any = (o: Record<string, number>) => Object.keys(o).sort((a, b) => b.length - a.length).join("|");
const N = `\\d{1,3}(?:[.,]\\d)?|${any(COUNT)}`;
const END = "(?![\\p{L}\\d:])";
const count = (s: string) => COUNT[s.toLowerCase()] ?? Number(s.replace(",", "."));

const FROM_NOW: Array<[RegExp, (m: RegExpExecArray) => number]> = [
  [new RegExp(`(?:half an hour|half hour|půl hodiny|půl hodinu)${END}`, "iu"), () => 30],
  [new RegExp(`(?:three quarters of an hour|tři čtvrtě hodiny)${END}`, "iu"), () => 45],
  [new RegExp(`(?:a )?(?:quarter of an hour|quarter hour|čtvrt hodiny|čtvrthodiny|čtvrthodinu)${END}`, "iu"), () => 15],
  [new RegExp(`(?:an hour and a half|one and a half hours|půldruhé hodiny)${END}`, "iu"), () => 90],
  [new RegExp(`(?:an hour|the hour|hodiny|hodinu)${END}`, "iu"), () => 60],
  [new RegExp(`(?:a couple of|a few|pár) (?:minutes|minut)${END}`, "iu"), () => 5],
  [new RegExp(`(${N}) ?(?:minutes?|mins?|minut[uy]?)${END}`, "iu"), (m) => count(m[1])],
  [new RegExp(`(${N}) ?(?:hours?|hrs?|hodin[uy]?|hod)${END}`, "iu"), (m) => count(m[1]) * 60],
];
const WITHIN = String.raw`(?<![\p{L}\d])(?:(?:with)?in|under|za|do|během)(?: (?:the next|about|less than|under|at most|no more than|max|asi))? `;

/** Hour and minute, and whether that is already the hour of the day and not only on the dial. */
type Dial = { h: number; m: number; sure: boolean };
const AT = new RegExp(String.raw`(?<![\p{L}\d])(?:(?:by|before|until|till|no later than|not later than|at)(?: about| around)?|nejpozději (?:do|v|ve)|do|před|v|ve) `, "giu");
const PART = String.raw`(?: ?(am|a\.m\.|pm|p\.m\.|o'?clock|o’clock|h|hodin|hod\.?))?(?: (in the morning|this morning|in the afternoon|this afternoon|in the evening|this evening|tonight|at night|today|sharp|at the latest|ráno|dopoledne|odpoledne|večer|dnes))*`;
/** After a time comes the end, a comma or the next thing to do. "At 12 Karlova" is a house. */
const STOP = String.raw`(?=$|[,;.!?]| (?:and|then|or|a|pak|please|prosím)(?![\p{L}]))`;
const DIALS: Array<[RegExp, (m: RegExpExecArray) => Dial]> = [
  [new RegExp(`^(?:noon|midday|poledne)${STOP}`, "iu"), () => ({ h: 12, m: 0, sure: true })],
  [new RegExp(`^(?:midnight|půlnoci|půlnocí)${STOP}`, "iu"), () => ({ h: 0, m: 0, sure: true })],
  [new RegExp(`^half past (${N})${PART}${STOP}`, "iu"), (m) => ({ h: count(m[1]), m: 30, sure: false })],
  [new RegExp(`^půl (${any(HALF_TO)})${PART}${STOP}`, "iu"), (m) => ({ h: HALF_TO[m[1].toLowerCase()] - 1, m: 30, sure: false })],
  [new RegExp(`^(?:a )?(quarter|${N}) (?:minutes )?(past|to) (${N})${PART}${STOP}`, "iu"), (m) => {
    const off = m[1].toLowerCase() === "quarter" ? 15 : count(m[1]);
    return m[2].toLowerCase() === "past" ? { h: count(m[3]), m: off, sure: false } : { h: count(m[3]) - 1, m: 60 - off, sure: false };
  }],
  [new RegExp(`^(\\d{1,2})[:.](\\d{2})${PART}${STOP}`, "iu"), (m) => ({ h: Number(m[1]), m: Number(m[2]), sure: m[1].length === 2 && m[1] !== "10" && m[1] !== "11" && m[1] !== "12" })],
  [new RegExp(`^(${N}) (fifteen|thirty|forty-five)${PART}${STOP}`, "iu"), (m) => ({ h: count(m[1]), m: count(m[2]), sure: false })],
  [new RegExp(`^(${N})${PART}${STOP}`, "iu"), (m) => ({ h: count(m[1]), m: 0, sure: false })],
];

/** "within 20 min" */
export const within = (s: number) => (s >= 5400 || s === 3600 ? `within ${Math.round(s / 360) / 10} h` : `within ${Math.max(1, Math.round(s / 60))} min`);
const two = (n: number) => String(n).padStart(2, "0");
const tidy = (s: string) => s.replace(/\s+([,;.!?])/g, "$1").replace(/\s{2,}/g, " ").replace(/^[\s,;.]+/, "").trim();

export function timeLimit(text: string, now = new Date()): TimeLimit | null {
  for (const [re, minutes] of FROM_NOW) {
    const m = new RegExp(WITHIN + re.source, "iu").exec(text);
    // "Do dvou hodin" is by two o'clock, "za dvě hodiny" in two hours.
    if (!m || (/^do .*hodin$/i.test(m[0]) && m[1])) continue;
    const n = minutes(m);
    if (!(n > 0) || n > 24 * 60) return null;
    return { s: Math.round(n * 60), says: within(n * 60), rest: tidy(text.slice(0, m.index) + text.slice(m.index + m[0].length)) };
  }
  for (const at of text.matchAll(AT)) {
    const from = at.index + at[0].length;
    for (const [re, dial] of DIALS) {
      const m = re.exec(text.slice(from));
      if (!m) continue;
      let { h, m: minute, sure } = dial(m);
      if (!Number.isInteger(h) || h < 0 || h > 24 || minute > 59) continue;
      const said = m[0].toLowerCase();
      const late = /p\.?m|afternoon|evening|tonight|at night|odpoledne|večer/.test(said);
      const early = /a\.?m\b|a\.m\.|morning|ráno|dopoledne/.test(said);
      if (h <= 12 && !sure && (late || early)) {
        h = (h % 12) + (late ? 12 : 0);
        sure = true;
      }
      sure ||= h > 12;
      // "Six" is the next six o'clock there is, in the morning or in the evening.
      const due = new Date(now);
      due.setHours(sure ? h : h % 12, minute, 0, 0);
      while (due.getTime() - now.getTime() < 30_000) due.setTime(due.getTime() + (sure ? 24 : 12) * 3_600_000);
      return { s: Math.round((due.getTime() - now.getTime()) / 1000), says: `by ${two(due.getHours())}:${two(due.getMinutes())}`, rest: tidy(text.slice(0, at.index) + text.slice(from + m[0].length)) };
    }
  }
  return null;
}
