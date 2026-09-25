import { useEffect, useRef, useState } from "react";
import { SpectatorScene } from "../ar/SpectatorScene";
import { TilesPovScene } from "../ar/TilesPovScene";
import { StreetViewPovScene } from "../ar/StreetViewPovScene";
import { SpectatorHUD } from "../ar/SpectatorHUD";
import { CanvasBoundary } from "../ar/CanvasBoundary";
import { setMusic } from "../ar/audio";
import { bearingDeg } from "../ar/anchoring";
import { getOrCreateAnonId } from "../lib/anonId";
import {
  spawnSession,
  fetchSession,
  fetchSpectatorView,
  fetchTileBudget,
  consumeTileBudget,
  type SpectatorView as SpectatorViewData,
} from "../lib/scenarioClient";
import { isTier1Eligible, isTier1BuildConfigured, checkStreetViewCoverage, selectTier, type TierDecision } from "../lib/povCoverage";
import { haversineMeters, TIER1_POV_MAX_DURATION_S, type LatLng } from "@rundown/shared";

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
  const urlSpectate = params.get("spectate");

  const [phase, setPhase] = useState<Phase>(urlSpectate ? "active" : "landing");
  const [sessionId, setSessionId] = useState<string | null>(urlSpectate);
  const [latInput, setLatInput] = useState(urlLat ?? "");
  const [lngInput, setLngInput] = useState(urlLng ?? "");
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
  const tier: TierDecision = selectTier({ tier1Available, streetViewCoverage });

  const originRef = useRef<LatLng | null>(null);
  const autoStarted = useRef(false);
  const coverageCheckedRef = useRef(false);
  const tier1ConsumedRef = useRef(false);
  const tier1CapTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Covers every exit path in one place, rather than wrapping every onBack
  // call site individually — same pattern as the five combat views.
  useEffect(() => () => setMusic(null), []);

  async function handleStart(lat: number, lng: number) {
    setArmError(null);
    setPhase("arming");
    try {
      const resp = await spawnSession(getOrCreateAnonId(), lat, lng, "through_its_eyes");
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
      setPhase("active");
      setMusic("spectator");
    } catch (e: any) {
      setArmError(e.message ?? "Could not start — try again.");
      setPhase("landing");
    }
  }

  // Cold-link auto-start: a shared /?scenario=through_its_eyes&lat=&lng= link
  // is viewable with zero clicks, not just one.
  useEffect(() => {
    if (autoStarted.current || urlSpectate) return;
    const lat = Number(urlLat);
    const lng = Number(urlLng);
    if (urlLat && urlLng && Number.isFinite(lat) && Number.isFinite(lng)) {
      autoStarted.current = true;
      void handleStart(lat, lng);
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
        if (isTier1BuildConfigured()) {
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
          Watch the Rungent move through any street on Earth, from its own point of view.
        </p>
        <div className="field" style={{ marginTop: 16 }}>
          <label>Latitude</label>
          <input value={latInput} onChange={(e) => setLatInput(e.target.value)} placeholder="50.640400" />
        </div>
        <div className="field">
          <label>Longitude</label>
          <input value={lngInput} onChange={(e) => setLngInput(e.target.value)} placeholder="13.824500" />
        </div>
        {armError && <p className="warn-banner">{armError}</p>}
        <button
          className="primary-btn"
          style={{ marginTop: 12 }}
          disabled={phase === "arming" || !latInput || !lngInput}
          onClick={() => {
            const lat = Number(latInput);
            const lng = Number(lngInput);
            if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
              setArmError("Enter valid coordinates.");
              return;
            }
            void handleStart(lat, lng);
          }}
        >
          {phase === "arming" ? "Starting..." : "SEE THROUGH ITS EYES"}
        </button>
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

  // "pending" renders tier 3 too — its scan-sweep aesthetic already reads as
  // "booting," so there's no separate loading UI to build.
  const renderTier: 1 | 2 | 3 = tier === "pending" ? 3 : tier;

  return (
    <>
      {renderTier === 1 ? (
        <CanvasBoundary>
          <TilesPovScene
            apiKey={MAPS_API_KEY}
            anchor={originRef.current}
            rungent={rungentPos}
            onLoadResult={setTier1Available}
          />
        </CanvasBoundary>
      ) : renderTier === 2 ? (
        <StreetViewPovScene apiKey={MAPS_API_KEY} rungent={rungentPos} />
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
      />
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
    </>
  );
}
