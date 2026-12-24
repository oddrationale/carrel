/** What is to run later, and when. */
const waiting = new Set<{ at: number; run: () => void }>();

/**
 * Like `setTimeout`, for what also has to happen while the app isn't on screen: React Native's timers stand still then.
 * Whatever does run there, like the player, calls `runDue`. Returns how to call it off.
 */
export function later(run: () => void, ms: number): () => void {
  const timer = setTimeout(() => go(), ms);
  const cancel = () => {
    clearTimeout(timer);
    waiting.delete(one);
  };
  const go = () => {
    if (!waiting.has(one)) return;
    cancel();
    run();
  };
  const one = { at: Date.now() + ms, run: go };
  waiting.add(one);
  return cancel;
}

/** Runs what should have run by now. */
export function runDue(): void {
  const now = Date.now();
  for (const { at, run } of waiting) if (at <= now) run();
}
