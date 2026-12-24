import { useFocusEffect } from 'expo-router';
import { useCallback, useState, useSyncExternalStore } from 'react';

import { useSession } from '../session/SessionProvider';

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

/** Renders again when the screen comes back, with where they are by then: `phone.withPlaces`. */
export function usePlacesHere() {
  const [, again] = useState(0);
  useFocusEffect(useCallback(() => again((n) => n + 1), []));
}
