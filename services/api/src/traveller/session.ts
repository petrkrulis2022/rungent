/**
 * The one living Rungent, and everybody who is watching it.
 *
 * It keeps its own clock (20 steps a second), saves what it learns, and tells
 * every viewer the same story. Nothing here decides anything about movement:
 * that is the Traveller's job. This is the plumbing between it and the world.
 */
import { randomUUID } from "node:crypto";
import {
  BUSY,
  calmly,
  describeTask,
  dist2,
  findPlaces,
  groundAt,
  heightOn,
  lineOfSight,
  Memory,
  MOVES,
  outside,
  QUIET,
  snap,
  Traveller,
  type BrainView,
  type CallDetail,
  type CallView,
  type Decision,
  type Hello,
  type Info,
  type ItemKind,
  type LatLng,
  type MemoryView,
  type Message,
  type MissionSpec,
  type MoveId,
  type ObstacleKind,
  type OutfitId,
  type Plan,
  type Question,
  type Role,
  type Scene,
  type Style,
  type TaskSpec,
  type Tick,
  type TravelMode,
  type TravellerEvent,
  type WireSight,
} from "@rundown/rungent-ai/traveller";
import { areaFor, holds, type Area } from "./area.js";
import { Brain, HERE, listenPlainly, type Heard, type SelfReport } from "./brain.js";
import { timeLimit } from "./clock.js";
import { cleanNumber, placeCall, type CallState } from "./phone.js";
import { around, Drawing, piecesOf } from "./scene.js";
import { letGo, loadMemory, logDecisions, saveMemory } from "./store.js";
import { visits } from "./street.js";

const STEP_S = 0.05;
const TICKS_PER_S = 15;
/** Real players further from him than this are nobody else's business. */
const PLAYER_SEEN_M = 45;
const MAX_PLAYERS = 60;
const MAX_WALKERS = 45;
/** The street stays quiet for so long after the last sign of life from a phone that is out there. */
const QUIET_MS = 60_000;
/** So much of the map has to reach beyond somebody who stands in the street, metres: as far as he goes, and the usual margin around that. */
const STREET_M = 340;
/** A promise to phone somebody on arrival is good for one trip that starts within this time. */
const WISH_MS = 2 * 3_600_000;
const [START_LAT, START_LNG] = (process.env.TRAVELLER_START || "50.08745,14.42115").split(",").map(Number);

type Listener = (m: Message) => void;
type LiveEvent = TravellerEvent & { at: number };

const r2 = (v: number) => Math.round(v * 100) / 100;
const r3 = (v: number) => Math.round(v * 1000) / 1000;
/** About ten centimetres: more digits would only be noise. */
const rounded = (p: LatLng): LatLng => ({ lat: Math.round(p.lat * 1e6) / 1e6, lng: Math.round(p.lng * 1e6) / 1e6 });

export class Session {
  private area: Area | null = null;
  private sceneId = "";
  private drawing: Promise<Drawing> | null = null;
  private tr: Traveller | null = null;
  private memory = new Memory();
  private born: MemoryView["born"] = "new";
  private readonly brain = new Brain();
  private readonly listeners = new Set<Listener>();
  private starting: Promise<void> | null = null;
  private retry: ReturnType<typeof setTimeout> | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private lastWall = 0;
  /** where he was a moment ago, when all was well */
  private stood: LatLng | null = null;
  private owed = 0;
  private sinceTick = 0;
  private sinceInfo = 0;
  private sinceSave = 0;
  private lastWatched = Date.now();
  private planVersion = -1;
  private speed = 1;
  /** Somebody watches him through their phone in the real street until then. */
  private quietTill = 0;
  private quiet = false;
  private events: LiveEvent[] = [];
  private openDecisions: Decision[] = [];
  /** Who wants to be phoned on arrival: one call, on one trip. */
  private wish: { phone: string; confirmed: boolean; key: string; at: number; trip: number | null } | null = null;
  private trips = 0;
  /** Calls by the key their owner holds. */
  private readonly calls = new Map<string, CallDetail>();
  private callNo = 0;
  /** Counts everything that sends him somewhere, so a slow download cannot overrule a newer order. */
  private orders = 0;
  private brainSeen = "";
  private nextLookUp = 0;

  // ================================================================ watching

  join(l: Listener): () => void {
    this.listeners.add(l);
    this.lastWatched = Date.now();
    if (this.tr) this.greet(l);
    else {
      l({ type: "notice", text: "Waking up", busy: true });
      this.wake();
    }
    return () => {
      this.listeners.delete(l);
      this.lastWatched = Date.now();
    };
  }

