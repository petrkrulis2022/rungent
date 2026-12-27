/** The phone itself: its camera, how it is held, which way is north and where on Earth it is. */
import { fromSensors, RAD, Track } from "./pose";

/** How old a picture is when it shows up, where the browser does not say, milliseconds. */
const USUAL_DELAY = 90;
/** A picture that comes this much later than the fastest met a busy page. So many of them in a row, and it was the camera that stopped. */
const HELD_UP = 300;
const IN_A_ROW = 8;

interface Turned extends DeviceOrientationEvent {
  /** iPhones: degrees from north, clockwise */
  webkitCompassHeading?: number;
  webkitCompassAccuracy?: number;
}
interface Shot {
  /** when it was taken, on the page's clock, milliseconds */
  captureTime?: number;
  /** when it was taken, on the camera's own clock, seconds */
  mediaTime: number;
}
type WithFrames = HTMLVideoElement & { requestVideoFrameCallback?: (f: (now: number, shot: Shot) => void) => number };

/**
 * When a picture that shows up now was taken. Some browsers say so. The others only
 * date the pictures by the camera's own clock, and the one that got through fastest
 * tells how that belongs to the page's clock: a busy phone shows some pictures
 * later than others, but it has not taken them any later.
 */
export class Age {
  /** by how many milliseconds the page's clock is ahead of the camera's. It becomes more exact with time. */
  ahead = Infinity;
  private own = -Infinity;
  /** how far ahead the last pictures were that all came too late */
  private held: number[] = [];

  taken(now: number, shot: Shot): number {
    const { captureTime: c, mediaTime } = shot;
    if (c !== undefined && c <= now && c > now - 500) return c;
    const own = mediaTime * 1000;
    const ahead = now - own;
    this.held = ahead > this.ahead + HELD_UP ? [...this.held, ahead] : [];
    if (own < this.own) this.ahead = ahead;
    else if (this.held.length > IN_A_ROW) this.ahead = Math.min(...this.held);
    // The two clocks may drift apart a little.
    else this.ahead = Math.min(this.ahead + 0.002, ahead);
    this.own = own;
    return own + this.ahead - USUAL_DELAY;
  }
}

/** What went wrong, in words for the person who holds it. */
export class Trouble extends Error {}

const screenAngle = () => screen.orientation?.angle ?? (window as unknown as { orientation?: number }).orientation ?? 0;

export class Phone {
  readonly video = document.createElement("video");
  readonly track = new Track();
  readonly age = new Age();
  /** when the picture that is showing now was taken, on the page's clock in milliseconds */
  shotAt = 0;
  /** counts the pictures of the camera */
  shots = 0;
  /** radians to add to the sensors' idea of north, as the compass sees it. Good for a first guess. */
  north: number | null = null;
  private stream: MediaStream | null = null;
  private alpha: number | null = null;
  private gone = false;

  constructor() {
    Object.assign(this.video, { muted: true, playsInline: true, autoplay: true });
    this.video.setAttribute("playsinline", "");
  }

  /** Has to be called right from a tap: phones ask for permission only then. */
  async start(): Promise<void> {
    const ask = (DeviceOrientationEvent as unknown as { requestPermission?: () => Promise<string> } | undefined)?.requestPermission;
    // Both questions have to come out of the same tap, so nothing may wait in between.
    const motion = ask ? ask.call(DeviceOrientationEvent).catch(() => "denied") : Promise.resolve("granted");
    if (!navigator.mediaDevices?.getUserMedia) throw new Trouble("This browser does not lend its camera to pages. Open the link in Chrome or Safari itself.");
    const camera = navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: "environment" }, width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } } });
    camera.catch(() => {});
    if ((await motion) !== "granted") throw new Trouble("Without the motion sensors he would not stay in his place. Close this page, open the link again and allow them.");
    try {
      this.stream = await camera;
    } catch (e) {
      const no = e instanceof DOMException && e.name === "NotAllowedError";
      throw new Trouble(no ? "The camera is blocked for this page. Allow it in the browser's settings for this site, then load the page again." : "The camera did not start. Is another app using it?");
    }
    this.video.srcObject = this.stream;
    await this.video.play();
    window.addEventListener("deviceorientation", this.turned);
    window.addEventListener("deviceorientationabsolute", this.compass as EventListener);
    this.watch();
    void this.stayAwake();
    document.addEventListener("visibilitychange", this.back);
  }

  /** The first readings come a moment after the start. A computer has none at all. */
  async held(ms = 2500): Promise<boolean> {
    const end = performance.now() + ms;
    while (this.track.empty && performance.now() < end) await new Promise((r) => setTimeout(r, 50));
    return !this.track.empty;
  }

  /** The satellites are good for a few metres in an open place and for much less between houses. */
  where(): Promise<{ lat: number; lng: number; metres: number } | null> {
    return new Promise((done) => {
      if (!navigator.geolocation) return done(null);
      navigator.geolocation.getCurrentPosition(
        ({ coords: c }) => done({ lat: c.latitude, lng: c.longitude, metres: c.accuracy }),
        () => done(null),
        { enableHighAccuracy: true, timeout: 12_000, maximumAge: 5000 },
      );
    });
  }

  private readonly turned = (e: Turned) => {
    if (e.alpha === null || e.beta === null || e.gamma === null) return;
    this.track.add(e.timeStamp || performance.now(), fromSensors(e.alpha, e.beta, e.gamma, screenAngle()));
    this.alpha = e.alpha;
    if (typeof e.webkitCompassHeading === "number" && (e.webkitCompassAccuracy ?? 0) >= 0) this.north = (360 - e.webkitCompassHeading - e.alpha) * RAD;
  };

  /** Android tells apart what turns smoothly and what knows where north is. */
  private readonly compass = (e: DeviceOrientationEvent) => {
    if (e.alpha !== null && this.alpha !== null) this.north = (e.alpha - this.alpha) * RAD;
  };

  private watch() {
    const v = this.video as WithFrames;
    const next = (now: number, shot: Shot) => {
      this.shots++;
      this.shotAt = this.age.taken(now, shot);
    };
    if (v.requestVideoFrameCallback) {
      const frame = (now: number, shot: Shot) => {
        if (this.gone) return;
        next(now, shot);
        v.requestVideoFrameCallback!(frame);
      };
      v.requestVideoFrameCallback(frame);
      return;
    }
    let last = -1;
    const look = (now: number) => {
      if (this.gone) return;
      if (v.currentTime !== last) {
        last = v.currentTime;
        next(now, { mediaTime: last });
      }
      requestAnimationFrame(look);
    };
    requestAnimationFrame(look);
  }

  private async stayAwake() {
    await (navigator as { wakeLock?: { request(kind: "screen"): Promise<unknown> } }).wakeLock?.request("screen").catch(() => {});
  }

  /** After a look into another app the camera stands still on some phones. */
  private readonly back = () => {
    if (document.visibilityState !== "visible") return;
    void this.video.play().catch(() => {});
    void this.stayAwake();
  };

  stop() {
    this.gone = true;
    for (const t of this.stream?.getTracks() ?? []) t.stop();
    window.removeEventListener("deviceorientation", this.turned);
    window.removeEventListener("deviceorientationabsolute", this.compass as EventListener);
    document.removeEventListener("visibilitychange", this.back);
  }
}
