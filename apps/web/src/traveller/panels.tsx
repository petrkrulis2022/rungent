/** Everything you can read about him: his errand, his mind, his eyes, his memory, his day. */
import type { Decision, Option } from "@rundown/traveller";
import { useState } from "react";
import { Icon } from "./icons";
import { onThePhone, useLive, type Live, type LiveEvent } from "./live";
import { against, byDistance, clock, extra, far, pace, reach, ROLE_WORD, span, timeLeft, trust } from "./words";

const MODE: Record<string, string> = { foot: "on foot", bike: "by bike", car: "by car" };

export function Trip() {
  const mission = useLive((s) => s.info?.mission ?? null);
  const p = useLive((s) => s.info?.progress ?? null);
  const energy = useLive((s) => s.info?.energy ?? 100);
  const items = useLive((s) => s.info?.items);
  if (!mission) return <p className="tr-dim">He has nothing to do. Tell him where to go, below.</p>;
  const share = p && p.totalM > 0 ? Math.min(1, p.doneM / p.totalM) : mission.state === "done" ? 1 : 0;
  return (
    <>
      <h3 className="tr-title">{mission.title}</h3>
      {mission.tasks.length > 1 && (
        <ol className="tr-tasks">
          {mission.tasks.map((t, i) => (
            <li key={i} data-state={mission.state === "done" || i < mission.index ? "done" : i === mission.index ? "now" : "next"}>
              {t}
            </li>
          ))}
        </ol>
      )}
      {mission.state === "running" && p ? (
        <>
          <div className="tr-bar" role="progressbar" aria-label={`Way to ${p.to}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(share * 100)}>
            <i style={{ width: `${share * 100}%` }} />
          </div>
          <p className="tr-big">{p.etaS > 0 ? `${span(p.etaS)} to go` : "Almost there"}</p>
          {mission.due && (
            <p className="tr-due" data-late={mission.due.late || undefined}>
              {timeLeft(mission.due)}
            </p>
          )}
          <p className="tr-dim">
            {far(p.doneM)} of {far(p.totalM)} to {p.to}, {p.modes.map((m) => MODE[m] ?? m).join(" and ")}
          </p>
        </>
      ) : (
        <p className="tr-big">{mission.state === "done" ? "Done" : mission.state === "failed" ? "He could not finish it" : "Working out the way"}</p>
      )}
      <p className="tr-dim">
        Energy {Math.round(energy)}%{items?.length ? `. Carries: ${items.join(", ")}` : ""}
      </p>
    </>
  );
}

/** The last thing he noticed, for as long as it still matters. */
function Just() {
  const last = useLive((s) => s.events.findLast((e) => e.type === "note" || e.type === "trouble" || e.type === "lesson"));
  // The mission text changes several times a second while he moves, and that is what makes this fade.
  useLive((s) => s.info?.progress?.elapsedS);
  if (!last || Date.now() - last.at > 14_000) return null;
  return (
    <p className="tr-now" data-kind={last.type}>
      {last.type === "lesson" ? `Learned: ${last.lesson.text}` : last.type === "note" || last.type === "trouble" ? last.text : ""}
    </p>
  );
}

export function Mind() {
  const thinking = useLive((s) => s.info?.thinking ?? null);
  const last = useLive((s) => s.decisions[s.decisions.length - 1] ?? null);
  const brain = useLive((s) => s.brain);
  return (
    <>
      <Just />
      {thinking ? (
        <>
          <p className="tr-said">{thinking.situation}</p>
          <ul className="tr-options">
            {thinking.options.map((o) => (
              <li key={o}>{o}</li>
            ))}
          </ul>
          <p className="tr-dim">Deciding…</p>
        </>
      ) : last ? (
        <Choice d={last} />
      ) : (
        <p className="tr-dim">No decisions yet.</p>
      )}
      {brain?.state === "failing" && <p className="tr-foot-note">Claude is not answering{/credit/.test(brain.why ?? "") ? " (the account has no credit)" : ""}, so he decides by instinct.</p>}
      {brain?.state === "off" && <p className="tr-foot-note">No Claude key is set, so he decides by instinct.</p>}
    </>
  );
}

function Choice({ d, short = false }: { d: Decision; short?: boolean }) {
  const chosen = d.options.find((o) => o.id === d.chosen);
  const rest = d.options.filter((o) => o !== chosen);
  return (
    <>
      <p className="tr-said">{d.situation}</p>
      <ul className="tr-options">
        {chosen && <Row o={chosen} chosen more={d.kind === "obstacle"} />}
        {(short ? [] : rest.slice(0, 4)).map((o) => (
          <Row key={o.id} o={o} more={d.kind === "obstacle"} />
        ))}
      </ul>
      <p className="tr-why">“{d.reason}”</p>
      <p className="tr-dim">
        Decided by {d.by === "claude" ? "Claude" : "instinct"}
        {d.outcome ? (d.outcome.ok ? (d.outcome.seconds ? `. It worked, ${span(d.outcome.seconds)}` : `. ${d.outcome.note ?? "It worked"}`) : `. It did not work${d.outcome.note ? `: ${d.outcome.note}` : ""}`) : ""}
      </p>
    </>
  );
}

/** `more`: something is in his way, and the time is what each way past it costs him on top. */
function Row({ o, chosen = false, more = false }: { o: Option; chosen?: boolean; more?: boolean }) {
  const risk = Math.round(o.risk * 100);
  return (
    <li data-chosen={chosen || undefined}>
      <span>
        {o.label}
        {o.detail && <small>{o.detail}</small>}
      </span>
      <span className="tr-cost">
        {more ? extra(o.timeS) : span(o.timeS)}
        {risk >= 10 && <small>{risk}% risk</small>}
      </span>
    </li>
  );
}

export function Sees() {
  const sights = useLive((s) => s.info?.sights ?? null);
  if (!sights?.length) return <p className="tr-dim">Nobody and nothing special in sight.</p>;
  return (
    <ul className="tr-list">
      {[...sights].sort(byDistance).map((s) => (
        <li key={s.id} data-role={s.role ?? s.kind}>
          <span className="tr-num">{far(s.dist)}</span>
          <b>{s.label}</b>
          {s.because?.length ? <small>{s.because.join(", ")}</small> : null}
        </li>
      ))}
    </ul>
  );
}

export function Remembers({ live }: { live: Live }) {
  const m = useLive((s) => s.memory);
  const [sure, setSure] = useState(false);
  if (!m) return <p className="tr-dim">Waiting for his memory.</p>;
  const tried = m.skills.filter((s) => s.tries > 0);
  const forget = async (keepSkills: boolean) => {
    setSure(false);
    await live.send("forget", { keepSkills });
  };
  return (
    <>
      <p className="tr-dim">
        {m.trips} {m.trips === 1 ? "trip" : "trips"}, {far(m.metres)}, {m.attempts} obstacles tried, {m.failures} went wrong.
      </p>
      <h4>What he has learned</h4>
      {m.lessons.length ? (
        <ul className="tr-list">
          {m.lessons.slice(0, 14).map((l) => (
            <li key={l.id}>
              {l.text}
              {l.n > 1 && <small>confirmed {l.n} times</small>}
            </li>
          ))}
        </ul>
      ) : (
        <p className="tr-dim">Nothing yet. Put something in his way.</p>
      )}
      {tried.length > 0 && (
        <>
          <h4>What his body can do</h4>
          <ul className="tr-list">
            {tried.map((s) => {
              const r = reach(s);
              return (
                <li key={s.move}>
                  {s.label}: {r.further} {r.now}
                  <small>
                    worked {s.wins} of {s.tries} times{r.before ? `; before trying he thought ${r.before}` : ""}
                  </small>
                </li>
              );
            })}
          </ul>
        </>
      )}
      {m.pace.some((p) => p.n >= 3) && (
        <>
          <h4>How fast he really is</h4>
          <ul className="tr-list">
            {m.pace
              .filter((p) => p.n >= 3)
              .map((p) => (
                <li key={p.kind}>{pace(p.kind, p.ratio)}</li>
              ))}
          </ul>
        </>
      )}
      {m.people.length > 0 && (
        <>
          <h4>People he remembers</h4>
          <ul className="tr-list">
            {m.people.slice(0, 8).map((p, i) => (
              <li key={`${p.label}${i}`} data-role={p.role}>
                {p.label}
                <small>
                  {ROLE_WORD[p.role] ?? p.role}, met {p.met} {p.met === 1 ? "time" : "times"}, he {trust(p.trust)} them
                </small>
              </li>
            ))}
          </ul>
        </>
      )}
      {m.history.length > 0 && (
        <>
          <h4>Last trips</h4>
          <ul className="tr-list">
            {[...m.history].reverse().slice(0, 6).map((h) => (
              <li key={h.at}>
                {h.to}
                <small>
                  {span(h.actualS)}, {against(h.actualS, h.expectedS)}
                  {h.problems ? `, ${h.problems} ${h.problems === 1 ? "problem" : "problems"}` : ""}
                </small>
              </li>
            ))}
          </ul>
        </>
      )}
      <div className="tr-row">
        {sure ? (
          <>
            <button onClick={() => forget(true)}>Places and people only</button>
            <button className="tr-danger" onClick={() => forget(false)}>
              Everything
            </button>
            <button onClick={() => setSure(false)}>Keep it all</button>
          </>
        ) : (
          <button onClick={() => setSure(true)}>Make him forget…</button>
        )}
      </div>
    </>
  );
}

const told = (e: LiveEvent): { text: string; kind: string } | null => {
  switch (e.type) {
    case "say":
      return { kind: "say", text: `“${e.text}”` };
    case "note":
    case "trouble":
      return { kind: e.type, text: e.text };
    case "decision": {
      const o = e.decision.options.find((x) => x.id === e.decision.chosen);
      return { kind: "decision", text: `${o?.label ?? e.decision.chosen}. ${e.decision.reason}` };
    }
    case "lesson":
      return { kind: "lesson", text: `Learned: ${e.lesson.text}` };
    case "arrived":
      return { kind: "arrived", text: `${e.text} ${span(e.actualS)}, ${against(e.actualS, e.expectedS)}.` };
    case "call":
      return { kind: "call", text: `Wants to phone from ${e.place}: ${e.text}` };
    case "task":
      return { kind: "task", text: e.text };
    default:
      return null;
  }
};

export function Diary() {
  const events = useLive((s) => s.events);
  const rows = events.map((e, i) => ({ e, i, t: told(e) })).filter((r) => r.t);
  if (!rows.length) return <p className="tr-dim">Nothing has happened yet.</p>;
  return (
    <ul className="tr-list tr-diary">
      {rows
        .reverse()
        .slice(0, 60)
        .map(({ e, i, t }) => (
          <li key={`${e.at}-${i}`} data-kind={t!.kind}>
            <time className="tr-num">{clock(e.at)}</time>
            {t!.text}
          </li>
        ))}
    </ul>
  );
}

/** Shown while he is on the phone, and for the last call. */
export function PhoneCard({ onClose }: { onClose: () => void }) {
  const call = useLive((s) => s.call);
  const own = useLive((s) => (s.myCall?.id === s.call?.id ? s.myCall : null));
  if (!call || (!call.live && !own)) return null;
  return (
    <section className="tr-card tr-phone" aria-live="polite">
      <header>
        <Icon name="phone" />
        <b>{call.status === "rehearsal" ? "Rehearsal: nobody was phoned" : !call.live ? "No call" : onThePhone(call) ? "On the phone" : call.status === "failed" ? "The call did not go through" : "Call finished"}</b>
        <button className="tr-plain" aria-label="Close the call" onClick={onClose}>
          <Icon name="close" size={18} />
        </button>
      </header>
      {!own && call.live && <p className="tr-dim">What is said stays between him and the person he phones.</p>}
      {own?.why && <p className="tr-dim">{own.why}</p>}
      {own?.message && !own.transcript.length && (
        <p className="tr-line">
          {own.live ? "He is calling to say" : "He would have said"}: “{own.message}”
        </p>
      )}
      {own?.transcript.map((l, i) => (
        <p key={i} className="tr-line">
          <b>{l.who}</b> {l.text}
        </p>
      ))}
    </section>
  );
}
