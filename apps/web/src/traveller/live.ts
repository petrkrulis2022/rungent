/**
 * The line to the server: one stream in, small commands out.
 *
 * Movement arrives about 15 times a second and is drawn 60 times a second, so it
 * is played back a moment late and blended between two known states. Everything
 * people read (thoughts, memory, mission) goes into a small store for React.
 */
import { create } from "zustand";
import type { BrainView, CallDetail, CallView, Decision, Hello, Info, LatLng, MemoryView, Message, Pieces, Plan, Scene, Tick, TravellerEvent, WireCar, WireMe, WirePerson, Vehicle } from "@rundown/traveller";

const BASE = `${(import.meta.env.VITE_SCENARIO_API_URL as string | undefined) ?? "/scenario-api"}/traveller`;
const LATE_S = 0.15;

export type LiveEvent = TravellerEvent & { at: number };
export interface KnownPlace {
  name: string;
  kind: string;
  at: { lat: number; lng: number };
  /** metres from him */
  d?: number;
}

interface LiveState {
  connected: boolean;
  hello: Hello | null;
  info: Info | null;
  plan: Plan | null;
  memory: MemoryView | null;
  brain: BrainView | null;
  notice: { text: string; busy: boolean } | null;
  events: LiveEvent[];
  decisions: Decision[];
  call: CallView | null;
  /** what was said, if this visitor asked for the call */
  myCall: CallDetail | null;
  speed: number;
}

export const useLive = create<LiveState>(() => ({ connected: false, hello: null, info: null, plan: null, memory: null, brain: null, notice: null, events: [], decisions: [], call: null, myCall: null, speed: 1 }));

/** A real call that has not ended yet. A rehearsal never rings anybody. */
export const onThePhone = (c: CallView | null) => !!c?.live && !c.over;

export interface Frame {
  t: number;
  me: WireMe;
  people: WirePerson[];
  cars: WireCar[];
  vehicles: Vehicle[];
}

/** The server speaks fifteen times a second. After this long without a word the line is dead, even if the browser has not noticed. */
const SILENT_MS = 6000;

export class Live {
  private source: EventSource | null = null;
  private heard = 0;
  private watch: ReturnType<typeof setInterval> | undefined;
  private ticks: Tick[] = [];
  private play = 0;
  private lastNow = 0;
  /** Opens the calls this visitor asked for; nobody else can read them. */
  private callKey: string | null = null;
  private readonly eventListeners = new Set<(e: LiveEvent) => void>();

  open() {
    this.close();
    const es = new EventSource(`${BASE}/stream`);
    this.source = es;
    this.heard = performance.now();
    this.watch = setInterval(() => {
      if (document.hidden || performance.now() - this.heard < SILENT_MS) return;
      useLive.setState({ connected: false });
      this.open();
    }, 1000);
    es.onopen = () => useLive.setState({ connected: true });
    es.onerror = () => {
      useLive.setState({ connected: false });
      // The browser tries again by itself, but gives up for good when a server that is just starting says no.
      if (es.readyState === EventSource.CLOSED) setTimeout(() => this.source === es && this.open(), 3000);
    };
    es.onmessage = (e) => {
      this.heard = performance.now();
      this.take(JSON.parse(e.data) as Message);
    };
  }

  close() {
    clearInterval(this.watch);
    this.source?.close();
    this.source = null;
    this.ticks = [];
  }

  onEvent(f: (e: LiveEvent) => void): () => void {
    this.eventListeners.add(f);
    return () => this.eventListeners.delete(f);
  }

  private take(m: Message) {
    switch (m.type) {
      case "tick":
        // A restarted server starts its clock again.
        if (this.ticks.length && m.t < this.ticks[this.ticks.length - 1].t - 0.5) this.ticks = [];
        this.ticks.push(m);
        if (this.ticks.length > 60) this.ticks.shift();
        if (useLive.getState().speed !== m.speed) useLive.setState({ speed: m.speed });
        return;
      case "info":
        return useLive.setState({ info: m });
      case "plan":
        return useLive.setState({ plan: m });
      case "memory":
        return useLive.setState({ memory: m });
      case "brain":
        return useLive.setState({ brain: m.brain });
      case "call":
        useLive.setState({ call: m });
        return void this.readCall();
      case "notice":
        return useLive.setState({ notice: m.text ? { text: m.text, busy: m.busy } : null });
      case "hello":
        this.ticks = [];
        return useLive.setState({ hello: m, brain: m.brain, events: m.events, decisions: m.decisions, notice: null });
      case "event": {
        const s = useLive.getState();
        useLive.setState({ events: [...s.events, m.event].slice(-120), ...(m.event.type === "decision" ? { decisions: [...s.decisions, m.event.decision].slice(-40) } : {}) });
        for (const f of this.eventListeners) f(m.event);
      }
    }
  }