  /** Whoever is watching gets greeted once he is up. If it does not work, try again as long as somebody waits. */
  private wake() {
    this.ensureAwake().catch((e) => {
      this.notice(e instanceof Error ? e.message : String(e));
      if (!this.retry) this.retry = setTimeout(() => ((this.retry = null), this.listeners.size && !this.tr && this.wake()), 20_000);
    });
  }

  private greet(l: Listener) {
    l(this.hello());
    const p = this.plan();
    if (p) l(p);
    l(this.memoryView());
    l(this.info());
    l(this.tick());
  }

  private send(m: Message) {
    for (const l of this.listeners) l(m);
  }

  private notice(text: string, busy = false) {
    this.send({ type: "notice", text, busy });
  }

  /** What there is to draw: one piece of the area he is in, or everything around a spot. */
  async scene(which: { piece: [number, number] } | { at: LatLng; r: number }): Promise<Scene> {
    await this.ensureAwake();
    const area = this.area!;
    if ("at" in which && !holds(area, [which.at], 0)) throw new Error("That spot is not on the loaded map.");
    const d = await (this.drawing ??= calmly(Drawing.of(area, this.sceneId)));
    const s = "at" in which ? around(d, area.world, area.world.map.frame.toLocal(which.at), which.r) : d.piece(...which.piece);
    if (!s) throw new Error("There is nothing to draw there.");
    return s;
  }

  // ================================================================ waking up and moving house

  private ensureAwake(): Promise<void> {
    if (this.tr) return Promise.resolve();
    this.starting ??= (async () => {
      const { memory, born } = await loadMemory();
      this.memory = memory;
      this.born = born;
      const start = { lat: START_LAT, lng: START_LNG };
      const area = await areaFor([start], (t) => this.notice(t, true));
      this.enter(area, start);
      this.lastWall = performance.now();
      this.timer = setInterval(() => this.survive(() => this.beat()), 1000 / 40);
      sayGoodnight(this);
    })().finally(() => (this.starting = null));
    return this.starting;
  }

  /**
   * Put it into an area. Memory, clothes and pockets come along. Either all of it
   * works, or he stays where he was.
   */
  private enter(area: Area, at: LatLng) {
    this.embody(area, at);
    // Never the same twice, so nobody is shown a street that was drawn by an older version.
    this.sceneId = `${[area.box.south, area.box.west, area.box.north, area.box.east].map((v) => v.toFixed(4)).join("_")}_${Date.now().toString(36)}`;
    this.drawing = null;
    for (const l of this.listeners) this.greet(l);
  }

  /** He stands there from now on, with everything he knew and carried before. */
  private embody(area: Area, at: LatLng) {
    const old = this.tr;
    const tr: Traveller = new Traveller(area.world, {
      seed: Math.floor(Math.random() * 1e9),
      memory: this.memory,
      life: this.quiet ? QUIET : BUSY,
      brain: "outside",
      patienceS: 8,
      onQuestion: (q) => void this.consult(tr, q),
    });
    if (!tr.placeAt(at)) throw new Error("There is no street to stand on there.");
    if (old) {
      this.flushDecisions(true);
      tr.items = old.items;
      tr.outfits = old.outfits;
      tr.me.outfit = old.me.outfit;
      tr.me.energy = old.me.energy;
      tr.style = old.style;
    }
    this.area = area;
    this.tr = tr;
    this.stood = at;
    this.planVersion = -1;
    this.parkBeside();
  }

  /** His own car and bike: where he left them if that is near, otherwise at the next kerb. A real street has enough parked cars. */
  private parkBeside() {
    const tr = this.tr!;
    if (this.quiet) return;
    tr.vehicles = tr.vehicles.filter((v) => dist2(v, tr.me) < 500);
    tr.recallVehicles();
    if (!tr.vehicles.some((v) => v.kind === "bike")) tr.bringVehicle("bike");
    // In the middle of a pedestrian zone the car stands a few streets away.
    if (!tr.vehicles.some((v) => v.kind === "car") && !tr.bringVehicle("car")) tr.bringVehicle("car", 320);
  }

  /** The piece of the world with these points, unless he was sent somewhere else while it was loading. */
  private async fetchFor(points: () => LatLng[], marginM?: number, walk?: boolean): Promise<Area> {
    const mine = ++this.orders;
    try {
      for (let i = 0; ; i++) {
        const need = points();
        if (this.area && holds(this.area, need, marginM, walk)) return this.area;
        const area = await areaFor(need, (t) => this.notice(t, true), marginM, walk);
        if (mine !== this.orders) throw new Error("Somebody sent him elsewhere in the meantime.");
        // He walks on while the map loads. Is he still on it?
        if (holds(area, points(), 40) || i === 2) return area;
      }
    } finally {
      if (mine === this.orders) this.notice("");
    }
  }

