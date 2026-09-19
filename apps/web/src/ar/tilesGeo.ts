import { Matrix4, Quaternion, Vector3 } from "three";
import { WGS84_ELLIPSOID } from "3d-tiles-renderer/three";
import type { LatLng } from "@rundown/shared";

/**
 * Coordinate handling for both consumers of Google's Photorealistic 3D
 * Tiles in this app: Scenario 6 tier 1's own POV scene, and the §7.2a AR
 * occluder retrofit — deliberately separate from anchoring.ts's geoToScene
 * (used everywhere else). The tiles live in Earth-centered (ECEF) space,
 * with pedestrian-relevant geometry sitting ~6.378e6m from the origin — far
 * enough that float32 GPU precision visibly degrades nearby geometry. The
 * standard fix (same one Cesium/3d-tiles apps use) is re-expressing the
 * whole tileset in an anchor point's own small, meter-scale local frame, not
 * trying to render at planetary scale. The two consumers need two different
 * local axis conventions (see each function's own doc comment), so this
 * file exports one transform per convention rather than one with a runtime
 * "which axes" argument — getting an axis convention wrong silently
 * produces a plausible-looking but wrong transform, so each one is a
 * separate, separately-tested function rather than a shared parameter that
 * could be passed backwards.
 */

export interface TileGroupTransform {
  position: [number, number, number];
  quaternion: [number, number, number, number];
}

/**
 * The tileset root's own position/quaternion once re-anchored: passed as
 * `<TilesRenderer group={{ position, quaternion }}>`, this re-expresses the
 * whole tileset in `anchor`'s local East-North-Up frame (x=east, y=north,
 * z=up) — everything placed via geoToEnu below then lines up with real tile
 * geometry using small, camera-adjacent coordinates.
 */
export function computeTileGroupTransform(anchor: LatLng): TileGroupTransform {
  // WGS84_ELLIPSOID's methods take lat/lon in RADIANS, unlike this app's own
  // LatLng convention (degrees, matching GPS/Google APIs) used everywhere else.
  const latRad = (anchor.lat * Math.PI) / 180;
  const lngRad = (anchor.lng * Math.PI) / 180;

  const enuToEcef = new Matrix4();
  WGS84_ELLIPSOID.getEastNorthUpFrame(latRad, lngRad, 0, enuToEcef);
  const ecefToEnu = enuToEcef.clone().invert();

  const position = new Vector3();
  const quaternion = new Quaternion();
  const scale = new Vector3();
  ecefToEnu.decompose(position, quaternion, scale);

  return {
    position: [position.x, position.y, position.z],
    quaternion: [quaternion.x, quaternion.y, quaternion.z, quaternion.w],
  };
}

/**
 * `target`'s position in `anchor`'s local East-North-Up frame, in meters —
 * the same small-area equirectangular approximation geoToScene already uses
 * elsewhere in this app, just z-up (Cesium/ENU convention) rather than
 * geoToScene's y-up, to match computeTileGroupTransform's frame above.
 */
export function geoToEnu(anchor: LatLng, target: LatLng, upM = 0): [number, number, number] {
  const latRad = (anchor.lat * Math.PI) / 180;
  const east = (target.lng - anchor.lng) * Math.cos(latRad) * 111320;
  const north = (target.lat - anchor.lat) * 110540;
  return [east, north, upM];
}

/**
 * The §7.2a AR occluder's own tileset root transform — same idea as
 * computeTileGroupTransform, but composed directly in anchoring.ts's own
 * local frame (+x=east, +y=up, +z=south, i.e. north is -z) instead of the
 * Cesium/ENU convention above, so the occluder mesh lines up exactly with
 * where ARScene.tsx already places the Rungent via geoToScene — no separate
 * remap step, and no risk of the two conventions silently drifting apart.
 * Built from the same getEastNorthUpAxes primitive computeTileGroupTransform
 * uses, just composing a different basis ordering (east, up, -north) rather
 * than relying on getEastNorthUpFrame's fixed (east, north, up) ordering.
 */
export function computeOccluderGroupTransform(anchor: LatLng): TileGroupTransform {
  const latRad = (anchor.lat * Math.PI) / 180;
  const lngRad = (anchor.lng * Math.PI) / 180;

  const vecEast = new Vector3();
  const vecNorth = new Vector3();
  const vecUp = new Vector3();
  const pos = new Vector3();
  WGS84_ELLIPSOID.getEastNorthUpAxes(latRad, lngRad, vecEast, vecNorth, vecUp, pos);

  const localToEcef = new Matrix4().makeBasis(vecEast, vecUp, vecNorth.clone().negate()).setPosition(pos);
  const ecefToLocal = localToEcef.clone().invert();

  const position = new Vector3();
  const quaternion = new Quaternion();
  const scale = new Vector3();
  ecefToLocal.decompose(position, quaternion, scale);

  return {
    position: [position.x, position.y, position.z],
    quaternion: [quaternion.x, quaternion.y, quaternion.z, quaternion.w],
  };
}
