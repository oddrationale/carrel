import {
  splitEditions,
  type BookDetail,
  type CarrelClient,
  type Edition,
  type UnsavedPlace,
} from '@carrel/client';
import * as SecureStore from 'expo-secure-store';
import { useFocusEffect } from 'expo-router';
import { useCallback, useState, useSyncExternalStore } from 'react';
import { AppState } from 'react-native';

import { readable } from '../lib/read-edition';
import { KEYS } from '../lib/storage';
import { createDownloads } from './downloads';
import { phoneDisk } from './phone-disk';
import { createPlaceFile } from './place-file';
import { remoteOf } from './remote';
import { whyItFailed } from './why';

/** Books and places on this phone, for whoever is signed in. */
let person: string | null = null;

/** Until 0.12 the places that the server didn't have yet were with the sign-in. */
const before = {
  take(): UnsavedPlace[] {
    try {
      const list: unknown = JSON.parse(SecureStore.getItem(KEYS.unsavedPlaces) ?? '[]');
      return Array.isArray(list) ? (list as UnsavedPlace[]) : [];
    } catch {
      return [];
    }
  },
  clear: () => void SecureStore.deleteItemAsync(KEYS.unsavedPlaces).catch(() => {}),
};

let onFull: (() => void) | null = null;
/** Where a person is told that their place can't be kept. */
export const setOnPhoneFull = (tell: (() => void) | null) => void (onFull = tell);

export const placeFile = createPlaceFile(phoneDisk, { before, onFull: () => onFull?.() });
export const offline = createDownloads({ disk: phoneDisk, why: whyItFailed, onBook: heardPlaces });

/** What the server says about a book has its places too. */
function heardPlaces(book: BookDetail) {
  if (!person) return;
  for (const { progress } of book.editions) if (progress) placeFile.heard(person, progress);
}

/** The server has answered about a book. */
export function heardBook(book: BookDetail) {
  heardPlaces(book);
  offline.saw(book);
}

/** The book with the places of this phone, where those are later than what the server said. */
export function withPlaces(book: BookDetail): BookDetail {
  const who = person;
  if (!who) return book;
  let changed = false;
  const editions = book.editions.map((e) => {
    const here = placeFile.last(who, e.id);
    if (!here || (e.progress && Date.parse(e.progress.updatedAt) >= Date.parse(here.updatedAt)))
      return e;
    changed = true;
    return { ...e, progress: here };
  });
  return changed ? { ...book, editions } : book;
}

/** With a `client`, or without one when they have to sign in again: what is on the phone still opens. */
export function phoneSignedIn(
  userId: string,
  server: { client: CarrelClient; url: string; headers: () => Record<string, string> } | null,
) {
  person = userId;
  placeFile.signedIn(userId);
  offline.signedIn(userId, server && remoteOf(server.client, server.url, server.headers));
}

/** They have signed out: nothing of theirs stays. */
export function phoneSignedOut() {
  person = null;
  placeFile.forget();
  offline.forget();
}

/** What others who have signed in on this phone left here, in bytes. It waits for them. Null: nothing. */
export function leftByOthers(): number | null {
  const size = offline.others();
  return size === null && placeFile.hasOthers ? 0 : size;
}

export function removeWhatOthersLeft() {
  offline.removeOthers();
  placeFile.removeOthers();
}

/** Also those on their way. */
export const hasBooks = () => offline.books().length > 0;

AppState.addEventListener('change', (state) => {
  if (state === 'active') offline.wake();
});

/** Renders again whenever something about the downloads changes. */
export function useOffline() {
  useSyncExternalStore(offline.subscribe, () => offline.revision);
  return offline;
}

export function useOfflineCovers() {
  useSyncExternalStore(offline.subscribe, () => offline.coverRevision);
}

/** Renders again when the screen comes back, with where they are by then: withPlaces. */
export function usePlacesHere() {
  const [, again] = useState(0);
  useFocusEffect(useCallback(() => again((n) => n + 1), []));
}

/** Which editions can be put on the phone. */
export const downloadable = (book: BookDetail): Edition[] =>
  splitEditions(book.editions).book.filter(readable);

/** What a book takes on the phone, and how it stands. */
export function onPhone(book: Pick<BookDetail, 'editions'>) {
  const states = book.editions.flatMap((e) => offline.state(e.id) ?? []);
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
