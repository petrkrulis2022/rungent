/** The few drawings the page needs, all in one line weight. */
const PATHS: Record<string, string> = {
  back: "M15 5l-7 7 7 7",
  behind: "M12 4.5a2.6 2.6 0 1 0 0 5.2 2.6 2.6 0 0 0 0-5.2M6.5 19.5v-3a5.5 5.5 0 0 1 11 0v3",
  eyes: "M2.5 12S6 5.8 12 5.8 21.5 12 21.5 12 18 18.2 12 18.2 2.5 12 2.5 12M12 9.2a2.8 2.8 0 1 0 0 5.6 2.8 2.8 0 0 0 0-5.6",
  side: "M9.5 4.6a2.2 2.2 0 1 0 0 4.4 2.2 2.2 0 0 0 0-4.4M9.5 10.5v5l-3 4M9.5 15.5l3 4M9.5 11.8l4 1.6M18 5v14",
  drone: "M12 3.5v11M8 10.5l4 4 4-4M4.5 20h15",
  route: "M6 19.5a2 2 0 1 0 0-4 2 2 0 0 0 0 4M18 8.5a2 2 0 1 0 0-4 2 2 0 0 0 0 4M8 17.5h6.5a3 3 0 0 0 0-6h-5a3 3 0 0 1 0-6H16",
  sound: "M4.5 9.5v5h3.4l4.6 4V5.5l-4.6 4zM16 9a4.2 4.2 0 0 1 0 6M18.4 6.6a7.6 7.6 0 0 1 0 10.8",
  mute: "M4.5 9.5v5h3.4l4.6 4V5.5l-4.6 4zM16.5 9.5l5 5M21.5 9.5l-5 5",
  mic: "M12 3.5a2.6 2.6 0 0 0-2.6 2.6v5a2.6 2.6 0 0 0 5.2 0v-5A2.6 2.6 0 0 0 12 3.5M6 11a6 6 0 0 0 12 0M12 17v3.5",
  send: "M4.5 12h14M13 6l6 6-6 6",
  photo: "M3.5 7.5h4l1.6-2.3h5.8l1.6 2.3h4v11h-17zM12 9.8a3.3 3.3 0 1 0 0 6.6 3.3 3.3 0 0 0 0-6.6",
  town: "M3.5 20V10.5L9 6l5.5 4.5V20M14.5 20v-8.5h6V20M3.5 20h17M7.5 13.5h3M7.5 16.5h3",
  panels: "M4 5h16v14H4zM14.5 5v14",
  close: "M6 6l12 12M18 6L6 18",
  phone: "M6.2 3.8h3l1.6 4-2 1.6a12 12 0 0 0 5.8 5.8l1.6-2 4 1.6v3a2 2 0 0 1-2.2 2A16.6 16.6 0 0 1 4.2 6a2 2 0 0 1 2-2.2",
  tick: "M5 12.5l4.5 4.5L19 7.5",
};

export function Icon({ name, size = 20 }: { name: keyof typeof PATHS | string; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={PATHS[name]} />
    </svg>
  );
}
