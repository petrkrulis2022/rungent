import { useCallback, useEffect, useMemo, useRef } from "react";
import type { RefObject } from "react";
import { Canvas, useFrame } from "@react-three/fiber";
import * as THREE from "three";
import { TilesRenderer, TilesPlugin, TilesAttributionOverlay } from "3d-tiles-renderer/r3f";
import { GoogleCloudAuthPlugin } from "3d-tiles-renderer/plugins";
import type { TilesRenderer as TilesRendererImpl } from "3d-tiles-renderer/three";
import { Rungent } from "./Rungent";
import { computeTileGroupTransform, geoToEnu } from "./tilesGeo";
import { POV_CAMERA_BEHIND_M, POV_CAMERA_HEIGHT_M } from "@rundown/shared";
import type { LatLng } from "@rundown/shared";

/**
 * Scenario 6 tier 1: the real photorealistic POV. Camera sits close behind
 * and just above the Rungent's head, a strict over-the-shoulder chase view.
 * (Earlier this deliberately sat 3-5m up/back — aerial photogrammetry
 * degrades at pedestrian eye height — but a strictly-behind-the-back view
 * was requested after seeing it live; the CSS filter on the canvas still
 * carries the "sensor output" read even at this closer distance.)
 *
 * Coordinate handling is entirely separate from anchoring.ts's geoToScene —
 * see tilesGeo.ts's own doc comment for why.
 */

const LOAD_TIMEOUT_MS = 6000;
const EASE = 0.08;
// The lookAt/model-up fix below assumes the character's own local up axis
// (Y) maps onto this scene's world up axis (Z) — a 90° rotation about X.
const MODEL_UPRIGHT_ROTATION: [number, number, number] = [Math.PI / 2, 0, 0];
// Ground clamping: cast straight down into the already-loaded tile meshes
// from well above anything real, deep enough to reach through any hill.
const GROUND_RAYCAST_START_UP_M = 1000;
const GROUND_RAYCAST_DEPTH_M = 2000;
// Drone view: a slowly orbiting camera over the same loaded tile geometry
// — a toggle, not a separate scene, so it's free (no extra API calls or
// tile budget beyond what tier 1 already spent to load this area). Close
// and low enough that Rungent actually reads as a walking figure in frame
// rather than an imperceptible speck — a mapping-survey height (40m+)
// looks like a drone shot but loses the subject entirely.
const DRONE_HEIGHT_M = 18;
const DRONE_RADIUS_M = 14;
const DRONE_ORBIT_PERIOD_S = 24;

interface RigProps {
  anchor: LatLng;
  rungent: LatLng & { headingDeg: number; mode: "idle" | "walk" | "run" | "hide" };
  tilesRef: RefObject<TilesRendererImpl | null>;
  droneView: boolean;
}

function Rig({ anchor, rungent, tilesRef, droneView }: RigProps) {
  const smoothCam = useRef<[number, number, number] | null>(null);
  const rungentGroupRef = useRef<THREE.Group>(null);
  const groundUpRef = useRef(0);
  const raycaster = useMemo(() => new THREE.Raycaster(), []);
  const rayOrigin = useMemo(() => new THREE.Vector3(), []);
  const rayDown = useMemo(() => new THREE.Vector3(0, 0, -1), []);

  const rungentEnu = useMemo(() => geoToEnu(anchor, rungent, 0), [anchor, rungent.lat, rungent.lng]);

  useFrame(({ camera, clock }) => {
    // The tiles are real, surveyed geometry — their heights don't line up
    // with any single fixed "ground = anchor height" assumption (San
    // Francisco alone has tens of metres of real elevation change within a
    // few blocks, on top of the ellipsoid-vs-geoid offset baked into any
    // fixed height guess). Reading the actual loaded tile surface directly
    // under the character, every frame, is what actually keeps the feet on
    // the street regardless of hills or datum mismatches — this is what
    // fixed the character appearing to walk across rooftops.
    const tiles = tilesRef.current;
    if (tiles) {
      rayOrigin.set(rungentEnu[0], rungentEnu[1], GROUND_RAYCAST_START_UP_M);
      raycaster.far = GROUND_RAYCAST_START_UP_M + GROUND_RAYCAST_DEPTH_M;
      raycaster.set(rayOrigin, rayDown);
      const hits = raycaster.intersectObject(tiles.group, true);
      if (hits.length > 0) {
        groundUpRef.current = hits[0].point.z;
      }
    }
    const groundUp = groundUpRef.current;

    if (rungentGroupRef.current) {
      rungentGroupRef.current.position.set(rungentEnu[0], rungentEnu[1], groundUp);
    }

    let target: [number, number, number];
    if (droneView) {
      const angle = (clock.elapsedTime / DRONE_ORBIT_PERIOD_S) * Math.PI * 2;
      target = [
        rungentEnu[0] + Math.cos(angle) * DRONE_RADIUS_M,
        rungentEnu[1] + Math.sin(angle) * DRONE_RADIUS_M,
        groundUp + DRONE_HEIGHT_M,
      ];
    } else {
      const theta = (rungent.headingDeg * Math.PI) / 180;
      const forwardEast = Math.sin(theta);
      const forwardNorth = Math.cos(theta);
      target = [
        rungentEnu[0] - forwardEast * POV_CAMERA_BEHIND_M,
        rungentEnu[1] - forwardNorth * POV_CAMERA_BEHIND_M,
        groundUp + POV_CAMERA_HEIGHT_M,
      ];
    }
    smoothCam.current = smoothCam.current
      ? [
          smoothCam.current[0] + (target[0] - smoothCam.current[0]) * EASE,
          smoothCam.current[1] + (target[1] - smoothCam.current[1]) * EASE,
          smoothCam.current[2] + (target[2] - smoothCam.current[2]) * EASE,
        ]
      : target;
    camera.up.set(0, 0, 1); // this scene's ENU frame is z-up, unlike tier 3's y-up local frame
    camera.position.set(smoothCam.current[0], smoothCam.current[1], smoothCam.current[2]);
    camera.lookAt(rungentEnu[0], rungentEnu[1], groundUp + 1.5);
  });

  // Rungent.tsx is shared with tier 3's y-up local scene, where its own
  // local "up" (head at local Y, feet at local Y=0) already matches the
  // scene's up axis directly. This scene is z-up ENU instead (see the file
  // comment above and tilesGeo.ts), so without a corrective rotation the
  // model's "up" pointed along true-north — it stood sideways, which read
  // as "upside down" or "in the wrong place" as its heading rotated it
  // through different compass directions. The outer group's position is
  // set imperatively in useFrame above (ground height changes every frame
  // as the raycast refines/the character moves, so a static position prop
  // can't carry it); the inner group carries only the axis correction, so
  // Rungent's own heading rotation (about its local Y, "up" once
  // corrected) still spins it around true vertical rather than some tilted
  // axis.
  return (
    <group ref={rungentGroupRef}>
      <group rotation={MODEL_UPRIGHT_ROTATION}>
        <Rungent position={[0, 0, 0]} headingDeg={rungent.headingDeg} mode={rungent.mode === "hide" ? "idle" : rungent.mode} />
      </group>
    </group>
  );
}

