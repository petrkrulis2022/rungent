import { describe, it, expect } from "vitest";
import { Matrix4, Quaternion, Vector3 } from "three";
import { WGS84_ELLIPSOID } from "3d-tiles-renderer/three";
import { computeTileGroupTransform, computeOccluderGroupTransform, geoToEnu } from "../src/ar/tilesGeo";
import { geoToScene } from "../src/ar/anchoring";

const ANCHOR = { lat: 50.6404, lng: 13.8245 }; // Teplice, CZ

// WGS84_ELLIPSOID's own methods take lat/lon in radians, unlike this app's
// LatLng convention (degrees) used everywhere else, including geoToEnu.
function toEcef(point: { lat: number; lng: number }, heightM: number): Vector3 {
  const target = new Vector3();
  WGS84_ELLIPSOID.getCartographicToPosition((point.lat * Math.PI) / 180, (point.lng * Math.PI) / 180, heightM, target);
  return target;
}

describe("geoToEnu", () => {
  it("is the origin at the anchor itself, with the given up offset", () => {
    const [x, y, z] = geoToEnu(ANCHOR, ANCHOR, 5);
    expect(x).toBeCloseTo(0, 6);
    expect(y).toBeCloseTo(0, 6);
    expect(z).toBe(5);
  });

  it("places north at +y and east at +x, at roughly the right distance", () => {
    const north = { lat: ANCHOR.lat + 0.001, lng: ANCHOR.lng }; // ~110.5m north
    const [nx, ny] = geoToEnu(ANCHOR, north);
    expect(nx).toBeCloseTo(0, 1);
    expect(ny).toBeGreaterThan(100);
    expect(ny).toBeLessThan(120);

    const east = { lat: ANCHOR.lat, lng: ANCHOR.lng + 0.001 }; // ~70m east at this latitude
    const [ex, ey] = geoToEnu(ANCHOR, east);
    expect(ex).toBeGreaterThan(60);
    expect(ey).toBeCloseTo(0, 1);
  });
});

describe("computeTileGroupTransform", () => {
  // The transform is applied to `tiles.group`, whose CHILDREN (real tile
  // geometry) are authored in raw ECEF coordinates — so the property that
  // actually matters for correct rendering is: does transforming a raw ECEF
  // point through the group's transform land at the same three.js world
  // coordinates as geoToEnu gives directly for the camera/Rungent (which are
  // NOT children of the group, and so are positioned via geoToEnu alone)?

  function applyGroupTransform(ecefPoint: Vector3): Vector3 {
    const transform = computeTileGroupTransform(ANCHOR);
    const groupMatrix = new Matrix4().compose(
      new Vector3(...transform.position),
      new Quaternion(...transform.quaternion),
      new Vector3(1, 1, 1)
    );
    return ecefPoint.clone().applyMatrix4(groupMatrix);
  }

  it("round-trips: a raw ECEF point transformed by the group lands where geoToEnu places the same point directly", () => {
    const target = { lat: ANCHOR.lat + 0.0005, lng: ANCHOR.lng + 0.0003 }; // ~55m away
    const heightM = 10;

    const worldPos = applyGroupTransform(toEcef(target, heightM));

    const expected = new Vector3(...geoToEnu(ANCHOR, target, heightM));

    // geoToEnu is a flat equirectangular approximation; WGS84_ELLIPSOID uses
    // the true ellipsoid. Over ~55m the two should agree to well under a
    // meter — a large divergence here would mean the anchor transform itself
    // is wrong (a flipped axis, an un-inverted matrix), not just approximation noise.
    expect(worldPos.distanceTo(expected)).toBeLessThan(1);
  });

  it("places the anchor's own ECEF position at the local origin", () => {
    const worldPos = applyGroupTransform(toEcef(ANCHOR, 0));
    expect(worldPos.distanceTo(new Vector3(0, 0, 0))).toBeLessThan(0.01);
  });
});

describe("computeOccluderGroupTransform", () => {
  // Cross-checked against anchoring.ts's own geoToScene — the function
  // ARScene.tsx already uses to place the Rungent — rather than re-deriving
  // it. This is the test that would have caught a wrong axis sign
  // immediately, the same way tilesGeo's own radians bug was caught above.

  function applyOccluderTransform(ecefPoint: Vector3): Vector3 {
    const transform = computeOccluderGroupTransform(ANCHOR);
    const groupMatrix = new Matrix4().compose(
      new Vector3(...transform.position),
      new Quaternion(...transform.quaternion),
      new Vector3(1, 1, 1)
    );
    return ecefPoint.clone().applyMatrix4(groupMatrix);
  }

  it("round-trips: a raw ECEF point lands where geoToScene places the same point directly", () => {
    const target = { lat: ANCHOR.lat + 0.0005, lng: ANCHOR.lng + 0.0003 }; // ~55m away

    const worldPos = applyOccluderTransform(toEcef(target, 0));
    const s = geoToScene(ANCHOR, target, 0);

    expect(worldPos.distanceTo(new Vector3(s.x, s.y, s.z))).toBeLessThan(1);
  });

  it("places the anchor's own ECEF position at the local origin", () => {
    const worldPos = applyOccluderTransform(toEcef(ANCHOR, 0));
    expect(worldPos.distanceTo(new Vector3(0, 0, 0))).toBeLessThan(0.01);
  });

  it("places north at -z (south is +z), matching anchoring.ts's own axis convention", () => {
    const north = { lat: ANCHOR.lat + 0.001, lng: ANCHOR.lng }; // ~110.5m north
    const worldPos = applyOccluderTransform(toEcef(north, 0));
    expect(worldPos.z).toBeLessThan(-100);
    expect(Math.abs(worldPos.x)).toBeLessThan(2);
  });
});
