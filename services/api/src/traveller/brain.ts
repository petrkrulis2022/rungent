/**
 * The thinking part that needs a language model.
 *
 * Two jobs. Weigh a decision the traveller is facing, and understand what people
 * say to it. In both, Claude picks from what is really there: options the body
 * offered, or places that are on the map. It never produces a position.
 *
 * Everything here may fail or be slow. `null` means "decide without me", and the
 * traveller's own instinct takes over, so it never stands still waiting.
 */
import Anthropic from "@anthropic-ai/sdk";
import { timeLimit } from "./clock.js";
import { checkAnswer, OUTFITS, type Answer, type OutfitId, type Question, type Style, type TaskVerb, type TravelMode } from "@rundown/rungent-ai/traveller";

/** Decisions come about once a minute while it walks, so a quick model at low effort fits. */
const MODEL = process.env.TRAVELLER_MODEL || "claude-sonnet-5-6";
const PER_MINUTE = 12;
const PER_HOUR = 240;
const STYLES: Style[] = ["stroll", "courier", "tourist", "athlete"];

export interface SelfReport {
  character: string;
  status: string;
  street: string;
  energy: number;
  wearing: string;
  carrying: string[];
  mission: string | null;
  lessons: string[];
  sees: string[];
}

export interface Heard {
  say: string;
  /** Places are names, or a kind of place such as "café"; the caller looks them up on the map. */
  tasks: Array<{ verb: TaskVerb; place: string; item?: string }>;
  /** Until when it all has to be done. */
  due?: { s: number; says: string };
  stop: boolean;
  style?: Style;
  outfit?: OutfitId;
  /** How they want it to travel; missing when that is up to him. */
  by?: TravelMode;
  /** Not understood, but it may simply be the name of a place on the map. */
  maybe?: string;
}

/** Claude refuses a list of allowed words that has a null among them. */
const oneOrNone = (words: readonly string[]) => ({ anyOf: [{ type: "string", enum: words }, { type: "null" }] });

type Health = { state: "off" | "ok" | "failing"; model: string; why?: string };

export class Brain {
  private readonly client: Anthropic | null;
  private failures = 0;
  private restUntil = 0;
  private readonly asked: number[] = [];
  private last: Health;
  /** What went wrong will not pass by itself: no credit, or a wrong key. */
  private hopeless = false;

  constructor(key = process.env.ANTHROPIC_API_KEY) {
    this.client = key ? new Anthropic({ apiKey: key, maxRetries: 1, timeout: 12_000 }) : null;
    this.last = { state: key ? "ok" : "off", model: MODEL, why: key ? undefined : "no ANTHROPIC_API_KEY" };
  }

  /** One lost question is no news: once he may ask again, all is well until the next one is lost too. */
  get health(): Health {
    return this.last.state === "failing" && !this.hopeless && Date.now() > this.restUntil ? { state: "ok", model: MODEL } : this.last;
  }

  /** Every thought costs the owner money, and anybody watching can make it think. Beyond this, instinct is good enough. */
  get available(): boolean {
    const now = Date.now();
    while (this.asked.length && now - this.asked[0] > 3_600_000) this.asked.shift();
    const lately = this.asked.filter((t) => now - t < 60_000).length;
    return this.client !== null && now > this.restUntil && lately < PER_MINUTE && this.asked.length < PER_HOUR;
  }

  async decide(q: Question, me: SelfReport): Promise<Answer | null> {
    const raw = await this.ask(
      `You are the mind of a character walking through a real city in the real world. You choose like a sensible person with this character: you weigh time, risk, effort and manners, and you use what you remember. You can only choose one of the listed options. Give a short honest reason in the first person, and a line to say out loud only when a person really would speak.`,
      JSON.stringify({ me, question: q.situation, what_i_know: q.facts, options: q.options.map((o) => ({ id: o.id, what: o.label, seconds: Math.round(o.timeS), chance_of_trouble: round(o.risk), effort: round(o.effort), detail: o.detail })) }),
      {
        type: "object",
        additionalProperties: false,
        required: ["option", "reason", "say"],
        properties: { option: { type: "string", enum: q.options.map((o) => o.id) }, reason: { type: "string" }, say: { type: ["string", "null"] } },
      }
    );
    return checkAnswer(q, raw);
  }

