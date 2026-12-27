import { describe, expect, it } from "vitest";
import * as THREE from "three";
import { agreeing, astray, between, differs, doubt, facing, fovOf, fromSensors, helps, misfit, misses, offBy, pictureOn, project, RAD, ROUGHLY, SETTLED, solve, spotOn, Track, USUAL_LENS, type Fix, type Pin } from "../src/traveller/ar/pose";

const flat = () => 200;
/** A phone held upright on the street, its film picture filling the screen. */
const screen = pictureOn(390, 844, 720, 1280);
const truth: Fix = { x: 3, z: -2, high: 1.5, yaw: 0.7, tilt: 0.004, lens: 0.86 };
/** Corners of a narrow street that runs north, houses on both sides. */
const corners = [
  { x: -4, z: -12 },
  { x: 10, z: -14 },
  { x: -4, z: -31 },
  { x: 10, z: -38 },
  { x: -4, z: -60 },
];
const seeded = (seed: number) => () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
const bell = (r: () => number) => Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(2 * Math.PI * r());

/** How the sensors read while the phone looks at a point of the map. */
function heldAt(f: Fix, at: { x: number; z: number }, roll = 0): THREE.Quaternion {
  const look = new THREE.Matrix4().lookAt(new THREE.Vector3(f.x, 201.5, f.z), new THREE.Vector3(at.x, 203, at.z), new THREE.Vector3(0, 1, 0));
  const q = new THREE.Quaternion().setFromRotationMatrix(look).multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), roll));
  return new THREE.Quaternion()
    .setFromAxisAngle(new THREE.Vector3(0, 1, 0), -f.yaw)
    .multiply(q)
    .multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -f.tilt));
}

/** Somebody pulls this corner to where they see it. `off` is how wrong the map has it, `slip` how wrong their finger is, in pixels. */
function pin(c: { x: number; z: number }, over: { off?: [number, number]; slip?: number; foot?: boolean; aim?: { x: number; z: number } } = {}): Pin {
  const q = heldAt(truth, over.aim ?? { x: c.x + 1, z: c.z });
  const y = over.foot === false ? 209 : 200;
  const [ox, oz] = over.off ?? [0, 0];
  const s = project(truth, q, 200, { x: c.x + ox, y, z: c.z + oz }, screen)!;
  return { q, ...spotOn(s.x + (over.slip ?? 0), s.y, screen), ...c, y, foot: over.foot ?? true };
}

describe("reading the motion sensors", () => {
  const look = (...a: [number, number, number, number?]) => facing(fromSensors(...a));
  it("knows where an upright phone looks", () => {
    expect(look(0, 90, 0).bearing).toBeCloseTo(0);
    expect(look(90, 90, 0).bearing).toBeCloseTo(-Math.PI / 2); // the sensors count anticlockwise: this is west
    expect(look(270, 90, 0).bearing).toBeCloseTo(Math.PI / 2);
    expect(look(0, 90, 0).up).toBeCloseTo(0);
    expect(look(0, 120, 0).up).toBeCloseTo(30 * RAD);
    expect(look(0, 45, 0).up).toBeCloseTo(-45 * RAD);
  });
  it("keeps the horizon level when the phone is turned on its side", () => {
    // Held sideways, top of the phone to the left; the page turns by 90 degrees.
    const q = fromSensors(0, 0, -90, 90);
    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(q);
    expect(up.y).toBeCloseTo(1);
    expect(facing(q).up).toBeCloseTo(0);
  });
});

