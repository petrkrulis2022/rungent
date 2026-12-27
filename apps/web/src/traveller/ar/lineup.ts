/**
 * Lining up: the corners of the houses are drawn over the camera picture, and
 * whoever holds the phone pulls them to where they really are. Every one of them
 * says a little more about where the phone stands and which way it looks. The one
 * that would say most blinks.
 *
 * Between houses a compass can be wrong by more than the picture is wide. Then no
 * line is anywhere near its corner, so first the whole drawing is pushed sideways
 * until it fits roughly.
 */
import { cornersOf, inSight, type Corner } from "./corners";
import type { Overlay } from "./overlay";
import { agreeing, astray, between, differs, doubt, helps, misfit, offBy, RAD, solve, spotOn, type Fix, type Pin, type Trust } from "./pose";

/** More lines than this at once, or closer together, and a finger cannot tell them apart. */
const MOST = 9;
const APART = 36;
/** How far from a line a finger may come down, and how close to its foot to take hold of that instead. */
const REACH = 80;
const FOOT = 30;
/** Between two lines, the one that was asked for is taken unless the other is this much closer. */
const ASKED = 24;
/** Pulled by less than this for a shorter time: a tap, not an answer. */
const TAP_PX = 4;
const TAP_MS = 350;
/** Sure enough when he would be this close to his place in the street, metres. See `offBy`. */
const ENOUGH_M = 0.6;
/** Two answers that show a corner this many standard deviations apart are told apart by it, and more is no better. */
const TELLING = 8;
/** A corner that nobody found is asked for again only when its line has moved this far. */
const MOVED = 5 * RAD;
/** Nobody is thought to stand farther from their spot on the map than this, metres. */
const ASTRAY_M = 3;
/** When it is certain in front of which wall they stand: as one standard deviation, metres. */
const IN_FRONT_M = 0.02;
/** The outlines of houses are drawn this far, and further as long as it is only about the direction. */
const NEAR_M = 45;
const FAR_M = 90;

interface Spot {
  x: number;
  y: number;
}
interface Pulled extends Pin {
  corner: Corner;
}
interface Line {
  corner: Corner;
  foot: Spot;
  top: Spot;
}
interface Pull {
  corner: Corner;
  foot: boolean;
  /** the point of the line that was taken, 0 = foot, 1 = top */
  t: number;
  /** where the finger came down, and where it is now */
  down: Spot;
  now: Spot;
  /** where that point of the line was then */
  from: Spot;
  since: number;
  moved: boolean;
  /** as it was before, in case it was only a tap */
  fix: Fix;
}

export interface Advice {
  /** the whole drawing may still be turned the wrong way */
  rough: boolean;
  /** corners in place so far */
  pulled: number;
  /** enough of them to know where the phone is */
  enough: boolean;
  /** some of them contradict the others and do not count */
  wrong: boolean;
  /** some of them contradict each other, and it is not clear yet which are right */
  unsure: boolean;
  /** where the most useful line is: in the picture, or which way to turn for it */
  next: "here" | "left" | "right" | null;
  pulling: boolean;
}

const COLOUR = { free: "#2fd98a", next: "#ffd24a", done: "#ffffff", wrong: "#ff6b5e" };
const mix = (a: number, b: number, k: number) => a + (b - a) * k;
const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

export class LineUp {
  readonly canvas = document.createElement("canvas");
  /** the lines are there, and can be pulled */
  on = false;
  /** Lined up already: a finger on the picture brings the lines back, and one pull puts north right again. */
  touchUp = false;
  advice: Advice = { rough: false, pulled: 0, enough: false, wrong: false, unsure: false, next: null, pulling: false };
  changed: (a: Advice) => void = () => {};

  private readonly overlay: Overlay;
  private readonly ctx: CanvasRenderingContext2D;
  /** every line that was pulled, also those that do not fit the others */
  private pins: Pulled[] = [];
  private right: readonly Pulled[] = [];
  private unsure = false;
  private before: Fix | null = null;
  private trust: Trust | null = null;
  private corners: Corner[] = [];
  private visible: Corner[] = [];
  private edges: Array<[Corner3, Corner3]> = [];
  private stood = { x: NaN, z: NaN };
  private town: unknown = null;
  private best: Corner | null = null;
  /** corners that could not be found, and which way their lines were then */
  private skipped = new Map<Corner, number>();
  private pull: Pull | null = null;
  private rough = false;
  /** where the finger came down on the drawing as a whole, as an angle, and which way it was turned then */
  private push: { angle: number; yaw: number } | null = null;
  private finger: number | null = null;
  private shown = 0;
  private linger = 0;

