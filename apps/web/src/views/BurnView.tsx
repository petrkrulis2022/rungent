import { useEffect, useRef, useState } from "react";
import { useGeo } from "../geo/GeoContext";
import { useWallet } from "../lib/wallet";
import { CameraFeed } from "../ar/CameraFeed";
import { ARScene } from "../ar/ARScene";
import { CanvasBoundary } from "../ar/CanvasBoundary";
import { HUD, DownBurst, type TakedownResult } from "../ar/HUD";
import { Minimap, type MinimapMarker } from "../ar/Minimap";
import { hapticPulse, playHeartbeat } from "../ar/feedback";
import { playSfx, playVoice, setMusic } from "../ar/audio";
import { getOrCreateAnonId } from "../lib/anonId";
import {
  spawnSession,
  fetchSession,
  fetchLiveRungent,
  fetchRecentPings,
  pushHunterTrack,
  postEngage,
  postClaim,
  type SpawnResponse,
  type RungentView,
  type RecentPing,
} from "../lib/scenarioClient";
import {
  haversineMeters,
  CATCH_RADIUS_M,
  LOCK_HOLD_MS,
  COLLIDE_HOLD_MS,
  RETICLE_SCREEN_TOLERANCE_PCT,
  TAKEDOWN_PAYOUT_USDC_AMOUNT,
} from "@rundown/shared";

interface Props {
  onBack: () => void;
}

type Phase = "landing" | "arming" | "active";

const RUNGENT_POLL_MS = 1000;
const TRACK_PUSH_MS = 500; // lock accounting is live once it notices you, same reasoning as Takedown
const BREADCRUMB_POLL_MS = 5000;
const TIMER_TICK_MS = 50;

// The mode tell, spelled out for the player exactly as the spec calls for:
// "the map shows live transport mode per ping."
const MODE_LABEL: Record<string, string> = { walk: "walking", run: "running", idle: "idle" };
const MARKER_COLORS = ["#00FF6A", "#FFB020"];

