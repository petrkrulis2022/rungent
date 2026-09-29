// Ground-truth altitude for AR vertical anchoring. Raw device GPS altitude
// (pos.coords.altitude, see DeviceGeoProvider.ts) is frequently null outdoors
// and, even when present, is commonly tens of meters off -- unusable for
// placing a figure at street level. Google's Elevation API gives a real
// ground-terrain value instead, the same "trust an API over noisy device
// data" call already made for Scenario 6 tier 1's raycast-based ground
// clamping. Routed through the same /maps-api dev proxy apps/web/src/lib/maps.ts
// already uses (Google's Elevation REST endpoint sends no CORS headers).

const MAPS_KEY = import.meta.env.VITE_GOOGLE_MAPS_API_KEY as string | undefined;

export async function fetchGroundElevation(lat: number, lng: number): Promise<number | null> {
  if (!MAPS_KEY) return null;
  try {
    const res = await fetch(
      `/maps-api/maps/api/elevation/json?locations=${lat},${lng}&key=${MAPS_KEY}`
    );
    const json = await res.json();
    if (json.status !== "OK" || !json.results?.length) return null;
    return json.results[0].elevation as number;
  } catch {
    return null;
  }
}
