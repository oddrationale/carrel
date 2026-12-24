import { placeInBook, type BookSummary, type CatalogBook, type PlaceInBook } from '@carrel/client';

import type { At } from './library-view';
import type { Asked, Phone } from './phone';

/** `before`: they have finished the book in a place that isn't among these, as far as this phone knows. */
export type PlaceHere = PlaceInBook & { before?: boolean };

/**
 * Of each book on this phone. (Of other books the server knows, not the phone.) `beside`: only those that the answer
 * to that can be without.
 */
export function placesHere(
  phone: Pick<Phone, 'downloads' | 'withPlaces' | 'isNewTo'>,
  beside?: Asked,
): Map<string, PlaceHere> {
  const places = new Map<string, PlaceHere>();
  for (const book of phone.downloads.books()) {
    const { editions } = phone.withPlaces(book);
    const place = placeInBook(
      beside
        ? editions.map((e) => {
            const { progress, ...unread } = e;
            return progress && !phone.isNewTo(beside, progress) ? unread : e;
          })
        : editions,
    );
    if (!place) continue;
    const before = !place.finished && !!placeInBook(editions)?.finished;
    places.set(book.id, before ? { ...place, before } : place);
  }
  return places;
}

/**
 * The books to go on with, the last opened first. Those are the ones that the server named: it also knows what was
 * finished elsewhere. What it couldn't know (`here`, by `placesHere` beside its answer) counts too, when it is newer.
 * Without an answer it goes by all places on this phone. Only books that are in the library.
 */
export function booksToContinue(
  library: readonly CatalogBook[],
  named: readonly BookSummary[] | undefined,
  here: ReadonlyMap<string, PlaceHere>,
): BookSummary[] {
  const places = new Map<string, PlaceInBook>();
  // (One that the server names isn't finished by what it knew, whatever this phone thought before.)
  for (const [id, { before, ...place }] of here)
    places.set(id, before ? { ...place, finished: true } : place);
  for (const { id, progress } of named ?? []) {
    if (!progress) continue;
    const known = here.get(id);
    const newer = known && Date.parse(known.updatedAt) > Date.parse(progress.updatedAt);
    places.set(id, { ...(newer ? known : progress), finished: !!known?.finished });
  }
  return goOnWith(library, places);
}

/** The same from where they were last in each book, when all of that is known. */
export function goOnWith(
  library: readonly CatalogBook[],
  places: ReadonlyMap<string, PlaceInBook>,
): BookSummary[] {
  return library
    .flatMap((book): BookSummary[] => {
      const place = places.get(book.id);
      if (!place) return [];
      const { finished, kind, fraction, label, updatedAt } = place;
      return finished ? [] : [{ ...book, progress: { kind, fraction, label, updatedAt } }];
    })
    .sort((a, b) => Date.parse(b.progress!.updatedAt) - Date.parse(a.progress!.updatedAt))
    .slice(0, 10);
}

/** "10:12 AM", "yesterday, 10:12 AM", "December 5" */
export function asOf(at: number, now = Date.now()): string {
  const then = new Date(at);
  const startOf = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((startOf(new Date(now)) - startOf(then)) / 86_400_000);
  const time = then.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  if (days <= 0) return time;
  if (days === 1) return `yesterday, ${time}`;
  return then.toLocaleDateString('en-US', { month: 'long', day: 'numeric' });
}

/**
 * How far down a list of equal rows is after it changed, so that what was at the top of the screen still is. At its
 * very top it stays there: what is new shows.
 */
export function offsetAfter(
  before: readonly ({ id: string } | undefined)[],
  after: readonly ({ id: string } | undefined)[],
  { offset, row, columns }: { offset: number; row: number; columns: number },
): number {
  if (offset < row / 2) return offset;
  const top = Math.floor(offset / row);
  // (What was there may be gone: then what came after it.)
  for (let i = top * columns; i < before.length && i < (top + 8) * columns; i++) {
    const id = before[i]?.id;
    if (!id) return offset;
    if (after[i]?.id === id) return offset;
    const at = after.findIndex((b) => b?.id === id);
    if (at >= 0) return offset + (Math.floor(at / columns) - Math.floor(i / columns)) * row;
  }
  return offset;
}

/** `start`: how far down the page is when the first book is right under what stays at the top. */
export const atOf = (offset: number, start: number): At =>
  // (At the very top one hasn't gone anywhere, also where the books begin there.)
  offset > 0 && offset >= start
    ? { y: offset - start, inBooks: true }
    : { y: Math.max(0, offset), inBooks: false };
export const offsetOf = (at: At, start: number): number =>
  at.inBooks ? start + at.y : Math.min(at.y, start);

/** Above the books: when what is above them gets shorter (`start`), what is on screen moves up with them. */
export const offsetAbove = (offset: number, was: number, start: number): number =>
  Math.max(0, offset - Math.max(0, was - start));

/** How far down it is after the layout changed, with the same books at the top. */
export function offsetInLayout(
  offset: number,
  was: { row: number; columns: number },
  now: { row: number; columns: number },
): number {
  const first = Math.floor(offset / was.row) * was.columns;
  return Math.floor(first / now.columns) * now.row;
}
