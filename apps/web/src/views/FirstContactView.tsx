import { useEffect, useRef, useState } from "react";
import { useGeo } from "../geo/GeoContext";
import { CameraFeed } from "../ar/CameraFeed";
import { ARScene } from "../ar/ARScene";
import { CanvasBoundary } from "../ar/CanvasBoundary";
import { Minimap } from "../ar/Minimap";
import { hapticPulse, playHeartbeat } from "../ar/feedback";
import { playSfx, playVoice, setMusic } from "../ar/audio";
import { getOrCreateAnonId } from "../lib/anonId";
import {
  spawnSession,
  fetchSession,
  fetchLiveRungent,
  fetchLatestPing,
  pushHunterTrack,
  type SpawnResponse,
  type RungentView,
  type RungentPing,
} from "../lib/scenarioClient";
import { haversineMeters } from "@rundown/shared";

interface Props {
  onBack: () => void;
  onLaunchTakedown?: () => void;
}

type Phase = "landing" | "arming" | "active" | "ended";

const RUNGENT_POLL_MS = 1000;
const TRACK_PUSH_MS = 1500;
const BREADCRUMB_POLL_MS = 5000;

export function FirstContactView({ onBack, onLaunchTakedown }: Props) {
  const { sample, permissionGranted, requestPermission, provider, geoError, hasHeading } = useGeo();

  const [phase, setPhase] = useState<Phase>("landing");
  const [armError, setArmError] = useState<string | null>(null);
  const [session, setSession] = useState<SpawnResponse | null>(null);
  const [sessionEndReason, setSessionEndReason] = useState<string | null>(null);
  const [rungent, setRungent] = useState<RungentView | null>(null);
  const [ping, setPing] = useState<RungentPing | null>(null);
  const [camError, setCamError] = useState<string | null>(null);
  const [raiseCameraPrompt, setRaiseCameraPrompt] = useState(false);
  const [linkCopied, setLinkCopied] = useState(false);

  const wasInRangeRef = useRef(false);

  // Covers every exit path (each "back" button, or the view unmounting when
  // App.tsx swaps to a different scenario) in one place, rather than
  // wrapping every onBack call site individually.
  useEffect(() => () => setMusic(null), []);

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
      const resp = await spawnSession(getOrCreateAnonId(), sample.lat, sample.lng, "first_contact");
      setSession(resp);
      setSessionEndReason(null);
      setRungent(null);
      setPing(null);
      wasInRangeRef.current = false;
      setPhase("active");
      setMusic("tracking");
    } catch (e: any) {
      setArmError(e.message ?? "Could not start — try again.");
      setPhase("landing");
    }
  }

  // Rungent position poll: unconditional, every tick — branches on in_range,
  // and this is also what fires the engagement-radius crossing cue, since
  // the RPC gives no distance at all once out of range.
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
        hapticPulse();
        playHeartbeat();
        playSfx("notice");
        playVoice("contact");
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

  // Anti-cheat baseline: continuous track, written even though nothing reads
  // it back until Scenario 2.
  useEffect(() => {
    if (phase !== "active" || !session || !sample) return;
    let alive = true;
    const push = () => {
      if (!alive || !sample) return;
      pushHunterTrack(session.session_id, sample.lat, sample.lng, sample.accuracyM ?? null);
    };
    push();
    const id = setInterval(push, TRACK_PUSH_MS);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, [phase, session, sample?.lat, sample?.lng]);

  // Breadcrumb + session lifecycle poll: slow, since the ping is deliberately
  // stale and session state rarely changes.
  useEffect(() => {
    if (phase !== "active" || !session) return;
    let alive = true;
    const tick = async () => {
      if (!alive) return;
      const [latestPing, latestSession] = await Promise.all([
        fetchLatestPing(session.session_id),
        fetchSession(session.session_id).catch(() => null),
      ]);
      if (!alive) return;
      if (latestPing) setPing(latestPing);
      if (latestSession?.state === "ended") {
        setSessionEndReason(latestSession.end_reason ?? null);
        setPhase("ended");
      }
    };
    tick();
    const id = setInterval(tick, BREADCRUMB_POLL_MS);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, [phase, session]);

  // ---------- landing ----------
  if (phase === "landing" || phase === "arming") {
    return (
      <div className="view">
        <button className="back-link" onClick={onBack}>
          &larr; back
        </button>
        <h2>First Contact</h2>
        <span className="status-pill">Scenario 1 — 90 seconds, no wallet, no pins</span>
        <p style={{ marginTop: 16 }}>Something is moving nearby.</p>
        <p style={{ fontSize: "0.8rem", color: "#8fa3a0" }}>
          One tap starts the hunt from wherever you're standing right now.
        </p>
        {armError && <p className="warn-banner">{armError}</p>}
        <button className="primary-btn" style={{ marginTop: 12 }} onClick={handleStart} disabled={phase === "arming"}>
          {phase === "arming" ? "Starting..." : "START"}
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
        <h2>Contact lost</h2>
        <span className="status-pill">Scenario 1 complete</span>
        <p style={{ marginTop: 16 }}>
          {sessionEndReason === "timeout"
            ? "The session timed out."
            : "It slipped out of range and the encounter ended."}
        </p>
        <button className="primary-btn" style={{ marginTop: 12 }} onClick={() => setPhase("landing")}>
          Play again
        </button>
        {onLaunchTakedown && (
          <button className="primary-btn" style={{ marginTop: 8 }} onClick={onLaunchTakedown}>
            Scenario 2: Takedown &rarr;
          </button>
        )}
      </div>
    );
  }

  // ---------- active: pre-engagement breadcrumb ----------
  const hunterPos = sample ? { lat: sample.lat, lng: sample.lng, alt: sample.alt ?? 0 } : { lat: 0, lng: 0, alt: 0 };

  if (!rungent?.in_range) {
    const breadcrumbDistanceM = ping ? haversineMeters(hunterPos, ping) : null;
    return (
      <div className="view">
        <button className="back-link" onClick={onBack}>
          &larr; back
        </button>
        <h2>First Contact</h2>
        <span className="status-pill">tracking</span>
        <p style={{ marginTop: 16 }}>Something is moving nearby.</p>
        {session?.fallback_used && session.notice && <p className="warn-banner">{session.notice}</p>}
        {ping ? (
          <>
            <Minimap
              route={[]}
              hunter={hunterPos}
              rungent={{ lat: ping.lat, lng: ping.lng }}
              rangeM={session?.engagement_radius_m ?? 75}
              distanceM={breadcrumbDistanceM}
            />
            <p style={{ fontSize: "0.85rem", marginTop: 8 }}>
              Last seen ~{breadcrumbDistanceM != null ? Math.round(breadcrumbDistanceM) : "?"}m away
            </p>
          </>
        ) : (
          <p style={{ fontSize: "0.85rem", color: "#8fa3a0" }}>Picking up a signal...</p>
        )}
      </div>
    );
  }

  // ---------- active: in AR range ----------
  const rungentPos =
    rungent.lat !== null && rungent.lng !== null ? { lat: rungent.lat, lng: rungent.lng, alt: rungent.alt ?? 0 } : null;
  const effectiveHeading = hasHeading ? (sample?.headingDeg ?? 0) : 0;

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
          locked={false}
          down={false}
          eyeHeightM={1.6}
          pitchDeg={0}
          faceForward={!hasHeading}
          onTapRungent={() => {}}
        />
      </CanvasBoundary>

      <div
        style={{
          position: "fixed",
          left: 12,
          bottom: 20,
          zIndex: 26,
          background: "rgba(7,9,12,0.9)",
          border: "1px solid #1e2b28",
          borderRadius: 8,
          padding: "8px 12px",
          color: "#00FF6A",
          fontFamily: "monospace",
          fontSize: 13,
        }}
      >
        {rungent.distance_m != null ? `${Math.round(rungent.distance_m)}m` : "in range"}
      </div>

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
            textShadow: "0 0 6px #000, 0 0 6px #000",
            pointerEvents: "none",
          }}
        >
          RAISE CAMERA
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

      {session && (
        <button
          onClick={() => {
            const url = new URL(window.location.origin);
            url.searchParams.set("scenario", "through_its_eyes");
            url.searchParams.set("spectate", session.session_id);
            navigator.clipboard?.writeText(url.toString());
            setLinkCopied(true);
            setTimeout(() => setLinkCopied(false), 2000);
          }}
          style={{
            position: "fixed",
            top: "calc(env(safe-area-inset-top, 12px) + 44px)",
            right: 16,
            zIndex: 20,
            background: "rgba(7,9,12,0.7)",
            border: "1px solid #2a3138",
            color: "#00E5FF",
            borderRadius: 6,
            padding: "6px 10px",
            fontSize: 11,
          }}
        >
          {linkCopied ? "LINK COPIED" : "COPY SPECTATOR LINK"}
        </button>
      )}
    </>
  );
}
