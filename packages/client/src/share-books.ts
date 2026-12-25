import { shareMany, type ManyShared } from '@carrel/shared';
import type { HowSure } from './heard.js';
import type { CarrelClient } from './index.js';
import { isGone, shareAsShown, wasRefused, type SharingBook } from './share-preview.js';

export type BooksShared = ManyShared & {
  /** Of some that are left it isn't known whether it was done, because no answer came. */
  unknown: boolean;
  /** Of those that are done, these were shared before this, from somewhere else. */
  already: string[];
};

/** After sharing some of them, or stopping, got no answer from Carrel. */
export const BOOKS_NOT_KNOWN =
  'Your server didn’t answer, so it isn’t known whether this was done. Check the connection, then try again.';

/** Shares these books, or stops, however many they are. */
export async function shareBooks(
  client: Pick<CarrelClient, 'previewChange' | 'shareBooks'>,
  bookIds: string[],
  share: boolean,
  {
    shown,
    change,
    onLate,
    ...how
  }: {
    /** What the person saw that others will see. Without it, from an older server, there is nothing to compare. */
    shown: ReadonlyMap<string, SharingBook> | null | undefined;
    /** Until the server is asked again after it, nobody can say who sees these books (`createHowSure`). */
    change: HowSure['change'];
    /** One that was given up on has ended after all: only now the server can be asked how it is. */
    onLate: () => void;
    onProgress: (done: number) => void;
    stopped: () => boolean;
  },
): Promise<BooksShared> {
  /** Sent, and without an answer. */
  let unknown = false;
  let ended = false;
  const already: string[] = [];
  const sending: typeof client = {
    previewChange: client.previewChange,
    // (One that is given up on goes on being a change until it has ended.)
    shareBooks: (ids, ...rest) =>
      change(ids, async () => {
        unknown = true;
        try {
          const answer = await client.shareBooks(ids, ...rest);
          unknown = false;
          return answer;
        } catch (e) {
          unknown = !wasRefused(e);
          throw e;
        }
      }).finally(() => ended && onLate()),
  };
  const result = await shareMany(bookIds, {
    send: (ids, givenUp) =>
      share && shown
        ? shareAsShown(sending, ids, shown, givenUp, (some) => already.push(...some))
        : sending.shareBooks(ids, share),
    isGone,
    ...how,
  });
  ended = true;
  return { ...result, unknown, already };
}
