/**
 * How sure it is who sees something. A kept copy never proves that: it can have been changed here since, on another
 * device, or by an agent while this one was away. So "Only you" is only said plainly from an answer that Carrel gave
 * in this run of the app, asked for after the last change made here or heard of, and while the server can be reached.
 * This is the one place that says whether it is so, for the web app and the Android app.
 */

/** With an answer: when it was asked for. (It can be kept with the answer: in the next run it counts for nothing.) */
export interface Heard {
  run: string;
  at: number;
}
/** What the server said about something, or a kept copy of it. */
export interface Answer {
  id: string;
  heard?: Heard;
}

/**
 * `now`: as it is. `kept`: as it was when the server was last asked. `unknown`: it was changed here since, or that is
 * under way, or its answer was lost.
 */
export type Sure = 'now' | 'kept' | 'unknown';

/** Who sees something, in words that are true of it. */
export const inWords = (label: string, sure: Sure): string =>
  sure === 'now'
    ? label
    : sure === 'kept'
      ? `${label}, when last checked`
      : 'Not known until your server answers';

/** After a change to one file of a book, or to one thing about it, that got no answer from Carrel. */
export const NOT_KNOWN =
  'Your server didn’t answer, so it isn’t known whether this was done. The book’s page says it once there is an answer.';

export type HowSure = ReturnType<typeof createHowSure>;

export function createHowSure({ isReached }: { isReached: () => boolean }) {
  const run = `${Date.now()}-${Math.random()}`;
  let at = 0;
  /** By book: when it was last changed here. */
  const changed = new Map<string, number>();
  /** By book: how many changes are under way. */
  const changing = new Map<string, number>();
  /** By book: when it was last heard that it was changed somewhere. */
  const outdated = new Map<string, number>();
  let allOutdated = 0;
  /** By what was asked about: the last time that no answer came. */
  const missed = new Map<string, number>();
  let revision = 0;
  const listeners = new Set<() => void>();
  const tell = () => {
    revision++;
    for (const listener of listeners) listener();
  };

  return {
    /** Before something is asked, for the answer to carry. */
    ask: (): Heard => ({ run, at: ++at }),
    /** Asks about one thing. The answer says when it was asked for. */
    about: async <T extends object>(
      id: string,
      ask: () => Promise<T>,
    ): Promise<T & { heard: Heard }> => {
      const heard: Heard = { run, at: ++at };
      try {
        return { ...(await ask()), heard };
      } catch (error) {
        missed.set(id, heard.at);
        tell();
        throw error;
      }
    },
    /** Does something that can change who sees these books, or anything of them. */
    change: async <T>(bookIds: readonly string[], act: () => Promise<T>): Promise<T> => {
      for (const id of bookIds) changing.set(id, (changing.get(id) ?? 0) + 1);
      tell();
      try {
        return await act();
      } finally {
        // (Also what was asked for meanwhile can be from before it.)
        at++;
        for (const id of bookIds) {
          changing.set(id, changing.get(id)! - 1);
          changed.set(id, at);
        }
        tell();
      }
    },
    /**
     * This book, or any, was changed somewhere, or can have been: what the server says of that was missed. Until it is
     * asked again its answers are from before. (So whoever says this also asks.)
     */
    outdate(bookId?: string) {
      at++;
      if (bookId === undefined) allOutdated = at;
      else outdated.set(bookId, at);
      tell();
    },
    /** Of something of this book that is said by these answers together. */
    sure(bookId: string, answers: readonly Answer[]): Sure {
      const times = answers.map(({ heard }) => (heard?.run === run ? heard.at : 0));
      const oldest = Math.min(...times);
      if (changing.get(bookId) || oldest < (changed.get(bookId) ?? 0)) return 'unknown';
      const unanswered = answers.some(({ id }, i) => (missed.get(id) ?? 0) > times[i]!);
      const before = oldest < Math.max(allOutdated, outdated.get(bookId) ?? 0);
      return !oldest || before || unanswered || !isReached() ? 'kept' : 'now';
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    get revision() {
      return revision;
    },
  };
}
