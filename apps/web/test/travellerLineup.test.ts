/** Lining up from the first touch to the last: a small street, a phone in it, and somebody who pulls the lines. */
import { beforeAll, describe, expect, it, vi } from "vitest";
import * as THREE from "three";
import { inTheOpen, type Scene } from "@rundown/traveller";
import { inSight, type Corner } from "../src/traveller/ar/corners";
import { LineUp, type Advice } from "../src/traveller/ar/lineup";
import type { Overlay } from "../src/traveller/ar/overlay";
import { facing, pictureOn, project, RAD, ROUGHLY, SETTLED, solve, turnOf, USUAL_LENS, type Fix, type Pin } from "../src/traveller/ar/pose";
import { Houses } from "../src/traveller/stage/houses";
import { Surface } from "../src/traveller/stage/surface";

const house = (x0: number, z0: number, x1: number, z1: number, h: number) => ({ o: [x0, z0, x1, z0, x1, z1, x0, z1], y: 0, min: 0, h, roof: "gabled", rh: 3 });
/** A street from west to east with two side streets. Some of the fronts stand back a little. */
const scene = {
  id: "x",
  origin: { lat: 50, lng: 14 },
  ground: { minX: -80, minZ: -80, step: 160, cols: 2, rows: 2, base: 0, data: btoa("\0".repeat(8)) },
  buildings: [
    house(-52, -17, -30, -5, 15),
    house(-30, -18, -12, -6.5, 18),
    house(-6, -17, 8, -5, 14),
    house(8, -19, 20, -7, 17),
    house(26, -17, 46, -5, 15),
    house(-46, 5, -20, 17, 16),
    house(-20, 6.4, -4, 18, 19),
    house(-4, 5, 14, 17, 15),
    house(20, 5.5, 42, 17, 18),
    house(-9, -48, 24, -40, 16),
  ],
  ways: [],
  squares: [],
  decks: [],
  water: [],
  green: [],
  walls: [],
  trees: [],
  props: [],
  labels: [],
} as unknown as Scene;

const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
const seeded = (seed: number) => () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
const bell = (r: () => number) => Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(2 * Math.PI * r());

const houses = new Houses(scene);
const surface = new Surface(scene);
const sight = (...a: Parameters<Houses["sight"]>) => houses.sight(...a);
const outlines = scene.buildings.map(({ o }) => ({ outer: [0, 2, 4, 6].map((i) => ({ x: o[i], z: o[i + 1] })), holes: [] }));
const open = <T extends { x: number; z: number }>(at: T) => inTheOpen(at, outlines);
type Hear = (e: object) => void;

/** The phone: what `Overlay` tells the line-up about the picture, without a camera and a graphics card. */
class Phone {
  readonly town = { scene, surface, houses, open, stand: () => 0, sees: (a: THREE.Vector3, b: THREE.Vector3) => sight(a.x, a.y, a.z, b.x, b.y, b.z) > 0.98 };
  readonly picture = pictureOn(390, 844, 720, 1280);
  readonly held = new THREE.Quaternion();
  readonly truth: Fix;
  readonly lines: LineUp;
  readonly said: Advice[] = [];
  fix: Fix | null = null;
  frozen = false;
  private readonly hear: Record<string, Hear> = {};
  private clock = 0;

  constructor(truth: Partial<Fix> = {}) {
    this.truth = { x: 0, z: 0, high: 1.5, yaw: 0, tilt: 0, lens: USUAL_LENS, ...truth };
    const pen = new Proxy({}, { get: () => () => {}, set: () => true });
    const canvas = { getContext: () => pen, addEventListener: (what: string, f: Hear) => (this.hear[what] = f), getBoundingClientRect: () => ({ left: 0, top: 0 }), setPointerCapture: () => {}, remove: () => {}, width: 0, height: 0 };
    vi.stubGlobal("document", { createElement: () => canvas });
    this.lines = new LineUp({ appendChild: () => {} } as unknown as HTMLElement, this as unknown as Overlay);
    this.lines.changed = (a) => this.said.push(a);
    this.lines.on = true;
  }

