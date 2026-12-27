/** What `npm run traveller:street` needs before anybody can go outside: a public address, and a link that a phone can read off the screen. */
import { afterEach, describe, expect, it } from "vitest";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const script = (name: string) => import(pathToFileURL(path.join(import.meta.dirname, "../../../scripts", name)).href);
const { qr, draw } = (await script("qr.mjs")) as { qr(text: string): number[][] | null; draw(m: number[][]): string };
const { openTunnel } = (await script("tunnel.mjs")) as { openTunnel(port: number, o?: { patience?: number }): Promise<{ url: string; child: { pid: number } | null }> };

/** Reads such a pattern the way a phone does, only without a camera. No repair: a single wrong square is an error. */
function read(m: number[][]): string {
  const n = m.length;
  const v = (n - 21) / 4;
  let format = 0;
  for (let i = 0; i < 15; i++) format |= m[i < 6 ? i : i < 8 ? i + 1 : n - 15 + i][8] << i;
  const second = Array.from({ length: 15 }, (_, i) => m[8][i < 8 ? n - 1 - i : i < 9 ? 7 : 14 - i] << i).reduce((a, b) => a | b);
  expect(second).toBe(format);
  format ^= 0x5412;
  expect(format >> 13).toBe(1); // the weakest correction
  const mask = [(r: number, c: number) => (r + c) % 2, (r: number) => r % 2, (_: number, c: number) => c % 3, (r: number, c: number) => (r + c) % 3, (r: number, c: number) => ((r >> 1) + Math.floor(c / 3)) % 2, (r: number, c: number) => ((r * c) % 2) + ((r * c) % 3), (r: number, c: number) => (((r * c) % 2) + ((r * c) % 3)) % 2, (r: number, c: number) => (((r + c) % 2) + ((r * c) % 3)) % 2][(format >> 10) & 7];
  const free = (r: number, c: number) => !(r === 6 || c === 6 || (r < 9 && c < 9) || (r < 9 && c >= n - 8) || (r >= n - 8 && c < 9) || (v > 0 && Math.abs(r - (n - 7)) < 3 && Math.abs(c - (n - 7)) < 3));
  let bits = "";
  for (let c = n - 1, up = true; c > 0; c -= 2, up = !up) {
    if (c === 6) c--;
    for (let i = 0; i < n; i++) for (const x of [c, c - 1]) if (free(up ? n - 1 - i : i, x)) bits += m[up ? n - 1 - i : i][x] ^ (mask(up ? n - 1 - i : i, x) === 0 ? 1 : 0);
  }
  expect(bits.slice(0, 4)).toBe("0100");
  const length = parseInt(bits.slice(4, 12), 2);
  return Buffer.from(Array.from({ length }, (_, i) => parseInt(bits.slice(12 + i * 8, 20 + i * 8), 2))).toString("utf8");
}

