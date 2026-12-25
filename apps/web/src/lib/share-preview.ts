import { useState } from 'react';
import * as preview from '@carrel/client';
import { sameAsSeen, type SharingBook } from '@carrel/client';
import { api, invalidateLibrary } from './api';
import { howSure } from './how-sure';

export {
  CHANGED_SINCE,
  changedSince,
  LOOK_AGAIN,
  sameAsSeen,
  type SharingBook,
} from '@carrel/client';

/**
 * How a list of what others will see is read: again each time it's opened, since it says how things are now, but not
 * by itself while it's on screen. A list that changes under someone's eyes would take a yes that was about another one.
 */
export const PREVIEW_QUERY = {
  retry: false,
  gcTime: 0,
  refetchOnWindowFocus: false,
  refetchOnReconnect: false,
} as const;

export const lookAtSharing = (bookIds: string[]) => preview.lookAtSharing(api, bookIds);

/** Whether the list, read again, says something else about a book that it showed before. And that this was seen. */
export function useReadDifferently(shown: Map<string, SharingBook> | undefined) {
  const [before, setBefore] = useState(shown);
  const [differs, setDiffers] = useState(false);
  if (shown && shown !== before) {
    setBefore(shown);
    if (
      before &&
      [...shown].some(([id, book]) => before.has(id) && !sameAsSeen(book, before.get(id)))
    )
      setDiffers(true);
  }
  return [differs, () => setDiffers(false)] as const;
}

/** Shares these books, as long as they are still what was `shown`. Without that, it stops sharing them. */
export const shareBooks = (
  bookIds: string[],
  shown: ReadonlyMap<string, SharingBook> | undefined,
  how: { onProgress?: (done: number) => void; stopped?: () => boolean } = {},
) =>
  preview.shareBooks(api, bookIds, !!shown, {
    shown,
    change: howSure.change,
    onLate: () => void invalidateLibrary(),
    onProgress: () => {},
    stopped: () => false,
    ...how,
  });
