import {
  ApiError,
  createHowSure,
  createPlaceKeeper,
  createPlaceSender,
  createServerClock,
  type Answer,
  type AnswerStore,
  type BookDetail,
  type CarrelClient,
  type LibrarySearch,
  type Moment,
  type PlaceInBook,
  type Progress,
} from '@carrel/client';

import { createBookmarks, type BookmarkAsks } from './bookmarks';
import type { Disk } from './disk';
import { createCatalog } from './catalog';
import { catalogsOnPhone, createCatalogFile, finishCatalogs, removeCatalog } from './catalog-file';
import {
  booksOnPhone,
  createDownloads,
  finishRemovals,
  removeBooks,
  type Remote,
} from './downloads';
import { coversOnPhone, createCovers, finishCovers, removeCovers } from './covers';
import type { Carrier } from './carrier';
import { closable } from './disk';
import { createHighlights, type HighlightAsks } from './highlights';
import {
  createLibraryView,
  folderOf,
  removeView,
  viewBeside,
  viewsOnPhone,
  type LibraryView,
} from './library-view';
import { ownDb, ownOnPhone, removeOwn } from './own-db';
import {
  createPlaceFile,
  placesOnPhone,
  removePlaces,
  shareOut,
  type PlacesBefore,
} from './place-file';
import { createStudy, type StudyAsks } from './study';
import {
  createToldPlaces,
  placesInBooks,
  type PlaceFromHere,
  type ToldPlaces,
} from './told-places';
import { askOnce, audioPlace, inTimesOf, type AudioPlace } from './timeline';
import { whyItFailed } from './why';

type Asks = Pick<CarrelClient, 'book' | 'progress' | 'putProgress' | 'libraryCatalog' | 'audio'>;

export interface PhoneOptions {
  disk: Disk;
  /** Nobody: there is nothing, and it stays that way. */
  userId: string | null;
  before?: PlacesBefore;
  /** Where Android can go on with a download by itself. */
  carrier?: Carrier | null;
  /** A place can't be kept. */
  onFull?: () => void;
  /** Empties the app's cache of images, which is one for everyone. */
  emptyImages?: () => Promise<unknown>;
  /** How the library was looked at, from when that was kept for everyone together. */
  viewBefore?: () => Partial<LibraryView>;
  /** Where a review keeps the one answer that it isn't sure of. */
  unsure?: AnswerStore;
  now?: () => number;
  /** The app has no `crypto` to make them with. */
  newId?: () => string;
}

export type Phone = ReturnType<typeof openPhone>;

const safely = (run: () => void) => {
  try {
    run();
  } catch {
    // The next start tries again.
  }
};

/**
 * Everything on this phone that is one person's: their books, their places and what is still to be sent. It is
 * made for them when they sign in, and closed when they leave or someone else signs in. Whatever waits for an
 * answer holds on to the one it began with, and a closed one does nothing any more: it neither writes, nor
 * removes, nor asks. So nothing here ever has to look up who is signed in now.
 */