describe("the last second of readings", () => {
  const turning = (t: number) => new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), t);
  const bearing = (q: THREE.Quaternion) => 2 * Math.atan2(q.y, q.w);
  it("knows how the phone was held a moment ago, also while it turns", () => {
    const track = new Track();
    for (let i = 0; i <= 120; i++) track.add((i * 1000) / 60, turning(i / 60));
    expect(bearing(track.at(1900)!)).toBeCloseTo(1.9, 3);
  });
  it("is exact between two readings, and right up to the last one", () => {
    const track = new Track();
    for (let i = 0; i <= 60; i++) track.add(i * 16, turning(i * 0.016));
    for (const t of [500, 503, 508, 511, 957, 960]) expect(bearing(track.at(t)!)).toBeCloseTo(t / 1000, 4);
  });
  it("takes the tremble out", () => {
    const track = new Track();
    const r = seeded(5);
    const raw: number[] = [];
    for (let i = 0; i <= 60; i++) {
      const a = bell(r) * 0.004;
      raw.push(a);
      track.add((i * 1000) / 60, turning(a));
    }
    const spread = (v: number[]) => Math.sqrt(v.reduce((s, x) => s + x * x, 0) / v.length);
    const smooth = Array.from({ length: 40 }, (_, i) => bearing(track.at(150 + (i * 1000) / 60)!));
    expect(spread(smooth)).toBeLessThan(spread(raw) * 0.6);
  });
  it("does not mind the two ways to write one and the same turn", () => {
    const track = new Track();
    for (let i = 0; i < 20; i++) {
      const q = turning(0.5);
      if (i % 2) q.set(-q.x, -q.y, -q.z, -q.w);
      track.add((i * 1000) / 60, q);
    }
    expect(Math.abs(track.at(200)!.dot(turning(0.5)))).toBeCloseTo(1, 6);
  });
  it("has no answer before the first reading, and the last one after a pause", () => {
    const track = new Track();
    expect(track.at(1000)).toBeNull();
    track.add(1000, turning(0.3));
    expect(bearing(track.at(9000)!)).toBeCloseTo(0.3);
  });
});

describe("the camera picture on the screen", () => {
  it("fills the screen and is cut where it does not fit", () => {
    expect(pictureOn(390, 844, 720, 1280).long).toBeCloseTo(844);
    expect(pictureOn(390, 844, 1280, 720).long).toBeCloseTo((844 / 720) * 1280);
    expect(pictureOn(844, 390, 1280, 720).long).toBeCloseTo(844);
  });
  it("sees 63 degrees along the long side of a usual phone", () => {
    expect(fovOf(USUAL_LENS, pictureOn(720, 1280, 720, 1280))).toBeCloseTo(63);
  });
});

