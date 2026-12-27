import http, { type IncomingMessage, type ServerResponse } from "node:http";
import { createClient } from "@supabase/supabase-js";
import { buildRoute, sampleRoute } from "@rundown/rungent-ai/simulator";
import {
  haversineMeters,
  SESSION_MAX_DURATION_MS,
  ENGAGEMENT_RADIUS_M,
  PING_DELAY_S,
  TAKEDOWN_PAYOUT_USDC_AMOUNT,
  SHOOT_RADIUS_M,
  LOCK_HOLD_MS,
  SCOPE_SHOOT_RADIUS_M,
  BODY_BLOCK_RANGE_M,
  BODY_BLOCK_HOLD_MS,
  SETUP_STARTING_WALLET_USDC,
  SETUP_POT_CREDIT_USDC_AMOUNT,
  TIER1_DAILY_LIMIT,
} from "@rundown/shared";
import { findSpawnRoute, findDirectRoute, computeRouteGoogle, attachElevation, type ComputedRoute } from "./spawnLogic.js";
import { findInterceptRoute } from "./interceptLogic.js";
import { findApproachRoute } from "./stashLogic.js";
import { findBurnRoute } from "./burnLogic.js";
import { runSession } from "./runSession.js";
import { runTakedownSession } from "./runTakedownSession.js";
import { runStashSession } from "./runStashSession.js";
import { runBurnSession } from "./runBurnSession.js";
import { runSetupSession } from "./runSetupSession.js";
import { sendUsdc } from "./payout.js";
import { validateShoot, validateCollide, checkClaimDrift, checkTrackContinuity } from "./engageValidation.js";
import { travellerRoutes } from "./traveller/routes.js";
import ws from "ws";

// Node < 22 has no native WebSocket; @supabase realtime needs one at client
// init even though this service never subscribes (same fix as runLeg.ts).
if (!(globalThis as any).WebSocket) (globalThis as any).WebSocket = ws as unknown as typeof WebSocket;

const PORT = Number(process.env.PORT ?? 8787);
const MAPS_KEY = process.env.GOOGLE_MAPS_SERVER_KEY;

const supabase = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!);

function sendJson(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "content-type",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  });
  res.end(JSON.stringify(body));
}

async function readJsonBody(req: IncomingMessage): Promise<any> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  const raw = Buffer.concat(chunks).toString("utf8");
  return raw ? JSON.parse(raw) : {};
}

const SPAWNABLE_SCENARIOS = ["first_contact", "takedown", "through_its_eyes", "the_stash", "burn", "the_setup"] as const;
type SpawnableScenario = (typeof SPAWNABLE_SCENARIOS)[number];
const ITEM_MODES = ["carried", "placed", "decoy"] as const;
type ItemMode = (typeof ITEM_MODES)[number];
const SETUP_ITEM_TYPES = ["bike", "jammer"] as const;
type SetupItemType = (typeof SETUP_ITEM_TYPES)[number];
const WALLET_ADDRESS_RE = /^0x[a-fA-F0-9]{40}$/;

