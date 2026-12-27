/**
 * The picture on the phone: the real street through its camera, and him in it.
 *
 * Nothing of the town is drawn. Its houses and garden walls only hide him while
 * he is behind them, and its pavement only catches his shadow. Both come from the
 * map he walks on, so in the picture he stands where he thinks he does.
 */
import * as THREE from "three";
import { inTheOpen, type Info, type LatLng, type Polygon, type Scene, type WireMe } from "@rundown/traveller";
import type { Frame } from "../live";
import { Contact } from "../stage/contact";
import { Held } from "../stage/held";
import { Houses } from "../stage/houses";
import { buildHuman, outfitLook, type Human } from "../stage/human";
import { GAP, handled, Mover } from "../stage/motion";
import { Sky, SUN_DIR } from "../stage/sky";
import { buildWalls } from "../stage/street";
import { Surface } from "../stage/surface";
import type { Phone } from "./phone";
import { facing, fovOf, pictureOn, project, RAD, turnOf, USUAL_LENS, type Fix, type Picture } from "./pose";
import { sunAt } from "./sun";
import { Sync } from "./sync";

/** His shadow is sharp this far around him, and longer than that only early and late in the day. */
const SHADOW_M = 12;
const SHADOW_PX = 2048;
/** How bright a street usually is in our own drawing, 0..1 in real light. His light is set against it. */
const USUAL = 0.17;
const EXPOSURE = 0.82;

/** The camera's picture goes to the graphics card when we say so. That way it always belongs to the way the phone was held just then. */
class Shot extends THREE.Texture {
  /** three.js: do not reserve room beforehand, its size changes when the phone is turned */
  readonly isVideoTexture = true;
  constructor(video: HTMLVideoElement) {
    super(video);
    this.minFilter = this.magFilter = THREE.LinearFilter;
    this.generateMipmaps = false;
  }
  update() {}
}

/** What is needed of the town around the phone. */
class Town {
  readonly surface: Surface;
  readonly houses: Houses;
  /** seen by nobody, but nothing shows behind it */
  readonly solid = new THREE.Group();
  readonly shade: THREE.Mesh<THREE.PlaneGeometry, THREE.ShadowMaterial>;
  readonly scene: Scene;
  private readonly flat: Float32Array;
  private readonly outlines: Polygon[];
  private laid = "";

  constructor(scene: Scene) {
    this.scene = scene;
    this.surface = new Surface(scene);
    this.houses = new Houses(scene);
    const ring = (o: number[]) => Array.from({ length: o.length / 2 }, (_, i) => ({ x: o[2 * i], z: o[2 * i + 1] }));
    this.outlines = scene.buildings.filter((b) => b.min < 2.5).map((b) => ({ outer: ring(b.o), holes: (b.holes ?? []).map(ring) }));
    const hide = new THREE.MeshBasicMaterial({ colorWrite: false, side: THREE.DoubleSide });
    const walls = buildWalls(scene, this.surface).filter((m) => m.name !== "fences"); // one can see through a fence
    for (const m of [...(this.houses.group.children as THREE.Mesh[]), ...walls, new THREE.Mesh(this.earth())]) {
      m.material = hide;
      m.castShadow = m.receiveShadow = false;
      m.renderOrder = -10;
      this.solid.add(m);
    }
    this.shade = new THREE.Mesh(new THREE.PlaneGeometry(2 * SHADOW_M + 6, 2 * SHADOW_M + 6, 60, 60).rotateX(-Math.PI / 2), new THREE.ShadowMaterial({ depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }));
    this.shade.receiveShadow = true;
    this.shade.frustumCulled = false;
    this.flat = Float32Array.from(this.shade.geometry.getAttribute("position").array);
  }

