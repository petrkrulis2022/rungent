import { useEffect, useRef, useState } from "react";
import { SpectatorScene } from "../ar/SpectatorScene";
import { TilesPovScene } from "../ar/TilesPovScene";
import { StreetViewPovScene } from "../ar/StreetViewPovScene";
import { SpectatorHUD } from "../ar/SpectatorHUD";
import { SpectatorMinimap } from "../ar/SpectatorMinimap";
import { CanvasBoundary } from "../ar/CanvasBoundary";
import { setMusic } from "../ar/audio";
import { bearingDeg } from "../ar/anchoring";
import { getOrCreateAnonId } from "../lib/anonId";
import { MapPicker, type Pin } from "../components/MapPicker";
import {
  spawnSession,
  fetchSession,
  fetchSpectatorView,
  fetchTileBudget,
  consumeTileBudget,
  previewRoute,
  type SpectatorView as SpectatorViewData,
} from "../lib/scenarioClient";
import { isTier1Eligible, isTier1BuildConfigured, checkStreetViewCoverage, selectTier, type TierDecision } from "../lib/povCoverage";
import { haversineMeters, TIER1_POV_MAX_DURATION_S, type LatLng } from "@rundown/shared";

function parseNum(v: string | null, fallback: number): number {
  const n = v ? Number(v) : NaN;
  return Number.isFinite(n) ? n : fallback;
}

interface Props {
  onBack: () => void;
}

type Phase = "landing" | "arming" | "active" | "ended";

const VIEW_POLL_MS = 1000;
const SESSION_POLL_MS = 4000;
const MAPS_API_KEY = (import.meta.env.VITE_GOOGLE_MAPS_API_KEY as string | undefined) ?? "";

