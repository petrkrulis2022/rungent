/**
 * The page for a phone in a real street. Start the camera, show where you stand,
 * pull a few house corners into place, and he comes walking round the corner.
 */
import { useEffect, useRef, useState } from "react";
import { useLive } from "../live";
import { canSpeak, hush, speak } from "../voice";
import { far } from "../words";
import type { Advice } from "./lineup";
import type { Overlay } from "./overlay";
import { Trouble } from "./phone";
import { facing } from "./pose";
import { SmallMap } from "./smallmap";
import { Street } from "./street";

type Step = "start" | "where" | "line" | "street";

const words = (e: unknown) => (e instanceof Trouble || e instanceof Error ? e.message : "That did not work.");

const PATHS: Record<string, string> = {
  sun: "M12 7.6a4.4 4.4 0 1 0 0 8.8 4.4 4.4 0 0 0 0-8.8M12 2.6v1.9M12 19.5v1.9M2.6 12h1.9M19.5 12h1.9M5.4 5.4l1.3 1.3M17.3 17.3l1.3 1.3M18.6 5.4l-1.3 1.3M6.7 17.3l-1.3 1.3",
  cloud: "M7.2 18.4a4 4 0 0 1-.5-8 5.6 5.6 0 0 1 10.8 1.2 3.5 3.5 0 0 1-.3 6.8z",
  sound: "M4.5 9.5v5h3.4l4.6 4V5.5l-4.6 4zM16 9a4.2 4.2 0 0 1 0 6M18.4 6.6a7.6 7.6 0 0 1 0 10.8",
  mute: "M4.5 9.5v5h3.4l4.6 4V5.5l-4.6 4zM16.5 9.5l5 5M21.5 9.5l-5 5",
  lines: "M6 3.5v17M18 3.5v17M9.5 12h5M11 9.6L8.6 12l2.4 2.4M13 9.6l2.4 2.4L13 14.4",
  left: "M14.5 5l-7 7 7 7",
  right: "M9.5 5l7 7-7 7",
  find: "M12 7.5a4.5 4.5 0 1 0 0 9 4.5 4.5 0 0 0 0-9M12 2.8v3M12 18.2v3M2.8 12h3M18.2 12h3",
};
const Icon = ({ name }: { name: string }) => (
  <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d={PATHS[name]} />
  </svg>
);

export function StreetApp() {
  const [street] = useState(() => new Street());
  const [step, setStep] = useState<Step>("start");
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>("Connecting");
  const view = useRef<HTMLDivElement>(null);

  useEffect(() => {
    street
      .enter()
      .catch((e) => setProblem(words(e)))
      .finally(() => setBusy(null));
    if (import.meta.env.DEV) (window as unknown as { street: object }).street = street;
    return () => street.dispose();
  }, [street]);

  useEffect(() => {
    street.covered = step === "where";
  }, [street, step]);

  const start = () => {
    setProblem(null);
    setBusy("Starting the camera");
    // A phone lets a page speak only after it has done so once from a tap.
    if (canSpeak()) speechSynthesis.speak(new SpeechSynthesisUtterance(" "));
    // The camera first: a phone asks for it only right after the tap.
    Promise.all([street.start(view.current!), street.enter()])
      .then(() => setStep("where"))
      .catch((e) => setProblem(words(e)))
      .finally(() => setBusy(null));
  };

  return (
    <div className="st" data-step={step}>
      <div className="st-view" ref={view} />
      {step === "start" && <Start busy={busy} problem={problem} onStart={start} />}
      {step === "where" && <Where street={street} onHere={() => setStep("line")} />}
      {step === "line" && <Lines street={street} onMap={() => setStep("where")} onFits={() => setStep("street")} />}
      {step === "street" && <Him street={street} onAgain={() => setStep("line")} />}
      {step !== "start" && <Lost />}
    </div>
  );
}

function Start({ busy, problem, onStart }: { busy: string | null; problem: string | null; onStart: () => void }) {
  return (
    <main className="st-start">
      <h1>See him in your street</h1>
      <p>He walks past you in the real street, and you watch him through the camera of this phone.</p>
      <ol>
        <li>Go outside and stand still where you can see several house corners.</li>
        <li>Show on a small map where you stand.</li>
        <li>Push the lines onto the houses, then pull three or four of them exactly onto corners. Now the phone knows what it is looking at.</li>
      </ol>
      <p className="st-small">The phone asks for its camera, its motion sensors and its location. The camera picture stays on the phone. Only where you stand goes to the computer he lives on.</p>
      {problem && (
        <p className="st-problem" role="alert">
          {problem}
        </p>
      )}
      <button className="st-main" onClick={onStart} disabled={!!busy}>
        {busy ?? (problem ? "Try again" : "Start the camera")}
      </button>
      <p className="st-small">Map © OpenStreetMap contributors</p>
    </main>
  );
}