  /** The brow of a hill hides him too. It lies a little lower than the map says, so that it never cuts off his feet. */
  private earth(): THREE.BufferGeometry {
    const t = this.surface.terrain;
    const every = Math.max(1, Math.round(4 / t.step));
    const cols = Math.floor((t.cols - 1) / every) + 1;
    const rows = Math.floor((t.rows - 1) / every) + 1;
    const at = new Float32Array(cols * rows * 3);
    for (let r = 0; r < rows; r++)
      for (let c = 0; c < cols; c++) {
        let y = Infinity;
        for (let i = Math.max(0, (r - 1) * every); i <= Math.min(t.rows - 1, (r + 1) * every); i++) for (let j = Math.max(0, (c - 1) * every); j <= Math.min(t.cols - 1, (c + 1) * every); j++) y = Math.min(y, t.h[i * t.cols + j]);
        at.set([t.minX + c * every * t.step, y - 0.1, t.minZ + r * every * t.step], (r * cols + c) * 3);
      }
    const index: number[] = [];
    for (let r = 0; r + 1 < rows; r++)
      for (let c = 0; c + 1 < cols; c++) {
        const i = r * cols + c;
        index.push(i, i + cols, i + 1, i + 1, i + cols, i + cols + 1);
      }
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(at, 3));
    g.setIndex(index);
    return g;
  }

  /** What somebody stands on. On a bridge that is the bridge, not the river. */
  stand(x: number, z: number): number {
    const s = this.surface;
    const earth = s.ground(x, z);
    return (s.onDeck(x, z) ? s.deck(x, z, earth + 30) : null) ?? s.at(x, z, earth).y;
  }

  /** The nearest spot where a phone can be, or `at` itself if that is one: nobody holds it inside a wall. */
  open<T extends { x: number; z: number }>(at: T): T | { x: number; z: number } {
    return inTheOpen(at, this.outlines);
  }

  /** No house between these two points. */
  readonly sees = (a: { x: number; y: number; z: number }, b: { x: number; y: number; z: number }) => this.houses.sight(a.x, a.y, a.z, b.x, b.y, b.z) > 0.98;

  /** The shadow catcher lies on the pavement around him. */
  drape(me: WireMe) {
    const [cx, cz] = [Math.round(me.x), Math.round(me.z)];
    if (this.laid === `${cx},${cz}`) return;
    this.laid = `${cx},${cz}`;
    const p = this.shade.geometry.getAttribute("position") as THREE.BufferAttribute;
    for (let i = 0; i < p.count; i++) {
      const [x, z] = [cx + this.flat[i * 3], cz + this.flat[i * 3 + 2]];
      p.setXYZ(i, x, this.surface.at(x, z, me.y).y + 0.02, z);
    }
    p.needsUpdate = true;
  }

  dispose() {
    for (const m of this.solid.children as THREE.Mesh[]) m.geometry.dispose();
    this.shade.geometry.dispose();
    this.shade.material.dispose();
  }
}

/** Where he is in the picture, for everything that is written on it. */
export interface Seen {
  /** just above his head, in pixels; null when he is behind the phone */
  head: { x: number; y: number } | null;
  metres: number;
  /** how far to turn until he is in the middle, radians, to the right is positive */
  turn: number;
  /** a house is in the way */
  hidden: boolean;
  /** some of him is inside the picture */
  inside: boolean;
}

export class Overlay {
  readonly canvas: HTMLCanvasElement;
  town: Town | null = null;
  /** how the phone is held, as far as we know; nothing of him is drawn before that */
  fix: Fix | null = null;
  /** straight from the sensors, for the picture that is showing */
  readonly held = new THREE.Quaternion();
  picture: Picture = { w: 1, h: 1, long: 1 };
  /** the picture stands still while somebody pulls a line into place */
  frozen = false;
  /** he is drawn: not while the phone is still being lined up */
  showing = false;
  /** the sun shines in the real street, so he has a sharp shadow */
  sunny = false;
  seen: Seen | null = null;

  private readonly host: HTMLElement;
  private readonly phone: Phone;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly cam = new THREE.PerspectiveCamera(60, 1, 0.1, 600);
  private readonly shot: Shot;
  private readonly crop = { value: new THREE.Vector4(1, 1, 0, 0) };
  private readonly actors = new THREE.Group();
  private readonly holding = new Held();
  private sky: Sky | null = null;
  private human: Human | null = null;
  private outfit = "";
  private mover: Mover | null = null;
  private contact: Contact | null = null;
  private taken = -1;
  private lastT = 0;
  private outgrown = true;
  private lit = 0;
  private readonly glance = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!;
  private readonly strip = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!;
  readonly sync = new Sync();
  /** The clock that `sync` was measured with; see `Age`. */
  private ahead = Infinity;
  private readonly light = { bright: 1, r: 1, g: 1, b: 1, next: 0, want: { bright: 1, r: 1, g: 1, b: 1 } };
  private readonly resize = new ResizeObserver(() => (this.outgrown = true));

