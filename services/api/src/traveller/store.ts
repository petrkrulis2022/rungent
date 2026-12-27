/**
 * What survives a restart: the traveller's memory, and a log of every decision
 * with how it turned out. The log is the raw material for training a model of
 * its own one day, so each line says who decided (`by`): rows written by Claude
 * must stay out of any set used to train another model.
 */
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { emptyMemory, Memory, type Decision, type MemoryData } from "@rundown/rungent-ai/traveller";
import { DATA_DIR } from "./area.js";

const MEMORY = path.join(DATA_DIR, "memory.json");
const LOCK = path.join(DATA_DIR, "memory.lock");
const LOG = path.join(DATA_DIR, "decisions.jsonl");
const TRAINED = path.join(path.dirname(fileURLToPath(import.meta.url)), "trained.json");

/** Skills from practice, without any places: what a newcomer brings to a strange city. */
export async function trainedMemory(): Promise<MemoryData | null> {
  try {
    const t = JSON.parse(await fs.readFile(TRAINED, "utf8")) as Partial<MemoryData>;
    return { ...emptyMemory(), skills: t.skills ?? {}, pace: t.pace ?? {}, modes: t.modes ?? {}, crossings: t.crossings ?? {}, lessons: t.lessons ?? [] };
  } catch {
    return null;
  }
}

let mine = false;

/**
 * Two servers writing one memory would each undo what the other learned. The first
 * one keeps it; a second one runs on a copy and saves nothing.
 */
async function claim(): Promise<boolean> {
  await fs.mkdir(DATA_DIR, { recursive: true });
  const holder = Number(await fs.readFile(LOCK, "utf8").catch(() => ""));
  if (holder && holder !== process.pid) {
    try {
      process.kill(holder, 0); // only asks whether it is running
      console.warn(`[traveller] another server (process ${holder}) keeps his memory in ${DATA_DIR}. This one remembers nothing after it stops.`);
      return false;
    } catch {
      // it is gone and left its note behind
    }
  }
  await fs.writeFile(LOCK, String(process.pid));
  return true;
}

export async function letGo(): Promise<void> {
  await writing;
  if (mine) await fs.rm(LOCK, { force: true });
  mine = false;
}

export async function loadMemory(): Promise<{ memory: Memory; born: "remembered" | "trained" | "new" }> {
  mine = await claim();
  const text = await fs.readFile(MEMORY, "utf8").catch(() => null);
  if (text !== null) {
    try {
      const data = JSON.parse(text) as MemoryData;
      if (data?.version !== 1) throw new Error("it was written by another version");
      const memory = new Memory({ ...emptyMemory(), ...data });
      memory.reopen(); // whatever shut a street last time did not survive the restart
      return { memory, born: "remembered" };
    } catch (e) {
      const aside = `${MEMORY}.unreadable-${Date.now()}`;
      if (mine) await fs.rename(MEMORY, aside).catch(() => {});
      console.error(`[traveller] could not read his memory (${e instanceof Error ? e.message : e}). He starts afresh; the old file is kept as ${path.basename(aside)}.`);
    }
  }
  const trained = await trainedMemory();
  return { memory: new Memory(trained ?? emptyMemory()), born: trained ? "trained" : "new" };
}

let writing: Promise<unknown> = Promise.resolve();

export function saveMemory(m: Memory): Promise<unknown> {
  if (!mine) return writing;
  const text = JSON.stringify(m.data);
  writing = writing
    .then(async () => {
      await fs.mkdir(DATA_DIR, { recursive: true });
      await fs.writeFile(`${MEMORY}.part`, text);
      await fs.rename(`${MEMORY}.part`, MEMORY);
    })
    .catch((e) => console.error("[traveller] could not save memory:", e));
  return writing;
}

export function logDecisions(rows: Array<Decision & { at: string; mission?: string }>): void {
  if (!rows.length || !mine) return;
  writing = writing
    .then(async () => {
      await fs.mkdir(DATA_DIR, { recursive: true });
      await fs.appendFile(LOG, rows.map((r) => `${JSON.stringify(r)}\n`).join(""));
    })
    .catch((e) => console.error("[traveller] could not write the decision log:", e));
}
