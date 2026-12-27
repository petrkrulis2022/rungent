/** What the visitor can do to him and for him. */
import type { ItemKind, ObstacleKind, OutfitId, Role, Style } from "@rundown/traveller";
import { useState } from "react";
import { useLive, type Live } from "./live";

const OBSTACLES: Array<[ObstacleKind, string]> = [
  ["chain", "Chain"],
  ["low_wall", "Low wall"],
  ["high_wall", "High wall"],
  ["locked_gate", "Locked gate"],
  ["roadworks", "Roadworks"],
  ["scaffold", "Scaffolding"],
  ["crowd", "Crowd"],
  ["van", "Parked van"],
  ["puddle", "Big puddle"],
];
const PEOPLE: Array<[Role, string]> = [
  ["public", "Passer-by"],
  ["hunter", "Hunter"],
  ["agent", "Another agent"],
];
const GIFTS: Array<[ItemKind, string]> = [
  ["snack", "Snack"],
  ["umbrella", "Umbrella"],
  ["city_map", "City map"],
  ["jacket", "Jacket"],
  ["bike_key", "Bike key"],
  ["car_key", "Car key"],
  ["parcel", "Parcel"],
  ["keepsake", "Keepsake"],
];
const OUTFITS: Array<[OutfitId, string]> = [
  ["street", "Street"],
  ["tourist", "Tourist"],
  ["courier", "Courier"],
  ["sport", "Sport"],
  ["office", "Office"],
  ["tactical", "Tactical"],
];
const STYLES: Array<[Style, string]> = [
  ["stroll", "Easy-going"],
  ["tourist", "Curious tourist"],
  ["courier", "Courier in a hurry"],
  ["athlete", "Athlete"],
];
const SPEEDS = [0, 1, 2, 4, 8];

export function ActPanel({ live }: { live: Live }) {
  const outfit = useLive((s) => s.info?.outfit);
  const style = useLive((s) => s.info?.style);
  const speed = useLive((s) => s.speed);
  const inTheWay = useLive((s) => s.info?.obstacles.length ?? 0);
  const [problem, setProblem] = useState<string | null>(null);
  const send = async (what: string, body: object) => setProblem(await live.send(what, body));

  return (
    <>
      {problem && (
        <p className="tr-problem" role="alert">
          {problem}
        </p>
      )}
      <h4>Put something in his way</h4>
      <div className="tr-chips">
        {OBSTACLES.map(([kind, label]) => (
          <button key={kind} onClick={() => send("obstacle", { kind, aheadM: 18 })}>
            {label}
          </button>
        ))}
        {inTheWay > 0 && (
          <button className="tr-quiet" onClick={() => send("obstacle", { remove: "all" })}>
            Clear the street
          </button>
        )}
      </div>

      <h4>Send somebody</h4>
      <div className="tr-chips">
        {PEOPLE.map(([role, label]) => (
          <button key={role} data-role={role} onClick={() => send("company", { role })}>
            {label}
          </button>
        ))}
        <button className="tr-danger" onClick={() => send("denounce", { name: "You" })}>
          Report him
        </button>
      </div>

      <h4>Give him something</h4>
      <div className="tr-chips">
        {GIFTS.map(([item, label]) => (
          <button key={item} onClick={() => send("gift", { item, name: "You" })}>
            {label}
          </button>
        ))}
      </div>

      <h4>Clothes</h4>
      <div className="tr-chips" role="group" aria-label="Clothes">
        {OUTFITS.map(([id, label]) => (
          <button key={id} aria-pressed={outfit === id} onClick={() => send("clothes", { outfit: id })}>
            {label}
          </button>
        ))}
      </div>

      <h4>Character</h4>
      <div className="tr-chips" role="group" aria-label="Character">
        {STYLES.map(([id, label]) => (
          <button key={id} aria-pressed={style === id} onClick={() => send("style", { style: id })}>
            {label}
          </button>
        ))}
      </div>

      <h4>Time</h4>
      <div className="tr-chips" role="group" aria-label="Speed of time">
        {SPEEDS.map((x) => (
          <button key={x} aria-pressed={speed === x} onClick={() => send("speed", { x })}>
            {x === 0 ? "Pause" : `${x}×`}
          </button>
        ))}
      </div>

      <Phone live={live} />
    </>
  );
}

function Phone({ live }: { live: Live }) {
  const [phone, setPhone] = useState("");
  const [mine, setMine] = useState(false);
  const [said, setSaid] = useState<string | null>(null);
  const ready = /^\+[1-9]\d{7,14}$/.test(phone.replace(/[\s()-]/g, ""));
  const go = async (body: object, then: string) => {
    const { problem, rehearsal } = await live.phone({ phone: phone.replace(/[\s()-]/g, ""), confirmed: mine, ...body });
    setSaid(problem ?? (rehearsal ? `He will only rehearse the call: ${rehearsal}.` : then));
  };
  return (
    <>
      <h4>Let him phone you</h4>
      <input type="tel" inputMode="tel" autoComplete="tel" placeholder="+420 …" aria-label="Your phone number with country code" value={phone} onChange={(e) => setPhone(e.target.value)} />
      <label className="tr-check">
        <input type="checkbox" checked={mine} onChange={(e) => setMine(e.target.checked)} />
        This is my number and I want him to call me
      </label>
      <div className="tr-chips">
        <button disabled={!ready} onClick={() => go({ when: "arrival" }, "He will phone when he has arrived.")}>
          When he arrives
        </button>
        <button disabled={!ready} onClick={() => go({ message: "Hello, this is Rungent. I am out walking and wanted to say hello." }, "Calling.")}>
          Now
        </button>
      </div>
      {said && (
        <p className="tr-dim" role="status">
          {said}
        </p>
      )}
    </>
  );
}
