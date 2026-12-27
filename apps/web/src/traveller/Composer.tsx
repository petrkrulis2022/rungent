/** Talking to him: type or speak, or pick a place. */
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Icon } from "./icons";
import { useLive, type KnownPlace, type Live } from "./live";
import { canListen, listen } from "./voice";
import { far } from "./words";

const EXAMPLE = "Go to Prague Castle and then buy a coffee";

export function Composer({ live, ready }: { live: Live; ready: boolean }) {
  const [text, setText] = useState("");
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [famous, setFamous] = useState<KnownPlace[]>([]);
  const [found, setFound] = useState<KnownPlace[]>([]);
  const [hearing, setHearing] = useState<(() => void) | null>(null);
  const idle = useLive((s) => s.info !== null && s.info.mission?.state !== "running");
  const scene = useLive((s) => s.hello?.scene);
  /** Changes when he has gone about a street further. */
  const spot = useLive((s) => (s.info ? `${s.info.at.lat.toFixed(3)} ${s.info.at.lng.toFixed(3)}` : ""));
  const box = useRef<HTMLFormElement>(null);

  useEffect(() => {
    if (ready && (idle || open)) void live.places().then(setFamous);
  }, [live, ready, scene, spot, idle, open]);

  // Suggestions come from the loaded map only, so typing asks nobody outside.
  useEffect(() => {
    const q = text.replace(/^\s*(please\s+)?(go|walk|run|drive|cycle|take me|take the (?:car|bike))\s+to\s+(the\s+)?/i, "").trim();
    if (q.length < 3) return setFound([]);
    const t = setTimeout(() => void live.places(q).then(setFound), 220);
    return () => clearTimeout(t);
  }, [live, text]);

  useEffect(() => {
    if (!note) return;
    const t = setTimeout(() => setNote(null), 6000);
    return () => clearTimeout(t);
  }, [note]);

  const tell = async (words: string) => {
    if (!words.trim()) return;
    setBusy(true);
    const { problem, unknown } = await live.tell(words.trim());
    setBusy(false);
    setNote(problem ?? (unknown.length ? `He does not know where “${unknown.join("” and “")}” is.` : null));
    if (!problem && !unknown.length) {
      setText("");
      setOpen(false);
    }
  };
  const goTo = async (p: KnownPlace) => {
    setText("");
    setOpen(false);
    setNote(await live.send("go", { to: { name: p.name, at: p.at }, style: useLive.getState().info?.style }));
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void tell(text);
  };
  const ear = () => {
    if (hearing) return hearing();
    const stop = listen(
      (words, final) => {
        setText(words);
        if (final) void tell(words);
      },
      (problem) => {
        setHearing(null);
        if (problem) setNote(problem);
      },
    );
    setHearing(() => stop);
  };

  const list = found.length ? found : idle || open ? famous.slice(0, 5) : [];
  return (
    <form className="tr-composer" ref={box} onSubmit={submit} onFocus={() => setOpen(true)} onBlur={(e) => !box.current?.contains(e.relatedTarget) && setOpen(false)}>
      {note && (
        <p className="tr-problem" role="alert">
          {note}
        </p>
      )}
      {ready && list.length > 0 && (
        <div className="tr-chips tr-places">
          {list.map((p) => (
            <button type="button" key={`${p.name}${p.at.lat}`} onClick={() => goTo(p)}>
              {p.name}
              {p.d !== undefined && <small>{far(p.d)}</small>}
            </button>
          ))}
        </div>
      )}
      <div className="tr-say">
        <input value={text} onChange={(e) => setText(e.target.value)} placeholder={`Tell him what to do: “${EXAMPLE}”`} aria-label="Tell him what to do" maxLength={400} disabled={!ready} enterKeyHint="send" />
        {canListen() && (
          <button type="button" className="tr-plain" aria-label={hearing ? "Stop listening" : "Speak to him"} aria-pressed={!!hearing} onClick={ear} disabled={!ready}>
            <Icon name="mic" />
          </button>
        )}
        <button type="submit" className="tr-go" aria-label="Send" disabled={!ready || busy || !text.trim()}>
          <Icon name="send" />
        </button>
      </div>
    </form>
  );
}
