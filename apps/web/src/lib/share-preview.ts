import { useEffect, useRef, useState } from 'react';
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

/**
 * What a press is about is settled when it begins: what is under the finger can be another list by the time it lifts,
 * and the browser takes that for a click on it. Says whether the click that has come began on this list. (One from a
 * screen reader has no beginning.)
 */
export function usePressOn<T>(shown: T): (now: T) => boolean {
  const began = useRef<{ shown: T } | undefined>(undefined);
  useEffect(() => {
    const note = () => void (began.current = { shown });
    // (All over: a press on a button that is off goes to what is behind it, and the button can be on when it ends.)
    document.addEventListener('pointerdown', note, true);
    document.addEventListener('keydown', note, true);
    return () => {
      document.removeEventListener('pointerdown', note, true);
      document.removeEventListener('keydown', note, true);
    };
  }, [shown]);
  return (now) => {
    const on = began.current;
    began.current = undefined;
    return !on || on.shown === now;
  };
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
