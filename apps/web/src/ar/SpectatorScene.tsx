import { useMemo, useRef } from "react";
import { Canvas, useFrame } from "@react-three/fiber";
import { Line } from "@react-three/drei";
import * as THREE from "three";
import { Rungent } from "./Rungent";
import { geoToScene, easeTowards } from "./anchoring";
import type { LatLng } from "@rundown/shared";

/**
 * Scenario 6 tier 3's "abstract scan mode": a third-person chase camera
 * behind the Rungent's own heading (there's no hunter compass here, unlike
 * ARScene), over a solid black background with the routed polyline rendered
 * as a glowing wireframe — no camera feed, no GPS/camera permission needed
 * anywhere in this view.
 *
 * Building footprints are NOT rendered: there is no data source for them
 * without an external tile API, which tier 3 explicitly forbids. That's
 * tier 1's job (Scenario 6, later). This renders what we actually have: the
 * routed path plus any recent hunter contact.
 */

const CAM_BEHIND_M = 4;
const CAM_HEIGHT_M = 4;
const HUNTER_FRESH_MS = 30_000;

interface Props {
  origin: LatLng;
  rungent: LatLng & { headingDeg: number; mode: "idle" | "walk" | "run" | "hide" };
  route: LatLng[];
  hunter: (LatLng & { recordedAtMs: number }) | null;
}

function Scene({ origin, rungent, route, hunter }: Props) {
  const smoothRungent = useRef<{ x: number; y: number; z: number } | null>(null);
  const smoothCam = useRef<{ x: number; y: number; z: number } | null>(null);

  const rungentScenePos = useMemo(() => geoToScene(origin, rungent, 0), [origin, rungent.lat, rungent.lng]);

  const routePoints = useMemo<[number, number, number][]>(() => {
    return route.map((p) => {
      const s = geoToScene(origin, p, 0);
      return [s.x, 0, s.z];
    });
  }, [origin, route]);

  const hunterFresh = hunter && Date.now() - hunter.recordedAtMs <= HUNTER_FRESH_MS;
  const hunterScenePos = useMemo(
    () => (hunterFresh && hunter ? geoToScene(origin, hunter, 0) : null),
    [origin, hunterFresh, hunter?.lat, hunter?.lng]
  );

  useFrame((state, dt) => {
    const target = { x: rungentScenePos.x, y: rungentScenePos.y, z: rungentScenePos.z };
    smoothRungent.current = smoothRungent.current ? easeTowards(smoothRungent.current, target, 0.15) : target;

    const theta = (rungent.headingDeg * Math.PI) / 180;
    const forwardX = Math.sin(theta);
    const forwardZ = -Math.cos(theta);
    const desiredCam = {
      x: smoothRungent.current.x - forwardX * CAM_BEHIND_M,
      y: smoothRungent.current.y + CAM_HEIGHT_M,
      z: smoothRungent.current.z - forwardZ * CAM_BEHIND_M,
    };
    smoothCam.current = smoothCam.current ? easeTowards(smoothCam.current, desiredCam, 0.08) : desiredCam;

    state.camera.position.set(smoothCam.current.x, smoothCam.current.y, smoothCam.current.z);
    state.camera.lookAt(smoothRungent.current.x, smoothRungent.current.y + 1.3, smoothRungent.current.z);
    void dt;
  });

  return (
    <>
      <ambientLight intensity={0.7} />
      {/* ground grid: cheap "digital terrain" read, no external data needed */}
      <gridHelper args={[400, 80, "#0a2a24", "#0a2a24"]} position={[0, -0.02, 0]} />

      {routePoints.length > 1 && (
        <Line points={routePoints} color="#00E5FF" lineWidth={2} transparent opacity={0.7} />
      )}
      {routePoints
        .filter((_, i) => i % 3 === 0)
        .map((p, i) => (
          <mesh key={i} position={p}>
            <sphereGeometry args={[0.35, 6, 6]} />
            <meshBasicMaterial color="#00E5FF" transparent opacity={0.5} />
          </mesh>
        ))}

      {smoothRungent.current && (
        <Rungent
          position={[smoothRungent.current.x, smoothRungent.current.y, smoothRungent.current.z]}
          headingDeg={rungent.headingDeg}
          mode={rungent.mode === "hide" ? "idle" : rungent.mode}
        />
      )}

      {hunterScenePos && (
        <mesh position={[hunterScenePos.x, 0.5, hunterScenePos.z]}>
          <octahedronGeometry args={[0.6, 0]} />
          <meshBasicMaterial color="#FF2E9A" wireframe />
        </mesh>
      )}
      {hunterScenePos && smoothRungent.current && (
        <Line
          points={[
            [smoothRungent.current.x, 0.1, smoothRungent.current.z],
            [hunterScenePos.x, 0.1, hunterScenePos.z],
          ]}
          color="#FF2E9A"
          lineWidth={1}
          dashed
          dashScale={4}
          transparent
          opacity={0.5}
        />
      )}
    </>
  );
}

export function SpectatorScene(props: Props) {
  return (
    <Canvas
      style={{ position: "fixed", inset: 0, zIndex: 1, background: "#000" }}
      gl={{ antialias: true }}
      camera={{ fov: 60, near: 0.1, far: 2000, position: [0, CAM_HEIGHT_M, CAM_BEHIND_M] }}
      onCreated={({ gl, scene }) => {
        gl.setClearColor(0x000000, 1);
        scene.fog = new THREE.Fog(0x000000, 40, 250);
      }}
    >
      <Scene {...props} />
    </Canvas>
  );
}
