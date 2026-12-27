/**
 * Google's photographed city, drawn by Google's own 3D map, underneath our
 * transparent picture. Both look through the same camera, so he walks in it.
 *
 * Google's ground and the surveyed ground we walk on differ by a few
 * decimetres. While the map is on the screen we ask it, about once a second,
 * how high its ground is where he stands, and lift its camera by the
 * difference. That number lives in this object and nowhere else: heights from
 * Google are never stored, sent, or learned from.
 */
import * as THREE from "three";
import { Frame, type LatLng } from "@rundown/traveller";
import { loadMapsScript } from "../../lib/useGoogleMaps";

interface Position extends LatLng {
  altitude: number;
}
interface Map3D extends HTMLElement {
  cameraPosition: Position | null;
  heading: number | null;
  tilt: number | null;
  roll: number | null;
  fov: number | null;
}
interface MapsGlobal {
  maps?: { importLibrary?(name: string): Promise<{ Map3DElement: new (o: Record<string, unknown>) => Map3D }> };
}

export interface PhotorealOptions {
  host: HTMLElement;
  /** our own picture; the map goes underneath */
  before: Element;
  origin: LatLng;
  /** a second look at the same place takes its ground heights from the first */
  twin?: Photoreal;
  /** where he is now, so that the right pictures come first */
  start: { at: LatLng; altitude: number } | null;
  /** height of the ground he walks on */
  ground(x: number, z: number, near: number): number;
  /** the pictures around him are all there, or still arriving */
  steady(is: boolean): void;
  failed(why: string): void;
}

const DEG = 180 / Math.PI;
const WIDEST = 80;
const REFUSED = "Google Maps does not accept the key on this address.";
/** How long to wait for the first picture, in ms. */
const PATIENCE = 45_000;

export class Photoreal {
  /** Something to look at: until then the caller keeps showing its own town. */
  ready = false;
  /** Google's ground minus ours, around him, right now. */
  shift = 0;
  /**
   * The map refuses to look from inside things. Under an arch it quietly puts
   * its camera on the roof and still says it is where we asked. The answers
   * about the ground give it away: they come from somewhere else entirely.
   */
  lifted = false;

  private readonly o: PhotorealOptions;
  private frame: Frame;
  private readonly map: Map3D;
  private readonly box: HTMLElement;
  private readonly roots: ShadowRoot[];
  private canvas: HTMLCanvasElement | null = null;
  private readonly samples: Array<{ v: number; x: number; z: number; t: number }> = [];
  private want = 0;
  private wait = 1.2;
  /** when we last asked and have not heard back */
  private asked = 0;
  private answered = false;
  private failed = false;
  private odd = 0;
  private oddAt = 0;
  private close = false;
  private rough = false;
  private readonly born = performance.now();
  private at = "";
  private near = { x: 0, y: 0, z: 0 };
  private readonly p = new THREE.Vector3();
  private readonly d = new THREE.Vector3();

  static async open(o: PhotorealOptions): Promise<Photoreal> {
    // Google calls this when it does not accept the key for this address.
    (window as unknown as { gm_authFailure?: () => void }).gm_authFailure = () => o.failed(REFUSED);
    await loadMapsScript();
    const maps = (window as unknown as { google?: MapsGlobal }).google?.maps;
    if (!maps?.importLibrary) throw new Error("This version of Google Maps has no 3D map.");
    // The map keeps its canvas in a closed shadow tree. We remember that tree while it is made, to be able to ask for ground heights.
    const roots: ShadowRoot[] = [];
    const own = Element.prototype.attachShadow;
    Element.prototype.attachShadow = function (init) {
      const root = own.call(this, init);
      if (this.localName.startsWith("gmp-")) roots.push(root);
      return root;
    };
    try {
      const { Map3DElement } = await maps.importLibrary("maps3d");
      const box = document.createElement("div");
      box.className = "tr-google";
      const map = new Map3DElement({ mode: "SATELLITE", defaultUIHidden: true, center: { ...(o.start?.at ?? o.origin), altitude: o.start?.altitude ?? 0 }, range: o.start ? 60 : 900, tilt: 70 });
      box.append(map);
      o.host.insertBefore(box, o.before);
      await new Promise((r) => setTimeout(r, 0));
      return new Photoreal(o, map, box, roots);
    } finally {
      Element.prototype.attachShadow = own;
    }
  }

