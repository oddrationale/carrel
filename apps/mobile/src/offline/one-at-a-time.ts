/** After it failed, when nothing else asks. */
const RETRY_MS = 30_000;

/**
 * Sends what waits here and gets what is new there, never twice at the same time. Asked for while it runs, it runs once
 * more.
 */
export function oneAtATime(run: () => Promise<void>, isClosed: () => boolean) {
  let running: Promise<void> | null = null;
  let again = false;
  let later: ReturnType<typeof setTimeout> | undefined;
  /** Resolves when nothing runs any more, also after it failed. */
  const go = async (): Promise<void> => {
    again = true;
    running ??= (async () => {
      await Promise.resolve(); // (So that `running` is set when it asks for more itself.)
      while (again && !isClosed()) {
        again = false;
        clearTimeout(later);
        await run().catch(() => {
          if (!isClosed()) later = setTimeout(() => void go(), RETRY_MS);
        });
      }
      running = null;
    })();
    return running;
  };
  return { go, stop: () => clearTimeout(later) };
}
