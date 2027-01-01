import { describe, it, expect, vi, afterAll, afterEach } from "vitest";
import fs from "node:fs/promises";
import { deflateSync, gunzipSync, gzipSync } from "node:zlib";
import { haversineMeters } from "@rundown/shared";
import { buildWorld, finish, Frame, parseOsm, sampleGrid, type GroundQuality, type HeightGrid, type LatLng, type OsmRaw, type Scene } from "@rundown/rungent-ai/traveller";
import { contains, type Area } from "../src/traveller/area";
import { kerbsOf } from "../src/traveller/kerbs";
import { decodePlan, decodePng } from "../src/traveller/png";
import { Drawing } from "../src/traveller/scene";
import { boxAround, slim } from "../src/traveller/sources";

// Read when area.ts is loaded, so it has to be there before the imports above run.
const dir = await vi.hoisted(async () => {
  const { mkdtempSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  return (process.env.TRAVELLER_DATA_DIR = mkdtempSync(`${tmpdir()}/traveller-area-`));
});

afterEach(async () => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  await fs.rm(`${dir}/areas`, { recursive: true, force: true });
});
afterAll(() => fs.rm(dir, { recursive: true, force: true }));

const TOWN = { lat: 50.6404, lng: 13.8245 }; // Teplice, CZ

type Tags = Record<string, string>;
type Spot = [east: number, north: number];

/** Metres east and north of the middle of the town. */
const metres = (p: LatLng) => {
  const { x, z } = new Frame(TOWN).toLocal(p);
  return { e: x, n: -z };
};

/** A little map in the raw Overpass format, drawn in metres east and north of `middle`. Ways that share a spot are joined there. */
function sketch(middle: LatLng = TOWN) {
  const frame = new Frame(middle);
  const raw: OsmRaw = { elements: [] };
  const joints = new Map<string, number>();
  const dot = (e: number, n: number, tags?: Tags): number => {
    const id = raw.elements.length + 1;
    const p = frame.toLatLng({ x: e, z: -n });
    raw.elements.push({ type: "node", id, lat: p.lat, lon: p.lng, ...(tags && { tags }) });
    return id;
  };
  const way = (tags: Tags, ...spots: Spot[]): string => {
    const nodes = spots.map(([e, n]) => {
      const key = `${e} ${n}`;
      if (!joints.has(key)) joints.set(key, dot(e, n));
      return joints.get(key)!;
    });
    const id = raw.elements.length + 1;
    raw.elements.push({ type: "way", id, nodes, tags });
    return `w${id}`;
  };
  /** A rectangle from its south-west corner. */
  const block = (tags: Tags, e: number, n: number, wide: number, deep: number) => way(tags, [e, n], [e + wide, n], [e + wide, n + deep], [e, n + deep], [e, n]);
  return { raw, dot, way, block };
}

// ---------------------------------------------------------------- pictures

