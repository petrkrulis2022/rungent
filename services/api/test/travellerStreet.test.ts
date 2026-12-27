/** Somebody stands in a real street and watches him through their phone: the door they come in by, and what he does for them. */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { Frame, type Message, type Scene } from "@rundown/rungent-ai/traveller";

const dir = await vi.hoisted(async () => {
  const { mkdtempSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  for (const k of ["ANTHROPIC_API_KEY", "CALLE_API_KEY", "TWILIO_ACCOUNT_SID", "PHONE_ALLOWED_NUMBERS", "TRAVELLER_START"]) delete process.env[k];
  return (process.env.TRAVELLER_DATA_DIR = mkdtempSync(`${tmpdir()}/traveller-street-`));
});

import { openGate, type Gate } from "../src/traveller/gate";
import { travellerRoutes } from "../src/traveller/routes";

const KEY = "a-key-for-this-test-only";
/** On the pavement of Křižovnická, by the Klementinum. */
const CORNER = { lat: 50.08645, lng: 14.41535 };
const PHONE = "phone-1";

/** The computer at home, and the door for phones. Both lead to the same one Rungent. */
const home = http.createServer(async (req, res) => {
  if (await travellerRoutes(req, res)) return;
  res.writeHead(404).end("{}");
});
let homePort = 0;
let gate: Gate;
let cookie = "";

interface Answer {
  status: number;
  headers: http.IncomingHttpHeaders;
  text: string;
  body: any;
}
/** Straight from the socket: `fetch` would tidy up a crooked path before it sends it. */
const ask = (port: number, method: string, path: string, { body, headers = {} }: { body?: unknown; headers?: Record<string, string> } = {}) =>
  new Promise<Answer>((done, fail) => {
    const req = http.request({ port, host: "127.0.0.1", method, path, headers: { ...(body === undefined ? {} : { "Content-Type": "application/json" }), ...headers } }, (res) => {
      let text = "";
      res.setEncoding("utf8");
      res.on("data", (c) => (text += c));
      res.on("end", () => {
        let parsed: unknown = null;
        try {
          parsed = JSON.parse(text);
        } catch {
          // a page, not an answer
        }
        done({ status: res.statusCode!, headers: res.headers, text, body: parsed });
      });
    });
    req.on("error", fail);
    req.end(body === undefined ? undefined : JSON.stringify(body));
  });
const phone = (method: string, order: string, body?: unknown, headers: Record<string, string> = {}) => ask(gate.port, method, `/scenario-api/traveller/${order}`, { body, headers: { cookie, ...headers } });
const desk = (order: string, body: unknown = {}) => ask(homePort, "POST", `/traveller/${order}`, { body });
const joins = (more: object = {}) => phone("POST", "player", { id: PHONE, name: "Player", ...CORNER, street: true, ...more });

/** What somebody at the computer sees. */
function watch() {
  const got: Message[] = [];
  const req = http.get(`http://127.0.0.1:${homePort}/traveller/stream`, (res) => {
    let rest = "";
    res.setEncoding("utf8");
    res.on("data", (c: string) => {
      const parts = (rest + c).split("\n\n");
      rest = parts.pop()!;
      for (const p of parts) if (p.startsWith("data: ")) got.push(JSON.parse(p.slice(6)));
    });
    res.on("error", () => {});
  });
  req.on("error", () => {});
  return { last: <T extends Message["type"]>(type: T) => got.filter((m): m is Extract<Message, { type: T }> => m.type === type).at(-1), close: () => req.destroy() };
}
const until = async (ok: () => unknown, ms = 15_000) => {
  const end = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > end) throw new Error("It did not happen in time.");
    await new Promise((r) => setTimeout(r, 40));
  }
};

let tv: ReturnType<typeof watch>;
beforeAll(async () => {
  vi.stubGlobal("fetch", async () => {
    throw new Error("no network in tests");
  });
  await fs.mkdir(`${dir}/page/assets`, { recursive: true });
  await fs.writeFile(`${dir}/page/street.html`, "<!doctype html><title>Street</title>");
  await fs.writeFile(`${dir}/page/assets/main-abc.js`, `console.log("hello");${" ".repeat(500)}`);
  await fs.writeFile(`${dir}/page/notes.txt`, "not for anybody");
  await fs.writeFile(`${dir}/secret.json`, "{}");
  gate = await openGate({ port: 0, key: KEY, dir: `${dir}/page` });
  await new Promise<void>((r) => home.listen(0, "127.0.0.1", r));
  homePort = (home.address() as AddressInfo).port;
  tv = watch();
  await until(() => tv.last("hello") && tv.last("tick"), 60_000);
}, 70_000);
afterAll(async () => {
  tv.close();
  home.closeAllConnections();
  await Promise.all([gate.close(), new Promise((r) => home.close(r))]);
  vi.unstubAllGlobals();
  await fs.rm(dir, { recursive: true, force: true });
});