  eye = () => this.fix && new THREE.Vector3(this.fix.x, this.fix.high, this.fix.z);
  place = (at: { x: number; y: number; z: number }) => this.fix && project(this.fix, this.held, 0, at, this.picture);
  edge = (a: THREE.Vector3, b: THREE.Vector3) => {
    const [p, q] = [this.place(a), this.place(b)];
    return p && q && [p, q];
  };
  get bearing() {
    return facing(turnOf(this.fix!, this.held)).bearing;
  }

  /** The hand turns the phone: this is where it really looks on the map. */
  look(bearing: number, up = 0) {
    this.held.setFromEuler(new THREE.Euler(up, -bearing - this.truth.yaw, 0, "YXZ"));
    this.lines.think();
  }
  /** Which way a corner really is. */
  way = (c: { x: number; z: number }) => Math.atan2(c.x - this.truth.x, this.truth.z - c.z);
  /** Where in the picture it really is, `t` of the way up its line. */
  shows = (c: Corner, t: number) => project(this.truth, this.held, 0, { x: c.x, y: c.y + (c.top - c.y) * t, z: c.z }, this.picture);

  touch(what: "down" | "move" | "up", x: number, y: number, ms = 20) {
    this.clock += ms;
    this.hear[`pointer${what}`]({ pointerId: 1, clientX: x, clientY: y, timeStamp: this.clock });
    if (what === "move") this.lines.think();
  }
  drag(x0: number, y0: number, x1: number, y1: number) {
    this.touch("down", x0, y0, 400);
    for (let k = 1; k <= 5; k++) this.touch("move", x0 + ((x1 - x0) * k) / 5, y0 + ((y1 - y0) * k) / 5, 80);
    this.touch("up", x1, y1);
  }

  /** The line that blinks. */
  get asked() {
    return (this.lines as unknown as { best: Corner | null }).best;
  }
  /** Can that corner be found by somebody who sees its line in the middle of the picture? */
  get findable() {
    const c = this.asked!;
    return inSight([c], { x: this.truth.x, y: 1.5, z: this.truth.z }, sight).length > 0 && Math.abs(wrap(this.drawn(c) - this.way(c))) < 25 * RAD;
  }
  /** Where the line of a corner is drawn: this way they have to look to see it. */
  drawn = (c: Corner) => Math.atan2(c.x - this.fix!.x, this.fix!.z - c.z) + this.fix!.yaw - this.truth.yaw;
  /** They take the line of `c` and pull it onto the real corner `to`, some pixels beside it. Both have to be in the picture. */
  pull(c = this.asked!, to = c, beside = 0) {
    this.look(this.way(to) + wrap(this.drawn(c) - this.way(to)) / 2);
    const [foot, top] = this.edge(c as never, { x: c.x, y: c.top, z: c.z } as never)!;
    const t = 0.35;
    const [x, y] = [foot.x + (top.x - foot.x) * t, foot.y + (top.y - foot.y) * t];
    this.drag(x, y, x + this.shows(to, t)!.x - this.place({ x: c.x, y: c.y + (c.top - c.y) * t, z: c.z })!.x + beside, y);
  }
  /** How far beside his place he would be, 12 m away, all round. */
  get beside() {
    let sum = 0;
    for (let i = 0; i < 16; i++) {
      const a = (i / 16) * 2 * Math.PI;
      const at = { x: this.truth.x + 12 * Math.sin(a), z: this.truth.z - 12 * Math.cos(a) };
      sum += (12 * wrap(this.way(at) + this.truth.yaw - Math.atan2(at.x - this.fix!.x, this.fix!.z - at.z) - this.fix!.yaw)) ** 2;
    }
    return Math.sqrt(sum / 16);
  }
}

beforeAll(() => void vi.stubGlobal("devicePixelRatio", 2));