  constructor(host: HTMLElement, overlay: Overlay) {
    this.overlay = overlay;
    this.ctx = this.canvas.getContext("2d")!;
    host.appendChild(this.canvas);
    const c = this.canvas;
    const at = (e: PointerEvent): Spot => {
      const r = c.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top };
    };
    c.addEventListener("pointerdown", (e) => {
      if (this.finger !== null || !(this.on || this.touchUp)) return;
      this.finger = e.pointerId;
      c.setPointerCapture(e.pointerId);
      if (this.rough) this.push = overlay.fix && { angle: this.across(at(e)), yaw: overlay.fix.yaw };
      else this.grab(at(e), e.timeStamp);
    });
    c.addEventListener("pointermove", (e) => {
      if (e.pointerId !== this.finger) return;
      if (this.push && this.before) {
        this.before = { ...this.before, yaw: this.push.yaw + this.across(at(e)) - this.push.angle };
        overlay.fix = { ...this.before };
      }
      if (!this.pull) return;
      const p = this.pull;
      p.now = at(e);
      if (Math.hypot(p.now.x - p.down.x, p.now.y - p.down.y) > TAP_PX) p.moved = true;
    });
    const end = (e: PointerEvent, kept: boolean) => {
      if (e.pointerId !== this.finger) return;
      this.finger = null;
      this.push = null;
      this.release(kept, e.timeStamp);
    };
    c.addEventListener("pointerup", (e) => end(e, true));
    c.addEventListener("pointercancel", (e) => end(e, false));
  }

  /** Start from a belief: a spot on the map and a compass, which may be far off, or an earlier line-up. */
  begin(fix: Fix, trust: Trust, rough = false) {
    this.before = fix;
    this.trust = trust;
    this.pins = [];
    this.skipped.clear();
    this.rough = rough;
    this.push = null;
    this.overlay.fix = { ...fix };
    this.settle();
  }

  /** The drawing as a whole fits. Now corner by corner. */
  closer() {
    this.rough = false;
    this.settle();
  }

  /** How far from the middle of the picture this is to the right, as an angle. */
  private across({ x }: Spot) {
    const { picture, fix } = this.overlay;
    return Math.atan((x - picture.w / 2) / (fix!.lens * picture.long));
  }

  /** Takes back the line that was pulled last. */
  undo() {
    this.pins = this.pins.slice(0, -1);
    this.settle();
  }

  /** Whoever holds the phone cannot find that corner: another one, then. */
  skip() {
    if (this.best) this.skipped.set(this.best, this.towards(this.best));
    this.settle();
  }

  /** Touched once more after the line-up: for a moment the lines are there, and one can be pulled. */
  get back() {
    return this.touchUp && this.linger > 0;
  }

  private get stand() {
    const town = this.overlay.town!;
    return (x: number, z: number) => town.stand(x, z);
  }

  // ================================================================ thinking

  /** The most likely way the phone is held. If that puts it inside a wall, it is in front of the wall, and the rest has to fit that. */
  private fit(before: Fix, trust: Trust, pins: readonly Pin[]): Fix {
    const fix = solve(before, trust, pins, this.stand);
    const { x, z } = this.overlay.town!.open(fix);
    return x === fix.x && z === fix.z ? fix : solve({ ...before, x, z }, { ...trust, stand: IN_FRONT_M }, pins, this.stand);
  }

  /** Which way a line is, as the phone counts directions: this does not change while only the map turns under it. */
  private towards(at: Corner) {
    const { x, z, yaw } = this.overlay.fix!;
    return Math.atan2(at.x - x, z - at.z) + yaw;
  }

  /** Half the picture's width, as an angle. */
  private get half() {
    const { picture, fix } = this.overlay;
    return Math.atan(picture.w / 2 / (fix!.lens * picture.long));
  }

  /**
   * They may stand a few steps from where they are thought to be, and from there a
   * house can be in the way. From how many of those places can this corner be seen?
   */
  private around(c: number[][]): (at: Corner) => number {
    const town = this.overlay.town!;
    const eye = this.overlay.eye()!;
    const sight = (...a: Parameters<typeof town.houses.sight>) => town.houses.sight(...a);
    const [dx, dz] = [c[0][0], c[1][1]].map((v) => Math.min(ASTRAY_M, Math.sqrt(v)));
    const views = [[dx, 0], [-dx, 0], [0, dz], [0, -dz]]
      .map(([x, z]) => ({ x: eye.x + x, y: eye.y, z: eye.z + z }))
      .filter((o) => sight(eye.x, eye.y, eye.z, o.x, o.y, o.z) > 0.98)
      .map((o) => new Set(inSight(this.visible, o, sight)));
    return (at) => (1 + views.filter((v) => v.has(at)).length) / (1 + views.length);
  }

  /** What the pulled corners add up to, and which one would help most now. */
  private settle() {
    const { overlay, before, trust, pins } = this;
    if (!before || !trust || !overlay.town) return;
    const [right, ...others] = agreeing(pins, (some) => misfit(this.fit(before, trust, some), before, trust, some, this.stand));
    this.right = right;
    const fix = (overlay.fix = this.fit(before, trust, right));
    // Another group may be as good. That matters only if it puts them somewhere else.
    const rival = others.map((some) => this.fit(before, trust, some)).find((f) => between(f, fix) > ENOUGH_M);
    this.unsure = !!rival;
    this.survey(true);
    // No house around: nothing to push either, and the page says so.
    if (!this.visible.length) this.rough = false;
    const c = doubt(fix, before, trust, right, this.stand);
    const done = new Set(pins.map((p) => p.corner));
    const seen = this.around(c);
    let most = 0;
    this.best = null;
    for (const at of this.visible) {
      const then = this.skipped.get(at);
      if (done.has(at) || (then !== undefined && Math.abs(wrap(this.towards(at) - then)) < MOVED)) continue;
      const tall = (at.top - at.y) / Math.hypot(at.x - fix.x, at.z - fix.z);
      // Small ones far away are hard to see, and so is the seam between two houses.
      const plain = Math.min(1, tall / 0.25) * (at.seam ? 0.6 : 1);
      // And nobody can pull a line to a corner that is outside the picture, or behind a house.
      const there = seen(at) / Math.hypot(1, astray(c, fix, at) / this.half);
      // As long as there are two answers, the best one is a corner that tells them apart.
      const v = (rival ? Math.min(TELLING, differs(fix, rival, at)) : helps(c, fix, at)) * plain * there;
      if (v > most) [most, this.best] = [v, at];
    }
    this.advise(right.length > 0 && !rival && offBy(c) < ENOUGH_M);
  }

  private advise(enough = this.advice.enough) {
    const { overlay, best } = this;
    let next: Advice["next"] = null;
    if (best && overlay.fix) {
      const off = wrap(Math.atan2(best.x - overlay.fix.x, overlay.fix.z - best.z) - overlay.bearing);
      next = Math.abs(off) < this.half * 0.92 ? "here" : off < 0 ? "left" : "right";
    }
    const a: Advice = { rough: this.rough, pulled: this.pins.length, enough, wrong: !this.unsure && this.right.length < this.pins.length, unsure: this.unsure, next, pulling: !!this.pull };
    const was = this.advice;
    if (a.rough === was.rough && a.pulled === was.pulled && a.enough === was.enough && a.wrong === was.wrong && a.unsure === was.unsure && a.next === was.next && a.pulling === was.pulling) return;
    this.advice = a;
    this.changed(a);
  }

  /** Which corners and which walls can be seen from here. */
  private survey(always = false) {
    const { town, fix } = this.overlay;
    const eye = this.overlay.eye();
    if (!town || !fix || !eye) return;
    if (this.town !== town) {
      this.town = town;
      this.corners = cornersOf(town.scene, (x, z) => town.surface.at(x, z, town.surface.ground(x, z)).y);
      this.stood.x = NaN;
    }
    if (!always && Math.hypot(fix.x - this.stood.x, fix.z - this.stood.z) < 0.7) return;
    this.stood = { x: fix.x, z: fix.z };
    this.visible = inSight(this.corners, eye, (...a) => town.houses.sight(...a));
    this.edges = [];
    const reach = this.rough ? FAR_M : NEAR_M;
    for (const b of town.scene.buildings) {
      if (b.min > 1.5 || b.h < 2.5) continue;
      const top = b.y + b.h - Math.min(b.rh || 0, Math.max(0, b.h - 2));
      for (let i = 0; i < b.o.length; i += 2) {
        const [ax, az, bx, bz] = [b.o[i], b.o[i + 1], b.o[(i + 2) % b.o.length], b.o[(i + 3) % b.o.length]];
        const [mx, mz] = [(ax + bx) / 2 - eye.x, (az + bz) / 2 - eye.z];
        if (Math.hypot(mx, mz) > reach || Math.hypot(bx - ax, bz - az) < 1.2) continue;
        const free = [0.12, 0.5, 0.88].filter((t) => {
          const at = { x: mix(ax, bx, t), y: b.y + 2.5, z: mix(az, bz, t) };
          const k = 1 - 0.3 / Math.max(0.5, Math.hypot(at.x - eye.x, at.z - eye.z));
          return town.sees(eye, { x: mix(eye.x, at.x, k), y: at.y, z: mix(eye.z, at.z, k) });
        }).length;
        if (free < 2) continue;
        const ground = (x: number, z: number) => town.surface.at(x, z, town.surface.ground(x, z)).y;
        this.edges.push([{ x: ax, y: ground(ax, az), z: az }, { x: bx, y: ground(bx, bz), z: bz }], [{ x: ax, y: top, z: az }, { x: bx, y: top, z: bz }]);
      }
    }
  }

  // ================================================================ the finger

  /** The lines in the picture, the tallest first, and none on top of another. */
  private lines(): Line[] {
    const { overlay } = this;
    const { w, h } = overlay.picture;
    const done = new Set(this.pins.map((p) => p.corner));
    const all = this.visible
      .map((corner): (Line & { weight: number }) | null => {
        const e = overlay.edge(corner, { x: corner.x, y: corner.top, z: corner.z });
        if (!e) return null;
        const [foot, top] = e;
        if (Math.max(foot.x, top.x) < 4 || Math.min(foot.x, top.x) > w - 4 || foot.y < 0 || top.y > h) return null;
        const first = corner === this.best || corner === this.pull?.corner || done.has(corner);
        return { corner, foot, top, weight: Math.hypot(foot.x - top.x, foot.y - top.y) * (corner.seam ? 0.6 : 1) + (first ? 1e6 : 0) };
      })
      .filter((l) => l !== null)
      .sort((a, b) => b.weight - a.weight);
    const out: Line[] = [];
    for (const l of all) if (out.length < MOST && (l.weight > 1e6 || out.every((o) => Math.abs((o.foot.x + o.top.x - l.foot.x - l.top.x) / 2) > APART))) out.push(l);
    return out;
  }

  private grab(at: Spot, now: number) {
    this.linger = 1.6;
    let best: { l: Line; t: number; d: number } | null = null;
    for (const l of this.lines()) {
      const [dx, dy] = [l.top.x - l.foot.x, l.top.y - l.foot.y];
      const t = Math.min(1, Math.max(0, ((at.x - l.foot.x) * dx + (at.y - l.foot.y) * dy) / (dx * dx + dy * dy || 1)));
      const d = Math.hypot(at.x - l.foot.x - dx * t, at.y - l.foot.y - dy * t);
      const d1 = l.corner === this.best ? d - ASKED : d;
      if (d < REACH && (!best || d1 < best.d)) best = { l, t, d: d1 };
    }
    if (!best || !this.overlay.fix) return;
    const foot = Math.hypot(at.x - best.l.foot.x, at.y - best.l.foot.y) < FOOT;
    const { corner } = best.l;
    const t = foot ? 0 : best.t;
    const from = this.overlay.place({ x: corner.x, y: mix(corner.y, corner.top, t), z: corner.z });
    if (!from) return;
    // From here on the picture stands still, however much the hand shakes.
    this.overlay.frozen = true;
    this.pull = { corner, foot, t, down: at, now: at, from, since: now, moved: false, fix: { ...this.overlay.fix } };
    this.advise();
  }

  private pinned(p: Pull): Pulled {
    const { corner, foot, t, from, down, now } = p;
    return { corner, q: this.overlay.held.clone(), ...spotOn(from.x + now.x - down.x, from.y + now.y - down.y, this.overlay.picture), x: corner.x, y: mix(corner.y, corner.top, t), z: corner.z, foot };
  }

  private release(kept: boolean, now: number) {
    const p = this.pull;
    this.pull = null;
    this.linger = 1.6;
    if (!p) return;
    if (kept && (p.moved || now - p.since > TAP_MS)) {
      this.pins = [...this.pins.filter((o) => o.corner !== p.corner), this.pinned(p)];
      this.settle();
      // Lined up long ago: the sensors have crept since, so older answers no longer count.
      if (this.touchUp) this.begin(this.overlay.fix!, this.trust!);
    } else this.overlay.fix = p.fix;
    this.overlay.frozen = false;
    this.advise();
  }

  // ================================================================ every picture

  /** Before the camera picture is drawn: everything follows the finger. */
  think() {
    const { pull, before, trust } = this;
    if (pull?.moved && before && trust) this.overlay.fix = this.fit(before, trust, [...this.right.filter((o) => o.corner !== pull.corner), this.pinned(pull)]);
    else if (this.on || this.touchUp) this.survey();
    this.advise();
  }

  /** After it: the lines on top. */
  draw(now: number, dt: number) {
    const { ctx, canvas, overlay } = this;
    const { w, h } = overlay.picture;
    const ratio = Math.min(devicePixelRatio || 1, 2);
    if (canvas.width !== Math.round(w * ratio) || canvas.height !== Math.round(h * ratio)) [canvas.width, canvas.height] = [Math.round(w * ratio), Math.round(h * ratio)];
    this.linger = this.finger === null ? Math.max(0, this.linger - dt) : 1.6;
    const want = this.on || (this.touchUp && this.linger > 0) ? 1 : 0;
    this.shown += (want - this.shown) * (1 - Math.exp(-dt / 0.12));
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.clearRect(0, 0, w, h);
    if (this.shown < 0.02 || !overlay.fix || !overlay.town) return;
    const { pull } = this;
    ctx.lineCap = ctx.lineJoin = "round";

    ctx.beginPath();
    for (const [a, b] of this.rough ? [...this.edges, ...this.visible.map((c): [Corner3, Corner3] => [c, { ...c, y: c.top }])] : this.edges) {
      const e = overlay.edge(a, b);
      if (!e) continue;
      ctx.moveTo(e[0].x, e[0].y);
      ctx.lineTo(e[1].x, e[1].y);
    }
    if (this.rough) {
      ctx.globalAlpha = this.shown * 0.4;
      ctx.strokeStyle = "#000000";
      ctx.lineWidth = 5;
      ctx.stroke();
    }
    ctx.globalAlpha = this.shown * (this.rough ? 1 : 0.5);
    ctx.strokeStyle = this.rough ? COLOUR.next : "#ffffff";
    ctx.lineWidth = this.rough ? 2 : 1.25;
    ctx.stroke();
    if (this.rough) return void (ctx.globalAlpha = 1);

    const done = new Set(this.pins.map((p) => p.corner));
    const right = new Set(this.right.map((p) => p.corner));
    for (const l of this.lines().reverse()) {
      const mine = l.corner === pull?.corner;
      const next = !pull && l.corner === this.best;
      const colour = done.has(l.corner) && !mine ? (right.has(l.corner) || this.unsure ? COLOUR.done : COLOUR.wrong) : next || mine ? COLOUR.next : COLOUR.free;
      const beat = next ? 0.5 + 0.5 * Math.sin(now * 5) : 0;
      ctx.globalAlpha = this.shown * (pull && !mine ? 0.35 : 1);
      const [x0, y0, x1, y1] = [l.foot.x, l.foot.y, l.top.x, l.top.y];
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.lineTo(x1, y1);
      ctx.strokeStyle = "rgba(0, 0, 0, 0.45)";
      ctx.lineWidth = 6 + beat * 3;
      ctx.stroke();
      ctx.strokeStyle = colour;
      ctx.lineWidth = 3 + beat * 2;
      ctx.stroke();
      this.knob(x0, y0, 6, colour);
      if (done.has(l.corner) || mine) continue;
      // Something to take hold of, in the part of the line that is on the screen.
      const [low, high] = [Math.min(1, Math.max(0, (h * 0.72 - y0) / (y1 - y0 || -1))), Math.min(1, Math.max(0, (h * 0.24 - y0) / (y1 - y0 || -1)))];
      const t = mix(low, high, 0.42);
      this.handle(mix(x0, x1, t), mix(y0, y1, t), colour, beat);
    }
    if (pull) this.loupe(pull);
    ctx.globalAlpha = 1;
  }

  private knob(x: number, y: number, r: number, colour: string) {
    const { ctx } = this;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, 7);
    ctx.fillStyle = colour;
    ctx.fill();
    ctx.strokeStyle = "rgba(0, 0, 0, 0.55)";
    ctx.lineWidth = 2;
    ctx.stroke();
  }

  /** A round grip with an arrow to each side. */
  private handle(x: number, y: number, colour: string, beat: number) {
    const { ctx } = this;
    this.knob(x, y, 14 + beat * 3, colour);
    ctx.beginPath();
    for (const s of [-1, 1]) {
      ctx.moveTo(x + s * 4, y - 4);
      ctx.lineTo(x + s * 8, y);
      ctx.lineTo(x + s * 4, y + 4);
    }
    ctx.strokeStyle = "rgba(0, 0, 0, 0.8)";
    ctx.stroke();
  }

  /** The finger covers what it points at, so that is shown beside it, three times as big. */
  private loupe(p: Pull) {
    const { ctx, overlay } = this;
    const { w, h } = overlay.picture;
    const at = { x: p.from.x + p.now.x - p.down.x, y: p.from.y + p.now.y - p.down.y };
    const [R, K] = [58, 3];
    // Above the finger if there is room, else below it, or beside it on a phone held sideways: never under the texts and the buttons.
    let x = Math.min(w - R - 10, Math.max(R + 10, p.now.x));
    let y = p.now.y - R - 62;
    if (y < R + 90 && h >= w) y = p.now.y + R + 72;
    else if (y < R + 90) [x, y] = [p.now.x + (p.now.x < w / 2 ? 1 : -1) * (R + 72), Math.min(h - R - 90, Math.max(R + 10, p.now.y))];
    const e = overlay.edge(p.corner, { x: p.corner.x, y: p.corner.top, z: p.corner.z });
    ctx.save();
    ctx.beginPath();
    ctx.arc(x, y, R, 0, 7);
    ctx.fillStyle = "#0b1013";
    ctx.fill();
    ctx.clip();
    const k = overlay.canvas.width / w;
    const r = R / K;
    ctx.drawImage(overlay.canvas, (at.x - r) * k, (at.y - r) * k, 2 * r * k, 2 * r * k, x - R, y - R, 2 * R, 2 * R);
    if (e) {
      const [dx, dy] = [e[1].x - e[0].x, e[1].y - e[0].y];
      const n = Math.hypot(dx, dy) || 1;
      ctx.beginPath();
      ctx.moveTo(x - (dx / n) * R, y - (dy / n) * R);
      ctx.lineTo(x + (dx / n) * R, y + (dy / n) * R);
      ctx.strokeStyle = COLOUR.next;
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }
    ctx.restore();
    ctx.beginPath();
    ctx.arc(x, y, R, 0, 7);
    ctx.strokeStyle = "#ffffff";
    ctx.lineWidth = 2.5;
    ctx.stroke();
    if (p.foot) this.knob(x, y, 3, COLOUR.next);
  }

  dispose() {
    this.canvas.remove();
  }
}

interface Corner3 {
  x: number;
  y: number;
  z: number;
}
