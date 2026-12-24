import type { BookProgressSummary, BookSummary, CatalogBook } from '@carrel/client';

import type { Phone } from './phone';

/** From here on a book counts as finished, as on the server. */
const FINISHED = 0.995;

/** Where someone was last in a book, and whether they have finished it in any of its editions. */
export type PlaceInBook = BookProgressSummary & { finished: boolean };

/** Of each book on this phone. (Of other books the server knows, not the phone.) */
export function placesHere(
  phone: Pick<Phone, 'downloads' | 'withPlaces'>,
): Map<string, PlaceInBook> {
  const places = new Map<string, PlaceInBook>();
  for (const book of phone.downloads.books())
    for (const { kind, progress } of phone.withPlaces(book).editions) {
      if (!progress) continue;
      const { fraction, label, updatedAt } = progress;
      const known = places.get(book.id);
      const finished = fraction >= FINISHED || !!known?.finished;
      if (!known || Date.parse(known.updatedAt) < Date.parse(updatedAt))
        places.set(book.id, { kind, fraction, label, updatedAt, finished });
      else known.finished = finished;
    }
  return places;
}

/**
 * The books to go on with, the last opened first: those that the server named, if it did, and those on this phone.
 * The newer place counts, wherever it is from. Only books that are in the library.
 */
export function booksToContinue(
  library: readonly CatalogBook[],
  named: readonly BookSummary[] | undefined,
  here: ReadonlyMap<string, PlaceInBook>,
): BookSummary[] {
  const places = new Map<string, PlaceInBook>(here);
  for (const { id, progress } of named ?? []) {
    const known = places.get(id);
    if (progress && !(known && Date.parse(known.updatedAt) > Date.parse(progress.updatedAt)))
      places.set(id, { ...progress, finished: false });
  }
  return library
    .flatMap((book): BookSummary[] => {
      const place = places.get(book.id);
      if (!place) return [];
      const { finished, ...progress } = place;
      return finished ? [] : [{ ...book, progress }];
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
