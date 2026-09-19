/**
 * Scenario 6's three-tier coverage ladder (§7.2/§7.3, non-negotiable order):
 * tier 1 (Photorealistic 3D Tiles) -> tier 2 (Street View) -> tier 3
 * (always works, already shipped as SpectatorScene.tsx). This file is
 * deliberately dependency-free — no import of scenarioClient.ts/supabase.ts
 * — so it stays trivially unit-testable; SpectatorView.tsx composes
 * `isTier1Eligible` with scenarioClient.ts's `fetchTileBudget` directly.
 */

export type PovTier = 1 | 2 | 3;
export type TierDecision = PovTier | "pending";

/**
 * Whether tier 1 is even worth attempting this session — both the coarse,
 * build-time half of the kill-switch (env var + a configured Maps key) and
 * the fine-grained, no-redeploy half (the tile_budget DB row) must agree.
 */
export function isTier1Eligible(input: { tier1Configured: boolean; tier1Enabled: boolean; quotaRemaining: boolean }): boolean {
  return input.tier1Configured && input.tier1Enabled && input.quotaRemaining;
}

/**
 * The final render decision. `tier1Available`/`streetViewCoverage` are each
 * `"pending"` while still being checked (ineligible tiers are never
 * "pending" — the caller only sets `tier1Available` to a real boolean or
 * "pending" once tier 1 is already known eligible; an ineligible tier 1 is
 * simply `false` from the start, same as a tier that failed to load).
 * `"pending"` at any stage means "don't decide yet" — the caller keeps
 * rendering tier 3 as the boot/scan-sweep state either way, so a pending
 * result never needs its own separate loading UI.
 */
export function selectTier(input: { tier1Available: boolean | "pending"; streetViewCoverage: boolean | "pending" }): TierDecision {
  if (input.tier1Available === true) return 1;
  if (input.tier1Available === "pending") return "pending";
  if (input.streetViewCoverage === true) return 2;
  if (input.streetViewCoverage === "pending") return "pending";
  return 3;
}

/** The coarse, build-time half of the kill-switch. */
export function isTier1BuildConfigured(): boolean {
  const flag = (import.meta.env.VITE_ENABLE_3D_TILES as string | undefined) === "true";
  const hasKey = !!(import.meta.env.VITE_GOOGLE_MAPS_API_KEY as string | undefined);
  return flag && hasKey;
}

/**
 * Google's Street View Static API metadata endpoint is designed for
 * client-side coverage checks (no server proxy needed, unlike Directions/
 * Routes) — `status: "OK"` means real panorama imagery exists near this
 * point.
 */
export async function checkStreetViewCoverage(lat: number, lng: number, apiKey: string): Promise<boolean> {
  try {
    const url = `https://maps.googleapis.com/maps/api/streetview/metadata?location=${lat},${lng}&key=${apiKey}`;
    const res = await fetch(url);
    if (!res.ok) return false;
    const data = await res.json();
    return data?.status === "OK";
  } catch (e) {
    console.error("[pov] street view metadata check failed", e);
    return false;
  }
}