export function openPhone({
  disk,
  userId,
  before,
  carrier,
  onFull,
  emptyImages = () => Promise.resolve(),
  viewBefore = () => ({}),
  unsure = { get: () => null, set: () => {} },
  now,
  newId,
}: PhoneOptions) {
  if (userId !== null) {
    safely(() => finishRemovals(disk));
    safely(() => finishCatalogs(disk));
    safely(() => finishCovers(disk));
    safely(() => void shareOut(disk, before));
  }
  const access = closable(disk);
  if (userId === null) access.close();
  const clock = createServerClock();
  let server: { client: Asks; url: string } | null = null;

  const placeFile = createPlaceFile(access.disk, userId ?? '', () => {
    if (!access.closed) onFull?.();
  });
  const heardPlaces = (book: BookDetail) => {
    placeFile.know(book);
    askAgain();
    for (const { progress } of book.editions) if (progress) void hear(progress);
  };
  const downloads = createDownloads({
    disk,
    person: userId,
    why: whyItFailed,
    carrier,
    onBook: heardPlaces,
    ...(now ? { now } : {}),
  });
  /** Before one of them is removed: places in it stay, and still are in that book then. */
  const knowDownloads = () => {
    for (const book of downloads.books()) placeFile.know(book);
  };
  knowDownloads();
  const isClosed = () => access.closed;
  const own = ownDb(access.disk, userId ?? '');
  const study = createStudy({
    own,
    person: userId ?? '',
    left: unsure,
    clock,
    isClosed,
    isAway: () => catalog.reachable === false,
  });
  const marks = { own, person: userId ?? '', now: () => clock.now().at, isClosed };
  const bookmarks = createBookmarks({
    ...marks,
    isHere: (editionId) => downloads.copy(editionId) !== null,
  });
  const highlights = createHighlights({ ...marks, newId });
  const howSure = createHowSure({ isReached: () => catalog.reachable === true });
  const catalog = createCatalog({
    store: createCatalogFile(access.disk, userId ?? ''),
    isClosed,
    downloaded: () => downloads.books().map((b) => b.id),
    check: (id) => downloads.check(id),
    onNew(next, gone) {
      covers.follow(next, gone);
      askAgain();
    },
    onAnswer() {
      covers.answered();
      void bookmarks.sync();
      void highlights.sync();
      void study.sync();
    },
    onAsk: howSure.ask,
    ...(now ? { now } : {}),
  });
  const covers = createCovers({
    disk: access.disk,
    person: userId ?? '',
    isClosed,
    library: () => catalog.library,
    isAway: () => catalog.reachable === false,
    emptyCache: emptyImages,
  });
  covers.start();
  const view = createLibraryView({ disk: access.disk, person: userId, before: viewBefore });
  const told = createToldPlaces(access.disk, userId && folderOf(userId));
  /** The last answer to `placesOfBooks`, and what it went by. */
  let ofBooks: { by: readonly unknown[]; places: Map<string, PlaceInBook> } | undefined;
  const savedListeners = new Set<(progress: Progress) => void>();
  const signedIn = () => {
    if (!server) throw new Error('Not signed in');
    return server.client;
  };
  /** The server's files of an audiobook. They are remembered until something may have changed: `askAgain`. */
  let audioOf: ReturnType<typeof askOnce>;
  const askAgain = () => {
    audioOf = askOnce(async (editionId) => signedIn().audio(editionId));
  };
  askAgain();
  /** Keeps a place that the server told, with the time in its file: an audiobook on the phone can be an older copy. */
  const hear = async (told: Progress, settled?: boolean): Promise<Progress> => {
    placeFile.heard(told, settled);
    const { editionId, locator } = told;
    const kept = placeFile.last(editionId);
    if (kept?.updatedAt === told.updatedAt && 'inFile' in kept.locator) return kept;
    if (locator.audioMs === undefined || !downloads.copy(editionId)?.audio) return told;
    const audio = await audioOf(editionId).catch(() => null);
    if (!audio || access.closed) return told;
    const place = audioPlace(editionId, audio.tracks, locator.audioMs);
    const placed = { ...told, locator: { ...locator, ...place } };
    placeFile.heard(placed);
    return placed;
  };
  const sender = createPlaceSender({
    read: async (editionId) => {
      const there = await signedIn().progress(editionId);
      if (access.closed) throw new Error('Someone else can be signed in by now.');
      return there;
    },
    write: (editionId, body) => signedIn().putProgress(editionId, body),
  });

  /** Reading and listening places on their way to the server. */
  const places = createPlaceKeeper({
    store: placeFile.store,
    clock,
    async put(editionId, body) {
      const since = placeFile.cutSince(editionId);
      const { inFile }: AudioPlace = body.locator;
      try {
        // It can have been reached in an older copy than the server's. Without a connection it waits. With another
        // error it goes by the copy that is here now.
        const audio =
          inFile &&
          (await audioOf(editionId).catch((error: { status?: number }) => {
            if (!error.status) throw error;
          }));
        const now = inTimesOf(audio ?? downloads.copy(editionId)?.audio, body);
        return await sender.send(editionId, now, since);
      } catch (error) {
        askAgain();
        throw error;
      }
    },
    onSaved: (progress) => {
      placeFile.setCut(progress.editionId, undefined);
      void hear(progress, true);
      if (!access.closed) for (const tell of savedListeners) tell(progress);
    },
  });

  /** They were to be removed, and something couldn't be. */
  let othersStay = false;

  const close = () => {
    if (access.closed) return;
    // (An open book has its last move kept now.)
    places.signedOut();
    bookmarks.close();
    highlights.close();
    study.close();
    own.close();
    downloads.close();
    catalog.close();
    covers.close();
    view.flush();
    access.close();
    server = null;
  };

  return {
    userId,
    /** They have left, or someone else has signed in. */
    get closed() {
      return access.closed;
    },
    clock,
    downloads,
    places,
    bookmarks,
    highlights,
    study,
    catalog,
    covers,
    howSure,
    view,
    /** The same library once more, to choose books from. */
    viewBeside: (search: LibrarySearch) => viewBeside(view, access.disk, search),
    /** Without a server when they have to sign in again: what is here still opens. */
    connect(
      next: {
        client: Asks & BookmarkAsks & HighlightAsks & StudyAsks;
        url: string;
        remote: Remote;
      } | null,
    ) {
      if (access.closed || userId === null) return;
      askAgain();
      // (Another server can have another time.)
      if (next && server && server.url !== next.url) clock.reset();
      if (next) server = next;
      else if (server) server = { ...server, client: NOBODY };
      downloads.connect(next?.remote ?? null);
      bookmarks.connect(next?.client ?? null);
      highlights.connect(next?.client ?? null);
      study.connect(next?.client ?? null);
      catalog.connect(next?.client ?? null);
      covers.connect(next?.remote ?? null);
      if (places.person === userId) places.wake();
      else places.signedIn(userId);
    },
    /** The connection may be back, or the app is on screen again. */
    wake() {
      if (access.closed) return;
      askAgain();
      places.wake();
      downloads.wake();
      // (Those that couldn't be read before.)
      knowDownloads();
      catalog.refresh();
    },
    /** Where they were last, as far as this phone knows. */
    lastPlace: (editionId: string) => placeFile.last(editionId),
    isElsewhere: sender.isElsewhere,
    /**
     * Listening that lost its connection: since when, by the server's clock. Where they went meanwhile only counts
     * if nobody listened on another device since then. `undefined`: it had a connection, or didn't need one.
     */
    setInterrupted: (editionId: string, since: number | undefined) =>
      placeFile.setCut(editionId, since),
    /** The server has answered a place that was kept here, with what counts now. Returns how to stop that. */
    onPlaceSaved(tell: (progress: Progress) => void) {
      savedListeners.add(tell);
      return () => void savedListeners.delete(tell);
    },
    /** A moment that the device's clock has told, just before now. */
    momentAt(own: number): Moment {
      const now = clock.now();
      const ago = Math.max(0, now.own - own);
      return { ...now, at: now.at - ago, own: now.own - ago, ticks: now.ticks! - ago };
    },
    /** How many places wait for the server. */
    get unsent() {
      return placeFile.unsent;
    },
    get unsentBooks() {
      return placeFile.unsentBooks;
    },
    /** Whether the server has everything they did on this phone. */
    get allSent() {
      return !placeFile.unsent && [bookmarks, highlights, study].every((s) => s.unsent === 0);
    },
    /** `tell` when that may have changed. Not for a place that was only kept. */
    onSent: (tell: () => void) => {
      const stops = [bookmarks, highlights, study].map((s) => s.subscribe(tell));
      savedListeners.add(tell);
      return () => {
        for (const stop of stops) stop();
        savedListeners.delete(tell);
      };
    },
    /** Asks where they were last in each book, and keeps the answer. */
    async askPlaces(client: Pick<CarrelClient, 'libraryPlaces'>): Promise<void> {
      const answered = told.asking();
      const moment = clock.now();
      const waiting = placeFile.waiting();
      const { items } = await client.libraryPlaces();
      // (A place has whole milliseconds.)
      if (!access.closed) answered({ items, at: Math.floor(clock.timeOf(moment)), waiting });
    },
    onPlacesTold: (listener: () => void) => told.subscribe(listener),
    /** That answer, to know when there is another. Null: it hasn't told yet. */
    get placesTold() {
      return told.now;
    },
    /**
     * Where they were last in each book, by the server's last answer and what it couldn't know then. Until it has told
     * for the first time, that is what this phone knows itself. The same object until something changes.
     */
    placesOfBooks(): ReadonlyMap<string, PlaceInBook> {
      const answer = told.now ?? NOT_TOLD;
      // (Not the downloads: how far one is changes all the time.)
      const by = [answer, placeFile.revision];
      if (ofBooks?.by.length === by.length && by.every((x, i) => x === ofBooks!.by[i]))
        return ofBooks.places;
      const waiting = placeFile.waiting();
      const mine = placeFile.all.flatMap((progress): PlaceFromHere[] => {
        const { editionId } = progress;
        const book = placeFile.bookOf(editionId);
        if (!book?.counts) return [];
        const { bookId, kind, alone } = book;
        return [{ bookId, kind, alone, progress, unsent: waiting.has(editionId) }];
      });
      const places = placesInBooks(answer, mine);
      ofBooks = { by, places };
      return places;
    },
    /** Asks for a book. What is on the phone follows the answer. */
    async book(client: Pick<Asks, 'book'>, id: string): Promise<BookDetail> {
      let book: BookDetail;
      try {
        book = await howSure.about(id, () => client.book(id));
      } catch (error) {
        if (!access.closed && whyItFailed(error) === 'gone') downloads.gone(id);
        throw error;
      }
      if (!access.closed) {
        heardPlaces(book);
        const { heard: _, ...said }: BookDetail & Answer = book;
        downloads.saw(said);
      }
      return book;
    },
    /** Where the server says to open it, after it got what was waiting here. Null when it hasn't been opened. */
    async lookUpPlace(client: Pick<Asks, 'progress'>, editionId: string): Promise<Progress | null> {
      const there = await places.lookUp(editionId, async () => {
        if (access.closed) throw new Error('Someone else can be signed in by now.');
        try {
          return await client.progress(editionId);
        } catch (err) {
          if (err instanceof ApiError && err.isNotFound) return null;
          throw err;
        }
      });
      return there && !access.closed ? hear(there) : there;
    },
    /** The book with the places of this phone, where those are later than what the server said. */
    withPlaces(book: BookDetail): BookDetail {
      let changed = false;
      const editions = book.editions.map((e) => {
        const here = placeFile.last(e.id);
        if (!here || (e.progress && Date.parse(e.progress.updatedAt) >= Date.parse(here.updatedAt)))
          return e;
        changed = true;
        return { ...e, progress: here };
      });
      return changed ? { ...book, editions } : book;
    },
    /** What others who have signed in on this phone left here, in bytes. It waits for them. Null: nothing. */
    leftByOthers(): number | null {
      try {
        const theirs = othersThan(disk, userId);
        if (theirs.length) return theirs.reduce((n, { bytes }) => n + bytes, 0);
      } catch {
        // Not now.
      }
      return othersStay ? 0 : null;
    },
    /** Returns whether none of it can come back. */
    removeOthers(): boolean {
      if (access.closed) return false;
      othersStay = true;
      try {
        // (What older apps kept for everyone together can have more of theirs.)
        const all = shareOut(disk, before);
        const others = new Set(othersThan(disk, userId).map((o) => o.person));
        const gone = [...others]
          .map((person) => removeAll(disk, person, before, carrier))
          .every(Boolean);
        othersStay = !all || !gone;
        void emptyImages().catch(() => {});
      } catch {
        // It can be tried again.
      }
      return !othersStay;
    },
    /** For good: someone else signs in, or nobody. What is here waits for them. */
    close,
    /** They have signed out: nothing of theirs stays. Returns whether none of it can come back. */
    signOut(): boolean {
      places.forget();
      close();
      void emptyImages().catch(() => {});
      return userId === null || removeAll(disk, userId, before, carrier);
    },
  };
}

