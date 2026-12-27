/** Everything of the phone page that is not words and buttons: camera, map, lines, him, and the line to the server. */
import { Frame as Grid, type LatLng, type Scene } from "@rundown/traveller";
import { Live, useLive } from "../live";
import { LineUp } from "./lineup";
import { Overlay } from "./overlay";
import { Phone, Trouble } from "./phone";
import { ROUGHLY, SETTLED, USUAL_LENS, type Fix, type Trust } from "./pose";

/** How much of the town the phone gets, and how far somebody may move on the map before it needs another piece. */
const AROUND_M = 300;
const ENOUGH_M = 120;
/** A phone is held about this high. */
const HIGH_M = 1.5;
/** While it is out there he keeps the street quiet and knows where they stand. */
const HERE_MS = 4000;

const LENS = "street-lens";
/** What a camera sees never changes, so it has to be found out only once per phone. */
function knownLens(): number | null {
  try {
    const v = Number(localStorage.getItem(LENS));
    return v > 0.4 && v < 1.6 ? v : null;
  } catch {
    return null;
  }
}

export class Street {
  readonly phone = new Phone();
  readonly live = new Live();
  overlay: Overlay | null = null;
  lines: LineUp | null = null;
  scene: Scene | null = null;
  /** called for every picture, for what is written on it */
  hud: ((o: Overlay) => void) | null = null;
  /** the map lies on top: nobody sees the camera */
  covered = false;
  private key: string | null = null;
  private entered = false;
  private readonly id = `p${crypto.getRandomValues(new Uint32Array(2)).join("")}`;
  private centre: LatLng | null = null;
  private loading: { at: LatLng; scene: Promise<Scene> } | null = null;
  private raf = 0;
  private last = 0;
  private beat: ReturnType<typeof setInterval> | undefined;

  /** The link from the computer carries a key. It is shown once, then it leaves the address bar. */
  async enter(): Promise<void> {
    if (this.entered) return;
    this.key = new URLSearchParams(location.hash.slice(1)).get("k") ?? this.key;
    if (location.hash) history.replaceState(null, "", location.pathname);
    const res = await fetch("/enter", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(this.key ? { k: this.key } : {}) }).catch(() => null);
    if (!res) throw new Trouble("The computer he lives on does not answer.");
    // On the computer itself there is no lock, and nobody to ask.
    const open = !this.key && res.status === 404;
    if (!res.ok && !open) throw new Trouble(((await res.json().catch(() => null)) as { error?: string } | null)?.error ?? "This link is no longer good.");
    this.entered = true;
    this.live.open();
  }

  /** Straight from a tap, or the phone does not ask for its camera. */
  async start(host: HTMLElement): Promise<void> {
    if (this.overlay) return;
    await this.phone.start();
    if (!(await this.phone.held())) throw new Trouble("This device has no motion sensors. Open the link on a phone.");
    host.prepend(this.phone.video);
    this.overlay = new Overlay(host, this.phone);
    this.lines = new LineUp(host, this.overlay);
    this.raf = requestAnimationFrame(this.loop);
  }

  private readonly loop = (ms: number) => {
    this.raf = requestAnimationFrame(this.loop);
    const dt = Math.min(0.1, Math.max(0.001, ms / 1000 - this.last));
    this.last = ms / 1000;
    const { overlay, lines } = this;
    if (this.covered || !overlay || !lines) return;
    lines.think();
    overlay.draw(this.last, dt, this.live.frame(this.last), useLive.getState().info);
    lines.draw(this.last, dt);
    this.hud?.(overlay);
  };

  get grid(): Grid | null {
    return this.scene && new Grid(this.scene.origin);
  }

  /** The map around a place. Far from where he is now, this can take a minute. */
  async load(at: LatLng): Promise<Scene> {
    const near = (o: LatLng) => {
      const { x, z } = new Grid(at).toLocal(o);
      return Math.hypot(x, z) < ENOUGH_M;
    };
    if (this.scene && this.centre && this.scene.id === useLive.getState().hello?.scene && near(this.centre)) return this.scene;
    // They tap while the map they have just moved is still being fetched: that one will do.
    if (this.loading && near(this.loading.at)) return this.loading.scene;
    const mine = (this.loading = { at, scene: this.live.street(at, AROUND_M) });
    try {
      this.scene = await mine.scene;
      this.centre = at;
      return this.scene;
    } finally {
      if (this.loading === mine) this.loading = null;
    }
  }

  /** They stand here, more or less. */
  async stand(at: LatLng) {
    const old = this.scene;
    const scene = await this.load(at);
    const overlay = this.overlay!;
    if (scene !== old || !overlay.town) overlay.enter(scene, at);
    const { x, z } = this.grid!.toLocal(at);
    const lens = knownLens();
    overlay.showing = false;
    this.line({ x, z, high: HIGH_M, yaw: this.phone.north ?? 0, tilt: 0, lens: lens ?? USUAL_LENS }, lens ? { ...ROUGHLY, lens: USUAL_LENS * 0.015 } : ROUGHLY, true);
  }

  /** Lines on, him off. */
  line(fix: Fix, trust: Trust, rough = false) {
    clearInterval(this.beat);
    this.overlay!.showing = false;
    this.lines!.on = true;
    this.lines!.touchUp = false;
    this.lines!.begin(fix, trust, rough);
  }

  /** Once more from where they are: a step to the side, or another phone in the same hand. */
  again() {
    this.line(this.overlay!.fix!, { ...ROUGHLY, stand: 1.5, lens: USUAL_LENS * 0.015 });
  }

  /** The lines fit: he may come. */
  settle() {
    const { overlay, lines } = this;
    const fix = overlay!.fix!;
    if (lines!.advice.pulled >= 3 && lines!.advice.enough && !lines!.advice.wrong)
      try {
        localStorage.setItem(LENS, String(fix.lens));
      } catch {
        // private window: found out again next time
      }
    lines!.on = false;
    lines!.touchUp = true;
    lines!.begin(fix, SETTLED);
    overlay!.showing = true;
    clearInterval(this.beat);
    this.beat = setInterval(() => void this.here(), HERE_MS);
    void this.here();
  }

  private get spot() {
    const { fix, bearing } = this.overlay!;
    const at = this.grid!.toLatLng({ x: fix!.x, z: fix!.z });
    return { id: this.id, ...at, headingDeg: Math.round((bearing * 180) / Math.PI) };
  }

  private here() {
    return document.visibilityState === "visible" && this.overlay?.fix ? this.live.send("player", { ...this.spot, name: "Player", role: "public", street: true }) : null;
  }

  come(meet: boolean) {
    return this.live.pass({ ...this.spot, meet });
  }

  dispose() {
    cancelAnimationFrame(this.raf);
    clearInterval(this.beat);
    this.live.close();
    this.lines?.dispose();
    this.overlay?.dispose();
    this.phone.stop();
  }
}
