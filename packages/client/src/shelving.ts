import { SHELF_ADD_MAX } from '@carrel/shared';
import { loadBookPages } from './book-pages.js';
import { ApiError, type CarrelClient } from './index.js';
import type { BooksShared } from './share-books.js';
import type { SharingBook } from './share-preview.js';

const books = (n: number) => (n === 1 ? '1 book' : `${n} books`);

/** Some went on, and then it failed. */
class PartlyShelved extends Error {
  constructor(
    readonly added: number,
    readonly why: unknown,
  ) {
    super('Some books were added.');
  }
}

/** From this level on, the server takes several books for a shelf at once. */
const TAKES_MANY = 19;

/**
 * Puts books on a shelf in one request, or in as few as it takes. Each takes all of its books or none. An older server
 * takes them one by one.
 */
async function putOnShelf(
  client: Pick<CarrelClient, 'addManyToShelf' | 'addToShelf' | 'serverLevel'>,
  shelfId: string,
  bookIds: string[],
): Promise<void> {
  // (Not known before the first answer.)
  const tooOld = () => (client.serverLevel() ?? TAKES_MANY) < TAKES_MANY;
  let added = 0;
  try {
    while (added < bookIds.length) {
      if (tooOld()) {
        await client.addToShelf(shelfId, bookIds[added]!);
        added++;
        continue;
      }
      const some = bookIds.slice(added, added + SHELF_ADD_MAX);
      try {
        await client.addManyToShelf(shelfId, some);
      } catch (e) {
        if (tooOld()) continue;
        throw e;
      }
      added += some.length;
    }
  } catch (e) {
    throw added ? new PartlyShelved(added, e) : e;
  }
}

/**
 * Puts these books on a shelf, and says how it went. `shared`: how many of them were shared for it a moment ago.
 * `gone`: a book that has gone meanwhile holds up all of them, so those that have are answered, to be left out.
 */
export async function shelve(
  client: Pick<CarrelClient, 'addManyToShelf' | 'addToShelf' | 'serverLevel' | 'books'>,
  shelf: { id: string; name: string },
  bookIds: string[],
  shared: number,
  message: (error: unknown) => string,
): Promise<{ done: boolean; text: string; gone: string[] }> {
  try {
    await putOnShelf(client, shelf.id, bookIds);
    return {
      done: true,
      text: `Added to ${shelf.name}.${shared ? ` Shared ${books(shared)}.` : ''}`,
      gone: [],
    };
  } catch (error) {
    const added = error instanceof PartlyShelved ? error.added : 0;
    const why = error instanceof PartlyShelved ? error.why : error;
    const so = [
      shared && `Shared ${books(shared)}, but can’t add to the shelf.`,
      added && `${added} of ${bookIds.length} books were added.`,
    ];
    let gone: string[] = [];
    if (why instanceof ApiError && why.isNotFound && why.code !== 'server_too_old') {
      const here = await loadBookPages((offset, limit) => client.books({ offset, limit })).catch(
        () => undefined,
      );
      const ids = new Set(here?.map((b) => b.id));
      gone = here ? bookIds.filter((id) => !ids.has(id)) : [];
    }
    const text = gone.length
      ? `${gone.length === 1 ? '1 book is' : `${gone.length} books are`} no longer in your library. Try again to add the others.`
      : message(why);
    return { done: false, text: [...so, text].filter(Boolean).join(' '), gone };
  }
}

/**
 * Of books that are to go on a shared shelf: those to be shared first, and those that are shared already. None are to
 * be shared until the server has said what others will see. An older one never can (`null`).
 */
export function forShelf(
  bookIds: string[],
  shown: ReadonlyMap<string, SharingBook> | null | undefined,
): { toShare: string[]; already: string[] } {
  const isAlready = (id: string) => !!shown?.get(id)?.already;
  return {
    toShare: bookIds.filter((id) => shown?.has(id) && !isAlready(id) && !shown.get(id)!.cannot),
    already: bookIds.filter(isAlready),
  };
}

/** How many weren't shared before, from somewhere else. */
export const newlyShared = ({ done, already }: Pick<BooksShared, 'done' | 'already'>): number =>
  done.filter((id) => !already.includes(id)).length;

/** After someone shared books for a shelf, and then left it at that. */
export const notAdded = (shared: number, shelf: string): string =>
  `Shared ${books(shared)}, but didn’t add to ${shelf}.`;