async function handleSpawn(req: IncomingMessage, res: ServerResponse) {
  let body: any;
  try {
    body = await readJsonBody(req);
  } catch {
    return sendJson(res, 400, { error: "Malformed JSON body" });
  }

  const {
    user_id,
    origin_lat,
    origin_lng,
    scenario,
    item_mode,
    item_lat,
    item_lng,
    item_type,
    item_price,
    owner_wallet,
    dest_lat,
    dest_lng,
  } = body ?? {};
  if (
    typeof user_id !== "string" ||
    typeof origin_lat !== "number" ||
    typeof origin_lng !== "number" ||
    !SPAWNABLE_SCENARIOS.includes(scenario)
  ) {
    return sendJson(res, 400, {
      error: `Expected { user_id: string, origin_lat: number, origin_lng: number, scenario: ${SPAWNABLE_SCENARIOS.join("|")} }`,
    });
  }
  const scenarioId = scenario as SpawnableScenario;

  // Scenario 6 (Through Its Eyes) desk mode: an explicit start+end lets the
  // route go directly A->B via Google's real walking directions, instead of
  // findSpawnRoute's random-bearing search for a route that merely passes
  // near a single point. Optional and through_its_eyes-only — every other
  // scenario's spawn behavior is unchanged.
  let destination: { lat: number; lng: number } | null = null;
  if (dest_lat !== undefined || dest_lng !== undefined) {
    if (typeof dest_lat !== "number" || typeof dest_lng !== "number") {
      return sendJson(res, 400, { error: "dest_lat/dest_lng must both be numbers when either is provided" });
    }
    if (scenarioId !== "through_its_eyes") {
      return sendJson(res, 400, { error: "dest_lat/dest_lng is only supported for scenario: through_its_eyes" });
    }
    destination = { lat: dest_lat, lng: dest_lng };
  }

  let itemMode: ItemMode | null = null;
  let itemLat: number | null = null;
  let itemLng: number | null = null;
  if (scenarioId === "the_stash") {
    if (!ITEM_MODES.includes(item_mode)) {
      return sendJson(res, 400, { error: `Expected item_mode: ${ITEM_MODES.join("|")}` });
    }
    itemMode = item_mode as ItemMode;
    if (itemMode !== "carried") {
      if (typeof item_lat !== "number" || typeof item_lng !== "number") {
        return sendJson(res, 400, { error: "placed/decoy item_mode requires item_lat/item_lng" });
      }
      itemLat = item_lat;
      itemLng = item_lng;
    }
  }

  // Scenario 4: the item is always placed at the player's current position
  // (same convention as Stash's placed/decoy modes) — no separate lat/lng in
  // the request. owner_wallet is collected here, before deployment, because
  // the Rungent's purchase settles autonomously mid-session, not on a
  // player-initiated claim like every other scenario's payout.
  let setupItemType: SetupItemType | null = null;
  let setupPrice: string | null = null;
  let ownerWallet: string | null = null;
  if (scenarioId === "the_setup") {
    if (!SETUP_ITEM_TYPES.includes(item_type)) {
      return sendJson(res, 400, { error: `Expected item_type: ${SETUP_ITEM_TYPES.join("|")}` });
    }
    if (typeof item_price !== "string" || !/^\d+(\.\d{1,6})?$/.test(item_price)) {
      return sendJson(res, 400, { error: "Expected item_price: a non-negative decimal string" });
    }
    if (!WALLET_ADDRESS_RE.test(owner_wallet ?? "")) {
      return sendJson(res, 400, { error: "Expected owner_wallet: 0x-address" });
    }
    setupItemType = item_type as SetupItemType;
    setupPrice = item_price;
    ownerWallet = owner_wallet;
  }

  const origin = { lat: origin_lat, lng: origin_lng };

  const computeRoute = MAPS_KEY
    ? (from: typeof origin, to: typeof origin): Promise<ComputedRoute | null> => computeRouteGoogle(from, to, MAPS_KEY)
    : async () => null; // no server key configured -> always use the guaranteed fallback

  // For the_setup, itemLat/itemLng are never set (the item is always at
  // `origin`), so this already evaluates to `origin` for that scenario too.
  const target = itemMode === "carried" || itemLat === null ? origin : { lat: itemLat, lng: itemLng! };

  const { polyline, fallbackUsed, notice } =
    scenarioId === "takedown"
      ? await findInterceptRoute(origin, computeRoute)
      : scenarioId === "the_stash" || scenarioId === "the_setup"
        ? await findApproachRoute(target, computeRoute)
        : scenarioId === "burn"
          ? await findBurnRoute(origin, computeRoute)
          : destination
            ? await findDirectRoute(origin, destination, computeRoute)
            : await findSpawnRoute(origin, computeRoute);
  const elevatedPolyline = await attachElevation(polyline, MAPS_KEY ?? "");
  const route = buildRoute(elevatedPolyline);
  const spawnSample = sampleRoute(route, 0);

  const startedAt = new Date();
  const endsAt = new Date(startedAt.getTime() + SESSION_MAX_DURATION_MS);

  const { data: session, error: sessionErr } = await supabase
    .from("demo_session")
    .insert({
      user_id,
      scenario: scenarioId,
      origin_lat,
      origin_lng,
      state: "active",
      started_at: startedAt.toISOString(),
      ends_at: endsAt.toISOString(),
    })
    .select()
    .single();

  if (sessionErr || !session) {
    return sendJson(res, 500, { error: sessionErr?.message ?? "Could not create session" });
  }

  const { error: instanceErr } = await supabase.from("rungent_instance").insert({
    session_id: session.id,
    true_lat: spawnSample.lat,
    true_lng: spawnSample.lng,
    true_alt: spawnSample.alt,
    route_polyline: elevatedPolyline,
    route_length_m: route.totalLengthM,
    route_progress_m: 0,
    route_direction: 1,
    heading_deg: spawnSample.headingDeg,
    mode: scenarioId === "takedown" || scenarioId === "the_stash" ? "run" : "walk",
    state: "roaming",
    glanced: false,
    wallet_balance: scenarioId === "the_setup" ? SETUP_STARTING_WALLET_USDC : undefined,
  });

  if (instanceErr) {
    return sendJson(res, 500, { error: instanceErr.message });
  }

  if (scenarioId === "the_stash") {
    const { error: itemErr } = await supabase.from("ar_item").insert({
      session_id: session.id,
      owner_id: user_id,
      type: "stash",
      mode: itemMode,
      lat: itemMode === "carried" ? null : itemLat,
      lng: itemMode === "carried" ? null : itemLng,
      is_bait: itemMode === "decoy",
      verb: "steal",
      contest_state: "idle",
    });
    if (itemErr) {
      return sendJson(res, 500, { error: itemErr.message });
    }
  } else if (scenarioId === "the_setup") {
    const { error: itemErr } = await supabase.from("ar_item").insert({
      session_id: session.id,
      owner_id: user_id,
      type: setupItemType,
      mode: "placed",
      lat: origin_lat,
      lng: origin_lng,
      price: setupPrice,
      owner_wallet: ownerWallet,
    });
    if (itemErr) {
      return sendJson(res, 500, { error: itemErr.message });
    }
  }

  // Fire-and-forget: the tick loop runs independently in this process; the
  // client already has enough to start polling.
  const runner =
    scenarioId === "the_stash"
      ? runStashSession
      : scenarioId === "takedown"
        ? runTakedownSession
        : scenarioId === "burn"
          ? runBurnSession
          : scenarioId === "the_setup"
            ? runSetupSession
            : runSession;
  runner(session.id).catch((e) => {
    console.error(`[api] ${scenarioId} runner crashed for ${session.id}`, e);
  });

  return sendJson(res, 200, {
    session_id: session.id,
    ends_at: session.ends_at,
    spawn: { lat: spawnSample.lat, lng: spawnSample.lng },
    engagement_radius_m: ENGAGEMENT_RADIUS_M,
    ping_delay_s: PING_DELAY_S,
    fallback_used: fallbackUsed,
    ...(notice ? { notice } : {}),
  });
}

