import {
  booksAnswer,
  isGone,
  shareAsShown,
  shareMany,
  wasRefused,
  type CarrelClient,
  type ManyShared,
  type SharingBook,
} from '@carrel/client';

import type { HowSure } from '../offline/heard';

/** `unknown`: of some that are left it isn't known whether it was done, because no answer came. */
export type BooksShared = ManyShared & { unknown: boolean };

export const NOT_KNOWN =
  'Your server didn’t answer, so it isn’t known whether this was done. Check the connection, then try again.';

/** Shares these books, or stops, however many they are. */
export async function shareBooks(
  client: Pick<CarrelClient, 'previewChange' | 'shareBooks'>,
  bookIds: string[],
  share: boolean,
  {
    shown,
    change,
    ...how
  }: {
    /** What the person saw that others will see. Without it, from an older server, there is nothing to compare. */
    shown: ReadonlyMap<string, SharingBook> | null | undefined;
    /** Until the server is asked again after it, nobody can say who sees these books (heard.ts). */
    change: HowSure['change'];
    onProgress: (done: number) => void;
    stopped: () => boolean;
  },
): Promise<BooksShared> {
  /** Sent, and without an answer. */
  let unknown = false;
  const sending: typeof client = {
    previewChange: client.previewChange,
    // (One that is given up on goes on being a change until it has ended.)
    shareBooks: (ids, ...rest) =>
      change(ids, async () => {
        unknown = true;
        try {
          const answer = booksAnswer(await client.shareBooks(ids, ...rest), ids);
          unknown = false;
          return answer;
        } catch (e) {
          unknown = !wasRefused(e);
          throw e;
        }
      }),
  };
  const result = await shareMany(bookIds, {
    send: (ids, givenUp) =>
      share && shown ? shareAsShown(sending, ids, shown, givenUp) : sending.shareBooks(ids, share),
    isGone,
    ...how,
  });
  return { ...result, unknown };
}
