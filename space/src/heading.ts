// True-north heading, which the AR placement depends on completely — get this
// wrong and the figure is confidently positioned in the wrong direction.
//
// Native and web need entirely different sources:
//   native -> expo-location's watchHeadingAsync
//   web    -> DeviceOrientation events, which on iOS Safari additionally
//             require an explicit permission request from inside a user
//             gesture, and expose true north only via webkitCompassHeading.
//
// The web branch mirrors apps/web/src/geo/DeviceGeoProvider.ts, which is
// already proven on real phones.

import { Platform } from "react-native";
import * as Location from "expo-location";
import { smoothHeading } from "./anchoring";

type HeadingListener = (deg: number) => void;

/** Must be called from a user gesture on iOS Safari, or the events never fire. */
export async function requestHeadingPermission(): Promise<boolean> {
  if (Platform.OS !== "web") return true;
  const DOE = (globalThis as any).DeviceOrientationEvent;
  if (DOE && typeof DOE.requestPermission === "function") {
    try {
      return (await DOE.requestPermission()) === "granted";
    } catch {
      return false;
    }
  }
  return true; // Android browsers don't gate it
}

export function subscribeHeading(onHeading: HeadingListener): () => void {
  let smoothed: number | null = null;
  const push = (raw: number) => {
    smoothed = smoothHeading(smoothed, raw);
    onHeading(smoothed);
  };

  if (Platform.OS !== "web") {
    let sub: Location.LocationSubscription | null = null;
    Location.watchHeadingAsync((h) => {
      // trueHeading is -1 until the magnetometer has a fix; magHeading works
      // in the meantime.
      push(h.trueHeading >= 0 ? h.trueHeading : h.magHeading);
    }).then((s) => (sub = s));
    return () => sub?.remove();
  }

  const handler = (e: any) => {
    // iOS exposes a real compass bearing. Android's absolute alpha counts
    // anticlockwise, hence 360 - alpha. A non-absolute reading is measured
    // from wherever the device happened to start and is useless as a bearing,
    // so it's ignored rather than trusted.
    const webkit = e.webkitCompassHeading;
    if (typeof webkit === "number" && !Number.isNaN(webkit)) return push(webkit);
    if (e.absolute && typeof e.alpha === "number") return push((360 - e.alpha) % 360);
  };

  window.addEventListener("deviceorientationabsolute", handler, true);
  window.addEventListener("deviceorientation", handler, true);
  return () => {
    window.removeEventListener("deviceorientationabsolute", handler, true);
    window.removeEventListener("deviceorientation", handler, true);
  };
}
