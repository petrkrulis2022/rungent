/** The drawn town comes and goes in pieces while he crosses a real one. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as THREE from "three";
import type { Pieces, Plan, Scene } from "@rundown/traveller";
import { City, type Supply } from "../src/traveller/stage/city";
import { PlanLine } from "../src/traveller/stage/planline";

const SIZE = 384;
/** A town 20 pieces long and 3 deep. One of them is missing: there is nothing to draw. */
const PIECES: Pieces = { minX: 0, minZ: 0, size: SIZE, cols: 20, rows: 3, has: "1".repeat(60).replace(/^1/, "0") };
/** The ground climbs a metre in a hundred to the east. */
const height = (x: number) => 200 + x * 0.01;

/** One house in the middle of every piece, and one on its eastern edge that also stands in the next. */
function piece(i: number, j: number): Scene {
  const [x0, z0] = [i * SIZE, j * SIZE];
  const n = SIZE / 2 + 5;
  const raw = Buffer.alloc(n * n * 2);
  for (let k = 0; k < n * n; k++) raw.writeUInt16LE(Math.round((height(x0 - 4 + (k % n) * 2) - 190) / 0.02), k * 2);
  const house = (x: number, z: number, own: boolean) => ({ o: [x, z, x + 20, z, x + 20, z + 20, x, z + 20], y: height(x), min: 0, h: 12, roof: "flat", rh: 0, ...(own ? {} : { n: 1 as const }) });
  return {
    id: "town",
    origin: { lat: 50, lng: 14 },
    core: [x0, z0, x0 + SIZE, z0 + SIZE],
    ground: { minX: x0 - 4, minZ: z0 - 4, step: 2, cols: n, rows: n, base: 190, data: raw.toString("base64") },
    buildings: [house(x0 + 180, z0 + 180, true), house(x0 + SIZE - 12, z0 + 60, true), ...(i ? [house(x0 - 12, z0 + 60, false)] : [])],
    ways: [{ k: "road", p: [x0, height(x0), z0 + 40, x0 + SIZE, height(x0 + SIZE), z0 + 40], w: 6, s: "asphalt" }],
    squares: [],
    decks: [],
    green: [{ o: [x0, z0 + 300, x0 + 100, z0 + 300, x0 + 100, z0 + 380, x0, z0 + 380], k: "wood" }],
    water: [{ o: [x0, z0 + 230, x0 + SIZE, z0 + 230, x0 + SIZE, z0 + 260, x0, z0 + 260], y: 190, at: [height(x0) - 3, height(x0 + SIZE) - 3, height(x0) - 3, height(x0 + SIZE) - 3] }],
    walls: [],
    trees: [x0 + 50, 0, z0 + 50, 0],
    props: [{ k: "lamp", x: x0 + 60, y: height(x0 + 60), z: z0 + 46, h: 0 }],
    labels: [],
    bridges: [],
  } as unknown as Scene;
}

/** A canvas that takes every stroke and shows nothing. */
const paper = () => {
  const ink: unknown = new Proxy(() => ink, { get: (_, k) => (k === Symbol.toPrimitive ? () => 0 : ink), set: () => true });
  return { width: 0, height: 0, getContext: () => ink };
};
beforeEach(() => void vi.stubGlobal("document", { createElement: paper }));
afterEach(() => void vi.unstubAllGlobals());

function supply(more: Partial<Supply> = {}) {
  const asked: string[] = [];
  return { asked, from: { pieces: PIECES, piece: async (i: number, j: number) => (asked.push(`${i},${j}`), piece(i, j)), ...more } satisfies Supply };
}
const eye = new THREE.Vector3();
/** He is there for a while: so many pictures are drawn. */
async function stay(city: City, x: number, z: number, pictures = 400) {
  for (let i = 0; i < pictures; i++) {
    city.update(i / 60, x, height(x), z, eye.set(x, height(x) + 3, z + 5));
    if (i % 4 === 0) await new Promise((r) => setTimeout(r, 0));
  }
}
const open = (from: Supply, x = 700, z = 570) => City.open(from, x, z, { detail: 0.5, shadowPx: 256 }, () => {});

