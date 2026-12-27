/**
 * The traveller's addresses, all under /traveller/. One server hook in server.ts
 * hands over every request that starts with that; the rest of the API is untouched.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { promisify } from "node:util";
import { gzip } from "node:zlib";
import { ITEM_LABELS, OBSTACLES, OUTFITS, TEMPERAMENTS, type ItemKind, type LatLng, type Message, type MissionSpec, type ObstacleKind, type OutfitId, type Role, type Style, type TaskVerb, type TravelMode } from "@rundown/rungent-ai/traveller";
import { within } from "./clock.js";
import { cleanNumber, onlyRehearsed } from "./phone.js";
import { Session } from "./session.js";

const zip = promisify(gzip);
const VERBS: TaskVerb[] = ["go", "pick_up", "deliver", "look", "call"];
const ROLES: Role[] = ["public", "hunter", "agent"];
const BY: TravelMode[] = ["foot", "bike", "car"];
const MAX_VIEWERS = 40;
/** Bytes a viewer may be behind before it has to connect again. */
const MAX_BEHIND = 3_000_000;

let session: Session | null = null;
let viewers = 0;
const live = () => (session ??= new Session());

class BadRequest extends Error {}

const HEADERS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "content-type", "Access-Control-Allow-Methods": "GET, POST, OPTIONS" };

function json(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { "Content-Type": "application/json", ...HEADERS });
  res.end(JSON.stringify(body));
}

async function body(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > 64_000) throw new BadRequest("That is too much text.");
    chunks.push(c as Buffer);
  }
  if (!size) return {};
  try {
    const v = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (v && typeof v === "object" && !Array.isArray(v)) return v;
  } catch {
    // falls through to the same answer
  }
  throw new BadRequest("Send a JSON object.");
}

function oneOf<T extends string>(v: unknown, list: readonly T[], what: string): T {
  if (typeof v === "string" && (list as readonly string[]).includes(v)) return v as T;
  throw new BadRequest(`${what} must be one of: ${list.join(", ")}.`);
}
function text(v: unknown, max: number, what: string): string {
  if (typeof v !== "string" || !v.trim()) throw new BadRequest(`${what} is missing.`);
  return v.trim().slice(0, max);
}
function latLng(v: unknown): LatLng {
  const p = (v ?? {}) as Record<string, unknown>;
  const lat = Number(p.lat);
  const lng = Number(p.lng);
  if (p.lat === undefined || p.lng === undefined || !(Math.abs(lat) <= 85) || !(Math.abs(lng) <= 180)) throw new BadRequest("A place needs lat and lng.");
  return { lat, lng };
}
const number = (v: unknown, lo: number, hi: number, otherwise: number) => (Number.isFinite(Number(v)) && v !== null && v !== undefined ? Math.min(hi, Math.max(lo, Number(v))) : otherwise);

/** Handles the request and returns true if it was for the traveller. */
export async function travellerRoutes(req: IncomingMessage, res: ServerResponse): Promise<boolean> {
  // A request line like `GET //` is no address at all. One of those must never take the whole server down.
  const url = URL.canParse(req.url ?? "/", "http://local") ? new URL(req.url ?? "/", "http://local") : null;
  if (!url) {
    json(res, 400, { error: "That is not an address." });
    return true;
  }
  if (!url.pathname.startsWith("/traveller/")) return false;
  const what = `${req.method} ${url.pathname.slice("/traveller/".length)}`;
  try {
    await handle(what, url, req, res);
  } catch (e) {
    if (!(e instanceof BadRequest)) console.error(`[traveller] ${what}:`, e instanceof Error ? e.message : e);
    if (!res.headersSent) json(res, e instanceof BadRequest ? 400 : 422, { error: e instanceof Error ? e.message : String(e) });
    else res.end();
  }
  return true;
}

