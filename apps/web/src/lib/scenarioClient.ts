import { supabase } from "./supabase";

/**
 * Client for the zero-config scenario system. Mirrors rungentClient.ts's
 * shape: the server (services/api) is the only party that ever writes
 * demo_session/rungent_instance; the client only requests a spawn and reads
 * back range-gated or delayed state, the same "client requests, server
 * decides" split as the deployer/hunter flow.
 */

const SCENARIO_API_URL = (import.meta.env.VITE_SCENARIO_API_URL as string | undefined) ?? "/scenario-api";

/**
 * Scenario 6's "Preview walking route" button — a real, street-snapped
 * route computed server-side (same computeRouteGoogle call /spawn itself
 * uses). Not a client-side Google Routes API call: that endpoint sends no
 * CORS headers, and the client-restricted Maps key can't satisfy its own
 * referrer restriction through a dev proxy hop (the browser's Referer
 * header doesn't survive it), so the server is the only place this can
 * reliably run — in dev and in production alike.
 */
export async function previewRoute(
  start: { lat: number; lng: number },
  end: { lat: number; lng: number }
): Promise<{ polyline: Array<{ lat: number; lng: number }>; lengthM: number } | null> {
  try {
    const res = await fetch(`${SCENARIO_API_URL}/preview-route`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ start_lat: start.lat, start_lng: start.lng, end_lat: end.lat, end_lng: end.lng }),
    });
    if (!res.ok) return null;
    const json = await res.json();
    return { polyline: json.polyline, lengthM: json.length_m };
  } catch {
    return null;
  }
}

export interface SpawnResponse {
  session_id: string;
  ends_at: string;
  spawn: { lat: number; lng: number };
  engagement_radius_m: number;
  ping_delay_s: number;
  fallback_used: boolean;
  notice?: string;
}

export type ScenarioId = "first_contact" | "takedown" | "through_its_eyes" | "the_stash" | "burn" | "the_setup";
export type ItemMode = "carried" | "placed" | "decoy";

export interface ItemPlacement {
  mode: ItemMode;
  lat?: number;
  lng?: number;
}

export type SetupItemType = "bike" | "jammer";

/**
 * Scenario 4 only. Collected BEFORE deploy, unlike every other scenario's
 * post-hoc claim wallet — the Rungent's purchase settles autonomously
 * mid-session, so the payout address has to exist up front.
 */
export interface SetupItem {
  type: SetupItemType;
  price: string;
  ownerWallet: string;
}

export async function spawnSession(
  userId: string,
  originLat: number,
  originLng: number,
  scenario: ScenarioId,
  itemPlacement?: ItemPlacement,
  setupItem?: SetupItem,
  /** through_its_eyes only: an explicit end point, routed A->B via Google's
   * real walking directions instead of the random-bearing spawn search. */
  destination?: { lat: number; lng: number }
): Promise<SpawnResponse> {
  const res = await fetch(`${SCENARIO_API_URL}/spawn`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      user_id: userId,
      origin_lat: originLat,
      origin_lng: originLng,
      scenario,
      ...(itemPlacement
        ? { item_mode: itemPlacement.mode, item_lat: itemPlacement.lat, item_lng: itemPlacement.lng }
        : {}),
      ...(setupItem
        ? { item_type: setupItem.type, item_price: setupItem.price, owner_wallet: setupItem.ownerWallet }
        : {}),
      ...(destination ? { dest_lat: destination.lat, dest_lng: destination.lng } : {}),
    }),
  });
  const json = await res.json();
  if (!res.ok) throw new Error(json?.error ?? `Spawn failed: HTTP ${res.status}`);
  return json as SpawnResponse;
}

export async function fetchSession(sessionId: string) {
  const { data, error } = await supabase.from("demo_session").select("*").eq("id", sessionId).single();
  if (error) throw new Error(`Session not found: ${error.message}`);
  return data;
}

export interface RungentView {
  lat: number | null;
  lng: number | null;
  alt: number | null;
  mode: "idle" | "walk" | "run" | "hide" | null;
  heading_deg: number | null;
  state: string;
  distance_m: number | null;
  in_range: boolean;
}

/** The only client path to the Rungent's live position — range-gated server-side. */
export async function fetchLiveRungent(
  sessionId: string,
  hunterLat: number,
  hunterLng: number
): Promise<RungentView | null> {
  const { data, error } = await supabase.rpc("get_rungent_instance_for_session", {
    p_session_id: sessionId,
    p_hunter_lat: hunterLat,
    p_hunter_lng: hunterLng,
  });
  if (error) {
    console.error("[scenario] get_rungent_instance_for_session failed", error.message);
    return null;
  }
  const row = Array.isArray(data) ? data[0] : data;
  return (row as RungentView) ?? null;
}