  private constructor(o: PhotorealOptions, map: Map3D, box: HTMLElement, roots: ShadowRoot[]) {
    this.o = o;
    this.map = map;
    this.box = box;
    this.roots = roots;
    this.frame = new Frame(o.origin);
    map.addEventListener("gmp-steadychange", (e) => {
      const is = (e as Event & { isSteady?: boolean }).isSteady ?? true;
      // It also calls itself steady before the first picture has come.
      if (is && (this.answered || performance.now() - this.born > 12_000)) this.show();
      o.steady(is);
    });
    map.addEventListener("gmp-error", () => o.failed("Google's 3D map could not start."));
    map.addEventListener("gmp-click", (e) => this.heard((e as Event & { position?: Position | null }).position ?? null));
  }

  /** He has moved to another part of the world. */
  rebase(origin: LatLng) {
    this.frame = new Frame(origin);
    this.samples.length = 0;
    this.lifted = false;
    this.odd = 0;
  }

  /** Where on the page it lies, if not everywhere. */
  place(x: number, y: number, w: number, h: number) {
    const at = `${Math.round(x)}px ${Math.round(y)}px ${Math.round(w)}px ${Math.round(h)}px`;
    if (at === this.at) return;
    this.at = at;
    const [left, top, width, height] = at.split(" ");
    Object.assign(this.box.style, { inset: "auto", left, top, width, height });
  }

  /** Look through this camera. Call it for every picture. */
  sync(cam: THREE.PerspectiveCamera, me: { x: number; y: number; z: number }, dt: number) {
    const { map } = this;
    this.near = me;
    const { twin } = this.o;
    this.shift = twin ? twin.shift : this.shift + (this.want - this.shift) * (1 - Math.exp(-dt / 0.5));
    cam.getWorldDirection(this.d);
    const at = this.frame.toLatLng(cam.position);
    map.cameraPosition = { lat: at.lat, lng: at.lng, altitude: cam.position.y + this.shift };
    map.heading = (Math.atan2(this.d.x, -this.d.z) * DEG + 360) % 360;
    map.tilt = Math.acos(Math.max(-1, Math.min(1, -this.d.y))) * DEG;
    map.roll = 0;
    map.fov = Math.min(WIDEST, cam.fov);

    // The second map only has to say once that its pictures are there.
    if (twin && this.ready) return;
    if (!this.ready && !this.failed) {
      // A refused key is written on the map itself and reported nowhere.
      const refused = this.roots.some((r) => r.querySelector("gmp-internal-map-3d-error-text"));
      if (refused || performance.now() - this.born > PATIENCE) {
        this.failed = true;
        return this.o.failed(refused ? REFUSED : "Google's 3D map does not answer.");
      }
    }
    this.wait -= dt;
    const now = performance.now();
    if (this.lifted && now - this.oddAt > 8000) this.lifted = false;
    if (this.wait <= 0 && now - this.asked > 3000) {
      this.rough = this.uneven(me);
      this.wait = this.samples.length < 4 || this.odd || this.rough ? 0.25 : 0.8;
      this.close = cam.position.distanceTo(this.p.set(me.x, me.y, me.z)) < 12;
      this.ask(cam, me);
    }
  }

  private show() {
    if (this.ready) return;
    this.ready = true;
    this.o.steady(true);
  }

