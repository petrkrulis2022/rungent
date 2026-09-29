import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { haversineMeters } from "@rundown/shared";
import { pickGeoProvider, type GeoProvider, type GeoSample } from "./GeoProvider";
import { DeviceGeoProvider } from "./DeviceGeoProvider";
import { MockGeoProvider } from "./MockGeoProvider";
import { fetchGroundElevation } from "./groundElevation";

// Elevation changes slowly at pedestrian scale; re-querying only past this
// much movement keeps a walking session to roughly one call every 20-30s
// instead of one per GPS fix.
const GROUND_ELEVATION_REFRESH_M = 30;

interface GeoContextValue {
  provider: GeoProvider;
  sample: GeoSample | null;
  permissionGranted: boolean;
  requestPermission: () => Promise<boolean>;
  hasHeading: boolean;
  relHeading: number | null;
  geoError: string | null;
}

const GeoContext = createContext<GeoContextValue | null>(null);

export function GeoProviderRoot({ children }: { children: ReactNode }) {
  const provider = useMemo<GeoProvider>(() => {
    const kind = pickGeoProvider();
    return kind === "mock" ? new MockGeoProvider() : new DeviceGeoProvider();
  }, []);

  const [sample, setSample] = useState<GeoSample | null>(provider.getLast());
  const [permissionGranted, setPermissionGranted] = useState(provider.kind === "mock");

  useEffect(() => provider.subscribe(setSample), [provider]);

  // Real ground elevation, overriding the raw (often null or noisy) device
  // altitude once resolved -- see groundElevation.ts. Applies to both
  // providers, including mock: WASD testing never has a device altitude at
  // all, so it's exactly as unanchored today without this.
  const [groundAlt, setGroundAlt] = useState<number | null>(null);
  const lastFetchPosRef = useRef<{ lat: number; lng: number } | null>(null);
  const fetchInFlightRef = useRef(false);

  useEffect(() => {
    if (!sample) return;
    const last = lastFetchPosRef.current;
    const movedM = last ? haversineMeters(last, { lat: sample.lat, lng: sample.lng }) : Infinity;
    if (movedM < GROUND_ELEVATION_REFRESH_M || fetchInFlightRef.current) return;
    fetchInFlightRef.current = true;
    lastFetchPosRef.current = { lat: sample.lat, lng: sample.lng };
    fetchGroundElevation(sample.lat, sample.lng)
      .then((alt) => {
        if (alt !== null) setGroundAlt(alt);
      })
      .finally(() => {
        fetchInFlightRef.current = false;
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sample?.lat, sample?.lng]);

  const effectiveSample: GeoSample | null =
    sample && groundAlt !== null ? { ...sample, alt: groundAlt } : sample;

  const requestPermission = async () => {
    const ok = await provider.requestPermission();
    setPermissionGranted(ok);
    return ok;
  };

  const hasHeading =
    provider.kind === "mock" ? true : ((provider as any).hasHeading ?? false);
  const geoError = ((provider as any).lastError as string | null) ?? null;
  const relHeading = ((provider as any).relHeading as number | null) ?? null;

  return (
    <GeoContext.Provider value={{ provider, sample: effectiveSample, permissionGranted, requestPermission, hasHeading, relHeading, geoError }}>
      {children}
    </GeoContext.Provider>
  );
}

export function useGeo() {
  const ctx = useContext(GeoContext);
  if (!ctx) throw new Error("useGeo must be used within GeoProviderRoot");
  return ctx;
}