describe("lining up", () => {
  const guess: Fix = { x: 0, z: 0, high: 1.5, yaw: 0, tilt: 0, lens: USUAL_LENS };
  /** Metres he would be drawn beside his place, ten metres up the street. */
  const beside = (f: Fix, at = { x: 3, z: -14 }) => {
    const q = heldAt(truth, at);
    const a = project(f, q, 200, { ...at, y: 201 }, screen);
    const b = project(truth, q, 200, { ...at, y: 201 }, screen)!;
    return a ? (Math.hypot(a.x - b.x, a.y - b.y) / (truth.lens * screen.long)) * Math.hypot(at.x - truth.x, at.z - truth.z) : Infinity;
  };

  it("faces the right way after one corner, if he knows where he stands", () => {
    const f = solve({ ...truth, yaw: truth.yaw + 0.6 }, SETTLED, [pin(corners[1])], flat);
    expect(f.yaw).toBeCloseTo(truth.yaw, 3);
    expect(Math.hypot(f.x - truth.x, f.z - truth.z)).toBeLessThan(0.02);
  });
  it("finds the spot, the direction and the lens from corners all round", () => {
    const f = solve(guess, ROUGHLY, corners.map((c) => pin(c)), flat);
    expect(Math.hypot(f.x - truth.x, f.z - truth.z)).toBeLessThan(0.25);
    expect(Math.abs(f.yaw - truth.yaw)).toBeLessThan(0.6 * RAD);
    expect(beside(f)).toBeLessThan(0.12);
    expect(Math.max(...misses(f, corners.map((c) => pin(c)), flat))).toBeLessThan(0.4);
  });
  it("finds the way round however far off the first guess was", () => {
    const pins = corners.slice(0, 4).map((c) => pin(c));
    for (const yaw of [-1.5, -0.8, 0, 1.5, 2.4]) {
      const f = solve({ ...guess, yaw }, ROUGHLY, pins, flat);
      expect(Math.abs(Math.atan2(Math.sin(f.yaw - truth.yaw), Math.cos(f.yaw - truth.yaw)))).toBeLessThan(1 * RAD);
    }
  });
  it("puts him within a few steps of a hand's width when map and finger are a little wrong", () => {
    const r = seeded(11);
    const off: number[] = [];
    for (let i = 0; i < 60; i++) {
      const pins = corners.slice(0, 4).map((c) => pin(c, { off: [bell(r) * 0.25, bell(r) * 0.25], slip: bell(r) * 4 }));
      const start = { ...guess, x: truth.x + bell(r) * 2.5, z: truth.z + bell(r) * 2.5 };
      off.push(beside(solve(start, ROUGHLY, pins, flat)));
    }
    off.sort((a, b) => a - b);
    expect(off[30]).toBeLessThan(0.3);
    expect(off[54]).toBeLessThan(0.55);
  });
  it("leaves out the line that sits on the neighbour's corner, and none when all are right", () => {
    const r = seeded(5);
    const slightly = (c: (typeof corners)[0]) => pin(c, { off: [bell(r) * 0.25, bell(r) * 0.25], slip: bell(r) * 4 });
    const start = { ...guess, x: truth.x + 2, z: truth.z - 1.5 };
    const groups = (pins: Pin[]) => agreeing(pins, (some) => misfit(solve(start, ROUGHLY, some, flat), start, ROUGHLY, some, flat));
    for (let i = 0; i < 20; i++) {
      const pins = corners.map(slightly);
      expect(groups(pins)).toEqual([pins]);
    }
    let open = 0;
    // They took the line of one corner and put it where another one is.
    for (const k of [0, 1, 2, 3]) {
      const pins = corners.map(slightly);
      const other = { ...corners[k], x: corners[k].x + 7, z: corners[k].z + 4 };
      pins[k] = { ...pins[k], x: other.x, z: other.z };
      expect(groups(pins)).toEqual([pins.filter((_, i) => i !== k)]);
      // Of three, any two agree. Unless one pair puts them far from their spot, it is still open which one is wrong.
      const three = [pins[k], ...pins.filter((_, i) => i !== k).slice(0, 2)];
      const maybe = groups(three);
      if (maybe.length > 1) open++;
      expect(maybe[0].length).toBe(2);
    }
    expect(open).toBeGreaterThan(1);
    expect(groups([])).toEqual([[]]);
  });
  it("knows how far apart two answers show him, and which corner tells them apart", () => {
    const f = { ...truth };
    expect(between(f, f)).toBe(0);
    expect(between(f, { ...f, yaw: f.yaw + 0.1 })).toBeCloseTo(1.2, 5);
    expect(between(f, { ...f, x: f.x + 1, z: f.z + 1 })).toBeCloseTo(1, 5);
    // A step to the east changes where a corner in the north is seen, but not one in the east.
    const east = { ...f, x: f.x + 1 };
    expect(differs(f, east, { x: f.x, z: f.z - 20 })).toBeGreaterThan(2);
    expect(differs(f, east, { x: f.x + 20, z: f.z })).toBeCloseTo(0, 5);
    expect(differs(f, { ...f, yaw: f.yaw + 2 * Math.PI }, { x: f.x, z: f.z - 20 })).toBeCloseTo(0, 5);
  });
  it("knows how far beside its corner a line may be, and what pulling it would tell", () => {
    const r = seeded(77);
    const before: Fix = { ...truth, x: truth.x + 1.2, z: truth.z - 0.7, yaw: truth.yaw + 0.03, lens: USUAL_LENS };
    const pins = [pin(corners[0])];
    const fix = solve(before, ROUGHLY, pins, flat);
    const c = doubt(fix, before, ROUGHLY, pins, flat);
    // Many phones that are held as well as this one could be, drawn at random.
    const root = c.map((row) => row.map(() => 0));
    for (let i = 0; i < 6; i++) for (let j = 0; j <= i; j++) {
      const v = c[i][j] - root[i].slice(0, j).reduce((s, a, k) => s + a * root[j][k], 0);
      root[i][j] = i === j ? Math.sqrt(v) : v / root[j][j];
    }
    const others = Array.from({ length: 6000 }, () => {
      const z = Array.from({ length: 6 }, () => bell(r));
      const d = root.map((row) => row.reduce((s, a, k) => s + a * z[k], 0));
      return { x: fix.x + d[0], z: fix.z + d[1], yaw: fix.yaw + d[3] };
    });
    for (const at of corners.slice(1).filter((o) => Math.hypot(o.x - fix.x, o.z - fix.z) > 12)) {
      const way = (f: { x: number; z: number; yaw: number }) => Math.atan2(at.x - f.x, f.z - at.z) + f.yaw;
      const off = others.map((f) => Math.atan2(Math.sin(way(f) - way(fix)), Math.cos(way(f) - way(fix))));
      const spread = Math.sqrt(off.reduce((s, a) => s + a * a, 0) / off.length);
      expect(astray(c, fix, at) / spread, `${at.x}, ${at.z}`).toBeGreaterThan(0.9);
      expect(astray(c, fix, at) / spread, `${at.x}, ${at.z}`).toBeLessThan(1.1);
      const gain = offBy(c) ** 2 - offBy(doubt(fix, before, ROUGHLY, [...pins, pin(at, { foot: false, aim: at })], flat)) ** 2;
      expect(helps(c, fix, at) / gain, `${at.x}, ${at.z}`).toBeGreaterThan(0.8);
      expect(helps(c, fix, at) / gain, `${at.x}, ${at.z}`).toBeLessThan(1.25);
    }
    // The one that has been pulled is where it belongs, although neither the spot nor north is known well.
    expect(astray(c, fix, corners[0])).toBeLessThan(2.2 * RAD);
    expect(Math.sqrt(c[3][3])).toBeGreaterThan(8 * RAD);
  });
  it("does not let a wrong eaves height tip the picture", () => {
    const high = pin(corners[0], { foot: false });
    const f = solve({ ...truth }, ROUGHLY, [{ ...high, y: high.y + 4 }], flat);
    expect(Math.abs(f.tilt - truth.tilt)).toBeLessThan(0.05 * RAD);
    expect(beside(f)).toBeLessThan(0.05);
  });
  it("puts his feet on the ground when the phone is held higher than thought", () => {
    const wrong = { ...truth, high: 1.25 };
    const feet = { x: 3, z: -14 };
    /** metres above or below the ground he would seem to stand */
    const floats = (f: Fix) => {
      const q = heldAt(truth, feet);
      const [a, b] = [f, truth].map((x) => project(x, q, 200, { ...feet, y: 200 }, screen)!.y);
      return (Math.abs(a - b) / (truth.lens * screen.long)) * 12;
    };
    const f = solve(wrong, ROUGHLY, [corners[0], corners[1], { x: 1, z: -6 }].map((c) => pin(c)), flat);
    expect(floats(wrong)).toBeGreaterThan(0.2);
    expect(floats(f)).toBeLessThan(0.1);
  });
  it("only turns when somebody corrects the drift later", () => {
    const drifted = { ...truth, yaw: truth.yaw + 4 * RAD };
    const f = solve(drifted, SETTLED, [pin(corners[2])], flat);
    expect(Math.abs(f.yaw - truth.yaw)).toBeLessThan(0.05 * RAD);
    expect(Math.hypot(f.x - truth.x, f.z - truth.z)).toBeLessThan(0.05);
    expect(Math.abs(f.lens - truth.lens)).toBeLessThan(0.002);
  });
  it("stays where it was when nothing has been pinned", () => {
    expect(solve(guess, ROUGHLY, [], flat)).toEqual(guess);
  });
  it("draws nothing that is behind the phone", () => {
    const q = heldAt(truth, corners[0]);
    expect(project(truth, q, 200, { x: 3, y: 200, z: 20 }, screen)).toBeNull();
  });
});