  /** Point at the ground by his feet, or a few steps ahead when we look out of his head, and ask how high it is there. */
  private ask(cam: THREE.PerspectiveCamera, me: { x: number; y: number; z: number }) {
    const target = this.canvas ?? this.find();
    if (!target) return;
    const near = Math.hypot(cam.position.x - me.x, cam.position.z - me.z) < 1;
    const l = Math.hypot(this.d.x, this.d.z) || 1;
    const k = near ? 3.2 + Math.random() * 3 : 0;
    const r = near ? 0 : this.rough ? 0.4 : 0.8;
    const x = me.x + (this.d.x / l) * k + (Math.random() - 0.5) * r;
    const z = me.z + (this.d.z / l) * k + (Math.random() - 0.5) * r;
    // Where its ground is higher than ours, his feet are hidden behind it: aim at the height it had a moment ago.
    const last = this.samples.at(-1);
    const higher = last && performance.now() - last.t < 5000 ? last.v - this.shift : 0;
    this.p.set(x, this.o.ground(x, z, me.y) + higher, z).project(cam);
    if (this.p.z > 1 || Math.abs(this.p.x) > 0.94 || Math.abs(this.p.y) > 0.94) return;
    this.asked = performance.now();
    const b = target.getBoundingClientRect();
    const px = b.left + ((this.p.x + 1) / 2) * b.width;
    const py = b.top + ((1 - this.p.y) / 2) * b.height;
    const base = { bubbles: true, cancelable: true, view: window, clientX: px, clientY: py, screenX: px, screenY: py, button: 0, detail: 1 };
    const finger = { ...base, pointerId: 1, pointerType: "mouse", isPrimary: true };
    target.dispatchEvent(new PointerEvent("pointerdown", { ...finger, buttons: 1 }));
    target.dispatchEvent(new MouseEvent("mousedown", { ...base, buttons: 1 }));
    target.dispatchEvent(new PointerEvent("pointerup", finger));
    target.dispatchEvent(new MouseEvent("mouseup", base));
    target.dispatchEvent(new MouseEvent("click", base));
  }

  /** Steps, a ramp, a bank: is the street around here anything but flat? */
  private uneven(me: { x: number; y: number; z: number }) {
    let low = Infinity;
    let high = -Infinity;
    for (let i = 0; i < 8; i++) {
      const a = (i * Math.PI) / 4;
      const y = this.o.ground(me.x + Math.sin(a) * 4, me.z + Math.cos(a) * 4, me.y);
      low = Math.min(low, y);
      high = Math.max(high, y);
    }
    return high - low > 0.7;
  }

  private heard(p: Position | null) {
    this.asked = 0;
    if (!p) return;
    const { x, z } = this.frame.toLocal(p);
    const { near } = this;
    const v = p.altitude - this.o.ground(x, z, near.y);
    if (Math.hypot(x - near.x, z - near.z) > 18 || Math.abs(v) > 9) {
      // From high above, a roof in between is nothing special.
      if (!this.close) return;
      this.oddAt = performance.now();
      if (++this.odd > 1) this.lifted = true;
      return;
    }
    this.odd = 0;
    this.lifted = false;
    this.answered = true;
    const t = performance.now();
    this.samples.push({ v, x, z, t });
    // Its ground gets finer while the pictures arrive, so old answers do not count for long.
    while (this.samples.length > 7 || t - this.samples[0].t > 15000) this.samples.shift();
    const within = (r: number) => this.samples.filter((s) => Math.hypot(s.x - near.x, s.z - near.z) < r).map((s) => s.v);
    // Its steps and ramps are blurred, so there only the ground right under him counts.
    const under = this.rough ? within(2.5).slice(-3) : [];
    if (under.length > 1) this.want = under.sort((a, b) => a - b)[under.length - 2];
    else {
      // Parked cars and bushes stick up from the ground, nothing sticks down: so rather the lower middle.
      const here = within(25).sort((a, b) => a - b);
      this.want = here[Math.floor((here.length - 1) * 0.4)];
    }
    if (Math.abs(v) < 1.6 || t - this.born > 20000) this.show();
  }

  /** The largest canvas inside the map. */
  private find(): HTMLCanvasElement | null {
    let best: HTMLCanvasElement | null = null;
    for (const r of this.roots) for (const c of r.querySelectorAll("canvas")) if (!best || c.clientWidth * c.clientHeight > best.clientWidth * best.clientHeight) best = c;
    this.canvas = best && best.clientWidth > 50 ? best : null;
    return this.canvas;
  }

  dispose() {
    this.box.remove();
  }
}
