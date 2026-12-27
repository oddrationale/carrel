import {
  readable,
  splitEditions,
  type BookDetail,
  type CarrelClient,
  type Edition,
  type UnsavedPlace,
} from '@carrel/client';
import { uuid } from 'expo';
import { Image } from 'expo-image';
import * as SecureStore from 'expo-secure-store';
import { AppState } from 'react-native';

import { KEYS } from '../lib/storage';
import { unsureAnswer } from '../lib/unsureAnswer';
import { androidCarrier } from './android-carrier';
import type { Downloads } from './downloads';
import type { LibraryView } from './library-view';
import { openPhone, type Phone } from './phone';
import { phoneDisk } from './phone-disk';
import type { PlacesBefore } from './place-file';
import { remoteOf } from './remote';

export type { Phone } from './phone';

/**
 * Until 0.14 the places that the server didn't have yet were with the sign-in. They still are where nobody has signed in
 * since.
 */
const before: PlacesBefore = {
  take() {
    let text: string | null;
    try {
      text = SecureStore.getItem(KEYS.unsavedPlaces);
    } catch {
      return null;
    }
    try {
      const list: unknown = JSON.parse(text ?? '[]');
      return Array.isArray(list) ? (list as UnsavedPlace[]) : [];
    } catch {
      return [];
    }
  },
  clear: () => SecureStore.setItem(KEYS.unsavedPlaces, '[]'),
};

/** Until 0.17 the layout and the order of the books were one for everyone. */
const viewBefore = (): Partial<LibraryView> => {
  try {
    return {
      layout: SecureStore.getItem(KEYS.booksView) as LibraryView['layout'],
      sort: SecureStore.getItem(KEYS.booksSort) as LibraryView['sort'],
    };
  } catch {
    return {};
  }
};

let onFull: (() => void) | null = null;
/** Where a person is told that their place can't be kept. */
export const setOnPhoneFull = (tell: (() => void) | null) => void (onFull = tell);

/** When nobody is signed in. */
export const nobodysPhone = openPhone({ disk: phoneDisk, userId: null });

/** The one that is open. Only to close it, and to wake it up: everything else is given the one it works with. */
let phone = nobodysPhone;

/** What is on this phone for this person. The one of whoever was signed in before is closed. */
export function phoneOf(userId: string): Phone {
  if (phone.userId === userId) return phone;
  phone.close();
  phone = openPhone({
    disk: phoneDisk,
    userId,
    before,
    carrier: androidCarrier,
    onFull: () => onFull?.(),
    emptyImages: () => Promise.all([Image.clearDiskCache(), Image.clearMemoryCache()]),
    viewBefore,
    unsure: unsureAnswer,
    newId: () => uuid.v4(),
  });
  return phone;
}

/** Whether nobody else has signed in since. */
export const isOpen = (which: Phone) => phone === which;

/** Nobody is signed in any more. */
export function closePhone(which: Phone) {
  which.close();
  if (phone === which) phone = nobodysPhone;
}

export const connectionOf = (
  client: CarrelClient,
  url: string,
  headers: () => Record<string, string>,
) => ({ client, url, remote: remoteOf(client, url, headers) });

AppState.addEventListener('change', (state) => {
  if (state === 'active') phone.wake();
  else phone.view.flush();
});

/** A request couldn't get through to the server: the library finds out whether it still can. */
export function askedInVain() {
  if (phone.catalog.reachable) phone.catalog.refreshNow();
}

/** Which editions can be put on the phone. */
export const downloadable = (book: BookDetail): Edition[] =>
  splitEditions(book.editions).book.filter((e) => e.kind === 'audiobook' || readable(e));

/** What a book takes on the phone, and how it stands. */
export function onPhone(downloads: Downloads, book: Pick<BookDetail, 'editions'>) {
  const states = book.editions.flatMap((e) => downloads.state(e.id) ?? []);
  const coming = states.flatMap((s) => (s.coming ? [s.coming] : []));
  return {
    any: states.length > 0,
    ready: states.some((s) => s.ready),
    bytes: states.reduce((n, s) => n + s.bytes, 0),
    /** The one to tell about: what goes wrong first. */
    coming:
      coming.find((c) => c.step === 'problem') ??
      coming.find((c) => c.step === 'running') ??
      coming[0],
    done: coming.reduce((n, c) => n + c.done, 0),
    total: coming.reduce((n, c) => n + c.total, 0),
  };
}