describe("lining up with a finger", () => {
  /** Believed to stand somewhere else, but the drawing has been pushed so that it fits roughly. */
  const begun = (off: [number, number], truth: Partial<Fix> = {}) => {
    const p = new Phone({ yaw: 0.6, lens: USUAL_LENS * 1.03, ...truth });
    p.lines.begin({ x: p.truth.x + off[0], z: p.truth.z + off[1], high: 1.5, yaw: p.truth.yaw + 0.04, tilt: 0, lens: USUAL_LENS }, ROUGHLY);
    return p;
  };

  it("asks for one corner after the other until he will stand in his place", () => {
    const r = seeded(11);
    const all: number[] = [];
    for (let n = 0; n < 24; n++) {
      const p = begun([bell(r) * 1.5, bell(r) * 1.5], { x: -25 + 45 * r(), z: -2 + 4 * r() });
      let pulls = 0;
      while (!p.lines.advice.enough && p.asked && pulls < 9) {
        if (!p.findable) p.lines.skip();
        else p.pull(undefined, undefined, bell(r) * 2);
        pulls++;
      }
      expect(p.lines.advice, `place ${n}`).toMatchObject({ enough: true, wrong: false, pulling: false });
      expect(p.frozen).toBe(false);
      all.push(p.beside);
    }
    all.sort((a, b) => a - b);
    expect(all[12]).toBeLessThan(0.2);
    expect(all[23]).toBeLessThan(0.6);
  });

  it("asks for what can be found", () => {
    const r = seeded(5);
    let [asked, lost] = [0, 0];
    for (let n = 0; n < 60; n++) {
      const p = begun([bell(r) * 2.5, bell(r) * 2.5], { x: -25 + 45 * r(), z: -3 + 6 * r() });
      for (let k = 0; k < 3 && p.asked; k++) {
        asked++;
        if (p.findable) p.pull();
        else {
          lost++;
          p.lines.skip();
        }
      }
    }
    expect(asked).toBeGreaterThan(170);
    // Without a look from the places around it would be one in twelve.
    expect(lost / asked).toBeLessThan(0.07);
  });

  /** Everything it still asks for when nobody finds anything any more. */
  const rest = (p: Phone) => {
    const out: Corner[] = [];
    while (p.asked && out.length < 100) {
      out.push(p.asked);
      p.lines.skip();
    }
    return out;
  };

  it("asks for another corner when that one cannot be found, until nothing is left", () => {
    const p = begun([1, 0.5]);
    const first = p.asked!;
    const all = rest(p);
    expect(all.length).toBeGreaterThan(8);
    expect(new Set(all).size, "none of them twice").toBe(all.length);
    expect(p.lines.advice.next).toBe(null);
    // Back from the map, on the same spot: everything counts again.
    p.lines.begin({ ...p.fix! }, ROUGHLY);
    expect(p.asked).toBe(first);
  });

  it("comes back to a corner that was not found once its line lies somewhere else", () => {
    const r = seeded(3);
    let [again, still] = [0, 0];
    for (let n = 0; n < 12; n++) {
      const p = begun([bell(r) * 3, bell(r) * 2], { x: -20 + 36 * r(), z: 0 });
      // The first two are pulled, then nobody finds any of the others.
      if (p.findable) p.pull();
      const was = new Map(rest(p).map((c) => [c, p.drawn(c)]));
      // One more, that somebody finds after all, and the drawing moves.
      const c = [...was.keys()].find((c) => inSight([c], { x: p.truth.x, y: 1.5, z: p.truth.z }, sight).length && Math.abs(wrap(p.drawn(c) - p.way(c))) < 25 * RAD);
      if (!c) continue;
      p.pull(c);
      const now = new Set<Corner>();
      const moved = new Map([...was].map(([c, a]) => [c, Math.abs(wrap(p.drawn(c) - a)) / RAD]));
      for (const c of rest(p)) now.add(c);
      const { visible } = p.lines as unknown as { visible: Corner[] };
      for (const [o, by] of moved) {
        if (o === c || !visible.includes(o)) continue;
        if (by > 5.5) expect(now.has(o), `moved by ${by.toFixed(1)} degrees`).toBe(true), again++;
        if (by < 4.5) expect(now.has(o), `moved by ${by.toFixed(1)} degrees`).toBe(false), still++;
      }
    }
    expect(again).toBeGreaterThan(5);
    expect(still).toBeGreaterThan(5);
  });

  it("puts nobody into the wall they lean on", () => {
    const r = seeded(8);
    let [inside, places] = [0, 0];
    for (let n = 0; n < 30; n++) {
      // With their back to a house, 35 cm from it, and a finger that is not very exact.
      const p = begun([bell(r) * 1.5, bell(r) * 1.5], { x: -2 + 9 * r(), z: -4.65 });
      for (let k = 0; k < 9 && !p.lines.advice.enough && p.asked; k++) {
        if (p.findable) p.pull(undefined, undefined, bell(r) * 9);
        else p.lines.skip();
      }
      if (!p.lines.advice.enough) continue;
      places++;
      const { before, pins } = p.lines as unknown as { before: Fix; pins: Pin[] };
      const plain = solve(before, ROUGHLY, pins, () => 0);
      if (houses.sight(plain.x, 1.5, plain.z, p.truth.x, 1.5, 0) < 0.98) inside++;
      expect(p.fix!.z, `place ${n}`).toBeGreaterThan(-4.75);
      // He is seen all along the street.
      for (const x of [-14, -7, 0, 7, 14]) expect(sight(p.fix!.x, 1.5, p.fix!.z, p.truth.x + x, 1.4, 1), `place ${n}, ${x} m`).toBe(1);
      expect(p.beside).toBeLessThan(1.2);
    }
    expect(places).toBeGreaterThan(20);
    expect(inside, "some of them really came out inside").toBeGreaterThan(1);
  });

  it("does not ask for a push where there is no house", () => {
    const p = new Phone({ x: 300, z: 300 });
    p.lines.begin({ ...p.truth }, ROUGHLY, true);
    expect(p.lines.advice).toMatchObject({ rough: false, next: null, enough: false });
  });

  it("pushes the whole drawing first, and says which way to turn after that", () => {
    const p = new Phone({ yaw: -0.5 });
    p.lines.begin({ x: 1, z: 0, high: 1.5, yaw: -0.5 + 34 * RAD, tilt: 0, lens: USUAL_LENS }, ROUGHLY, true);
    expect(p.lines.advice.rough).toBe(true);
    p.look(80 * RAD);
    // The finger takes hold of a point of the drawing, and that point stays under it.
    const at = { x: 40, y: 1.5, z: -5 };
    const from = p.place(at)!;
    p.drag(from.x, from.y, 200, 430);
    expect(p.place(at)!.x).toBeCloseTo(200, 0);
    expect(p.lines.advice).toMatchObject({ rough: true, pulled: 0 });
    p.lines.closer();
    expect(p.lines.advice.rough).toBe(false);
    const c = p.asked!;
    const line = Math.atan2(c.x - p.fix!.x, p.fix!.z - c.z) - p.bearing;
    p.lines.think();
    expect(p.lines.advice.next).toBe(Math.abs(wrap(line)) < 14 * RAD ? "here" : wrap(line) < 0 ? "left" : "right");
    p.look(p.way(c) - 50 * RAD);
    expect(p.lines.advice.next).toBe("right");
    p.look(p.way(c) + 50 * RAD);
    expect(p.lines.advice.next).toBe("left");
  });

  it("does not take a tap for an answer, and keeps the picture still only while a line is held", () => {
    const p = begun([1.5, -1]);
    p.look(p.way(p.asked!));
    const c = p.asked!;
    const [foot, top] = p.edge(c as never, { x: c.x, y: c.top, z: c.z } as never)!;
    const [x, y] = [(foot.x + top.x) / 2, (foot.y + top.y) / 2];
    const was = { ...p.fix! };
    p.touch("down", x, y);
    expect(p.frozen).toBe(true);
    expect(p.lines.advice.pulling).toBe(true);
    p.touch("up", x + 1, y, 60);
    expect(p.frozen).toBe(false);
    expect(p.fix).toEqual(was);
    expect(p.lines.advice).toMatchObject({ pulled: 0, pulling: false });
    // Held for a while without moving: it sits there already.
    p.touch("down", x, y);
    p.touch("up", x, y, 600);
    expect(p.lines.advice.pulled).toBe(1);
    p.lines.undo();
    expect(p.lines.advice.pulled).toBe(0);
  });

  const inside = (p: Phone) => p.lines as unknown as { visible: Corner[]; pins: Array<{ corner: Corner }>; right: Array<{ corner: Corner }> };
  const pulled = (p: Phone) => inside(p).pins.map((o) => o.corner);
  const counted = (p: Phone) => inside(p).right.map((o) => o.corner);
  /** A line that is still free and stands alone, and another corner 5 to 17 degrees beside it. */
  const mixUp = (p: Phone) => {
    const { visible } = inside(p);
    const seen = visible.filter((c) => inSight([c], { x: p.truth.x, y: 1.5, z: p.truth.z }, sight).length);
    const apart = (a: Corner, b: Corner) => Math.abs(wrap(p.way(a) - p.way(b)));
    const alone = seen.filter((c) => !pulled(p).includes(c) && visible.every((o) => o === c || apart(o, c) > 6 * RAD));
    return alone.flatMap((c) => seen.map((o) => [c, o] as const)).find(([c, o]) => Math.abs(apart(c, o) - 11 * RAD) < 6 * RAD)!;
  };
  it("leaves a line on the wrong corner out, and still shows it", () => {
    const p = begun([0.8, -0.6]);
    p.pull();
    p.pull();
    p.pull();
    p.pull();
    const good = p.beside;
    const [c, other] = mixUp(p);
    p.pull(c, other);
    expect(pulled(p)).toHaveLength(5);
    expect(counted(p)).not.toContain(c);
    expect(p.lines.advice).toMatchObject({ pulled: 5, wrong: true, unsure: false });
    expect(p.beside).toBeCloseTo(good, 3);
    // Pulled to its own corner after all, it counts.
    p.pull(c);
    expect(counted(p)).toContain(c);
    expect(p.lines.advice).toMatchObject({ pulled: 5, wrong: false });
    p.lines.undo();
    expect(pulled(p), "the last one goes first").not.toContain(c);
  });

  it("finds out that the very first line was wrong, and blames nobody before it knows", () => {
    const r = seeded(21);
    let [places, stuck, doubted, blamed, fooled] = [0, 0, 0, 0, 0];
    for (let n = 0; n < 40; n++) {
      const p = begun([bell(r) * 1.5, bell(r) * 1.5], { x: -22 + 40 * r(), z: -2 + 4 * r() });
      const pair = mixUp(p);
      if (!pair) continue;
      p.pull(...pair);
      places++;
      // From here on they do what the page says, to the end: it fits when the next line sits on its corner by itself.
      const fits = () => p.lines.advice.enough && (!p.asked || (p.findable && Math.abs(wrap(p.drawn(p.asked) - p.way(p.asked))) < 1.3 * RAD));
      for (let i = 0; i < 12 && !fits() && p.asked; i++) {
        if (p.findable) p.pull();
        else p.lines.skip();
        const { unsure, wrong } = p.lines.advice;
        if (unsure) doubted++;
        if (unsure) expect(p.lines.advice, "asks for more before it says anything").toMatchObject({ wrong: false, enough: false });
        if (wrong && counted(p).includes(pair[0])) blamed++;
      }
      if (!fits()) stuck++;
      // Mixed up with a corner a step or two beside it: that does no harm.
      else if (p.beside > 0.6) fooled++;
    }
    expect(places).toBeGreaterThan(25);
    expect(doubted).toBeGreaterThan(8);
    expect({ stuck, blamed, fooled }).toEqual({ stuck: 0, blamed: 0, fooled: 0 });
  });

  it("puts north right again with one pull, later on", () => {
    const p = begun([0.8, -0.6]);
    while (!p.lines.advice.enough) p.pull();
    const { x, z } = p.fix!;
    p.lines.on = false;
    p.lines.touchUp = true;
    p.lines.begin(p.fix!, SETTLED);
    // The sensors have crept by three degrees since.
    p.truth.yaw += 3 * RAD;
    expect(p.beside).toBeGreaterThan(0.5);
    p.pull();
    expect(p.beside).toBeLessThan(0.15);
    expect(Math.hypot(p.fix!.x - x, p.fix!.z - z)).toBeLessThan(0.15);
    expect(p.lines.advice.pulled).toBe(0);
  });
});
