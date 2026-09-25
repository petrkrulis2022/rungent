import { useEffect, useRef, useState } from "react";
import { useGeo } from "../geo/GeoContext";
import { useWallet } from "../lib/wallet";
import { CameraFeed } from "../ar/CameraFeed";
import { ARScene } from "../ar/ARScene";
import { CanvasBoundary } from "../ar/CanvasBoundary";
import { HUD, DownBurst, type TakedownResult } from "../ar/HUD";
import { playSfx, playVoice, setMusic } from "../ar/audio";
import { getOrCreateAnonId } from "../lib/anonId";
import {
  spawnSession,
  fetchSession,
  fetchLiveRungent,
  pushHunterTrack,
  postEngage,
  postClaim,
  type SpawnResponse,
  type RungentView,
} from "../lib/scenarioClient";
import {
  CATCH_RADIUS_M,
  SHOOT_RADIUS_M,
  LOCK_HOLD_MS,
  COLLIDE_HOLD_MS,
  RETICLE_SCREEN_TOLERANCE_PCT,
  TAKEDOWN_PAYOUT_USDC_AMOUNT,
} from "@rundown/shared";

interface Props {
  onBack: () => void;
}

type Phase = "landing" | "arming" | "active" | "ended";

const RUNGENT_POLL_MS = 1000;
const TRACK_PUSH_MS = 500; // TAKEDOWN_TRACK_PUSH_MS — tighter than Scenario 1's, the server's per-tick lock check needs a fresh sample
const SESSION_POLL_MS = 3000;
const TIMER_TICK_MS = 50;

