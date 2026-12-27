/**
 * How late the camera picture is. Some browsers say when a picture was taken, some
 * do not, some are wrong, and every phone is different. But when the phone turns,
 * what it sees moves through the picture. That movement and the one the sensors
 * felt have the same ups and downs, one a little after the other, and that little
 * is what we are looking for.
 */
import * as THREE from "three";
import type { Track } from "./pose";

/** The delays that are tried, milliseconds. */
const STEP = 10;
const LEAST = -60;
const TRIED = Array.from({ length: 29 }, (_, i) => LEAST + i * STEP);
/** The movement in the picture is measured this well, in columns. */
const NOISE = 0.2;
/** The angle of view is known to about 8 per cent, and the edges of a picture move faster than its middle. */
const LOOSE = 1 / 0.08 ** 2;
/** Two delays this far apart have to be told from each other this clearly, in squared standard deviations. */
const APART = 4;
const CLEAR = 30;
/** Surer than this it need not be. The older a measurement, the less it counts then: a phone that gets warm becomes slower. */
const MOST = 120;
const REACH = 9;
/** A movement counts only if every other one explains the picture so many times worse. */
const RIVAL = 5;

/** By how many columns the second picture has moved to the right against the first, from the brightness of their columns. */
export function moved(a: ArrayLike<number>, b: ArrayLike<number>): number | null {
  const n = a.length;
  const miss: number[] = [];
  for (let s = -REACH; s <= REACH; s++) {
    // Only what is in both, and not how bright it is: cameras adjust that all the time.
    const [from, to] = [Math.max(0, -s), Math.min(n, n - s)];
    let [ma, mb] = [0, 0];
    for (let i = from; i < to; i++) [ma, mb] = [ma + a[i], mb + b[i + s]];
    [ma, mb] = [ma / (to - from), mb / (to - from)];
    let sum = 0;
    for (let i = from; i < to; i++) sum += (a[i] - ma - b[i + s] + mb) ** 2;
    miss.push(sum / (to - from));
  }
  const k = miss.indexOf(Math.min(...miss));
  if (k === 0 || k === miss.length - 1) return null;
  const [l, m, r] = [miss[k - 1], miss[k], miss[k + 1]];
  const bend = l + r - 2 * m;
  // Equal windows: a few of them further on, everything fits almost as well.
  if (miss.some((v, i) => Math.abs(i - k) > 2 && v < RIVAL * m && v <= (miss[i - 1] ?? Infinity) && v <= (miss[i + 1] ?? Infinity))) return null;
  // A bare wall, or fog: nothing to hold on to.
  if (bend < 1e-5) return null;
  return k - REACH + (l - r) / (2 * bend);
}

export class Sync {
  /** Take this many milliseconds off the time that belongs to a picture. */
  late = 0;
  /** It has been measured, and is no longer only what the browser says. */
  sure = false;
  /** What the sensors felt, squared, and times what was seen, added up for every delay. In units of `NOISE`. */
  private readonly ff = new Float64Array(TRIED.length);
  private readonly sf = new Float64Array(TRIED.length);
  private ss = 0;
  private readonly waiting: Array<{ t: number; columns: Float32Array }> = [];

  /** The next picture: when it was taken, as far as the browser knows, and how bright its columns are. `lens`: the focal length, in columns. */
  add(t: number, columns: Float32Array, lens: number, track: Track) {
    const w = this.waiting;
    w.push({ t, columns });
    if (w.length > 12) w.shift();
    // The sensors may be behind as well: what they felt just after the picture has to be there too.
    while (w.length > 1 && track.covers(w[1].t - LEAST)) this.compare(w.shift()!, w[0], lens, track);
  }

  /** The clock that dates the pictures has been put right by this many milliseconds. */
  shift(ms: number) {
    this.weigh(0);
    this.waiting.length = 0;
    // So much means that it began anew, and nothing that was measured before counts.
    if (!(Math.abs(ms) < 500)) [this.late, this.sure] = [0, false];
    else if (this.sure) this.late += ms;
  }

  private compare(before: { t: number; columns: Float32Array }, { t, columns }: { t: number; columns: Float32Array }, lens: number, track: Track) {
    if (t <= before.t || t - before.t > 120) return;
    const felt = TRIED.map((d) => turned(track, before.t - d, t - d));
    if (felt.some((f) => f === null)) return;
    // A quick turn leaves too little that both pictures show, and the windows further on look just like it.
    if (Math.max(...(felt as number[]).map(Math.abs)) * lens > REACH - 2) return;
    // Held still, every delay is as good as any other.
    if (Math.max(...(felt as number[])) - Math.min(...(felt as number[])) < 0.0015) return;
    const seen = moved(before.columns, columns);
    if (seen === null) return;
    // Somebody walks through the picture: that says nothing about the phone.
    const f = (felt as number[]).map((v) => (v * lens) / NOISE);
    const s = seen / NOISE;
    if (Math.min(...f.map((v) => (s - v) ** 2)) > 60) return;
    f.forEach((v, i) => {
      this.ff[i] += v * v;
      this.sf[i] += s * v;
    });
    this.ss += s * s;
    this.settle();
  }

  /** Makes all measurements so far count this many times as much. */
  private weigh(k: number) {
    this.ff.forEach((v, i) => (this.ff[i] = v * k));
    this.sf.forEach((v, i) => (this.sf[i] = v * k));
    this.ss *= k;
  }

  private settle() {
    // How badly each delay explains what was seen, if the picture may move some per cent more or less than the lens says. Otherwise a phone that comes to rest would look late just because its lens is a little longer.
    const bad = TRIED.map((_, i) => this.ss + LOOSE - (this.sf[i] + LOOSE) ** 2 / (this.ff[i] + LOOSE));
    let k = 0;
    for (let i = 1; i < bad.length; i++) if (bad[i] < bad[k]) k = i;
    if (k === 0 || k === bad.length - 1) return;
    const clear = Math.min(...[k - APART, k + APART].filter((i) => i >= 0 && i < bad.length).map((i) => bad[i] - bad[k]));
    if (clear < CLEAR) return;
    const [l, m, r] = [bad[k - 1], bad[k], bad[k + 1]];
    const at = TRIED[k] + (STEP * (l - r)) / (2 * Math.max(1e-9, l + r - 2 * m));
    if (clear > MOST) this.weigh(MOST / clear);
    this.late = this.sure ? this.late + (at - this.late) * 0.1 : at;
    this.sure = true;
  }
}

const p = new THREE.Quaternion();
const q = new THREE.Quaternion();
const v = new THREE.Vector3();

/** How far something straight ahead moves to the right in the picture while the phone turns between two moments, as a tangent. */
function turned(track: Track, from: number, to: number): number | null {
  if (!track.covers(from) || !track.covers(to) || !track.at(from, p) || !track.at(to, q)) return null;
  v.set(0, 0, -1).applyQuaternion(p).applyQuaternion(q.invert());
  return v.z > -0.2 ? null : v.x / -v.z;
}