  private here(): LatLng {
    return this.area!.world.map.frame.toLatLng(this.tr!.me);
  }

  // ================================================================ the clock

  private beat() {
    const tr = this.tr;
    if (!tr) return;
    this.hush();
    const now = performance.now();
    const real = Math.max(0, Math.min(0.25, (now - this.lastWall) / 1000));
    this.lastWall = Math.max(now, this.lastWall);
    // Nobody watching and nothing to do: stand still and leave the processor alone.
    if (!this.listeners.size && !tr.busy && Date.now() - this.lastWatched > 5000) return;
    this.owed = Math.min(1.5, this.owed + real * this.speed);
    while (this.owed >= STEP_S) {
      tr.step(STEP_S);
      this.owed -= STEP_S;
    }
    this.collect();

    this.sinceTick += real;
    if (this.sinceTick >= 1 / TICKS_PER_S - 0.004) {
      this.sinceTick = 0;
      if (this.listeners.size) this.send(this.tick());
    }
    this.sinceInfo += real;
    if (this.sinceInfo > 0.3) {
      this.sinceInfo = 0;
      this.stood = this.here();
      if (this.listeners.size) this.send(this.info());
      const h = JSON.stringify(this.brain.health);
      if (h !== this.brainSeen) {
        this.brainSeen = h;
        this.send({ type: "brain", brain: this.brain.health });
      }
    }
    if (tr.pathVersion !== this.planVersion) {
      this.planVersion = tr.pathVersion;
      this.send(this.plan() ?? { type: "plan", legs: [] });
    }
    this.sinceSave += real;
    if (this.sinceSave > 10) {
      this.sinceSave = 0;
      this.flushDecisions(false);
      void saveMemory(this.memory);
    }
  }

  /** A mistake in the code costs him the thread, not the server its life. */
  private survive(piece: () => void) {
    try {
      piece();
    } catch (e) {
      console.error("[traveller] he lost the thread:", e);
      // If it goes wrong again at once, the log does not drown in it.
      this.lastWall = performance.now() + 2000;
      this.owed = 0;
      this.embody(this.area!, this.stood!);
      if (this.wish?.trip) this.breakPromise("he lost the thread on the way");
      this.notice("He lost the thread and stopped where he is. Send him again.");
    }
  }

  private collect() {
    let learned = false;
    for (const e of this.tr!.drainEvents()) {
      if (e.type === "path") continue;
      const live: LiveEvent = { ...e, at: Date.now() };
      this.events = [...this.events, live].slice(-80);
      this.send({ type: "event", event: live });
      if (e.type === "decision") this.openDecisions.push(e.decision);
      if (e.type === "lesson" || e.type === "arrived") learned = true;
      if (e.type === "arrived") {
        this.flushDecisions(true);
        void saveMemory(this.memory);
      }
      if (e.type === "call" && !this.keepPromise(e.text)) this.notice(`He wants to phone from ${e.place}, but nobody gave him a number for this trip.`);
    }
    const m = this.tr!.mission;
    if (this.wish?.trip === this.trips && m && m.state !== "running" && !this.tr!.busy) {
      if (m.state === "done") this.keepPromise(`I have arrived at ${m.tasks[m.tasks.length - 1].place.name}.`);
      else this.breakPromise("he did not get there");
    }
    if (learned) this.send(this.memoryView());
  }

  /** Decisions are logged once it is known how they turned out. */
  private flushDecisions(all: boolean) {
    const done = this.openDecisions.filter((d) => all || d.outcome || this.tr!.t - d.t > 400);
    if (!done.length) return;
    this.openDecisions = this.openDecisions.filter((d) => !done.includes(d));
    logDecisions(done.map((d) => ({ ...d, at: new Date().toISOString(), mission: this.tr?.mission?.title })));
  }

  /** When time runs fast there is none for thinking: his instinct answers. */
  private async consult(tr: Traveller, q: Question) {
    const a = this.tr === tr && this.speed <= 2 && this.brain.available ? await this.brain.decide(q, this.self()) : null;
    if (this.tr === tr) this.survive(() => tr.answer(q.id, a));
  }

  // ================================================================ what people can do