  async listen(text: string, me: SelfReport, places: string[]): Promise<Heard | null> {
    const raw = (await this.ask(
      `You are a character who walks through a real city and can be sent places. Someone speaks to you. Answer in their language, in character, in at most two short sentences. If they send you somewhere or give you a job, fill in "tasks" in the order they should happen; each needs a place. Use a name from the list of known places when one fits, otherwise the name they used. The place may also be a kind of place, such as "café", when they want something from any such place: he finds the nearest one. It is "here" when something is to be brought back to where you are now. Leave times and deadlines out of the place. Verbs: go, pick_up, deliver, look, call (phone them from there). Leave "tasks" empty when they are only talking. Set "by" only when they say how to travel. Speak truthfully about what you see, remember and are doing; the facts are given. Never invent an event.`,
      JSON.stringify({ me, known_places: places, they_say: text }),
      {
        type: "object",
        additionalProperties: false,
        required: ["say", "tasks", "stop", "style", "outfit", "by"],
        properties: {
          say: { type: "string" },
          stop: { type: "boolean", description: "true only when they want it to stop where it is" },
          tasks: {
            type: "array",
            items: { type: "object", additionalProperties: false, required: ["verb", "place", "item"], properties: { verb: { type: "string", enum: ["go", "pick_up", "deliver", "look", "call"] }, place: { type: "string" }, item: { type: ["string", "null"] } } },
          },
          style: oneOrNone(STYLES),
          outfit: oneOrNone(OUTFITS),
          by: oneOrNone(["foot", "bike", "car"]),
        },
      }
    )) as { say?: string; stop?: boolean; tasks?: Array<{ verb: TaskVerb; place: string; item: string | null }>; style?: Style | null; outfit?: OutfitId | null; by?: TravelMode | null } | null;
    if (!raw?.say) return null;
    return {
      say: raw.say.slice(0, 300),
      stop: raw.stop === true,
      tasks: (raw.tasks ?? []).slice(0, 8).map((t) => ({ verb: t.verb, place: t.place, item: t.item ?? undefined })),
      style: raw.style ?? undefined,
      outfit: raw.outfit ?? undefined,
      by: raw.by ?? undefined,
    };
  }

  private async ask(system: string, content: string, schema: Record<string, unknown>): Promise<unknown> {
    if (!this.client || !this.available) return null;
    this.asked.push(Date.now());
    try {
      const res = await this.client.messages.create({
        model: MODEL,
        // Thinking counts towards this limit.
        max_tokens: 1800,
        system,
        output_config: { effort: "low", format: { type: "json_schema", schema } },
        messages: [{ role: "user", content }],
      });
      if (res.stop_reason !== "end_turn") return null; // cut off, refused, or not in the form asked for
      const text = res.content.map((b) => (b.type === "text" ? b.text : "")).join("");
      this.failures = 0;
      this.last = { state: "ok", model: MODEL };
      return JSON.parse(text);
    } catch (e) {
      this.failures++;
      const broke = e instanceof Anthropic.APIError && /credit balance/i.test(e.message);
      const why = e instanceof Anthropic.APIError ? `${e.status ?? ""} ${broke ? "the account has no credit" : (e.name ?? "")}`.trim() : e instanceof Error ? e.message : String(e);
      this.last = { state: "failing", model: MODEL, why };
      // A key without credit will not recover between two street corners.
      this.hopeless = e instanceof Anthropic.APIError && (broke || e.status === 401 || e.status === 403);
      this.restUntil = Date.now() + (this.hopeless ? 10 * 60_000 : Math.min(120_000, 4000 * 2 ** this.failures));
      console.warn(`[traveller] no answer from Claude (${why}); instinct takes over`);
      return null;
    }
  }
}

const round = (v: number) => Math.round(v * 100) / 100;

// ==================================================================== without a model

/** Spoken orders start with all kinds of politeness. */
const POLITE = /^(?:please|now|first|and|then|ok|okay|hey|hi|hello|so|well|rungent|just|can you|could you|would you|will you|i want you to|i would like you to|i'd like you to|let's|let us|prosím|teď|ahoj|můžeš|mohl bys)(?: |, ?)/i;
const TRAILING = /(?: please| prosím| now| for me| at the latest|[.!?, ])$/i;

