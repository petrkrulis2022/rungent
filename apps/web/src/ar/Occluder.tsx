import { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { TilesRenderer, TilesPlugin } from "3d-tiles-renderer/r3f";
import { GoogleCloudAuthPlugin } from "3d-tiles-renderer/plugins";
import type { TilesRenderer as TilesRendererImpl } from "3d-tiles-renderer/three";
import { CanvasBoundary } from "./CanvasBoundary";
import { computeOccluderGroupTransform } from "./tilesGeo";
import { isTier1BuildConfigured, isTier1Eligible } from "../lib/povCoverage";
import { fetchTileBudget, consumeTileBudget } from "../lib/scenarioClient";
import type { LatLng } from "@rundown/shared";

/**
 * §7.2a: an invisible depth-only occluder built from the same Photorealistic
 * 3D Tiles Scenario 6 tier 1 uses, rendered as a child of ARScene.tsx's
 * existing Canvas (not a second one). Because that Canvas already clears to
 * full transparency and sits over CameraFeed.tsx's plain <video> DOM layer,
 * this needs no video-texture compositing at all: wherever this mesh wins
 * the depth test against the Rungent, the Canvas simply paints nothing
 * there, and the real camera image — always visible underneath — shows
 * through on its own. The only requirement is render order: colorWrite
 * false + transparent false keeps every patched material in the OPAQUE
 * queue, which Three.js always draws before Rungent.tsx's transparent
 * hologram material, so the depth write lands before the Rungent's draw
 * call, not after.
 *
 * Additive by construction: renders nothing at all whenever tier 1 isn't
 * eligible (same check SpectatorView.tsx uses), and a load failure is
 * swallowed by a silent CanvasBoundary rather than surfacing an error over
 * the AR view it's quietly decorating.
 */

const MAPS_API_KEY = (import.meta.env.VITE_GOOGLE_MAPS_API_KEY as string | undefined) ?? "";

function patchMeshMaterialsForOcclusion(root: THREE.Object3D) {
  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh) return;
    const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    for (const m of materials) {
      m.transparent = false;
      m.colorWrite = false;
      m.depthWrite = true;
    }
  });
}

interface TilesInnerProps {
  hunter: LatLng;
}

function OccluderTiles({ hunter }: TilesInnerProps) {
  // A useState setter (not a useRef-backed callback) so this component
  // re-renders once the library hands back the real instance — that's what
  // makes the effect below correctly fire the FIRST transform application
  // (a plain ref mutation wouldn't retrigger anything, and the instance
  // isn't available synchronously on this component's own first render —
  // see 3d-tiles-renderer's own TilesRenderer.jsx: `tiles` starts null and
  // is only set via its own internal effect).
  const [tiles, setTiles] = useState<TilesRendererImpl | null>(null);
  const consumedRef = useRef(false);

  // ARScene has no fixed anchor (unlike tier 1's POV scene) — the hunter IS
  // the local origin, recomputed every position update — so the occluder's
  // group transform is re-applied on every hunter move, not just once.
  useEffect(() => {
    if (!tiles) return;
    const t = computeOccluderGroupTransform(hunter);
    tiles.group.position.set(...t.position);
    tiles.group.quaternion.set(...t.quaternion);
  }, [tiles, hunter.lat, hunter.lng]);

  return (
    <TilesRenderer
      ref={setTiles}
      onLoadModel={(e: any) => patchMeshMaterialsForOcclusion(e.scene)}
      onLoadTileset={() => {
        if (!consumedRef.current) {
          consumedRef.current = true;
          consumeTileBudget();
        }
      }}
    >
      <TilesPlugin plugin={GoogleCloudAuthPlugin} args={[{ apiToken: MAPS_API_KEY }]} />
    </TilesRenderer>
  );
}

export function Occluder({ hunter }: { hunter: LatLng }) {
  const [eligible, setEligible] = useState(false);

  useEffect(() => {
    let alive = true;
    if (!isTier1BuildConfigured()) return;
    void fetchTileBudget().then((status) => {
      if (!alive) return;
      setEligible(
        isTier1Eligible({ tier1Configured: true, tier1Enabled: status.tier1Enabled, quotaRemaining: status.remainingToday > 0 })
      );
    });
    return () => {
      alive = false;
    };
  }, []);

  if (!eligible) return null;

  return (
    <CanvasBoundary silent>
      <OccluderTiles hunter={hunter} />
    </CanvasBoundary>
  );
}
