/** From A to B, anywhere the open map knows. How to get there is his decision, unless he is told. */
import type { TravelMode } from "@rundown/traveller";
import { useState, type FormEvent } from "react";
import { useLive, type KnownPlace, type Live } from "./live";

const WAYS: Array<[TravelMode | null, string]> = [
  [null, "He decides"],
  ["foot", "On foot"],
  ["bike", "By bike"],
  ["car", "By car"],
];

export function TripForm({ live, onDone }: { live: Live; onDone: () => void }) {
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [by, setBy] = useState<TravelMode | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  const find = async (q: string): Promise<KnownPlace> => {
    const hit = (await live.find(q))[0];
    if (!hit) throw new Error(`I cannot find “${q}”. Add the city, for example “${q}, Prague”.`);
    return hit;
  };
  const go = async (e: FormEvent) => {
    e.preventDefault();
    setProblem(null);
    try {
      if (from.trim()) {
        setBusy("Taking him to the start. A new city takes about a minute.");
        const a = await find(from.trim());
        const no = await live.send("place", a.at);
        if (no) throw new Error(no);
      }
      setBusy("Finding the way");
      const b = await find(to.trim());
      const no = await live.send("go", { to: { name: b.name, at: b.at }, style: useLive.getState().info?.style, by });
      if (no) throw new Error(no);
      onDone();
    } catch (err) {
      setProblem(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };
  return (
    <form className="tr-trip" onSubmit={go}>
      <label>
        From
        <input value={from} onChange={(e) => setFrom(e.target.value)} placeholder="where he is now" autoComplete="off" />
      </label>
      <label>
        To
        <input value={to} onChange={(e) => setTo(e.target.value)} placeholder="a sight, a street, an address" autoComplete="off" required />
      </label>
      <div className="tr-chips" role="group" aria-label="How he travels">
        {WAYS.map(([id, label]) => (
          <button type="button" key={label} aria-pressed={by === id} onClick={() => setBy(id)}>
            {label}
          </button>
        ))}
      </div>
      {problem && (
        <p className="tr-problem" role="alert">
          {problem}
        </p>
      )}
      <div className="tr-row">
        <button type="submit" className="tr-go-wide" disabled={!!busy || !to.trim()}>
          {busy ?? "Send him"}
        </button>
        <button type="button" onClick={onDone}>
          Cancel
        </button>
      </div>
    </form>
  );
}