export function BurnView({ onBack }: Props) {
  const { sample, permissionGranted, requestPermission, provider, geoError, hasHeading } = useGeo();
  const { address, connecting, error: walletError, connect } = useWallet();

  const [phase, setPhase] = useState<Phase>("landing");
  const [armError, setArmError] = useState<string | null>(null);
  const [session, setSession] = useState<SpawnResponse | null>(null);
  const [rungent, setRungent] = useState<RungentView | null>(null);
  const [pings, setPings] = useState<RecentPing[]>([]);
  const [camError, setCamError] = useState<string | null>(null);
  const [resolved, setResolved] = useState(false);
  const [result, setResult] = useState<TakedownResult>(null);
  const [claiming, setClaiming] = useState(false);
  const [lockProgress, setLockProgress] = useState(0);
  const [catchProgress, setCatchProgress] = useState(0);
  const [screenOnTarget, setScreenOnTarget] = useState(false);
  const [raiseCameraPrompt, setRaiseCameraPrompt] = useState(false);
  // Latches true on first notice and never reverts on its own -- in_range
  // itself flips back to false both when it's genuinely out of range and
  // (deliberately, see the hide mechanic in runBurnSession.ts) while hiding,
  // and gating the camera phase on the live value meant the whole AR view
  // unmounted back to the tracking/minimap screen the instant it hid, so
  // there was nothing to actually watch. Once the camera has been raised
  // once, it stays up (rungentPos below just goes empty during a hide)
  // until EXIT or the session resolves -- an explicit choice, not an
  // implicit side effect of a range check.
  const [hasEnteredAr, setHasEnteredAr] = useState(false);

  const rungentRef = useRef<RungentView | null>(null);
  const screenPosRef = useRef<{ xPct: number; yPct: number; onScreen: boolean } | null>(null);
  const lockStartRef = useRef<number | null>(null);
  const catchStartRef = useRef<number | null>(null);
  const resolvedRef = useRef(false);
  const sampleRef = useRef(sample);
  const wasInRangeRef = useRef(false);
  const wasLockedRef = useRef(false);

  // Covers every exit path in one place, rather than wrapping every onBack
  // call site individually.
  useEffect(() => () => setMusic(null), []);

  useEffect(() => {
    rungentRef.current = rungent;
  }, [rungent]);
  useEffect(() => {
    resolvedRef.current = resolved;
  }, [resolved]);
  useEffect(() => {
    sampleRef.current = sample;
  }, [sample]);

  const effectiveHeading = hasHeading ? (sample?.headingDeg ?? 0) : 0;

  async function handleStart() {
    setArmError(null);
    if (provider.kind === "device" && !permissionGranted) {
      setPhase("arming");
      const ok = await requestPermission();
      if (!ok) {
        setArmError(geoError ?? "Location access was refused.");
        setPhase("landing");
        return;
      }
    }
    if (!sample) {
      setArmError("Waiting for a GPS fix — try again in a moment.");
      return;
    }
    setPhase("arming");
    try {
      const resp = await spawnSession(getOrCreateAnonId(), sample.lat, sample.lng, "burn");
      setSession(resp);
      setRungent(null);
      setPings([]);
      setResolved(false);
      setResult(null);
      lockStartRef.current = null;
      catchStartRef.current = null;
      wasInRangeRef.current = false;
      wasLockedRef.current = false;
      setHasEnteredAr(false);
      setPhase("active");
      setMusic("tracking");
    } catch (e: any) {
      setArmError(e.message ?? "Could not start — try again.");
      setPhase("landing");
    }
  }

  // Rungent position poll: same in_range branch as every other scenario. The
  // rising edge into range doubles as Burn's "notice" cue — by the time the
  // hunter is within AR-reveal range they're already inside the wider
  // awareness radius the server used to trigger the head-turn (see
  // AWARENESS_RADIUS_M vs ENGAGEMENT_RADIUS_M in scenarioConfig.ts).
  useEffect(() => {
    if (phase !== "active" || !session || !sample) return;
    let alive = true;
    const tick = async () => {
      if (!alive || !sample) return;
      const view = await fetchLiveRungent(session.session_id, sample.lat, sample.lng);
      if (!alive) return;
      setRungent(view);
      if (view?.in_range && !wasInRangeRef.current) {
        wasInRangeRef.current = true;
        setHasEnteredAr(true);
        hapticPulse();
        playHeartbeat();
        playSfx("notice");
        playVoice("noticed");
        setMusic("combat");
        setRaiseCameraPrompt(true);
        setTimeout(() => setRaiseCameraPrompt(false), 2500);
      } else if (!view?.in_range) {
        wasInRangeRef.current = false;
      }
    };
    tick();
    const id = setInterval(tick, RUNGENT_POLL_MS);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, [phase, session, sample?.lat, sample?.lng]);

  // Anti-cheat + server-side lock accounting, tight cadence like Takedown's —
  // Burn's final beat resolves through the same /engage validation.
  useEffect(() => {
    if (phase !== "active" || !session || !sample) return;
    let alive = true;
    const push = () => {
      if (!alive || !sample) return;
      pushHunterTrack(session.session_id, sample.lat, sample.lng, sample.accuracyM ?? null, effectiveHeading);
    };
    push();
    const id = setInterval(push, TRACK_PUSH_MS);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, [phase, session, sample?.lat, sample?.lng, effectiveHeading]);

  // Breadcrumb + session lifecycle poll. Pings are delay-gated server-side
  // (same PING_DELAY_S every other scenario uses); session end catches the
  // "escaped" and "timeout" outcomes the tick loop sets on its own.
  useEffect(() => {
    if (phase !== "active" || !session) return;
    let alive = true;
    const tick = async () => {
      if (!alive) return;
      const [recentPings, latestSession] = await Promise.all([
        fetchRecentPings(session.session_id),
        fetchSession(session.session_id).catch(() => null),
      ]);
      if (!alive) return;
      setPings(recentPings);
      if (latestSession?.state === "ended" && !resolvedRef.current) {
        resolvedRef.current = true;
        setResolved(true);
        setResult({
          ok: false,
          message:
            latestSession.end_reason === "timeout"
              ? "Session timed out."
              : latestSession.end_reason === "escaped"
                ? "It reached its destination uncaught."
                : "The encounter ended.",
        });
      }
    };
    tick();
    const id = setInterval(tick, BREADCRUMB_POLL_MS);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, [phase, session]);

  async function submitEngage(type: "shoot" | "collide") {
    if (!session || !sampleRef.current || resolvedRef.current) return;
    const s = sampleRef.current;
    const res = await postEngage(session.session_id, type, s.lat, s.lng);
    if (res.result === "hit" || res.result === "miss") {
      resolvedRef.current = true;
      setResolved(true);
      if (res.result === "hit") {
        playSfx("hit");
        playVoice("down");
        setMusic("resolved");
      } else {
        playSfx("escaped");
        playVoice("escaped");
        setMusic(null);
      }
    }
    if (type === "shoot") playSfx("fire");
    setResult({ ok: res.result === "hit", message: res.message });
  }

  function handleFire() {
    if (lockProgress < 1) return;
    void submitEngage("shoot");
  }

  function handleCatchStart() {
    catchStartRef.current = Date.now();
    const id = setInterval(() => {
      if (catchStartRef.current === null) {
        clearInterval(id);
        setCatchProgress(0);
        return;
      }
      const p = Math.min(1, (Date.now() - catchStartRef.current) / COLLIDE_HOLD_MS);
      setCatchProgress(p);
      if (p >= 1) {
        clearInterval(id);
        catchStartRef.current = null;
        void submitEngage("collide");
      }
    }, TIMER_TICK_MS);
  }
  function handleCatchEnd() {
    catchStartRef.current = null;
    setCatchProgress(0);
  }

  async function handleClaim() {
    if (!session) return;
    setClaiming(true);
    try {
      const addr = address ?? (await connect());
      if (!addr) return;
      const res = await postClaim(session.session_id, addr);
      setResult({ ok: true, message: res.message, txHash: res.txHash });
    } finally {
      setClaiming(false);
    }
  }

  // Real aim check, same pattern as TakedownView.
  useEffect(() => {
    const id = setInterval(() => {
      if (resolvedRef.current) {
        lockStartRef.current = null;
        setLockProgress(0);
        setScreenOnTarget(false);
        return;
      }
      const r = rungentRef.current;
      const sp = screenPosRef.current;
      const aimed =
        !!sp &&
        sp.onScreen &&
        Math.abs(sp.xPct - 50) <= RETICLE_SCREEN_TOLERANCE_PCT &&
        Math.abs(sp.yPct - 50) <= RETICLE_SCREEN_TOLERANCE_PCT;
      const inLockRange = !!r?.in_range && r.distance_m !== null;
      setScreenOnTarget(aimed);

      if (!inLockRange || !aimed) {
        lockStartRef.current = null;
        setLockProgress(0);
        return;
      }
      if (lockStartRef.current === null) lockStartRef.current = Date.now();
      setLockProgress(Math.min(1, (Date.now() - lockStartRef.current) / LOCK_HOLD_MS));
    }, TIMER_TICK_MS);
    return () => clearInterval(id);
  }, []);

  const locked = lockProgress >= 1;

  useEffect(() => {
    if (locked && !wasLockedRef.current) {
      wasLockedRef.current = true;
      playSfx("lock");
      playVoice("locked");
    } else if (!locked) {
      wasLockedRef.current = false;
    }
  }, [locked]);

  // ---------- landing ----------
  if (phase === "landing" || phase === "arming") {
    return (
      <div className="view">
        <button className="back-link" onClick={onBack}>
          &larr; back
        </button>
        <h2>Burn</h2>
        <span className="status-pill">Scenario 3 — it notices you back</span>
        <p style={{ marginTop: 16 }}>Something is out there, unaware — for now.</p>
        <p style={{ fontSize: "0.8rem", color: "#8fa3a0" }}>
          It reacts to you. Read the tell, don't chase the wrong signal.
        </p>
        {armError && <p className="warn-banner">{armError}</p>}
        <button className="primary-btn" style={{ marginTop: 12 }} onClick={handleStart} disabled={phase === "arming"}>
          {phase === "arming" ? "Starting..." : "START"}
        </button>
      </div>
    );
  }

  // ---------- resolved ----------
  if (resolved) {
    return (
      <div className="view">
        <button className="back-link" onClick={onBack}>
          &larr; back
        </button>
        <h2>{result?.ok ? "Burned" : "It got away"}</h2>
        <span className="status-pill">Scenario 3 complete</span>
        <p style={{ marginTop: 16 }}>{result?.message ?? "The encounter ended."}</p>
        {result?.ok && !result.txHash && (
          <>
            <button className="primary-btn" style={{ marginTop: 12 }} onClick={handleClaim} disabled={claiming || connecting}>
              {claiming || connecting ? "Connecting..." : "CONNECT WALLET TO CLAIM"}
            </button>
            {walletError && <p className="warn-banner">{walletError}</p>}
          </>
        )}
        <button className="primary-btn" style={{ marginTop: 8 }} onClick={() => setPhase("landing")}>
          Play again
        </button>
      </div>
    );
  }

  const hunterPos = sample ? { lat: sample.lat, lng: sample.lng, alt: sample.alt ?? 0 } : { lat: 0, lng: 0, alt: 0 };

  // ---------- active: pre-notice / pre-AR breadcrumb ----------
  if (!hasEnteredAr) {
    const markers: MinimapMarker[] = pings.map((p, i) => ({
      lat: p.lat,
      lng: p.lng,
      color: MARKER_COLORS[i % MARKER_COLORS.length],
      label: MODE_LABEL[p.mode] ?? p.mode,
    }));
    const nearestDistanceM =
      pings.length === 1 && sample ? haversineMeters(hunterPos, pings[0]) : null;

    return (
      <div className="view">
        <button className="back-link" onClick={onBack}>
          &larr; back
        </button>
        <h2>Burn</h2>
        <span className="status-pill">tracking</span>
        <p style={{ marginTop: 16 }}>
          {pings.length >= 2 ? "Two signals now. Only one is real." : "Something is moving nearby, unaware."}
        </p>
        {session?.fallback_used && session.notice && <p className="warn-banner">{session.notice}</p>}
        {pings.length > 0 ? (
          <>
            <Minimap
              route={[]}
              hunter={hunterPos}
              rungent={null}
              rangeM={session?.engagement_radius_m ?? 75}
              distanceM={nearestDistanceM}
              extraMarkers={markers}
            />
            {pings.length === 1 && (
              <p style={{ fontSize: "0.85rem", marginTop: 8 }}>
                Last seen ~{nearestDistanceM != null ? Math.round(nearestDistanceM) : "?"}m away, {MODE_LABEL[pings[0].mode] ?? pings[0].mode}.
              </p>
            )}
            {pings.length >= 2 && (
              <p style={{ fontSize: "0.85rem", marginTop: 8, color: "#8fa3a0" }}>
                One shows walking, one shows running. Only one of them is telling the truth.
              </p>
            )}
          </>
        ) : (
          <p style={{ fontSize: "0.85rem", color: "#8fa3a0" }}>Picking up a signal...</p>
        )}
      </div>
    );
  }

  // ---------- active: in AR range — notice + combat merged ----------
  // hasEnteredAr only ever latches true in the same tick rungent is set to a
  // non-null in-range view (see the poll effect above), so this is always
  // true in practice; the check is here for the type narrowing.
  if (!rungent) return null;
  const rungentPos =
    rungent.lat !== null && rungent.lng !== null ? { lat: rungent.lat, lng: rungent.lng, alt: rungent.alt ?? 0 } : null;

  return (
    <>
      <CameraFeed onError={setCamError} />
      <CanvasBoundary>
        <ARScene
          hunter={hunterPos}
          headingDeg={effectiveHeading}
          rungent={rungentPos}
          rungentHeadingDeg={rungent.heading_deg ?? 0}
          mode={(rungent.mode as any) ?? "walk"}
          locked={locked}
          down={resolved}
          eyeHeightM={1.6}
          pitchDeg={0}
          faceForward={!hasHeading}
          onScreenPos={(p) => {
            screenPosRef.current = p;
          }}
          onTapRungent={() => {}}
        />
      </CanvasBoundary>

      {raiseCameraPrompt && (
        <div
          style={{
            position: "fixed",
            top: "30%",
            left: "50%",
            transform: "translate(-50%, -50%)",
            zIndex: 30,
            color: "#FFB020",
            fontFamily: "monospace",
            fontSize: 16,
            textAlign: "center",
            textShadow: "0 0 6px #000, 0 0 6px #000",
            pointerEvents: "none",
          }}
        >
          IT SEES YOU
        </div>
      )}

      <HUD
        distanceM={rungent.distance_m ?? null}
        inRange={!!rungent.in_range}
        hasGun={true}
        locked={locked}
        lockProgress={lockProgress}
        catchProgress={catchProgress}
        catchRadiusM={CATCH_RADIUS_M}
        prizeAmount={TAKEDOWN_PAYOUT_USDC_AMOUNT}
        rungentName="RUNGENT"
        down={resolved}
        result={result}
        speech={rungent.in_range && !resolved && !screenOnTarget ? "Center it in your view to lock." : null}
        onCloseSpeech={() => {}}
        onFire={handleFire}
        onCatchStart={handleCatchStart}
        onCatchEnd={handleCatchEnd}
      />
      <DownBurst active={resolved && result?.ok === true} />

      {camError && (
        <div
          style={{
            position: "fixed",
            bottom: 120,
            left: 20,
            right: 20,
            zIndex: 20,
            background: "rgba(7,9,12,0.9)",
            border: "1px solid #FF2E9A",
            color: "#FF2E9A",
            padding: 12,
            borderRadius: 8,
            fontSize: 12,
          }}
        >
          {camError}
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
