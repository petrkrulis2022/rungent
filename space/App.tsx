import React, { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, Platform, Pressable, StyleSheet, Text, View } from "react-native";
import { StatusBar } from "expo-status-bar";
import * as Location from "expo-location";
import { ViroARSceneNavigator } from "@reactvision/react-viro";
import { RungentScene } from "./src/RungentScene";
import { fetchLiveRungent, spawnSession, type RungentView, type SpawnResponse } from "./src/api";
import { requestHeadingPermission, subscribeHeading } from "./src/heading";
import { missingConfig } from "./src/config";

// On web the renderer is a WebAssembly build whose three sidecar files are
// served from public/wasm/. Metro can't hand back hashed asset URLs for
// arbitrary binaries, so the package's own docs point at assetBaseUrl here.
const webRendererOptions = { assetBaseUrl: "/wasm/", slamBaseUrl: "/slam/" };

// Web AR needs a SECOND wasm module — tinyvio, the visual-inertial tracker
// that actually produces the 6-DoF pose. It resolves its own location in the
// order: explicit slamBaseUrl -> this global -> new URL("../slam/",
// import.meta.url). That last fallback is relative to the bundle, which under
// Metro points at a path nothing serves, so the base has to be stated. The
// global is set as well as the option because the tracker is loaded by the AR
// session rather than the renderer, and only the renderer options are
// guaranteed to reach it.
if (typeof globalThis !== "undefined") {
  (globalThis as any).VIRO_SLAM_ASSET_BASE = "/slam/";
}

const POLL_MS = 1000;

type Phase = "idle" | "starting" | "active" | "error";

