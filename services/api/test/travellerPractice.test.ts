import { describe, it, expect, vi, afterAll, beforeAll } from "vitest";
import fs from "node:fs/promises";
import { haversineMeters } from "@rundown/shared";
import { emptyMemory, Memory, MOVES, OBSTACLES, type MoveId, type World } from "@rundown/rungent-ai/traveller";
import { areaFor } from "../src/traveller/area";
import { exam, knowsHimself, makeExercises, makeWalks, selfError, skillsOnly, takeTrip, type Trip } from "../src/traveller/practice";
import { trainedMemory } from "../src/traveller/store";

// Read when area.ts is loaded, so it has to be there before the imports above run.
const dir = await vi.hoisted(async () => {
  const { mkdtempSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  return (process.env.TRAVELLER_DATA_DIR = mkdtempSync(`${tmpdir()}/traveller-practice-`));
});
afterAll(() => fs.rm(dir, { recursive: true, force: true }));

const KINDS = Object.keys(OBSTACLES);
let prague: World;
let exercises: Trip[];

// The piece of Prague that comes with the code, so nothing is fetched here.
beforeAll(async () => {
  prague = (await areaFor([{ lat: 50.0875, lng: 14.4213 }, { lat: 50.0897, lng: 14.3985 }], () => {}, 100)).world;
  exercises = makeExercises(prague, KINDS.length, 9_000_000, true);
}, 120_000);

describe("practice", () => {
  it("puts every kind of thing in his way once, a little ahead of him", () => {
    expect(exercises.map((t) => t.obstacles.map((o) => o.kind)).flat().sort()).toEqual([...KINDS].sort());
    const { frame } = prague.map;
    for (const t of exercises) {
      const thing = frame.toLatLng(t.obstacles[0]);
      for (const end of [t.from, t.to]) {
        const far = haversineMeters(end, thing);
        expect(far, t.obstacles[0].kind).toBeGreaterThan(3);
        expect(far, t.obstacles[0].kind).toBeLessThan(60);
      }
    }
  });

  it("can be done by somebody who knows himself, and is taken the same way every time", () => {
    for (const t of exercises) {
      const [once, again] = [0, 1].map(() => takeTrip(prague, t, new Memory(knowsHimself())));
      expect(once.arrived, t.obstacles[0].kind).toBe(true);
      expect(again).toEqual(once);
    }
  });

  it("teaches him about his own body", () => {
    const memory = new Memory(emptyMemory());
    let tries = 0;
    for (const t of exercises) tries += takeTrip(prague, t, memory).tries;
    expect(tries).toBeGreaterThan(3);
    expect(Object.values(memory.data.skills).reduce((n, s) => n + s.tries, 0)).toBe(tries);
  });

  it("gives long walks with nothing in the way", () => {
    const walks = makeWalks(prague, 3, 8_000_000);
    expect(walks).toHaveLength(3);
    for (const t of walks) {
      expect(t.obstacles).toEqual([]);
      expect(haversineMeters(t.from, t.to)).toBeGreaterThan(110);
    }
  });

  it("measures how well he knows himself", () => {
    expect(selfError(knowsHimself())).toBeLessThan(0.0001);
    expect(selfError(emptyMemory())).toBeGreaterThan(0.1);
  });

  it("does not let one question of the exam help with the next", () => {
    const memory = emptyMemory();
    const before = structuredClone(memory);
    const marks = exam(prague, exercises.slice(0, 3), [], memory);
    expect(marks.arrived).toBe(1);
    expect(memory).toEqual(before);
  });

  it("keeps skills and leaves places and people behind", () => {
    const m = new Memory(emptyMemory());
    m.learnMove("climb", 2.5, 0, false, 9);
    m.learnPlace("way:1", 60, "a wall", { blockedForMs: 60_000, where: "Mill Lane" });
    m.meet("p1", "Eva", "public", 0.5, "gave me an apple");
    const kept = skillsOnly(m.data);
    expect(kept.skills?.climb?.tries).toBe(1);
    expect(JSON.stringify(kept)).not.toMatch(/way:1|Mill Lane|Eva|apple/);
  });
});

describe("the memory that comes with the code", () => {
  it("knows this body far better than a newcomer does", async () => {
    const trained = await trainedMemory();
    expect(trained).not.toBeNull();
    expect(selfError(trained!)).toBeLessThan(selfError(emptyMemory()) / 2);
    const practised = new Memory(trained!);
    const fresh = new Memory();
    const off = (m: Memory, id: MoveId) => Math.abs(m.believedLimit(id) - MOVES[id].trueLimit) / MOVES[id].trueLimit;
    const moves = (Object.keys(MOVES) as MoveId[]).filter((id) => id !== "wade");
    const mean = (m: Memory) => moves.reduce((n, id) => n + off(m, id), 0) / moves.length;
    expect(mean(practised)).toBeLessThan(mean(fresh) / 2);
  });

  it("holds no places and no people", async () => {
    const trained = (await trainedMemory())!;
    expect(trained.places).toEqual({});
    expect(trained.people).toEqual({});
    expect(trained.trips).toEqual([]);
  });
});
