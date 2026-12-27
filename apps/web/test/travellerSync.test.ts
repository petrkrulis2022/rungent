import { describe, expect, it } from "vitest";
import * as THREE from "three";
import { Age } from "../src/traveller/ar/phone";
import { fromSensors, Track } from "../src/traveller/ar/pose";
import { moved, Sync } from "../src/traveller/ar/sync";

/** A street as a band of light and dark all the way round, smooth enough to be seen by 64 columns. */
const street = (a: number) => 0.5 + 0.16 * Math.sin(a * 9 + 1) + 0.12 * Math.sin(a * 23 + 2) + 0.09 * Math.sin(a * 41 + 5);
/** A long house: a window every four degrees, each like the one before, and little else. */
const windows = (a: number) => 0.5 + 0.2 * Math.tanh(3 * Math.sin(a * 95)) + 0.05 * street(a);
const LENS = 90;
const columns = (bearing: number, bright = 0, there = street) => Float32Array.from({ length: 64 }, (_, i) => there(bearing + Math.atan((i - 31.5) / LENS)) + bright);

/** A hand that follows somebody walking by: it speeds up, slows down and trembles. */
const hand = (ms: number) => 0.5 * Math.sin(ms / 900) + 0.12 * Math.sin(ms / 260) + 0.004 * Math.sin(ms / 45);

function film(late: number | ((ms: number) => number), seconds: number, turn = hand, noise = 0, there = street, zoom = 1) {
  const delay = typeof late === "number" ? () => late : late;
  const track = new Track();
  const sync = new Sync();
  let next = 0;
  for (let t = 0; t < seconds * 1000; t += 16) {
    track.add(t, fromSensors((-turn(t) * 180) / Math.PI, 90, 0));
    while (next <= t) {
      // The browser says it was taken `delay` later than it really was.
      sync.add(next, columns(turn(next - delay(next)) + noise * Math.sin(next * 1.7), 0.05 * Math.sin(next / 700), there), LENS / zoom, track);
      next += 33;
    }
  }
  return sync;
}

describe("how late the camera picture is", () => {
  it("measures how far the picture has moved, however bright it has become", () => {
    expect(moved(columns(0), columns(-2 / LENS, 0.2))).toBeCloseTo(2, 0);
    expect(moved(columns(0.3), columns(0.3 + 0.4 / LENS))!).toBeCloseTo(-0.4, 1);
  });

  it("does not guess in front of a bare wall, or when the picture has jumped too far", () => {
    const wall = new Float32Array(64).fill(0.4);
    expect(moved(wall, wall)).toBeNull();
    expect(moved(columns(0), columns(1.2))).toSatisfy((v: number | null) => v === null || Math.abs(v) < 9);
  });

  for (const delay of [-30, 0, 45, 120])
    it(`finds a delay of ${delay} ms`, () => {
      const s = film(delay, 8);
      expect(s.sure).toBe(true);
      expect(Math.abs(s.late - delay)).toBeLessThan(8);
    });

  it("copes with a picture that trembles by itself", () => {
    const s = film(80, 12, hand, 0.0015);
    expect(s.sure).toBe(true);
    expect(Math.abs(s.late - 80)).toBeLessThan(15);
  });

  it("claims nothing while the phone is held still, or turns evenly", () => {
    expect(film(80, 6, () => 0.3).sure).toBe(false);
    expect(film(80, 6, (t) => t / 4000).sure).toBe(false);
  });

  it("is not misled by quick turns, nor by a row of equal windows", () => {
    // Every two seconds they look somewhere else, faster than two pictures can be compared.
    const quick = (ms: number) => {
      const k = Math.floor(ms / 2000);
      const s = Math.min(1, (ms % 2000) / 300);
      return 0.9 * (k + s * s * (3 - 2 * s)) + hand(ms) * 0.5;
    };
    for (const [turn, there] of [[quick, street], [hand, windows]] as const) {
      const s = film(60, 16, turn, 0, there);
      expect(s.sure).toBe(true);
      expect(Math.abs(s.late - 60)).toBeLessThan(8);
    }
    // Both together leave next to nothing to go by. Then it had better say nothing.
    for (const late of [0, 60, 120]) {
      const s = film(late, 24, quick, 0, windows);
      if (s.sure) expect(Math.abs(s.late - late)).toBeLessThan(20);
    }
  });

  it("does not take a lens that is a little longer for a picture that is late", () => {
    // A hand that comes to rest slowly, over and over. Its start is too quick to be compared, and a picture that
    // moves a little further than the sensors say looks just like one from a moment before.
    const rest = (far: number, every: number) => (ms: number) => far * (Math.floor(ms / every) + 1 - Math.exp(-(ms % every) / 350));
    for (const zoom of [0.92, 1.08]) {
      const near = film(60, 20, rest(0.9, 2000), 0, street, zoom);
      expect(near.sure).toBe(true);
      expect(Math.abs(near.late - 60)).toBeLessThan(10);
      const far = film(60, 20, rest(1.2, 2500), 0, street, zoom);
      if (far.sure) expect(Math.abs(far.late - 60)).toBeLessThan(10);
    }
  });

  it("follows a phone that becomes slower, and dates that are put right", () => {
    expect(Math.abs(film((ms) => (ms < 10_000 ? 40 : 95), 40).late - 95)).toBeLessThan(10);
    const s = film(80, 10);
    s.shift(-30);
    expect(Math.abs(s.late - 50)).toBeLessThan(8);
    expect(s.sure).toBe(true);
    // The camera was started again: that is a new camera.
    s.shift(9000);
    expect([s.late, s.sure]).toEqual([0, false]);
    s.shift(-Infinity);
    expect(s.late).toBe(0);
  });

  it("takes the turn out of the sensors as it is", () => {
    const track = new Track();
    for (let t = 0; t <= 400; t += 16) track.add(t, fromSensors(-t / 40, 90, 0));
    expect(track.covers(200)).toBe(true);
    expect(track.covers(500)).toBe(false);
    const d = new THREE.Vector3(0, 0, -1).applyQuaternion(track.at(200)!);
    expect((Math.atan2(d.x, -d.z) * 180) / Math.PI).toBeCloseTo(5, 1);
  });
});

