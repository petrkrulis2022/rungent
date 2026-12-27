import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import http from "node:http";
import type { AddressInfo } from "node:net";
import net from "node:net";
import type { Message, Traveller } from "@rundown/rungent-ai/traveller";

// Read when the modules are loaded, so it has to be set before the imports below run.
const dir = await vi.hoisted(async () => {
  const { mkdtempSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  for (const k of ["ANTHROPIC_API_KEY", "CALLE_API_KEY", "TWILIO_ACCOUNT_SID", "PHONE_ALLOWED_NUMBERS", "TRAVELLER_START"]) delete process.env[k];
  return (process.env.TRAVELLER_DATA_DIR = mkdtempSync(`${tmpdir()}/traveller-server-`));
});

import { travellerRoutes } from "../src/traveller/routes";
import { listenPlainly, type SelfReport } from "../src/traveller/brain";
import { timeLimit } from "../src/traveller/clock";
import { Session, withoutContacts } from "../src/traveller/session";

const BRIDGE = { lat: 50.0865, lng: 14.4114 };
const NUMBER = "+420 600 123 456";

const server = http.createServer(async (req, res) => {
  if (await travellerRoutes(req, res)) return;
  res.writeHead(404).end("{}");
});
let port = 0;
/** Everything the code tried to ask the outside world. */
const asked: string[] = [];
const realFetch = globalThis.fetch;

const send = async (method: string, path: string, body?: unknown) => {
  const res = await realFetch(`http://127.0.0.1:${port}/traveller/${path}`, { method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, headers: res.headers, body: (await res.json()) as any };
};
const post = (path: string, body: unknown = {}) => send("POST", path, body);

/** A viewer, and everything it was told. */
function watch() {
  const got: Message[] = [];
  const req = http.get(`http://127.0.0.1:${port}/traveller/stream`, (res) => {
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
  const of = <T extends Message["type"]>(type: T) => got.filter((m): m is Extract<Message, { type: T }> => m.type === type);
  return { got, of, last: <T extends Message["type"]>(type: T) => of(type).at(-1), close: () => req.destroy() };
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
  vi.stubGlobal("fetch", async (url: string | URL) => {
    asked.push(String(url));
    throw new Error("no network in tests");
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  port = (server.address() as AddressInfo).port;
  tv = watch();
  await until(() => tv.last("hello") && tv.last("tick"), 60_000);
}, 70_000);
afterAll(async () => {
  tv.close();
  server.closeAllConnections();
  await new Promise((r) => server.close(r));
  vi.unstubAllGlobals();
  await fs.rm(dir, { recursive: true, force: true });
});

describe("the traveller's server", () => {
  it("answers a request line that is no address, and lives on", async () => {
    const answer = await new Promise<string>((done) => {
      const s = net.connect(port, "127.0.0.1", () => s.write("GET // HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n"));
      let out = "";
      s.on("data", (d) => (out += d));
      s.on("close", () => done(out));
    });
    expect(answer).toMatch(/^HTTP\/1.1 400/);
    expect((await send("GET", "places")).status).toBe(200);
  });

  it("explains what is wrong with an order in plain words", async () => {
    for (const tasks of [[], [null], ["x"]]) {
      const r = await post("go", { tasks });
      expect(r.status).toBe(400);
      expect(r.body.error).toMatch(/at least one task/);
    }
    expect((await post("go", { to: { name: "x" } })).body.error).toMatch(/lat and lng/);
    expect((await post("go", { to: { name: "x", ...BRIDGE }, by: "rocket" })).body.error).toMatch(/foot, bike, car/);
  });

  it("travels from one place to another when it only gets their names", async () => {
    expect(await post("go", { from: "Klementinum", to: "Charles Bridge", by: "foot" })).toMatchObject({ status: 200 });
    await until(() => tv.last("info")?.mission?.title === "Get to Charles Bridge");
    const { at } = tv.last("info")!;
    expect(Math.abs(at.lat - 50.0864)).toBeLessThan(0.002);
    expect(Math.abs(at.lng - 14.4166)).toBeLessThan(0.003);
    expect(await post("go", { to: "Atlantis" })).toMatchObject({ status: 400, body: { error: "I do not know where Atlantis is." } });
    expect(tv.last("info")?.mission?.title).toBe("Get to Charles Bridge");
    await post("stop");
  }, 20_000);

  it("keeps to the time somebody gives him, and shows it beside the errand", async () => {
    const go = vi.spyOn(Session.prototype, "go");
    expect(await post("tell", { text: "Go to Prague Castle, then buy a coffee, in 90 minutes" })).toMatchObject({ status: 200, body: { unknown: [] } });
    await until(() => tv.last("info")?.mission?.title === "Go to Prague Castle, then buy a coffee");
    const { due } = tv.last("info")!.mission!;
    expect(due).toMatchObject({ by: "within 1.5 h", late: false });
    expect(due!.leftS).toBeGreaterThan(5300);
    // The café is one near the castle, not the one round the corner from here.
    const [castle, cafe] = go.mock.calls[0][0].tasks.map((x) => x.place);
    go.mockRestore();
    expect(castle.name).toBe("Prague Castle");
    expect(Math.hypot((castle.at.lat - cafe.at.lat) * 111_000, (castle.at.lng - cafe.at.lng) * 71_000), cafe.name).toBeLessThan(450);
    await post("stop");
  }, 20_000);

  it("lets the browser keep only the exact scene it asked for", async () => {
    const { scene, pieces } = tv.last("hello")!;
    const one = pieces.has.indexOf("1");
    const piece = `piece=${one % pieces.cols},${Math.floor(one / pieces.cols)}`;
    const named = await send("GET", `scene?${piece}&v=${encodeURIComponent(scene)}`);
    expect(named.body.id).toBe(scene);
    expect(named.headers.get("cache-control")).toMatch(/max-age/);
    expect((await send("GET", `scene?${piece}`)).headers.get("cache-control")).toBe("no-store");
    expect((await send("GET", `scene?${piece}&v=old`)).headers.get("cache-control")).toBe("no-store");
    for (const which of ["", "piece=1", "piece=1,x", "piece=-1,0", "piece=1,2,3"]) expect((await send("GET", `scene?${which}`)).status, which).toBe(400);
    expect((await send("GET", `scene?piece=${pieces.cols},0`)).status).toBe(422);
  }, 20_000);

  it("does not tell viewers which player is a hunter, nor where the far ones are", async () => {
    const at = tv.last("info")!.at;
    const near = { lat: at.lat + 12 / 111_320, lng: at.lng };
    await post("player", { id: "near", name: "Quidnunc", role: "hunter", ...near });
    await post("player", { id: "far", name: "Zephyrine", role: "hunter", lat: at.lat + 300 / 111_320, lng: at.lng });
    const from = tv.of("tick").length;
    await until(() => tv.of("tick").length > from + 20);
    const seen = tv.of("tick").slice(from + 5).flatMap((t) => t.people.filter((p) => p.real));
    expect(seen.length).toBeGreaterThan(0);
    for (const p of seen) expect(p).toMatchObject({ id: "player-near", name: "Player", role: "public" });
    const told = JSON.stringify(tv.got);
    expect(told).not.toMatch(/Quidnunc|Zephyrine|player-far/);
    for (const i of tv.of("info")) for (const s of i.sights) if (s.id.startsWith("player-")) expect(s).not.toHaveProperty("role");
  });

  it("stays where it is when it cannot be put somewhere", async () => {
    const before = tv.last("info")!.at;
    const hellos = tv.of("hello").length;
    expect((await post("place", { lat: 0, lng: -30 })).status).toBe(422); // the open sea, and no network
    await until(() => tv.last("notice")?.busy === false);
    await new Promise((r) => setTimeout(r, 200));
    expect(tv.last("notice")!.busy).toBe(false);
    expect(tv.of("hello").length).toBe(hellos);
    const after = tv.last("info")!.at;
    expect(Math.abs(after.lat - before.lat)).toBeLessThan(0.0005);
  });

  it("never passes a phone number on, to viewers or to the address search", async () => {
    asked.length = 0;
    const from = tv.got.length;
    await post("tell", { text: `call me at ${NUMBER}` });
    await post("tell", { text: `go to ${NUMBER}` });
    await post("tell", { text: "call Petr Novak" });
    await post("tell", { text: "go to petr@example.com" });
    await new Promise((r) => setTimeout(r, 300));
    expect(asked).toEqual([]);
    // The bare digits 600 also turn up in the position of a car.
    expect(JSON.stringify(tv.got.slice(from))).not.toMatch(/\+420|600 ?123|123 ?456|example\.com|Novak/);
  });

  it("phones once on arrival, and only the person phoned can read the call", async () => {
    await post("speed", { x: 8 });
    await post("place", BRIDGE);
    const { key, rehearsal } = (await post("call", { phone: NUMBER, when: "arrival", confirmed: true })).body;
    expect(rehearsal).toBe("no phone service is set up");
    expect((await send("GET", `call?key=${key}`)).body.call).toBeNull();
    const from = tv.got.length;
    const calls = () => tv.got.slice(from).filter((m) => m.type === "call");
    const near = { lat: BRIDGE.lat + 0.00005, lng: BRIDGE.lng + 0.0009 };
    await post("go", { to: { name: "the tower", ...near } });
    await until(() => calls().length, 40_000);
    expect(calls()[0]).toEqual({ type: "call", id: expect.any(String), live: false, status: "rehearsal", over: true });
    expect((await send("GET", `call?key=${key}`)).body.call).toMatchObject({ to: "…3456", message: "I have arrived at the tower.", why: "no phone service is set up" });
    expect((await send("GET", "call?key=guess")).body.call).toBeNull();
    // The promise was for that trip only.
    await post("go", { to: { name: "the bridge", ...BRIDGE } });
    await until(() => tv.last("info")!.mission?.title === "Get to the bridge" && tv.last("info")!.mission?.state === "done", 40_000);
    expect(calls().length).toBe(1);
    expect(JSON.stringify(tv.got)).not.toMatch(/…3456|600 ?123 ?456/);
    await post("speed", { x: 1 });
  }, 90_000);

  it("drops the promised call when the trip is called off", async () => {
    await post("go", { to: { name: "far", lat: 50.0905, lng: 14.4005 } });
    const { key } = (await post("call", { phone: NUMBER, when: "arrival", confirmed: true })).body;
    await post("stop");
    expect((await send("GET", `call?key=${key}`)).body.call).toMatchObject({ live: false, status: "called off", over: true });
  });

  it("forgets places and people but keeps what the body learned, unless told to forget all", async () => {
    await post("gift", { item: "snack", name: "Jana" });
    await until(() => tv.last("info")!.items.includes("Snack") || tv.of("event").some((e) => e.event.type === "decision" && e.event.decision.kind === "gift"));
    const before = tv.of("memory").length;
    await post("forget", { keepSkills: true });
    // The street goes on, so he may have something new to remember a moment later.
    const empty = () => tv.of("memory").slice(before).find((m) => !m.people.length && !m.history.length && !m.closed);
    await until(() => empty() !== undefined);
    expect(empty()!.trips).toBeGreaterThan(0);
    await post("forget", { keepSkills: false });
    await until(() => tv.last("memory")!.trips === 0);
    expect(tv.last("memory")!.born).toBe("new");
  });

  it("takes a present from the player who gives it, not out of thin air", async () => {
    await post("stop");
    const me = tv.last("tick")!.me;
    const at = tv.last("hello")!.origin;
    const spot = { lat: at.lat - (me.z - 1.5) / 111_320, lng: at.lng + (me.x + 1.5) / (111_320 * Math.cos((at.lat * Math.PI) / 180)) };
    await post("player", { id: "eva", name: "Eva", role: "public", ...spot });
    const before = tv.got.length;
    await post("gift", { item: "city_map", name: "somebody else", id: "eva" });
    const ticks = () => tv.got.slice(before).filter((m) => m.type === "tick");
    await until(() => ticks().some((m) => m.type === "tick" && m.me.pose === "hand_over" && m.people.some((p) => p.id === "player-eva" && p.pose === "give")));
    // North-east of him.
    await until(() => ticks().some((m) => m.type === "tick" && m.me.pose === "hand_over" && Math.abs(Math.atan2(Math.sin(m.me.h - Math.PI / 4), Math.cos(m.me.h - Math.PI / 4))) < 0.35));
    expect(tv.of("event").some((e) => e.event.type === "decision" && e.event.decision.situation === "Eva offers me a city map.")).toBe(true);
  });

  it("stops filling the street at some point", async () => {
    for (let i = 0; i < 40; i++) await post("company", { role: "public" });
    const n = tv.last("tick")!.people.length;
    expect(n).toBeLessThan(110);
    await new Promise((r) => setTimeout(r, 1500)); // let the next test click again
  });

  it("slows down somebody who floods it with orders", async () => {
    const all = await Promise.all(Array.from({ length: 80 }, () => post("style", { style: "stroll" })));
    expect(all.some((r) => /Too much at once/.test(r.body.error ?? ""))).toBe(true);
    expect(all.some((r) => r.status === 200)).toBe(true);
  });
});

describe("a mistake in the code", () => {
  it("costs him the thread, not the server its life", async () => {
    const said = vi.spyOn(console, "error").mockImplementation(() => {});
    const s = new Session();
    const inner = s as unknown as { tr: Traveller; consult(tr: Traveller, q: unknown): Promise<void> };
    const got: Message[] = [];
    const leave = s.join((m) => got.push(m));
    const notices = () => got.flatMap((m) => (m.type === "notice" && /lost the thread/.test(m.text) ? [m.text] : []));
    await until(() => got.some((m) => m.type === "tick"), 60_000);
    await s.tell("walk to Prague Castle");
    await until(() => inner.tr.busy);

    // In the middle of a step.
    let was = inner.tr;
    was.items.push({ kind: "map", label: "Map" } as unknown as (typeof was.items)[number]);
    was.step = () => {
      throw new Error("boom");
    };
    await until(() => inner.tr !== was);
    expect(notices()).toHaveLength(1);
    expect(Math.hypot(inner.tr.me.x - was.me.x, inner.tr.me.z - was.me.z)).toBeLessThan(3);
    expect(inner.tr.items).toBe(was.items);
    expect(inner.tr.busy).toBe(false);

    // While he makes up his mind.
    was = inner.tr;
    was.answer = () => {
      throw new Error("boom");
    };
    await inner.consult(was, { id: "q", options: [] });
    expect(inner.tr).not.toBe(was);
    expect(notices()).toHaveLength(2);

    // And he goes on living.
    expect(said).toHaveBeenCalledTimes(2);
    await s.tell("walk to Prague Castle");
    const at = inner.tr.t;
    await until(() => inner.tr.busy && inner.tr.t > at + 1);
    leave();
    await s.sleep();
    said.mockRestore();
  }, 90_000);
});

describe("text without contacts", () => {
  it("takes out numbers and e-mail addresses, and leaves house numbers and years", () => {
    expect(withoutContacts("ring +420 600 123 456 now")).toBe("ring  now");
    expect(withoutContacts("a.b@c.cz")).toBe("");
    expect(withoutContacts("Karlova 1234/5, 110 00 Praha")).toBe("Karlova 1234/5, 110 00 Praha");
    expect(withoutContacts("the 1945 memorial")).toBe("the 1945 memorial");
  });
});

describe("until when", () => {
  const now = new Date(2026, 5, 1, 17, 10);
  it.each([
    ["by six", "by 18:00", 50],
    ["be there by 6 pm, please", "by 18:00", 50],
    ["before 6 a.m.", "by 06:00", 770],
    ["by five", "by 05:00", 710],
    ["by 18:30, then call me", "by 18:30", 80],
    ["by 07:05", "by 07:05", 835],
    ["by a quarter to eight", "by 19:45", 155],
    ["by midnight", "by 00:00", 410],
    ["by eleven tonight", "by 23:00", 350],
    ["within an hour and a half", "within 1.5 h", 90],
    ["in 20 minutes", "within 20 min", 20],
    ["do půl šesté", "by 17:30", 20],
    ["do 18 hodin", "by 18:00", 50],
    ["za dvě hodiny", "within 2 h", 120],
  ])("%s", (said, says, min) => {
    const l = timeLimit(said, now)!;
    expect(l.says).toBe(says);
    expect(l.s / 60).toBeCloseTo(min, 0);
  });

  it("does not take a house number, a vehicle or a Czech place for a time", () => {
    for (const s of ["go to Karlova 12", "pick up the parcel at 12 Karlova", "go by car", "jdi do parku", "take it to number 6", "before you go to the castle", "by 25:00"]) expect(timeLimit(s, now)).toBeNull();
  });

  it("takes the time out of the sentence and leaves the rest", () => {
    expect(timeLimit("In ten minutes, be at the castle", now)!.rest).toBe("be at the castle");
    expect(timeLimit("Go to the castle by six, then call me", now)!.rest).toBe("Go to the castle, then call me");
  });
});

describe("understanding plain orders", () => {
  const me: SelfReport = { character: "stroll", status: "Walking", street: "Karlova", energy: 80, wearing: "street", carrying: [], mission: null, lessons: [], sees: [] };
  const heard = (s: string) => {
    const { tasks, by, style, stop, due } = listenPlainly(s, me, new Date(2026, 5, 1, 17, 10));
    return { tasks: tasks.map((t) => [t.verb, t.place, ...(t.item ? [t.item] : [])].join(" | ")), ...(by && { by }), ...(style && { style }), ...(stop && { stop }), ...(due && { due: due.says }) };
  };
  it.each([
    ["Go to Charles Bridge", { tasks: ["go | Charles Bridge"] }],
    ["Can you go to the castle?", { tasks: ["go | castle"] }],
    ["Could you please go to the castle now, please?", { tasks: ["go | castle"] }],
    ["take me to the Astronomical Clock", { tasks: ["go | Astronomical Clock"] }],
    ["take the bike to Charles Bridge", { tasks: ["go | Charles Bridge"], by: "bike" }],
    ["go to the castle by car", { tasks: ["go | castle"], by: "car" }],
    ["Drive to Prague Castle, then walk to Loreta", { tasks: ["go | Prague Castle", "go | Loreta"], by: "foot" }],
    ["go to the castle on foot", { tasks: ["go | castle"], by: "foot" }],
    ["take the bike", { tasks: [], by: "bike" }],
    ["go faster", { tasks: [], style: "courier" }],
    ["hurry up!", { tasks: [], style: "courier" }],
    ["walk slowly please", { tasks: [], style: "stroll" }],
    ["go to the breakfast bar", { tasks: ["go | breakfast bar"] }],
    ["go to the castle like a tourist", { tasks: ["go | castle"], style: "tourist" }],
    ["Go to Prague Castle and then buy a coffee", { tasks: ["go | Prague Castle", "pick_up | café | coffee"] }],
    ["I'm hungry, buy something to eat", { tasks: ["pick_up | café | snack"] }],
    ["Bring me a sandwich from Café Louvre", { tasks: ["pick_up | Café Louvre | sandwich"] }],
    ["pick up a parcel at the station and deliver it to the castle", { tasks: ["pick_up | station | parcel", "deliver | castle | parcel"] }],
    ["Fetch the letter from the Rudolfinum and bring it back", { tasks: ["pick_up | Rudolfinum | letter", "deliver | here | letter"] }],
    ["deliver a letter to the theatre and a parcel to the bridge", { tasks: ["deliver | theatre | letter", "deliver | bridge | parcel"] }],
    ["go to the castle and wait there", { tasks: ["go | castle"] }],
    ["Be at Charles Bridge in ten minutes", { tasks: ["go | Charles Bridge"], due: "within 10 min" }],
    ["Meet me at the Rudolfinum at half past seven", { tasks: ["go | Rudolfinum"], due: "by 19:30" }],
    ["Pick up the parcel at the Powder Tower and bring it to Charles Bridge by six", { tasks: ["pick_up | Powder Tower | parcel", "deliver | Charles Bridge | parcel"], due: "by 18:00" }],
    ["In half an hour I need you at the castle, by car", { tasks: ["go | castle"], by: "car", due: "within 30 min" }],
    ["go to", { tasks: [] }],
    ["take a photo of the National Theatre", { tasks: ["look | National Theatre"] }],
    ["go to the bridge and call me from there", { tasks: ["go | bridge", "call | bridge"] }],
    ["call me when you are at the castle", { tasks: ["call | castle"] }],
    ["call Petr", { tasks: [] }],
    ["stop", { tasks: [], stop: true }],
    ["wait here please", { tasks: [], stop: true }],
    ["Jdi na Karlův most", { tasks: ["go | Karlův most"] }],
    ["jeď do Loreta autem", { tasks: ["go | Loreta"], by: "car" }],
    ["Vyzvedni balík u Prašné brány a dones ho na Karlův most do šesti", { tasks: ["pick_up | Prašné brány | parcel", "deliver | Karlův most | parcel"], due: "by 18:00" }],
    ["kup mi kávu a přines ji zpátky", { tasks: ["pick_up | café | coffee", "deliver | here | coffee"] }],
  ])("%s", (said, meant) => expect(heard(said)).toEqual(meant));

  it("answers questions instead of walking off", () => {
    expect(listenPlainly("where are you?", me).say).toMatch(/Karlova/);
    expect(listenPlainly("what can you do", me).say).toMatch(/walk, cycle or drive/);
    expect(listenPlainly("Charles Bridge", me)).toMatchObject({ tasks: [], maybe: "Charles Bridge" });
  });

  it("is quick about nonsense", () => {
    for (const s of [" ".repeat(400), "go to ".repeat(66), "a ".repeat(200), "take " + "to ".repeat(130)]) {
      const t = performance.now();
      listenPlainly(s, me);
      expect(performance.now() - t).toBeLessThan(40);
    }
  });
});