async function handleEquip(req: IncomingMessage, res: ServerResponse) {
  let body: any;
  try {
    body = await readJsonBody(req);
  } catch {
    return sendJson(res, 400, { error: "Malformed JSON body" });
  }

  const { session_id, item, equipped } = body ?? {};
  if (typeof session_id !== "string" || !["scope", "concealment"].includes(item) || typeof equipped !== "boolean") {
    return sendJson(res, 400, {
      error: "Expected { session_id: string, item: scope|concealment, equipped: boolean }",
    });
  }

  const column = item === "scope" ? "has_scope" : "has_concealment";
  const { error } = await supabase.from("ar_item").update({ [column]: equipped }).eq("session_id", session_id);
  if (error) return sendJson(res, 500, { ok: false, message: error.message });
  return sendJson(res, 200, { ok: true });
}

/**
 * Stash's engagement rules differ from Takedown's in one deliberate way:
 * there's no "one loaded weapon, one magazine" limit here, so a MISS just
 * wastes time inside the window (defense) or lets the item keep fleeing
 * (recovery) — it doesn't consume an attempt or end the session. Only a HIT
 * resolves anything, which is also why the unique
 * engagement_one_resolved_per_session index alone is enough to prevent a
 * double-resolution race: misses never set resolved=true at all.
 */
