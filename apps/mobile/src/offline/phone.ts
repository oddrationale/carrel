import {
  ApiError,
  bookWithAudience,
  createPlaceKeeper,
  createServerClock,
  withOnlyYou,
  type AudienceNow,
  type BookDetail,
  type CarrelClient,
  type LibraryPlace,
  type Moment,
  type OneShared,
  type PlaceInBook,
  type Progress,
  type PutProgressRequest,
} from '@carrel/client';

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
import { closable } from './disk';
import {
  createLibraryView,
  folderOf,
  removeView,
  viewsOnPhone,
  type LibraryView,
} from './library-view';
import {
  createPlaceFile,
  placesOnPhone,
  removePlaces,
  shareOut,
  type PlacesBefore,
} from './place-file';
import { createToldPlaces, placesInBooks, type PlaceFromHere } from './told-places';
import { msIn, type AudioPlace } from './timeline';
import { whyItFailed } from './why';

type Asks = Pick<CarrelClient, 'book' | 'progress' | 'putProgress' | 'libraryCatalog'>;

export interface PhoneOptions {
  disk: Disk;
  /** Nobody: there is nothing, and it stays that way. */
  userId: string | null;
  before?: PlacesBefore;
  /** A place can't be kept. */
  onFull?: () => void;
  /** Empties the app's cache of images, which is one for everyone. */
  emptyImages?: () => Promise<unknown>;
  /** How the library was looked at, from when that was kept for everyone together. */
  viewBefore?: () => Partial<LibraryView>;
  now?: () => number;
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
  onFull,
  emptyImages = () => Promise.resolve(),
  viewBefore = () => ({}),
  now,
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
    for (const { progress } of book.editions) if (progress) placeFile.heard(progress);
  };
  const downloads = createDownloads({
    disk,
    person: userId,
    why: whyItFailed,
    onBook: heardPlaces,
    ...(now ? { now } : {}),
  });
  /** Before one of them is removed: places in it stay, and still are in that book then. */
  const knowDownloads = () => {
    for (const book of downloads.books()) placeFile.know(book);
  };
  knowDownloads();
  const catalog = createCatalog({
    store: createCatalogFile(access.disk, userId ?? ''),
    isClosed: () => access.closed,
    downloaded: () => downloads.books().map((b) => b.id),
    check: (id) => downloads.check(id),
    onNew: (next, gone) => covers.follow(next, gone),
    onAnswer: () => covers.answered(),
    ...(now ? { now } : {}),
  });
  const covers = createCovers({
    disk: access.disk,
    person: userId ?? '',
    isClosed: () => access.closed,
    library: () => catalog.library,
    isAway: () => catalog.reachable === false,
    emptyCache: emptyImages,
  });
  covers.start();
  const view = createLibraryView({ disk: access.disk, person: userId, before: viewBefore });
  const told = createToldPlaces(access.disk, userId && folderOf(userId));
  /** The last answer to `placesOfBooks`, and what it went by. */
  let ofBooks: { by: readonly unknown[]; places: Map<string, PlaceInBook> } | undefined;
  /** What the server last took from this phone, by edition: coming from there it isn't news. */
  const taken = new Map<string, number>();
  const savedListeners = new Set<(progress: Progress) => void>();
  /** Whether it was reached after `since` (by the server's clock), and not on this phone. */
  const isElsewhere = (progress: Progress, since: number) =>
    Date.parse(progress.updatedAt) > Math.max(since, taken.get(progress.editionId) ?? 0);

  /** A listening place that was reached in an older copy, by the times of the one that is here now. */
  const asOnServer = (editionId: string, body: PutProgressRequest): PutProgressRequest => {
    const { inFile, ...locator }: AudioPlace = body.locator;
    if (!inFile) return body;
    const audio = downloads.copy(editionId)?.audio;
    const audioMs = audio ? msIn(audio.tracks, body.locator) : locator.audioMs;
    if (!audio?.durationMs || audioMs === locator.audioMs) return { ...body, locator };
    const fraction = Math.min(1, audioMs! / audio.durationMs);
    return { ...body, locator: { ...locator, audioMs }, fraction };
  };

  /** Reading and listening places on their way to the server. */
  const places = createPlaceKeeper({
    store: placeFile.store,
    clock,
    put: async (editionId, body) => {
      if (!server) throw new Error('Not signed in');
      const { client } = server;
      const since = placeFile.cutSince(editionId);
      if (since !== undefined) {
        const there = await client.progress(editionId);
        if (access.closed) throw new Error('Someone else can be signed in by now.');
        if (there && isElsewhere(there, since)) return there;
      }
      const sent = asOnServer(editionId, body);
      const progress = await client.putProgress(editionId, sent);
      const at = Date.parse(progress.updatedAt);
      if (
        at === Date.parse(sent.clientUpdatedAt) &&
        progress.locator.audioMs === sent.locator.audioMs &&
        progress.fraction === sent.fraction
      )
        taken.set(editionId, Math.max(at, taken.get(editionId) ?? 0));
      return progress;
    },
    onSaved: (progress) => {
      placeFile.setCut(progress.editionId, undefined);
      placeFile.heard(progress, true);
      if (!access.closed) for (const tell of savedListeners) tell(progress);
    },
  });

  /** By book, how often it was changed here who sees something of it. */
  const changes = new Map<string, number>();
  /** The book as the server has it now. What was asked for before such a change can still say how it was before. */
  const bookNow = async (from: Pick<Asks, 'book'>, id: string): Promise<BookDetail> => {
    for (;;) {
      const then = changes.get(id);
      const book = await from.book(id);
      if (changes.get(id) === then) return book;
    }
  };

  /** They were to be removed, and something couldn't be. */
  let othersStay = false;

  const close = () => {
    if (access.closed) return;
    // (An open book has its last move kept now.)
    places.signedOut();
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
    catalog,
    covers,
    view,
    /** Without a server when they have to sign in again: what is here still opens. */
    connect(next: { client: Asks; url: string; remote: Remote } | null) {
      if (access.closed || userId === null) return;
      // (Another server can have another time.)
      if (next && server && server.url !== next.url) clock.reset();
      if (next) server = next;
      else if (server) server = { ...server, client: NOBODY };
      const remote = next?.remote;
      downloads.connect(remote ? { ...remote, book: (id) => bookNow(remote, id) } : null);
      catalog.connect(next?.client ?? null);
      covers.connect(next?.remote ?? null);
      if (places.person === userId) places.wake();
      else places.signedIn(userId);
    },
    /** The connection may be back, or the app is on screen again. */
    wake() {
      if (access.closed) return;
      places.wake();
      downloads.wake();
      // (Those that couldn't be read before.)
      knowDownloads();
      catalog.refresh();
    },
    /** Where they were last, as far as this phone knows. */
    lastPlace: (editionId: string) => placeFile.last(editionId),
    isElsewhere,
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
    /** Before the server is asked for something that goes by places. */
    asking: (): Asked => ({ moment: clock.now(), waiting: placeFile.waiting() }),
    /**
     * Whether the answer to that can be without this place: it wasn't sent yet, or was only reached after that. It
     * stays so once the place has been sent, until there is another answer.
     */
    isNewTo: ({ moment, waiting }: Asked, { editionId, updatedAt }: Progress): boolean =>
      waiting.has(editionId) ||
      placeFile.waiting().has(editionId) ||
      // (A place has whole milliseconds.)
      Date.parse(updatedAt) >= Math.floor(clock.timeOf(moment)),
    /** Asks where they were last in each book, and keeps the answer. A server that is too old for it fails so. */
    async askPlaces(client: Pick<CarrelClient, 'libraryPlaces'>): Promise<void> {
      const answered = told.asking();
      const moment = clock.now();
      const waiting = placeFile.waiting();
      let items: LibraryPlace[];
      try {
        ({ items } = await client.libraryPlaces());
      } catch (error) {
        if (!access.closed && (error as { code?: unknown }).code === 'server_too_old')
          answered(null);
        throw error;
      }
      // (A place has whole milliseconds.)
      if (!access.closed) answered({ items, at: Math.floor(clock.timeOf(moment)), waiting });
    },
    onPlacesTold: (listener: () => void) => told.subscribe(listener),
    /** That answer, to know when there is another. */
    get placesTold() {
      return told.now;
    },
    /**
     * Where they were last in each book, by the server's last answer and what it couldn't know then. Null: it hasn't
     * told, or is too old to. The same object until something changes.
     */
    placesOfBooks(): ReadonlyMap<string, PlaceInBook> | null {
      const { now: answer } = told;
      if (!answer) return null;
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
        book = await bookNow(client, id);
      } catch (error) {
        if (!access.closed && whyItFailed(error) === 'gone') downloads.gone(id);
        throw error;
      }
      if (!access.closed) {
        heardPlaces(book);
        downloads.saw(book);
      }
      return book;
    },
    /**
     * Who sees something of this book, as far as that is known now: in the lists, and in the book on this phone. So it
     * is right also when there is no connection to look at the book again.
     */
    setAudience(book: BookDetail, one: OneShared, now: AudienceNow) {
      if (access.closed) return;
      changes.set(book.id, (changes.get(book.id) ?? 0) + 1);
      const here = downloads.book(book.id);
      if (here) downloads.saw(bookWithAudience(here, one, now));
      const { editions } = bookWithAudience(book, one, now);
      catalog.change(book.id, (b) => withOnlyYou(b, editions));
    },
    /** Where the server says to open it, after it got what was waiting here. Null when it hasn't been opened. */
    lookUpPlace: (client: Pick<Asks, 'progress'>, editionId: string): Promise<Progress | null> =>
      places.lookUp(editionId, async () => {
        if (access.closed) throw new Error('Someone else can be signed in by now.');
        try {
          const progress = await client.progress(editionId);
          if (!access.closed && progress) placeFile.heard(progress);
          return progress;
        } catch (err) {
          if (err instanceof ApiError && err.isNotFound && err.code !== 'server_too_old')
            return null;
          throw err;
        }
      }),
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
        const gone = [...others].map((person) => removeAll(disk, person, before)).every(Boolean);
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
      return userId === null || removeAll(disk, userId, before);
    },
  };
}

