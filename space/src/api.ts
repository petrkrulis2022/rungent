// Client for Rundown's existing backend. Nothing here is new game logic —
// routing, elevation anchoring, the decision brain and session lifecycle all
// already run server-side and are reused unchanged. This app is a viewer.
//
// Supabase is hit through its REST RPC endpoint with plain fetch rather than
// @supabase/supabase-js, which would drag in url/stream polyfills and an
// AsyncStorage dependency for an auth session we never open.

import { SCENARIO_API_URL, SUPABASE_URL, SUPABASE_ANON_KEY } from "./config";

// ngrok's free tier returns an HTML interstitial instead of the real response
// unless this header is present, which would otherwise surface as a JSON parse
// error against a perfectly healthy API. Harmless on any other host.
const TUNNEL_HEADERS = { "ngrok-skip-browser-warning": "1" };

export interface SpawnResponse {
  session_id: string;
  ends_at: string;
  spawn: { lat: number; lng: number };
  engagement_radius_m: number;
  ping_delay_s: number;
  fallback_used: boolean;
  notice?: string;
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

export async function spawnSession(
  userId: string,
  originLat: number,
  originLng: number
): Promise<SpawnResponse> {
  const res = await fetch(`${SCENARIO_API_URL}/spawn`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...TUNNEL_HEADERS },
    body: JSON.stringify({
      user_id: userId,
      origin_lat: originLat,
      origin_lng: originLng,
      scenario: "first_contact",
    }),
  });
  const json = await res.json();
  if (!res.ok) throw new Error(json?.error ?? `Spawn failed: HTTP ${res.status}`);
  return json as SpawnResponse;
}

export interface RecentPing {
  emitter_id: string;
  lat: number;
  lng: number;
  mode: string;
  emitted_at: string;
}

/**
 * Breadcrumbs — and the ONLY information available while out of range, since
 * get_rungent_instance_for_session deliberately returns nulls (including
 * distance) beyond the engagement radius. The RPC surfaces the newest ping
 * older than PING_DELAY_S, so these are a few seconds stale by design: where
 * it was, not where it is.
 */
export async function fetchRecentPings(sessionId: string): Promise<RecentPing[]> {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/rpc/get_recent_pings_for_session`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...TUNNEL_HEADERS,
      apikey: SUPABASE_ANON_KEY,
      Authorization: `Bearer ${SUPABASE_ANON_KEY}`,
    },
    body: JSON.stringify({ p_session_id: sessionId }),
  });
  if (!res.ok) throw new Error(`pings ${res.status}`);
  return ((await res.json()) as RecentPing[]) ?? [];
}

/**
 * The only client path to the live position — range-gated server-side, so a
 * hunter outside the engagement radius gets nulls rather than coordinates.
 */
export async function fetchLiveRungent(
  sessionId: string,
  hunterLat: number,
  hunterLng: number
): Promise<RungentView | null> {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/rpc/get_rungent_instance_for_session`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...TUNNEL_HEADERS,
      apikey: SUPABASE_ANON_KEY,
      Authorization: `Bearer ${SUPABASE_ANON_KEY}`,
    },
    body: JSON.stringify({
      p_session_id: sessionId,
      p_hunter_lat: hunterLat,
      p_hunter_lng: hunterLng,
    }),
  });
  if (!res.ok) {
    // Throw rather than returning null: on a phone there is no console, and a
    // silent null is indistinguishable from "out of range" in the HUD.
    throw new Error(`rpc ${res.status}: ${(await res.text()).slice(0, 120)}`);
  }
  const data = await res.json();
  const row = Array.isArray(data) ? data[0] : data;
  return (row as RungentView) ?? null;
}
