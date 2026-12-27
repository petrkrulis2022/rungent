/** His voice, and an ear for ours. Both use what the browser has built in. */

let chosen: SpeechSynthesisVoice | null = null;

export const canSpeak = () => typeof window !== "undefined" && "speechSynthesis" in window;

function voice(): SpeechSynthesisVoice | null {
  if (chosen) return chosen;
  const all = speechSynthesis.getVoices().filter((v) => v.lang.startsWith("en"));
  const like = [/Google UK English Male/i, /\b(Ryan|Guy|Daniel|George|Arthur|Thomas)\b/i, /male/i];
  for (const r of like) {
    const v = all.find((x) => r.test(x.name) && !/female/i.test(x.name));
    if (v) return (chosen = v);
  }
  return all[0] ?? null;
}

export function speak(text: string) {
  if (!canSpeak()) return;
  const u = new SpeechSynthesisUtterance(text);
  const v = voice();
  if (v) u.voice = v;
  u.lang = v?.lang ?? "en-GB";
  u.pitch = 0.95;
  // What he says now matters more than what he was still saying.
  speechSynthesis.cancel();
  speechSynthesis.speak(u);
}

export function hush() {
  if (canSpeak()) speechSynthesis.cancel();
}

interface Recogniser {
  lang: string;
  interimResults: boolean;
  onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }) => void) | null;
  onend: (() => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  start(): void;
  stop(): void;
}

const Ear = (): (new () => Recogniser) | undefined => {
  const w = window as unknown as Record<string, unknown>;
  return (w.SpeechRecognition ?? w.webkitSpeechRecognition) as (new () => Recogniser) | undefined;
};
export const canListen = () => typeof window !== "undefined" && !!Ear();

/** Listens to one sentence. Returns a way to stop early. */
export function listen(heard: (text: string, final: boolean) => void, done: (problem?: string) => void): () => void {
  const R = Ear();
  if (!R) {
    done("This browser cannot listen.");
    return () => {};
  }
  const r = new R();
  r.lang = navigator.language.startsWith("en") ? navigator.language : "en-GB";
  r.interimResults = true;
  let problem: string | undefined;
  r.onresult = (e) => {
    const last = e.results[e.results.length - 1];
    heard(last[0].transcript.trim(), last.isFinal);
  };
  r.onerror = (e) => {
    if (e.error === "not-allowed") problem = "The microphone is blocked for this page.";
    else if (e.error === "no-speech") problem = "I heard nothing.";
    else if (e.error !== "aborted") problem = "Listening did not work.";
  };
  r.onend = () => done(problem);
  r.start();
  return () => r.stop();
}