  constructor(host: HTMLElement, phone: Phone) {
    this.host = host;
    this.phone = phone;
    const r = new THREE.WebGLRenderer({ antialias: true, powerPreference: "high-performance" });
    r.shadowMap.enabled = true;
    r.shadowMap.type = THREE.PCFSoftShadowMap;
    r.toneMapping = THREE.ACESFilmicToneMapping;
    r.setPixelRatio(Math.min(devicePixelRatio || 1, 2));
    this.renderer = r;
    this.canvas = r.domElement;
    host.appendChild(this.canvas);
    this.resize.observe(host);

    this.shot = new Shot(phone.video);
    // The camera's colours are finished: they go to the screen as they are.
    const back = new THREE.Mesh(
      new THREE.PlaneGeometry(2, 2),
      new THREE.ShaderMaterial({
        depthTest: false,
        depthWrite: false,
        uniforms: { map: { value: this.shot }, crop: this.crop },
        vertexShader: "uniform vec4 crop; varying vec2 vU; void main() { vU = uv * crop.xy + crop.zw; gl_Position = vec4(position.xy, 1.0, 1.0); }",
        fragmentShader: "uniform sampler2D map; varying vec2 vU; void main() { gl_FragColor = vec4(texture2D(map, vU).rgb, 1.0); }",
      }),
    );
    back.frustumCulled = false;
    back.renderOrder = -1000;
    this.scene.add(back, this.actors);
    this.actors.visible = false;
    [this.glance.canvas.width, this.glance.canvas.height] = [16, 16];
    [this.strip.canvas.width, this.strip.canvas.height] = [64, 16];
  }

  /** The houses and streets around the phone. The sun comes from the day, the hour and the place. */
  enter(scene: Scene, at: LatLng, when = new Date()) {
    this.leave();
    const { bearing, up } = sunAt(when, at.lat, at.lng);
    // At night he still needs a side the light comes from.
    const high = Math.max(up, 12 * RAD);
    SUN_DIR.set(Math.sin(bearing) * Math.cos(high), Math.sin(high), -Math.cos(bearing) * Math.cos(high));
    const town = (this.town = new Town(scene));
    const sky = (this.sky = new Sky(SHADOW_PX, SHADOW_M));
    // Beside real people under real clouds, less looks more real.
    this.contact = new Contact(town.surface, 0.3);
    this.actors.add(town.solid, town.shade, this.contact.mesh, sky.sun, sky.sun.target, sky.fill);
    this.scene.environment = sky.light(this.renderer);
  }

  /** Is the sun up at all? */
  daylight(at: LatLng, when = new Date()): boolean {
    return sunAt(when, at.lat, at.lng).up > 2 * RAD;
  }

  private leave() {
    if (!this.town) return;
    this.actors.remove(this.town.solid, this.town.shade, this.contact!.mesh, this.sky!.sun, this.sky!.sun.target, this.sky!.fill);
    this.town.dispose();
    this.contact!.dispose();
    this.sky!.dispose();
    this.town = this.contact = this.sky = null;
  }

  private fit() {
    this.outgrown = false;
    const [w, h] = [Math.max(1, this.host.clientWidth), Math.max(1, this.host.clientHeight)];
    this.renderer.setSize(w, h, false);
    this.cam.aspect = w / h;
  }

  /** The eye of the camera on the map. */
  eye(fix = this.fix): THREE.Vector3 | null {
    return fix && this.town && new THREE.Vector3(fix.x, this.town.stand(fix.x, fix.z) + fix.high, fix.z);
  }

  /** Where a point of the map is on the screen now. */
  place(at: { x: number; y: number; z: number }, fix = this.fix): { x: number; y: number } | null {
    return fix && this.town && project(fix, this.held, this.town.stand(fix.x, fix.z), at, this.picture);
  }

