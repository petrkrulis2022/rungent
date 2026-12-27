/**
 * Everything on the screen that is not text. Takes the stream from the server
 * and turns it into a street with a person walking through it.
 *
 * The street itself comes in two skins: the open-map town built here, or
 * Google's photographed city underneath with only the living things on top.
 */
import * as THREE from "three";
import { BESIDE_M, carExit, type LatLng, type Plan, type Vehicle, type WireMe } from "@rundown/traveller";
import { onThePhone, useLive, type Live } from "../live";
import { City } from "./city";
import { Contact } from "./contact";
import { Crowd } from "./crowd";
import { buildHuman, outfitLook, type Human } from "./human";
import { Labels } from "./labels";
import { Held } from "./held";
import { GAP, handled, Mover } from "./motion";
import { Photoreal } from "./photoreal";
import { PlanLine } from "./planline";
import { Props } from "./props";
import { Mirror, Splash } from "./water";
import { Rig, type RigWorld, type View } from "./rig";
import { SUN_DIR } from "./sky";
import { Garage } from "./vehicles";

export type { View } from "./rig";

/** The town drawn from the open map, or Google's photographs of the real one. */
export type Skin = "town" | "google";

export interface StageHooks {
  progress(what: string, done: number): void;
  /** which city is on the screen now, whether pictures are still arriving, and why not the one you asked for */
  skin(now: Skin, busy: boolean, why?: string): void;
}