describe("the link as a square code", () => {
  it("says what it should, at every size it has", () => {
    for (const n of [1, 17, 18, 32, 33, 53, 54, 78, 79, 106]) {
      const text = "https://witty-lamp.ngrok-free.app/#k=Zv-0_abcDEF".repeat(3).slice(0, n);
      expect(read(qr(text)!)).toBe(text);
    }
    expect(qr("x".repeat(107))).toBeNull();
  });

  it("is the very pattern that other programs make of the same text", () => {
    // Compared with the packages `qrcode` 1.5.4 and `jsqr` 1.4.0 on 26 December 2026.
    expect(qr("https://a.bc/#k=1")!.map((r) => r.join("").replace(/0/g, ".").replace(/1/g, "#"))).toEqual(SAMPLE);
  });

  it("keeps a light margin around it, in a terminal of any colour", () => {
    const lines = draw(qr("https://a.bc")!).split("\n");
    for (const l of lines) expect(l).toMatch(/^\x1b\[107;30m {3}.* {3}\x1b\[0m$/);
    expect(lines[0].replace(/\x1b\[[\d;]*m/g, "").trim()).toBe("");
  });
});

describe("a public address through ngrok", () => {
  const PATH = process.env.PATH;
  const started: number[] = [];
  const made: string[] = [];
  afterEach(async () => {
    process.env.PATH = PATH;
    for (const pid of started.splice(0)) process.kill(-pid, "SIGTERM");
    for (const dir of made.splice(0)) await fs.rm(dir, { recursive: true, force: true });
  });
  /** A stand-in for ngrok that opens nothing and only says something. */
  async function pretend(does: string) {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "no-ngrok-"));
    made.push(dir);
    await fs.writeFile(path.join(dir, "ngrok"), `#!/bin/sh\necho "$@" > "$(dirname "$0")/asked"\n${does}\n`, { mode: 0o755 });
    process.env.PATH = `${dir}:${PATH}`;
    return () => fs.readFile(path.join(dir, "asked"), "utf8");
  }
  const say = (o: object) => `printf '%s\\n' '${JSON.stringify(o)}'`;

  it("starts one for the port and hands on its address", async () => {
    const asked = await pretend(`${say({ lvl: "info", msg: "starting" })}\n${say({ msg: "started tunnel", addr: "http://localhost:48790", url: "https://witty-lamp.ngrok-free.app" })}\nexec sleep 30`);
    const t = await openTunnel(48790);
    started.push(t.child!.pid);
    expect(t.url).toBe("https://witty-lamp.ngrok-free.app");
    // Its own page would show the key to anybody on this computer.
    expect(await asked()).toMatch(/^http 48790 .*--inspect=false/);
  });

  it("says in plain words what to do when ngrok refuses", async () => {
    await pretend(`${say({ lvl: "eror", err: 'Your ngrok-agent version "3.22.1" is too old.\r\n\r\nERR_NGROK_121\r\n' })}\nexit 1`);
    await expect(openTunnel(48790)).rejects.toThrow("sudo ngrok update");
    await pretend(`echo 'ERROR:  Usage of ngrok requires a verified account and authtoken. ERR_NGROK_4018' >&2\nexit 1`);
    await expect(openTunnel(48790)).rejects.toThrow("ngrok config add-authtoken");
    await pretend(`${say({ lvl: "eror", err: "This account has reached its limit.\r\n\r\nERR_NGROK_727\r\n" })}\nexit 1`);
    await expect(openTunnel(48790)).rejects.toThrow(/This account has reached its limit.*err_ngrok_727/s);
    await pretend("exit 3");
    await expect(openTunnel(48790)).rejects.toThrow("code 3");
  });

  it("does not wait for ever, and leaves nothing running", async () => {
    await pretend('echo $$ > "$(dirname "$0")/pid"\nexec sleep 30');
    const dir = process.env.PATH!.split(":")[0];
    await expect(openTunnel(48790, { patience: 300 })).rejects.toThrow("did not answer");
    const pid = Number(await fs.readFile(path.join(dir, "pid"), "utf8"));
    await new Promise((r) => setTimeout(r, 100));
    expect(() => process.kill(pid, 0)).toThrow();
  });

  it("uses one that runs already", async () => {
    const asked = await pretend("exit 1");
    const status = http.createServer((_, res) => res.end(JSON.stringify({ tunnels: [{ public_url: "https://other.ngrok-free.app", config: { addr: "http://localhost:5175" } }, { public_url: "https://mine.ngrok-free.app", config: { addr: "http://localhost:48790" } }] })));
    const free = await new Promise<boolean>((done) => status.once("error", () => done(false)).listen(4041, "127.0.0.1", () => done(true)));
    if (!free) return; // a real one is running here
    try {
      expect(await openTunnel(48790)).toEqual({ url: "https://mine.ngrok-free.app", child: null });
      await expect(asked()).rejects.toThrow();
    } finally {
      status.close();
    }
  });
});

const SAMPLE = `
#######...##..#######
#.....#.#...#.#.....#
#.###.#..#.#..#.###.#
#.###.#.#.#...#.###.#
#.###.#..#....#.###.#
#.....#.#..##.#.....#
#######.#.#.#.#######
.........#.#.........
#####.####..##.#.#.#.
##.###...##..########
..#...###.#.####..##.
.#.......###.#..###..
#..##.##.###..#.##..#
........#.#....####.#
#######.#...##.#..##.
#.....#..###...#####.
#.###.#.#.#.#.####...
#.###.#.#....##.#.##.
#.###.#.##.##.##..#..
#.....#.###..#..###..
#######.###.#.##.#.#.`.trim().split("\n");