describe("the door for phones", () => {
  it("shows the built page to anybody and nothing else from this computer", async () => {
    for (const path of ["/", "/street.html", "/street.html?x=1"]) {
      const r = await ask(gate.port, "GET", path);
      expect(r.status).toBe(200);
      expect(r.text).toContain("<title>Street</title>");
      expect(r.headers["content-security-policy"]).toContain("default-src 'none'");
      expect(r.headers["permissions-policy"]).toContain("microphone=()");
      expect(r.headers["cache-control"]).toBe("no-store");
    }
    const js = await ask(gate.port, "GET", "/assets/main-abc.js");
    expect(js).toMatchObject({ status: 200, headers: { "content-type": "text/javascript; charset=utf-8", "cache-control": expect.stringContaining("immutable") } });
    expect((await ask(gate.port, "HEAD", "/assets/main-abc.js")).text).toBe("");
    for (const path of ["/notes.txt", "/secret.json", "/../secret.json", "/assets/../../secret.json", "/..%2fsecret.json", "/%2e%2e/secret.json", "//secret.json", "/assets", "/.env", "/traveller/scene", "http://x/street.html"])
      expect((await ask(gate.port, "GET", path)).status, path).toBe(404);
    expect((await ask(gate.port, "DELETE", "/street.html")).status).toBe(404);
  });

  it("lets nobody near him without the key from the link", async () => {
    for (const [method, order] of [["GET", "stream"], ["GET", "scene"], ["POST", "pass"], ["POST", "street"], ["POST", "stop"]]) expect((await phone(method, order)).status, order).toBe(403);
    expect((await phone("GET", "scene", undefined, { cookie: "street=made-up" })).status).toBe(403);
    expect((await ask(gate.port, "POST", "/enter", { body: { k: "a-key-for-this-test-onlx" } })).status).toBe(403);
    expect((await ask(gate.port, "POST", "/enter", { body: { k: 7 } })).status).toBe(403);
    expect((await ask(gate.port, "POST", "/enter", { body: { k: KEY }, headers: { origin: "https://elsewhere.example" } })).status).toBe(403);
    const r = await ask(gate.port, "POST", "/enter", { body: { k: KEY }, headers: { origin: `http://127.0.0.1:${gate.port}` } });
    expect(r.status).toBe(200);
    const [set] = r.headers["set-cookie"]!;
    for (const word of ["HttpOnly", "Secure", "SameSite=Strict"]) expect(set).toContain(word);
    expect(set).not.toContain(KEY);
    cookie = set.split(";")[0];
    expect((await phone("GET", "scene?near=50.08645,14.41535&r=60")).status).toBe(200);
    // The page is loaded again: the key has left the address bar, the pass is still there. Without one the link is needed.
    expect((await ask(gate.port, "POST", "/enter", { body: {}, headers: { cookie } })).status).toBe(200);
    expect((await ask(gate.port, "POST", "/enter", { body: {} })).status).toBe(403);
    expect((await ask(gate.port, "POST", "/enter", { body: {}, headers: { cookie: "street=made-up" } })).status).toBe(403);
    expect((await ask(gate.port, "POST", "/enter", { body: { k: null }, headers: { cookie } })).status).toBe(403);
  });

  it("passes on only what the page needs", async () => {
    for (const [method, order] of [["POST", "call"], ["GET", "call"], ["GET", "places"], ["POST", "forget"], ["POST", "tell"], ["POST", "go"], ["POST", "place"], ["POST", "speed"], ["GET", "stop"], ["PUT", "pass"]])
      expect((await phone(method, order, method === "POST" ? {} : undefined)).status, order).toBe(403);
    expect((await phone("POST", "stop", {}, { origin: "https://elsewhere.example" })).status).toBe(403);
    expect((await phone("GET", "scene/../call")).status).toBe(404);
  });

  it("gets slow for somebody who guesses", async () => {
    const answers = [];
    for (let i = 0; i < 14; i++) answers.push((await ask(gate.port, "POST", "/enter", { body: { k: `guess number ${i} of many` } })).status);
    expect(answers).toContain(429);
    expect(answers.filter((s) => s === 200)).toEqual([]);
  });

  it("does not open without a page or with a weak key", async () => {
    await expect(openGate({ port: 0, key: KEY, dir: `${dir}/page/assets` })).rejects.toThrow(/not built yet/);
    await expect(openGate({ port: 0, key: "short", dir: `${dir}/page` })).rejects.toThrow(/too short/);
  });
});