interface Props {
  apiKey: string;
  /** Fixed at first mount — the tile group's transform is computed once, not recomputed as the Rungent moves. */
  anchor: LatLng;
  rungent: LatLng & { headingDeg: number; mode: "idle" | "walk" | "run" | "hide" };
  onLoadResult: (ok: boolean) => void;
  /** A high, slowly orbiting camera instead of the close chase-cam — same loaded tiles, no extra cost. */
  droneView?: boolean;
}

export function TilesPovScene({ apiKey, anchor, rungent, onLoadResult, droneView = false }: Props) {
  const groupTransform = useMemo(() => computeTileGroupTransform(anchor), [anchor.lat, anchor.lng]);

  // TilesPovScene re-renders roughly once a second (rungent's position
  // polls that often), and the r3f TilesPlugin below only shallow-compares
  // its `args` array by reference (see 3d-tiles-renderer's useObjectDep) —
  // a fresh `[{ apiToken }]` array/object literal on every render reads as
  // "changed" every time even though apiKey never does, so without this
  // memo the plugin was being torn down and recreated on every render,
  // wiping its accumulated auth/session state before a single tileset
  // fetch could ever complete.
  const authArgs = useMemo(() => [{ apiToken: apiKey }], [apiKey]);

  const settledRef = useRef(false);
  const timeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const tilesInstanceRef = useRef<TilesRendererImpl | null>(null);

  const settle = useCallback(
    (ok: boolean) => {
      if (settledRef.current) return;
      settledRef.current = true;
      if (timeoutRef.current) clearTimeout(timeoutRef.current);
      onLoadResult(ok);
    },
    [onLoadResult]
  );

  useEffect(() => {
    timeoutRef.current = setTimeout(() => settle(false), LOAD_TIMEOUT_MS);
    return () => {
      if (timeoutRef.current) clearTimeout(timeoutRef.current);
    };
  }, [settle]);

  // The r3f `group` prop is typed against the full TilesGroup class rather
  // than a partial-props bag (even though the JS implementation spreads it
  // as props onto a <primitive>), so the position/quaternion re-anchoring
  // is applied imperatively via the ref instead — a standard, correctly-
  // typed three.js Object3D mutation.
  const handleTilesRef = useCallback(
    (tiles: TilesRendererImpl | null) => {
      tilesInstanceRef.current = tiles;
      if (!tiles) return;
      tiles.group.position.set(...groupTransform.position);
      tiles.group.quaternion.set(...groupTransform.quaternion);
    },
    [groupTransform]
  );

  return (
    <Canvas
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 1,
        background: "#000",
        filter: "grayscale(0.6) contrast(1.35) sepia(0.15) hue-rotate(140deg)",
      }}
      gl={{ antialias: true }}
      camera={{ fov: 60, near: 0.1, far: 5000 }}
      onCreated={({ gl, scene }) => {
        gl.setClearColor(0x000000, 1);
        scene.fog = new THREE.Fog(0x000000, 60, 400);
      }}
    >
      <ambientLight intensity={0.9} />
      <directionalLight position={[100, 200, 50]} intensity={0.6} />
      <TilesRenderer
        ref={handleTilesRef}
        onLoadTileset={() => settle(true)}
        onLoadError={() => settle(false)}
      >
        {/* args is an array of constructor arguments (spread), matching this
            library's own ConstructorParameters typing — a bare options
            object type-checks in the README's JS examples but not here.
            Must be the memoized authArgs, not an inline literal — see the
            comment above on why. */}
        <TilesPlugin plugin={GoogleCloudAuthPlugin} args={authArgs} />
        <TilesAttributionOverlay />
      </TilesRenderer>
      <Rig anchor={anchor} rungent={rungent} tilesRef={tilesInstanceRef} droneView={droneView} />
    </Canvas>
  );
}
