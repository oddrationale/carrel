import { useFocusEffect } from 'expo-router';
import { useCallback, useState, useSyncExternalStore } from 'react';

import { useSession } from '../session/SessionProvider';
import { onPhone } from '.';

/** The downloads of whoever is signed in. Renders again whenever something about them changes. */
export function useOffline() {
  const { downloads } = useSession().phone;
  useSyncExternalStore(downloads.subscribe, () => downloads.revision);
  return downloads;
}

export function useOfflineCovers() {
  const { downloads } = useSession().phone;
  useSyncExternalStore(downloads.subscribe, () => downloads.coverRevision);
  return downloads;
}

/**
 * While the server can't be reached: whether a book opens from this phone. Otherwise undefined. (Renders again only
 * when that changes: it is for every book in a long list.)
 */
export function useOpensHere(bookId: string | undefined): boolean | undefined {
  const { catalog, downloads } = useSession().phone;
  const away = useSyncExternalStore(catalog.subscribe, () => catalog.reachable === false);
  return useSyncExternalStore(downloads.subscribe, () => {
    if (!away || bookId === undefined) return undefined;
    const book = downloads.book(bookId);
    return !!book && onPhone(downloads, book).ready;
  });
}

/** Renders again when the screen comes back, with where they are by then: `phone.withPlaces`. */
export function usePlacesHere() {
  const [, again] = useState(0);
  useFocusEffect(useCallback(() => again((n) => n + 1), []));
}
