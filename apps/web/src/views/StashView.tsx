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
  fetchStashView,
  pushHunterTrack,
  postEngage,
  postClaim,
  postEquip,
  type SpawnResponse,
  type StashView as StashViewData,
  type ItemMode,
} from "../lib/scenarioClient";
import {
  haversineMeters,
  CATCH_RADIUS_M,
  BODY_BLOCK_RANGE_M,
  BODY_BLOCK_HOLD_MS,
  COLLIDE_HOLD_MS,
  LOCK_HOLD_MS,
  RETICLE_SCREEN_TOLERANCE_PCT,
} from "@rundown/shared";

interface Props {
  onBack: () => void;
}

type Phase = "landing" | "arming" | "active";

const VIEW_POLL_MS = 1000;
const TRACK_PUSH_MS = 1000;
const SESSION_POLL_MS = 3000;
const TIMER_TICK_MS = 50;

const MODE_INFO: Record<ItemMode, { title: string; blurb: string }> = {
  carried: { title: "5A — CARRIED", blurb: "It's coming for what I'm holding." },
  placed: { title: "5B — PLACED", blurb: "I'm guarding something." },
  decoy: { title: "5C — DECOY", blurb: "I'm setting a trap." },
};

export function StashView({ onBack }: Props) {
  const { sample, permissionGranted, requestPermission, provider, geoError, hasHeading } = useGeo();
  const { address, connecting, error: walletError, connect } = useWallet();

  const [itemMode, setItemMode] = useState<ItemMode | null>(null);
  const [phase, setPhase] = useState<Phase>("landing");
  const [armError, setArmError] = useState<string | null>(null);
  const [session, setSession] = useState<SpawnResponse | null>(null);
  const [view, setView] = useState<StashViewData | null>(null);
  const [camError, setCamError] = useState<string | null>(null);
  const [resolved, setResolved] = useState(false);
  const [result, setResult] = useState<TakedownResult>(null);
  const [claiming, setClaiming] = useState(false);
  const [lockProgress, setLockProgress] = useState(0);
  const [catchProgress, setCatchProgress] = useState(0);
  const [hasScope, setHasScope] = useState(false);
  const [hasConcealment, setHasConcealment] = useState(false);
  const [endReason, setEndReason] = useState<string | null>(null);

  const viewRef = useRef<StashViewData | null>(null);
  const screenPosRef = useRef<{ xPct: number; yPct: number; onScreen: boolean } | null>(null);
  const lockStartRef = useRef<number | null>(null);
  const catchStartRef = useRef<number | null>(null);
  const resolvedRef = useRef(false);
  const sampleRef = useRef(sample);
  const wasLockedRef = useRef(false);
  const wasAbortedRef = useRef(false);
  const wasEngageableRef = useRef(false);

  // Covers every exit path in one place, rather than wrapping every onBack
  // call site individually.
  useEffect(() => () => setMusic(null), []);

  useEffect(() => {
    viewRef.current = view;
  }, [view]);
  useEffect(() => {
    resolvedRef.current = resolved;
  }, [resolved]);
  useEffect(() => {
    sampleRef.current = sample;
  }, [sample]);

  const effectiveHeading = hasHeading ? (sample?.headingDeg ?? 0) : 0;

  async function handleStart() {
    if (!itemMode) return;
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
      const resp = await spawnSession(getOrCreateAnonId(), sample.lat, sample.lng, "the_stash", {
        mode: itemMode,
        // PLACED/DECOY: pinned at wherever the player is standing right now —
        // no separate map-picking step. CARRIED stores no location at all.
        ...(itemMode !== "carried" ? { lat: sample.lat, lng: sample.lng } : {}),
      });
      setSession(resp);
      setView(null);
      setResolved(false);
      setResult(null);
      setEndReason(null);
      lockStartRef.current = null;
      catchStartRef.current = null;
      wasLockedRef.current = false;
      wasAbortedRef.current = false;
      wasEngageableRef.current = false;
      setPhase("active");
      setMusic("tracking");
    } catch (e: any) {
      setArmError(e.message ?? "Could not start — try again.");
      setPhase("landing");
    }
  }

  useEffect(() => {
    if (phase !== "active" || !session || !sample) return;
    let alive = true;
    const tick = async () => {
      if (!alive || !sample) return;
      const v = await fetchStashView(session.session_id, sample.lat, sample.lng);
      if (!alive) return;
      setView(v);
      const aborted = v?.contest_state === "aborted";
      if (aborted && !wasAbortedRef.current) {
        wasAbortedRef.current = true;
        playSfx("contact-lost");
        playVoice("contact-lost");
      } else if (!aborted) {
        wasAbortedRef.current = false;
      }
    };
    tick();
    const id = setInterval(tick, VIEW_POLL_MS);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, [phase, session, sample?.lat, sample?.lng]);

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

  useEffect(() => {
    if (phase !== "active" || !session) return;
    let alive = true;
    const tick = async () => {
      if (!alive) return;
      const s = await fetchSession(session.session_id).catch(() => null);
      if (!alive || !s) return;
      if (s.state === "ended" && !resolvedRef.current) {
        setResolved(true);
        setEndReason(s.end_reason ?? null);
        setResult({ ok: false, message: s.end_reason === "timeout" ? "Session timed out." : "The encounter ended." });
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
    if (res.result === "defended" || res.result === "recovered") {
      resolvedRef.current = true;
      setResolved(true);
      setEndReason("resolved");
      playSfx("hit");
      playVoice("down");
      setMusic("resolved");
    }
    if (type === "shoot") playSfx("fire");
    setResult({ ok: res.result === "defended" || res.result === "recovered", message: res.message });
  }

  function handleFire() {
    if (lockProgress < 1) return;
    void submitEngage("shoot");
  }

  function handleCatchStart() {
    catchStartRef.current = Date.now();
    // Defense phase (still committed): the tight body-block hold. Recovery
    // chase (item_state='in_transit'): "Scenario 2 rules" — Takedown's own
    // collide hold time, since the server validates against that too there.
    const holdMs = viewRef.current?.item_state === "in_transit" ? COLLIDE_HOLD_MS : BODY_BLOCK_HOLD_MS;
    const id = setInterval(() => {
      if (catchStartRef.current === null) {
        clearInterval(id);
        setCatchProgress(0);
        return;
      }
      const p = Math.min(1, (Date.now() - catchStartRef.current) / holdMs);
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

  async function toggleEquip(item: "scope" | "concealment") {
    if (!session) return;
    if (item === "scope") {
      const next = !hasScope;
      setHasScope(next);
      await postEquip(session.session_id, "scope", next).catch(() => setHasScope(!next));
    } else {
      const next = !hasConcealment;
      setHasConcealment(next);
      await postEquip(session.session_id, "concealment", next).catch(() => setHasConcealment(!next));
    }
  }

  // Real aim check, same pattern as TakedownView: reticle "lock" requires
  // in-range AND roughly centered on screen — the server independently
  // re-derives bearing from pushed heading.
  useEffect(() => {
    const id = setInterval(() => {
      if (resolvedRef.current) {
        lockStartRef.current = null;
        setLockProgress(0);
        return;
      }
      const v = viewRef.current;
      const sp = screenPosRef.current;
      const aimed =
        !!sp &&
        sp.onScreen &&
        Math.abs(sp.xPct - 50) <= RETICLE_SCREEN_TOLERANCE_PCT &&
        Math.abs(sp.yPct - 50) <= RETICLE_SCREEN_TOLERANCE_PCT;
      // Shooting is live during the defense window AND the recovery chase
      // (item_state='in_transit') — not just while contest_state='committed'.
      const engageable = v?.contest_state === "committed" || v?.item_state === "in_transit";
      if (engageable && !wasEngageableRef.current) {
        wasEngageableRef.current = true;
        playSfx("notice");
        playVoice("contact");
        setMusic("combat");
      } else if (!engageable) {
        wasEngageableRef.current = false;
      }
      const inLockRange = engageable && v?.lat !== null && aimed;

      if (!inLockRange) {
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
        <h2>The Stash</h2>
        <span className="status-pill">Scenario 5 — the AI hunts you</span>
        <p style={{ marginTop: 16 }}>Choose how you're defending it.</p>

        <div style={{ display: "flex", flexDirection: "column", gap: 10, marginTop: 12 }}>
          {(Object.keys(MODE_INFO) as ItemMode[]).map((m) => (
            <button
              key={m}
              className="primary-btn"
              onClick={() => setItemMode(m)}
              style={{
                textAlign: "left",
                opacity: itemMode && itemMode !== m ? 0.5 : 1,
                border: itemMode === m ? "2px solid #00FF6A" : undefined,
              }}
            >
              <strong>{MODE_INFO[m].title}</strong>
              <br />
              <span style={{ fontSize: "0.75rem", fontWeight: "normal" }}>{MODE_INFO[m].blurb}</span>
            </button>
          ))}
        </div>

        {itemMode && itemMode !== "carried" && (
          <p style={{ fontSize: "0.8rem", color: "#8fa3a0", marginTop: 12 }}>
            Placed at your current position{sample ? ` (${sample.lat.toFixed(5)}, ${sample.lng.toFixed(5)})` : ""}.
            {itemMode === "decoy" && " Walk away to an overwatch spot once it's live."}
          </p>
        )}

        {armError && <p className="warn-banner">{armError}</p>}
        <button
          className="primary-btn"
          style={{ marginTop: 12 }}
          disabled={!itemMode || phase === "arming"}
          onClick={handleStart}
        >
          {phase === "arming" ? "Starting..." : "DEPLOY THE STASH"}
        </button>
      </div>
    );
  }

  const hunterPos = sample ? { lat: sample.lat, lng: sample.lng, alt: sample.alt ?? 0 } : { lat: 0, lng: 0, alt: 0 };
  const rungentPos = view?.lat !== null && view?.lng !== null && view ? { lat: view.lat, lng: view.lng, alt: view.alt ?? 0 } : null;
  const distanceM = rungentPos && sample ? haversineMeters({ lat: sample.lat, lng: sample.lng }, rungentPos) : null;
  const engageable = view?.contest_state === "committed" || view?.item_state === "in_transit";
  const catchRadiusM = view?.item_state === "in_transit" ? CATCH_RADIUS_M : BODY_BLOCK_RANGE_M;

  if (resolved) {
    const outcome =
      result?.message ??
      (endReason === "timeout" ? "Session timed out." : "The encounter ended.");
    return (
      <div className="view">
        <button className="back-link" onClick={onBack}>
          &larr; back
        </button>
        <h2>{result?.ok ? "Stash secured" : "Encounter over"}</h2>
        <span className="status-pill">Scenario 5 complete</span>
        <p style={{ marginTop: 16 }}>{outcome}</p>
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

  // ---------- active ----------
  return (
    <>
      <CameraFeed onError={setCamError} />
      <CanvasBoundary>
        <ARScene
          hunter={hunterPos}
          headingDeg={effectiveHeading}
          rungent={rungentPos}
          rungentHeadingDeg={view?.heading_deg ?? 0}
          mode={(view?.mode as any) === "hide" ? "idle" : ((view?.mode as any) ?? "run")}
          locked={locked}
          down={false}
          eyeHeightM={1.6}
          pitchDeg={0}
          faceForward={!hasHeading}
          onScreenPos={(p) => {
            screenPosRef.current = p;
          }}
          onTapRungent={() => {}}
        />
      </CanvasBoundary>

      {!rungentPos && (
        <div
          style={{
            position: "fixed",
            top: "26%",
            left: "50%",
            transform: "translate(-50%, -50%)",
            zIndex: 30,
            color: "#FF2E9A",
            fontFamily: "monospace",
            fontSize: 14,
            textAlign: "center",
            textShadow: "0 0 6px #000, 0 0 6px #000",
            pointerEvents: "none",
          }}
        >
          {view?.contest_state === "aborted" ? "IT PULLED BACK — STILL OUT THERE" : "SOMETHING IS INBOUND. NO BEARING."}
        </div>
      )}

      {view?.contest_state === "committed" && (
        <div
          style={{
            position: "fixed",
            top: "10%",
            left: "50%",
            transform: "translate(-50%, 0)",
            zIndex: 30,
            color: "#FFB020",
            fontFamily: "monospace",
            fontSize: 22,
            fontWeight: 800,
            textShadow: "0 0 8px #000, 0 0 8px #000",
          }}
        >
          {Math.max(0, Math.ceil((8000 - view.contest_ms) / 1000))}s — HOLDING THE STASH
        </div>
      )}

      {/* "AM I VISIBLE" gauge — meaningful even before AR-reveal, esp. for 5C overwatch */}
      <div
        style={{
          position: "fixed",
          top: "calc(env(safe-area-inset-top, 12px) + 44px)",
          right: 16,
          zIndex: 20,
          background: "rgba(7,9,12,0.8)",
          border: `1px solid ${view?.visible ? "#FF2E9A" : "#00FF6A"}`,
          color: view?.visible ? "#FF2E9A" : "#00FF6A",
          borderRadius: 6,
          padding: "6px 10px",
          fontSize: 11,
          fontFamily: "monospace",
        }}
      >
        {view?.visible ? "VISIBLE" : "UNSEEN"}
      </div>

      <HUD
        distanceM={distanceM}
        inRange={!!engageable}
        hasGun={true}
        locked={locked}
        lockProgress={lockProgress}
        catchProgress={catchProgress}
        catchRadiusM={catchRadiusM}
        prizeAmount="bonus"
        rungentName="RUNGENT"
        down={resolved}
        result={result}
        speech={null}
        onCloseSpeech={() => {}}
        onFire={handleFire}
        onCatchStart={handleCatchStart}
        onCatchEnd={handleCatchEnd}
      />
      <DownBurst active={resolved && result?.ok === true} />

      <div
        style={{
          position: "fixed",
          left: 12,
          bottom: "calc(env(safe-area-inset-bottom, 16px) + 100px)",
          zIndex: 26,
          display: "flex",
          gap: 8,
        }}
      >
        <button
          onClick={() => toggleEquip("scope")}
          style={{
            background: hasScope ? "#00E5FF" : "rgba(7,9,12,0.7)",
            color: hasScope ? "#07090C" : "#00E5FF",
            border: "1px solid #00E5FF",
            borderRadius: 6,
            padding: "6px 10px",
            fontSize: 11,
          }}
        >
          SCOPE
        </button>
        <button
          onClick={() => toggleEquip("concealment")}
          style={{
            background: hasConcealment ? "#00FF6A" : "rgba(7,9,12,0.7)",
            color: hasConcealment ? "#07090C" : "#00FF6A",
            border: "1px solid #00FF6A",
            borderRadius: 6,
            padding: "6px 10px",
            fontSize: 11,
          }}
        >
          CONCEAL
        </button>
      </div>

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