  /** "Go to Charles Bridge, then deliver a parcel to the castle", or just a chat. */
  async tell(spoken: string): Promise<{ heard: string; unknown: string[] }> {
    await this.ensureAwake();
    const tr = this.tr!;
    const me = this.self();
    // Everybody watching reads what he is told. Numbers and addresses of people do not belong there, nor anywhere else.
    const text = withoutContacts(spoken);
    if (text !== spoken) {
      this.notice("Phone numbers and e-mail addresses are for the phone box only. He has not heard yours.");
      if (text.replace(/[^\p{L}]/gu, "").length < 3) return { heard: "", unknown: [] };
    }
    const names = this.famousPlaces(40).map((p) => p.name);
    const h: Heard = (this.brain.available ? await this.brain.listen(text, me, names) : null) ?? listenPlainly(text, me);
    const limit = timeLimit(text);
    h.due ??= limit ?? undefined;
    if (h.style) tr.style = h.style;
    if (h.stop) this.stop();
    if (h.outfit && !h.tasks.length) tr.changeClothes(h.outfit);
    if (h.by && !h.tasks.length) tr.travelBy(h.by);
    // Just the name of a place, as people say it to a taxi driver.
    if (!h.tasks.length && h.maybe && findPlaces(this.area!.world, h.maybe, 1, tr.me)[0]?.sure) Object.assign(h, { say: "", tasks: [{ verb: "go", place: h.maybe }] });
    const unknown: string[] = [];
    const tasks: TaskSpec[] = [];
    const start = { name: me.street || "where I started", at: this.here() };
    for (const t of h.tasks) {
      // A café after the castle is one near the castle.
      const at = t.place === HERE ? start : await this.locate(t.place, tasks[tasks.length - 1]?.place.at);
      if (!at) unknown.push(t.place);
      else tasks.push({ verb: t.verb, item: t.item, place: at });
    }
    if (unknown.length) tr.say(`I do not know where ${unknown[0]} is.${tasks.length ? " I will do the rest." : ""}`, "You");
    else if (h.say) tr.say(h.say, "You");
    if (tasks.length) await this.go({ title: titleOf(limit?.rest ?? text), goal: tasks.map(describeTask).join(", then "), style: h.style ?? tr.style, outfit: h.outfit, by: h.by, deadlineS: h.due?.s, due: h.due?.says, tasks });
    return { heard: h.say, unknown };
  }

  async go(spec: MissionSpec): Promise<void> {
    await this.ensureAwake();
    if (!spec.tasks.length) throw new Error("There is nothing to do in that mission.");
    const goals = spec.tasks.map((t) => t.place.at);
    const area = await this.fetchFor(() => [this.here(), ...goals], undefined, spec.by === "foot");
    if (area !== this.area) this.enter(area, this.here());
    this.trips++;
    if (this.wish) {
      if (this.wish.trip === null && Date.now() - this.wish.at < WISH_MS) this.wish.trip = this.trips;
      else this.breakPromise("he was sent somewhere else");
    }
    this.tr!.startMission(spec);
  }

  async place(at: LatLng): Promise<void> {
    await this.ensureAwake();
    const area = await this.fetchFor(() => [at]);
    if (area !== this.area) this.enter(area, at);
    else if (this.tr!.placeAt(at)) this.parkBeside();
    else throw new Error("There is no street to stand on there.");
    if (this.wish?.trip) this.breakPromise("the trip was called off");
  }

  stop() {
    this.orders++;
    this.tr?.stop();
    if (this.wish?.trip) this.breakPromise("the trip was called off");
  }

  obstacle(kind: ObstacleKind, aheadM: number): string {
    const o = this.tr?.dropObstacle(kind, aheadM);
    if (!o) throw new Error("He has to be on his way somewhere for that, with some street left ahead.");
    return o.id;
  }

  /** One obstacle, or "all" of them. */
  removeObstacle(id: string) {
    for (const o of [...(this.tr?.obstacles ?? [])]) if (id === "all" || o.id === id) this.tr?.removeObstacle(o.id);
  }

  gift(item: ItemKind, who: string, player?: string) {
    this.tr?.offer(item, this.joined(player), who);
  }

  denounce(who: string, player?: string) {
    this.tr?.denounce(this.joined(player), who);
  }

  /** Somebody who stands in his street, by the id their device goes by. */
  private joined(player?: string): string | null {
    return (player && this.tr?.life.people.find((p) => p.real && p.id === `player-${player}`)?.id) || null;
  }

  clothes(o: OutfitId) {
    this.tr?.changeClothes(o);
  }

  style(s: Style) {
    if (this.tr) this.tr.style = s;
  }

  /** Bring somebody into the street near it. */
  company(role: Role) {
    if ((this.tr?.life.people.filter((p) => !p.real).length ?? 0) >= MAX_WALKERS) throw new Error("There are enough people in the street already.");
    if (!this.tr?.life.spawnNear(role, this.tr.me, role === "hunter" ? 26 : 18)) throw new Error("There is no free spot for them near here.");
  }

