/**
 * What the traveller sees, and what it makes of it.
 *
 * Two rules keep this honest. It only perceives what is in its field of view
 * with no house in between. And it never reads anybody's role: it collects cues
 * and holds a belief with a confidence, which can be wrong.
 */
import { angleDelta, clamp, dist2, headingOf, type Vec2, type Vec3 } from "./geo.js";
import type { Person, Role, StreetLife } from "./life.js";
import type { Memory } from "./memory.js";
import { lineOfSight, type World } from "./world.js";

export interface Recognition {
  id: string;
  /** Best guess and how sure it is (0..1). */
  role: Role;
  confidence: number;
  chances: Record<Role, number>;
  /** Plain-language reasons, newest last. */
  because: string[];
  /** Set once a face is familiar from an earlier meeting. */
  known?: { label: string; trust: number };
}

export interface Sighting extends Vec3 {
  id: string;
  kind: "person" | "car" | "obstacle" | "landmark";
  label: string;
  dist: number;
  /** degrees right (+) or left (-) of where it faces */
  bearing: number;
  recognition?: Recognition;
}

interface Suspicion {
  /** log-odds against "ordinary passer-by" */
  hunter: number;
  agent: number;
  because: string[];
  noticed: Set<string>;
  watchedS: number;
  behindS: number;
  lastSeen: number;
  lastDist: number;
}

const FOV_FOCUS = Math.PI * 0.36; // looks at it
const FOV_EDGE = Math.PI * 0.58; // corner of the eye
const SEE_PEOPLE_M = 55;

export class Perception {
  readonly minds = new Map<string, Suspicion>();
  sightings: Sighting[] = [];
  private readonly world: World;
  private readonly memory: Memory;
  private readonly rand: () => number;

  constructor(world: World, memory: Memory, rand: () => number) {
    this.world = world;
    this.memory = memory;
    this.rand = rand;
  }

  canSee(eye: Vec2, gaze: number, p: Vec2, range: number): { dist: number; off: number } | null {
    const dist = dist2(eye, p);
    if (dist > range) return null;
    const off = angleDelta(gaze, headingOf(p.x - eye.x, p.z - eye.z));
    if (Math.abs(off) > FOV_EDGE && dist > 2) return null;
    return lineOfSight(this.world, eye, p) ? { dist, off } : null;
  }

  /** Call a few times a second. `gaze` is where the eyes point, `heading` where the body faces. */
  update(dt: number, eye: Vec3, heading: number, gaze: number, life: StreetLife, extra: Array<Vec3 & { id: string; kind: "obstacle" | "landmark"; label: string; range: number }>) {
    const out: Sighting[] = [];
    const deg = (rad: number) => Math.round((rad * 180) / Math.PI);
    for (const p of life.people) {
      const seen = this.canSee(eye, gaze, p, SEE_PEOPLE_M);
      if (!seen) continue;
      const rec = this.recognise(p, seen, dt, eye, heading, life.t);
      out.push({ id: p.id, kind: "person", label: describe(rec, p), x: p.x, y: p.y, z: p.z, dist: seen.dist, bearing: deg(seen.off), recognition: rec });
    }
    for (const c of life.cars) {
      const seen = this.canSee(eye, gaze, c, 60);
      if (seen) out.push({ id: c.id, kind: "car", label: c.braking ? "Car, braking" : c.speed > 0.5 ? `Car, ${Math.round(c.speed * 3.6)} km/h` : "Car, stopped", x: c.x, y: c.y, z: c.z, dist: seen.dist, bearing: deg(seen.off) });
    }
    for (const e of extra) {
      const seen = this.canSee(eye, gaze, e, e.range);
      if (seen) out.push({ id: e.id, kind: e.kind, label: e.label, x: e.x, y: e.y, z: e.z, dist: seen.dist, bearing: deg(seen.off) });
    }
    out.sort((a, b) => a.dist - b.dist);
    this.sightings = out;
    for (const [id, m] of this.minds) if (life.t - m.lastSeen > 180) this.minds.delete(id);
  }

