import * as shelving from '@carrel/client';
import { api, errorMessage } from './api';

/** Puts books on a shelf in one request, or in as few as it takes. Each takes all of its books or none. */
export const putOnShelf = (shelfId: string, bookIds: string[]) =>
  shelving.putOnShelf(api, shelfId, bookIds);

/** What to say when that failed, and which of the books have gone meanwhile. */
export const whyNotShelved = (error: unknown, bookIds: string[]) =>
  shelving.whyNotShelved(api, error, bookIds, (e) => errorMessage(e));
