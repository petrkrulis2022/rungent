import { useEffect, useRef, useState } from "react";
import { useGeo } from "../geo/GeoContext";
import { useWallet } from "../lib/wallet";
import { CameraFeed } from "../ar/CameraFeed";
import { ARScene } from "../ar/ARScene";
import { CanvasBoundary } from "../ar/CanvasBoundary";
import { HUD, DownBurst, type TakedownResult } from "../ar/HUD";
import { Minimap, type MinimapMarker } from "../ar/Minimap";
import { playSfx, playVoice, setMusic } from "../ar/audio";
import { getOrCreateAnonId } from "../lib/anonId";
import {
  spawnSession,
  fetchSession,
  fetchSetupView,
  pushHunterTrack,
  postEngage,
  postClaim,
  type SpawnResponse,
  type SetupView as SetupViewData,
  type SetupItemType,
} from "../lib/scenarioClient";
import {
  haversineMeters,
  ENGAGEMENT_RADIUS_M,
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

const VIEW_POLL_MS = 1000;
const TRACK_PUSH_MS = 500;
const SESSION_POLL_MS = 3000;
const TIMER_TICK_MS = 50;

const ITEM_INFO: Record<SetupItemType, { title: string; blurb: string }> = {
  bike: { title: "BIKE", blurb: "Helps it — you charge rent if it buys in." },
  jammer: { title: "JAMMER", blurb: "Hinders it — you earn from the catch." },
};

export function TheSetupView({ onBack }: Props) {
  const { sample, permissionGranted, requestPermission, provider, geoError, hasHeading } = useGeo();
  const { address, connecting, error: walletError, connect } = useWallet();

  const [itemType, setItemType] = useState<SetupItemType | null>(null);
  const [price, setPrice] = useState("0.30");
  const [phase, setPhase] = useState<Phase>("landing");
  const [armError, setArmError] = useState<string | null>(null);
  const [session, setSession] = useState<SpawnResponse | null>(null);
  const [view, setView] = useState<SetupViewData | null>(null);
  const [camError, setCamError] = useState<string | null>(null);
  const [resolved, setResolved] = useState(false);
  const [result, setResult] = useState<TakedownResult>(null);
  const [potCredit, setPotCredit] = useState<{ txHash: string; amount: string } | null>(null);
  const [claiming, setClaiming] = useState(false);
  const [lockProgress, setLockProgress] = useState(0);
  const [catchProgress, setCatchProgress] = useState(0);
  const [screenOnTarget, setScreenOnTarget] = useState(false);

  const viewRef = useRef<SetupViewData | null>(null);
  const screenPosRef = useRef<{ xPct: number; yPct: number; onScreen: boolean } | null>(null);
  const lockStartRef = useRef<number | null>(null);
  const catchStartRef = useRef<number | null>(null);
  const resolvedRef = useRef(false);
  const sampleRef = useRef(sample);
  const wasLockedRef = useRef(false);
  const wasPurchasedRef = useRef(false);
  const wasJammerTriggeredRef = useRef(false);
  const wasCombatActiveRef = useRef(false);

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
  const priceValid = /^\d+(\.\d{1,6})?$/.test(price) && Number(price) >= 0;

  async function handleConnectWallet() {
    await connect();
  }

  async function handleStart() {
    if (!itemType || !priceValid || !address) return;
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
      const resp = await spawnSession(
        getOrCreateAnonId(),
        sample.lat,
        sample.lng,
        "the_setup",
        undefined,
        { type: itemType, price, ownerWallet: address }
      );
      setSession(resp);
      setView(null);
      setResolved(false);
      setResult(null);
      setPotCredit(null);
      lockStartRef.current = null;
      catchStartRef.current = null;
      wasLockedRef.current = false;
      wasPurchasedRef.current = false;
      wasJammerTriggeredRef.current = false;
      wasCombatActiveRef.current = false;
      setPhase("active");
      setMusic("tracking");
    } catch (e: any) {
      setArmError(e.message ?? "Could not start — try again.");
      setPhase("landing");
    }
  }

  // Position poll: genuinely live, no delay — see fetchSetupView's own doc
  // comment for why this scenario doesn't use the 120s-delayed ping feed.
  useEffect(() => {
    if (phase !== "active" || !session) return;
    let alive = true;
    const tick = async () => {
      if (!alive) return;
      const v = await fetchSetupView(session.session_id);
      if (!alive) return;
      setView(v);

      if (v?.purchased_at && !wasPurchasedRef.current) {
        wasPurchasedRef.current = true;
        playSfx("purchase");
        playVoice("confirmed");
      }
      if (v?.jammer_triggered_at && !wasJammerTriggeredRef.current) {
        wasJammerTriggeredRef.current = true;
        playSfx("warning");
      }

      // Mirrors the render-time `showCombat` check below, computed here
      // instead (inside an effect that already runs unconditionally) since
      // that derived value is declared after this component's early
      // returns and can't have its own useEffect there without breaking
      // the Rules of Hooks.
      const rungentPos = v && v.lat !== null && v.lng !== null ? { lat: v.lat, lng: v.lng } : null;
      const s = sampleRef.current;
      const liveDistanceM = rungentPos && s ? haversineMeters({ lat: s.lat, lng: s.lng }, rungentPos) : null;
      const combatActive = !!v?.jammer_triggered_at && liveDistanceM !== null && liveDistanceM <= ENGAGEMENT_RADIUS_M;
      if (combatActive && !wasCombatActiveRef.current) {
        wasCombatActiveRef.current = true;
        playSfx("notice");
        playVoice("contact");
        setMusic("combat");
      } else if (!combatActive) {
        wasCombatActiveRef.current = false;
      }
    };
    tick();
    const id = setInterval(tick, VIEW_POLL_MS);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, [phase, session]);

  // Anti-cheat + lock accounting — only load-bearing once the jammer branch
  // triggers, but pushed unconditionally like every other scenario.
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
        resolvedRef.current = true;
        setResolved(true);
        setResult({
          ok: false,
          message: s.end_reason === "timeout" ? "Session timed out." : "It reached its destination.",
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
      if (res.potCreditTxHash) setPotCredit({ txHash: res.potCreditTxHash, amount: res.potCreditAmount ?? "" });
    } finally {
      setClaiming(false);
    }
  }

  // Real aim check, same pattern as TakedownView — only meaningful once the
  // jammer has actually triggered (see `showCombat` below), but harmless to
  // run unconditionally.
  useEffect(() => {
    const id = setInterval(() => {
      if (resolvedRef.current) {
        lockStartRef.current = null;
        setLockProgress(0);
        setScreenOnTarget(false);
        return;
      }
      const v = viewRef.current;
      const sp = screenPosRef.current;
      const aimed =
        !!sp &&
        sp.onScreen &&
        Math.abs(sp.xPct - 50) <= RETICLE_SCREEN_TOLERANCE_PCT &&
        Math.abs(sp.yPct - 50) <= RETICLE_SCREEN_TOLERANCE_PCT;
      const inLockRange = !!v?.jammer_triggered_at && v.lat !== null;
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
        <h2>The Setup</h2>
        <span className="status-pill">Scenario 4 — you never chase anything</span>
        <p style={{ marginTop: 16 }}>Place one item on your street and set a price.</p>

        <div style={{ display: "flex", flexDirection: "column", gap: 10, marginTop: 12 }}>
          {(Object.keys(ITEM_INFO) as SetupItemType[]).map((t) => (
            <button
              key={t}
              className="primary-btn"
              onClick={() => setItemType(t)}
              style={{
                textAlign: "left",
                opacity: itemType && itemType !== t ? 0.5 : 1,
                border: itemType === t ? "2px solid #00FF6A" : undefined,
              }}
            >
              <strong>{ITEM_INFO[t].title}</strong>
              <br />
              <span style={{ fontSize: "0.75rem", fontWeight: "normal" }}>{ITEM_INFO[t].blurb}</span>
            </button>
          ))}
        </div>

        <div className="field" style={{ marginTop: 16 }}>
          <label>Price (testnet USDC)</label>
          <input value={price} onChange={(e) => setPrice(e.target.value)} inputMode="decimal" />
        </div>

        <div className="field">
          <label>Payout wallet</label>
          {address ? (
            <p style={{ fontSize: "0.8rem", color: "#00FF6A" }}>{address}</p>
          ) : (
            <button className="primary-btn" onClick={handleConnectWallet} disabled={connecting}>
              {connecting ? "Connecting..." : "CONNECT WALLET"}
            </button>
          )}
          {walletError && <p className="warn-banner">{walletError}</p>}
        </div>

        {itemType && sample && (
          <p style={{ fontSize: "0.8rem", color: "#8fa3a0", marginTop: 4 }}>
            Placed at your current position ({sample.lat.toFixed(5)}, {sample.lng.toFixed(5)}).
          </p>
        )}

        {armError && <p className="warn-banner">{armError}</p>}
        <button
          className="primary-btn"
          style={{ marginTop: 12 }}
          disabled={!itemType || !priceValid || !address || phase === "arming"}
          onClick={handleStart}
        >
          {phase === "arming" ? "Starting..." : "DEPLOY"}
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
        <h2>{result?.ok ? "Caught" : "Encounter over"}</h2>
        <span className="status-pill">Scenario 4 complete</span>
        <p style={{ marginTop: 16 }}>{result?.message ?? "The encounter ended."}</p>
        {view?.purchased_at && (
          <p style={{ fontSize: "0.85rem", color: "#8fa3a0" }}>It bought the bike: "{view.purchase_rationale}"</p>
        )}
        {result?.ok && !result.txHash && (
          <>
            <button className="primary-btn" style={{ marginTop: 12 }} onClick={handleClaim} disabled={claiming || connecting}>
              {claiming || connecting ? "Connecting..." : "CONNECT WALLET TO CLAIM"}
            </button>
            {walletError && <p className="warn-banner">{walletError}</p>}
          </>
        )}
        {potCredit && (
          <p style={{ fontSize: "0.85rem", color: "#00FF6A", marginTop: 8 }}>
            + ${potCredit.amount} hunter-side-pot credit for your jammer.
          </p>
        )}
        <button className="primary-btn" style={{ marginTop: 8 }} onClick={() => setPhase("landing")}>
          Play again
        </button>
      </div>
    );
  }

  // ---------- active ----------
  const hunterPos = sample ? { lat: sample.lat, lng: sample.lng, alt: sample.alt ?? 0 } : { lat: 0, lng: 0, alt: 0 };
  const rungentPos = view?.lat !== null && view?.lng !== null && view ? { lat: view.lat, lng: view.lng, alt: view.alt ?? 0 } : null;
  const distanceM = rungentPos && sample ? haversineMeters({ lat: sample.lat, lng: sample.lng }, rungentPos) : null;
  const showCombat = !!view?.jammer_triggered_at && distanceM !== null && distanceM <= ENGAGEMENT_RADIUS_M;

  if (!showCombat) {
    const itemMarker: MinimapMarker | undefined = view
      ? { lat: view.item_lat, lng: view.item_lng, color: "#FFB020", label: view.item_type }
      : undefined;
    return (
      <div className="view">
        <button className="back-link" onClick={onBack}>
          &larr; back
        </button>
        <h2>The Setup</h2>
        <span className="status-pill">watching, live</span>
        {session?.fallback_used && session.notice && <p className="warn-banner">{session.notice}</p>}

        {view ? (
          <>
            <Minimap
              route={[]}
              hunter={hunterPos}
              rungent={rungentPos}
              rangeM={session?.engagement_radius_m ?? 75}
              distanceM={distanceM}
              extraMarkers={itemMarker ? [itemMarker] : []}
            />
            {view.mode === "bike" ? (
              <p style={{ marginTop: 8, color: "#00FF6A", fontFamily: "monospace" }}>ON BIKE — pulling away fast</p>
            ) : view.purchased_at === null && view.jammer_triggered_at ? (
              <p style={{ marginTop: 8, color: "#FF2E9A", fontFamily: "monospace" }}>JAMMER HIT — it's slower now, close in</p>
            ) : (
              <p style={{ marginTop: 8, fontSize: "0.85rem", color: "#8fa3a0" }}>Approaching your street...</p>
            )}
            {view.purchase_rationale && (
              <div
                style={{
                  marginTop: 12,
                  padding: 12,
                  border: "1px solid #00FF6A",
                  borderRadius: 8,
                  background: "rgba(0,255,106,0.06)",
                }}
              >
                <p style={{ fontFamily: "monospace", fontSize: 13, margin: 0 }}>"{view.purchase_rationale}"</p>
                {view.purchased_at && (
                  <p style={{ fontFamily: "monospace", fontSize: 12, color: "#00FF6A", marginTop: 6, marginBottom: 0 }}>
                    Paid ${view.owner_payout_amount} · rake ${view.platform_rake_amount}
                    {view.purchase_tx ? ` · ${view.purchase_tx.slice(0, 10)}...` : ""}
                  </p>
                )}
              </div>
            )}
          </>
        ) : (
          <p style={{ fontSize: "0.85rem", color: "#8fa3a0" }}>Waiting for a signal...</p>
        )}
      </div>
    );
  }

  // ---------- active: jammer chase, in AR range ----------
  return (
    <>
      <CameraFeed onError={setCamError} />
      <CanvasBoundary>
        <ARScene
          hunter={hunterPos}
          headingDeg={effectiveHeading}
          rungent={rungentPos}
          rungentHeadingDeg={view?.heading_deg ?? 0}
          mode="walk"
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

      <HUD
        distanceM={distanceM}
        inRange={true}
        hasGun={true}
        locked={locked}
        lockProgress={lockProgress}
        catchProgress={catchProgress}
        catchRadiusM={CATCH_RADIUS_M}
        prizeAmount={TAKEDOWN_PAYOUT_USDC_AMOUNT}
        rungentName="RUNGENT"
        down={resolved}
        result={result}
        speech={!resolved && !screenOnTarget ? "Center it in your view to lock." : null}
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
