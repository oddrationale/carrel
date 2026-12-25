import {
  createPlaceKeeper,
  createPlaceSender,
  type Progress,
  type PlaceStore,
  type UnsavedPlace,
} from '@carrel/client';
import type { MeResponse } from '@carrel/shared';
import { ApiError, api, apiWith, clock, qk } from './api';
import { unsureAnswer } from './unsure-answer';

const PREFIX = 'carrel.place.';
/** Whose browser this is now, for the other tabs, and a mark that is new with each time someone signs in. */
const PERSON = 'carrel.person';

function read(key: string): UnsavedPlace | null {
  try {
    const place = JSON.parse(localStorage.getItem(key) ?? 'null') as UnsavedPlace | null;
    return place?.userId && place.body?.locator ? place : null;
  } catch {
    return null;
  }
}

function kept(): UnsavedPlace[] {
  try {
    return Object.keys(localStorage)
      .filter((key) => key.startsWith(PREFIX))
      .map(read)
      .filter((place) => place !== null);
  } catch {
    return [];
  }
}

const keyOf = ({ body }: UnsavedPlace) =>
  `${PREFIX}${body.locator.editionId}.${body.clientUpdatedAt}`;

/** Other tabs use it too, and nothing can be read and replaced in one go. So each place has a key of its own. */
const store: PlaceStore = {
  all: kept,
  add(place) {
    if (left || checkPerson()) return;
    try {
      localStorage.setItem(keyOf(place), JSON.stringify(place));
    } catch {
      // No room, or not allowed: it is only kept while the page is open.
    }
  },
  remove(place) {
    const key = keyOf(place);
    try {
      if (read(key)?.userId === place.userId) localStorage.removeItem(key);
    } catch {
      /* not allowed */
    }
  },
};

// (Behind the lock screen an iPhone can put the page to sleep as soon as nothing plays.)
const inTime = apiWith(() => ({
  signal: AbortSignal.timeout(15_000),
  keepalive: document.hidden,
}));
const lastRequest = apiWith(() => ({ keepalive: true }));

/** Where the server says they are now, or an error after a while. */
export const readPlace = inTime.progress;

export const placeSender = createPlaceSender({
  read: readPlace,
  write: (editionId, body, leaving) =>
    (leaving ? lastRequest : inTime).putProgress(editionId, body),
});
/** Audiobooks whose waiting place was reached after the connection was lost, and when that was. */
const cuts = new Map<string, number>();
export function setInterrupted(editionId: string, since: number | null) {
  if (since === null) cuts.delete(editionId);
  else cuts.set(editionId, since);
}

let onSaved: ((progress: Progress) => void) | null = null;
/** For the audio player: the server has answered a place, with what counts now. */
export function setPlaceSavedHandler(fn: (progress: Progress) => void) {
  onSaved = fn;
}

/** Reading and listening places on their way to the server. */
export const places = createPlaceKeeper({
  store,
  clock,
  put: (editionId, body, leaving) =>
    placeSender.send(editionId, body, cuts.get(editionId), leaving),
  onOtherPerson: () => leave(),
  onSaved: (progress) => {
    cuts.delete(progress.editionId);
    onSaved?.(progress);
  },
});

let onOtherPerson: (() => void) | null = null;
/** What to do when someone else has signed in, or this person signed out, in another tab. */
export function setOtherPersonHandler(fn: () => void) {
  onOtherPerson = fn;
}

/** The person this tab has told the others. Undefined when this browser doesn't let us keep it. */
let told: string | undefined;
/** This tab still shows someone who isn't here any more. It is about to be loaded again. */
let left = false;

/** Changes when someone signs in or out, in any tab. */
export const mark = () => {
  try {
    return localStorage.getItem(PERSON);
  } catch {
    return null;
  }
};
const personNow = () => mark()?.split(' ')[0] ?? null;
const setPerson = (userId: string) => {
  try {
    localStorage.setItem(PERSON, `${userId} ${Math.random().toString(36).slice(2)}`);
    told = userId;
  } catch {
    told = undefined; // the server still notices
  }
};

/** From now on this tab saves nothing, whatever it is still told, or finds when it closes a book. */
function leave() {
  if (left) return;
  left = true;
  const now = personNow();
  places.forget(now === places.person ? null : now);
  onOtherPerson?.();
}

/** Whether another tab has said that someone else is here now. */
function checkPerson(): boolean {
  if (!told || !places.person || personNow() === told) return false;
  leave();
  return true;
}

/**
 * Who is signed in. The answer can take so long that someone else has signed in meanwhile, here or in another
 * tab. Then it is asked again: it would pass for them, and what is waiting for them would be forgotten.
 */
export async function askMe(ask: () => Promise<MeResponse>): Promise<MeResponse> {
  for (;;) {
    const asked = mark();
    const me = await ask();
    if (mark() === asked || personNow() === me.user.id) return me;
  }
}

/** For everything that shows who is signed in. */
export const meQuery = { queryKey: qk.me, queryFn: () => askMe(api.me) };

/** They have signed in just now. */
export function newSession(userId: string) {
  if (left) return;
  setPerson(userId);
  places.signedIn(userId);
}

/** They are signed in, by an answer of `askMe`. */
export function signedIn(userId: string) {
  if (left || checkPerson() || places.person === userId) return;
  places.signedIn(userId);
  // (With the same mark, if there is one: nobody has signed in.)
  if (personNow() === userId) told = userId;
  else setPerson(userId);
}

export function signedOut() {
  told = undefined;
  places.forget();
  void unsureAnswer.set(null);
  try {
    localStorage.removeItem(PERSON);
  } catch {
    /* it was never there */
  }
}

/** A tab that was closed as the person before can have left something, without hearing that they are gone. */
function tidy() {
  const { person } = places;
  if (left || !person || personNow() !== person) return;
  for (const place of kept()) if (place.userId !== person) store.remove(place);
}

window.addEventListener('storage', (e) => {
  if (e.key === PERSON) checkPerson();
  else if (e.key?.startsWith(PREFIX) && e.newValue) tidy();
});
// (A page that the browser had put aside isn't told.)
window.addEventListener('pageshow', () => checkPerson());
window.addEventListener('online', () => places.wake());
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible' || checkPerson()) return;
  tidy();
  places.wake();
});

/** The place to open a book at. */
export const lookUpPlace = (editionId: string): Promise<Progress | null> =>
  places.lookUp(editionId, () =>
    api.progress(editionId).catch((err: unknown) => {
      if (err instanceof ApiError && err.isNotFound) return null;
      throw err;
    }),
  );
