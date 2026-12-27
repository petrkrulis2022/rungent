interface ScenarioTile {
  id: string;
  title: string;
  blurb: string;
  enabled: boolean;
}

const SCENARIOS: ScenarioTile[] = [
  { id: "traveller", title: "The Traveller", blurb: "Watch Rungent think his way through a real city.", enabled: true },
  { id: "first_contact", title: "1. First Contact", blurb: "There's something moving on your street.", enabled: true },
  { id: "takedown", title: "2. Takedown", blurb: "One shot. Make it count.", enabled: true },
  { id: "through_its_eyes", title: "6. Through Its Eyes", blurb: "See through the Rungent's own eyes.", enabled: true },
  { id: "the_stash", title: "5. The Stash", blurb: "Defend what you placed.", enabled: true },
  { id: "burn", title: "3. Burn", blurb: "It notices you back.", enabled: true },
  { id: "the_setup", title: "4. The Setup", blurb: "Profit from geography, not the chase.", enabled: true },
];

interface Props {
  onSelect: (scenarioId: string) => void;
  onBack: () => void;
}

/** Zero-config demo scenarios — built one at a time, in this build order. */
export function ScenariosHubView({ onSelect, onBack }: Props) {
  return (
    <div className="view">
      <button className="back-link" onClick={onBack}>
        &larr; back
      </button>
      <h2>Scenarios</h2>
      <span className="status-pill">one tap, anywhere on Earth</span>

      <div style={{ display: "flex", flexDirection: "column", gap: 10, marginTop: 20 }}>
        {SCENARIOS.map((s) => (
          <button
            key={s.id}
            className="primary-btn"
            disabled={!s.enabled}
            onClick={() => s.enabled && onSelect(s.id)}
            style={{ textAlign: "left", display: "flex", flexDirection: "column", alignItems: "flex-start", gap: 2 }}
          >
            <strong>{s.title}</strong>
            <span style={{ fontSize: "0.75rem", opacity: 0.8, fontWeight: "normal" }}>
              {s.enabled ? s.blurb : `${s.blurb} — coming soon`}
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}
