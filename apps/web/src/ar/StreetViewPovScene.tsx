import { useEffect, useRef } from "react";
import { Canvas } from "@react-three/fiber";
import type { LatLng } from "@rundown/shared";
import { useGoogleMaps } from "../lib/useGoogleMaps";
import { Rungent } from "./Rungent";

/**
 * Scenario 6 tier 2: Google's own interactive Street View panorama widget,
 * driven programmatically from the Rungent's live position/heading instead
 * of a person clicking nav arrows.
 *
 * This replaced an earlier build that stitched together Street View Static
 * API stills, hard-cutting between them (§7.3's literal "cutting between
 * points as it moves"). That read as a broken surveillance feed rather than
 * a figure walking down a street once actually watched live.
 *
 * Real panoramas are fixed photographed points roughly 10-15m apart — there
 * is no real imagery to interpolate between two of them, so "walking" is
 * inherently a series of discrete steps, not continuous motion. What this
 * component controls, after a first live pass showed the naive version
 * reading as "freeze, then instant snap, repeat":
 *   1. The lookup for wherever the Rungent currently is starts the moment a
 *      new server position arrives (every tick), regardless of whether the
 *      previous step has finished pacing out — so the data is already in
 *      hand well before a step needs it, instead of fetching only once it's
 *      time to move.
 *   2. The actual visual step (setPano) is paced to a minimum interval
 *      rather than firing the instant the lookup resolves, so it reads as a
 *      deliberate stride rather than a network-speed-dependent stutter.
 *   3. A slow, continuous zoom drift plays while holding between steps, to
 *      stand in for the walking motion real panorama interpolation can't
 *      provide — reset the instant a real step lands.
 *
 * A pure first-person feed (no visible body) read as "not actually seeing
 * the Rungent" once watched live, so a transparent chase-cam overlay
 * (AvatarOverlay below) renders the same holographic figure used
 * everywhere else in the game on top of the real photography — the same
 * "hologram over a real feed" visual language Scenarios 1/2/5 already use
 * for ground-level AR, just over a photo instead of a camera feed. It's a
 * fixed local rig, not placed in real 3D space (Street View gives no depth
 * data to place it correctly against), so it's closer to a companion-cam
 * cutout than true occlusion-aware compositing — good enough to read as
 * "watching it walk," not meant to survive close scrutiny of real parallax.
 */

interface Props {
  rungent: LatLng & { headingDeg: number; mode: "idle" | "walk" | "run" | "hide" };
}

// Street View photos have no depth data to size the overlay against, so
// there's no "correct" scale that matches every location's own apparent
// perspective — this is a single fixed compromise, tuned down from the
// figure's real 1.8m height once live testing showed it reading as too
// large relative to real doorways/cars across most locations tried.
const AVATAR_SCALE = 0.55;

function AvatarOverlay({ mode }: { mode: "idle" | "walk" | "run" | "hide" }) {
  return (
    <Canvas
      style={{ position: "absolute", inset: 0 }}
      gl={{ alpha: true }}
      camera={{ fov: 45, position: [0, 2.0, 2.6] }}
      onCreated={({ camera, gl }) => {
        camera.lookAt(0, 1.0, 0);
        gl.setClearColor(0x000000, 0);
      }}
    >
      <ambientLight intensity={0.9} />
      <directionalLight position={[2, 4, 3]} intensity={0.6} />
      <group scale={AVATAR_SCALE}>
        <Rungent position={[0, 0, 0]} headingDeg={0} mode={mode === "hide" ? "idle" : mode} />
      </group>
    </Canvas>
  );
}

const NEAREST_PANO_RADIUS_M = 50;
// How long each stride holds before the next real panorama switch is
// allowed to fire, even if the lookup for it already resolved earlier.
// Tune to change the walking pace — higher = slower, more deliberate steps.
const MIN_STEP_INTERVAL_MS = 4000;
// Subtle continuous zoom-in while holding between steps, standing in for
// forward motion. Resets to 1 the instant a step actually lands.
const DRIFT_MAX_SCALE = 1.045;
// The step transition itself — deliberately slow (~1.8s total) rather than
// a quick dip. Real panorama spacing (~10-15m) means the hold beforehand
// can't be shortened without either speeding up the walk or lying about
// distance, but the transition's own pace is fully in our control, and a
// fast dip here is what read as "stand still, then instantly teleport"
// even with a long, well-disguised hold before it.
const STEP_DIP_OUT_MS = 700;
const STEP_DIP_IN_DELAY_MS = 150;
const STEP_DIP_IN_MS = 1100;

