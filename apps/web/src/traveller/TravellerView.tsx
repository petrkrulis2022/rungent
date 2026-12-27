/**
 * Watching him travel: from behind, out of his own eyes, from the side or from
 * above, in the drawn city or in Google's photographs, with his thoughts beside it.
 */
import { useEffect, useRef, useState, type ReactNode } from "react";
import { ActPanel } from "./ActPanel";
import { Composer } from "./Composer";
import { Icon } from "./icons";
import { Live, useLive } from "./live";
import { Diary, Mind, PhoneCard, Remembers, Sees, Trip } from "./panels";
import { Stage, type Skin, type View } from "./stage/Stage";
import { VEHICLE_CREDITS } from "./stage/vehicles";
import { TripForm } from "./TripForm";
import { canSpeak, hush, speak } from "./voice";
import "./traveller.css";

const VIEWS: Array<{ id: View; label: string; icon: string }> = [
  { id: "behind", label: "Behind him", icon: "behind" },
  { id: "eyes", label: "His eyes", icon: "eyes" },
  { id: "side", label: "Beside him", icon: "side" },
  { id: "drone", label: "From above", icon: "drone" },
];
type Tab = "trip" | "mind" | "act" | "sees" | "memory" | "diary";
const TABS: Array<{ id: Tab; label: string }> = [
  { id: "trip", label: "Trip" },
  { id: "mind", label: "Mind" },
  { id: "act", label: "Do" },
  { id: "sees", label: "Sees" },
  { id: "memory", label: "Memory" },
  { id: "diary", label: "Diary" },
];
const HAS_GOOGLE = !!import.meta.env.VITE_GOOGLE_MAPS_API_KEY;

const remembered = (key: string) => {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
};
const remember = (key: string, v: string) => {
  try {
    localStorage.setItem(key, v);
  } catch {
    // private window: fine
  }
};

function useWide() {
  const [wide, setWide] = useState(() => matchMedia("(min-width: 1000px)").matches);
  useEffect(() => {
    const m = matchMedia("(min-width: 1000px)");
    const f = () => setWide(m.matches);
    m.addEventListener("change", f);
    return () => m.removeEventListener("change", f);
  }, []);
  return wide;
}