async function handleStashEngage(
  res: ServerResponse,
  sessionId: string,
  type: "shoot" | "collide",
  trueDistanceM: number,
  instance: { lock_ms: number | null; collide_ms: number | null }
) {
  const { data: item } = await supabase.from("ar_item").select("*").eq("session_id", sessionId).maybeSingle();
  if (!item) return sendJson(res, 404, { ok: false, message: "No stash item for this session" });

  const phase: "defense" | "recovery" | null =
    item.contest_state === "committed" ? "defense" : item.state === "in_transit" ? "recovery" : null;
  if (!phase) {
    return sendJson(res, 409, { ok: false, message: "Nothing to engage right now" });
  }

  // Defense phase: scope-aware shoot range, tight body-block range (grappling
  // over the object). Recovery phase: "Scenario 2 rules" per the spec — the
  // validators' own Takedown defaults, not Stash's tighter body-block values.
  const shootRadiusM = phase === "defense" && item.has_scope ? SCOPE_SHOOT_RADIUS_M : SHOOT_RADIUS_M;
  const hit =
    type === "shoot"
      ? validateShoot(trueDistanceM, instance.lock_ms ?? 0, shootRadiusM, LOCK_HOLD_MS)
      : phase === "defense"
        ? validateCollide(trueDistanceM, instance.collide_ms ?? 0, BODY_BLOCK_RANGE_M, BODY_BLOCK_HOLD_MS)
        : validateCollide(trueDistanceM, instance.collide_ms ?? 0);

  if (!hit) {
    await supabase.from("engagement").insert({
      session_id: sessionId,
      type,
      resolved: false,
      result: "miss",
      reason: `out of range or hold not met (${trueDistanceM.toFixed(0)}m)`,
    });
    return sendJson(res, 200, {
      ok: true,
      result: "miss",
      method: type,
      distance_m: trueDistanceM,
      message: phase === "defense" ? "Not yet." : "Still running.",
    });
  }

  const result = phase === "defense" ? "defended" : "recovered";
  const { error: insertErr } = await supabase.from("engagement").insert({
    session_id: sessionId,
    type,
    resolved: true,
    result,
  });
  if (insertErr) {
    // Unique violation on engagement_one_resolved_per_session -> someone else's concurrent request won.
    return sendJson(res, 409, { ok: false, message: "Already resolved" });
  }

  await supabase
    .from("ar_item")
    .update({ contest_state: "resolved", state: "resolved", result, updated_at: new Date().toISOString() })
    .eq("session_id", sessionId);
  await supabase.from("demo_session").update({ state: "ended", end_reason: "resolved" }).eq("id", sessionId);

  return sendJson(res, 200, {
    ok: true,
    result,
    method: type,
    distance_m: trueDistanceM,
    message: result === "defended" ? "DEFENDED — bonus incoming." : "RECOVERED.",
    // Only a successful defense pays a bonus (per the doc's own wording —
    // recovery just "returns the item," no bonus mentioned for it).
    claimable: result === "defended",
  });
}