async function handle(what: string, url: URL, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const s = live();
  if (req.method === "POST") mayI(what === "POST player" ? players : everybody);
  const ok = (extra: object = {}) => json(res, 200, { ok: true, ...extra });
  switch (what) {
    case "GET stream":
      return stream(s, req, res);

    case "GET scene": {
      const [near, piece] = ["near", "piece"].map((k) => url.searchParams.get(k)?.split(","));
      if (!near && !(piece?.length === 2 && piece.every((v) => /^\d{1,3}$/.test(v)))) throw new BadRequest("Which piece of the scene?");
      const scene = await s.scene(near ? { at: latLng({ lat: near[0], lng: near[1] }), r: number(url.searchParams.get("r"), 60, 400, 240) } : { piece: [Number(piece![0]), Number(piece![1])] });
      const raw = JSON.stringify(scene);
      // Only the exact scene somebody asked for may be kept. The next one has another name.
      const keep = url.searchParams.get("v") === scene.id;
      const packed = /gzip/.test(String(req.headers["accept-encoding"] ?? ""));
      res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": keep ? "private, max-age=3600" : "no-store", ...(packed ? { "Content-Encoding": "gzip" } : {}), ...HEADERS });
      res.end(packed ? await zip(raw, { level: 5 }) : raw);
      return;
    }

    case "GET places":
      // `near` is for suggestions while somebody types: only the loaded map, never the public address search.
      return json(res, 200, { places: url.searchParams.get("q") ? await s.search(url.searchParams.get("q")!.slice(0, 120), url.searchParams.has("near")) : s.famousPlaces() });

    case "POST tell":
      return ok(await s.tell(text((await body(req)).text, 400, "text")));

    case "POST go": {
      const b = await body(req);
      const raw: unknown[] = Array.isArray(b.tasks) ? b.tasks : [{ verb: "go", place: b.to }];
      if (!raw.length || raw.some((t) => !t || typeof t !== "object")) throw new BadRequest("A mission needs at least one task with a place.");
      /** A place is `{lat, lng}` or `{name, at: {lat, lng}}`, or just its name if it is around here. */
      const placeOf = async (v: unknown) => {
        if (typeof v === "string") {
          const name = text(v, 120, "The place");
          const known = await s.locate(name);
          if (!known) throw new BadRequest(`I do not know where ${name} is.`);
          return known;
        }
        const p = v as { name?: unknown; at?: unknown } | undefined;
        return { name: typeof p?.name === "string" && p.name.trim() ? p.name.trim().slice(0, 80) : "that spot", at: latLng(p?.at ?? p) };
      };
      const tasks: MissionSpec["tasks"] = [];
      for (const t of (raw as Array<Record<string, unknown>>).slice(0, 12))
        tasks.push({
          verb: oneOf(t.verb ?? "go", VERBS, "verb"),
          place: await placeOf(t.place),
          item: typeof t.item === "string" ? t.item.slice(0, 40) : undefined,
          note: typeof t.note === "string" ? t.note.slice(0, 200) : undefined,
        });
      const deadlineS = b.deadlineS === undefined ? undefined : number(b.deadlineS, 30, 86_400, 3600);
      const spec: MissionSpec = {
        title: typeof b.title === "string" ? b.title.slice(0, 80) : `Get to ${tasks[tasks.length - 1].place.name}`,
        goal: typeof b.goal === "string" ? b.goal.slice(0, 200) : `Get to ${tasks.map((t) => t.place.name).join(", then ")}`,
        style: b.style === undefined ? "stroll" : oneOf(b.style, Object.keys(TEMPERAMENTS) as Style[], "style"),
        outfit: b.outfit === undefined ? undefined : oneOf(b.outfit, OUTFITS, "outfit"),
        by: b.by === undefined || b.by === null ? undefined : oneOf(b.by, BY, "by"),
        deadlineS,
        due: deadlineS === undefined ? undefined : within(deadlineS),
        tasks,
      };
      if (b.from !== undefined && b.from !== null) await s.place((await placeOf(b.from)).at);
      await s.go(spec);
      return ok();
    }

    case "POST place":
      await s.place(latLng(await body(req)));
      return ok();

    case "POST stop":
      s.stop();
      return ok();

    case "POST obstacle": {
      const b = await body(req);
      if (typeof b.remove === "string") {
        s.removeObstacle(b.remove);
        return ok();
      }
      return ok({ id: s.obstacle(oneOf(b.kind, Object.keys(OBSTACLES) as ObstacleKind[], "kind"), number(b.aheadM, 6, 80, 16)) });
    }

    case "POST gift": {
      const b = await body(req);
      s.gift(oneOf(b.item, Object.keys(ITEM_LABELS) as ItemKind[], "item"), typeof b.name === "string" ? b.name.slice(0, 40) : "You", typeof b.id === "string" ? b.id : undefined);
      return ok();
    }

    case "POST denounce": {
      const b = await body(req);
      s.denounce(typeof b.name === "string" ? b.name.slice(0, 40) : "You", typeof b.id === "string" ? b.id : undefined);
      return ok();
    }

    case "POST clothes":
      s.clothes(oneOf<OutfitId>((await body(req)).outfit, OUTFITS, "outfit"));
      return ok();

    case "POST style":
      s.style(oneOf((await body(req)).style, Object.keys(TEMPERAMENTS) as Style[], "style"));
      return ok();

    case "POST company":
      s.company(oneOf((await body(req)).role, ROLES, "role"));
      return ok();

    case "POST player": {
      const b = await body(req);
      s.player({ id: text(b.id, 60, "id"), name: text(b.name ?? "Player", 40, "name"), role: oneOf(b.role ?? "public", ["public", "hunter"] as const, "role"), at: latLng(b), headingDeg: b.headingDeg === undefined ? undefined : number(b.headingDeg, -360, 720, 0), street: b.street === true });
      return ok();
    }

    // Somebody looks for him through the camera of their phone.
    case "POST street":
      return ok(await s.street(latLng(await body(req))));

    case "POST pass": {
      const b = await body(req);
      return ok(await s.pass({ id: text(b.id, 60, "id"), at: latLng(b), headingDeg: b.headingDeg === undefined ? undefined : number(b.headingDeg, -720, 720, 0), meet: b.meet === true }));
    }

    case "POST speed":
      s.setSpeed(number((await body(req)).x, 0, 8, 1));
      return ok();

    case "POST forget":
      await s.forget((await body(req)).keepSkills !== false);
      return ok();

    case "POST call": {
      const b = await body(req);
      const phone = cleanNumber(text(b.phone, 24, "phone"));
      const sure = b.confirmed === true;
      const key = b.when === "arrival" ? s.callOnArrival(phone, sure) : s.phoneNow(phone, text(b.message, 300, "message"), sure);
      return ok({ key, rehearsal: onlyRehearsed(phone, sure) });
    }

    // Only whoever asked for the call holds its key.
    case "GET call":
      return json(res, 200, { call: s.callFor(url.searchParams.get("key") ?? "") });

    default:
      return json(res, 404, { error: "The traveller does not know that." });
  }
}