export function TakedownView({ onBack }: Props) {
  const { sample, permissionGranted, requestPermission, provider, geoError, hasHeading } = useGeo();
  const { address, connecting, error: walletError, connect } = useWallet();

  const [phase, setPhase] = useState<Phase>("landing");
  const [armError, setArmError] = useState<string | null>(null);
  const [session, setSession] = useState<SpawnResponse | null>(null);
  const [rungent, setRungent] = useState<RungentView | null>(null);
  const [camError, setCamError] = useState<string | null>(null);
  const [resolved, setResolved] = useState(false);
  const [result, setResult] = useState<TakedownResult>(null);
  const [claiming, setClaiming] = useState(false);
  const [lockProgress, setLockProgress] = useState(0);
  const [catchProgress, setCatchProgress] = useState(0);
  const [screenOnTarget, setScreenOnTarget] = useState(false);

  const rungentRef = useRef<RungentView | null>(null);
  const screenPosRef = useRef<{ xPct: number; yPct: number; onScreen: boolean } | null>(null);
  const lockStartRef = useRef<number | null>(null);
  const catchStartRef = useRef<number | null>(null);
  const resolvedRef = useRef(false);
  const sampleRef = useRef(sample);
  const headingRef = useRef(0);
  const wasInRangeRef = useRef(false);
  const wasLockedRef = useRef(false);
  const wasOccludedRef = useRef(false);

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
  useEffect(() => {
    headingRef.current = effectiveHeading;
  }, [effectiveHeading]);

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
      const resp = await spawnSession(getOrCreateAnonId(), sample.lat, sample.lng, "takedown");
      setSession(resp);
      setRungent(null);
      setResolved(false);
      setResult(null);
      lockStartRef.current = null;
      catchStartRef.current = null;
      wasInRangeRef.current = false;
      wasLockedRef.current = false;
      wasOccludedRef.current = false;
      setPhase("active");
      setMusic("tracking");
    } catch (e: any) {
      setArmError(e.message ?? "Could not start — try again.");
      setPhase("landing");
    }
  }

  // Rungent position poll: unconditional, branches on in_range exactly like
  // FirstContactView — the RPC gives no distance at all once out of range.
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
        playSfx("notice");
        playVoice("contact");
        setMusic("combat");
      } else if (!view?.in_range) {
        wasInRangeRef.current = false;
      }
      const occluded = view?.state === "occluded";
      if (occluded && !wasOccludedRef.current) {
        wasOccludedRef.current = true;
        playSfx("contact-lost");
        playVoice("contact-lost");
      } else if (!occluded) {
        wasOccludedRef.current = false;
      }
    };
    tick();
    const id = setInterval(tick, RUNGENT_POLL_MS);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, [phase, session, sample?.lat, sample?.lng]);

  // Anti-cheat + server-side lock accounting both depend on this: pushed at
  // TAKEDOWN_TRACK_PUSH_MS (tighter than Scenario 1's) with heading included.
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

  // Session lifecycle poll: catches the "escaped" ending, which the server
  // sets on its own (route completed, no /engage ever called).
  useEffect(() => {
    if (phase !== "active" || !session) return;
    let alive = true;
    const tick = async () => {
      if (!alive) return;
      const latestSession = await fetchSession(session.session_id).catch(() => null);
      if (!alive || !latestSession) return;
      if (latestSession.state === "ended" && !resolvedRef.current) {
        setResolved(true);
        setResult({
          ok: false,
          message: latestSession.end_reason === "timeout" ? "Session timed out." : "Target escaped.",
        });
      }
    };
    const id = setInterval(tick, SESSION_POLL_MS);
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

  // Single always-on ticker: the real aim check. Reticle "lock" requires
  // in-range AND the Rungent's reported screen position to be roughly
  // centered (onScreenPos from ARScene) — not just proximity, which is all
  // the old flow ever checked despite its reticle implying aim. This is a
  // responsiveness proxy only; the server independently re-derives bearing
  // from pushed heading (see takedownPolicy.ts's tickLockState).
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
      const inLockRange = r?.in_range && r.distance_m !== null && r.distance_m <= SHOOT_RADIUS_M;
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
        <h2>Takedown</h2>
        <span className="status-pill">Scenario 2 — one shot, make it count</span>
        <p style={{ marginTop: 16 }}>Target inbound. One shot. Make it count.</p>
        <p style={{ fontSize: "0.8rem", color: "#8fa3a0" }}>
          No wallet needed to play — only to claim, if you land the shot.
        </p>
        {armError && <p className="warn-banner">{armError}</p>}
        <button className="primary-btn" style={{ marginTop: 12 }} onClick={handleStart} disabled={phase === "arming"}>
          {phase === "arming" ? "Starting..." : "START"}
        </button>
      </div>
    );
  }

  const hunterPos = sample ? { lat: sample.lat, lng: sample.lng, alt: sample.alt ?? 0 } : { lat: 0, lng: 0, alt: 0 };
  const rungentPos =
    rungent?.in_range && rungent.lat !== null && rungent.lng !== null
      ? { lat: rungent.lat, lng: rungent.lng, alt: rungent.alt ?? 0 }
      : null;

  return (
    <>
      <CameraFeed onError={setCamError} />
      <CanvasBoundary>
        <ARScene
          hunter={hunterPos}
          headingDeg={effectiveHeading}
          rungent={rungentPos}
          rungentHeadingDeg={rungent?.heading_deg ?? 0}
          mode={(rungent?.mode as any) ?? "run"}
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

      {!rungent?.in_range && !resolved && (
        <div
          style={{
            position: "fixed",
            top: "30%",
            left: "50%",
            transform: "translate(-50%, -50%)",
            zIndex: 30,
            color: "#FF2E9A",
            fontFamily: "monospace",
            fontSize: 15,
            textAlign: "center",
            textShadow: "0 0 6px #000, 0 0 6px #000",
            pointerEvents: "none",
          }}
        >
          {rungent?.state === "occluded"
            ? "CONTACT LOST — IT BROKE LINE OF SIGHT"
            : "TARGET INBOUND. ONE SHOT. MAKE IT COUNT."}
        </div>
      )}

      <HUD
        distanceM={rungent?.distance_m ?? null}
        inRange={!!rungent?.in_range}
        hasGun={true}
        locked={locked}
        lockProgress={lockProgress}
        catchProgress={catchProgress}
        catchRadiusM={CATCH_RADIUS_M}
        prizeAmount={TAKEDOWN_PAYOUT_USDC_AMOUNT}
        rungentName="RUNGENT"
        down={resolved}
        result={result}
        speech={
          rungent?.in_range && !resolved && !screenOnTarget
            ? "Center it in your view to lock."
            : null
        }
        onCloseSpeech={() => {}}
        onFire={handleFire}
        onCatchStart={handleCatchStart}
        onCatchEnd={handleCatchEnd}
      />
      <DownBurst active={resolved && result?.ok === true} />

      {resolved && result?.ok && !result.txHash && (
        <div
          style={{
            position: "fixed",
            bottom: "calc(env(safe-area-inset-bottom, 16px) + 100px)",
            left: 20,
            right: 20,
            zIndex: 27,
            textAlign: "center",
          }}
        >
          <button className="primary-btn" onClick={handleClaim} disabled={claiming || connecting}>
            {claiming || connecting ? "Connecting..." : "CONNECT WALLET TO CLAIM"}
          </button>
          {walletError && <p className="warn-banner">{walletError}</p>}
        </div>
      )}

      {resolved && (
        <div
          style={{
            position: "fixed",
            bottom: "calc(env(safe-area-inset-bottom, 16px) + 24px)",
            left: 20,
            right: 20,
            zIndex: 27,
            textAlign: "center",
          }}
        >
          <button className="primary-btn" onClick={onBack}>
            &larr; back to scenarios
          </button>
        </div>
      )}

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
