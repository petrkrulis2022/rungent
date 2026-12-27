/**
 * Long work that can be interrupted. Getting to know a whole city takes seconds,
 * and in the meantime he should not freeze in the middle of a step.
 */

/** Stops for a moment wherever it says `yield`. */
export type Steps<T> = Generator<void, T, void>;

/** All of it at once, for whoever has nothing else to do. */
export function finish<T>(work: Steps<T>): T {
  for (;;) {
    const r = work.next();
    if (r.done) return r.value;
  }
}

/** A slice of it at a time. Between two slices others get their turn. */
export async function calmly<T>(work: Steps<T>, sliceMs = 12): Promise<T> {
  for (;;) {
    const until = performance.now() + sliceMs;
    do {
      const r = work.next();
      if (r.done) return r.value;
    } while (performance.now() < until);
    await new Promise((r) => setTimeout(r, 0));
  }
}