  /** Where everybody is right now. `now` in seconds. */
  frame(now: number): Frame | null {
    const n = this.ticks.length;
    if (!n) return null;
    const last = this.ticks[n - 1];
    const dt = Math.min(0.2, Math.max(0, now - this.lastNow));
    this.lastNow = now;
    const goal = last.t - LATE_S * Math.max(0.5, last.speed);
    const off = goal - this.play;
    if (Math.abs(off) > 2.5 * Math.max(1, last.speed)) this.play = goal;
    // After a hiccup time is made up gently: any faster, and people would break into a run.
    else this.play += dt * last.speed * (1 + Math.max(-0.35, Math.min(0.25, off * 1.4)));
    let i = n - 1;
    while (i > 0 && this.ticks[i - 1].t > this.play) i--;
    const b = this.ticks[i];
    const a = this.ticks[Math.max(0, i - 1)];
    const k = b.t > a.t ? Math.min(1, Math.max(0, (this.play - a.t) / (b.t - a.t))) : 1;
    // A jump in place is a jump, not a very fast walk.
    const far = Math.hypot(a.me.x - b.me.x, a.me.z - b.me.z) > 6 * Math.max(1, last.speed);
    return {
      t: this.play,
      me: far ? b.me : blendMe(a.me, b.me, k),
      people: blendAll(a.people, b.people, k),
      cars: blendAll(a.cars, b.cars, k),
      vehicles: b.vehicles.map((v) => {
        const o = a.vehicles.find((x) => x.id === v.id);
        return o ? { ...v, x: mix(o.x, v.x, k), y: mix(o.y, v.y, k), z: mix(o.z, v.z, k), heading: turn(o.heading, v.heading, k), steer: mix(o.steer, v.steer, k), door: mix(o.door, v.door, k), speed: mix(o.speed, v.speed, k) } : v;
      }),
    };
  }

  // ---------------------------------------------------------------- commands

  /** The town he is in, piece by piece, and where he stands in it. */
  async town(over: () => boolean): Promise<{ supply: { pieces: Pieces; piece(i: number, j: number): Promise<Scene> }; origin: LatLng; me: { x: number; z: number } }> {
    // He says where he is right after he has said hello.
    while (!this.ticks.length && !over()) await new Promise((r) => setTimeout(r, 30));
    const hello = useLive.getState().hello;
    if (!hello) throw new Error("The map did not load.");
    const piece = async (i: number, j: number) => {
      const s = await this.scene(`piece=${i},${j}&v=${encodeURIComponent(hello.scene)}`);
      if (s.id !== hello.scene) throw new Error("He has moved on to another town.");
      return s;
    };
    return { supply: { pieces: hello.pieces, piece }, origin: hello.origin, me: this.ticks[this.ticks.length - 1]?.me ?? { x: 0, z: 0 } };
  }

  private async scene(which: string): Promise<Scene> {
    const res = await fetch(`${BASE}/scene?${which}`);
    if (!res.ok) throw new Error(((await res.json().catch(() => null)) as { error?: string } | null)?.error ?? "The map did not load.");
    return res.json();
  }

  /** The houses and streets around somebody who stands there with a phone. If they are far from him, he moves house. */
  async street(at: LatLng, r: number): Promise<Scene> {
    const { problem, said } = await this.post("street", at);
    if (problem) throw new Error(problem);
    const { scene } = said as { scene: string };
    return this.scene(`near=${at.lat.toFixed(6)},${at.lng.toFixed(6)}&r=${r}&v=${encodeURIComponent(scene)}`);
  }