describe("when a picture was taken", () => {
  it("believes a browser that knows it", () => {
    expect(new Age().taken(5000, { captureTime: 4930, mediaTime: 1 })).toBe(4930);
    // One that says something impossible does not know it.
    expect(new Age().taken(5000, { captureTime: 5200, mediaTime: 1 })).toBeLessThan(5000);
    expect(new Age().taken(5000, { captureTime: 0, mediaTime: 1 })).toBeGreaterThan(4500);
  });

  it("goes by the camera's own clock otherwise, however busy the phone is", () => {
    const age = new Age();
    const off: number[] = [];
    for (let i = 0; i < 300; i++) {
      const taken = 20_000 + i * 33.4;
      // It takes 70 ms to get through, and now and then up to 200 more.
      const now = taken + 70 + (i % 7 === 3 ? 200 * Math.abs(Math.sin(i)) : 0);
      off.push(age.taken(now, { mediaTime: i * 0.0334 }) - taken);
    }
    expect(Math.max(...off) - Math.min(...off)).toBeLessThan(2);
  });

  it("does not take a page that stood still for a camera that did", () => {
    const age = new Age();
    const at = (i: number, late: number) => age.taken(5000 + i * 33 + 70 + late, { mediaTime: i * 0.033 }) - (5000 + i * 33);
    for (let i = 0; i < 40; i++) at(i, i % 5);
    const usual = at(40, 0);
    // Something heavy had to be done: a few pictures come more than half a second too late.
    for (let i = 41; i < 46; i++) expect(at(i, 900 - (i - 41) * 100)).toBeCloseTo(usual, 0);
    expect(at(46, 3)).toBeCloseTo(usual, 0);
  });

  it("starts anew when the camera does", () => {
    const age = new Age();
    const at = (now: number, mediaTime: number) => now - age.taken(now, { mediaTime });
    const usual = at(1000, 0.9);
    // After a break the camera counts from zero again.
    expect(at(90_000, 0)).toBeCloseTo(usual, 3);
    expect(at(90_033, 0.033)).toBeCloseTo(usual, 0);
    // Or it only stood still for ten seconds: then its clock did, too.
    for (let i = 2; i < 12; i++) at(100_000 + i * 33, i * 0.033);
    expect(at(100_000 + 12 * 33, 12 * 0.033)).toBeCloseTo(usual, 0);
  });
});