const HURRY = "quickly|quick|fast|faster|hurry up|hurry|as fast as you can|as fast as possible|rychle|rychleji|pospěš si";
const EASY = "slowly|slow|slower|slow down|relax|relaxed|take it easy|take your time|pomalu|pomaleji|v klidu";
const HASTE = new RegExp(`(?:^| )(?:(?:go|walk|be|move) )?(${HURRY})$`, "i");
const LEISURE = new RegExp(`(?:^| )(?:(?:go|walk|be|move) )?(${EASY})$`, "i");

/** How to travel, and what is left of the order without it. */
const BY: Array<[RegExp, TravelMode, string]> = [
  [/ ?\b(?:by|with|in|using|use) (?:a |the |your |my )?car$/i, "car", ""],
  [/ ?\b(?:by|with|on|using|use) (?:a |the |your |my )?(?:bike|bicycle)$/i, "bike", ""],
  [/ (?:on foot|walking|pěšky)$/i, "foot", ""],
  [/ autem$/i, "car", ""],
  [/ na kole$/i, "bike", ""],
  [/^(?:take|use|get in|get into|hop in) (?:a |the |your |my )?car(?= |$)(?: and)?(?: (?:go|drive))?/i, "car", "go"],
  [/^(?:take|use|get on|hop on) (?:a |the |your |my )?(?:bike|bicycle)(?= |$)(?: and)?(?: (?:go|ride|cycle))?/i, "bike", "go"],
  [/^drive(?= |$)/i, "car", "go"],
  [/^(?:cycle|bike|ride)(?= |$)/i, "bike", "go"],
  [/^(?:walk|stroll|run|jog)(?= |$)/i, "foot", "go"],
];

const PATTERNS: Array<[RegExp, TaskVerb]> = [
  [/^(?:take me|guide me|lead me|bring me|show me the way|find the way|get me|get|zaveď mě|vezmi mě) (?:to|do|na|k|ke) (.+)$/i, "go"],
  [/^(?:be|arrive|show up|wait for me|(?:come and )?meet me|you (?:have to|must|should) be|i(?: wi|')ll be waiting|i(?: a|')m waiting|(?:i|we) (?:need|want|expect) you|buď|přijď|sejdeme se|počkej na mě|čekám|potřebuj[iu] tě) (?:at|in|on|by|near|na|v|ve|u|před) (.+)$/i, "go"],
  [/^(?:take|make) (?:a |some )?(?:photo|photos|picture|pictures) (?:of|at) (.+)$/i, "look"],
  [/^(?:bring|get|fetch|buy|přines|kup) (?:me|us|mi|nám) (.+?) (?:at|from|in|z|ze|na|v|ve|u) (.+)$/i, "pick_up"],
  [/^(?:pick up|get|fetch|collect|grab|buy|take|vyzvedni|vezmi|kup) (.+?) (?:at|from|in|z|ze|na|v|ve|u) (.+)$/i, "pick_up"],
  [/^(?:deliver|bring|take|carry|dones|doruč|přines) (.+?) ((?:back )?(?:here|home|to me)|back|domů|zpátky|zpět|sem)$/i, "deliver"],
  [/^(?:deliver|bring|take|drop off|carry|dones|doruč) (.+?) (?:to|at|do|na|k|ke) (.+)$/i, "deliver"],
  [/^(?:bring|get|fetch|buy|přines|kup) (?:me|us|mi|nám) (.+)$/i, "pick_up"],
  [/^(?:pick up|get|fetch|collect|grab|buy|have|drink|eat|vyzvedni|kup|dej si) (.+)$/i, "pick_up"],
  [/^(?:look at|see|visit|show me|have a look at|check out|podívej se na|ukaž mi) (.+)$/i, "look"],
  [/^(?:go|travel|head|come|return|move|jdi|běž|dojdi|jeď|zajdi|pojď)(?: back| over| up| down| straight| on)?(?: (?:to|into|towards|toward|do|na|k|ke))? (.+)$/i, "go"],
];
const CALL = /^(?:call|phone|ring|zavolej)(?= |$)/i;
const SAME = /^(?:there|it|that place|tam)$/i;
/** Where he is standing now, for "and bring it back". */
export const HERE = "here";
const BACK = /^(?:(?:back )?(?:here|home|to me)|back|me|domů|zpátky|zpět|sem|tady)$/i;
/** "Go to" and nothing after it. */
const NOWHERE = /^(?:to|into|towards?|at|in|on|from|the|do|na|k|ke|v|ve|u|z|ze)$/i;
/** What was fetched a moment ago. */
const THAT = /^(?:it|them|that|this|those|these|ho|ji|je|to)$/i;
/** He speaks English, also about things he was asked for in Czech. */
const IN_ENGLISH: Record<string, string> = { kávu: "coffee", kafe: "coffee", čaj: "tea", dort: "cake", balík: "parcel", balíček: "parcel", zásilku: "parcel", dopis: "letter", knihu: "book", klíče: "keys", květiny: "flowers" };
/** Two things in one breath: "a letter to the theatre and a parcel to the bridge". */
const AND_ALSO = /^(.+?) and ((?:an?|the|some|my|your|another) .+? (?:to|at|from|in) .+)$/i;
/** Nobody says where to get a coffee. The nearest place that sells it will do. */
const SOLD_AT: Array<[RegExp, string, string?]> = [
  [/\b(?:something|anything) to eat\b|\b(?:food|lunch|breakfast)\b|něco k jídlu|jídlo|oběd|snídani|svačinu/i, "café", "snack"],
  [/\b(?:something|anything) to drink\b|něco k pití/i, "café", "coffee"],
  [/\b(?:coffee|espresso|cappuccino|latte|tea|hot chocolate|cake|croissant|sandwich|snack)\b|kávu|kafe|(?<!\p{L})čaj|(?<!\p{L})dort/iu, "café"],
];