/** Draws nothing, but still throws a shadow: his head while we look out of it. */
const ghost = new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false });
const smooth = (a: number, b: number, v: number) => {
  const t = Math.min(1, Math.max(0, (v - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
/** His car or his bike: the one he is at right now. */
function nearest(kind: Vehicle["kind"], me: WireMe, vehicles: readonly Vehicle[]): Vehicle | null {
  let best: Vehicle | null = null;
  let d = 5;
  for (const v of vehicles) {
    const dist = Math.hypot(v.x - me.x, v.z - me.z);
    if (v.kind === kind && dist < d) [d, best] = [dist, v];
  }
  return best;
}

export class Stage {
  readonly renderer: THREE.WebGLRenderer;
  readonly labels: Labels;
  view: View = "behind";
  /** the small picture in the corner; its place on the page, or null for none */
  inset: HTMLElement | null = null;
  showPlan = true;
  city: City | null = null;
  me: WireMe | null = null;
  mover: Mover | null = null;
  /** average time per picture, for the curious */
  frameMs = 16;

  private readonly host: HTMLElement;
  private readonly live: Live;
  private readonly hooks: StageHooks;
  private readonly scene = new THREE.Scene();
  private readonly actors = new THREE.Group();
  private readonly main = new Rig();
  private readonly small = new Rig();
  private readonly plan = new PlanLine();
  private readonly fog = City.fog();
  private wanted: Skin = "town";
  private origin: LatLng | null = null;
  private google: Photoreal | null = null;
  private googleSmall: Photoreal | null = null;
  private opening = false;
  /** the drawn town is ready to be shown; its first picture takes a while to prepare */
  private lit = false;
  private lighting: Promise<void> | null = null;
  private readonly held = new Held();
  /** Google's photographs have no inside: under an arch the drawn town takes over for a few steps */
  private under = false;
  private underFor = 0;
  /** 0..1, how far the picture has dimmed while the two change places */
  private dim = 0;
  private readonly shutter: HTMLElement;
  /** the drawn town has been through the graphics card once, near this arch */
  private rehearsed = false;
  private photosFailed = false;
  private occluders: THREE.Group | null = null;
  private hidden: THREE.Object3D[] = [];
  /** 0 = he stands in the sun, 1 = a house is in the way of it */
  private shade = 0;
  private readonly daylight = { sun: 0, around: 0 };
  private human: Human | null = null;
  private outfit = "";
  private garage: Garage | null = null;
  private crowd: Crowd | null = null;
  private props: Props | null = null;
  private readonly splash = new Splash();
  /** Reflections in puddles, of the big picture and of the small one. A slow machine goes without. */
  private readonly mirrors = [new Mirror(), new Mirror()] as const;
  private mirrored = true;
  private odd = false;
  private readonly size = new THREE.Vector2();
  private contact: Contact | null = null;
  private planFor: Plan | null = null;
  private lastNow = 0;
  private lastT = 0;
  private raf = 0;
  private gone = false;
  private loads = 0;
  /** The window or the sharpness changed since the last picture. */
  private outgrown = false;
  private slow = 0;
  /** two of Google's maps are too much for this machine */
  private weak = matchMedia("(pointer: coarse)").matches;
  private ratio: number;
  private readonly frusta = [new THREE.Frustum(), new THREE.Frustum()];
  private readonly m = new THREE.Matrix4();
  private readonly at = new THREE.Vector3();
  private readonly resize: ResizeObserver;
  private world: RigWorld | null = null;

  constructor(host: HTMLElement, live: Live, hooks: StageHooks) {
    this.host = host;
    this.live = live;
    this.hooks = hooks;
    const r = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: "high-performance" });
    r.shadowMap.enabled = true;
    r.shadowMap.type = THREE.PCFSoftShadowMap;
    r.shadowMap.autoUpdate = false;
    r.toneMapping = THREE.ACESFilmicToneMapping;
    r.toneMappingExposure = 0.82;
    r.autoClear = false;
    this.ratio = Math.min(window.devicePixelRatio || 1, 1.75);
    r.setPixelRatio(this.ratio);
    r.domElement.className = "tr-canvas";
    host.appendChild(r.domElement);
    this.renderer = r;
    this.shutter = document.createElement("div");
    this.shutter.className = "tr-shutter";
    host.appendChild(this.shutter);
    this.labels = new Labels(host);
    this.scene.fog = this.fog;
    this.scene.add(this.actors);
    this.actors.add(this.plan.group);
    this.resize = new ResizeObserver(() => (this.outgrown = true));
    this.resize.observe(host);
    this.fit();
    this.listen(r.domElement);
  }

  /** Fetch the area and build it. Call again when he moves to another part of the world. */
  async load() {
    const mine = ++this.loads;
    // He may move on to yet another place while this one is being built.
    const over = () => this.gone || mine !== this.loads;
    this.hooks.progress("Fetching the map", 0.03);
    const data = await this.live.scene();
    if (over()) return;
    this.origin = data.origin;
    this.google?.rebase(data.origin);
    this.googleSmall?.rebase(data.origin);
    // Google's pictures can arrive while we build.
    if (this.wanted === "google") void this.setSkin("google");
    const phone = matchMedia("(pointer: coarse)").matches;
    const city = await City.build(data, { detail: phone ? 0.5 : 1, shadowPx: phone ? 2048 : 4096 }, (w, d) => d < 1 && !over() && this.hooks.progress(w, 0.05 + d * 0.8));
    if (over()) return city.dispose();
    this.clear();
    this.lit = false;
    this.city = city;
    this.scene.add(city.group);
    this.scene.environment = city.sky.light(this.renderer);
    this.scene.environmentIntensity = 0.75;
    const { houses, surface } = city;
    this.world = {
      sight: (...a) => houses.sight(...a),
      ground: (x, z, near) => surface.at(x, z, near).y,
      deck: (ax, ay, az, bx, bz) => {
        const y = surface.onDeck(ax, az) ? surface.deck(ax, az, ay, 1) : null;
        if (y === null || Math.abs(y - ay) > 1) return 1;
        const n = 8;
        for (let i = 1; i <= n; i++) if (!surface.onDeck(ax + ((bx - ax) * i) / n, az + ((bz - az) * i) / n)) return (i - 1) / n;
        return 1;
      },
    };
    this.garage = new Garage(city.surface);
    this.crowd = new Crowd(city.surface);
    this.props = new Props(city.surface, (...at) => city.houses.sight(...at));
    this.contact = new Contact(city.surface);
    this.actors.add(this.garage.group, this.crowd.group, this.props.group, this.contact.mesh, this.splash.mesh);
    this.planFor = null;
    if (!this.raf) this.raf = requestAnimationFrame(this.loop);
    if (this.wanted === "google") {
      this.hooks.progress("Waiting for Google's photographs", 0.88);
      const since = performance.now();
      while (!over() && this.wanted === "google" && !this.photosFailed && !this.google?.ready && performance.now() - since < 30_000) await new Promise((r) => setTimeout(r, 120));
    }
    if (!this.google?.ready) await this.light();
    if (over()) return;
    this.hooks.progress("Ready", 1);
    this.hooks.skin(this.google?.ready ? "google" : "town", this.wanted === "google" && !this.google?.ready);
  }

  /** Get the drawn town ready without freezing the page. */
  private async light(quiet = false) {
    if (!quiet && !this.lit && this.city) this.hooks.progress("Switching on the light", 0.94);
    // Several may ask at once, and he may have moved to another town in the meantime.
    while (!this.lit && this.city && !this.gone) await (this.lighting ??= this.warm(this.city).finally(() => (this.lighting = null)));
  }

  /** three has a function for this, but it waits for ever once somebody walks out of the picture while it does. */
  private async warm(city: City) {
    city.ground.update(this.me?.x ?? 0, this.me?.z ?? 0, true);
    this.renderer.compile(this.scene, this.main.cam);
    const since = performance.now();
    const ready = () => (this.renderer.info.programs ?? []).every((p) => (p as unknown as { isReady(): boolean }).isReady());
    while (!this.gone && !ready() && performance.now() - since < 20_000) await new Promise((r) => setTimeout(r, 40));
    if (this.city === city) this.lit = true;
  }

  /**
   * Which of the two cities to draw right now, while Google's is chosen. He
   * steps into the dark of an archway, the picture dims for a blink, and the
   * drawn town carries on until the camera is out on the other side.
   */
  private indoors(dt: number, me: WireMe): boolean {
    const g = this.google;
    const { houses } = this.city!;
    if (!g?.ready || !this.lit || this.view === "drone") {
      this.under = false;
      this.dim = 0;
    } else {
      const him = houses.arch(me.x, me.z);
      const cam = this.main.cam.position;
      this.underFor += dt;
      const want = g.lifted || (this.under ? him < 2 || houses.arch(cam.x, cam.z) < 5.5 || this.underFor < 1.5 : him < 0.8);
      if (want !== this.under) {
        this.dim = Math.min(1, this.dim + dt / 0.2);
        if (this.dim === 1) {
          this.under = want;
          this.underFor = 0;
        }
      } else this.dim = Math.max(0, this.dim - dt / 0.32);
      // The first picture of a town takes the graphics card a moment, so it gets a rehearsal nobody sees.
      if (him > 40) this.rehearsed = false;
      else if (him < 25 && !this.rehearsed) {
        this.rehearsed = true;
        const r = this.renderer;
        r.setScissorTest(true);
        r.setScissor(0, 0, 1, 1);
        r.render(this.scene, this.main.cam);
        r.setScissorTest(false);
      }
    }
    this.shutter.style.opacity = this.dim ? (this.dim * 0.9).toFixed(2) : "0";
    return this.under;
  }

  private clear() {
    if (this.city) {
      this.scene.remove(this.city.group);
      this.city.dispose();
    }
    for (const x of [this.garage, this.crowd, this.props])
      if (x) {
        this.actors.remove(x.group);
        x.dispose();
      }
    if (this.contact) {
      this.actors.remove(this.contact.mesh);
      this.contact.dispose();
    }
    if (this.occluders) {
      this.scene.remove(this.occluders);
      // The walls belong to the town; only the shadow catcher is ours.
      (this.occluders.getObjectByName("shade") as THREE.Mesh | undefined)?.geometry.dispose();
    }
    this.occluders = null;
  }

  /** Which city he walks in. Google's appears once its first pictures are there; until then the drawn one stays. */
  async setSkin(skin: Skin) {
    this.wanted = skin;
    if (skin === "town") {
      if (this.google?.ready) this.hooks.skin("google", true);
      if (this.google && this.city) {
        await this.light();
        if (this.gone || this.wanted !== "town") return;
        this.hooks.progress("Ready", 1);
      }
      this.google?.dispose();
      this.googleSmall?.dispose();
      this.google = this.googleSmall = null;
      if (this.inset) this.inset.dataset.empty = "";
      return this.hooks.skin("town", false);
    }
    if (this.google || this.opening || !this.origin) return;
    this.opening = true;
    this.photosFailed = false;
    this.hooks.skin("town", true);
    try {
      const g = await Photoreal.open(this.around((busy) => this.hooks.skin(this.google?.ready ? "google" : "town", busy)));
      if (this.gone || this.wanted !== "google") g.dispose();
      else this.google = g;
    } catch (e) {
      this.sorry(e instanceof Error ? e.message : "Google's 3D map did not load.");
    } finally {
      this.opening = false;
    }
  }

  private around(busy: (is: boolean) => void) {
    return {
      host: this.host,
      before: this.renderer.domElement,
      origin: this.origin!,
      start: useLive.getState().info,
      ground: (x: number, z: number, near: number) => this.city!.surface.at(x, z, near).y,
      steady: (is: boolean) => busy(!is),
      failed: (why: string) => this.sorry(why),
    };
  }

  private sorry(why: string) {
    if (this.gone) return;
    this.photosFailed = true;
    void this.setSkin("town");
    this.hooks.skin("town", false, why);
  }

  /** The corner picture looks at Google's city too: one map must not sit beside another. */
  private openSmall() {
    if (this.googleSmall || this.opening || !this.google || this.weak) return;
    this.opening = true;
    const twin = this.google;
    Photoreal.open({ ...this.around(() => {}), failed: () => (this.weak = true), twin })
      .then((g) => {
        if (this.gone || this.google !== twin) g.dispose();
        else this.googleSmall = g;
      })
      .catch(() => {})
      .finally(() => (this.opening = false));
  }

  get orbit() {
    return this.main.orbit;
  }
  resetOrbit() {
    this.main.resetOrbit();
  }

  private fit() {
    this.outgrown = false;
    const w = Math.max(1, this.host.clientWidth);
    const h = Math.max(1, this.host.clientHeight);
    this.renderer.setPixelRatio(this.ratio);
    this.renderer.setSize(w, h, false);
    this.main.cam.aspect = w / h;
    this.main.cam.updateProjectionMatrix();
  }

  /** Drag to look round him, wheel or pinch to come closer. */
  private listen(el: HTMLCanvasElement) {
    const held = new Map<number, { x: number; y: number }>();
    let pinch = 0;
    el.addEventListener("pointerdown", (e) => {
      held.set(e.pointerId, { x: e.clientX, y: e.clientY });
      el.setPointerCapture(e.pointerId);
    });
    el.addEventListener("pointermove", (e) => {
      const p = held.get(e.pointerId);
      if (!p) return;
      const o = this.main.orbit;
      if (held.size === 1) {
        o.yaw += ((e.clientX - p.x) / this.host.clientWidth) * (this.view === "eyes" ? -2.2 : 5);
        o.up = Math.max(-0.45, Math.min(1.35, o.up + ((e.clientY - p.y) / this.host.clientHeight) * (this.view === "eyes" ? -1.6 : 2.2)));
      }
      p.x = e.clientX;
      p.y = e.clientY;
      if (held.size === 2) {
        const [a, b] = [...held.values()];
        const d = Math.hypot(a.x - b.x, a.y - b.y);
        if (pinch) this.zoom(pinch / Math.max(20, d));
        pinch = d;
      }
    });
    const up = (e: PointerEvent) => {
      held.delete(e.pointerId);
      pinch = 0;
    };
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
    el.addEventListener("dblclick", () => this.resetOrbit());
    el.addEventListener(
      "wheel",
      (e) => {
        e.preventDefault();
        this.zoom(Math.exp(e.deltaY * 0.0011));
      },
      { passive: false },
    );
  }

  zoom(k: number) {
    const o = this.main.orbit;
    o.zoom = Math.max(0.35, Math.min(this.view === "drone" ? 7 : 4.5, o.zoom * k));
  }

  // ================================================================ every picture

  private readonly loop = (ms: number) => {
    this.raf = requestAnimationFrame(this.loop);
    const now = ms / 1000;
    const dt = Math.min(0.12, Math.max(0.001, now - this.lastNow));
    this.lastNow = now;
    // A new size wipes the canvas, so it has to come right before a picture, never after one.
    if (this.outgrown) this.fit();
    this.step(now, dt);
    this.tune(dt * 1000);
  };

  /** One picture. Separate from the loop so that it can also be driven by hand. */
  step(now: number, dt: number) {
    const { city, world } = this;
    if (!city || !world || this.gone) return;
    const f = this.live.frame(now);
    if (!f) return;
    const { info, plan } = useLive.getState();
    const me = f.me;
    this.me = me;
    // Time on the street runs as fast as the server's clock says.
    const sim = this.lastT ? Math.max(0, f.t - this.lastT) : dt;
    this.lastT = f.t;
    const obstacles = info?.obstacles ?? [];

    this.dress(me);
    const mover = this.mover!;
    const bike = me.mode === "bike" || me.pose === "push_bike" ? nearest("bike", me, f.vehicles) : null;
    /** Pushing it: 1 = he walks on its left, -1 = on its right. Getting off and on is in between. */
    const beside = (me.beside ?? 0) / BESIDE_M;
    this.garage!.update(sim, f.vehicles, f.cars, me, bike && { id: bike.id, pedals: !beside, lean: -0.05 * beside - 0.09 * mover.rest });
    mover.seat = this.seat(me, f.vehicles);
    mover.door = this.door(me, f.vehicles);
    mover.bike = bike && beside ? { ...this.garage!.seat(bike, 1)!, side: beside > 0 ? 1 : -1 } : null;
    mover.calling = onThePhone(useLive.getState().call);
    // The server tells where the bike is. He walks beside it.
    const body = beside ? { ...me, x: me.x - Math.cos(me.h) * me.beside!, z: me.z - Math.sin(me.h) * me.beside! } : me;
    const floor = (x: number, z: number, near: number) => city.surface.at(x, z, near);
    if (sim > GAP) mover.place(body, floor);
    mover.update(sim > GAP ? 0 : sim, body, floor, handled(me, obstacles));
    this.held.update(this.human!, me.pose === "phone" ? "phone" : (me.holds ?? null));
    this.props!.update(obstacles);
    this.splash.update(sim > GAP ? 0 : sim, mover.seat ? [] : mover.soles, obstacles, (x, z) => floor(x, z, me.y).y);
    this.contact!.update(this.human, mover.seat !== null && (mover.seat.kind === "bike" || mover.seat.w > 0.6), f.people, f.cars, f.vehicles, body);

    const other: View = this.view === "eyes" ? "behind" : "eyes";
    this.main.update(this.view, dt, me, mover, world);
    if (this.inset) this.small.update(other, dt, me, mover, world);
    for (const [i, rig] of [this.main, this.small].entries()) {
      rig.cam.updateMatrixWorld();
      this.frusta[i].setFromProjectionMatrix(this.m.multiplyMatrices(rig.cam.projectionMatrix, rig.cam.matrixWorldInverse));
    }
    this.crowd!.update(sim, f.people, obstacles, me, this.inset ? this.frusta : this.frusta.slice(0, 1));

    if (plan !== this.planFor) {
      this.planFor = plan;
      this.plan.set(plan, city.surface);
    }
    city.update(now, me.x, me.y, me.z, this.main.cam.position);
    this.draw(now, dt, me);

    const eye = this.main.cam.position;
    this.labels.update({
      eyes: this.view === "eyes",
      cam: this.main.cam,
      w: this.host.clientWidth,
      h: this.host.clientHeight,
      sights: info?.sights ?? [],
      crowd: this.crowd!,
      sees: (x, y, z) => world.sight(eye.x, eye.y, eye.z, x, y, z) > 0.97,
    });
  }

  private draw(now: number, dt: number, me: WireMe) {
    const r = this.renderer;
    const w = this.host.clientWidth;
    const h = this.host.clientHeight;
    const high = (v: View, d: number) => (v === "drone" ? Math.max(1, d / 16) : 1);
    const line = (v: View) => (!this.showPlan ? 0 : v === "drone" ? 1 : v === "eyes" ? 0.55 : 0.8);
    r.shadowMap.needsUpdate = true;

    r.setScissorTest(false);
    r.setViewport(0, 0, w, h);
    this.plan.update(now, me.x, me.z, high(this.view, this.main.cam.position.distanceTo(new THREE.Vector3(me.x, me.y, me.z))), line(this.view));
    this.google?.sync(this.main.cam, me, dt);
    const google = this.google?.ready ?? false;
    if (!google && !this.lit) return;
    if (google && !this.lit && !this.lighting) void this.light(true);
    const photos = google && !this.indoors(dt, me);
    if (!google) this.shutter.style.opacity = "0";
    if (photos) {
      // The photographs have their own shadows; our figures have to stand in them.
      const blocked = this.city!.houses.sight(me.x, me.y + 1.4, me.z, me.x + SUN_DIR.x * 70, me.y + 1.4 + SUN_DIR.y * 70, me.z + SUN_DIR.z * 70) < 0.97 ? 1 : 0;
      this.shade += (blocked - this.shade) * (1 - Math.exp(-dt / 0.7));
    }
    const part = (v: View, cam: THREE.Camera) => this.city!.plants.part(v === "eyes" ? 0.45 : v === "drone" ? 1 : cam.position.distanceTo(this.at.set(me.x, me.y + 1, me.z)) + 0.3);
    part(this.view, this.main.cam);
    const [big, little] = this.mirrors;
    const pools = this.mirrored && !photos ? this.props!.pools : [];
    big.take(r, this.scene, this.main.cam, this.size.set(w, h).multiplyScalar(this.ratio), pools, [this.plan.group]);
    big.show(() =>
      this.look(this.view, () => {
        this.bare(photos);
        r.clear();
        r.render(this.scene, this.main.cam);
        this.bare(false);
      }),
    );

    if (!this.inset) return;
    const box = this.inset.getBoundingClientRect();
    const at = this.host.getBoundingClientRect();
    if (box.width < 40) return;
    if (google) this.openSmall();
    const other: View = this.view === "eyes" ? "behind" : "eyes";
    const cam = this.small.cam;
    const aspect = box.width / box.height;
    if (Math.abs(cam.aspect - aspect) > 0.01) {
      cam.aspect = aspect;
      cam.updateProjectionMatrix();
    }
    const x = box.left - at.left;
    const y = at.bottom - box.bottom;
    if (google) {
      const g = this.googleSmall;
      g?.place(x, box.top - at.top, box.width, box.height);
      g?.sync(cam, me, dt);
      // From above the photographs stay, so his eyes under an arch have nothing to show.
      const blind = photos && this.city!.houses.arch(cam.position.x, cam.position.z) < 2;
      this.inset.dataset.empty = !photos ? "" : g?.ready && !blind ? "" : this.weak ? "weak" : "1";
      if (photos && (!g?.ready || blind)) return;
    }
    this.plan.update(now, me.x, me.z, 1, line(other) * 0.8);
    part(other, cam);
    // Nobody sees that the reflection in the small picture is one picture old.
    if ((this.odd = !this.odd) || !pools.length) little.take(r, this.scene, cam, this.size.set(box.width, box.height).multiplyScalar(this.ratio), pools, [this.plan.group]);
    little.show(() =>
      this.look(other, () => {
        r.setScissorTest(true);
        r.setScissor(x, y, box.width, box.height);
        r.setViewport(x, y, box.width, box.height);
        this.bare(photos);
        r.clear();
        r.render(this.scene, cam);
        this.bare(false);
        r.setScissorTest(false);
      }),
    );
  }

  /** Looking out of his head, we must not see the inside of it. */
  private look(view: View, draw: () => void) {
    const head = this.human?.head;
    if (view !== "eyes" || !head) return draw();
    const own = head.material;
    head.material = ghost;
    draw();
    head.material = own;
  }

  /** With a photographed city underneath, ours only hides what is behind houses and catches shadows. */
  private bare(on: boolean) {
    const city = this.city!;
    const { sun } = city.sky;
    if (!on) {
      if (this.hidden.length) {
        sun.intensity = this.daylight.sun;
        this.scene.environmentIntensity = this.daylight.around;
      }
      for (const o of this.hidden) o.visible = true;
      this.hidden.length = 0;
      this.scene.fog = this.fog;
      if (this.occluders) this.occluders.visible = false;
      return;
    }
    if (!this.occluders) {
      const g = new THREE.Group();
      const hide = new THREE.MeshBasicMaterial({ colorWrite: false, side: THREE.DoubleSide });
      for (const w of city.houses.walls) {
        const m = new THREE.Mesh(w.geometry, hide);
        m.renderOrder = -10;
        g.add(m);
      }
      const shade = new THREE.ShadowMaterial({ opacity: 0.42, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
      const lit = new THREE.Mesh(new THREE.PlaneGeometry(70, 70, 70, 70).rotateX(-Math.PI / 2), shade);
      lit.receiveShadow = true;
      lit.name = "shade";
      lit.frustumCulled = false;
      g.add(lit);
      this.occluders = g;
      this.scene.add(g);
    }
    this.occluders.visible = true;
    this.daylight.sun = sun.intensity;
    this.daylight.around = this.scene.environmentIntensity;
    sun.intensity *= 1 - 0.86 * this.shade;
    this.scene.environmentIntensity *= 1 - 0.3 * this.shade;
    const lit = this.occluders.getObjectByName("shade") as THREE.Mesh;
    (lit.material as THREE.ShadowMaterial).opacity = 0.4 * (1 - 0.8 * this.shade);
    // Everything but the daylight.
    for (const o of city.group.children)
      if (o.visible && !(o instanceof THREE.Light)) {
        o.visible = false;
        this.hidden.push(o);
      }
    this.scene.fog = null;
    this.drape(lit);
  }

  /** Lay the shadow catcher over the ground around him. */
  private drape(m: THREE.Mesh) {
    const me = this.me!;
    const cx = Math.round(me.x);
    const cz = Math.round(me.z);
    if (m.userData.x === cx && m.userData.z === cz) return;
    m.userData.x = cx;
    m.userData.z = cz;
    const p = m.geometry.getAttribute("position") as THREE.BufferAttribute;
    if (!m.userData.flat) m.userData.flat = Float32Array.from(p.array);
    const flat = m.userData.flat as Float32Array;
    const s = this.city!.surface;
    for (let i = 0; i < p.count; i++) {
      const x = cx + flat[i * 3];
      const z = cz + flat[i * 3 + 2];
      p.setXYZ(i, x, s.at(x, z, me.y).y + 0.02, z);
    }
    p.needsUpdate = true;
  }

  // ================================================================ himself

  private dress(me: WireMe) {
    if (me.outfit === this.outfit && this.human) return;
    this.outfit = me.outfit;
    const old = this.mover;
    if (this.human) {
      this.actors.remove(this.human.root);
      this.human.dispose();
    }
    this.human = buildHuman(outfitLook(me.outfit), true);
    this.actors.add(this.human.root);
    this.mover = new Mover(this.human);
    if (old) this.mover.phase = old.phase;
  }

  /** Whether he sits in something, and how far he has got getting in or out. */
  private seat(me: WireMe, vehicles: readonly Vehicle[]) {
    const w = me.pose === "enter_car" ? 1 - carExit(1 - me.u) : me.pose === "exit_car" ? 1 - carExit(me.u) : me.pose === "mount" ? smooth(0.15, 0.95, me.u) : me.pose === "dismount" ? 1 - smooth(0.05, 0.85, me.u) : me.mode === "foot" ? 0 : 1 - smooth(0.1, 0.9, Math.abs(me.beside ?? 0) / BESIDE_M);
    if (w <= 0) return null;
    const v = nearest(me.pose === "enter_car" || me.pose === "exit_car" || me.mode === "car" ? "car" : "bike", me, vehicles);
    return v && this.garage!.seat(v, w);
  }

  /** The car door he opens or shuts. */
  private door(me: WireMe, vehicles: readonly Vehicle[]) {
    if (me.pose !== "enter_car" && me.pose !== "exit_car") return null;
    const v = nearest("car", me, vehicles);
    return v && this.garage!.door(v, me.pose === "exit_car" ? me.u : 1 - me.u);
  }

  // ================================================================ housekeeping

  /** Too slow for this machine? No reflections first, then fewer pixels; nobody misses them while moving. */
  private tune(ms: number) {
    this.frameMs += (ms - this.frameMs) * 0.04;
    if (this.frameMs > 30) this.slow += ms;
    else this.slow = Math.max(0, this.slow - ms * 0.5);
    // On photographs our own drawing is the small part; the second map is what costs.
    if (this.slow > 5000 && this.googleSmall?.ready) {
      this.weak = true;
      this.googleSmall.dispose();
      this.googleSmall = null;
      this.slow = 0;
      return;
    }
    if (this.slow > 2500 && this.mirrored && !this.google) {
      this.mirrored = false;
      this.slow = 0;
      return;
    }
    const least = this.google ? 0.85 : 0.6;
    if (this.slow > 2500 && this.ratio > least && !this.googleSmall) {
      this.ratio = Math.max(least, this.ratio * 0.82);
      this.slow = 0;
      this.frameMs = 20;
      this.outgrown = true;
    }
  }

  dispose() {
    this.gone = true;
    cancelAnimationFrame(this.raf);
    this.resize.disconnect();
    this.google?.dispose();
    this.googleSmall?.dispose();
    this.clear();
    this.held.dispose();
    this.splash.dispose();
    for (const m of this.mirrors) m.dispose();
    this.human?.dispose();
    this.plan.dispose();
    this.labels.dispose();
    this.renderer.dispose();
    this.renderer.domElement.remove();
    this.shutter.remove();
  }
}
