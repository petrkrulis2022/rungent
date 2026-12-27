/**
 * The small map on which somebody shows where they stand. The pin stays in the
 * middle and the map moves underneath, so no finger ever covers the spot.
 */
import type { Scene } from "@rundown/traveller";
import { inRing } from "../stage/surface";

const PAPER = "#e6e4dd";
const STREET = "#ffffff";
const HOUSE = "#c9c0b0";
const HOUSE_EDGE = "#7d7566";
const WATER = "#a5cbdc";
const GREEN = "#cbdfbe";
const INK = "#23292b";
const ME = "#0a7d4b";

/** pixels per metre */
const LEAST = 1.2;
const MOST = 26;
const CARS = new Set(["road", "living", "service"]);

export class SmallMap {
  readonly canvas = document.createElement("canvas");
  /** what lies under the pin, in metres on the map */
  x = 0;
  z = 0;
  scale = 5;
  /** where the satellites think the phone is, and how sure they are */
  guess: { x: number; z: number; metres: number } | null = null;
  /** which way the phone looks, radians clockwise from north */
  bearing: number | null = null;
  moved: () => void = () => {};

  private readonly host: HTMLElement;
  private readonly ctx: CanvasRenderingContext2D;
  private scene: Scene | null = null;
  private readonly held = new Map<number, { x: number; y: number }>();
  private dirty = true;
  private raf = 0;
  private readonly resize = new ResizeObserver(() => (this.dirty = true));

  constructor(host: HTMLElement) {
    this.host = host;
    this.ctx = this.canvas.getContext("2d")!;
    host.appendChild(this.canvas);
    this.resize.observe(host);
    this.listen();
    const loop = () => {
      this.raf = requestAnimationFrame(loop);
      if (this.dirty) this.draw();
    };
    this.raf = requestAnimationFrame(loop);
  }

  show(scene: Scene) {
    this.scene = scene;
    this.dirty = true;
  }

  go(x: number, z: number) {
    [this.x, this.z, this.dirty] = [x, z, true];
  }

  look(bearing: number | null) {
    if (bearing === this.bearing || (bearing !== null && this.bearing !== null && Math.abs(bearing - this.bearing) < 0.01)) return;
    [this.bearing, this.dirty] = [bearing, true];
  }

  /** Nobody stands inside a house and sees the street. */
  get inside(): boolean {
    return !!this.scene?.buildings.some((b) => b.min < 2.5 && inRing(this.x, this.z, b.o) && !b.holes?.some((h) => inRing(this.x, this.z, h)));
  }

  zoom(k: number) {
    this.scale = Math.min(MOST, Math.max(LEAST, this.scale * k));
    this.dirty = true;
  }

  private listen() {
    const c = this.canvas;
    c.addEventListener("pointerdown", (e) => {
      this.held.set(e.pointerId, { x: e.clientX, y: e.clientY });
      c.setPointerCapture(e.pointerId);
    });
    c.addEventListener("pointermove", (e) => {
      const p = this.held.get(e.pointerId);
      if (!p) return;
      const before = this.spread();
      const share = this.held.size;
      this.x -= (e.clientX - p.x) / this.scale / share;
      this.z -= (e.clientY - p.y) / this.scale / share;
      this.held.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (before) this.zoom(this.spread() / before);
      this.dirty = true;
    });
    const up = (e: PointerEvent) => {
      if (!this.held.delete(e.pointerId) || this.held.size) return;
      this.moved();
    };
    c.addEventListener("pointerup", up);
    c.addEventListener("pointercancel", up);
    c.addEventListener(
      "wheel",
      (e) => {
        e.preventDefault();
        this.zoom(Math.exp(-e.deltaY * 0.0015));
      },
      { passive: false },
    );
  }

  /** How far apart two fingers are; nothing with one. */
  private spread(): number {
    const [a, b] = [...this.held.values()];
    return b ? Math.max(20, Math.hypot(a.x - b.x, a.y - b.y)) : 0;
  }

