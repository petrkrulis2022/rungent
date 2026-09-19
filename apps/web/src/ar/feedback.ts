/**
 * The "RAISE CAMERA" beat when the hunter first crosses the engagement
 * radius: a haptic pulse + a synthesized low heartbeat. No audio asset —
 * consistent with the procedural Rungent model shipping with zero downloaded
 * assets.
 */

export function hapticPulse(): void {
  // iOS Safari has no Vibration API at all; this silently no-ops there, a
  // known platform gap rather than a bug.
  if (typeof navigator !== "undefined" && "vibrate" in navigator) {
    navigator.vibrate([40, 60, 40]);
  }
}

let audioCtx: AudioContext | null = null;

/** Two low, short thumps — a heartbeat, not a tone. Synthesized, not sampled. */
export function playHeartbeat(): void {
  try {
    audioCtx ??= new (window.AudioContext || (window as any).webkitAudioContext)();
    const ctx = audioCtx;
    if (ctx.state === "suspended") void ctx.resume();

    const beat = (delaySec: number) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.value = 55;
      const t = ctx.currentTime + delaySec;
      gain.gain.setValueAtTime(0, t);
      gain.gain.linearRampToValueAtTime(0.35, t + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, t + 0.28);
      osc.connect(gain).connect(ctx.destination);
      osc.start(t);
      osc.stop(t + 0.3);
    };
    beat(0);
    beat(0.35);
  } catch (e) {
    console.warn("[feedback] heartbeat audio unavailable", e);
  }
}
