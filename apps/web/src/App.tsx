import { lazy, Suspense, useEffect, useState } from "react";
import { GeoProviderRoot } from "./geo/GeoContext";
import { MockGeoPanel } from "./geo/MockGeoPanel";
import { DeployerView } from "./views/DeployerView";
import { HunterView } from "./views/HunterView";
import { ScenariosHubView } from "./views/ScenariosHubView";
import { FirstContactView } from "./views/FirstContactView";
import { TakedownView } from "./views/TakedownView";
import { SpectatorView } from "./views/SpectatorView";
import { StashView } from "./views/StashView";
import { BurnView } from "./views/BurnView";
import { TheSetupView } from "./views/TheSetupView";
import "./app.css";

const TravellerView = lazy(() => import("./traveller/TravellerView"));

type Role = "select" | "deployer" | "hunter" | "scenarios";

export default function App() {
  const [role, setRole] = useState<Role>("select");
  const [legId, setLegId] = useState<string | null>(null);
  const [scenario, setScenario] = useState<string | null>(null);

  // Deep-link support: the shareable hunt link is /?role=hunter&leg=<uuid>.
  // The zero-config scenario system's shareable link is /?scenario=<id> —
  // no role-select needed, true one-tap.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const r = params.get("role");
    const leg = params.get("leg");
    const sc = params.get("scenario");
    if (leg) setLegId(leg);
    if (sc) setScenario(sc);
    if (r === "hunter") setRole("hunter");
    if (r === "deployer") setRole("deployer");
    if (r === "scenarios" || sc) setRole("scenarios");
  }, []);

  return (
    <GeoProviderRoot>
      <div className="app-shell">
        {role === "select" && (
          <div className="role-select">
            <h1>RUNDOWN</h1>
            <p className="tagline">Hunt the Rungent.</p>
            <div className="role-buttons">
              <button onClick={() => setRole("deployer")}>Deployer (Wallet A)</button>
              <button onClick={() => setRole("hunter")}>Hunter (Wallet B)</button>
              <button onClick={() => setRole("scenarios")}>Scenarios (new)</button>
            </div>
            <p className="hint">
              Deploy on one wallet, hunt on another. Open the hunt link in a second browser
              profile or on a phone to run the full two-wallet demo.
            </p>
          </div>
        )}
        {role === "deployer" && <DeployerView onBack={() => setRole("select")} />}
        {role === "hunter" && <HunterView onBack={() => setRole("select")} legId={legId} />}
        {role === "scenarios" &&
          (scenario === "first_contact" ? (
            <FirstContactView onBack={() => setScenario(null)} onLaunchTakedown={() => setScenario("takedown")} />
          ) : scenario === "takedown" ? (
            <TakedownView onBack={() => setScenario(null)} />
          ) : scenario === "through_its_eyes" ? (
            <SpectatorView onBack={() => setScenario(null)} />
          ) : scenario === "the_stash" ? (
            <StashView onBack={() => setScenario(null)} />
          ) : scenario === "burn" ? (
            <BurnView onBack={() => setScenario(null)} />
          ) : scenario === "the_setup" ? (
            <TheSetupView onBack={() => setScenario(null)} />
          ) : scenario === "traveller" ? (
            <Suspense fallback={null}>
              <TravellerView onBack={() => setScenario(null)} />
            </Suspense>
          ) : (
            <ScenariosHubView onSelect={setScenario} onBack={() => setRole("select")} />
          ))}
        {role !== "hunter" && scenario !== "traveller" && <MockGeoPanel />}
      </div>
    </GeoProviderRoot>
  );
}