export function StreetViewPovScene({ rungent }: Props) {
  const { loaded, error } = useGoogleMaps();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const panoramaRef = useRef<any>(null);
  const serviceRef = useRef<any>(null);
  const lookupPendingRef = useRef(false);
  const pendingTargetRef = useRef<{ pano: string; headingDeg: number } | null>(null);
  const lastStepAtRef = useRef(0);
  const stepTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const fadeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const driftStartRef = useRef(0);

  function executeStep() {
    const target = pendingTargetRef.current;
    const pano = panoramaRef.current;
    const el = containerRef.current;
    if (!target || !pano) return;
    if (pano.getPano() === target.pano) return;

    if (el) {
      if (fadeTimerRef.current) clearTimeout(fadeTimerRef.current);
      el.style.transition = `opacity ${STEP_DIP_OUT_MS}ms ease-out`;
      el.style.opacity = "0.35";
    }
    pano.setPano(target.pano);
    pano.setPov({ heading: target.headingDeg, pitch: 0 });
    lastStepAtRef.current = performance.now();
    driftStartRef.current = performance.now();
    if (el) {
      fadeTimerRef.current = setTimeout(() => {
        el.style.transition = `opacity ${STEP_DIP_IN_MS}ms ease-in`;
        el.style.opacity = "1";
      }, STEP_DIP_IN_DELAY_MS);
    }
  }

  function scheduleStep() {
    if (stepTimerRef.current) return; // already scheduled
    const elapsed = performance.now() - lastStepAtRef.current;
    const delay = Math.max(0, MIN_STEP_INTERVAL_MS - elapsed);
    stepTimerRef.current = setTimeout(() => {
      stepTimerRef.current = null;
      executeStep();
    }, delay);
  }

  // Mount the panorama widget once, after the script has loaded.
  useEffect(() => {
    if (!loaded || !containerRef.current || panoramaRef.current) return;
    const g = (window as any).google;
    panoramaRef.current = new g.maps.StreetViewPanorama(containerRef.current, {
      pov: { heading: rungent.headingDeg, pitch: 0 },
      zoom: 0,
      disableDefaultUI: true,
      linksControl: false,
      panControl: false,
      zoomControl: false,
      addressControl: false,
      fullscreenControl: false,
      motionTracking: false,
      motionTrackingControl: false,
      clickToGo: false,
      scrollwheel: false,
      disableDoubleClickZoom: true,
      showRoadLabels: false,
    });
    serviceRef.current = new g.maps.StreetViewService();
    driftStartRef.current = performance.now();
  }, [loaded]);

  // Continuous slow zoom drift between steps — a CSS transform on our own
  // wrapper, imperatively driven every frame (the same ref-mutation pattern
  // ARScene/TilesPovScene use for useFrame, just on the DOM instead of
  // three.js). Never fights the paced step above: transform is untransi-
  // tioned here, only opacity gets a CSS transition, during the step dip.
  useEffect(() => {
    if (!loaded) return;
    let raf: number;
    const tick = () => {
      const el = containerRef.current;
      if (el) {
        const elapsed = performance.now() - driftStartRef.current;
        const t = Math.min(1, elapsed / MIN_STEP_INTERVAL_MS);
        el.style.transform = `scale(${1 + (DRIFT_MAX_SCALE - 1) * t})`;
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [loaded]);

  // Look up the nearest panorama on every server position tick, independent
  // of the step pacing above — this is what makes the data ready before a
  // paced step actually needs it.
  useEffect(() => {
    if (!loaded || !panoramaRef.current || !serviceRef.current || lookupPendingRef.current) return;
    lookupPendingRef.current = true;
    serviceRef.current.getPanorama(
      { location: { lat: rungent.lat, lng: rungent.lng }, radius: NEAREST_PANO_RADIUS_M },
      (data: any, status: string) => {
        lookupPendingRef.current = false;
        if (status !== "OK" || !data?.location?.pano) {
          console.warn("[pov] no street view panorama near this position", status);
          return;
        }
        pendingTargetRef.current = { pano: data.location.pano, headingDeg: rungent.headingDeg };
        scheduleStep();
      }
    );
  }, [loaded, rungent.lat, rungent.lng]);

  // Heading can change between steps too (turning in place) — keep the
  // view facing the right way without waiting on the next step.
  useEffect(() => {
    if (panoramaRef.current) panoramaRef.current.setPov({ heading: rungent.headingDeg, pitch: 0 });
  }, [rungent.headingDeg]);

  // Clear any in-flight timers on unmount (tier switching away, session
  // ending) so a stale callback never touches a detached container.
  useEffect(() => {
    return () => {
      if (stepTimerRef.current) clearTimeout(stepTimerRef.current);
      if (fadeTimerRef.current) clearTimeout(fadeTimerRef.current);
    };
  }, []);

  return (
    <div style={{ position: "fixed", inset: 0, zIndex: 1, background: "#000", overflow: "hidden" }}>
      <div
        ref={containerRef}
        style={{
          position: "absolute",
          inset: 0,
          filter: "grayscale(1) contrast(1.4) brightness(0.85) sepia(0.2) hue-rotate(150deg)",
        }}
      />
      <AvatarOverlay mode={rungent.mode} />
      {error && (
        <div
          style={{
            position: "absolute",
            inset: 0,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            color: "#8fa3a0",
            fontFamily: "monospace",
            fontSize: 12,
            textAlign: "center",
            padding: 24,
          }}
        >
          {error}
        </div>
      )}
      <div
        style={{
          position: "absolute",
          bottom: 6,
          right: 10,
          fontSize: 10,
          color: "rgba(255,255,255,0.6)",
          fontFamily: "monospace",
          zIndex: 2,
        }}
      >
        © Google — Street View
      </div>
    </div>
  );
}
