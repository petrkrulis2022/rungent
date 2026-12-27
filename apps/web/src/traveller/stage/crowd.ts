/**
 * Everybody else on the street: passers-by, hunters, other agents, players, and
 * the knot of people standing in the way when the server says there is a crowd.
 *
 * Every person has a body and walks with it; the ones far away are only worked
 * out less often.
 */
import * as THREE from "three";
import type { Obstacle, WirePerson } from "@rundown/traveller";
import { buildHuman, seeded, streetLook, type Human } from "./human";
import { GAP, gaitOf, Mover, type BodyState } from "./motion";
import type { Footing } from "./surface";

interface Figure {
  human: Human;
  mover: Mover;
  /** time not yet worked out */
  owed: number;
  placed: boolean;
}

/** Somebody to be drawn: where they are, and how far from him. */
interface Wanted extends Pick<WirePerson, "id" | "seed" | "role" | "name" | "real" | "say"> {
  b: BodyState;
  d: number;
}

/** Somebody standing in a crowd: belongs to the obstacle, not to the server's list. */
interface Stander {
  id: string;
  seed: number;
  x: number;
  z: number;
  h: number;
  /** how far they have stepped aside */
  ax: number;
  az: number;
  talk: boolean;
}

const FAR = 150;
const NEAR = 45;

export class Crowd {
  readonly group = new THREE.Group();
  /** everybody drawn right now, for labels */
  readonly shown: Array<{ id: string; name: string; role: WirePerson["role"]; real: boolean; say?: string; head: THREE.Vector3; dist: number }> = [];
  private readonly figures = new Map<string, Figure>();
  private readonly knots = new Map<string, { o: Obstacle; people: Stander[] }>();
  private readonly surface: Footing;
  private readonly sphere = new THREE.Sphere(new THREE.Vector3(), 1.4);
  private frame = 0;

  constructor(surface: Footing) {
    this.surface = surface;
  }

  private readonly floor = (x: number, z: number, near: number) => this.surface.at(x, z, near);

  update(dt: number, people: readonly WirePerson[], obstacles: readonly Obstacle[], me: { x: number; y: number; z: number; pose: string }, views: readonly THREE.Frustum[]) {
    this.frame++;
    this.shown.length = 0;
    const seen = new Set<string>();
    const wanted: Wanted[] = [];
    for (const p of people) {
      const d = Math.hypot(p.x - me.x, p.z - me.z);
      if (d > FAR) continue;
      // People glance at whoever comes close.
      let gy = 0;
      if (d < 5 && p.pose !== "walk") {
        const a = Math.atan2(me.x - p.x, -(me.z - p.z)) - p.h;
        gy = Math.atan2(Math.sin(a), Math.cos(a));
        gy = Math.abs(gy) < 1.6 ? Math.max(-1, Math.min(1, gy)) : 0;
      }
      wanted.push({ id: p.id, seed: p.seed, role: p.role, name: p.name, real: p.real, say: p.say, d, b: { x: p.x, y: p.y, z: p.z, h: p.h, v: p.v, pose: p.pose, u: 0, gy, gp: 0 } });
    }
    for (const k of this.gather(obstacles)) this.standers(dt, k, me, wanted);

    // Newcomers are built nearest first, two a frame at most: nobody notices, and nothing stutters.
    let built = 0;
    wanted.sort((a, b) => a.d - b.d);
    for (const w of wanted) {
      seen.add(w.id);
      let f = this.figures.get(w.id);
      if (!f) {
        if (built >= 2) continue;
        built++;
        const human = buildHuman(streetLook(w.seed, w.role, 1));
        f = { human, mover: new Mover(human, gaitOf(w.seed)), owed: 0, placed: false };
        this.figures.set(w.id, f);
        this.group.add(human.root);
      }
      const { human, mover } = f;
      this.sphere.center.set(w.b.x, w.b.y + 0.9, w.b.z);
      const visible = w.d < 9 || views.some((v) => v.intersectsSphere(this.sphere));
      human.root.visible = visible;
      human.body.castShadow = w.d < NEAR;
      f.owed += dt;
      if (!visible) continue;
      const fresh = !f.placed || f.owed > GAP;
      if (fresh) {
        mover.place(w.b, this.floor);
        f.placed = true;
        f.owed = 0;
      }
      const every = w.d < NEAR ? 1 : w.d < 90 ? 2 : 4;
      if (fresh || every === 1 || (this.frame + w.seed) % every === 0) {
        mover.update(f.owed, w.b, this.floor);
        f.owed = 0;
      }
      this.shown.push({ id: w.id, name: w.name, role: w.role, real: w.real, say: w.say, head: new THREE.Vector3(human.root.position.x, w.b.y + 1.86 * human.scale, human.root.position.z), dist: w.d });
    }
    for (const [id, f] of this.figures)
      if (!seen.has(id)) {
        this.group.remove(f.human.root);
        f.human.dispose();
        this.figures.delete(id);
      }
  }