export interface RungentPing {
  lat: number;
  lng: number;
  mode: string;
  emitted_at: string;
}

/** The delayed breadcrumb — only readable once older than PING_DELAY_S (enforced by RLS). */
export async function fetchLatestPing(sessionId: string): Promise<RungentPing | null> {
  const { data } = await supabase
    .from("rungent_ping")
    .select("lat, lng, mode, emitted_at")
    .eq("session_id", sessionId)
    .order("emitted_at", { ascending: false })
    .limit(1);
  const row = Array.isArray(data) ? data[0] : data;
  return (row as RungentPing) ?? null;
}

/**
 * Anti-cheat baseline: every sample is its own row, written continuously.
 * `headingDeg` is optional — Scenario 1 never sends one; Scenario 2 needs it
 * server-side to validate a shoot's bearing (see get_rungent_instance_for_session's
 * sibling, the /engage endpoint's lock accounting).
 */
export async function pushHunterTrack(
  sessionId: string,
  lat: number,
  lng: number,
  accuracyM: number | null,
  headingDeg?: number | null
) {
  const { error } = await supabase.from("hunter_track").insert({
    session_id: sessionId,
    lat,
    lng,
    accuracy_m: accuracyM,
    heading_deg: headingDeg ?? null,
  });
  if (error) console.error("[scenario] hunter_track write failed", error.message);
}

export interface EngageResponse {
  ok: boolean;
  result?: "hit" | "miss" | "defended" | "recovered";
  method?: "shoot" | "collide";
  distance_m?: number;
  message: string;
  claimable?: boolean;
}

