import {
  createPlaceKeeper,
  type Progress,
  type PlaceStore,
  type UnsavedPlace,
} from '@carrel/client';
import { ApiError, api, apiWith } from './api';

const PREFIX = 'carrel.place.';
const keyOf = (place: UnsavedPlace) => PREFIX + place.body.locator.editionId;

function read(key: string): UnsavedPlace | null {
  try {
    const place = JSON.parse(localStorage.getItem(key) ?? 'null') as UnsavedPlace | null;
    return place?.userId && place.body?.locator ? place : null;
  } catch {
    return null;
  }
}

/** (Read anew each time: another tab may have changed it.) */
const store: PlaceStore = {
  all() {
    try {
      const keys = Object.keys(localStorage).filter((key) => key.startsWith(PREFIX));
      return keys.map(read).filter((place) => place !== null);
    } catch {
      return [];
    }
  },
  set(place) {
    try {
      localStorage.setItem(keyOf(place), JSON.stringify(place));
    } catch {
      /* no room, or not allowed: it is only kept while the page is open */
    }
  },
  remove(place) {
    const now = read(keyOf(place));
    if (now && now.body.clientUpdatedAt === place.body.clientUpdatedAt)
      localStorage.removeItem(keyOf(place));
  },
};

const sender = apiWith(() => ({ signal: AbortSignal.timeout(15_000) }));
const lastSender = apiWith(() => ({ keepalive: true }));

/** The reading places of ebooks. (The audio player has its own, which also watches for other devices.) */
export const places = createPlaceKeeper({
  store,
  put: (editionId, body, leaving) => (leaving ? lastSender : sender).putProgress(editionId, body),
});

window.addEventListener('online', () => places.wake());
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') places.wake();
});

/** The place to open a book at. */
export const lookUpPlace = (editionId: string): Promise<Progress | null> =>
  places.lookUp(editionId, () =>
    api.progress(editionId).catch((err: unknown) => {
      if (err instanceof ApiError && err.isNotFound && err.code !== 'server_too_old') return null;
      throw err;
    }),
  );
