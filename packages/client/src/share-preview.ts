/**
 * Before others get to see something: the server says what they would see (`POST /preview`), the person agrees to that,
 * and what is done carries that answer's mark. The same in the web app and the Android app.
 */
import {
  SHARE_AT_ONCE,
  type EditionSharing,
  type PreviewRequest,
  type PreviewResponse,
  type SetBookSharingEffects,
} from '@carrel/shared';
import { ApiError, type CarrelClient } from './index.js';

/** What the server says others would see of one book, if it were shared. */
export type SharingBook = SetBookSharingEffects['books'][number];

/** Whether the server refused it, so nothing was changed. After anything else it can have been done. */
export const wasRefused = (e: unknown): e is ApiError =>
  e instanceof ApiError && e.status >= 400 && e.status < 500;
/** Whether the server says that one of these isn't there for this person. */
export const isGone = (e: unknown): boolean =>
  wasRefused(e) && (e.code === 'not_found' || e.code === 'forbidden');

async function preview(client: Pick<CarrelClient, 'previewChange'>, bookIds: string[]) {
  const { mark, effects } = await client.previewChange({
    operation: 'setBookSharing',
    input: { bookIds, shared: true },
  });
  return { mark, books: effects.operation === 'setBookSharing' ? effects.books : [] };
}

/** What others would see of each of these books, by its id. Those that aren't there any more are left out. */
export async function lookAtSharing(
  client: Pick<CarrelClient, 'previewChange'>,
  bookIds: string[],
): Promise<Map<string, SharingBook>> {
  const found = new Map<string, SharingBook>();
  for (let i = 0; i < bookIds.length; i += SHARE_AT_ONCE) {
    const some = bookIds.slice(i, i + SHARE_AT_ONCE);
    let books: SharingBook[] = [];
    try {
      books = (await preview(client, some)).books;
    } catch (e) {
      if (!isGone(e)) throw e;
      // One of them is gone, and then nothing is said of any. One by one says which.
      for (const id of some)
        try {
          books.push(...(await preview(client, [id])).books);
        } catch (one) {
          if (!isGone(one)) throw one;
        }
    }
    for (const book of books) found.set(book.id, book);
  }
  return found;
}

export class ChangedSince extends Error {}
export const changedSince = (e: unknown) =>
  e instanceof ChangedSince || (wasRefused(e) && e.code === 'changed');
export const CHANGED_SINCE = 'This changed while it was open, so sharing stopped. Check it again.';
export const LOOK_AGAIN = 'This changed while it was open. Check it again.';

/**
 * Whether two readings say the same of a book. Its fingerprint is another one when anything changed, also what the
 * list doesn't show, like a recording under the same name.
 */
export const sameAsSeen = (book: SharingBook, seen: SharingBook | undefined) =>
  JSON.stringify(book) === JSON.stringify(seen);

/**
 * Share these books, as long as they are still what was shown: the server is asked again, and its mark sent along, so
 * that nothing is shared that wasn't on screen.
 */
export async function shareAsShown(
  client: Pick<CarrelClient, 'previewChange' | 'shareBooks'>,
  bookIds: string[],
  shown: ReadonlyMap<string, SharingBook>,
  givenUp: () => boolean = () => false,
  /** These were shared by now, from somewhere else. */
  onAlready: (ids: string[]) => void = () => {},
) {
  const now = await preview(client, bookIds);
  // (These were reported as left while the answer was on its way: nothing of theirs is written any more.)
  if (givenUp()) throw new Error('No answer came in time.');
  for (const book of now.books)
    // (One that is shared by now has nothing left to show.)
    if (!book.already && !sameAsSeen(book, shown.get(book.id)))
      throw new ChangedSince(CHANGED_SINCE);
  const answer = await client.shareBooks(bookIds, true, now.mark);
  onAlready(now.books.filter((b) => b.already).map((b) => b.id));
  return answer;
}

/** One file of a book, or a summary or notes about it. */
export interface OneShared {
  type: 'file' | 'item';
  id: string;
}

/** The change that lets others see it, as `POST /preview` takes it. */
export const showingOne = ({ type, id }: OneShared, what: 'share' | 'show'): PreviewRequest =>
  type === 'file'
    ? what === 'share'
      ? { operation: 'setEditionSharing', input: { id, shared: true } }
      : { operation: 'setEditionHidden', input: { id, hidden: false } }
    : what === 'share'
      ? { operation: 'setDerivedSharing', input: { id, shared: true } }
      : { operation: 'setDerivedHidden', input: { id, hidden: false } };

/** Whether nobody else gets to see anything by it: then there is nothing to ask. */
export const nobodyElseSees = ({ effects }: PreviewResponse): boolean =>
  (effects.operation === 'setEditionHidden' && (effects.seenBy === 'you' || effects.already)) ||
  (effects.operation === 'setEditionSharing' && effects.already);

/** Whether it still shows the same file of the same book to the same people. (What comes along can be shown by now, with another file.) */
export const sameShown = (now: PreviewResponse | undefined, seen: PreviewResponse | undefined) => {
  const [a, b] = [now?.effects, seen?.effects];
  return (
    a?.operation === 'setEditionHidden' &&
    b?.operation === 'setEditionHidden' &&
    a.book.id === b.book.id &&
    a.edition.title === b.edition.title &&
    a.seenBy === b.seenBy
  );
};

/**
 * Does it. `mark`: of the answer that was agreed to. Whoever shares or shows something has asked first. When it
 * fails, `wasRefused` tells whether it may have been done all the same.
 */
export async function changeWhoSees(
  client: Pick<CarrelClient, 'shareEdition' | 'hideEdition' | 'shareDerived' | 'hideDerived'>,
  { type, id }: OneShared,
  what: EditionSharing,
  mark?: string,
): Promise<{ hiddenByOwner?: boolean | undefined }> {
  const own = what === 'share' || what === 'keep';
  const on = what === 'share' || what === 'hide';
  if (type === 'file')
    return own ? client.shareEdition(id, on, mark) : client.hideEdition(id, on, mark);
  return own ? client.shareDerived(id, on, mark) : client.hideDerived(id, on, mark);
}

/** The refusal to take the only file that others can open out of a shared book. */
export const isLastShared = (e: unknown) => wasRefused(e) && e.code === 'last_shared';
export const LAST_SHARED =
  'This is the only file others can open in this book. To hide it, stop sharing the book.';
export const LAST_SHARED_LEAVES =
  'This is the only file others can open in this book. To move it, stop sharing the book first.';
