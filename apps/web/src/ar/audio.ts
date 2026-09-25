/**
 * The combat HUD's shared audio layer — one module, reused by every combat
 * scenario view (First Contact, Takedown, Burn, The Setup, The Stash),
 * mirroring the "one shared thing, not five copies" pattern already
 * established for Minimap's extraMarkers / povCoverage.ts.
 *
 * Missing-file-safe by construction: every play call is wrapped so a 404 or
 * decode error is caught and logged, never thrown — apps/web/public/media's
 * own README promises "any file left out just means that cue stays silent."
 *
 * Browser autoplay: the first setMusic("tracking") call must happen inside
 * a real user gesture (a click handler), not a useEffect, or it's silently
 * blocked. Every call site of setMusic("tracking") in this codebase is
 * inside handleStart, which is already a click handler.
 */

export type SfxName = "lock" | "fire" | "hit" | "escaped" | "contact-lost" | "notice" | "purchase" | "warning";
export type VoName = "contact" | "locked" | "down" | "escaped" | "contact-lost" | "inbound" | "noticed" | "confirmed";
export type MusicTrack = "tracking" | "combat" | "resolved" | "spectator" | null;

const MEDIA_BASE = "/media";

const SFX_FILES: Record<SfxName, string> = {
  lock: "lock.mp3",
  fire: "fire.mp3",
  hit: "hit.mp3",
  escaped: "escaped.mp3",
  "contact-lost": "contact-lost.mp3",
  notice: "notice.mp3",
  purchase: "purchase.mp3",
  warning: "intensive_beeping_warning_effect.mp3",
};

const VO_FILES: Record<VoName, string> = {
  contact: "vo-contact.mp3",
  locked: "vo-locked.mp3",
  down: "vo-down.mp3",
  escaped: "vo-escaped.mp3",
  "contact-lost": "vo-contact-lost.mp3",
  inbound: "vo-inbound.mp3",
  noticed: "vo-noticed.mp3",
  confirmed: "vo-confirmed.mp3",
};

const MUSIC_FILES: Record<Exclude<MusicTrack, null>, string> = {
  tracking: "bg-tracking.mp3",
  combat: "bg-combat.mp3",
  resolved: "bg-resolved.mp3",
  spectator: "bg-spectator.mp3",
};

const SFX_VOLUME = 0.7;
const VO_VOLUME = 0.9;
const MUSIC_VOLUME = 0.35;
const CROSSFADE_MS = 500;
const FADE_STEP_MS = 40;

function playOnce(url: string, volume: number) {
  try {
    const el = new Audio(url);
    el.volume = volume;
    void el.play().catch((e) => console.warn(`[audio] play failed for ${url}`, e));
  } catch (e) {
    console.warn(`[audio] could not start ${url}`, e);
  }
}

export function playSfx(name: SfxName): void {
  playOnce(`${MEDIA_BASE}/${SFX_FILES[name]}`, SFX_VOLUME);
}

export function playVoice(name: VoName): void {
  playOnce(`${MEDIA_BASE}/${VO_FILES[name]}`, VO_VOLUME);
}

// --- background music: a two-deck crossfader, module-scoped (one music bed
// playing at a time across the whole app, regardless of which view is live).
let deckA: HTMLAudioElement | null = null;
let deckB: HTMLAudioElement | null = null;
let activeDeck: HTMLAudioElement | null = null;
let currentTrack: MusicTrack = null;

// Per-element fade tracking (not a single module-level timer): setMusic can
// fire again before a crossfade finishes (e.g. a hit landing right after
// entering combat range), and each deck's own in-flight fade has to be
// cancelled independently, or two overlapping intervals fight over the same
// element's volume.
const fadeTimers = new WeakMap<HTMLAudioElement, ReturnType<typeof setInterval>>();

function getDecks(): [HTMLAudioElement, HTMLAudioElement] {
  if (!deckA) deckA = new Audio();
  if (!deckB) deckB = new Audio();
  return [deckA, deckB];
}

function fade(el: HTMLAudioElement, from: number, to: number, onDone?: () => void) {
  const existing = fadeTimers.get(el);
  if (existing) clearInterval(existing);

  const steps = Math.max(1, Math.round(CROSSFADE_MS / FADE_STEP_MS));
  let i = 0;
  el.volume = from;
  const id = setInterval(() => {
    i++;
    el.volume = from + (to - from) * (i / steps);
    if (i >= steps) {
      clearInterval(id);
      fadeTimers.delete(el);
      el.volume = to;
      onDone?.();
    }
  }, FADE_STEP_MS);
  fadeTimers.set(el, id);
}

/** Crossfades to `track`; setMusic(null) fades the current track out and stops. */
export function setMusic(track: MusicTrack): void {
  if (track === currentTrack) return;
  currentTrack = track;

  const outgoing = activeDeck;

  if (track === null) {
    if (outgoing) fade(outgoing, outgoing.volume, 0, () => outgoing.pause());
    activeDeck = null;
    return;
  }

  const [a, b] = getDecks();
  const incoming = outgoing === a ? b : a;

  try {
    incoming.src = `${MEDIA_BASE}/${MUSIC_FILES[track]}`;
    incoming.loop = track !== "resolved";
    incoming.volume = 0;
    incoming.currentTime = 0;
    void incoming.play().catch((e) => console.warn(`[audio] music play failed for ${track}`, e));
  } catch (e) {
    console.warn(`[audio] could not start music track ${track}`, e);
    return;
  }

  fade(incoming, 0, MUSIC_VOLUME);
  if (outgoing) fade(outgoing, outgoing.volume, 0, () => outgoing.pause());
  activeDeck = incoming;
}