  /** Real people and cars pass where somebody watches him through a phone. The made-up ones stay away for as long as that lasts. */
  private hush() {
    const quiet = Date.now() < this.quietTill;
    if (quiet === this.quiet) return;
    this.quiet = quiet;
    const tr = this.tr!;
    tr.life.setCrowd(quiet ? QUIET : BUSY);
    if (!quiet) return this.parkBeside();
    if (tr.me.mode !== "foot") tr.placeAt(this.here());
    tr.vehicles = [];
    this.removeObstacle("all");
    this.speed = 1;
  }

  /** Somebody stands there with their phone: he gets the map around them, and a street without made-up people. */
  async street(at: LatLng): Promise<{ scene: string }> {
    await this.ensureAwake();
    const area = await this.fetchFor(() => [at], STREET_M);
    this.quietTill = Date.now() + QUIET_MS;
    this.hush();
    if (area !== this.area) {
      const [there] = visits(area.world, { x: Infinity, z: Infinity }, area.world.map.frame.toLocal(at), false);
      this.enter(area, there?.put ? area.world.map.frame.toLatLng(there.put) : at);
    }
    return { scene: this.sceneId };
  }

  /** He comes past whoever stands there, or right up to them if they want to meet him. */
  async pass(p: { id: string; at: LatLng; headingDeg?: number; meet: boolean }): Promise<{ bearingDeg: number; metres: number; hidden: boolean }> {
    await this.street(p.at);
    this.player({ id: p.id, name: "Player", role: "public", at: p.at, headingDeg: p.headingDeg });
    const tr = this.tr!;
    const w = this.area!.world;
    const geo = (q: { x: number; z: number }) => rounded(w.map.frame.toLatLng(q));
    const at = outside(w, w.map.frame.toLocal(p.at));
    const all = visits(w, tr.me, at, p.meet, p.headingDeg === undefined ? undefined : (p.headingDeg * Math.PI) / 180);
    // The spot he is put on is the nearest good one, and that may lie in full view again.
    let there = all.find((v) => !v.put || (tr.placeAt(geo(v.put)) && !(v.hidden && lineOfSight(w, at, tr.me))));
    if (!there) {
      there = all[0];
      if (!there?.put || !tr.placeAt(geo(there.put))) throw new Error("There is no street here that he could walk along.");
    }
    const tasks = there.stops.map((s): TaskSpec => ({ verb: "go", place: s ? { name: "round the corner", at: geo(s) } : { name: "you", at: p.at, person: `player-${p.id}` } }));
    await this.go({ title: p.meet ? "Come to you" : "Walk past you", goal: p.meet ? "Go up to somebody with a phone" : "Walk past somebody with a phone", style: tr.style, by: "foot", past: p.at, tasks });
    return { bearingDeg: Math.round((there.bearing * 180) / Math.PI + 360) % 360, metres: there.metres, hidden: there.hidden };
  }

  /** A real person with a phone joins the street it is walking in. `street`: they see him in their camera picture. */
  player(p: { id: string; name: string; role: Role; at: LatLng; headingDeg?: number; street?: boolean }) {
    const w = this.area?.world;
    if (!w || !this.tr) return;
    if (p.street) this.quietTill = Date.now() + QUIET_MS;
    const at = outside(w, w.map.frame.toLocal(p.at));
    const id = `player-${p.id}`;
    const people = this.tr.life.people;
    if (!people.some((q) => q.id === id) && people.filter((q) => q.real).length >= MAX_PLAYERS) throw new Error("This street is full of players already.");
    // On a bridge the ground is the river: stand them on the street they are on.
    const on = snap(w, p.at, "foot", 12);
    this.tr.life.setPlayer({ id, name: p.name, role: p.role, ...at, y: on ? heightOn(w, on.edge, on.t) : groundAt(w, at), heading: p.headingDeg === undefined ? undefined : (p.headingDeg * Math.PI) / 180 });
  }

  /** In a real street time runs as it does for everybody there. */
  setSpeed(x: number) {
    this.speed = this.quiet ? 1 : Math.min(8, Math.max(0, x));
  }

  async forget(keepSkills: boolean) {
    await this.ensureAwake();
    if (keepSkills) this.memory.forgetPlacesAndPeople();
    else {
      this.memory.data = new Memory().data;
      this.born = "new";
    }
    await saveMemory(this.memory);
    this.send(this.memoryView());
  }