/** Every place on this phone is news then. */
const NOT_TOLD: ToldPlaces = { items: [], at: 0, waiting: new Set() };

/** (The one who has to sign in again asks nothing.) */
const NOBODY: Asks = {
  book: () => Promise.reject(new Error('Not signed in')),
  progress: () => Promise.reject(new Error('Not signed in')),
  putProgress: () => Promise.reject(new Error('Not signed in')),
  libraryCatalog: () => Promise.reject(new Error('Not signed in')),
  audio: () => Promise.reject(new Error('Not signed in')),
};

const othersThan = (disk: Disk, userId: string | null) =>
  [
    ...booksOnPhone(disk),
    ...placesOnPhone(disk),
    ...ownOnPhone(disk),
    ...catalogsOnPhone(disk),
    ...coversOnPhone(disk, userId),
    ...viewsOnPhone(disk),
  ].filter((o) => o.person !== userId);

/** The places and what they made first: those could be sent. */
function removeAll(
  disk: Disk,
  person: string,
  before?: PlacesBefore,
  carrier?: Carrier | null,
): boolean {
  let shared = false;
  safely(() => void (shared = shareOut(disk, before)));
  const placesGone = removePlaces(disk, person, shared);
  const ownGone = done(() => removeOwn(disk, person));
  safely(() => carrier?.forget(person));
  // (What was reached of these is marked, and goes at the next start.)
  const booksGone = done(() => removeBooks(disk, person));
  const catalogGone = done(() => removeCatalog(disk, person));
  const coversGone = done(() => removeCovers(disk, person));
  const viewGone = done(() => removeView(disk, person));
  return placesGone && ownGone && booksGone && catalogGone && coversGone && viewGone;
}

/** (A second time: a phone can be busy for a moment.) */
function done(run: () => void): boolean {
  for (let tries = 0; tries < 2; tries++) {
    try {
      run();
      return true;
    } catch {
      // Once more.
    }
  }
  return false;
}
