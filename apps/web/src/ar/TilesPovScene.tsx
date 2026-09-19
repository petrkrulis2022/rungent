import { useCallback, useEffect, useMemo, useRef } from "react";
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
 * Scenario 6 tier 1: the real photorealistic POV. Per §7.1, the aesthetic is
 * deliberately machine-vision, not a Google Earth flythrough — aerial
 * photogrammetry degrades badly at pedestrian eye height, so rather than
 * fighting that, a CSS filter on the canvas turns the melted geometry into
 * something that reads as intentional sensor output. Camera sits 3-5m above
 * and behind the Rungent's head, in the band where the tiles still hold up.
 *
 * Coordinate handling is entirely separate from anchoring.ts's geoToScene —
 * see tilesGeo.ts's own doc comment for why.
 */

const LOAD_TIMEOUT_MS = 6000;
const EASE = 0.08;

interface RigProps {
  anchor: LatLng;
  rungent: LatLng & { headingDeg: number; mode: "idle" | "walk" | "run" | "hide" };
}

function Rig({ anchor, rungent }: RigProps) {
  const smoothCam = useRef<[number, number, number] | null>(null);

  const rungentEnu = useMemo(() => geoToEnu(anchor, rungent, 0), [anchor, rungent.lat, rungent.lng]);

  useFrame(({ camera }) => {
    const theta = (rungent.headingDeg * Math.PI) / 180;
    const forwardEast = Math.sin(theta);
    const forwardNorth = Math.cos(theta);
    const target: [number, number, number] = [
      rungentEnu[0] - forwardEast * POV_CAMERA_BEHIND_M,
      rungentEnu[1] - forwardNorth * POV_CAMERA_BEHIND_M,
      rungentEnu[2] + POV_CAMERA_HEIGHT_M,
    ];
    smoothCam.current = smoothCam.current
      ? [
          smoothCam.current[0] + (target[0] - smoothCam.current[0]) * EASE,
          smoothCam.current[1] + (target[1] - smoothCam.current[1]) * EASE,
          smoothCam.current[2] + (target[2] - smoothCam.current[2]) * EASE,
        ]
      : target;
    camera.up.set(0, 0, 1); // this scene's ENU frame is z-up, unlike tier 3's y-up local frame
    camera.position.set(smoothCam.current[0], smoothCam.current[1], smoothCam.current[2]);
    camera.lookAt(rungentEnu[0], rungentEnu[1], rungentEnu[2] + 1.3);
  });

  return <Rungent position={rungentEnu} headingDeg={rungent.headingDeg} mode={rungent.mode === "hide" ? "idle" : rungent.mode} />;
}

interface Props {
  apiKey: string;
  /** Fixed at first mount — the tile group's transform is computed once, not recomputed as the Rungent moves. */
  anchor: LatLng;
  rungent: LatLng & { headingDeg: number; mode: "idle" | "walk" | "run" | "hide" };
  onLoadResult: (ok: boolean) => void;
}

export function TilesPovScene({ apiKey, anchor, rungent, onLoadResult }: Props) {
  const groupTransform = useMemo(() => computeTileGroupTransform(anchor), [anchor.lat, anchor.lng]);

  const settledRef = useRef(false);
  const timeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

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
            object type-checks in the README's JS examples but not here. */}
        <TilesPlugin plugin={GoogleCloudAuthPlugin} args={[{ apiToken: apiKey }]} />
        <TilesAttributionOverlay />
      </TilesRenderer>
      <Rig anchor={anchor} rungent={rungent} />
    </Canvas>
  );
}