function uuid(): string {
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === "x" ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

export default function App() {
  const [phase, setPhase] = useState<Phase>("idle");
  const [error, setError] = useState<string | null>(null);
  const [session, setSession] = useState<SpawnResponse | null>(null);
  const [hunter, setHunter] = useState<{ lat: number; lng: number; alt: number | null } | null>(null);
  const [rungent, setRungent] = useState<RungentView | null>(null);
  const [heading, setHeading] = useState(0);
  const [diag, setDiag] = useState("starting…");

  const hunterRef = useRef(hunter);
  useEffect(() => {
    hunterRef.current = hunter;
  }, [hunter]);

  const start = useCallback(async () => {
    setError(null);
    const missing = missingConfig();
    if (missing.length) {
      setError(`Missing env: ${missing.join(", ")}. Copy .env.example to .env and rebuild.`);
      setPhase("error");
      return;
    }
    setPhase("starting");
    try {
      // Both of these must happen inside this gesture — iOS Safari only grants
      // DeviceOrientation from a real user interaction.
      await requestHeadingPermission();
      const perm = await Location.requestForegroundPermissionsAsync();
      if (perm.status !== "granted") throw new Error("Location permission refused.");

      const pos = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.High });
      const me = {
        lat: pos.coords.latitude,
        lng: pos.coords.longitude,
        alt: pos.coords.altitude,
      };
      setHunter(me);

      const resp = await spawnSession(uuid(), me.lat, me.lng);
      setSession(resp);
      setPhase("active");
    } catch (e: any) {
      setError(e?.message ?? "Could not start.");
      setPhase("error");
    }
  }, []);

  // Live GPS + compass once the session is running.
  useEffect(() => {
    if (phase !== "active") return;
    let posSub: Location.LocationSubscription | null = null;

    Location.watchPositionAsync(
      { accuracy: Location.Accuracy.BestForNavigation, distanceInterval: 1, timeInterval: 1000 },
      (p) => setHunter({ lat: p.coords.latitude, lng: p.coords.longitude, alt: p.coords.altitude })
    ).then((s) => (posSub = s));

    const unsubHeading = subscribeHeading(setHeading);

    return () => {
      posSub?.remove();
      unsubHeading();
    };
  }, [phase]);

  // Position poll — range-gated server-side, so out of range returns nulls.
  useEffect(() => {
    if (phase !== "active" || !session) return;
    let alive = true;
    const tick = async () => {
      const me = hunterRef.current;
      if (!alive) return;
      if (!me) {
        setDiag("no GPS fix yet");
        return;
      }
      try {
        const view = await fetchLiveRungent(session.session_id, me.lat, me.lng);
        if (!alive) return;
        setRungent(view);
        setDiag(
          view
            ? `d=${view.distance_m?.toFixed(0) ?? "null"} rng=${view.in_range} pos=${view.lat !== null}`
            : "rpc returned no row"
        );
      } catch (e: any) {
        if (alive) setDiag(`ERR ${String(e?.message ?? e).slice(0, 70)}`);
      }
    };
    tick();
    const id = setInterval(tick, POLL_MS);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, [phase, session]);

  if (phase === "active") {
    const d = rungent?.distance_m;
    return (
      <View style={styles.fill}>
        <ViroARSceneNavigator
          autofocus
          initialScene={{ scene: RungentScene as any }}
          viroAppProps={{ hunter, rungent, headingDeg: heading }}
          style={styles.fill}
          {...(Platform.OS === "web" ? ({ webRendererOptions } as any) : {})}
        />
        <View style={styles.hud} pointerEvents="none">
          <Text style={styles.hudText}>
            {rungent?.in_range && rungent.lat !== null
              ? `CONTACT · ${d != null ? Math.round(d) : "?"}m · ${rungent.mode ?? ""}`
              : d != null
                ? `TRACKING · ${Math.round(d)}m — keep walking`
                : "SEARCHING…"}
          </Text>
          <Text style={styles.hudSub}>
            hdg {Math.round(heading)}° · {session?.fallback_used ? "simplified path" : "street-routed"}
          </Text>
          <Text style={styles.hudDiag}>
            {diag}
            {"\n"}me {hunter ? `${hunter.lat.toFixed(5)},${hunter.lng.toFixed(5)} alt ${hunter.alt?.toFixed(0) ?? "-"}` : "none"}
            {"\n"}sid {session?.session_id.slice(0, 8) ?? "-"}
          </Text>
        </View>
        <StatusBar style="light" />
      </View>
    );
  }

  return (
    <View style={styles.center}>
      <Text style={styles.title}>RUNDOWN</Text>
      <Text style={styles.sub}>
        An agent is walking a real street near you, routed and ground-anchored server-side. Walk until
        you see it.
      </Text>
      {phase === "starting" && <ActivityIndicator color="#19E6C8" style={{ marginTop: 20 }} />}
      {error && <Text style={styles.err}>{error}</Text>}
      <Pressable style={styles.btn} onPress={start} disabled={phase === "starting"}>
        <Text style={styles.btnText}>{phase === "starting" ? "STARTING…" : "START"}</Text>
      </Pressable>
      <StatusBar style="light" />
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  center: {
    flex: 1,
    backgroundColor: "#07090C",
    alignItems: "center",
    justifyContent: "center",
    padding: 28,
  },
  title: { color: "#19E6C8", fontSize: 34, fontWeight: "800", letterSpacing: 4 },
  sub: { color: "#8fa3a0", fontSize: 14, textAlign: "center", marginTop: 14, lineHeight: 20 },
  err: { color: "#FF2E9A", fontSize: 13, textAlign: "center", marginTop: 18 },
  btn: {
    marginTop: 28,
    borderWidth: 1,
    borderColor: "#19E6C8",
    paddingVertical: 14,
    paddingHorizontal: 44,
    borderRadius: 8,
  },
  btnText: { color: "#19E6C8", fontSize: 16, fontWeight: "700", letterSpacing: 2 },
  hud: { position: "absolute", top: 56, left: 20, right: 20 },
  hudText: {
    color: "#19E6C8",
    fontSize: 16,
    fontWeight: "700",
    textShadowColor: "#000",
    textShadowRadius: 6,
  },
  hudSub: { color: "#8fa3a0", fontSize: 12, marginTop: 4, textShadowColor: "#000", textShadowRadius: 6 },
  hudDiag: {
    color: "#FFB020",
    fontSize: 11,
    marginTop: 6,
    fontFamily: "monospace",
    textShadowColor: "#000",
    textShadowRadius: 6,
  },
});