describe("the drawn town", () => {
  it("shows itself as soon as the houses around him stand, and fetches the rest while he is there", async () => {
    const { asked, from } = supply();
    const city = await open(from);
    expect(asked).toContain("1,1");
    expect(asked).not.toContain("4,1");
    expect(city.surface.has(700, 570)).toBe(true);
    expect(city.surface.at(700, 570, 207).y).toBeCloseTo(207, 1);
    await stay(city, 700, 570);
    expect(asked).toContain("4,1");
    expect(asked).not.toContain("8,1");
    expect(asked).not.toContain("0,0");
    expect(new Set(asked).size).toBe(asked.length);
    city.dispose();
  });

  it("goes with him: new streets in time, old ones away, and back again when he returns", async () => {
    const { asked, from } = supply();
    const city = await open(from);
    for (let x = 700; x < 6000; x += 90) {
      await stay(city, x, 570, 12);
      expect(city.surface.has(x + 250, 570), `the street ahead at ${x} m`).toBe(true);
    }
    expect(city.surface.has(700, 570)).toBe(false);
    // Where nothing is drawn he stands as high as he says.
    expect(city.surface.at(700, 570, 123.4)).toEqual({ y: 123.4, stair: null });
    const before = asked.length;
    await stay(city, 900, 570);
    expect(city.surface.has(700, 570)).toBe(true);
    expect(asked.length).toBeGreaterThan(before);
    city.dispose();
  });

  it("gives back the memory of what is gone, but not the lamp that all of them share", async () => {
    const { from } = supply();
    const city = await open(from);
    await stay(city, 700, 570);
    const gone: string[] = [];
    city.group.traverse((o) => o instanceof THREE.Mesh && o.geometry.addEventListener("dispose", () => gone.push(o.name)));
    await stay(city, 6900, 570);
    expect(gone).toEqual(expect.arrayContaining(["walls", "roofs", "far ground", "water"]));
    expect(gone).not.toContain("lamp");
    expect(gone).not.toContain("trees");
    city.dispose();
  });

  it("does not look through a house that belongs to the piece next door", async () => {
    const { from } = supply();
    const city = await open(from);
    // The house on the edge between 1,1 and 2,1 stands from x = 756 to 776.
    expect(city.sight(790, 208, 454, 770, 208, 454)).toBeLessThan(1);
    expect(city.sight(790, 208, 454, 790, 208, 500)).toBe(1);
    const walls = city.masks.children.flatMap((g) => g.children).length;
    expect(walls).toBeGreaterThan(3);
    city.dispose();
  });

  it("asks again when a piece did not arrive, and says so when none does", async () => {
    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => (now += 0.4));
    let bad = 2;
    const { from } = supply({ piece: async (i, j) => { if (bad-- > 0) throw new Error("lost"); return piece(i, j); } });
    const city = await open(from);
    expect(city.surface.has(700, 570)).toBe(true);
    city.dispose();
    await expect(open({ pieces: PIECES, piece: () => Promise.reject(new Error("gone")) })).rejects.toThrow("The map did not load.");
    vi.restoreAllMocks();
  });

  it("puts a street on the screen only when the graphics card has it", async () => {
    const { from } = supply();
    const city = await open(from);
    let ready = false;
    city.prepare = () => () => ready;
    await stay(city, 700, 570);
    const shown = () => city.masks.children.length;
    const before = shown();
    await stay(city, 2000, 570, 200);
    expect(shown()).toBeLessThanOrEqual(before);
    ready = true;
    await stay(city, 2000, 570);
    expect(shown()).toBeGreaterThan(before);
    city.dispose();
  });
});

describe("the line of his way", () => {
  const plan = { version: 1, legs: [{ mode: "car", pts: Array.from({ length: 70 }, (_, i) => [i * 100 + 400, height(i * 100 + 400) + 5, 440]) }] } as unknown as Plan;

  it("lies on the street as far as there is one, and comes along", async () => {
    const { from } = supply();
    const city = await open(from);
    await stay(city, 700, 570);
    const line = new PlanLine();
    line.set(plan, city.surface);
    const laid = () => line.group.children.filter((o): o is THREE.Mesh<THREE.BufferGeometry> => o instanceof THREE.Mesh);
    for (let i = 0; i < 30; i++) line.update(i, 700, 440, 1, 1);
    const reach = () => laid().map((m) => { const p = m.geometry.getAttribute("position"); return [p.getX(0), p.getX(p.count - 1)]; });
    expect(reach().length).toBeGreaterThan(4);
    expect(Math.max(...reach().flat())).toBeLessThan(2400);
    // The plan is five metres too high here. The line lies on the ground all the same.
    for (const m of laid()) { const p = m.geometry.getAttribute("position"); for (let i = 0; i < p.count; i += 7) expect(p.getY(i) - height(p.getX(i))).toBeCloseTo(0.035, 1); }
    expect(line.hasGoal).toBe(true);
    expect(line.goal.x).toBeCloseTo(7300);

    await stay(city, 5600, 570);
    for (let i = 0; i < 40; i++) line.update(i, 5600, 440, 1, 1);
    expect(Math.min(...reach().flat())).toBeGreaterThan(3500);
    expect(Math.max(...reach().flat())).toBeCloseTo(6900, -3);
    line.set(null, city.surface);
    expect(laid()).toHaveLength(0);
    expect(line.hasGoal).toBe(false);
    line.dispose();
    city.dispose();
  });
});