  private recognise(p: Person, seen: { dist: number; off: number }, dt: number, eye: Vec3, heading: number, t: number): Recognition {
    let m = this.minds.get(p.id);
    if (!m) {
      m = { hunter: -2.4, agent: -3.2, because: [], noticed: new Set(), watchedS: 0, behindS: 0, lastSeen: t, lastDist: seen.dist };
      this.minds.set(p.id, m);
      const known = this.memory.person(p.id);
      if (known && known.met > 0) {
        if (known.role === "hunter") m.hunter += 3.5;
        if (known.role === "agent") m.agent += 5;
        if (known.trust > 0.3) m.hunter -= 2;
        m.because.push(known.trust < -0.3 ? "denounced me before" : known.trust > 0.3 ? "helped me before" : "seen before");
      }
    }
    const mind = m;
    const note = (id: string, text: string, hunter: number, agent = 0) => {
      if (mind.noticed.has(id)) return;
      mind.noticed.add(id);
      mind.hunter += hunter;
      mind.agent += agent;
      mind.because.push(text);
    };
    // Details need a direct look and get clearer up close.
    const focus = Math.abs(seen.off) < FOV_FOCUS ? 1 : 0.25;
    const clarity = focus * clamp(1.25 - seen.dist / 34, 0, 1);
    m.watchedS += dt * focus;
    const chance = (perSecond: number) => this.rand() < 1 - Math.exp(-perSecond * clarity * dt);

    if (p.role === "hunter") {
      if (chance(0.5)) note("scanner", "carries a scanner", 2.7);
      if (p.pose === "scan" && chance(0.8)) note("aims", "is pointing it at me", 1.6);
    }
    if (p.role === "agent" && chance(1.2)) note("signature", "answers with an agent signature", 0, 7);
    if (p.role === "public" && m.watchedS > 2.5 && clarity > 0.4 && chance(0.5)) note("ordinary", "no equipment, not watching me", -1.6);

    const behind = Math.abs(angleDelta(heading, headingOf(p.x - eye.x, p.z - eye.z))) > 2.1;
    if (behind && seen.dist < 40) m.behindS += dt;
    if (m.behindS > 2.5) note("behind", "keeps walking behind me", 1.3);
    const closing = (m.lastDist - seen.dist) / Math.max(dt, 0.05);
    if (closing > 3.2 && seen.dist < 25 && seen.dist > 4) note("rush", "is coming at me fast", 1.1);
    m.lastSeen = t;
    m.lastDist = seen.dist;

    const h = Math.exp(m.hunter);
    const a = Math.exp(m.agent);
    const sum = 1 + h + a;
    const chances = { public: 1 / sum, hunter: h / sum, agent: a / sum };
    const role = (Object.keys(chances) as Role[]).reduce((x, y) => (chances[y] > chances[x] ? y : x));
    const known = this.memory.person(p.id);
    return { id: p.id, role, confidence: chances[role], chances, because: m.because.slice(-4), known: known ? { label: known.label, trust: known.trust } : undefined };
  }

  /** The person it is most worried about right now, if any. */
  threat(): Sighting | null {
    return this.sightings.find((s) => s.recognition && s.recognition.role === "hunter" && s.recognition.confidence > 0.6) ?? null;
  }
}

function describe(r: Recognition, p: Person): string {
  const pct = Math.round(r.confidence * 100);
  if (r.role === "agent") return `${p.name}, another agent (${pct}%)`;
  if (r.role === "hunter") return `Hunter (${pct}%)`;
  if (r.known && r.known.trust > 0.3) return `${r.known.label}, a friend`;
  if (r.chances.hunter > 0.25) return `Not sure: hunter? (${Math.round(r.chances.hunter * 100)}%)`;
  return `Passer-by (${pct}%)`;
}