async function handleEngage(req: IncomingMessage, res: ServerResponse) {
  let body: any;
  try {
    body = await readJsonBody(req);
  } catch {
    return sendJson(res, 400, { error: "Malformed JSON body" });
  }

  const { session_id, type, hunter_lat, hunter_lng } = body ?? {};
  if (
    typeof session_id !== "string" ||
    !["shoot", "collide"].includes(type) ||
    typeof hunter_lat !== "number" ||
    typeof hunter_lng !== "number"
  ) {
    return sendJson(res, 400, {
      error: "Expected { session_id: string, type: shoot|collide, hunter_lat: number, hunter_lng: number }",
    });
  }
  const claimed = { lat: hunter_lat, lng: hunter_lng };

  const { data: session } = await supabase
    .from("demo_session")
    .select("state, scenario")
    .eq("id", session_id)
    .maybeSingle();
  if (!session) return sendJson(res, 404, { ok: false, message: "Session not found" });
  if (session.state !== "active") {
    return sendJson(res, 409, { ok: false, message: "Session already resolved" });
  }

  const { data: instance } = await supabase
    .from("rungent_instance")
    .select("true_lat, true_lng, lock_ms, collide_ms")
    .eq("session_id", session_id)
    .maybeSingle();
  if (!instance) return sendJson(res, 404, { ok: false, message: "No active Rungent for this session" });

  // checkTrackContinuity looks back further than its own 20s gap threshold
  // (see engageValidation.ts) specifically so an internal gap is detectable
  // at all — fetch by time range to match, not a fixed row count.
  const { data: trackRows } = await supabase
    .from("hunter_track")
    .select("lat, lng, recorded_at")
    .eq("session_id", session_id)
    .gte("recorded_at", new Date(Date.now() - 60_000).toISOString())
    .order("recorded_at", { ascending: false })
    .limit(200);

  const lastObserved = trackRows?.[0] ? { lat: trackRows[0].lat, lng: trackRows[0].lng } : null;
  const drift = checkClaimDrift(claimed, lastObserved);
  const continuity = checkTrackContinuity(
    (trackRows ?? []).map((r) => ({ lat: r.lat, lng: r.lng, recordedAtMs: new Date(r.recorded_at).getTime() })),
    Date.now()
  );

  // Anti-cheat rejections don't consume the one attempt — a stale GPS sample
  // isn't the player's fault, and they can legitimately retry.
  if (!drift.ok || !continuity.ok) {
    const reason = !drift.ok ? drift.reason! : continuity.reason!;
    await supabase.from("engagement").insert({ session_id, type, resolved: false, result: "rejected", reason });
    return sendJson(res, 403, { ok: false, message: `Position claim rejected: ${reason}` });
  }

  const trueDistanceM = haversineMeters({ lat: instance.true_lat, lng: instance.true_lng }, claimed);

  if (session.scenario === "the_stash") {
    return handleStashEngage(res, session_id, type, trueDistanceM, instance);
  }

  const hit =
    type === "shoot" ? validateShoot(trueDistanceM, instance.lock_ms ?? 0) : validateCollide(trueDistanceM, instance.collide_ms ?? 0);

  const { error: insertErr } = await supabase.from("engagement").insert({
    session_id,
    type,
    resolved: true,
    result: hit ? "hit" : "miss",
    reason: hit ? null : `out of range or lock not held (${trueDistanceM.toFixed(0)}m)`,
  });
  if (insertErr) {
    // Unique violation on engagement_one_resolved_per_session -> someone else's concurrent request won.
    return sendJson(res, 409, { ok: false, message: "Already resolved" });
  }

  await supabase.from("demo_session").update({ state: "ended", end_reason: "resolved" }).eq("id", session_id);

  return sendJson(res, 200, {
    ok: true,
    result: hit ? "hit" : "miss",
    method: type,
    distance_m: trueDistanceM,
    message: hit ? "RUNGENT DOWN" : "Target escaped.",
    claimable: hit,
  });
}

