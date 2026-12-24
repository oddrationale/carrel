import {
  createPlaceKeeper,
  createServerClock,
  type CarrelClient,
  type PlaceKeeper,
} from '@carrel/client';
import { AppState } from 'react-native';

import { placeFile } from '../offline';

let client: CarrelClient | null = null;
let server: string | null = null;

export const clock = createServerClock();

/** The reading places of ebooks. (The audio player has its own.) */
export const places: PlaceKeeper = createPlaceKeeper({
  store: placeFile.store,
  clock,
  put: async (editionId, body) => {
    if (!client) throw new Error('Not signed in');
    return client.putProgress(editionId, body);
  },
  onSaved: (progress) => {
    if (places.person) placeFile.heard(places.person, progress, true);
  },
});

/** Before anything asks for a place: what was kept has to be sent, or known, by then. */
export function placesSignedIn(userId: string, using: CarrelClient, serverUrl: string) {
  client = using;
  if (server !== serverUrl) clock.reset();
  server = serverUrl;
  // The same person again, whose session had ended.
  if (places.person === userId) places.wake();
  else places.signedIn(userId);
}

AppState.addEventListener('change', (state) => {
  if (state === 'active') places.wake();
});