  /** People stand in little rings, talking, until together they fill the way. */
  private gather(obstacles: readonly Obstacle[]) {
    const here = new Set<string>();
    for (const o of obstacles) {
      if (o.kind !== "crowd") continue;
      here.add(o.id);
      if (this.knots.has(o.id)) continue;
      const r = seeded([...o.id].reduce((a, c) => a * 31 + c.charCodeAt(0), 7) >>> 0);
      const list: Stander[] = [];
      const c = Math.cos(o.heading);
      const n = Math.sin(o.heading);
      const free = (x: number, z: number, gap: number) => list.every((p) => Math.hypot(p.x - x, p.z - z) > gap);
      for (let tries = 0; tries < 60 && list.length < 15; tries++) {
        const lx = (r() - 0.5) * (o.width - 1.2);
        const lz = (r() - 0.5) * (o.depth - 1.2);
        const x = o.x + c * lx - n * lz;
        const z = o.z + n * lx + c * lz;
        if (!free(x, z, 1.35)) continue;
        const size = 2 + Math.floor(r() * 3);
        const turn = r() * 6.28;
        const talker = Math.floor(r() * size);
        for (let i = 0; i < size; i++) {
          const a = turn + (i / size) * Math.PI * 2;
          const px = x + Math.sin(a) * (0.42 + size * 0.05);
          const pz = z - Math.cos(a) * (0.42 + size * 0.05);
          if (!free(px, pz, 0.5)) continue;
          list.push({ id: `${o.id}-${list.length}`, seed: Math.floor(r() * 1e6), x: px, z: pz, h: a + Math.PI + (r() - 0.5) * 0.4, ax: 0, az: 0, talk: i === talker });
        }
      }
      this.knots.set(o.id, { o, people: list });
    }
    for (const id of [...this.knots.keys()]) if (!here.has(id)) this.knots.delete(id);
    return this.knots.values();
  }

  /** They make room for somebody pushing through, and close up behind. */
  private standers(dt: number, k: { o: Obstacle; people: Stander[] }, me: { x: number; y: number; z: number; pose: string }, out: Wanted[]) {
    const c = Math.cos(k.o.heading);
    const n = Math.sin(k.o.heading);
    for (const p of k.people) {
      const dx = p.x - me.x;
      const dz = p.z - me.z;
      const d = Math.hypot(dx, dz);
      let wx = 0;
      let wz = 0;
      let h = p.h;
      if (d < 1.9) {
        // Sideways, away from his line.
        const across = dx * c + dz * n;
        const side = across >= 0 ? 1 : -1;
        const need = Math.max(0, 0.78 - Math.abs(across)) * Math.min(1, (1.9 - d) / 0.7);
        wx = c * side * need;
        wz = n * side * need;
        const look = Math.atan2(me.x - p.x, -(me.z - p.z));
        h = p.h + Math.atan2(Math.sin(look - p.h), Math.cos(look - p.h)) * 0.35 * Math.min(1, 1.9 - d);
      }
      const e = 1 - Math.exp(-dt / (Math.hypot(wx, wz) > Math.hypot(p.ax, p.az) ? 0.28 : 0.9));
      p.ax += (wx - p.ax) * e;
      p.az += (wz - p.az) * e;
      const x = p.x + p.ax;
      const z = p.z + p.az;
      out.push({ id: p.id, seed: p.seed, role: "public", name: "", real: false, d, b: { x, y: k.o.y, z, h, v: 0, pose: p.talk ? "talk" : "stand", u: 0, gy: 0, gp: 0 } });
    }
  }

  dispose() {
    for (const f of this.figures.values()) f.human.dispose();
    this.figures.clear();
    this.group.clear();
  }
}