  /** He comes past somebody with a phone, or right up to them. Says from where. */
  async pass(body: { id: string; lat: number; lng: number; headingDeg: number; meet: boolean }): Promise<{ problem: string | null; metres: number }> {
    const { problem, said } = await this.post("pass", body);
    return { problem, metres: (said as { metres?: number } | null)?.metres ?? 0 };
  }

  /** Places on the loaded map. Without a question: the well-known ones nearby. */
  async places(q = ""): Promise<KnownPlace[]> {
    try {
      const res = await fetch(`${BASE}/places${q ? `?near=1&q=${encodeURIComponent(q)}` : ""}`);
      return res.ok ? ((await res.json()) as { places: KnownPlace[] }).places : [];
    } catch {
      return [];
    }
  }

  /** Any place in the world, asked once and on purpose: the loaded map first, then the public address search. */
  async find(q: string): Promise<KnownPlace[]> {
    const res = await fetch(`${BASE}/places?q=${encodeURIComponent(q)}`);
    if (!res.ok) throw new Error("The server is not answering.");
    return ((await res.json()) as { places: KnownPlace[] }).places;
  }

  /** Every command answers with what went wrong in plain words, or null. */
  async send(what: string, body: object = {}): Promise<string | null> {
    return (await this.post(what, body)).problem;
  }

  /** Something said to him. The places he has never heard of come back as well. */
  async tell(text: string): Promise<{ problem: string | null; unknown: string[] }> {
    const { problem, said } = await this.post("tell", { text });
    return { problem, unknown: (said as { unknown?: string[] } | null)?.unknown ?? [] };
  }

  /** Ask him to phone. How it went comes back to this visitor only. `rehearsal` is why nobody would really be phoned. */
  async phone(body: object): Promise<{ problem: string | null; rehearsal?: string }> {
    const { problem, said } = await this.post("call", body);
    if (problem) return { problem };
    const { key, rehearsal } = (said ?? {}) as { key?: string; rehearsal?: string };
    this.callKey = key ?? null;
    useLive.setState({ myCall: null });
    void this.readCall();
    return { problem: null, rehearsal };
  }

  private async readCall() {
    if (!this.callKey) return;
    const res = await fetch(`${BASE}/call?key=${encodeURIComponent(this.callKey)}`).catch(() => null);
    const call = res?.ok ? ((await res.json()) as { call: CallDetail | null }).call : null;
    if (call) useLive.setState({ myCall: call });
  }

  private async post(what: string, body: object): Promise<{ problem: string | null; said: unknown }> {
    try {
      const res = await fetch(`${BASE}/${what}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const said = (await res.json().catch(() => null)) as { error?: string } | null;
      if (res.ok) return { problem: null, said };
      return { problem: said?.error ?? (res.status >= 500 ? "The server is not running." : "That did not work."), said };
    } catch {
      return { problem: "The server is not running.", said: null };
    }
  }
}

const mix = (a: number, b: number, k: number) => a + (b - a) * k;
function turn(a: number, b: number, k: number): number {
  let d = (b - a) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return a + d * k;
}

function blendMe(a: WireMe, b: WireMe, k: number): WireMe {
  const same = a.pose === b.pose && b.u >= a.u;
  return { ...b, x: mix(a.x, b.x, k), y: mix(a.y, b.y, k), z: mix(a.z, b.z, k), h: turn(a.h, b.h, k), v: mix(a.v, b.v, k), u: same ? mix(a.u, b.u, k) : b.u, gy: mix(a.gy, b.gy, k), gp: mix(a.gp, b.gp, k), beside: mix(a.beside ?? 0, b.beside ?? 0, k) };
}

function blendAll<T extends { id: string; x: number; y: number; z: number; h: number; v: number }>(a: T[], b: T[], k: number): T[] {
  const before = new Map(a.map((p) => [p.id, p]));
  return b.map((p) => {
    const o = before.get(p.id);
    if (!o || Math.hypot(o.x - p.x, o.z - p.z) > 8) return p;
    return { ...p, x: mix(o.x, p.x, k), y: mix(o.y, p.y, k), z: mix(o.z, p.z, k), h: turn(o.h, p.h, k), v: mix(o.v, p.v, k) };
  });
}