  /**
   * Phone this person once, when the trip he is on (or the next one) is over. The
   * key is for them alone: with it they can read how the call went.
   */
  callOnArrival(phone: string, confirmed: boolean): string {
    this.breakPromise("a newer number took its place");
    const key = randomUUID();
    this.wish = { phone: cleanNumber(phone), confirmed, key, at: Date.now(), trip: this.tr?.busy ? this.trips : null };
    return key;
  }

  phoneNow(phone: string, message: string, confirmed: boolean): string {
    const key = randomUUID();
    void this.dial({ phone: cleanNumber(phone), confirmed, key }, message);
    return key;
  }

  /** How a call went, for whoever holds its key. Null while it has not begun. */
  callFor(key: string): CallDetail | null {
    return this.calls.get(key) ?? null;
  }

  private breakPromise(why: string) {
    const w = this.wish;
    this.wish = null;
    if (w) this.report(w.key, `call-${++this.callNo}`, { live: false, status: "called off", over: true, to: "", message: "", why, transcript: [] });
  }

  private keepPromise(text: string): boolean {
    const w = this.wish;
    if (!w || w.trip !== this.trips) return false;
    this.wish = null;
    void this.dial(w, text);
    return true;
  }

  private async dial(to: { phone: string; confirmed: boolean; key: string }, message: string) {
    const id = `call-${++this.callNo}`;
    const me = this.self();
    const task = `You are Rungent, a friendly character walking through the city. Say first that you are an AI assistant calling. Tell the person: "${message}" You are on ${me.street || "the street"} now. Answer short questions about your trip, then say goodbye. Do not ask for any personal information.`;
    try {
      await placeCall({ phone: to.phone, message, task, confirmed: to.confirmed }, (s) => this.report(to.key, id, s));
    } catch (e) {
      this.report(to.key, id, { live: false, status: "refused", over: true, to: "", message, why: e instanceof Error ? e.message : String(e), transcript: [] });
    }
  }

  /** Everybody sees that he is on the phone. What is said, and to whom, only the person he phones. */
  private report(key: string, id: string, s: CallState) {
    const seen: CallView = { type: "call", id, live: s.live, status: s.status, over: s.over };
    this.calls.delete(key);
    this.calls.set(key, { ...seen, to: s.to, message: s.message, why: s.why, transcript: s.transcript });
    for (const old of this.calls.keys()) if (this.calls.size > 50) this.calls.delete(old);
    this.send(seen);
  }

  // ================================================================ places

  /** Well-known places in the loaded area, nearest first, for suggestions. */
  famousPlaces(limit = 12): Array<{ name: string; kind: string; at: LatLng; d: number }> {
    if (!this.area || !this.tr) return [];
    const rank = (k: string) => (/castle|attraction|cathedral|museum/.test(k) ? 0 : /viewpoint|monument|gallery|tower|theatre/.test(k) ? 1 : 2);
    const seen = new Set<string>();
    return this.area.world.map.landmarks
      .filter((l) => l.tags.wikidata || l.tags.wikipedia)
      .map((l) => ({ name: l.tags["name:en"] ?? l.tags.name, kind: l.kind, at: rounded(this.area!.world.map.frame.toLatLng(l)), d: dist2(l, this.tr!.me) }))
      .filter((p) => p.d > 60 && !seen.has(p.name) && seen.add(p.name))
      .sort((a, b) => rank(a.kind) - rank(b.kind) || a.d - b.d)
      .slice(0, limit);
  }

  async search(q: string, nearOnly = false): Promise<Array<{ name: string; kind: string; at: LatLng }>> {
    await this.ensureAwake();
    const local = findPlaces(this.area!.world, q, 6, this.tr!.me);
    if (nearOnly || local[0]?.sure) return local;
    // "Vienna" is a city before it is a hotel round the corner.
    const far = await this.lookUp(q, true);
    return far ? [{ ...far, kind: "address" }, ...local] : local;
  }

  /** Where a place around here is, by its name. Of two with that name it is the one closer to `from`, or to him. */
  async locate(name: string, from?: LatLng): Promise<{ name: string; at: LatLng } | null> {
    await this.ensureAwake();
    const { world } = this.area!;
    const known = findPlaces(world, name, 1, from ? world.map.frame.toLocal(from) : this.tr!.me)[0];
    // "Loreta" is no reason to go to Loretánská, unless nobody knows better.
    const place = known?.sure ? known : ((await this.lookUp(name)) ?? known);
    return place ? { name: place.name, at: place.at } : null;
  }