describe("somebody with a phone in the street", () => {
  const people = () => tv.last("tick")!.people;

  it("gets the piece of the map around them, just like the whole one", async () => {
    const { pieces } = tv.last("hello")!;
    const all = await Promise.all([...pieces.has].map(async (_, k) => (await ask(homePort, "GET", `/traveller/scene?piece=${k % pieces.cols},${Math.floor(k / pieces.cols)}`)).body as Scene));
    const houses = all.flatMap((s) => s.buildings.filter((b) => !b.n));
    const { status, body } = await phone("GET", "scene?near=50.08645,14.41535&r=200");
    const piece = body as Scene;
    expect(status).toBe(200);
    expect(piece.id).toBe(all[0].id);
    expect(piece.buildings.length).toBeGreaterThan(20);
    expect(piece.buildings.length).toBeLessThan(houses.length / 4);
    for (const b of piece.buildings.slice(0, 20)) expect(houses).toContainEqual(b);
    expect(piece.trees).toEqual([]);
    // The ground lies where it lay before.
    const at = (s: Scene, x: number, z: number) => {
      const g = s.ground;
      return g.base + Buffer.from(g.data, "base64").readUInt16LE((Math.round((z - g.minZ) / g.step) * g.cols + Math.round((x - g.minX) / g.step)) * 2) * 0.02;
    };
    const g = piece.ground;
    expect((g.cols - 1) * g.step).toBeGreaterThanOrEqual(400);
    expect((g.cols - 1) * g.step).toBeLessThan(420);
    for (const [i, j] of [[0, 0], [g.cols - 1, 0], [30, 50], [g.cols - 1, g.rows - 1]]) {
      const [x, z] = [g.minX + i * g.step, g.minZ + j * g.step];
      const there = all.find(({ core }) => x >= core![0] && x <= core![2] && z >= core![1] && z <= core![3])!;
      expect(Math.abs(at(piece, x, z) - at(there, x, z))).toBeLessThan(0.021);
    }
    expect((await phone("GET", "scene?near=48.2,16.37")).status).toBe(422);
    expect((await phone("GET", "scene?near=here,14.4")).status).toBe(400);
  });

  it("writes the names of the streets on the small map, for whoever looks for their own", async () => {
    const { labels, origin }: Scene = (await phone("GET", `scene?near=${CORNER.lat},${CORNER.lng}&r=200`)).body;
    const names = labels.filter((l) => l.kind === "street");
    expect(names.map((l) => l.name)).toEqual(expect.arrayContaining(["Křižovnická", "Karlova"]));
    const me = { x: (CORNER.lng - origin.lng) * 111_194.93 * Math.cos((origin.lat * Math.PI) / 180), z: -(CORNER.lat - origin.lat) * 111_194.93 };
    for (const l of names) expect(Math.hypot(l.x - me.x, l.z - me.z)).toBeLessThan(200);
    // A long street says its name again further along, but never twice in the same place.
    for (const [i, a] of names.entries()) for (const b of names.slice(i + 1)) if (a.name === b.name) expect(Math.hypot(a.x - b.x, a.z - b.z)).toBeGreaterThanOrEqual(70);
  });

  it("has a street without made-up people and cars, and a trip by car ends on foot", async () => {
    await desk("speed", { x: 8 });
    await desk("go", { to: "Prague Castle", by: "car" });
    await until(() => tv.last("tick")!.me.mode === "car", 30_000);
    expect(tv.last("tick")!.speed).toBe(8);
    expect(await phone("POST", "street", CORNER)).toMatchObject({ status: 200, body: { ok: true, scene: tv.last("hello")!.scene } });
    await joins();
    await until(() => tv.last("tick")!.me.mode === "foot" && !tv.last("tick")!.cars.length);
    const t = tv.last("tick")!;
    expect(t.vehicles).toEqual([]);
    expect(t.people.every((p) => p.name === "Player")).toBe(true);
    expect(t.speed).toBe(1);
    await desk("speed", { x: 8 });
    await until(() => tv.last("tick")!.t > t.t + 0.5);
    expect(tv.last("tick")!.speed).toBe(1);
  }, 45_000);

  it("sees him come round the corner, past them, and go", async () => {
    await joins();
    const { status, body } = await phone("POST", "pass", { id: PHONE, ...CORNER, headingDeg: 180 });
    expect(status).toBe(200);
    expect(body.hidden).toBe(true);
    expect(body.metres).toBeGreaterThan(15);
    expect(body.bearingDeg).toBeGreaterThanOrEqual(0);
    await until(() => tv.last("info")?.mission?.title === "Walk past you");
    expect(tv.last("info")!.mission!.tasks.join()).toMatch(/round the corner/);
    // He sets out where they cannot see him, and not on the other side of the town.
    const { lat, lng } = tv.last("info")!.at;
    const metres = Math.hypot((lat - CORNER.lat) * 111_320, (lng - CORNER.lng) * 71_400);
    expect(metres).toBeGreaterThan(12);
    expect(metres).toBeLessThan(160);
  });

  it("can have him come up to them", async () => {
    const before = tv.last("info")!.at;
    expect((await phone("POST", "pass", { id: PHONE, ...CORNER, meet: true })).status).toBe(200);
    await until(() => tv.last("info")?.mission?.title === "Come to you");
    expect(tv.last("info")!.mission!.tasks).toEqual([expect.stringMatching(/you/)]);
    // He was near already, so he sets out from where he is.
    const now = tv.last("info")!.at;
    expect(Math.hypot((now.lat - before.lat) * 111_320, (now.lng - before.lng) * 71_400)).toBeLessThan(8);
  });

  it("stands in front of a wall when their phone has them inside it", async () => {
    const { buildings, origin }: Scene = (await phone("GET", `scene?near=${CORNER.lat},${CORNER.lng}&r=60`)).body;
    const frame = new Frame(origin);
    const me = frame.toLocal(CORNER);
    // The nearest wall, and a spot half a metre behind it.
    const walls = buildings.flatMap(({ o }) =>
      Array.from({ length: o.length / 2 }, (_, i) => {
        const [ax, az, bx, bz] = [o[2 * i], o[2 * i + 1], o[(2 * i + 2) % o.length], o[(2 * i + 3) % o.length]];
        const t = Math.min(1, Math.max(0, ((me.x - ax) * (bx - ax) + (me.z - az) * (bz - az)) / ((bx - ax) ** 2 + (bz - az) ** 2 || 1)));
        const at = { x: ax + (bx - ax) * t, z: az + (bz - az) * t };
        return { ...at, d: Math.hypot(at.x - me.x, at.z - me.z) };
      })
    );
    const wall = walls.sort((a, b) => a.d - b.d)[0];
    const from = (p: { x: number; z: number }) => ((p.x - wall.x) * (me.x - wall.x) + (p.z - wall.z) * (me.z - wall.z)) / wall.d;
    const behind = { x: wall.x + ((wall.x - me.x) / wall.d) * 0.5, z: wall.z + ((wall.z - me.z) / wall.d) * 0.5 };
    // Only who is near him is shown to everybody else.
    expect((await desk("place", CORNER)).status).toBe(200);
    expect((await joins(frame.toLatLng(behind))).status).toBe(200);
    await until(() => people().some((p) => p.name === "Player" && Math.hypot(p.x - wall.x, p.z - wall.z) < 1));
    expect(from(behind)).toBeCloseTo(-0.5, 2);
    expect(from(people().find((p) => p.name === "Player")!)).toBeGreaterThan(0.15);
    await joins();
  });

  it("has to stand where there is a street", async () => {
    expect((await phone("POST", "pass", { id: PHONE })).status).toBe(400);
    expect((await phone("POST", "pass", { ...CORNER })).status).toBe(400);
  });

  it("gives the street back to everybody else a minute after the phone has gone", async () => {
    await joins();
    await until(() => !tv.last("tick")!.cars.length);
    const real = Date.now;
    const later = vi.spyOn(Date, "now").mockImplementation(() => real() + 61_000);
    try {
      await until(() => people().some((p) => p.name !== "Player") && tv.last("tick")!.vehicles.length === 2, 20_000);
    } finally {
      later.mockRestore();
    }
    // It comes back, and the street is quiet again.
    await joins();
    await until(() => !people().some((p) => p.name !== "Player") && !tv.last("tick")!.vehicles.length);
  }, 30_000);
});