async function handleClaim(req: IncomingMessage, res: ServerResponse) {
  let body: any;
  try {
    body = await readJsonBody(req);
  } catch {
    return sendJson(res, 400, { error: "Malformed JSON body" });
  }

  const { session_id, hunter_wallet } = body ?? {};
  if (typeof session_id !== "string" || !WALLET_ADDRESS_RE.test(hunter_wallet ?? "")) {
    return sendJson(res, 400, { error: "Expected { session_id: string, hunter_wallet: 0x-address }" });
  }

  const { data: hitEngagement } = await supabase
    .from("engagement")
    .select("id, hunter_wallet")
    .eq("session_id", session_id)
    .eq("resolved", true)
    .eq("result", "hit")
    .maybeSingle();
  if (!hitEngagement) return sendJson(res, 404, { ok: false, message: "No claimable hit for this session" });

  const { data: claimed, error: claimErr } = await supabase
    .from("engagement")
    .update({ hunter_wallet })
    .eq("id", hitEngagement.id)
    .is("hunter_wallet", null)
    .select()
    .maybeSingle();
  if (claimErr || !claimed) {
    return sendJson(res, 409, { ok: false, message: "Already claimed" });
  }

  const payout = await sendUsdc(hunter_wallet, TAKEDOWN_PAYOUT_USDC_AMOUNT);
  if (payout.txHash) {
    await supabase.from("engagement").update({ settled_tx: payout.txHash }).eq("id", hitEngagement.id);
  }

  // The Setup's jammer branch: if this session's item was jammer-triggered
  // before this hit, credit the same claiming wallet a second time as the
  // item owner's cut from the hunter-side pot — the deployer and the hunter
  // are the same player in this build (see runSetupSession.ts), so there's
  // no separate party to pay. A harmless no-op for every other scenario,
  // gated purely on a triggered-and-uncredited row existing for this session.
  const { data: jammedItem } = await supabase
    .from("ar_item")
    .select("id")
    .eq("session_id", session_id)
    .not("jammer_triggered_at", "is", null)
    .is("pot_credit_tx", null)
    .maybeSingle();
  let potCreditTxHash: string | undefined;
  if (jammedItem) {
    const potPayout = await sendUsdc(hunter_wallet, SETUP_POT_CREDIT_USDC_AMOUNT);
    if (potPayout.txHash) {
      await supabase.from("ar_item").update({ pot_credit_tx: potPayout.txHash }).eq("id", jammedItem.id);
      potCreditTxHash = potPayout.txHash;
    }
  }

  return sendJson(res, 200, {
    ok: true,
    message: payout.txHash ? "Confirmed. Prize sent." : payout.message,
    ...(payout.txHash ? { txHash: payout.txHash } : {}),
    // Additive — every other scenario's postClaim caller ignores these.
    ...(potCreditTxHash ? { potCreditTxHash, potCreditAmount: SETUP_POT_CREDIT_USDC_AMOUNT } : {}),
  });
}

function todayUtc(): string {
  return new Date().toISOString().slice(0, 10);
}

/**
 * Scenario 6 tier 1's cost control: one lazily-created row per UTC day.
 * `tier1_enabled` is the runtime kill-switch — flip it in the table editor
 * and every client picks it up on its next check, no redeploy needed.
 * Best-effort, not a precise Google-billing-accurate meter: a rare race
 * under concurrent first-request-of-the-day traffic can occasionally
 * under-count by one, which is fine for a soft daily cap, not a security
 * boundary.
 */
async function getOrCreateTileBudgetRow(day: string): Promise<{ tier1_requests: number; tier1_enabled: boolean }> {
  const { data: existing } = await supabase.from("tile_budget").select("tier1_requests, tier1_enabled").eq("day", day).maybeSingle();
  if (existing) return existing;
  const { data: inserted } = await supabase
    .from("tile_budget")
    .insert({ day })
    .select("tier1_requests, tier1_enabled")
    .maybeSingle();
  if (inserted) return inserted;
  // Lost a race with a concurrent first-request-of-the-day insert.
  const { data: fallback } = await supabase.from("tile_budget").select("tier1_requests, tier1_enabled").eq("day", day).maybeSingle();
  return fallback ?? { tier1_requests: 0, tier1_enabled: true };
}

async function handleTileBudget(_req: IncomingMessage, res: ServerResponse) {
  const row = await getOrCreateTileBudgetRow(todayUtc());
  return sendJson(res, 200, {
    tier1Enabled: row.tier1_enabled,
    remainingToday: Math.max(0, TIER1_DAILY_LIMIT - row.tier1_requests),
  });
}

async function handleConsumeTileBudget(_req: IncomingMessage, res: ServerResponse) {
  const day = todayUtc();
  const row = await getOrCreateTileBudgetRow(day);
  await supabase.from("tile_budget").update({ tier1_requests: row.tier1_requests + 1 }).eq("day", day);
  return sendJson(res, 200, { ok: true });
}

/**
 * Scenario 6's "Preview walking route" button. Runs server-side rather than
 * calling Google directly from the browser: the Routes API sends no CORS
 * headers, and the client-restricted Maps key (correctly locked to this
 * app's own origin for the calls it does make directly, like Street View
 * and Maps JS) has no way to satisfy that from a proxied request anyway
 * (the browser's Referer header doesn't survive a server-side proxy hop).
 * Reuses the exact same computeRouteGoogle call /spawn itself uses, so the
 * preview and the real route are computed identically.
 */