  /**
   * OpenStreetMap's own address search, only for names that are not on the loaded
   * map, and only for what can be a place: nothing about people leaves this machine.
   */
  private async lookUp(q: string, anywhere = false): Promise<{ name: string; at: LatLng } | null> {
    if (withoutContacts(q) !== q || !/^[\p{L}\p{M}\d\s.,'’/()&-]{2,100}$/u.test(q)) return null;
    const h = this.here();
    // First around the corner, then in the rest of the city.
    for (const d of anywhere ? [0.02] : [0.02, 0.12]) {
      const hit = await this.ask(`limit=1&bounded=${anywhere ? 0 : 1}&viewbox=${h.lng - d * 1.5},${h.lat + d},${h.lng + d * 1.5},${h.lat - d}&q=${encodeURIComponent(q)}`);
      if (hit) return hit;
    }
    return null;
  }

  private async ask(query: string): Promise<{ name: string; at: LatLng } | null> {
    // Their rule is one question a second.
    const wait = this.nextLookUp - Date.now();
    this.nextLookUp = Math.max(Date.now(), this.nextLookUp) + 1100;
    if (wait > 5000) return null;
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    try {
      const res = await fetch(`https://nominatim.openstreetmap.org/search?format=jsonv2&${query}`, { headers: { "User-Agent": "ar-walker/0.1 (research prototype)", "Accept-Language": "en" }, signal: AbortSignal.timeout(8000) });
      const [hit] = (await res.json()) as Array<{ lat: string; lon: string; name?: string; display_name: string }>;
      return hit ? { name: hit.name || hit.display_name.split(",")[0], at: { lat: Number(hit.lat), lng: Number(hit.lon) } } : null;
    } catch {
      return null;
    }
  }

  // ================================================================ messages

  private hello(): Hello {
    const a = this.area!;
    return { type: "hello", origin: a.world.map.frame.origin, box: a.box, scene: this.sceneId, pieces: piecesOf(a), credits: a.credits, groundSource: a.world.groundSource, brain: this.brain.health, events: this.events.slice(-40), decisions: this.tr!.decisions.slice(-12) };
  }

  private tick(): Tick {
    const tr = this.tr!;
    const m = tr.me;
    return {
      type: "tick",
      t: r3(tr.t),
      speed: this.speed,
      me: { x: r3(m.x), y: r3(m.y), z: r3(m.z), h: r3(m.heading), v: r2(m.speed), pose: m.pose, u: r3(m.poseT), gy: r3(m.gazeYaw), gp: r3(m.gazePitch), outfit: m.outfit, mode: m.mode, ...(m.holds ? { holds: m.holds } : {}), ...(m.beside ? { beside: r3(m.beside) } : {}) },
      people: tr.life.people.filter((p) => !p.real || dist2(p, m) < PLAYER_SEEN_M).map((p) => ({ id: p.id, ...(p.real ? { name: "Player", role: "public" as const } : { name: p.name, role: p.role }), x: r2(p.x), y: r2(p.y), z: r2(p.z), h: r2(p.heading), v: r2(p.speed), pose: p.speed > 0.2 ? "walk" : p.pose, seed: p.seed, real: p.real, ...(p.says ? { say: p.says } : {}) })),
      cars: tr.life.cars.map((c) => ({ id: c.id, x: r2(c.x), y: r2(c.y), z: r2(c.z), h: r3(c.heading), v: r2(c.speed), steer: r2(c.steer), braking: c.braking, seed: c.seed })),
      vehicles: tr.vehicles.map((v) => ({ ...v, x: r3(v.x), y: r3(v.y), z: r3(v.z), heading: r3(v.heading), speed: r2(v.speed), steer: r2(v.steer), door: r2(v.door) })),
    };
  }

  private info(): Info {
    const tr = this.tr!;
    const p = tr.progress();
    const due = tr.due();
    // Whom he takes a real player for stays with him, and so does where a hunter is.
    const real = new Set(tr.life.people.filter((q) => q.real).map((q) => q.id));
    return {
      type: "info",
      at: rounded(this.here()),
      altitude: r2(tr.me.y),
      street: tr.streetName(),
      status: tr.status,
      energy: Math.round(tr.me.energy),
      style: tr.style,
      outfit: tr.me.outfit,
      outfits: tr.outfits,
      items: tr.items.map((i) => i.label),
      speech: tr.speech ? { text: tr.speech.text, to: tr.speech.to } : null,
      thinking: tr.question ? { situation: tr.question.situation, options: tr.question.options.map((o) => o.label) } : null,
      mission: tr.mission ? { title: tr.mission.title, goal: tr.mission.goal, state: tr.mission.state, index: tr.mission.index, tasks: tr.mission.tasks.map(describeTask), ...(due ? { due: { ...due, leftS: Math.round(due.leftS) } } : {}) } : null,
      progress: p ? { ...p, doneM: Math.round(p.doneM), totalM: Math.round(p.totalM), etaS: Math.round(p.etaS), elapsedS: Math.round(p.elapsedS), expectedS: Math.round(p.expectedS) } : null,
      sights: tr.perception.sightings.filter((s) => !real.has(s.id) || s.dist < PLAYER_SEEN_M).slice(0, 14).map(
        (s): WireSight => ({ id: s.id, kind: s.kind, label: real.has(s.id) ? "Somebody with a phone" : s.label, x: r2(s.x), y: r2(s.y), z: r2(s.z), dist: r2(s.dist), ...(s.recognition && !real.has(s.id) ? { role: s.recognition.role, sure: r2(s.recognition.confidence), because: s.recognition.because } : {}) })
      ),
      obstacles: tr.obstacles,
    };
  }

  private plan(): Plan | null {
    const legs = this.tr?.legs() ?? [];
    return {
      type: "plan",
      legs: legs.map((l) => ({
        mode: l.mode,
        pts: l.path.path.pts.map((p) => [r2(p.x), r3(p.y), r2(p.z)]),
        stretches: l.path.segments.map((s) => ({ s0: r2(s.s0), s1: r2(s.s1), kind: s.kind, treads: s.treads, name: s.name, bridge: s.bridge })),
      })),
    };
  }

  memoryView(): MemoryView {
    const m = this.memory;
    const d = m.data;
    return {
      type: "memory",
      born: this.born,
      trips: d.totals.trips,
      metres: Math.round(d.totals.metres),
      attempts: d.totals.attempts,
      failures: d.totals.failures,
      lessons: d.lessons.slice(0, 30),
      skills: (Object.keys(MOVES) as MoveId[]).filter((k) => k !== "wade").map((move) => ({ move, label: MOVES[move].label, limit: r2(m.believedLimit(move)), untrained: MOVES[move].assumedLimit, tries: d.skills[move]?.tries ?? 0, wins: d.skills[move]?.wins ?? 0 })),
      pace: Object.entries(d.pace).map(([kind, a]) => ({ kind, ratio: r2(a!.mean), n: a!.n })),
      people: Object.values(d.people).sort((a, b) => b.lastAt - a.lastAt).slice(0, 12).map((p) => ({ label: p.label, role: p.role, trust: r2(p.trust), met: p.met })),
      closed: Object.values(d.places).filter((p) => p.blockedUntil > Date.now()).length,
      history: d.trips.slice(-20).map((t) => ({ to: t.to, expectedS: t.expectedS, actualS: t.actualS, problems: t.problems, at: t.at })),
    };
  }

  private self(): SelfReport {
    const tr = this.tr!;
    return {
      character: tr.style,
      status: tr.status,
      street: tr.streetName(),
      energy: Math.round(tr.me.energy),
      wearing: tr.me.outfit,
      carrying: tr.items.map((i) => i.label),
      mission: tr.mission ? tr.mission.goal : null,
      lessons: this.memory.data.lessons.slice(0, 6).map((l) => l.text),
      sees: tr.perception.sightings.slice(0, 6).map((s) => `${s.label}, ${Math.round(s.dist)} m`),
    };
  }

  get brainHealth(): BrainView {
    return this.brain.health;
  }

  /** For tests and shutdown: nothing learned in the last seconds gets lost. */
  async sleep() {
    if (this.timer) clearInterval(this.timer);
    if (this.retry) clearTimeout(this.retry);
    this.timer = this.retry = null;
    if (this.tr) {
      this.flushDecisions(true);
      await saveMemory(this.memory);
    }
    await letGo();
  }
}

let watching = false;
/** Save on the way out. */
function sayGoodnight(s: Session) {
  if (watching || process.env.VITEST) return;
  watching = true;
  for (const [sig, code] of [["SIGINT", 130], ["SIGTERM", 143]] as const) process.once(sig, () => void s.sleep().finally(() => process.exit(code)));
}

/** Text without phone numbers and e-mail addresses. */
export const withoutContacts = (s: string) => s.replace(/\S{1,64}@\S{1,200}/g, "").replace(/\+?\d[\d ()/.-]{5,30}\d/g, (n) => (n.replace(/\D/g, "").length >= 7 ? "" : n));

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
/** What somebody told him, as a heading: not too long, cut between two words, and without the time, which has a line of its own. */
function titleOf(said: string): string {
  const s = said.replace(/\s+/g, " ").replace(/^[\s,;:.–-]+|[\s,;:–-]+$/g, "");
  return cap(s.length <= 80 ? s : `${s.slice(0, 80).replace(/\s+\S*$/, "")}…`);
}
