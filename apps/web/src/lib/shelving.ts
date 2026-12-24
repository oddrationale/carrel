import { SHELF_ADD_MAX } from '@carrel/shared';
import { api, ApiError, errorMessage } from './api';
import { everyBook } from './every-book';
import { plural } from './format';

/** Some went on, and then it failed. */
class PartlyShelved extends Error {
  constructor(
    readonly added: number,
    readonly why: unknown,
  ) {
    super('Some books were added.');
  }
}

/** Puts books on a shelf in one request, or in as few as it takes. Each takes all of its books or none. */
export async function putOnShelf(shelfId: string, bookIds: string[]): Promise<void> {
  for (let i = 0; i < bookIds.length; i += SHELF_ADD_MAX) {
    try {
      await api.addManyToShelf(shelfId, bookIds.slice(i, i + SHELF_ADD_MAX));
    } catch (e) {
      throw i ? new PartlyShelved(i, e) : e;
    }
  }
}

/**
 * What to say when that failed. A book that has gone meanwhile holds up all of them, so those that have are
 * answered too, to be left out of the choice.
 */
export async function whyNotShelved(
  error: unknown,
  bookIds: string[],
): Promise<{ text: string; gone: string[] }> {
  const added = error instanceof PartlyShelved ? error.added : 0;
  const why = error instanceof PartlyShelved ? error.why : error;
  const some = added ? `${added} of ${plural(bookIds.length, 'book')} were added. ` : '';
  if (why instanceof ApiError && why.isNotFound && why.code !== 'server_too_old') {
    const here = await everyBook().catch(() => undefined);
    const ids = new Set(here?.map((b) => b.id));
    const gone = here ? bookIds.filter((id) => !ids.has(id)) : [];
    if (gone.length)
      return {
        text: `${some}${gone.length === 1 ? 'One book isn’t' : `${gone.length} books aren’t`} in your library any more, so ${added ? 'the others weren’t' : 'nothing was'} added. Try again for the rest.`,
        gone,
      };
  }
  return { text: some + errorMessage(why), gone: [] };
}