async function handlePreviewRoute(req: IncomingMessage, res: ServerResponse) {
  let body: any;
  try {
    body = await readJsonBody(req);
  } catch {
    return sendJson(res, 400, { error: "Malformed JSON body" });
  }
  const { start_lat, start_lng, end_lat, end_lng } = body ?? {};
  if (
    typeof start_lat !== "number" ||
    typeof start_lng !== "number" ||
    typeof end_lat !== "number" ||
    typeof end_lng !== "number"
  ) {
    return sendJson(res, 400, { error: "Expected { start_lat, start_lng, end_lat, end_lng: number }" });
  }
  if (!MAPS_KEY) {
    return sendJson(res, 502, { error: "Routing unavailable (no server key configured)" });
  }
  const computed = await computeRouteGoogle({ lat: start_lat, lng: start_lng }, { lat: end_lat, lng: end_lng }, MAPS_KEY);
  if (!computed) {
    return sendJson(res, 502, { error: "Routing unavailable for these points" });
  }
  return sendJson(res, 200, { polyline: computed.polyline, length_m: computed.lengthM });
}

const server = http.createServer(async (req, res) => {
  if (req.method === "OPTIONS") return sendJson(res, 200, {});
  if (req.method === "GET" && req.url === "/health") return sendJson(res, 200, { ok: true });
  if (await travellerRoutes(req, res)) return;

  if (req.method === "POST" && req.url === "/spawn") {
    try {
      await handleSpawn(req, res);
    } catch (e: any) {
      console.error("[api] /spawn error", e);
      sendJson(res, 500, { error: e?.message ?? String(e) });
    }
    return;
  }

  if (req.method === "POST" && req.url === "/engage") {
    try {
      await handleEngage(req, res);
    } catch (e: any) {
      console.error("[api] /engage error", e);
      sendJson(res, 500, { error: e?.message ?? String(e) });
    }
    return;
  }

  if (req.method === "POST" && req.url === "/claim") {
    try {
      await handleClaim(req, res);
    } catch (e: any) {
      console.error("[api] /claim error", e);
      sendJson(res, 500, { error: e?.message ?? String(e) });
    }
    return;
  }

  if (req.method === "POST" && req.url === "/equip") {
    try {
      await handleEquip(req, res);
    } catch (e: any) {
      console.error("[api] /equip error", e);
      sendJson(res, 500, { error: e?.message ?? String(e) });
    }
    return;
  }

  if (req.method === "GET" && req.url === "/tile-budget") {
    try {
      await handleTileBudget(req, res);
    } catch (e: any) {
      console.error("[api] /tile-budget error", e);
      sendJson(res, 500, { error: e?.message ?? String(e) });
    }
    return;
  }

  if (req.method === "POST" && req.url === "/tile-budget/consume") {
    try {
      await handleConsumeTileBudget(req, res);
    } catch (e: any) {
      console.error("[api] /tile-budget/consume error", e);
      sendJson(res, 500, { error: e?.message ?? String(e) });
    }
    return;
  }

  if (req.method === "POST" && req.url === "/preview-route") {
    try {
      await handlePreviewRoute(req, res);
    } catch (e: any) {
      console.error("[api] /preview-route error", e);
      sendJson(res, 500, { error: e?.message ?? String(e) });
    }
    return;
  }

  sendJson(res, 404, { error: "Not found" });
});

server.listen(PORT, () => {
  console.log(`[api] listening on :${PORT}`);
  if (!MAPS_KEY) {
    console.warn("[api] GOOGLE_MAPS_SERVER_KEY not set — /spawn will always use the straight-line fallback");
  }
  if (!process.env.SEPOLIA_RPC_URL || !process.env.OPERATOR_PRIVATE_KEY || !process.env.USDC_TOKEN_ADDRESS) {
    console.warn("[api] SEPOLIA_RPC_URL / OPERATOR_PRIVATE_KEY / USDC_TOKEN_ADDRESS not fully set — /claim will verify but never settle on-chain");
  }
});
