import {
  finishedAt,
  type BookProgressSummary,
  type LibraryPlace,
  type PlaceInBook,
  type Progress,
} from '@carrel/client';

import type { Disk } from './disk';
import type { InBook } from './place-file';
import { SmallFile } from './small-file';

/** Where they were last in each book, as the server last told all of it. */
export interface ToldPlaces {
  items: readonly LibraryPlace[];
  /** When it was asked, by its own clock. */
  at: number;
  /** The editions with a place that it didn't have yet then. */
  waiting: ReadonlySet<string>;
}

interface Kept {
  /** Null: the server is too old to tell them. */
  items: LibraryPlace[] | null;
  at: number;
  waiting: string[];
}

export type ToldPlacesKeeper = ReturnType<typeof createToldPlaces>;

const isPlace = (p: unknown): p is LibraryPlace => {
  const { bookId, kind, fraction, label, updatedAt } = (p ?? {}) as Partial<LibraryPlace>;
  return (
    typeof bookId === 'string' &&
    typeof kind === 'string' &&
    typeof fraction === 'number' &&
    typeof label === 'string' &&
    !Number.isNaN(Date.parse(updatedAt ?? ''))
  );
};

/**
 * Keeps that answer on the phone, beside how they look at their library (`folder`), so that it goes with that. It is
 * only a copy: where the phone can't keep it, it is asked for again.
 */
export function createToldPlaces(disk: Disk, folder: string | null) {
  const file = new SmallFile<Kept>(disk, `${folder}/told`);
  const listeners = new Set<() => void>();
  let now: ToldPlaces | null | undefined;
  /** What is in the file, but for when it was asked. */
  let kept = '';
  /** Of the questions: an earlier one can be answered later. */
  let asked = 0;
  let answered = 0;

  const read = (): ToldPlaces | null => {
    if (now !== undefined) return now;
    const [found] = folder === null ? [] : file.look();
    now = null;
    if (found && Array.isArray(found.items) && typeof found.at === 'number') {
      const waiting = Array.isArray(found.waiting) ? found.waiting : [];
      now = { items: found.items.filter(isPlace), at: found.at, waiting: new Set(waiting) };
      kept = JSON.stringify([found.items, waiting]);
    }
    return now;
  };

  return {
    get now() {
      return read();
    },
    /** Before the server is asked. Returns how to say what it answered. Null: it is too old to. */
    asking() {
      const mine = ++asked;
      return (answer: ToldPlaces | null) => {
        if (mine < answered) return;
        answered = mine;
        const before = read();
        if (!answer && !before) return;
        now = answer;
        const items = answer && [...answer.items];
        const waiting = [...(answer?.waiting ?? [])];
        const next = JSON.stringify([items, waiting]);
        // (The same again is still right by when it was asked first: nothing has come to the server since.)
        if (next !== kept && folder !== null) {
          try {
            file.write({ items, at: answer?.at ?? 0, waiting });
            kept = next;
          } catch {
            // (A full phone.) It is asked for again at the next start.
          }
        }
        for (const listener of listeners) listener();
      };
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}

/** The place of an edition on this phone. `unsent`: the server doesn't have it yet. */
export type PlaceFromHere = Pick<InBook, 'bookId' | 'kind'> & {
  progress: Progress;
  unsent: boolean;
};

const timeOf = (p: { updatedAt: string }) => Date.parse(p.updatedAt);

/**
 * Where they were last in each book: what the server told, but for the places of this phone (`here`) that it couldn't
 * know when it was asked. One that hasn't been sent yet always counts. Any other gives way to a later one.
 */
export function placesInBooks(
  told: ToldPlaces,
  here: readonly PlaceFromHere[],
): Map<string, PlaceInBook> {
  const places = new Map<string, PlaceInBook>();
  for (const { bookId, ...place } of told.items) places.set(bookId, place);
  const byBook = new Map<string, PlaceFromHere[]>();
  for (const place of here) {
    const others = byBook.get(place.bookId);
    if (others) others.push(place);
    else byBook.set(place.bookId, [place]);
  }
  for (const [bookId, mine] of byBook) {
    const isNew = ({ progress, unsent }: PlaceFromHere) =>
      unsent || told.waiting.has(progress.editionId) || timeOf(progress) >= told.at;
    const news = mine.filter(isNew);
    if (!news.length) continue;
    const last = news.reduce((a, b) => (timeOf(b.progress) > timeOf(a.progress) ? b : a));
    const theirs = places.get(bookId);
    const finishedHere = news.some((p) => finishedAt(p.progress.fraction));
    if (theirs && !last.unsent && timeOf(theirs) > timeOf(last.progress)) {
      places.set(bookId, { ...theirs, finished: theirs.finished || finishedHere });
      continue;
    }
    // The server says that they had finished it. That stays so, unless it was where they have gone on from here.
    const inAnother = mine.some((p) => !isNew(p) && finishedAt(p.progress.fraction));
    const wentOn =
      !!theirs && finishedAt(theirs.fraction) && news.some((p) => p.kind === theirs.kind);
    const { fraction, label, updatedAt } = last.progress;
    const place: BookProgressSummary = { kind: last.kind, fraction, label, updatedAt };
    const finished = finishedHere || (!!theirs?.finished && (inAnother || !wentOn));
    places.set(bookId, { ...place, finished });
  }
  return places;
}