  private draw() {
    this.dirty = false;
    const { ctx, canvas, host, scene, scale } = this;
    const [w, h] = [Math.max(1, host.clientWidth), Math.max(1, host.clientHeight)];
    const ratio = Math.min(devicePixelRatio || 1, 2);
    if (canvas.width !== Math.round(w * ratio) || canvas.height !== Math.round(h * ratio)) [canvas.width, canvas.height] = [Math.round(w * ratio), Math.round(h * ratio)];
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.fillStyle = PAPER;
    ctx.fillRect(0, 0, w, h);
    const X = (x: number) => w / 2 + (x - this.x) * scale;
    const Y = (z: number) => h / 2 + (z - this.z) * scale;
    const [rw, rh] = [w / 2 / scale + 5, h / 2 / scale + 5];
    const near = (o: readonly number[], step = 2) => {
      let [l, r, t, b] = [false, false, false, false];
      for (let i = 0; i < o.length; i += step) {
        const [dx, dz] = [o[i] - this.x, o[i + step - 1] - this.z];
        l ||= dx > -rw;
        r ||= dx < rw;
        t ||= dz > -rh;
        b ||= dz < rh;
      }
      return l && r && t && b;
    };
    const ring = (o: readonly number[]) => {
      for (let i = 0; i < o.length; i += 2) ctx[i ? "lineTo" : "moveTo"](X(o[i]), Y(o[i + 1]));
      ctx.closePath();
    };
    const fill = (list: ReadonlyArray<{ o: number[]; holes?: number[][] }>, colour: string, edge?: string) => {
      ctx.beginPath();
      for (const a of list)
        if (near(a.o)) {
          ring(a.o);
          a.holes?.forEach(ring);
        }
      ctx.fillStyle = colour;
      ctx.fill("evenodd");
      if (!edge) return;
      ctx.strokeStyle = edge;
      ctx.lineWidth = Math.min(1.6, 0.5 + scale * 0.08);
      ctx.stroke();
    };
    if (scene) {
      fill(scene.green, GREEN);
      fill(scene.water, WATER);
      fill(scene.squares, STREET);
      ctx.lineCap = "round";
      ctx.strokeStyle = STREET;
      for (const { k, p, w: wide } of scene.ways) {
        if (!near(p, 3)) continue;
        ctx.lineWidth = Math.max(CARS.has(k) ? 3 : 1.5, wide * scale);
        ctx.setLineDash(k === "steps" ? [2, 3] : []);
        ctx.lineCap = k === "steps" ? "butt" : "round";
        ctx.beginPath();
        ctx.moveTo(X(p[0]), Y(p[2]));
        ctx.lineTo(X(p[3]), Y(p[5]));
        ctx.stroke();
      }
      ctx.setLineDash([]);
      // One by one: where outlines overlap, even-odd would punch a hole.
      for (const b of scene.buildings) if (b.min < 2.5) fill([b], HOUSE, HOUSE_EDGE);
      this.names(scene, X, Y, w, h);
    }
    this.me(w / 2, h / 2, X, Y);
  }

  /** Street names run along their streets, and never over each other. */
  private names(scene: Scene, X: (x: number) => number, Y: (z: number) => number, w: number, h: number) {
    const { ctx } = this;
    ctx.font = "600 13px system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    const taken: Array<{ x: number; y: number }> = [];
    for (const l of scene.labels) {
      const [x, y] = [X(l.x), Y(l.z)];
      if (x < 20 || y < 20 || x > w - 20 || y > h - 20 || Math.hypot(x - w / 2, y - h / 2) < 50) continue;
      if (taken.some((t) => Math.hypot(t.x - x, t.y - y) < 74)) continue;
      let best = 6;
      let a = 0;
      for (const { p } of scene.ways) {
        const d = Math.hypot((p[0] + p[3]) / 2 - l.x, (p[2] + p[5]) / 2 - l.z);
        if (d < best) [best, a] = [d, Math.atan2(p[5] - p[2], p[3] - p[0])];
      }
      if (Math.abs(a) > Math.PI / 2) a += Math.PI; // never upside down
      taken.push({ x, y });
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(a);
      ctx.lineJoin = "round";
      ctx.strokeStyle = "rgba(255, 255, 255, 0.92)";
      ctx.lineWidth = 4;
      ctx.strokeText(l.name, 0, 0);
      ctx.fillStyle = INK;
      ctx.fillText(l.name, 0, 0);
      ctx.restore();
    }
  }

  private me(cx: number, cy: number, X: (x: number) => number, Y: (z: number) => number) {
    const { ctx, guess, bearing, scale } = this;
    if (guess) {
      ctx.beginPath();
      ctx.arc(X(guess.x), Y(guess.z), Math.max(10, guess.metres * scale), 0, 7);
      ctx.fillStyle = "rgba(33, 111, 219, 0.1)";
      ctx.fill();
      ctx.strokeStyle = "rgba(33, 111, 219, 0.55)";
      ctx.lineWidth = 1.5;
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(X(guess.x), Y(guess.z), 5, 0, 7);
      ctx.fillStyle = "#216fdb";
      ctx.fill();
    }
    if (bearing !== null) {
      const a = bearing - Math.PI / 2;
      const g = ctx.createRadialGradient(cx, cy, 8, cx, cy, 78);
      g.addColorStop(0, "rgba(10, 125, 75, 0.5)");
      g.addColorStop(1, "rgba(10, 125, 75, 0)");
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.arc(cx, cy, 78, a - 0.35, a + 0.35);
      ctx.closePath();
      ctx.fillStyle = g;
      ctx.fill();
    }
    ctx.beginPath();
    ctx.arc(cx, cy, 9, 0, 7);
    ctx.fillStyle = ME;
    ctx.fill();
    ctx.strokeStyle = "#ffffff";
    ctx.lineWidth = 3;
    ctx.stroke();
  }

  dispose() {
    cancelAnimationFrame(this.raf);
    this.resize.disconnect();
    this.canvas.remove();
  }
}
