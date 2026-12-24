import {
  createPlaceKeeper,
  createServerClock,
  type CarrelClient,
  type PlaceStore,
  type UnsavedPlace,
} from '@carrel/client';
import * as SecureStore from 'expo-secure-store';
import { AppState } from 'react-native';

import { KEYS } from './storage';

/** Without the server no other book can be opened, so there are never many. */
const MOST = 5;

const read = (): UnsavedPlace[] => {
  try {
    const list: unknown = JSON.parse(SecureStore.getItem(KEYS.unsavedPlaces) ?? '[]');
    return Array.isArray(list) ? (list as UnsavedPlace[]) : [];
  } catch {
    return [];
  }
};
const write = (list: UnsavedPlace[]) => {
  try {
    // (At once, not in a moment: Android can end the app as soon as it is in the background.)
    SecureStore.setItem(KEYS.unsavedPlaces, JSON.stringify(list.slice(-MOST)));
  } catch {
    // It is only kept while the app runs.
  }
};
const idOf = (place: UnsavedPlace) => place.body.locator.editionId;

const store: PlaceStore = {
  all: read,
  // (There is only one window here, and it adds nothing older than what it has.)
  add: (place) => write([...read().filter((p) => idOf(p) !== idOf(place)), place]),
  remove(place) {
    const list = read();
    const rest = list.filter(
      (p) => idOf(p) !== idOf(place) || p.body.clientUpdatedAt !== place.body.clientUpdatedAt,
    );
    if (rest.length < list.length) write(rest);
  },
};

let client: CarrelClient | null = null;
let server: string | null = null;

export const clock = createServerClock();

/** The reading places of ebooks. (The audio player has its own.) */
export const places = createPlaceKeeper({
  store,
  clock,
  put: async (editionId, body) => {
    if (!client) throw new Error('Not signed in');
    return client.putProgress(editionId, body);
  },
});

/** Before anything asks for a place: what was kept has to be sent, or known, by then. */
export function placesSignedIn(userId: string, using: CarrelClient, serverUrl: string) {
  client = using;
  if (server !== serverUrl) clock.reset();
  server = serverUrl;
  places.signedIn(userId);
}

AppState.addEventListener('change', (state) => {
  if (state === 'active') places.wake();
});
