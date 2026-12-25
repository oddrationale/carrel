/** One round of reviewing, for the web app and the Android app: the card on screen, its grades, Undo and what is left. */
import { plural, type Card, type Rating, type ReviewDone, type ReviewItem } from '@carrel/shared';
import { createCardAnswers, type CardAnswersOptions } from './answers.js';
import { ApiError, type CarrelClient } from './index.js';
import { messageOf } from './who-sees.js';

export const GRADES: { rating: Rating; label: string }[] = [
  { rating: 'again', label: 'Again' },
  { rating: 'hard', label: 'Hard' },
  { rating: 'good', label: 'Good' },
  { rating: 'easy', label: 'Easy' },
];

export interface ReviewNow {
  phase: 'loading' | 'card' | 'done' | 'error';
  item: ReviewItem | null;
  /** The answer is shown. */
  revealed: boolean;
  /** Something is on its way, so another grade has to wait. */
  busy: boolean;
  /** The answers of this round that count. Undo can take back each of them. */
  reviewed: number;
  remaining: number;
  done: ReviewDone | null;
  /** The book of the last card, to go on reading. */
  book: { id: string; title: string } | null;
  /** Why no card can be shown. */
  problem?: string;
}

export interface ReviewOptions extends CardAnswersOptions {
  deckId?: string | undefined;
  /** A grade or Undo that didn't work. */
  say: (message: string) => void;
  /** They left, and what they did last has arrived: time to look at the decks again. */
  onLeft: () => void;
}

/** (`using` is looked at each time: the app can sign in anew meanwhile.) */
export function createReview(using: ReviewOptions) {
  const answers = createCardAnswers(using);
  let now: ReviewNow = {
    phase: 'loading',
    item: null,
    revealed: false,
    busy: false,
    reviewed: 0,
    remaining: 0,
    done: null,
    book: null,
  };
  let shownAt = 0;
  let working = Promise.resolve();
  const listeners = new Set<() => void>();
  const set = (change: Partial<ReviewNow>) => {
    now = { ...now, ...change };
    for (const listener of listeners) listener();
  };

  const show = (item: ReviewItem | null, remaining: number) => {
    shownAt = Date.now();
    set({
      item,
      remaining,
      revealed: false,
      phase: item ? 'card' : 'done',
      reviewed: answers.count,
    });
    if (item) set({ book: { id: item.card.bookId, title: item.bookTitle ?? '' } });
  };
  const run = (act: () => Promise<void>) => {
    set({ busy: true });
    working = act()
      .catch((e: unknown) => using.say(messageOf(e)))
      .finally(() => set({ busy: false, reviewed: answers.count }));
    return working;
  };
  /** If it fails, no card is left to answer: the one that was there can have its answer already. */
  const next = async () => {
    try {
      const { item, remaining, done } = await answers.next(using.deckId);
      set({ done });
      show(item, remaining);
    } catch (e) {
      set({ phase: 'error', item: null, problem: messageOf(e) });
    }
  };
  const load = () => run(next);

  return {
    get now() {
      return now;
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    /** For when the screen opens. */
    load,
    retry: () => {
      set({ phase: 'loading' });
      return load();
    },
    reveal: () => set({ revealed: true }),
    grade: async (rating: Rating) => {
      const { item, busy } = now;
      if (!item || busy) return;
      await run(async () => {
        const took = Date.now() - shownAt;
        const r = await answers.answer(item.card.id, rating, took, using.deckId);
        if (r.next) show(r.next, r.remaining);
        else await next();
      });
    },
    /** Takes back the last answer, and the next time the one before it. */
    undo: async () => {
      if (!now.reviewed || now.busy) return;
      await run(async () => {
        await answers.undo();
        await next();
      });
    },
    /** The card on screen was changed. One that was suspended or deleted (`null`) isn't asked any more. */
    edited: (card: Card | null) => {
      if (!card || card.suspended) void load();
      else if (now.item) set({ item: { ...now.item, card } });
    },
    /** For when the screen closes. */
    leave: () => void working.then(() => using.onLeft()),
  };
}

/** Undo for a deleted card: it is back with its schedule and reviews. */
export async function undeleteCard(
  client: Pick<CarrelClient, 'restoreCard' | 'createCard' | 'updateCard'>,
  { id, bookId, question, answer, source, suspended }: Card,
): Promise<void> {
  try {
    await client.restoreCard(id);
  } catch (e) {
    if (!(e instanceof ApiError && e.status === 404)) throw e;
    // A server below level 32, or one that has restarted since: at least its text is back, as a new card.
    const card = await client.createCard({ bookId, question, answer, source });
    if (suspended) await client.updateCard(card.id, { suspended });
  }
}

/** What both apps say about it. */
export const reviewWords = ({ phase, reviewed, remaining, done }: ReviewNow) => {
  const total = reviewed + remaining;
  return {
    title: phase === 'card' ? `Review · ${Math.min(total, reviewed + 1)} of ${total}` : 'Review',
    /** How much is done, 0 to 1. */
    progress: total ? reviewed / total : 0,
    done: reviewed || done?.total ? 'Review complete' : 'No cards due',
    remembered: done?.total
      ? `You remembered ${done.firstTry} of ${done.total} on the first try.`
      : '',
    again: done?.again ? `${plural(done.again, 'card')} to try again in 10 minutes.` : '',
  };
};
