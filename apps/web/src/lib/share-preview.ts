import { useState } from 'react';
import * as preview from '@carrel/client';
import { sameAsSeen, type SharingBook } from '@carrel/client';
import { api } from './api';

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

export const shareAsShown = (
  bookIds: string[],
  shown: Map<string, SharingBook>,
  givenUp?: () => boolean,
) => preview.shareAsShown(api, bookIds, shown, givenUp);