async function stream(s: Session, req: IncomingMessage, res: ServerResponse) {
  if (viewers >= MAX_VIEWERS) return json(res, 503, { error: "Too many people are watching right now." });
  viewers++;
  res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache, no-transform", Connection: "keep-alive", "X-Accel-Buffering": "no", ...HEADERS });
  res.write("retry: 1500\n\n");
  let leave = () => {};
  let gone = false;
  const close = () => {
    if (gone) return;
    gone = true;
    viewers--;
    leave();
  };
  req.on("close", close);
  res.on("error", close);
  const push = (m: Message) => {
    // A viewer on a slow line misses ticks rather than falling further and further behind.
    if (gone || (m.type === "tick" && res.writableLength > 200_000)) return;
    // One that takes nothing at all any more is let go; if it is still alive it connects again.
    if (res.writableLength > MAX_BEHIND) return void res.destroy();
    res.write(`data: ${JSON.stringify(m)}\n\n`);
  };
  leave = s.join(push);
  if (gone) leave();
}

/** A bucket of requests that fills up again: a burst of clicks is fine, a flood is not. */
interface Bucket {
  left: number;
  at: number;
  size: number;
  perS: number;
}
const everybody: Bucket = { left: 40, at: 0, size: 40, perS: 8 };
const players: Bucket = { left: 200, at: 0, size: 200, perS: 100 };

function mayI(b: Bucket) {
  const now = Date.now();
  b.left = Math.min(b.size, b.left + ((now - b.at) / 1000) * b.perS);
  b.at = now;
  if (b.left < 1) throw new BadRequest("Too much at once. Give him a moment.");
  b.left--;
}