/** When the server was asked something, and which editions had a place then that it didn't have yet. */
export interface Asked {
  moment: Moment;
  waiting: ReadonlySet<string>;
}

/** (The one who has to sign in again asks nothing.) */
const NOBODY: Asks = {
  book: () => Promise.reject(new Error('Not signed in')),
  progress: () => Promise.reject(new Error('Not signed in')),
  putProgress: () => Promise.reject(new Error('Not signed in')),
  libraryCatalog: () => Promise.reject(new Error('Not signed in')),
};

const othersThan = (disk: Disk, userId: string | null) =>
  [
    ...booksOnPhone(disk),
    ...placesOnPhone(disk),
    ...catalogsOnPhone(disk),
    ...coversOnPhone(disk, userId),
    ...viewsOnPhone(disk),
  ].filter((o) => o.person !== userId);

/** The places first: those could be sent. */
function removeAll(disk: Disk, person: string, before?: PlacesBefore): boolean {
  let shared = false;
  safely(() => void (shared = shareOut(disk, before)));
  const placesGone = removePlaces(disk, person, shared);
  // (What was reached of these is marked, and goes at the next start.)
  const booksGone = done(() => removeBooks(disk, person));
  const catalogGone = done(() => removeCatalog(disk, person));
  const coversGone = done(() => removeCovers(disk, person));
  const viewGone = done(() => removeView(disk, person));
  return placesGone && booksGone && catalogGone && coversGone && viewGone;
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