  /** A straight edge as it is on the screen: the part of it that is in front of the phone. */
  edge(a: { x: number; y: number; z: number }, b: { x: number; y: number; z: number }): [{ x: number; y: number }, { x: number; y: number }] | null {
    if (!this.fix) return null;
    const NEAR = -0.15;
    const [p, q] = [a, b].map((v) => new THREE.Vector3(v.x, v.y, v.z).applyMatrix4(this.cam.matrixWorldInverse));
    if (p.z > NEAR && q.z > NEAR) return null;
    if (p.z > NEAR) p.lerp(q, (NEAR - p.z) / (q.z - p.z));
    if (q.z > NEAR) q.lerp(p, (NEAR - q.z) / (p.z - q.z));
    const { w, h, long } = this.picture;
    const f = this.fix.lens * long;
    return [p, q].map((v) => ({ x: w / 2 + (v.x * f) / -v.z, y: h / 2 - (v.y * f) / -v.z })) as [{ x: number; y: number }, { x: number; y: number }];
  }

  /** Which way the phone looks, radians clockwise from north on the map. */
  get bearing(): number {
    return this.fix ? facing(turnOf(this.fix, this.held)).bearing : 0;
  }

  /** One picture. */
  draw(now: number, dt: number, f: Frame | null, info: Info | null) {
    if (this.outgrown) this.fit();
    const { phone, host } = this;
    const { video } = phone;
    if (!this.frozen && phone.shots !== this.taken && video.readyState >= 2) {
      this.taken = phone.shots;
      this.shot.needsUpdate = true;
      const { ahead } = phone.age;
      if (Math.abs(ahead - this.ahead) > 2) {
        this.sync.shift(ahead - this.ahead);
        this.ahead = ahead;
      }
      this.pace();
      phone.track.at(phone.shotAt - this.sync.late, this.held);
      this.look(now);
    }
    const p = (this.picture = pictureOn(host.clientWidth, host.clientHeight, video.videoWidth || 9, video.videoHeight || 16));
    // What does not fit on the screen is cut off evenly on both sides.
    const k = p.long / Math.max(video.videoWidth || 9, video.videoHeight || 16);
    const [rx, ry] = [p.w / ((video.videoWidth || 9) * k), p.h / ((video.videoHeight || 16) * k)];
    this.crop.value.set(rx, ry, (1 - rx) / 2, (1 - ry) / 2);

    const { fix, cam, town } = this;
    this.seen = null;
    this.actors.visible = this.showing && !!(fix && town && f);
    if (fix && town) {
      cam.position.copy(this.eye()!);
      cam.quaternion.copy(turnOf(fix, this.held));
      cam.fov = fovOf(fix.lens, p);
      cam.updateProjectionMatrix();
      cam.updateMatrixWorld();
      if (this.showing && f) this.act(dt, f, info);
    }
    this.renderer.render(this.scene, cam);
  }

  /** Him, his light and his shadow. */
  private act(dt: number, f: Frame, info: Info | null) {
    const { town, sky, contact } = this;
    const me = f.me;
    this.dress(me);
    const human = this.human!;
    const mover = this.mover!;
    const sim = this.lastT ? Math.max(0, f.t - this.lastT) : dt;
    this.lastT = f.t;
    const floor = (x: number, z: number, near: number) => town!.surface.at(x, z, near);
    if (sim > GAP) mover.place(me, floor);
    mover.update(sim > GAP ? 0 : sim, me, floor, handled(me, info?.obstacles ?? []));
    this.holding.update(human, me.pose === "phone" ? "phone" : (me.holds ?? null));
    contact!.update(human, false, [], [], [], me);
    town!.drape(me);

    // The real houses have thrown their shadows into the picture already. He has to stand in them.
    const chest = { x: me.x, y: me.y + 1.4, z: me.z };
    const free = this.sunny && town!.sees(chest, new THREE.Vector3().copy(chest).addScaledVector(SUN_DIR, 90));
    this.lit += ((free ? 1 : 0) - this.lit) * (1 - Math.exp(-dt / 0.6));
    const l = this.light;
    const e = 1 - Math.exp(-dt / 0.8);
    for (const c of ["bright", "r", "g", "b"] as const) l[c] += (l.want[c] - l[c]) * e;
    this.renderer.toneMappingExposure = EXPOSURE * l.bright;
    sky!.sun.intensity = 3.7 * (0.16 + 0.84 * this.lit);
    this.scene.environmentIntensity = 0.85 - 0.1 * this.lit;
    (human.body.material as THREE.MeshStandardMaterial).color.setRGB(l.r, l.g, l.b);
    // Under clouds and in the shade of a house nobody throws a shadow. There is only the dark patch under his feet.
    town!.shade.material.opacity = 0.45 * this.lit;
    town!.shade.visible = this.lit > 0.01;
    sky!.update(f.t, me.x, me.y, me.z);

    const eye = this.cam.position;
    const [dx, dz] = [me.x - eye.x, me.z - eye.z];
    const head = this.place({ x: me.x, y: me.y + 1.86 * human.scale, z: me.z });
    const feet = this.place(me);
    const turn = Math.atan2(dx, -dz) - this.bearing;
    this.seen = {
      head,
      metres: Math.hypot(dx, dz),
      turn: Math.atan2(Math.sin(turn), Math.cos(turn)),
      hidden: !town!.sees(eye, chest),
      inside: !!head && !!feet && Math.max(head.x, feet.x) > 0 && Math.min(head.x, feet.x) < this.picture.w && feet.y > 0 && head.y < this.picture.h,
    };
  }