/** Understands plain orders and the obvious questions. No model, no network. */
export function listenPlainly(text: string, me: SelfReport, now = new Date()): Heard {
  const all = text.replace(/\s+/g, " ").trim().slice(0, 400);
  const limit = timeLimit(all, now);
  const due = limit ? { s: limit.s, says: limit.says } : undefined;
  const t = limit?.rest ?? all;
  const say = (s: string): Heard => ({ say: s, tasks: [], stop: false });
  if (/^(?:please )?(?:stop|wait|halt|stůj|počkej|zastav)(?: (?:here|there|now|please|for me|a moment|a minute|a second|tady|teď|prosím))*[.!]*$/i.test(t)) return { say: "All right, I am stopping here.", tasks: [], stop: true };
  if (/\bwhere\b.*\b(?:are you|you are)\b|^kde jsi/i.test(t)) return say(me.street ? `I am on ${me.street}. ${me.status}.` : `${me.status}.`);
  if (/what.*\b(?:learn|remember)|co ses naučil/i.test(t)) return say(me.lessons[0] ?? "Nothing worth telling yet. Send me somewhere.");
  if (/what.*\bsee\b|\b(?:do|can|did) you see\b|\bhave you seen\b|co vidíš/i.test(t)) return say(me.sees.length ? `I can see ${me.sees.slice(0, 3).join(", ")}.` : "Nobody is close to me right now.");
  if (/how are you|\btired\b|jak se máš|unavený/i.test(t)) return say(me.energy > 60 ? "I feel good, my legs are fresh." : me.energy > 30 ? "A little tired, but I can go on." : "Tired. A short rest would help.");
  if (/what are you (?:doing|up to)|co děláš/i.test(t)) return say(me.mission ? `${me.mission}. ${me.status}.` : "Nothing in particular. Send me somewhere.");
  if (/what can you do|^help$|co umíš/i.test(t)) return say("I can walk, cycle or drive to a place, fetch and deliver things, look at sights and phone you from there. Where shall I go?");

  const style = STYLES.find((s) => new RegExp(`\\b(?:as|like|be) an? ${s}\\b`, "i").test(t));
  let mood: Style | undefined;
  const outfit = /\b(?:wear|dress|clothes|outfit|put on|change into)\b|oblékni|oblečení/i.test(t) ? OUTFITS.find((o) => new RegExp(`\\b${o}`, "i").test(t)) : undefined;
  let by: TravelMode | undefined;
  let last = "";
  let had: string | undefined;
  const tasks: Heard["tasks"] = [];
  let wantsCall = false;

  const parts = t.split(/;|, (?:and )?(?:then )?| and then | then | a pak | and (?=(?:go|walk|run|drive|cycle|ride|pick|get|buy|fetch|grab|take|deliver|bring|call|phone|look|see|visit|come|show|meet|be|wait|stay|have|drink|eat)\b)| a (?=(?:jdi|běž|dojdi|jeď|zajdi|vyzvedni|vezmi|kup|dones|doruč|přines|zavolej|podívej|počkej|buď)(?!\p{L}))/iu);
  while (parts.length) {
    let clause = parts.shift()!.trim();
    for (let i = 0; i < 6 && POLITE.test(clause); i++) clause = clause.replace(POLITE, "");
    for (let i = 0; i < 6 && TRAILING.test(clause); i++) clause = clause.replace(TRAILING, "");
    clause = clause.replace(/ (?:as|like) an? \w+$/i, "");
    for (const [re, s] of [[HASTE, "courier"], [LEISURE, "stroll"]] as const)
      if (re.test(clause)) {
        mood = s;
        clause = clause.replace(re, "").trim();
      }
    for (const [re, mode, put] of BY)
      if (re.test(clause)) {
        by = mode;
        clause = clause.replace(re, put).trim();
        break;
      }
    if (!clause || clause === "go" || /^(?:wait|stay|počkej)(?= |$)(?! for me)/i.test(clause)) continue;
    last = clause;
    const before = tasks[tasks.length - 1]?.place ?? "";
    if (CALL.test(clause)) {
      wantsCall = true;
      // Whom to call is never looked up anywhere: he phones the number he was given, or nobody.
      const from = / (?:from|at|when you (?:are|get|arrive) (?:at|to|in|there)|z|ze|až budeš (?:na|v|u)) ?(.*)$/i.exec(clause)?.[1] ?? "";
      const place = SAME.test(from) || !from ? before : bare(from);
      if (place) tasks.push({ verb: "call", place });
      continue;
    }
    for (const [re, verb] of PATTERNS) {
      const m = re.exec(clause);
      if (!m) continue;
      const thing = verb === "pick_up" || verb === "deliver";
      let where = thing ? (m[2] ?? "") : m[1];
      const more = thing && AND_ALSO.exec(where);
      if (more) {
        where = more[1];
        parts.unshift(`${/^(?:pick up|drop off|\S+)/i.exec(clause)![0]} ${more[2]}`);
      }
      const what = thing ? bare(m[1]) : "";
      const sold = verb === "pick_up" && !where ? SOLD_AT.find(([re]) => re.test(what)) : undefined;
      const item = THAT.test(what) ? had : (sold?.[2] ?? IN_ENGLISH[what.toLowerCase()] ?? (what || undefined));
      const place = sold ? sold[1] : BACK.test(where) ? (tasks.length ? HERE : "") : !where || SAME.test(where) ? before : bare(where);
      if (place && !NOWHERE.test(place)) tasks.push({ verb, place, item });
      if (verb === "pick_up") had = item;
      break;
    }
  }
  const how = style ?? mood;
  if (tasks.length) return { say: "", tasks, stop: false, style: how, outfit, by, due };
  if (wantsCall) return say("Tell me where to call from, and put your number in the phone box, not here.");
  if (outfit) return { say: `Changing into my ${outfit} clothes.`, tasks: [], stop: false, outfit, style: how };
  if (by) return { say: me.mission ? { foot: "All right, I will walk.", bike: "All right, I will take the bike.", car: "All right, I will take the car." }[by] : "Gladly. Where to?", tasks: [], stop: false, style: how, by };
  if (how) return { say: how === "stroll" ? "No rush, then." : "All right, I will hurry.", tasks: [], stop: false, style: how };
  if (/^(?:hi|hello|hey|ahoj|dobrý den|čau|good (?:morning|evening|afternoon))\b/i.test(t)) return say("Hello. Where shall I go?");
  return { ...say("I did not understand that. Try: go to Charles Bridge, then deliver a parcel to Prague Castle."), maybe: bare(last.replace(/^(?:to|do|na) /i, "")) || undefined };
}

/** A name as it stands on a map: "the castle?" is "castle". */
const bare = (s: string) => s.replace(/^(?:the|a|an|my|your|some|one) /i, "").replace(/[.!?, ]+$/, "").trim();