export default function TravellerView({ onBack }: { onBack: () => void }) {
  const host = useRef<HTMLDivElement>(null);
  const corner = useRef<HTMLButtonElement>(null);
  const stage = useRef<Stage | null>(null);
  const [live] = useState(() => new Live());
  const wide = useWide();
  const [view, setView] = useState<View>("behind");
  const [skin, setSkin] = useState<Skin>(() => (HAS_GOOGLE && remembered("tr-skin") !== "town" ? "google" : "town"));
  const [shown, setShown] = useState<{ now: Skin; busy: boolean }>({ now: "town", busy: false });
  const [load, setLoad] = useState<{ what: string; done: number } | null>({ what: "Connecting", done: 0 });
  const [notice, setNotice] = useState<string | null>(null);
  const [silent, setSilent] = useState(false);
  const [route, setRoute] = useState(true);
  const [voice, setVoice] = useState(false);
  const [clean, setClean] = useState(false);
  const [tab, setTab] = useState<Tab | null>(() => (matchMedia("(min-width: 1000px)").matches ? "act" : null));
  const [phoneCard, setPhoneCard] = useState(false);
  const sceneId = useLive((s) => s.hello?.scene ?? null);
  const callId = useLive((s) => s.call?.id ?? null);

  useEffect(() => {
    const s = new Stage(host.current!, live, {
      progress: (what, done) => setLoad(done >= 1 ? null : { what, done }),
      skin: (now, busy, why) => {
        setShown({ now, busy });
        if (why) {
          setNotice(`${why} Showing the drawn city instead.`);
          setSkin("town");
        }
      },
    });
    stage.current = s;
    s.inset = corner.current;
    if (import.meta.env.DEV) (window as unknown as { traveller: object }).traveller = { stage: s, live, useLive };
    useLive.setState({ hello: null, connected: false });
    live.open();
    const late = setTimeout(() => setSilent(!useLive.getState().hello), 3500);
    return () => {
      clearTimeout(late);
      live.close();
      s.dispose();
      hush();
      stage.current = null;
    };
  }, [live]);

  // Another part of the world, another street to build.
  useEffect(() => {
    if (!sceneId) return;
    setSilent(false);
    let gone = false;
    stage.current?.load().catch((e) => !gone && setLoad({ what: e instanceof Error ? e.message : "The map did not load.", done: -1 }));
    return () => {
      gone = true;
    };
  }, [sceneId]);

  useEffect(() => {
    if (stage.current) stage.current.view = view;
  }, [view]);
  useEffect(() => {
    void stage.current?.setSkin(skin);
  }, [skin]);
  useEffect(() => {
    if (stage.current) stage.current.showPlan = route;
  }, [route]);
  useEffect(() => {
    if (!voice) return hush();
    return live.onEvent((e) => e.type === "say" && speak(e.text));
  }, [live, voice]);
  useEffect(() => {
    if (callId) setPhoneCard(true);
  }, [callId]);
  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(null), 9000);
    return () => clearTimeout(t);
  }, [notice]);
  useEffect(() => {
    const f = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest("input, textarea") || e.metaKey || e.ctrlKey || e.altKey) return;
      const v = VIEWS[Number(e.key) - 1];
      if (v) setView(v.id);
      else if (e.key === "h") setClean((c) => !c);
    };
    addEventListener("keydown", f);
    return () => removeEventListener("keydown", f);
  }, []);

  const ready = !load;
  const other = view === "eyes" ? "behind" : "eyes";
  const body = (t: Tab): ReactNode => {
    switch (t) {
      case "trip":
        return <TripCard live={live} />;
      case "mind":
        return <Mind />;
      case "act":
        return <ActPanel live={live} />;
      case "sees":
        return <Sees />;
      case "memory":
        return <Remembers live={live} />;
      case "diary":
        return <Diary />;
    }
  };
  const tabs = wide ? TABS.slice(2) : TABS;

  return (
    <div className="tr" data-clean={clean || undefined} data-skin={shown.now} data-ready={ready || undefined}>
      <div className="tr-stage" ref={host} />

      <div className="tr-top">
        <button className="tr-plain tr-back" onClick={onBack} aria-label="Back to the scenarios">
          <Icon name="back" />
        </button>
        <Status />
        <div className="tr-seg" role="group" aria-label="Camera">
          {VIEWS.map((v) => (
            <button key={v.id} aria-pressed={view === v.id} onClick={() => setView(v.id)} title={v.label}>
              <Icon name={v.icon} size={18} />
              <span>{v.label}</span>
            </button>
          ))}
        </div>
        <div className="tr-tools">
          {HAS_GOOGLE && (
            <button
              className="tr-plain"
              aria-pressed={skin === "google"}
              title={skin === "google" ? "Show the drawn city" : "Show Google's photographs"}
              onClick={() => {
                const to = skin === "google" ? "town" : "google";
                remember("tr-skin", to);
                setSkin(to);
              }}
            >
              <Icon name={skin === "google" ? "photo" : "town"} />
            </button>
          )}
          <button className="tr-plain" aria-pressed={route} title={route ? "Hide his route" : "Show his route"} onClick={() => setRoute(!route)}>
            <Icon name="route" />
          </button>
          {canSpeak() && (
            <button className="tr-plain" aria-pressed={voice} title={voice ? "Mute him" : "Hear him speak"} onClick={() => setVoice(!voice)}>
              <Icon name={voice ? "sound" : "mute"} />
            </button>
          )}
          <button className="tr-plain" aria-pressed={!clean} title={clean ? "Show the panels" : "Hide the panels (H)"} onClick={() => setClean(!clean)}>
            <Icon name="panels" />
          </button>
        </div>
      </div>

      {wide && (
        <div className="tr-left">
          <section className="tr-card">
            <h2>Trip</h2>
            {body("trip")}
          </section>
          <section className="tr-card">
            <h2>What he is thinking</h2>
            {body("mind")}
          </section>
        </div>
      )}

      <div className="tr-right">
        <div className="tr-tabs" role="tablist">
          {tabs.map((t) => (
            <button key={t.id} role="tab" aria-selected={tab === t.id} onClick={() => setTab(tab === t.id ? null : t.id)}>
              {t.label}
            </button>
          ))}
        </div>
        {tab && tabs.some((t) => t.id === tab) && (
          <section className="tr-card tr-panel" role="tabpanel" key={tab}>
            {body(tab)}
          </section>
        )}
      </div>

      <button className="tr-corner" ref={corner} onClick={() => setView(other)} title={other === "eyes" ? "Look through his eyes" : "Follow him from behind"}>
        <span>{other === "eyes" ? "His eyes" : "Behind him"}</span>
      </button>

      <div className="tr-foot">
        {phoneCard && <PhoneCard onClose={() => setPhoneCard(false)} />}
        <Said />
        <Composer live={live} ready={ready} />
      </div>

      <Credits skin={shown.now} />

      {(notice || (skin === "google" && shown.busy && shown.now === "town" && ready)) && (
        <p className="tr-toast" role="status">
          {notice ?? "Google's photographs are on their way"}
        </p>
      )}
      <Busy />

      {load && (
        <div className="tr-load" role="status">
          {load.done < 0 || silent ? (
            <>
              <h2>{silent ? "His city is not running yet" : "Something went wrong"}</h2>
              {silent ? (
                <p>
                  Start it in the project folder with <code>npm run traveller</code>. This page connects by itself.
                </p>
              ) : (
                <p>{load.what}</p>
              )}
              <button onClick={onBack}>Back</button>
            </>
          ) : (
            <>
              <h2>{load.what}</h2>
              <div className="tr-bar">
                <i style={{ width: `${Math.max(3, load.done * 100)}%` }} />
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}

function TripCard({ live }: { live: Live }) {
  const [form, setForm] = useState(false);
  const running = useLive((s) => s.info?.mission?.state === "running");
  if (form) return <TripForm live={live} onDone={() => setForm(false)} />;
  return (
    <>
      <Trip />
      <div className="tr-row">
        <button onClick={() => setForm(true)}>New trip from A to B</button>
        {running && <button onClick={() => live.send("stop")}>Stop</button>}
      </div>
    </>
  );
}

function Status() {
  const connected = useLive((s) => s.connected);
  const status = useLive((s) => s.info?.status ?? "");
  const street = useLive((s) => s.info?.street ?? "");
  const altitude = useLive((s) => (s.info ? Math.round(s.info.altitude) : null));
  const speed = useLive((s) => s.speed);
  return (
    <div className="tr-status" data-on={connected || undefined}>
      <b>Rungent</b>
      <span>{!connected ? "Connecting" : status || "Standing"}</span>
      <small className="tr-num">
        {speed === 0 ? "Time is paused. " : speed !== 1 ? `Time runs ${speed}×. ` : ""}
        {altitude !== null ? `Altitude ${altitude} m` : ""}
        {street && !status.includes(street) ? `, ${street}` : ""}
      </small>
    </div>
  );
}

function Said() {
  const speech = useLive((s) => s.info?.speech ?? null);
  if (!speech) return null;
  return (
    <p className="tr-speech" aria-live="polite">
      {speech.text}
    </p>
  );
}

/** What the server is busy with, such as fetching the map of another city. */
function Busy() {
  const n = useLive((s) => s.notice);
  if (!n) return null;
  return (
    <p className="tr-toast" role="status" data-busy={n.busy || undefined}>
      {n.text}
    </p>
  );
}

function Credits({ skin }: { skin: Skin }) {
  const own = useLive((s) => s.hello?.credits);
  return (
    <details className="tr-credits">
      <summary>{own?.[0] ?? "© OpenStreetMap contributors"}</summary>
      <ul>
        {(own ?? []).map((c) => (
          <li key={c}>{c}</li>
        ))}
        {VEHICLE_CREDITS.map((c) => (
          <li key={c}>{c}</li>
        ))}
        {skin === "google" ? <li>Photographs and 3D city: Google. His way and his heights come from the open map, not from Google. Under archways the drawn city takes over, because the photographs have no inside.</li> : <li>Outlines, heights, streets, lamps and benches are real. Colours and windows are invented.</li>}
        <li>People, traffic and obstacles are simulated.</li>
      </ul>
    </details>
  );
}