  private dress(me: WireMe) {
    if (this.human && me.outfit === this.outfit) return;
    this.outfit = me.outfit;
    const phase = this.mover?.phase ?? 0;
    if (this.human) {
      this.actors.remove(this.human.root);
      this.human.dispose();
    }
    this.human = buildHuman(outfitLook(me.outfit));
    this.actors.add(this.human.root);
    this.mover = new Mover(this.human);
    this.mover.phase = phase;
  }

  /** Compares how the picture moves with how the phone turns. Once that is known, now and then is enough. */
  private pace() {
    const { sync, strip, phone, fix } = this;
    if (sync.sure && this.taken % 12 > 2) return;
    const { videoWidth: vw, videoHeight: vh } = phone.video;
    const { width: w, height: h } = strip.canvas;
    strip.drawImage(phone.video, 0, vh * 0.2, vw, vh * 0.5, 0, 0, w, h);
    const { data } = strip.getImageData(0, 0, w, h);
    const columns = new Float32Array(w);
    for (let i = 0; i < w * h; i++) columns[i % w] += (data[i * 4] + 2 * data[i * 4 + 1] + data[i * 4 + 2]) / (1020 * h);
    sync.add(phone.shotAt, columns, ((fix?.lens ?? USUAL_LENS) * Math.max(vw, vh) * w) / vw, phone.track);
  }

  /** How bright the street is in the picture, and whether its light is warm or cold. The sky does not count: it lights him, but he does not stand in it. */
  private look(now: number) {
    const l = this.light;
    if (now < l.next) return;
    l.next = now + 0.4;
    const n = this.glance.canvas.width;
    this.glance.drawImage(this.phone.video, 0, 0, n, n);
    const { data } = this.glance.getImageData(0, 0, n, n);
    const spots: Array<[number, number, number, number]> = [];
    for (let i = 0; i < data.length; i += 4) {
      const [r, g, b] = [0, 1, 2].map((c) => (data[i + c] / 255) ** 2.2);
      spots.push([0.2126 * r + 0.7152 * g + 0.0722 * b, r, g, b]);
    }
    spots.sort((a, b) => a[0] - b[0]);
    const street = spots.slice(0, Math.floor(spots.length * 0.7));
    const [y, r, g, b] = [0, 1, 2, 3].map((c) => street.reduce((s, v) => s + v[c], 0) / street.length + 1e-4);
    // Half of a tint is the colour of the houses, not of the light.
    const tint = (v: number) => Math.min(1.18, Math.max(0.8, (v / y) ** 0.5));
    l.want = { bright: Math.min(1.5, Math.max(0.1, (y / USUAL) ** 0.8)), r: tint(r), g: tint(g), b: tint(b) };
  }

  dispose() {
    this.leave();
    this.resize.disconnect();
    this.holding.dispose();
    this.human?.dispose();
    this.shot.dispose();
    this.renderer.dispose();
    this.canvas.remove();
  }
}
