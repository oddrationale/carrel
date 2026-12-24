import { SHARE_AT_ONCE, type SetBookSharingEffects } from '@carrel/shared';
import { api, ApiError } from './api';

/** What the server says others would see of one book, if it were shared. */
export type SharingBook = SetBookSharingEffects['books'][number];

const isGone = (e: unknown) => e instanceof ApiError && (e.status === 404 || e.status === 403);

async function preview(bookIds: string[]) {
  const { mark, effects } = await api.previewChange({
    operation: 'setBookSharing',
    input: { bookIds, shared: true },
  });
  return { mark, books: effects.operation === 'setBookSharing' ? effects.books : [] };
}

/** What others would see of each of these books, by its id. Those that aren't there any more are left out. */
export async function lookAtSharing(bookIds: string[]): Promise<Map<string, SharingBook>> {
  const found = new Map<string, SharingBook>();
  for (let i = 0; i < bookIds.length; i += SHARE_AT_ONCE) {
    const some = bookIds.slice(i, i + SHARE_AT_ONCE);
    let books: SharingBook[] = [];
    try {
      books = (await preview(some)).books;
    } catch (e) {
      if (!isGone(e)) throw e;
      // One of them is gone, and then nothing is said of any. One by one says which.
      for (const id of some)
        try {
          books.push(...(await preview([id])).books);
        } catch (one) {
          if (!isGone(one)) throw one;
        }
    }
    for (const book of books) found.set(book.id, book);
  }
  return found;
}

class ChangedSince extends Error {}
export const changedSince = (e: unknown) =>
  e instanceof ChangedSince || (e instanceof ApiError && e.code === 'changed');
export const CHANGED_SINCE =
  'It changed while you were looking, so nothing more was shared. Look again.';

/**
 * Share these books, as long as they are still what was shown: the server is asked again, and its mark sent along, so
 * that nothing is shared that wasn't on screen.
 */
export async function shareAsShown(bookIds: string[], shown: Map<string, SharingBook>) {
  const now = await preview(bookIds);
  for (const book of now.books)
    // (One that is shared by now has nothing left to show.)
    if (!book.already && JSON.stringify(book) !== JSON.stringify(shown.get(book.id)))
      throw new ChangedSince(CHANGED_SINCE);
  return api.shareBooks(bookIds, true, now.mark);
}
