import {
  createPlaceKeeper,
  type Progress,
  type PlaceStore,
  type UnsavedPlace,
} from '@carrel/client';
import { ApiError, api, apiWith, clock } from './api';

const PREFIX = 'carrel.place.';
/** Whose browser this is now, for the other tabs. */
const PERSON = 'carrel.person';

function read(key: string): UnsavedPlace | null {
  try {
    const place = JSON.parse(localStorage.getItem(key) ?? 'null') as UnsavedPlace | null;
    return place?.userId && place.body?.locator ? place : null;
  } catch {
    return null;
  }
}

function kept(): [key: string, place: UnsavedPlace][] {
  try {
    return Object.keys(localStorage)
      .filter((key) => key.startsWith(PREFIX))
      .map((key) => [key, read(key)] as const)
      .filter((entry): entry is [string, UnsavedPlace] => entry[1] !== null);
  } catch {
    return [];
  }
}

/** Those of this person for this edition from up to then, except the one with this key. */
function clean({ userId, body }: UnsavedPlace, but?: string) {
  for (const [key, place] of kept())
    if (
      key !== but &&
      place.userId === userId &&
      place.body.locator.editionId === body.locator.editionId &&
      place.body.clientUpdatedAt <= body.clientUpdatedAt
    )
      localStorage.removeItem(key);
}

/**
 * Other tabs use it too, and nothing can be read and replaced in one go. So nothing is replaced: each place
 * has a key of its own, with its time, and older ones are taken away.
 */
const store: PlaceStore = {
  all: () => kept().map(([, place]) => place),
  set(place) {
    const key = `${PREFIX}${place.body.locator.editionId}.${place.body.clientUpdatedAt}`;
    try {
      localStorage.setItem(key, JSON.stringify(place));
    } catch {
      return; // no room, or not allowed: it is only kept while the page is open
    }
    clean(place, key);
  },
  remove: (place) => clean(place),
};

const sender = apiWith(() => ({ signal: AbortSignal.timeout(15_000) }));
const lastSender = apiWith(() => ({ keepalive: true }));

/** The reading places of ebooks. (The audio player has its own, which also watches for other devices.) */
export const places = createPlaceKeeper({
  store,
  clock,
  put: (editionId, body, leaving) => (leaving ? lastSender : sender).putProgress(editionId, body),
  onOtherPerson: () => leave(),
});

let onOtherPerson: (() => void) | null = null;
/** What to do when someone else has signed in, or this person signed out, in another tab. */
export function setOtherPersonHandler(fn: () => void) {
  onOtherPerson = fn;
}

/** Undefined when this browser doesn't let us keep it. */
let told: string | undefined;
const personNow = () => {
  try {
    return localStorage.getItem(PERSON);
  } catch {
    return null;
  }
};

/** This tab still shows someone who isn't signed in here any more. From now on it saves nothing. */
function leave() {
  const now = personNow();
  places.forget(now === places.person ? null : now);
  told = undefined;
  onOtherPerson?.();
}

/** Whether another tab has said that someone else is here now. */
function checkPerson(): boolean {
  if (!told || !places.person || personNow() === told) return false;
  leave();
  return true;
}

export function signedIn(userId: string) {
  if (places.person === userId) return void checkPerson();
  places.signedIn(userId);
  try {
    localStorage.setItem(PERSON, userId);
    told = userId;
  } catch {
    told = undefined; // the server still notices
  }
}

export function signedOut() {
  told = undefined;
  places.forget();
  try {
    localStorage.removeItem(PERSON);
  } catch {
    /* it was never there */
  }
}

window.addEventListener('storage', (e) => {
  if (e.key === PERSON) checkPerson();
});
// (A page that the browser had put aside isn't told.)
window.addEventListener('pageshow', () => checkPerson());
window.addEventListener('online', () => places.wake());
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && !checkPerson()) places.wake();
});

/** The place to open a book at. */
export const lookUpPlace = (editionId: string): Promise<Progress | null> =>
  places.lookUp(editionId, () =>
    api.progress(editionId).catch((err: unknown) => {
      if (err instanceof ApiError && err.isNotFound && err.code !== 'server_too_old') return null;
      throw err;
    }),
  );
