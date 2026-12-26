import type { CarrelClient, ServerClock, StudyCards } from '@carrel/client';
import { studyHere } from '@carrel/client/study-here';

import { oneAtATime } from './one-at-a-time';
import type { OwnDb } from './own-db';

export type StudyAsks = Pick<CarrelClient, 'studyCards'>;
/** What this phone can say in place of the server. */
type StudyClient = Pick<CarrelClient, 'studySummary' | 'decks' | 'deck'>;

interface Copy {
  cards: StudyCards;
  tag: string | null;
  /** When the server gave it, by its own clock. */
  heard: number;
}

/** Someone's flashcards: all of them, as the server last said. It is replaced only by another whole answer. */
export function createStudy({
  own,
  clock,
  isClosed,
}: {
  own: OwnDb;
  clock: ServerClock;
  isClosed: () => boolean;
}) {
  /** Undefined: not looked yet. Null: there is none. */
  let copy: Copy | null | undefined;
  let client: StudyAsks | null = null;
  const listeners = new Set<() => void>();

  const look = (): Copy | null => {
    if (copy !== undefined) return copy;
    try {
      const [row] = own.exists ? own.open().all<{ body: string }>('select body from cards') : [];
      return (copy = row ? (JSON.parse(row.body) as Copy) : null);
    } catch {
      return null; // Not now.
    }
  };
  const replace = (next: Copy | null) => {
    // (It counts also when it can't be written. Then the next start has the one before, and asks again.)
    copy = next;
    for (const listener of listeners) listener();
    own.change((db) => {
      db.run('delete from cards');
      if (next) db.run('insert into cards (body) values (?)', JSON.stringify(next));
    });
  };

  const { go, stop } = oneAtATime(async () => {
    const mine = client;
    const over = () => isClosed() || client !== mine;
    if (!mine || over()) return;
    const asked = clock.now();
    try {
      const told = await mine.studyCards(look()?.tag ?? undefined);
      if (!told || over()) return;
      replace({ cards: told.body, tag: told.tag, heard: Math.floor(clock.timeOf(asked)) });
    } catch (error) {
      const { status, code } = error as { status?: number; code?: string };
      if (over() || status !== 404 || code !== 'server_too_old') throw error;
      // It went back to a version that doesn't give them: what is here would never change any more.
      if (look()) replace(null);
    }
  }, isClosed);

  const now = ({ cards, heard }: Copy) => studyHere(cards, heard, clock.now().at);

  return {
    /** Who to ask about flashcards: this phone, once it has them. */
    over(online: StudyClient): StudyClient {
      const here = look();
      if (!here) return online;
      return {
        studySummary: async () => now(here).summary(),
        decks: async () => ({ items: now(here).decks() }),
        // (A book without cards has no deck here.)
        deck: async (id) => now(here).deck(id) ?? online.deck(id),
      };
    },
    /** The next answer of the library gets them (`sync`). */
    connect(next: StudyAsks | null) {
      client = next;
    },
    /** Resolves when the server has said what is new, or can't be asked. */
    sync: go,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    close: stop,
  };
}
