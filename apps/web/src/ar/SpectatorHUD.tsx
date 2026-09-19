import { SPEED_WALK_MS, SPEED_RUN_MS } from "@rundown/shared";

/**
 * Read-only machine-vision data readout — deliberately not a fork of the
 * combat HUD.tsx (weapon/reticle/catch have no meaning here; this is a
 * spectator surface, nothing to fire or claim).
 */

interface Props {
  headingDeg: number;
  mode: "idle" | "walk" | "run" | "hide";
  distanceRemainingM: number | null;
  hunterDistanceM: number | null;
  hunterBearingDeg: number | null;
  /** Which of Scenario 6's three coverage tiers is actually rendering right now. */
  tier: 1 | 2 | 3;
  /** §7.5's own standalone narration (through_its_eyes only) — null for first_contact and while nothing's been said yet. */
  narration?: string | null;
}

function speedForMode(mode: Props["mode"]): number {
  return mode === "run" ? SPEED_RUN_MS : mode === "walk" ? SPEED_WALK_MS : 0;
}

export function SpectatorHUD({ headingDeg, mode, distanceRemainingM, hunterDistanceM, hunterBearingDeg, tier, narration }: Props) {
  const speedMs = speedForMode(mode);
  const etaS = distanceRemainingM !== null && speedMs > 0 ? distanceRemainingM / speedMs : null;

  return (
    <div
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 10,
        pointerEvents: "none",
        fontFamily: "ui-monospace, monospace",
        color: "#00E5FF",
      }}
    >
      <div
        style={{
          position: "absolute",
          top: "env(safe-area-inset-top, 12px)",
          left: 0,
          right: 0,
          display: "flex",
          justifyContent: "space-between",
          padding: "12px 16px",
        }}
      >
        <span style={{ color: "#00FF6A", fontWeight: 800, letterSpacing: "0.18em", fontSize: 13 }}>
          THROUGH ITS EYES
        </span>
        <span style={{ fontSize: 11, opacity: 0.8 }}>MACHINE VISION — TIER {tier}</span>
      </div>

      {narration && (
        <div
          style={{
            position: "absolute",
            top: "calc(env(safe-area-inset-top, 12px) + 44px)",
            left: "50%",
            transform: "translateX(-50%)",
            maxWidth: "80%",
            textAlign: "center",
            background: "rgba(7,9,12,0.85)",
            border: "1px solid #0a2a24",
            borderRadius: 8,
            padding: "6px 12px",
            fontSize: 12,
            letterSpacing: "0.03em",
          }}
        >
          {narration}
        </div>
      )}

      <div
        style={{
          position: "absolute",
          left: 12,
          bottom: 20,
          background: "rgba(7,9,12,0.85)",
          border: "1px solid #0a2a24",
          borderRadius: 8,
          padding: "10px 14px",
          fontSize: 12,
          lineHeight: 1.7,
          minWidth: 200,
        }}
      >
        <div>HDG {Math.round(headingDeg)}&deg;</div>
        <div>MODE {mode.toUpperCase()}</div>
        <div>SPD {speedMs.toFixed(1)} m/s</div>
        <div>ENERGY 100%</div>
        <div>
          DIST {distanceRemainingM !== null ? `${Math.round(distanceRemainingM)}m` : "—"}
        </div>
        <div>ETA {etaS !== null ? `${Math.round(etaS)}s` : "—"}</div>
      </div>

      {hunterDistanceM !== null && (
        <div
          style={{
            position: "absolute",
            right: 12,
            bottom: 20,
            background: "rgba(7,9,12,0.85)",
            border: "1px solid #3a0a1e",
            borderRadius: 8,
            padding: "10px 14px",
            fontSize: 12,
            lineHeight: 1.7,
            color: "#FF2E9A",
            textAlign: "right",
          }}
        >
          <div>CONTACT</div>
          <div>{Math.round(hunterDistanceM)}m</div>
          {hunterBearingDeg !== null && <div>{Math.round(hunterBearingDeg)}&deg;</div>}
        </div>
      )}
    </div>
  );
}