/** Nobody moves on the map for this long: then it is worth fetching more of it. */
const PAUSE_MS = 250;

function Where({ street, onHere }: { street: Street; onHere: () => void }) {
  const host = useRef<HTMLDivElement>(null);
  const map = useRef<SmallMap | null>(null);
  const [state, setState] = useState<{ text: string; busy: boolean }>({ text: "Looking for you", busy: true });
  const [inside, setInside] = useState(false);
  const notice = useLive((s) => s.notice);

  const find = async (again: boolean) => {
    const m = map.current!;
    setState({ text: "Looking for you", busy: true });
    const gps = await street.phone.where();
    // Without satellites the search begins where he is.
    const at = gps ?? street.scene?.origin ?? useLive.getState().info?.at;
    if (!at) return setState({ text: "The phone did not say where it is, and the computer does not answer.", busy: false });
    try {
      setState({ text: "Fetching the map", busy: true });
      m.show(await street.load(at));
      const p = street.grid!.toLocal(at);
      if (gps) m.guess = { ...p, metres: gps.metres };
      m.go(p.x, p.z);
      setInside(m.inside);
      setState({ text: gps ? "" : again ? "The phone still does not say where it is. Move the map to your street." : "The phone did not say where it is. Move the map to your street.", busy: false });
    } catch (e) {
      setState({ text: words(e), busy: false });
    }
  };

  useEffect(() => {
    const m = (map.current = new SmallMap(host.current!));
    let timer: ReturnType<typeof setTimeout> | undefined;
    m.moved = () => {
      setInside(m.inside);
      clearTimeout(timer);
      timer = setTimeout(() => {
        const grid = street.grid;
        if (grid) street.load(grid.toLatLng({ x: m.x, z: m.z })).then((s) => m.show(s), () => {});
      }, PAUSE_MS);
    };
    const turn = setInterval(() => {
      const q = street.phone.track.at(performance.now());
      if (q && street.phone.north !== null) m.look(facing(q).bearing - street.phone.north);
    }, 100);
    const fix = street.overlay?.fix;
    if (fix && street.scene) {
      // Back from the lines: stay where they were.
      m.show(street.scene);
      m.go(fix.x, fix.z);
      setState({ text: "", busy: false });
    } else void find(false);
    return () => {
      clearTimeout(timer);
      clearInterval(turn);
      m.dispose();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [street]);

  const here = async () => {
    const m = map.current!;
    setState({ text: "Raising the houses", busy: true });
    // Let the words appear first: this takes the phone a moment.
    await new Promise((r) => setTimeout(r, 30));
    try {
      await street.stand(street.grid!.toLatLng({ x: m.x, z: m.z }));
      onHere();
    } catch (e) {
      setState({ text: words(e), busy: false });
    }
  };

  const text = state.busy && notice?.busy ? notice.text : state.text;
  return (
    <section className="st-where">
      <div className="st-map" ref={host} />
      <header className="st-card">
        <h2>Where do you stand?</h2>
        <p>Move the map until the green dot is on your spot. One or two steps off is fine.</p>
      </header>
      <p className="st-credit">© OpenStreetMap contributors</p>
      <footer className="st-foot">
        {(text || inside) && (
          <p className="st-note" role="status" data-busy={state.busy || undefined}>
            {text || "That is inside a house. Move it to the pavement you stand on."}
          </p>
        )}
        <div className="st-row">
          <button className="st-round" onClick={() => void find(true)} disabled={state.busy} aria-label="Find me again">
            <Icon name="find" />
          </button>
          <button className="st-main" onClick={() => void here()} disabled={state.busy || inside || !street.scene}>
            I stand here
          </button>
        </div>
      </footer>
    </section>
  );
}

function hint(a: Advice): { head: string; more: string } {
  const turn = a.next === "left" || a.next === "right" ? a.next : null;
  if (a.rough) return { head: "Push the lines onto the houses", more: "Slide a finger left or right until they fit roughly. Look along the street for this." };
  if (a.pulling) return { head: "Let go when it sits on the corner", more: "The picture stands still while you hold the line." };
  if (a.unsure) return { head: "One line went to the wrong corner", more: !a.next ? "Look which one is beside its own corner now, and pull it there." : turn ? `One more shows which. Turn ${turn} for the yellow line.` : "One more shows which. Pull the yellow line to its corner." };
  const red = a.wrong ? " The red line had gone to a wrong corner and does not count." : "";
  // A line on the neighbour's corner bends everything so that it seems to fit. The next corner shows whether it really does.
  if (a.enough && turn) return { head: `Now check: turn ${turn}`, more: `The yellow line over there should sit on its corner by itself.${red}` };
  if (a.enough && a.next) return { head: "Does the yellow line sit on its corner?", more: `Then you are done. If not, pull it there.${red}` };
  if (a.enough) return { head: "It fits", more: `Look around: the white lines should sit on the houses.${red}` };
  if (a.wrong && a.next) return { head: "The red line does not match", more: `The others contradict it, so it does not count. ${turn ? `Turn ${turn} for the yellow one.` : "Go on with the yellow one."}` };
  if (!a.next) return a.pulled ? { head: "No more corners from here", more: "If the lines sit on the houses, go on." } : { head: "No house corner can be seen from here", more: "Go back to the map and check your spot, or stand where you see more houses." };
  if (turn) return { head: `Turn ${turn}`, more: a.pulled ? "The next useful corner is over there." : "Look for a yellow line there." };
  return a.pulled ? { head: "Good. Now the yellow one", more: "If it sits there already, hold it for a moment." } : { head: "Pull the yellow line onto its house corner", more: "The thin lines show which house it belongs to. Any other corner is fine too." };
}

function Lines({ street, onMap, onFits }: { street: Street; onMap: () => void; onFits: () => void }) {
  const lines = street.lines!;
  const [advice, setAdvice] = useState(lines.advice);
  useEffect(() => {
    lines.changed = setAdvice;
    return () => {
      lines.changed = () => {};
    };
  }, [lines]);
  const { head, more } = hint(advice);
  return (
    <>
      <header className="st-card" aria-live="polite">
        <h2>{head}</h2>
        <p>{more}</p>
      </header>
      <footer className="st-foot">
        {advice.next === "here" && !advice.rough && !advice.pulling && (
          <button className="st-skip" onClick={() => lines.skip()}>
            I can’t see that corner
          </button>
        )}
        <div className="st-row">
          <button onClick={onMap}>Map</button>
          {advice.rough ? (
            <button className="st-main" onClick={() => lines.closer()}>
              Fits roughly
            </button>
          ) : (
            <>
              <button onClick={() => lines.undo()} disabled={!advice.pulled}>
                Undo
              </button>
              <button
                className={advice.enough ? "st-main" : ""}
                disabled={!advice.pulled}
                onClick={() => {
                  street.settle();
                  onFits();
                }}
              >
                {advice.enough ? "It fits" : "Good enough"}
              </button>
            </>
          )}
        </div>
      </footer>
    </>
  );
}

/** Which way to turn to see him, in words. */
function side(turn: number): string {
  const a = Math.abs(turn);
  return a > 2.3 ? "behind you" : a < 0.35 ? "in front of you" : turn < 0 ? "to your left" : "to your right";
}

function Him({ street, onAgain }: { street: Street; onAgain: () => void }) {
  const mission = useLive((s) => s.info?.mission ?? null);
  const speech = useLive((s) => s.info?.speech ?? null);
  const [sunny, setSunny] = useState(false);
  const [voice, setVoice] = useState(true);
  const [asked, setAsked] = useState<"past" | "meet" | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [day] = useState(() => !!street.scene && street.overlay!.daylight(street.scene.origin));
  const says = useRef<HTMLParagraphElement>(null);
  const tag = useRef<HTMLParagraphElement>(null);
  const status = useRef<HTMLParagraphElement>(null);
  const tip = useRef<HTMLParagraphElement>(null);
  const busy = mission?.state === "running";

  useEffect(() => {
    let last = "";
    street.hud = (o: Overlay) => {
      const s = o.seen;
      const bubble = says.current;
      if (bubble) {
        const up = s?.head && s.inside && !s.hidden;
        bubble.style.opacity = up ? "1" : "0";
        if (up) {
          // Over his head, but never cut off by the edge of the screen.
          const half = bubble.offsetWidth / 2 + 8;
          const x = Math.min(o.picture.w - half, Math.max(half, s.head!.x));
          bubble.style.transform = `translate(${x.toFixed(1)}px, ${Math.max(150, s.head!.y - 8).toFixed(1)}px) translate(-50%, -100%)`;
          bubble.style.setProperty("--tail", `${(s.head!.x - x).toFixed(1)}px`);
        }
      }
      const t = tag.current;
      if (t) {
        // Out of the picture he has an arrow at the edge, behind a house a small tag where he is.
        const show = !!s && (!s.inside || s.hidden);
        t.style.opacity = show ? "1" : "0";
        if (show) {
          const out = !s.inside || !s.head;
          const { w, h } = o.picture;
          t.dataset.side = !out ? "" : s.turn < 0 ? "left" : "right";
          const text = out ? far(s.metres) : `${far(s.metres)}, behind the house`;
          if (t.textContent !== text) t.textContent = text;
          t.style.transform = out ? `translate(${s.turn < 0 ? 12 : w - 12}px, ${(h * 0.45).toFixed(0)}px) translate(${s.turn < 0 ? 0 : -100}%, -50%)` : `translate(${Math.min(w - 90, Math.max(90, s.head!.x)).toFixed(1)}px, ${Math.min(h - 220, Math.max(160, s.head!.y)).toFixed(1)}px) translate(-50%, -100%)`;
        }
      }
      const line = s ? `${far(Math.round(s.metres / (s.metres < 20 ? 1 : 5)) * (s.metres < 20 ? 1 : 5))} away, ${side(s.turn)}` : "";
      if (status.current && line !== last) status.current.textContent = last = line;
      if (tip.current) tip.current.style.opacity = street.lines!.back ? "1" : "0";
    };
    return () => {
      street.hud = null;
    };
  }, [street]);

  useEffect(() => {
    street.overlay!.sunny = sunny;
  }, [street, sunny]);
  useEffect(() => {
    if (!voice) return hush();
    return street.live.onEvent((e) => e.type === "say" && speak(e.text));
  }, [street, voice]);
  useEffect(() => {
    if (!note) return;
    const t = setTimeout(() => setNote(null), 7000);
    return () => clearTimeout(t);
  }, [note]);

  const come = async (meet: boolean) => {
    setAsked(meet ? "meet" : "past");
    setNote(null);
    const { problem } = await street.come(meet);
    setAsked(null);
    if (problem) setNote(problem);
  };

  const doing = !busy ? "He waits for you" : mission.title === "Come to you" ? "He is coming to you" : mission.title === "Walk past you" ? "He is coming past" : mission.title;
  return (
    <>
      <p className="st-tag" ref={tag} />
      {speech && (
        <p className="st-says" ref={says} aria-live="polite">
          {speech.text}
        </p>
      )}
      <header className="st-card st-slim">
        <h2 aria-live="polite">{doing}</h2>
        <p ref={status} />
      </header>
      <div className="st-tools">
        {day && (
          <button className="st-round" onClick={() => setSunny(!sunny)} aria-label={sunny ? "The sun shines. Change to cloudy" : "It is cloudy. Change to sunshine"}>
            <Icon name={sunny ? "sun" : "cloud"} />
          </button>
        )}
        {canSpeak() && (
          <button className="st-round" onClick={() => setVoice(!voice)} aria-label={voice ? "Turn his voice off" : "Turn his voice on"}>
            <Icon name={voice ? "sound" : "mute"} />
          </button>
        )}
        <button
          className="st-round"
          onClick={() => {
            street.again();
            onAgain();
          }}
          aria-label="Line up again"
        >
          <Icon name="lines" />
        </button>
      </div>
      <footer className="st-foot">
        <p className="st-note st-tip" ref={tip}>
          Is he beside his place? Pull one line back onto its corner.
        </p>
        {note && (
          <p className="st-note" role="status">
            {note}
          </p>
        )}
        <div className="st-row">
          {busy ? (
            <button onClick={() => void street.live.send("stop")}>Stop him</button>
          ) : (
            <>
              <button className="st-main" onClick={() => void come(false)} disabled={!!asked}>
                {asked === "past" ? "Calling him" : "Walk past me"}
              </button>
              <button className="st-main" onClick={() => void come(true)} disabled={!!asked}>
                {asked === "meet" ? "Calling him" : "Come to me"}
              </button>
            </>
          )}
        </div>
      </footer>
    </>
  );
}

function Lost() {
  const connected = useLive((s) => s.connected);
  const [long, setLong] = useState(false);
  useEffect(() => {
    if (connected) return setLong(false);
    const t = setTimeout(() => setLong(true), 2500);
    return () => clearTimeout(t);
  }, [connected]);
  return long ? (
    <p className="st-lost" role="alert">
      The computer he lives on does not answer. Trying again.
    </p>
  ) : null;
}
