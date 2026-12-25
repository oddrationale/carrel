import { SHELF_ADD_MAX } from '@carrel/shared';
import { loadBookPages } from './book-pages.js';
import { ApiError, type CarrelClient } from './index.js';

/** Of some that were chosen for a shared shelf: by the lists they aren't shared, but the server says they are. */
export const sharedElsewhere = (n: number): string =>
  n === 1 ? 'One of them is shared already.' : `${n} of them are shared already.`;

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
export async function putOnShelf(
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
 * What to say when that failed. A book that has gone meanwhile holds up all of them, so those that have are
 * answered too, to be left out of the choice. `notShared`: one of them isn't shared, or not any more, and it is a shared
 * shelf.
 */
export async function whyNotShelved(
  client: Pick<CarrelClient, 'books'>,
  error: unknown,
  bookIds: string[],
  message: (error: unknown) => string,
): Promise<{ text: string; gone: string[]; notShared: boolean }> {
  const added = error instanceof PartlyShelved ? error.added : 0;
  const why = error instanceof PartlyShelved ? error.why : error;
  const some = added ? `${added} of ${bookIds.length} books were added. ` : '';
  if (why instanceof ApiError && why.isNotFound && why.code !== 'server_too_old') {
    const here = await loadBookPages((offset, limit) => client.books({ offset, limit })).catch(
      () => undefined,
    );
    const ids = new Set(here?.map((b) => b.id));
    const gone = here ? bookIds.filter((id) => !ids.has(id)) : [];
    if (gone.length)
      return {
        text: `${some}${gone.length === 1 ? 'One book isn’t' : `${gone.length} books aren’t`} in your library any more, so ${added ? 'the others weren’t' : 'nothing was'} added. Try again for the rest.`,
        gone,
        notShared: false,
      };
  }
  const notShared = why instanceof ApiError && why.code === 'not_shared';
  return { text: some + message(why), gone: [], notShared };
}
