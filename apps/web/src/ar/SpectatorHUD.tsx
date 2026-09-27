import { SPEED_WALK_MS, SPEED_RUN_MS } from "@rundown/shared";

/**
 * Read-only machine-vision data readout — deliberately not a fork of the
 * combat HUD.tsx (weapon/reticle/catch have no meaning here; this is a
 * spectator surface, nothing to fire or claim).
 *
 * The visor frame and loadout row below are cosmetic — there is no
 * inventory system in this scenario. They exist to sell "you are looking
 * through its own optics," not to represent real game state; the loadout
 * list is a fixed display, not live data.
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
  lat: number;
  lng: number;
}

const LOADOUT = ["TRACKER", "COMMS", "BLADE", "SIDEARM"];

function speedForMode(mode: Props["mode"]): number {
  return mode === "run" ? SPEED_RUN_MS : mode === "walk" ? SPEED_WALK_MS : 0;
}

export function SpectatorHUD({
  headingDeg,
  mode,
  distanceRemainingM,
  hunterDistanceM,
  hunterBearingDeg,
  tier,
  narration,
  lat,
  lng,
}: Props) {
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
      {/* Visor frame — pure decoration, sells "seen through its own optics." */}
      <div
        style={{
          position: "absolute",
          inset: 0,
          zIndex: 1,
          background:
            "radial-gradient(ellipse at center, transparent 55%, rgba(0,10,8,0.55) 100%)",
        }}
      />
      <div
        style={{
          position: "absolute",
          inset: 10,
          zIndex: 1,
          border: "1px solid rgba(0,255,106,0.25)",
          borderRadius: 26,
        }}
      />

      <div
        style={{
          position: "absolute",
          top: "env(safe-area-inset-top, 12px)",
          left: 0,
          right: 0,
          zIndex: 2,
          display: "flex",
          justifyContent: "space-between",
          padding: "12px 16px",
        }}
      >
        <span style={{ color: "#00FF6A", fontWeight: 800, letterSpacing: "0.18em", fontSize: 13 }}>
          THROUGH ITS EYES
        </span>
        <div style={{ textAlign: "right", fontSize: 11, lineHeight: 1.5 }}>
          <div style={{ opacity: 0.8 }}>MACHINE VISION — TIER {tier}</div>
          <div>
            GPS {lat.toFixed(5)}, {lng.toFixed(5)}
          </div>
        </div>
      </div>

      {/* Loadout — fixed flavor display, not live inventory state. */}
      <div
        style={{
          position: "absolute",
          left: "50%",
          bottom: 96,
          transform: "translateX(-50%)",
          zIndex: 2,
          display: "flex",
          gap: 8,
        }}
      >
        {LOADOUT.map((item) => (
          <span
            key={item}
            style={{
              background: "rgba(7,9,12,0.85)",
              border: "1px solid #0a2a24",
              borderRadius: 6,
              padding: "4px 8px",
              fontSize: 10,
              letterSpacing: "0.06em",
              opacity: 0.85,
            }}
          >
            {item}
          </span>
        ))}
      </div>

      {narration && (
        <div
          style={{
            position: "absolute",
            top: "calc(env(safe-area-inset-top, 12px) + 44px)",
            left: "50%",
            transform: "translateX(-50%)",
            zIndex: 2,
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
          zIndex: 2,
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
            zIndex: 2,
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
