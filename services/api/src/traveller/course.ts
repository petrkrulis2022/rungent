/**
 * Roughly which way a trip across town goes. This only decides which part of the
 * city gets loaded; every step of the way itself is his own decision, on our own
 * map. The answer comes from the public route planner of OpenStreetMap.
 */
import type { LatLng, TravelMode } from "@rundown/rungent-ai/traveller";
import { AGENT, pause } from "./sources.js";

/** He does not go through tunnels, and the planner does not say where there are any. But their names do. */
const TUNNEL = /tunn?el|túnel|tunel|galleria/i;

interface Answer {
  routes?: Array<{ distance: number; geometry: { coordinates: Array<[number, number]> }; legs: Array<{ steps: Array<{ name: string; distance: number }> }> }>;
}

/** The way through all stops, or null if nobody knows one. */
async function course(mode: TravelMode, stops: readonly LatLng[]): Promise<LatLng[] | null> {
  const at = stops.map((p) => `${p.lng.toFixed(5)},${p.lat.toFixed(5)}`).join(";");
  const other = mode === "car" && stops.length === 2 ? "&alternatives=3" : "";
  try {
    const res = await fetch(`https://routing.openstreetmap.de/routed-${mode}/route/v1/driving/${at}?overview=full&geometries=geojson&steps=true${other}`, { headers: AGENT, signal: AbortSignal.timeout(12_000) });
    if (!res.ok) return null;
    const open = ((await res.json()) as Answer).routes?.find((r) => mode !== "car" || !r.legs.some((l) => l.steps.some((s) => TUNNEL.test(s.name) && s.distance > 150)));
    return open ? open.geometry.coordinates.map(([lng, lat]) => ({ lat, lng })) : null;
  } catch {
    return null;
  }
}

/** One line for each way to travel. Empty if the planner does not answer. */
export async function courses(stops: readonly LatLng[], modes: readonly TravelMode[]): Promise<Map<TravelMode, LatLng[]>> {
  const out = new Map<TravelMode, LatLng[]>();
  for (const [i, mode] of modes.entries()) {
    // Their rule is one question a second.
    if (i) await pause(1100);
    const line = await course(mode, stops);
    if (line) out.set(mode, line);
  }
  return out;
}