/** Request-only: the server independently re-derives distance/lock and decides hit or miss. */
export async function postEngage(
  sessionId: string,
  type: "shoot" | "collide",
  hunterLat: number,
  hunterLng: number
): Promise<EngageResponse> {
  const res = await fetch(`${SCENARIO_API_URL}/engage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ session_id: sessionId, type, hunter_lat: hunterLat, hunter_lng: hunterLng }),
  });
  const json = await res.json();
  if (!res.ok && res.status !== 403 && res.status !== 409) {
    throw new Error(json?.error ?? `Engage failed: HTTP ${res.status}`);
  }
  return json as EngageResponse;
}

export interface ClaimResponse {
  ok: boolean;
  message: string;
  txHash?: string;
  /** Scenario 4 only: the jammer owner's hunter-side-pot bonus, if this session's item was jammer-triggered. */
  potCreditTxHash?: string;
  potCreditAmount?: string;
}

/** Only reachable once /engage returned a hit — connects a wallet to receive the payout. */
export async function postClaim(sessionId: string, hunterWallet: string): Promise<ClaimResponse> {
  const res = await fetch(`${SCENARIO_API_URL}/claim`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ session_id: sessionId, hunter_wallet: hunterWallet }),
  });
  const json = await res.json();
  if (!res.ok && res.status !== 409) {
    throw new Error(json?.error ?? `Claim failed: HTTP ${res.status}`);
  }
  return json as ClaimResponse;
}

export interface SpectatorView {
  lat: number | null;
  lng: number | null;
  alt: number | null;
  heading_deg: number | null;
  mode: "idle" | "walk" | "run" | "hide" | null;
  route_polyline: Array<{ lat: number; lng: number; alt?: number }> | null;
  route_length_m: number | null;
  route_progress_m: number | null;
  hunter_lat: number | null;
  hunter_lng: number | null;
  hunter_recorded_at: string | null;
  /** Scenario 6's own standalone narration (§7.5) — through_its_eyes only, always null for first_contact. */
  pov_narration: string | null;
}

/**
 * Scenario 6 (tier 3): streams TRUE position, unrestricted by engagement
 * radius. Only ever returns a row for scenarios that can't be adjudicated
 * (first_contact, through_its_eyes) — the RPC itself refuses everything
 * else, so this returns null for e.g. a takedown session id, by design.
 */
export async function fetchSpectatorView(sessionId: string): Promise<SpectatorView | null> {
  const { data, error } = await supabase.rpc("get_rungent_spectator_view", { p_session_id: sessionId });
  if (error) {
    console.error("[scenario] get_rungent_spectator_view failed", error.message);
    return null;
  }
  const row = Array.isArray(data) ? data[0] : data;
  return (row as SpectatorView) ?? null;
}

/** Free, server-tracked toggle equipment — never a client-declared flag at /engage time. */
export async function postEquip(sessionId: string, item: "scope" | "concealment", equipped: boolean) {
  const res = await fetch(`${SCENARIO_API_URL}/equip`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ session_id: sessionId, item, equipped }),
  });
  const json = await res.json();
  if (!res.ok) throw new Error(json?.error ?? `Equip failed: HTTP ${res.status}`);
  return json as { ok: boolean };
}

export interface StashView {
  lat: number | null;
  lng: number | null;
  alt: number | null;
  heading_deg: number | null;
  mode: string | null;
  contest_state: "idle" | "approaching" | "aborted" | "committed" | "resolved";
  contest_ms: number;
  /**
   * ar_item.state, not contest_state: once stolen, contest_state flips to
   * 'resolved' immediately even though the recovery chase is still ongoing
   * (item_state='in_transit') — use this to tell the defense window, the
   * recovery chase, and truly-done apart.
   */
  item_state: "available" | "in_transit" | "resolved";
  /** The "AM I VISIBLE" gauge — always present regardless of whether position is revealed. */
  visible: boolean;
  item_lat: number | null;
  item_lng: number | null;
}

/**
 * Scenario 5's own reveal shape: position stays null until committed/resolved
 * or the normal AR-reveal distance is crossed, but `visible` is always
 * computed — see get_rungent_stash_view in scenarios_schema.sql.
 */
export async function fetchStashView(
  sessionId: string,
  hunterLat: number,
  hunterLng: number
): Promise<StashView | null> {
  const { data, error } = await supabase.rpc("get_rungent_stash_view", {
    p_session_id: sessionId,
    p_hunter_lat: hunterLat,
    p_hunter_lng: hunterLng,
  });
  if (error) {
    console.error("[scenario] get_rungent_stash_view failed", error.message);
    return null;
  }
  const row = Array.isArray(data) ? data[0] : data;
  return (row as StashView) ?? null;
}

export interface RecentPing {
  emitter_id: string;
  lat: number;
  lng: number;
  mode: string;
  emitted_at: string;
}

/**
 * Scenario 3's breadcrumb feed: one row per distinct transport stream
 * (`emitter_id`), delay-gated the same way fetchLatestPing is. Deliberately
 * has nothing named "decoy" in its shape — the client tells real from fake
 * only by comparing each stream's reported mode, same as a player would.
 */
export async function fetchRecentPings(sessionId: string): Promise<RecentPing[]> {
  const { data, error } = await supabase.rpc("get_recent_pings_for_session", {
    p_session_id: sessionId,
  });
  if (error) {
    console.error("[scenario] get_recent_pings_for_session failed", error.message);
    return [];
  }
  return (data as RecentPing[]) ?? [];
}

export interface SetupView {
  lat: number | null;
  lng: number | null;
  alt: number | null;
  heading_deg: number | null;
  mode: "idle" | "walk" | "run" | "bike" | null;
  item_type: SetupItemType;
  item_lat: number;
  item_lng: number;
  price: string;
  purchased_at: string | null;
  purchase_tx: string | null;
  purchase_rationale: string | null;
  owner_payout_amount: string | null;
  platform_rake_amount: string | null;
  jammer_triggered_at: string | null;
}

/**
 * Scenario 4's own view: unlike every other scenario, this is genuinely
 * live and undelayed — there's only ever one viewer (the player who placed
 * the item), and the whole point here is transparency, not mystery. See
 * get_rungent_setup_view in scenarios_schema.sql for why this is a separate,
 * narrowly-scoped RPC rather than a widened get_rungent_spectator_view.
 */
export async function fetchSetupView(sessionId: string): Promise<SetupView | null> {
  const { data, error } = await supabase.rpc("get_rungent_setup_view", { p_session_id: sessionId });
  if (error) {
    console.error("[scenario] get_rungent_setup_view failed", error.message);
    return null;
  }
  const row = Array.isArray(data) ? data[0] : data;
  return (row as SetupView) ?? null;
}

export interface TileBudgetStatus {
  tier1Enabled: boolean;
  remainingToday: number;
}

/**
 * Scenario 6 tier 1's cost control: the runtime kill-switch + daily session
 * cap, read fresh at the start of each POV session (see povCoverage.ts).
 * Fails closed — any error here means "don't attempt tier 1 this session."
 */
export async function fetchTileBudget(): Promise<TileBudgetStatus> {
  try {
    const res = await fetch(`${SCENARIO_API_URL}/tile-budget`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return (await res.json()) as TileBudgetStatus;
  } catch (e) {
    console.error("[scenario] /tile-budget failed", e);
    return { tier1Enabled: false, remainingToday: 0 };
  }
}

/** Fire-and-forget: called once a POV session actually mounts tier 1, never per tile request. */
export function consumeTileBudget(): void {
  fetch(`${SCENARIO_API_URL}/tile-budget/consume`, { method: "POST" }).catch((e) =>
    console.error("[scenario] /tile-budget/consume failed", e)
  );
}
