/**
 * The one door through which a phone in the street gets in.
 *
 * A phone lends its camera to https pages only, so it has to come through a public
 * address, and anybody may find that. Behind this door there is one page, built
 * beforehand, and the few orders it needs. All the rest stays at home: the source,
 * the keys, the phone box, his memory. Whoever wants in needs the key from the
 * link. It is a new one at every start and is written down nowhere.
 */
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import fs from "node:fs/promises";
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import path from "node:path";
import { promisify } from "node:util";
import { gzip } from "node:zlib";
import { travellerRoutes } from "./routes.js";

const zip = promisify(gzip);
/** What the page in the phone may ask for. Nothing here costs money, phones anybody or forgets anything. */
const ORDERS = new Set(["GET stream", "GET scene", "POST street", "POST pass", "POST player", "POST stop"]);
const PAGE = "/street.html";
const STAY_S = 12 * 3600;
const MAX_GUESTS = 50;
const KINDS: Record<string, string> = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".webp": "image/webp", ".woff2": "font/woff2", ".json": "application/json", ".glb": "model/gltf-binary" };
const GUARD = {
  "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self' data: blob:; font-src 'self'; worker-src 'self' blob:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  "Permissions-Policy": "camera=(self), geolocation=(self), gyroscope=(self), accelerometer=(self), magnetometer=(self), microphone=()",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
};

interface Page {
  kind: string;
  raw: Buffer;
  packed: Buffer;
}

export interface Gate {
  port: number;
  close(): Promise<void>;
}

/** Every file of the page, read once. A path that is not among them does not exist, however it is spelled. */
async function readPage(dir: string): Promise<Map<string, Page>> {
  const out = new Map<string, Page>();
  for (const f of await fs.readdir(dir, { recursive: true, withFileTypes: true })) {
    const kind = KINDS[path.extname(f.name)];
    if (!f.isFile() || !kind) continue;
    const file = path.join(f.parentPath, f.name);
    const raw = await fs.readFile(file);
    out.set(`/${path.relative(dir, file).split(path.sep).join("/")}`, { kind, raw, packed: await zip(raw, { level: 9 }) });
  }
  if (!out.has(PAGE)) throw new Error(`The page for phones is not built yet: there is no ${path.join(dir, PAGE)}.`);
  return out;
}

const digest = (s: string) => createHash("sha256").update(s).digest();
const same = (a: string, b: string) => timingSafeEqual(digest(a), digest(b));

export async function openGate({ port, key, dir, host = "127.0.0.1" }: { port: number; key: string; dir: string; host?: string }): Promise<Gate> {
  if (key.length < 16) throw new Error("The key for phones is too short.");
  const page = await readPage(dir);
  /** Who has shown the key, and until when that counts. */
  const guests = new Map<string, number>();
  const tries = { left: 10, at: Date.now() };

  const say = (res: ServerResponse, status: number, error: string) => {
    res.writeHead(status, { ...GUARD, "Content-Type": "application/json", "Cache-Control": "no-store" });
    res.end(JSON.stringify({ error }));
  };
  const known = (req: IncomingMessage) => {
    const pass = /(?:^|;\s*)street=([\w-]+)/.exec(req.headers.cookie ?? "")?.[1];
    return !!pass && (guests.get(pass) ?? 0) > Date.now();
  };
  /** Another page in the same browser may send orders as well. Those carry its own address. */
  const foreign = (req: IncomingMessage) => {
    const from = req.headers.origin;
    return !!from && (!URL.canParse(from) || new URL(from).host !== req.headers.host);
  };

  async function enter(req: IncomingMessage, res: ServerResponse) {
    const now = Date.now();
    tries.left = Math.min(10, tries.left + (now - tries.at) / 3000);
    tries.at = now;
    if (tries.left < 1) return say(res, 429, "Too many tries. Wait a moment.");
    let text = "";
    for await (const c of req) if ((text += c).length > 500) return say(res, 413, "That is no key.");
    let k: unknown;
    try {
      k = (JSON.parse(text) as { k?: unknown }).k;
    } catch {
      // no key either
    }
    const again = k === undefined && known(req);
    if (again) {
      // The page was loaded again. The key had left the address bar, but its pass is still good.
      res.writeHead(200, { ...GUARD, "Content-Type": "application/json", "Cache-Control": "no-store" });
      return void res.end('{"ok":true}');
    }
    if (typeof k !== "string" || !same(k, key)) {
      if (k !== undefined) tries.left--;
      return say(res, 403, "This link is no longer good. Take the one that is shown on the computer now.");
    }
    const pass = randomBytes(24).toString("base64url");
    for (const [old, till] of guests) if (till < now) guests.delete(old);
    if (guests.size >= MAX_GUESTS) guests.delete(guests.keys().next().value!);
    guests.set(pass, now + STAY_S * 1000);
    res.writeHead(200, { ...GUARD, "Content-Type": "application/json", "Cache-Control": "no-store", "Set-Cookie": `street=${pass}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=${STAY_S}` });
    res.end('{"ok":true}');
  }

  async function answer(req: IncomingMessage, res: ServerResponse) {
    const at = /^(\/[\w./-]*)(\?.*)?$/.exec(req.url ?? "");
    if (!at) return say(res, 404, "There is nothing here.");
    const [, where, more = ""] = at;
    if (where === "/enter" && req.method === "POST") return foreign(req) ? say(res, 403, "Not from there.") : enter(req, res);
    const order = /^\/scenario-api\/traveller\/([a-z]+)$/.exec(where);
    if (order) {
      if (!known(req) || foreign(req)) return say(res, 403, "Open the link from the computer first.");
      if (!ORDERS.has(`${req.method} ${order[1]}`)) return say(res, 403, "That is not possible from a phone in the street.");
      req.url = `/traveller/${order[1]}${more}`;
      return void (await travellerRoutes(req, res));
    }
    const file = req.method === "GET" || req.method === "HEAD" ? page.get(where === "/" ? PAGE : where) : undefined;
    if (!file) return say(res, 404, "There is nothing here.");
    const packed = /gzip/.test(String(req.headers["accept-encoding"] ?? "")) && file.packed.length < file.raw.length;
    const body = packed ? file.packed : file.raw;
    // The names of built files change with what is in them.
    const keep = where.startsWith("/assets/") ? "public, max-age=31536000, immutable" : "no-store";
    res.writeHead(200, { ...GUARD, "Content-Type": file.kind, "Content-Length": body.length, "Cache-Control": keep, Vary: "Accept-Encoding", ...(packed ? { "Content-Encoding": "gzip" } : {}) });
    res.end(req.method === "HEAD" ? undefined : body);
  }

  const server = http.createServer((req, res) => {
    answer(req, res).catch((e) => {
      console.error("[gate]", e instanceof Error ? e.message : e);
      if (!res.headersSent) say(res, 500, "Something went wrong.");
      else res.end();
    });
  });
  server.maxConnections = 100;
  await new Promise<void>((ok, no) => server.once("error", no).listen(port, host, ok));
  return {
    port: (server.address() as { port: number }).port,
    close: () => {
      server.closeAllConnections();
      return new Promise((r) => server.close(() => r()));
    },
  };
}