const chunk = (type: string, data: Buffer) => {
  const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
  let crc = ~0;
  for (const v of body) {
    crc ^= v;
    for (let k = 0; k < 8; k++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  const ends = Buffer.alloc(8);
  ends.writeUInt32BE(data.length, 0);
  ends.writeUInt32BE(~crc >>> 0, 4);
  return Buffer.concat([ends.subarray(0, 4), body, ends.subarray(4)]);
};

/** A PNG by the book. `filter` picks how each row is stored, `pieces` over how many chunks the picture is spread. */
function png(width: number, height: number, pixels: ArrayLike<number>, { channels = 3, colour = channels === 4 ? 6 : 2, depth = 8, interlace = 0, filter = (_row: number) => 0, pieces = 1 } = {}): Buffer {
  const stride = width * channels;
  const at = (x: number, y: number) => (x < 0 || y < 0 ? 0 : pixels[y * stride + x]);
  const closest = (goal: number, ...list: number[]) => list.reduce((best, v) => (Math.abs(goal - v) < Math.abs(goal - best) ? v : best));
  /** What each kind of row leaves out because the reader can work it out from the pixels before. */
  const known: Array<(x: number, y: number) => number> = [
    () => 0,
    (x, y) => at(x - channels, y),
    (x, y) => at(x, y - 1),
    (x, y) => (at(x - channels, y) + at(x, y - 1)) >> 1,
    (x, y) => closest(at(x - channels, y) + at(x, y - 1) - at(x - channels, y - 1), at(x - channels, y), at(x, y - 1), at(x - channels, y - 1)),
  ];
  const rows = Buffer.alloc(height * (stride + 1));
  for (let y = 0; y < height; y++) {
    rows[y * (stride + 1)] = filter(y);
    for (let x = 0; x < stride; x++) rows[y * (stride + 1) + 1 + x] = at(x, y) - known[filter(y)](x, y);
  }
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  head.set([depth, colour, 0, 0, interlace], 8);
  const packed = deflateSync(rows);
  const size = Math.ceil(packed.length / pieces);
  return Buffer.concat([
    Buffer.from("\x89PNG\r\n\x1a\n", "latin1"),
    chunk("IHDR", head),
    chunk("tEXt", Buffer.from("Comment\0made in a test", "latin1")),
    ...Array.from({ length: pieces }, (_, i) => chunk("IDAT", packed.subarray(i * size, (i + 1) * size))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/** Pixels without any pattern, so that a mixed-up neighbour shows. */
const noise = (n: number) => Uint8Array.from({ length: n }, (_, i) => (i * i * 31 + i * 97 + 13) % 256);

describe("decodePng", () => {
  it("reads the same colours back, whatever filter each row was stored with", () => {
    const pixels = noise(7 * 10 * 3);
    const image = decodePng(png(7, 10, pixels, { filter: (row) => row % 5 }));
    expect([image.width, image.height]).toEqual([7, 10]);
    expect([...image.rgb]).toEqual([...pixels]);
  });

  it("leaves the transparency of a picture out", () => {
    const pixels = noise(6 * 5 * 4);
    const image = decodePng(png(6, 5, pixels, { channels: 4, filter: (row) => row % 5 }));
    expect([...image.rgb]).toEqual([...pixels].filter((_, i) => i % 4 !== 3));
  });

  it("puts a picture together that comes in several pieces", () => {
    const pixels = noise(20 * 20 * 3);
    expect([...decodePng(png(20, 20, pixels, { pieces: 4 })).rgb]).toEqual([...pixels]);
  });

  it("refuses a file that was cut off, wherever the cut is, instead of making up heights", () => {
    const whole = png(5, 5, noise(5 * 5 * 3), { pieces: 3 });
    const end = whole.length - 12 - 4; // the closing chunk and the last checksum carry no picture
    for (let length = 0; length < end; length++) expect(() => decodePng(whole.subarray(0, length)), `after ${length} bytes`).toThrow();
    expect(() => decodePng(whole.subarray(0, end))).not.toThrow();
  });

  it("refuses a damaged picture", () => {
    const whole = png(8, 8, noise(8 * 8 * 3));
    const hit = Buffer.from(whole);
    hit[whole.indexOf("IDAT") + 60] ^= 0xff;
    expect(() => decodePng(hit)).toThrow();
  });

  it.each([
    ["16 bits a colour", { depth: 16 }],
    ["only greys", { colour: 0 }],
    ["a palette", { colour: 3 }],
    ["interlaced rows", { interlace: 1 }],
  ])("says that it cannot read a picture with %s", (_what, kind) => {
    expect(() => decodePng(png(4, 4, noise(4 * 4 * 3), kind))).toThrow("unsupported PNG");
  });

  it("says so when it was sent something else, like a web page with an error", () => {
    expect(() => decodePng(Buffer.from("<html><body>503 Service Unavailable</body></html>"))).toThrow("not a PNG");
  });
});

// ---------------------------------------------------------------- boxes

/** A picture that only numbers its colours, several pixels to a byte where `bits` is less than 8. Each colour is red, green, blue and alpha. */
function plan(width: number, height: number, colours: number[][], bits: number, which?: (x: number, y: number) => number): Buffer {
  const stride = Math.ceil((width * bits) / 8);
  const rows = Buffer.alloc(height * (stride + 1));
  if (which) for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) rows[y * (stride + 1) + 1 + ((x * bits) >> 3)] |= which(x, y) << (8 - bits - ((x * bits) % 8));
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  head.set([bits, 3, 0, 0, 0], 8);
  const part = (of: (c: number[]) => number[]) => Buffer.from(colours.flatMap(of));
  return Buffer.concat([Buffer.from("\x89PNG\r\n\x1a\n", "latin1"), chunk("IHDR", head), chunk("PLTE", part((c) => c.slice(0, 3))), chunk("tRNS", part((c) => [c[3]])), chunk("IDAT", deflateSync(rows, { level: 1 })), chunk("IEND", Buffer.alloc(0))]);
}

describe("decodePlan", () => {
  const COLOURS = [[0, 0, 0, 0], [255, 255, 255, 255], [255, 254, 232, 255], [200, 10, 10, 255]];
  const meaning = (r: number, _g: number, b: number, a: number) => (a < 128 ? 0 : r < 250 ? 3 : b > 250 ? 1 : 2);
  const which = (n: number) => (x: number, y: number) => (x * 7 + y * 3 + x * y) % n;

  it("reads what each colour stands for, however many pixels share a byte", () => {
    for (const [bits, n] of [[8, 4], [4, 4], [2, 4], [1, 2]]) {
      const { at, ...size } = decodePlan(plan(13, 6, COLOURS.slice(0, n), bits, which(n)), meaning);
      expect(size).toMatchObject({ width: 13, height: 6 });
      expect([...at]).toEqual(Array.from({ length: 13 * 6 }, (_, i) => which(n)(i % 13, Math.floor(i / 13))));
    }
  });

  it("reads the same from a picture in full colour", () => {
    const pixels = Array.from({ length: 13 * 6 }, (_, i) => COLOURS[which(4)(i % 13, Math.floor(i / 13))]).flat();
    expect([...decodePlan(png(13, 6, pixels, { channels: 4, filter: (row) => row % 5 }), meaning).at]).toEqual(Array.from({ length: 13 * 6 }, (_, i) => which(4)(i % 13, Math.floor(i / 13))));
  });
});

describe("boxAround", () => {
  it.each([0, 50.6404, -64])("reaches equally far in all four directions at latitude %d", (lat) => {
    const spot = { lat, lng: 13.8 };
    const box = boxAround([spot], 500);
    for (const edge of [{ lat: box.north, lng: spot.lng }, { lat: box.south, lng: spot.lng }, { lat, lng: box.east }, { lat, lng: box.west }]) {
      const d = haversineMeters(spot, edge);
      expect(d).toBeGreaterThan(495);
      expect(d).toBeLessThan(505);
    }
  });

  it("leaves the margin around every one of several points", () => {
    const points = [TOWN, { lat: TOWN.lat + 0.01, lng: TOWN.lng - 0.004 }, { lat: TOWN.lat - 0.002, lng: TOWN.lng + 0.007 }];
    const box = boxAround(points, 180);
    for (const p of points) expect(contains(box, boxAround([p], 178))).toBe(true);
    expect(contains(box, boxAround([points[1]], 190))).toBe(false);
  });
});

describe("contains", () => {
  const box = { south: 50, west: 14, north: 51, east: 15 };

  it("is true for the box itself and for anything smaller inside", () => {
    expect(contains(box, box)).toBe(true);
    expect(contains(box, { south: 50.2, west: 14.2, north: 50.8, east: 14.8 })).toBe(true);
  });

  it.each([{ south: 49.9 }, { west: 13.9 }, { north: 51.1 }, { east: 15.1 }])("is false for a box that sticks out at %o", (out) => {
    expect(contains(box, { ...box, ...out })).toBe(false);
  });
});

// ---------------------------------------------------------------- fetching and keeping

/** The place on earth `x`, `y` tiles from the corner of the web map, at zoom 14. */
const tileSpot = (x: number, y: number): LatLng => ({ lng: (x / 2 ** 14) * 360 - 180, lat: (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / 2 ** 14))) * 180) / Math.PI });

interface MadeUpPlace {
  map: OsmRaw;
  ground?: (p: LatLng) => number;
  /** the ground with houses and bridges on it */
  surface?: (p: LatLng) => number;
  /** the technical map, metres east and north: 1 is roadway, 2 is pavement */
  paving?: (e: number, n: number) => 0 | 1 | 2;
  /** a server that is not itself today */
  trouble?: (url: URL) => Response | undefined;
}

/** Stands in for the public servers and answers from a made-up place. Returns the list of what they were asked. */
function publicServers({ map, ground = () => 230, surface = ground, paving, trouble }: MadeUpPlace): URL[] {
  const asked: URL[] = [];
  vi.stubGlobal("fetch", async (input: string) => {
    const url = new URL(input);
    asked.push(url);
    const bad = trouble?.(url);
    if (bad) return bad;
    if (isMapServer(url)) return new Response(JSON.stringify(map));
    if (isSurvey(url)) return new Response(surveyPicture(url, url.pathname.includes("/dmr5g/") ? ground : surface));
    if (isPlan(url)) return new Response(new Uint8Array(pavingPicture(url, paving)), { headers: { "Content-Type": "image/png" } });
    if (url.pathname.includes("/terrarium/")) return new Response(elevationTile(url, ground));
    throw new Error(`nobody answers at ${url.host}`);
  });
  return asked;
}
const isMapServer = (url: URL) => url.pathname.endsWith("/interpreter");
const isSurvey = (url: URL) => url.host === "ags.cuzk.gov.cz";
const isPlan = (url: URL) => url.host === "dmvs.cuzk.gov.cz";

/** The technical map in its own colours. */
function pavingPicture(url: URL, paving?: (e: number, n: number) => number): Buffer {
  const [south, west, north, east] = url.searchParams.get("bbox")!.split(",").map(Number);
  const [cols, rows] = ["width", "height"].map((k) => Number(url.searchParams.get(k)));
  const colours = [[0, 0, 0, 0], [255, 255, 255, 255], [255, 254, 232, 255]];
  if (!paving) return plan(cols, rows, colours.slice(0, 2), 1);
  const [a, b] = [metres({ lat: north, lng: west }), metres({ lat: south, lng: east })];
  return plan(cols, rows, colours, 8, (x, y) => paving(a.e + ((x + 0.5) / cols) * (b.e - a.e), a.n + ((y + 0.5) / rows) * (b.n - a.n)));
}

/** The survey office sends one 4-byte number for the middle of every pixel, from north to south. */
function surveyPicture(url: URL, height: (p: LatLng) => number): Uint8Array {
  const [west, south, east, north] = url.searchParams.get("bbox")!.split(",").map(Number);
  const [cols, rows] = url.searchParams.get("size")!.split(",").map(Number);
  const out = new Float32Array(cols * rows);
  for (let i = 0; i < out.length; i++) out[i] = height({ lat: north - ((Math.floor(i / cols) + 0.5) / rows) * (north - south), lng: west + (((i % cols) + 0.5) / cols) * (east - west) });
  return new Uint8Array(out.buffer);
}

/** Worldwide tiles spread metres + 32768 over red, green and blue. */
function elevationTile(url: URL, height: (p: LatLng) => number): Uint8Array {
  const [x, y] = /14\/(\d+)\/(\d+)\.png$/.exec(url.pathname)!.slice(1).map(Number);
  const pixels = new Uint8Array(256 * 256 * 3);
  for (let i = 0; i < 256 * 256; i++) {
    const v = height(tileSpot(x + ((i % 256) + 0.5) / 256, y + (Math.floor(i / 256) + 0.5) / 256)) + 32768;
    pixels.set([v / 256, v % 256, (v % 1) * 256], i * 3);
  }
  return new Uint8Array(png(256, 256, pixels));
}

/** area.ts as it is right after a start of the server, with nothing loaded yet. */
async function freshStart() {
  vi.resetModules();
  return import("../src/traveller/area");
}

/** Waiting before another try takes no time in here. */
function noWaiting() {
  const soon = setTimeout;
  vi.stubGlobal("setTimeout", (then: () => void) => soon(then, 0));
}

function oneStreet(middle = TOWN): OsmRaw {
  const { raw, way } = sketch(middle);
  way({ highway: "residential", name: "Long Street" }, [-300, 0], [300, 0]);
  way({ highway: "residential", name: "Cross Street" }, [0, -300], [0, 300]);
  return raw;
}

/** Spots all over the middle of the place. */
const spotsAround = (middle: LatLng) => {
  const frame = new Frame(middle);
  const steps = [-240, -167, -83, -20, 31, 96, 151, 230];
  return steps.flatMap((x) => steps.map((z) => frame.toLatLng({ x, z })));
};

describe("areaFor", () => {
  it("fetches a place once and after that takes it from the disk", async () => {
    const asked = publicServers({ map: oneStreet() });
    const running = await freshStart();
    const area = await running.areaFor([TOWN]);
    expect(area.world.map.ways.map((w) => w.name)).toEqual(["Long Street", "Cross Street"]);

    asked.length = 0;
    expect(await running.areaFor([TOWN])).toBe(area);
    const restarted = await freshStart();
    const again = await restarted.areaFor([TOWN]);
    expect(again.world.map.ways.map((w) => w.name)).toEqual(["Long Street", "Cross Street"]);
    expect(again.box).toEqual(area.box);
    expect(asked).toEqual([]);
  });

  it("fetches a place only once when two people ask for it at the same moment", async () => {
    const asked = publicServers({ map: oneStreet() });
    const { areaFor } = await freshStart();
    const [one, other] = await Promise.all([areaFor([TOWN]), areaFor([TOWN])]);
    expect(other).toBe(one);
    expect(asked.filter(isMapServer)).toHaveLength(1);
  });

  it("refuses to take in half a country, before asking anybody", async () => {
    const asked = publicServers({ map: oneStreet() });
    const { areaFor } = await freshStart();
    await expect(areaFor([TOWN, { lat: TOWN.lat + 0.2, lng: TOWN.lng }])).rejects.toThrow("That is 22 km away.");
    expect(asked).toEqual([]);
  });

  it("asks another map server when one is busy, and when one sends only half of the city", async () => {
    noWaiting();
    const bad = [new Response("busy", { status: 504 }), new Response(JSON.stringify({ remark: "runtime error: Query timed out", elements: oneStreet().elements.slice(0, 3) }))];
    const asked = publicServers({ map: oneStreet(), trouble: (url) => (isMapServer(url) ? bad.shift() : undefined) });
    const { areaFor } = await freshStart();
    const area = await areaFor([TOWN]);
    expect(area.world.map.ways).toHaveLength(2);
    expect(new Set(asked.filter(isMapServer).map((url) => url.host)).size).toBe(3);
  });

  it("says so when the map is empty there, and leaves the other map servers alone", async () => {
    const asked = publicServers({ map: { elements: [] } });
    const { areaFor } = await freshStart();
    await expect(areaFor([TOWN])).rejects.toThrow("There are no streets on the map here.");
    expect(asked.filter(isMapServer)).toHaveLength(1);
  });
});

describe("ground heights", () => {
  it("come back from the disk within a centimetre, on a slope and beside a cliff", async () => {
    const cliff = TOWN.lng + 0.0009; // 64 m to the east
    const ground = (p: LatLng) => 250 + (p.lat - TOWN.lat) * 9000 - (p.lng - TOWN.lng) * 5000 + (p.lng > cliff ? 700 : 0);
    publicServers({ map: oneStreet(), ground });
    await (await freshStart()).prepare(boxAround([TOWN], 400), false, () => {});

    const { areaFor } = await freshStart();
    const { world } = await areaFor([TOWN]);
    for (const p of spotsAround(TOWN)) expect(Math.abs(world.ground.at(world.map.frame.toLocal(p)) - ground(p))).toBeLessThan(0.0105);
  });

  it("from worldwide tiles end up where they belong, also where four tiles meet", async () => {
    const corner = tileSpot(8937, 5681); // in Vienna, outside the Czech survey
    const ground = (p: LatLng) => 170 + (p.lat - corner.lat) * 11_000 + (p.lng - corner.lng) * 7000;
    const asked = publicServers({ map: oneStreet(corner), ground });
    const { areaFor } = await freshStart();
    const { world } = await areaFor([corner]);

    const tiles = asked.map((url) => url.pathname).filter((path) => path.includes("terrarium"));
    expect(tiles.map((path) => path.split("/").slice(-2).join("/")).sort()).toEqual(["8936/5680.png", "8936/5681.png", "8937/5680.png", "8937/5681.png"]);
    // Ten metres in the wrong direction would be a metre too high or too low.
    for (const p of spotsAround(corner)) expect(Math.abs(world.ground.at(world.map.frame.toLocal(p)) - ground(p))).toBeLessThan(0.1);
  });
});

/** Fetches the middle of the town and loads it, houses by their number on the map. */
async function load() {
  const { prepare, areaFor } = await freshStart();
  await prepare(boxAround([TOWN], 250), false, () => {});
  const { world } = await areaFor([TOWN]);
  return { world, houses: new Map(world.map.buildings.map((b) => [b.id, b])) };
}

describe("house heights", () => {
  /** The map says little about these houses, and about one of them something wrong. */
  function village() {
    const { raw, way, block } = sketch();
    way({ highway: "residential", name: "Long Street" }, [-200, 0], [200, 0]);
    const ids = {
      flat: block({ building: "yes", height: "7" }, -100, 20, 24, 20),
      pitched: block({ building: "yes" }, 0, 20, 40, 20),
      young: block({ building: "yes", height: "13" }, 80, 20, 20, 20),
      garage: block({ building: "garage", height: "3" }, 130, 20, 6, 6),
    };
    const surface = (p: LatLng) => {
      const { e, n } = metres(p);
      const over = (west: number, south: number, wide: number, deep: number) => e > west && e < west + wide && n > south && n < south + deep;
      if (over(-100, 20, 24, 20)) return 230 + 18;
      if (over(0, 20, 40, 20)) return 230 + 14 - Math.abs(n - 30) / 2; // ridge at 14 m, eaves at 9 m
      if (over(125, 15, 16, 16)) return 230 + 12; // a tree over the garage
      return 230;
    };
    return { map: raw, surface, ids };
  }

  it("are measured where a survey has them, whatever the map says", async () => {
    const { ids, ...place } = village();
    publicServers(place);
    const { houses } = await load();

    expect(houses.get(ids.flat)).toMatchObject({ height: 18, roof: "flat" });
    const pitched = houses.get(ids.pitched)!;
    expect(pitched.height).toBeCloseTo(14, 0);
    expect(pitched.roof).not.toBe("flat");
    expect(pitched.height - pitched.roofH).toBeGreaterThan(8.5);
    expect(pitched.height - pitched.roofH).toBeLessThan(10.5);
  });

  it("stay as mapped for a house built after the survey and for a garage under a tree", async () => {
    const { ids, ...place } = village();
    publicServers(place);
    const { houses } = await load();
    expect(houses.get(ids.young)!.height).toBe(13);
    expect(houses.get(ids.garage)!.height).toBe(3);
  });

  it("come from the map when the survey office does not answer", async () => {
    noWaiting();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const { ids, ...place } = village();
    publicServers({ ...place, trouble: (url) => (isSurvey(url) ? new Response("down", { status: 500 }) : undefined) });
    const { houses } = await load();
    expect(houses.get(ids.flat)!.height).toBe(7);
  });

  it("come from the map in an area that was stored before anybody measured roofs", async () => {
    const { ids, ...place } = village();
    const asked = publicServers(place);
    const file = await (await freshStart()).prepare(boxAround([TOWN], 250), false, () => {});
    const { roofs, decks: _, ...old } = JSON.parse(gunzipSync(await fs.readFile(file)).toString());
    expect(roofs).not.toHaveLength(0);
    await fs.writeFile(file, gzipSync(JSON.stringify(old)));

    asked.length = 0;
    const { world } = await (await freshStart()).areaFor([TOWN]);
    expect(world.map.buildings.find((b) => b.id === ids.flat)!.height).toBe(7);
    expect(asked).toEqual([]);
  });
});

describe("bridge heights", () => {
  it("are those of the bridge itself, not of the river below or of the tower on it", async () => {
    const { raw, way } = sketch();
    way({ highway: "residential" }, [-160, 0], [-40, 0]);
    way({ highway: "residential", bridge: "yes" }, [-40, 0], [40, 0]);
    way({ highway: "residential" }, [40, 0], [160, 0]);
    const deck = (e: number) => 230 + 3 * (1 - (e / 40) ** 2);
    const ground = (p: LatLng) => (Math.abs(metres(p).e) < 36 ? 219 : 230);
    const surface = (p: LatLng) => {
      const { e, n } = metres(p);
      if (Math.abs(e) > 40 || Math.abs(n) > 5) return ground(p);
      return Math.abs(e - 14) < 3 ? 262 : deck(e);
    };
    publicServers({ map: raw, ground, surface });
    const { nodes, edges } = (await load()).world.graph;
    const overWater = edges.filter((e) => e.bridge).flatMap((e) => [nodes[e.a], nodes[e.b]]).filter((n) => Math.abs(n.x) < 36);
    expect(overWater).not.toHaveLength(0);
    for (const { x, y } of overWater) expect(Math.abs(y - deck(x)), `${x.toFixed(0)} m from the middle`).toBeLessThan(0.4);
  });
});

describe("slim", () => {
  it("throws away what nobody reads and changes nothing for the reader of the map", () => {
    const { raw, dot, way, block } = sketch();
    way({ highway: "residential", name: "Long Street", lanes: "2", maxspeed: "20", oneway: "yes", "oneway:bicycle": "no", "sidewalk:left": "yes", surface: "cobblestone", lit: "yes" }, [-100, 0], [100, 0]);
    way({ highway: "steps", step_count: "24", incline: "down", width: "3" }, [0, 0], [0, 20]);
    way({ highway: "footway", footway: "crossing", "crossing:markings": "zebra" }, [20, -10], [20, 10]);
    way({ highway: "footway", tunnel: "building_passage", layer: "-1" }, [40, 0], [40, 60]);
    way({ highway: "path", foot: "no", bicycle: "designated" }, [60, 0], [60, 60]);
    way({ highway: "service", access: "private", foot: "yes", bridge: "yes", "bridge:structure": "arch" }, [80, 0], [80, 60]);
    block({ building: "yes", "building:levels": "5", "roof:shape": "gabled", "roof:levels": "1", "building:colour": "#eee", "roof:colour": "red", name: "Town Hall" }, -80, 20, 20, 12);
    block({ "building:part": "yes", min_height: "12", height: "30", "roof:shape": "pyramidal", "roof:height": "6", "building:material": "glass" }, -50, 20, 10, 10);
    block({ barrier: "wall", height: "2.5" }, -30, 20, 10, 10);
    block({ natural: "water" }, -100, -60, 60, 30);
    dot(5, 5, { tourism: "attraction", name: "Orloj", "name:en": "Astronomical Clock", wikidata: "Q1" });
    const littered = { elements: raw.elements.map((e) => (e.tags ? { ...e, tags: { ...e.tags, opening_hours: "24/7", "addr:street": "Long Street" } } : e)) };

    const slimmed = slim(littered);
    expect(JSON.stringify(slimmed)).not.toMatch(/opening_hours|addr:street/);
    expect(parseOsm(slimmed, TOWN)).toEqual(parseOsm(raw, TOWN));
  });
});

// ---------------------------------------------------------------- what a viewer draws

/** The scene of a sketched map on ground that changes from west to east. */
function sceneOf(raw: OsmRaw, ground: (e: number) => number = () => 200, quality?: GroundQuality): Scene {
  return drawn(raw, ground, quality).cut();
}
function drawn(raw: OsmRaw, ground: (e: number) => number = () => 200, quality?: GroundQuality): Drawing {
  const world = buildWorld(raw, TOWN, (p) => ground(metres(p).e), "a test", quality);
  return finish(Drawing.of({ box: boxAround([TOWN], 500), world, credits: [] }, "test"));
}

/** The ground of a scene, read the way a viewer reads it. */
function groundOf({ ground: { base, data, ...grid } }: Scene): (e: number, n: number) => number {
  const packed = Buffer.from(data, "base64");
  const g: HeightGrid = { ...grid, h: Float32Array.from({ length: grid.cols * grid.rows }, (_, i) => base + packed.readUInt16LE(i * 2) * 0.02) };
  return (e, n) => sampleGrid(g, { x: e, z: -n });
}

/** Both ends and the middle of a piece of street: east, north, height. */
const along = ({ p: [ax, ay, az, bx, by, bz] }: Scene["ways"][number]) => [0, 0.5, 1].map((t) => ({ e: ax + (bx - ax) * t, n: -(az + (bz - az) * t), y: ay + (by - ay) * t }));

describe("the drawing", () => {
  /** West, east, south and north end of every house drawn. */
  const sizes = (scene: Scene) =>
    scene.buildings.map(({ o }) => {
      const e = o.filter((_, i) => i % 2 === 0);
      const n = o.filter((_, i) => i % 2 === 1).map((z) => -z);
      return [Math.min(...e), Math.max(...e), Math.min(...n), Math.max(...n)].map((v) => Math.round(v * 100) / 100);
    });

  it("does not draw a piece of a house that the whole house hides", () => {
    const { raw, way, block } = sketch();
    way({ highway: "residential" }, [-50, -5], [50, -5]);
    block({ building: "yes", height: "18", "roof:shape": "flat" }, 0, 0, 40, 30);
    block({ "building:part": "yes", height: "12", "roof:shape": "flat" }, 0, 0, 12, 10);
    expect(sizes(sceneOf(raw))).toEqual([[0, 40, 0, 30]]);
  });

  it("moves a tower a little out of the wall it shares with its house, so that the two do not flicker", () => {
    const { raw, way, block } = sketch();
    way({ highway: "residential" }, [-50, -5], [50, -5]);
    block({ building: "yes", height: "18", "roof:shape": "flat" }, 0, 0, 40, 30);
    block({ "building:part": "yes", height: "35", "roof:shape": "flat" }, 0, 0, 12, 10);
    expect(sizes(sceneOf(raw)).sort((a, b) => a[1] - b[1])).toEqual([
      [-0.04, 12.04, -0.04, 10.04],
      [0, 40, 0, 30],
    ]);
  });

  it("leaves neighbours alone that only lean on each other, and draws a house once that is on the map twice", () => {
    const { raw, way, block } = sketch();
    way({ highway: "residential" }, [-50, -5], [50, -5]);
    block({ building: "yes", height: "18", "roof:shape": "flat" }, 0, 0, 10, 10);
    block({ building: "yes", height: "18", "roof:shape": "flat" }, 0, 0, 10, 10);
    block({ building: "yes", height: "14", "roof:shape": "flat" }, 10, 0, 10, 10);
    expect(sizes(sceneOf(raw))).toEqual([
      [0, 10, 0, 10],
      [10, 20, 0, 10],
    ]);
  });

  /** A street over a river bed ten metres deep, with a path along the bank under the bridge. */
  function valley() {
    const { raw, dot, way, block } = sketch();
    way({ highway: "residential" }, [-100, 0], [-40, 0]);
    way({ highway: "residential", bridge: "yes" }, [-40, 0], [40, 0]);
    way({ highway: "residential" }, [40, 0], [100, 0]);
    way({ highway: "footway" }, [0, -80], [0, 80]);
    block({ man_made: "bridge" }, -60, -6, 120, 12);
    dot(15, 4, { highway: "street_lamp" });
    return sceneOf(raw, (e) => (Math.abs(e) < 30 ? 190 : 200), { precise: true });
  }

  it("marks the streets on top of a bridge, up to the end of its outline, and not the path below", () => {
    const { ways } = valley();
    const street = ways.filter((w) => w.k === "road");
    for (const w of street) expect(w.d === 1, `the piece at ${along(w)[1].e} m`).toBe(Math.abs(along(w)[1].e) < 60);
    expect(street.some((w) => w.d && !w.b)).toBe(true);
    const path = ways.filter((w) => w.k === "footway");
    expect(path.length).toBeGreaterThan(0);
    expect(path.some((w) => w.d)).toBe(false);
  });

  it("puts a lamp on the bridge, not into the river below", () => {
    const { props } = valley();
    expect(props).toHaveLength(1);
    expect(props[0].y).toBeGreaterThan(199.5);
  });

  it("leaves the river bed under a bridge as deep as it is", () => {
    expect(groundOf(valley())(-18, 0)).toBeCloseTo(190, 1);
  });

  it("lays the ground a little below the street where the bridge has its own slab", () => {
    const scene = valley();
    const ground = groundOf(scene);
    const onSlab = scene.ways.filter((w) => w.d && !w.b).map((w) => along(w)[1]);
    for (const { e, n, y } of onSlab) {
      expect(ground(e, n)).toBeLessThan(y - 0.03);
      expect(ground(e, n)).toBeGreaterThan(y - 0.1);
    }
  });

  it("brings the ground to the height of the street, so that nobody floats or sinks", () => {
    const { raw, way } = sketch();
    way({ highway: "residential" }, [-90, 0], [90, 0]);
    const hump = (e: number) => 200 + 1.5 * Math.exp(-((e / 8) ** 2)); // the street is smoother than the survey says
    const scene = sceneOf(raw, hump);
    const ground = groundOf(scene);
    const spots = scene.ways.flatMap(along);
    expect(Math.max(...spots.map(({ e, y }) => hump(e) - y))).toBeGreaterThan(0.4);
    for (const { e, n, y } of spots) expect(Math.abs(ground(e, n) - y)).toBeLessThan(0.05);
  });

  it("counts the steps of a stairway and keeps the ground underneath them", () => {
    const { raw, way } = sketch();
    way({ highway: "footway" }, [-60, 0], [0, 0]);
    way({ highway: "steps", step_count: "30" }, [0, 0], [12, 0]);
    way({ highway: "footway" }, [12, 0], [60, 0]);
    const scene = sceneOf(raw, (e) => 200 + Math.min(12, Math.max(0, e)) * 0.41, { precise: true });
    const [stairs] = scene.ways.filter((w) => w.k === "steps");
    expect(stairs.steps).toBe(30);
    const { e, n, y } = along(stairs)[1];
    expect(groundOf(scene)(e, n)).toBeLessThan(y - 0.2);
    expect(groundOf(scene)(e, n)).toBeGreaterThan(y - 0.6);
  });

  it("draws no stairs that only go down to the metro", () => {
    const { raw, way } = sketch();
    way({ highway: "footway" }, [-60, 30], [60, 30]);
    way({ highway: "steps", step_count: "30", incline: "down" }, [0, 0], [10, 0]);
    way({ highway: "footway", tunnel: "yes" }, [10, 0], [60, 0]);
    const scene = sceneOf(raw);
    expect(scene.ways.map((w) => w.k)).toEqual(expect.arrayContaining(["footway"]));
    expect(scene.ways.some((w) => w.k === "steps")).toBe(false);
    expect(groundOf(scene)(6, 0)).toBeCloseTo(200, 1);
  });

  it("gives a house its measured height and stands it on its lowest corner", () => {
    const { raw, way, block } = sketch();
    way({ highway: "residential" }, [-60, 0], [60, 0]);
    const measured = block({ building: "yes", height: "7" }, 10, 20, 20, 15);
    block({ building: "yes", height: "7" }, -40, 20, 20, 15);
    const scene = sceneOf(raw, (e) => 200 + e * 0.1, { precise: true, roofs: new Map([[measured, [12.5, 17]]]) });
    const [house, other] = scene.buildings;
    expect(house).toMatchObject({ h: 17, rh: 4.5, roof: "hipped" });
    expect(house.y).toBeCloseTo(201, 1);
    expect(other).toMatchObject({ h: 7, roof: "unknown" });
  });

  it("draws the parts of a building instead of its outline", () => {
    const { raw, way, block } = sketch();
    way({ highway: "residential" }, [-60, 0], [60, 0]);
    block({ building: "church", height: "20" }, 0, 20, 30, 20);
    block({ "building:part": "yes", height: "20" }, 0, 20, 20, 20);
    block({ "building:part": "tower", height: "45" }, 20, 20, 10, 20);
    expect(sceneOf(raw).buildings.map((b) => b.h).sort()).toEqual([20, 45]);
  });

  it("marks the way through a house and leaves tunnels out", () => {
    const { raw, way, block } = sketch();
    way({ highway: "footway", name: "Lane" }, [-60, 0], [0, 0]);
    way({ highway: "footway", tunnel: "building_passage", name: "Arch" }, [0, 0], [15, 0]);
    way({ highway: "footway", name: "Lane" }, [15, 0], [60, 0]);
    way({ highway: "footway", tunnel: "yes" }, [0, -40], [0, 40]);
    block({ building: "yes" }, 0, -20, 15, 40);
    const { ways } = sceneOf(raw);
    expect(ways.filter((w) => w.t).map((w) => [w.p[0], w.p[3]])).toEqual([[0, 15]]);
    expect(ways.every((w) => along(w)[1].n === 0)).toBe(true);
  });

  it("lets a pond lie flat, no higher than any of its banks", () => {
    const { raw, way, block } = sketch();
    way({ highway: "footway" }, [-80, -40], [80, 60]);
    block({ natural: "water" }, 0, 0, 40, 30);
    const [pond] = sceneOf(raw, (e) => 200 + e * 0.05, { precise: true }).water;
    expect(pond.y).toBeCloseTo(200, 1);
  });
});

describe("the drawing in pieces", () => {
  /** A town 1.2 km wide: a street on a bridge over a river, a long wall, houses and trees everywhere. */
  function wide() {
    const { raw, dot, way, block } = sketch();
    way({ highway: "residential", surface: "asphalt" }, [-600, 0], [-60, 0]);
    way({ highway: "residential", surface: "asphalt", bridge: "yes" }, [-60, 0], [60, 0]);
    way({ highway: "residential", surface: "asphalt" }, [60, 0], [600, 0]);
    way({ highway: "footway" }, [-600, 200], [600, 230]);
    way({ highway: "footway" }, [-600, -300], [600, -330]);
    way({ man_made: "bridge" }, [-60, -6], [60, -6], [60, 6], [-60, 6], [-60, -6]);
    way({ natural: "water", water: "river" }, [-40, -900], [40, -900], [40, 900], [-40, 900], [-40, -900]);
    way({ barrier: "wall", height: "2" }, [-580, 100], [-90, 160]);
    for (let e = -590; e < 580; e += 45) for (const n of [20, 60, -40, 250, -200]) if (Math.abs(e + 10) > 90) block({ building: "yes", height: "12" }, e, n, 24, 18);
    for (let e = -580; e < 580; e += 70) dot(e, 12, { natural: "tree" });
    const d = drawn(raw, (e) => 200 + e * 0.004 - (Math.abs(e) < 40 ? 9 : 0), { precise: true });
    const pieces = Array.from({ length: d.pieces.cols * d.pieces.rows }, (_, k) => d.piece(k % d.pieces.cols, Math.floor(k / d.pieces.cols))!);
    return { d, pieces, whole: d.cut() };
  }
  const { d, pieces, whole } = wide();
  const long = (w: Scene["walls"][number]) => w.p.reduce((sum, _, i) => (i > 1 && i % 2 === 0 ? sum + Math.hypot(w.p[i] - w.p[i - 2], w.p[i + 1] - w.p[i - 1]) : sum), 0);

  it("has every house, tree and wall in exactly one of them", () => {
    expect(pieces.length).toBeGreaterThan(6);
    expect(whole.buildings.length).toBeGreaterThan(80);
    const own = pieces.flatMap((s) => s.buildings.filter((b) => !b.n));
    expect(own.map((b) => String(b.o)).sort()).toEqual(whole.buildings.map((b) => String(b.o)).sort());
    expect(pieces.flatMap((s) => s.trees)).toHaveLength(whole.trees.length);
    const edge = 1; // a wall can end beyond the last piece
    expect(Math.abs(pieces.flatMap((s) => s.walls).reduce((sum, w) => sum + long(w), 0) - whole.walls.reduce((sum, w) => sum + long(w), 0))).toBeLessThan(edge);
  });

  it("knows about the houses that reach in from next door, and about every street that touches it", () => {
    const guests = pieces.flatMap((s) => s.buildings.filter((b) => b.n));
    expect(guests.length).toBeGreaterThan(0);
    for (const s of pieces) {
      const [x0, z0, x1, z1] = s.core!;
      const inside = whole.ways.filter(({ p }) => [0, 0.25, 0.5, 0.75, 1].some((t) => p[0] + (p[3] - p[0]) * t > x0 && p[0] + (p[3] - p[0]) * t < x1 && p[2] + (p[5] - p[2]) * t > z0 && p[2] + (p[5] - p[2]) * t < z1));
      for (const w of inside) expect(s.ways).toContainEqual(w);
    }
  });

  it("lays the ground without a step from one to the next", () => {
    const height = groundOf(whole);
    for (const s of pieces) {
      const g = groundOf(s);
      const [x0, z0, x1, z1] = s.core!;
      for (const t of [0, 0.31, 0.77, 1]) for (const [x, z] of [[x0, z0 + (z1 - z0) * t], [x1, z0 + (z1 - z0) * t], [x0 + (x1 - x0) * t, z0], [x0 + (x1 - x0) * t, z1]]) if (x < 600 && Math.abs(z) < 300) expect(Math.abs(g(x, -z) - height(x, -z))).toBeLessThan(0.021);
    }
  });

  it("lets a river carry on where the last piece ended", () => {
    const at = new Map<string, number[]>();
    for (const s of pieces) for (const w of s.water) if (w.at) [[0, 1], [2, 1], [0, 3], [2, 3]].forEach(([x, z], i) => { const k = `${s.core![x]},${s.core![z]}`; at.set(k, [...(at.get(k) ?? []), w.at![i]]); });
    const shared = [...at.values()].filter((v) => v.length > 1);
    expect(shared.length).toBeGreaterThan(1);
    for (const v of shared) expect(new Set(v).size).toBe(1);
    for (const [y] of shared) expect(Math.abs(y - 191)).toBeLessThan(0.3);
  });

  it("draws a bridge once, whole, with the river below it", () => {
    const bridges = pieces.flatMap((s) => s.bridges!);
    expect(bridges).toHaveLength(1);
    expect(bridges[0].decks).toEqual(whole.decks);
    expect(bridges[0].water).toHaveLength(1);
    const { minX, minZ, step, cols, rows } = bridges[0].ground;
    expect([minX < -60, minZ < -6, minX + (cols - 1) * step > 60, minZ + (rows - 1) * step > 6]).toEqual([true, true, true, true]);
  });

  it("has nothing outside its rows and columns", () => {
    const { cols, rows } = d.pieces;
    for (const [i, j] of [[-1, 0], [cols, 0], [0, rows], [0, -1], [0.5, 0]]) expect(d.piece(i, j)).toBeNull();
  });
});

// ---------------------------------------------------------------- kerbs

describe("kerbs and pavements", () => {
  /** A street to the east with 4 m of roadway and a pavement to the north, and 3 m of roadway and nothing else to the south. */
  const paving = (_e: number, n: number) => (n > -3 && n < 4 ? 1 : n >= 4 && n < 6 ? 2 : 0);
  function place() {
    const { raw, way } = sketch();
    way({ highway: "residential", name: "Long Street" }, [-100, 0], [0, 0], [100, 0]);
    return { map: raw, paving } satisfies MadeUpPlace;
  }

  it("are read from the technical map, left and right of every stretch", async () => {
    const { map, paving } = place();
    publicServers({ map, paving });
    const kerbs = await kerbsOf(map);
    expect(kerbs.map(([way, start]) => [way, start])).toEqual([[4, 1], [4, 2]]);
    for (const [, , left, right] of kerbs) {
      if (!left || !right) throw new Error("nothing seen there");
      [4, 4, 6].forEach((m, i) => expect(Math.abs(left[i] - m)).toBeLessThan(0.3));
      expect(Math.abs(right[0] - 3)).toBeLessThan(0.3);
      expect(right[2]).toBe(0);
    }
  });

  it("are read only for the stretches somebody asks for", async () => {
    const { map, paving } = place();
    publicServers({ map, paving });
    expect((await kerbsOf(map, (p) => metres(p).e > -50)).map(([, start]) => start)).toEqual([2]);
  });

  it("are kept on the disk with the area, and the survey office is named", async () => {
    const asked = publicServers(place());
    const area = await (await freshStart()).areaFor([TOWN]);
    expect(asked.some(isPlan)).toBe(true);
    asked.length = 0;
    const again = await (await freshStart()).areaFor([TOWN]);
    expect(asked).toEqual([]);
    for (const { world, credits } of [area, again]) {
      expect(world.graph.edges.every((e) => e.beside)).toBe(true);
      expect(credits.join()).toContain("technical map");
    }
  });

  it("come from the map when the technical map is down, and the roofs are measured all the same", async () => {
    noWaiting();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const asked = publicServers({ ...place(), trouble: (url) => (isPlan(url) ? new Response("down", { status: 500 }) : undefined) });
    const { world, credits } = await (await freshStart()).areaFor([TOWN]);
    expect(world.graph.edges.length).toBeGreaterThan(0);
    expect(world.graph.edges.some((e) => e.beside)).toBe(false);
    expect(credits.join()).not.toContain("technical map");
    expect(asked.some(isSurvey)).toBe(true);
    expect(warn).toHaveBeenCalledOnce();
  });

  it("are drawn where they are: the roadway from kerb to kerb, and the pavement beside it", () => {
    const { map } = place();
    const scene = sceneOf(map, undefined, { kerbs: [[4, 1, [4, 4, 6], [3, 0, 0]], [4, 2, [4, 4, 6], [3, 0, 0]]] });
    for (const w of scene.ways) {
      expect(w.w).toBe(7);
      for (const { n } of along(w)) expect(n).toBeCloseTo(0.5, 1);
    }
    expect(scene.walks!.reduce((sum, [ax, , bx]) => sum + bx - ax, 0)).toBeCloseTo(200, 0);
    for (const [, az, , bz, wide] of scene.walks!) {
      expect(wide).toBe(2);
      for (const z of [az, bz]) expect(-z).toBeCloseTo(5, 1);
    }
    expect(sceneOf(map).walks).toEqual([]);
  });
});

// ---------------------------------------------------------------- across town

describe("a trip across town", () => {
  const at = (e: number, n: number) => new Frame(TOWN).toLatLng({ x: e, z: -n });
  /** A main street 6 km to the east, side streets and a house beside every one of them. */
  function city(): OsmRaw {
    const { raw, way, block } = sketch();
    const corners = Array.from({ length: 31 }, (_, i): Spot => [i * 200, 0]);
    way({ highway: "secondary", name: "Main Street", surface: "asphalt" }, ...corners);
    for (const [e] of corners) {
      way({ highway: "residential", name: `Side Street ${e / 200}` }, [e, 0], [e, 150], [e, 2500]);
      block({ building: "yes", height: "10" }, e + 20, 20, 30, 20);
      block({ building: "yes", height: "10" }, e + 20, 2300, 30, 20);
    }
    return raw;
  }
  const FAR = at(6000, 0);
  const planner = (url: URL) => (url.host === "routing.openstreetmap.de" ? new Response(JSON.stringify({ routes: [{ distance: 6000, geometry: { coordinates: [TOWN, FAR].map((p) => [p.lng, p.lat]) }, legs: [{ steps: [] }] }] })) : undefined);
  /** What was asked of those who have the city, not of the planner. */
  const asks = (asked: URL[]) => asked.filter((url) => url.host !== "routing.openstreetmap.de");
  afterEach(() => fs.rm(`${dir}/tiles`, { recursive: true, force: true }));

  /** Can he get from a to b on the streets that were loaded? */
  function connected({ world: { graph, map } }: Area, a: LatLng, b: LatLng) {
    const near = (p: LatLng) => { const q = map.frame.toLocal(p); return graph.nodes.reduce((best, n) => (Math.hypot(n.x - q.x, n.z - q.z) < Math.hypot(best.x - q.x, best.z - q.z) ? n : best)); };
    const goal = near(b).id;
    const seen = new Set([near(a).id]);
    for (const id of seen) for (const e of graph.nodes[id].edges) seen.add(graph.edges[e].a === id ? graph.edges[e].b : graph.edges[e].a);
    return seen.has(goal);
  }

  it("loads a strip along the way, joined up from end to end, and nothing of it twice", async () => {
    noWaiting();
    const asked = publicServers({ map: city(), trouble: planner, ground: (p) => 230 + metres(p).e * 0.01, paving: (_e, n) => (Math.abs(n) < 4 ? 1 : Math.abs(n) < 6 ? 2 : 0) });
    const area = await (await freshStart()).areaFor([TOWN, FAR]);
    expect(area.strip).toBeDefined();
    expect(connected(area, TOWN, FAR)).toBe(true);
    const main = area.world.graph.edges.filter((e) => e.name === "Main Street");
    expect(main.every((e) => e.beside?.every((s) => s && s[2] > 5))).toBe(true);
    // The far ends of the side streets are not on the way.
    const { frame, buildings } = area.world.map;
    expect(buildings.length).toBeGreaterThan(28);
    expect(Math.max(...buildings.map((b) => -b.box.minZ))).toBeLessThan(1200);
    for (const e of [100, 3000, 5900]) expect(Math.abs(area.world.ground.at(frame.toLocal(at(e, 5))) - (230 + e * 0.01))).toBeLessThan(0.1);

    asked.length = 0;
    const again = await (await freshStart()).areaFor([TOWN, FAR]);
    expect(asks(asked)).toEqual([]);
    expect(again.world.graph.edges.length).toBe(area.world.graph.edges.length);
    expect(again.world.graph.edges.map((e) => e.beside)).toEqual(area.world.graph.edges.map((e) => e.beside));
    expect(again.world.map.buildings.map((b) => b.id)).toEqual(area.world.map.buildings.map((b) => b.id));
  }, 30_000);

  it("holds every stop along the way, but not what lies beside it", async () => {
    noWaiting();
    publicServers({ map: city(), trouble: planner });
    const { areaFor, holds } = await freshStart();
    const area = await areaFor([TOWN, FAR]);
    expect(holds(area, [at(2000, 20), at(4500, 0)])).toBe(true);
    expect(holds(area, [at(2000, 20), at(3000, 1800)])).toBe(false);
    expect(await areaFor([at(900, 0), at(5000, 0)])).toBe(area);
  }, 30_000);

  it("goes straight ahead when the route planner is out of order", async () => {
    noWaiting();
    publicServers({ map: city(), trouble: (url) => (planner(url) ? new Response("busy", { status: 503 }) : undefined) });
    const area = await (await freshStart()).areaFor([TOWN, FAR]);
    expect(connected(area, TOWN, FAR)).toBe(true);
  }, 30_000);

  it("draws only where the strip is", async () => {
    noWaiting();
    publicServers({ map: city(), trouble: planner });
    const area = await (await freshStart()).areaFor([TOWN, FAR]);
    const { pieces } = finish(Drawing.of(area, "strip"));
    const there = [...pieces.has].filter((c) => c === "1").length;
    expect(there).toBeGreaterThan(20);
    expect(there).toBeLessThan(pieces.has.length);
  }, 30_000);
});