export function SpectatorView({ onBack }: Props) {
  const params = new URLSearchParams(window.location.search);
  const urlLat = params.get("lat");
  const urlLng = params.get("lng");
  const urlDestLat = params.get("dest_lat");
  const urlDestLng = params.get("dest_lng");
  const urlSpectate = params.get("spectate");

  const [phase, setPhase] = useState<Phase>(urlSpectate ? "active" : "landing");
  const [sessionId, setSessionId] = useState<string | null>(urlSpectate);
  // Defaults to a confirmed-good demo walk (San Francisco's Market Street,
  // financial district to Union Square — a wide main street, dense
  // Photorealistic 3D Tiles + confirmed Street View coverage along it) so
  // the landing screen is a single click with no typing; a ?lat=&lng=
  // &dest_lat=&dest_lng= link still overrides it. The end point is routed
  // to via Google's real walking directions (see handleStart), not a
  // straight line, so the Rungent stays on the street instead of cutting
  // through buildings.
  const [start, setStart] = useState<Pin>({ lat: parseNum(urlLat, 37.7897), lng: parseNum(urlLng, -122.4021) });
  const [end, setEnd] = useState<Pin>({ lat: parseNum(urlDestLat, 37.7879), lng: parseNum(urlDestLng, -122.4075) });
  const [routePreview, setRoutePreview] = useState<Array<{ lat: number; lng: number }> | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [armError, setArmError] = useState<string | null>(null);
  const [view, setView] = useState<SpectatorViewData | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const [endReason, setEndReason] = useState<string | null>(null);

  // Scenario 6's three-tier coverage ladder. `tier1Available`/
  // `streetViewCoverage` are "pending" until each check resolves; selectTier
  // (povCoverage.ts) turns the two into a single render decision, always
  // falling back to tier 3 (SpectatorScene) which doubles as the "booting"
  // state while pending.
  const [tier1Available, setTier1Available] = useState<boolean | "pending">(false);
  const [streetViewCoverage, setStreetViewCoverage] = useState<boolean | "pending">(false);
  const [tier1Notice, setTier1Notice] = useState<string | null>(null);
  // A deliberate user choice to skip the automatic "try tier 1 first" ladder
  // and go straight to Street View — also skips the tile-budget check
  // entirely below, so choosing this never spends any of that quota.
  const [forceStreetView, setForceStreetView] = useState(false);
  // Tier 1 only — a high, slowly orbiting camera over the same loaded
  // tiles, toggled live during a session rather than chosen up front.
  const [droneView, setDroneView] = useState(false);
  const tier: TierDecision = selectTier({ tier1Available, streetViewCoverage });

  const originRef = useRef<LatLng | null>(null);
  const autoStarted = useRef(false);
  const coverageCheckedRef = useRef(false);
  const tier1ConsumedRef = useRef(false);
  const tier1CapTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Covers every exit path in one place, rather than wrapping every onBack
  // call site individually — same pattern as the five combat views.
  useEffect(() => () => setMusic(null), []);

  async function handleStart(lat: number, lng: number, destLat?: number, destLng?: number, forceStreetView = false) {
    setArmError(null);
    setPhase("arming");
    try {
      const destination =
        destLat !== undefined && destLng !== undefined ? { lat: destLat, lng: destLng } : undefined;
      const resp = await spawnSession(getOrCreateAnonId(), lat, lng, "through_its_eyes", undefined, undefined, destination);
      originRef.current = null;
      coverageCheckedRef.current = false;
      tier1ConsumedRef.current = false;
      if (tier1CapTimerRef.current) clearTimeout(tier1CapTimerRef.current);
      setSessionId(resp.session_id);
      setView(null);
      setUnavailable(false);
      setEndReason(null);
      setTier1Available(false);
      setStreetViewCoverage(false);
      setTier1Notice(null);
      setForceStreetView(forceStreetView);
      setDroneView(false);
      setPhase("active");
      setMusic("spectator");
    } catch (e: any) {
      setArmError(e.message ?? "Could not start — try again.");
      setPhase("landing");
    }
  }

  // A real, street-snapped preview computed server-side (see previewRoute's
  // own comment for why this can't be a direct client-side Google call).
  // The session's actual route is always computed the same way once "SEE
  // THROUGH ITS EYES" is pressed (see handleStart), so a failed preview
  // here never blocks starting — it just means no line shows yet.
  async function handlePreviewRoute() {
    setPreviewing(true);
    try {
      const result = await previewRoute(start, end);
      setRoutePreview(result?.polyline ?? null);
      if (!result) setArmError("Route preview unavailable for these points — you can still start.");
    } finally {
      setPreviewing(false);
    }
  }

  // Cold-link auto-start: a shared
  // /?scenario=through_its_eyes&lat=&lng=&dest_lat=&dest_lng= link is
  // viewable with zero clicks, not just one. dest_lat/dest_lng are
  // optional here too — a link with only lat/lng still falls back to the
  // random-bearing spawn search server-side.
  useEffect(() => {
    if (autoStarted.current || urlSpectate) return;
    const lat = Number(urlLat);
    const lng = Number(urlLng);
    const destLat = Number(urlDestLat);
    const destLng = Number(urlDestLng);
    if (urlLat && urlLng && Number.isFinite(lat) && Number.isFinite(lng)) {
      autoStarted.current = true;
      const hasDest = urlDestLat && urlDestLng && Number.isFinite(destLat) && Number.isFinite(destLng);
      void handleStart(lat, lng, hasDest ? destLat : undefined, hasDest ? destLng : undefined);
    }
  }, []);

  useEffect(() => {
    if (phase !== "active" || !sessionId) return;
    let alive = true;
    const tick = async () => {
      if (!alive) return;
      const v = await fetchSpectatorView(sessionId);
      if (!alive) return;
      if (!v || v.lat === null) {
        setUnavailable(true);
        return;
      }
      setUnavailable(false);
      let justAnchored = false;
      if (!originRef.current) {
        originRef.current = { lat: v.lat, lng: v.lng! };
        justAnchored = true;
        // Covers the ?spectate=<id> entry path, which skips handleStart
        // entirely (phase starts "active" on mount) — no click to hang
        // this on there, so autoplay may still block it; harmless either
        // way, and a no-op if handleStart already started this same track.
        setMusic("spectator");
      }
      setView(v);

      // Coverage ladder runs exactly once, the moment the first live
      // position is known — not on every poll tick.
      if (justAnchored && !coverageCheckedRef.current) {
        coverageCheckedRef.current = true;
        const origin = originRef.current;
        if (forceStreetView) {
          // Deliberately chosen Street View — skip the tier-1 check
          // entirely rather than let it resolve and get overridden by
          // renderTier below; this is what keeps a forced session from
          // spending any tile budget at all.
          setTier1Available(false);
        } else if (isTier1BuildConfigured()) {
          void fetchTileBudget().then((status) => {
            if (!alive) return;
            const eligible = isTier1Eligible({
              tier1Configured: true,
              tier1Enabled: status.tier1Enabled,
              quotaRemaining: status.remainingToday > 0,
            });
            setTier1Available(eligible ? "pending" : false);
          });
        } else {
          setTier1Available(false);
        }
        if (MAPS_API_KEY) {
          void checkStreetViewCoverage(origin.lat, origin.lng, MAPS_API_KEY).then((covered) => {
            if (alive) setStreetViewCoverage(covered);
          });
        } else {
          setStreetViewCoverage(false);
        }
      }
    };
    tick();
    const id = setInterval(tick, VIEW_POLL_MS);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, [phase, sessionId]);

  // Once tier 1 actually confirms it loaded, spend one session's worth of
  // budget (not per tile request) and start its own shorter self-cap timer —
  // separate from the session's own 10-minute ceiling, since tile cost is a
  // reason to end the POV early even while the underlying session continues.
  useEffect(() => {
    if (tier1Available !== true) return;
    if (!tier1ConsumedRef.current) {
      tier1ConsumedRef.current = true;
      consumeTileBudget();
    }
    tier1CapTimerRef.current = setTimeout(() => {
      setTier1Available(false);
      setTier1Notice("Tile budget used for this session — continuing in scan mode.");
    }, TIER1_POV_MAX_DURATION_S * 1000);
    return () => {
      if (tier1CapTimerRef.current) clearTimeout(tier1CapTimerRef.current);
    };
  }, [tier1Available]);

  useEffect(() => {
    if (phase !== "active" || !sessionId) return;
    let alive = true;
    const tick = async () => {
      if (!alive) return;
      const s = await fetchSession(sessionId).catch(() => null);
      if (!alive || !s) return;
      if (s.state === "ended") {
        setEndReason(s.end_reason ?? null);
        setPhase("ended");
      }
    };
    const id = setInterval(tick, SESSION_POLL_MS);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, [phase, sessionId]);

  // ---------- landing ----------
  if (phase === "landing" || phase === "arming") {
    return (
      <div className="view">
        <button className="back-link" onClick={onBack}>
          &larr; back
        </button>
        <h2>Through Its Eyes</h2>
        <span className="status-pill">Scenario 6 (tier 3) — no GPS, no camera, playable from a desk</span>
        <p style={{ marginTop: 16 }}>
          Watch the Rungent walk a real street from start to end, from its own point of view — routed via
          Google's own walking directions, the same way you'd navigate it yourself.
        </p>
        <div style={{ marginTop: 16 }}>
          <MapPicker
            start={start}
            end={end}
            routePreview={routePreview ?? undefined}
            onChange={({ start: s, end: e }) => {
              setStart(s);
              setEnd(e);
              setRoutePreview(null);
              setArmError(null);
            }}
          />
        </div>
        <button
          className="primary-btn"
          style={{ marginTop: 10, background: "transparent", border: "1px solid var(--green)", color: "var(--green)" }}
          disabled={previewing}
          onClick={() => void handlePreviewRoute()}
        >
          {previewing ? "Loading route..." : "Preview walking route"}
        </button>
        {armError && <p className="warn-banner">{armError}</p>}
        <div style={{ display: "flex", gap: 10, marginTop: 12, flexWrap: "wrap" }}>
          <button
            className="primary-btn"
            disabled={phase === "arming"}
            onClick={() => void handleStart(start.lat, start.lng, end.lat, end.lng)}
          >
            {phase === "arming" ? "Starting..." : "SEE THROUGH ITS EYES"}
          </button>
          <button
            className="primary-btn"
            style={{ background: "transparent", border: "1px solid var(--cyan)", color: "var(--cyan)" }}
            disabled={phase === "arming"}
            onClick={() => void handleStart(start.lat, start.lng, end.lat, end.lng, true)}
          >
            {phase === "arming" ? "Starting..." : "SEE THROUGH ITS EYES (STREET VIEW)"}
          </button>
        </div>
      </div>
    );
  }

  // ---------- ended ----------
  if (phase === "ended") {
    return (
      <div className="view">
        <button className="back-link" onClick={onBack}>
          &larr; back
        </button>
        <h2>Feed ended</h2>
        <span className="status-pill">Scenario 6 complete</span>
        <p style={{ marginTop: 16 }}>
          {endReason === "timeout" ? "The session timed out." : "The spectator feed ended."}
        </p>
        <button className="primary-btn" style={{ marginTop: 12 }} onClick={() => setPhase("landing")}>
          Play again
        </button>
      </div>
    );
  }

  // ---------- active ----------
  if (unavailable || !view || !originRef.current || view.lat === null || view.lng === null) {
    return (
      <div className="view">
        <button className="back-link" onClick={onBack}>
          &larr; back
        </button>
        <h2>Through Its Eyes</h2>
        <p style={{ marginTop: 16, color: "#8fa3a0" }}>
          {unavailable ? "Spectator feed unavailable for this session." : "Connecting..."}
        </p>
      </div>
    );
  }

  const rungentPos = { lat: view.lat, lng: view.lng, headingDeg: view.heading_deg ?? 0, mode: view.mode ?? "walk" };
  const hunterRecent =
    view.hunter_lat !== null && view.hunter_lng !== null && view.hunter_recorded_at
      ? { lat: view.hunter_lat, lng: view.hunter_lng, recordedAtMs: new Date(view.hunter_recorded_at).getTime() }
      : null;
  const hunterFresh = hunterRecent && Date.now() - hunterRecent.recordedAtMs <= 30_000;
  const hunterDistanceM = hunterFresh ? haversineMeters({ lat: view.lat, lng: view.lng }, hunterRecent!) : null;
  const hunterBearingDeg = hunterFresh ? bearingDeg({ lat: view.lat, lng: view.lng }, hunterRecent!) : null;
  const distanceRemainingM =
    view.route_length_m !== null && view.route_progress_m !== null
      ? Math.max(0, view.route_length_m - view.route_progress_m)
      : null;

  // tier1Available passes through "pending" while its budget/quota check is
  // in flight, but its real yes/no answer only ever arrives via
  // TilesPovScene's own onLoadResult callback below — so that component has
  // to actually be mounted and attempting the load while "pending" too, not
  // only once it's already confirmed true. Rendering the tier-3 grid instead
  // during that window (the previous approach) meant TilesPovScene never
  // mounted at all, so onLoadResult never fired, and tier1Available could
  // never leave "pending" — a permanent deadlock that only ever showed up
  // once tier 1 was actually configured and eligible for the first time.
  // TilesPovScene's own black-canvas-then-streaming-tiles look reads fine as
  // a loading state on its own, so no separate boot visual is needed here.
  const attemptingTier1 = tier1Available === true || tier1Available === "pending";
  const renderTier: 1 | 2 | 3 = attemptingTier1 ? 1 : tier === "pending" ? 3 : (tier as 2 | 3);

  return (
    <>
      {renderTier === 1 ? (
        <CanvasBoundary>
          <TilesPovScene
            apiKey={MAPS_API_KEY}
            anchor={originRef.current}
            rungent={rungentPos}
            onLoadResult={setTier1Available}
            droneView={droneView}
          />
        </CanvasBoundary>
      ) : renderTier === 2 ? (
        <StreetViewPovScene rungent={rungentPos} />
      ) : (
        <CanvasBoundary>
          <SpectatorScene
            origin={originRef.current}
            rungent={rungentPos}
            route={view.route_polyline ?? []}
            hunter={hunterRecent}
          />
        </CanvasBoundary>
      )}
      <SpectatorHUD
        headingDeg={rungentPos.headingDeg}
        mode={rungentPos.mode}
        distanceRemainingM={distanceRemainingM}
        hunterDistanceM={hunterDistanceM}
        hunterBearingDeg={hunterBearingDeg}
        tier={renderTier}
        narration={view.pov_narration}
        lat={rungentPos.lat}
        lng={rungentPos.lng}
      />
      <SpectatorMinimap route={view.route_polyline ?? []} rungent={rungentPos} />
      {tier1Notice && (
        <div
          style={{
            position: "fixed",
            top: "calc(env(safe-area-inset-top, 12px) + 44px)",
            left: 16,
            right: 16,
            zIndex: 25,
            textAlign: "center",
            background: "rgba(7,9,12,0.85)",
            border: "1px solid #0a2a24",
            borderRadius: 8,
            padding: "6px 10px",
            fontSize: 11,
            color: "#8fa3a0",
            fontFamily: "monospace",
          }}
        >
          {tier1Notice}
        </div>
      )}
      <button
        onClick={onBack}
        style={{
          position: "fixed",
          top: "calc(env(safe-area-inset-top, 12px) + 44px)",
          left: 16,
          zIndex: 20,
          background: "rgba(7,9,12,0.7)",
          border: "1px solid #2a3138",
          color: "#8fa3a0",
          borderRadius: 6,
          padding: "6px 10px",
          fontSize: 11,
        }}
      >
        EXIT
      </button>
      {renderTier === 1 && (
        <button
          onClick={() => setDroneView((v) => !v)}
          style={{
            position: "fixed",
            top: "calc(env(safe-area-inset-top, 12px) + 44px)",
            right: 16,
            zIndex: 20,
            background: droneView ? "rgba(0,255,106,0.25)" : "rgba(7,9,12,0.7)",
            border: "1px solid #00FF6A",
            color: "#00FF6A",
            borderRadius: 6,
            padding: "6px 10px",
            fontSize: 11,
            fontWeight: 700,
          }}
        >
          {droneView ? "CHASE VIEW" : "DRONE VIEW"}
        </button>
      )}
    </>
  );
}
