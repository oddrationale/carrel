/**
 * For tests with a mail server: some emails go a moment after their answer. A test waits for the last one's
 * before it starts, or one test's email arrives in the next one's mailbox. Each such file has:
 *
 *   vi.mock('../src/api/send-mail.js', async (real) => (await import('./sent-later.js')).tracked(await real()));
 */
const going = new Set<Promise<void>>();

/** The real module, keeping note of what is still to be sent. */
export function tracked(real: typeof import('../src/api/send-mail.js')) {
  return {
    ...real,
    later(ms: number, work: () => Promise<void>) {
      let gone!: () => void;
      const sending = new Promise<void>((r) => (gone = r));
      going.add(sending);
      void sending.then(() => going.delete(sending));
      real.later(ms, () => work().finally(gone));
    },
  };
}

/** Once every email that was to go later has gone, or has failed to. */
export async function allSent(): Promise<void> {
  while (going.size) await Promise.all(going);
}
