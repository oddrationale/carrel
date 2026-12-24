import type { CarrelClient, CatalogBook, LibraryCatalog } from '@carrel/client';

import type { About, CatalogStore } from './catalog-file';
import { whyItFailed } from './why';

/**
 * Every book and shelf that one person sees, as the server last said, to look through without a connection. (Their
 * places aren't in it: place-file.ts has those. Nor are covers.)
 *
 * It is replaced only by a whole answer of the server. So what isn't in it any more isn't there for them. An error, a
 * doubt or half an answer changes nothing. Of a book with files on this phone, the catalog alone never takes anything
 * away: the server is asked about that very book.
 */
export type Catalog = ReturnType<typeof createCatalog>;

export interface CatalogOptions {
  store: CatalogStore;
  /** Whether it was closed. The store refuses everything then. */
  isClosed: () => boolean;
  /** The books with files on this phone. */
  downloaded: () => string[];
  /** Asks the server about one of those, and does what it says. Returns whether it answered. */
  check: (bookId: string) => Promise<boolean>;
  /**
   * The server gave a whole answer, which counts from now on. `gone`: a book of the last one isn't in it. (Before it
   * is written, so that nothing is forgotten when Android ends the app.)
   */
  onNew?: (catalog: LibraryCatalog, gone: boolean) => void;
  /** The server answered, also that nothing is new. */
  onAnswer?: () => void;
  now?: () => number;
}

type Asks = Pick<CarrelClient, 'libraryCatalog'>;

/** What a screen has to know of it. It is the same object until something of it changes. */
export interface CatalogState {
  /** Null: there is none here. */
  library: LibraryCatalog | null;
  /** When the server last said that it is right. */
  at: number | null;
  /** Whether the server answered when it was last asked. Null: not asked yet. */
  reachable: boolean | null;
  /** It may have changed since, and the server hasn't answered yet. */
  behind: boolean;
  /** That has been so for longer than a moment, so a list says it. Not while the server can't be reached. */
  late: boolean;
  /** The server is too old to have a catalog. */
  tooOld: boolean;
}

/** After each answer. Several things ask at once when the app comes back. */
const PAUSE_MS = 5_000;
/**
 * While books are being added, the whole of it is new every time. So a large library on a slow connection is asked
 * for less often: it takes no more than this part of the time.
 */
const PART_OF_TIME = 10;
const LONGEST_PAUSE_MS = 60_000;
/** After it couldn't be had, when nothing else asks. */
const RETRY_MS = 30_000;
/** How long it may be out of date before the lists say so. */
const NOTICE_MS = 8_000;
/** While books are being added it is right for a moment again and again. What the lists say doesn't come and go. */
const HOLD_MS = 4_000;

/** Whether Carrel itself answered with this error, also when it says that something went wrong there. */
const answered = (error: unknown) =>
  whyItFailed(error) !== 'connection' ||
  ['server_too_old', 'internal'].includes((error as { code?: string }).code ?? '');

export function createCatalog({
  store,
  isClosed,
  downloaded,
  check,
  onNew,
  onAnswer,
  now = Date.now,
}: CatalogOptions) {
  /** The server, for one sign-in. Whatever waits for an answer holds the one it began with. */
  let link: { client: Asks; tooOld?: boolean } | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** When it goes off. */
  let due = 0;
  let asking = false;
  /** Whether to ask once more after this answer, and how soon. */
  let again: 'soon' | 'now' | null = null;
  /** Counts what `change` did: an answer that was asked for before isn't about how things are now. */
  let changes = 0;
  let quietUntil = 0;
  let reachable: boolean | null = null;
  let behind = false;
  let late = false;
  /** What `late` is about to be, and when. */
  let lateNext = false;
  let lateTimer: ReturnType<typeof setTimeout> | undefined;
  /** What couldn't be written. It counts all the same, until the app is closed. */
  let unwritten: { catalog: LibraryCatalog; about: About } | null = null;
  /** What was read, to look through. */
  let read: LibraryCatalog | null = null;
  /** Whether the one on the phone could be read, or was just written. Null: nobody has looked since the start. */
  let readable: boolean | null = null;

  const about = () => unwritten?.about ?? store.about();
  const open = () => {
    const found = store.read();
    readable = !!found;
    return found;
  };
  const catalog = () => (read ??= unwritten?.catalog ?? (readable === false ? null : open()));
  /** (Nothing is said of one that turned out to be damaged.) */
  const at = () => (unwritten || readable !== false ? (about()?.at ?? null) : null);

  let shown: CatalogState | null = null;
  const listeners = new Set<() => void>();
  const state = (): CatalogState => {
    // (Read first: that tells whether it can be.)
    const library = catalog();
    const now: CatalogState = {
      library,
      at: at(),
      reachable,
      behind,
      late: late && !!library,
      tooOld: link?.tooOld ?? false,
    };
    const same =
      shown && (Object.keys(now) as (keyof CatalogState)[]).every((k) => shown![k] === now[k]);
    return same ? shown! : (shown = now);
  };
  const tell = () => {
    for (const listener of listeners) listener();
  };

  const setLate = (next: boolean, wait: number) => {
    if (next === lateNext) return;
    lateNext = next;
    clearTimeout(lateTimer);
    if (next === late) return;
    if (!wait) {
      late = next;
      return;
    }
    lateTimer = setTimeout(() => {
      late = next;
      tell();
    }, wait);
  };
  /** From now on an answer is waited for, unless there is nothing here yet, or the server can't be reached anyway. */
  const startWaiting = () => {
    if (reachable !== false && about()) setLate(true, NOTICE_MS);
  };

  /**
   * What to ask with. The server only says that nothing has changed then, so what is here has to be readable: a
   * damaged file can have its old size. (It is opened for that once after a start or sign-in, not every time.)
   */
  const tag = () => {
    const known = about();
    if (!known?.tag) return undefined;
    if (readable === null && !unwritten) read = open() ?? read;
    return unwritten || readable ? known.tag : undefined;
  };

  /** Whether the one on the phone has something that isn't in this one: it isn't to be seen any more. */
  const hasMoreThan = (next: LibraryCatalog) => {
    const old = store.read();
    if (!old) return true;
    const ids = new Set([...next.books, ...next.shelves].map((x) => x.id));
    return [...old.books, ...old.shelves].some((x) => !ids.has(x.id));
  };

  const keep = (next: LibraryCatalog, about: About) => {
    unwritten = { catalog: next, about };
    try {
      store.replace(next, about);
      unwritten = null;
      readable = true;
    } catch {
      try {
        if (isClosed() || !hasMoreThan(next)) return;
        // (That also makes room.)
        store.remove();
        store.replace(next, about);
        unwritten = null;
        readable = true;
      } catch {
        // It is tried again the next time.
      }
    }
  };

  const note = (next: About) => {
    if (unwritten) return keep(unwritten.catalog, next);
    try {
      store.note(next);
    } catch {
      // Then the server is asked once more.
    }
  };

  /** A whole answer. */
  const take = (next: LibraryCatalog, tag: string | null) => {
    const before = about();
    const tags = new Map(next.books.map((b) => [b.id, b.filesTag]));
    const seen: About['seen'] = {};
    const ask = new Set(before?.ask);
    for (const id of downloaded()) {
      const mark = tags.get(id) ?? null;
      const old = before?.seen[id];
      seen[id] = mark;
      // (One that is new here was just fetched from the server.)
      if (old === undefined ? mark === null : old !== mark) ask.add(id);
    }
    // (What can't be read any more could have had anything.)
    const last = before && (read ?? unwritten?.catalog ?? store.read());
    const gone = !!before && (!last || last.books.some((b) => !tags.has(b.id)));
    // (Unless nobody looks at it: it is large.)
    if (read || listeners.size) read = next;
    onNew?.(next, gone);
    keep(next, { tag, at: now(), seen, ask: [...ask] });
  };

  const refresh = async () => {
    const mine = link;
    if (!mine) return;
    asking = true;
    again = null;
    startWaiting();
    const isMine = () => link === mine && !isClosed();
    try {
      if (unwritten) keep(unwritten.catalog, unwritten.about);
      const since = now();
      const changesThen = changes;
      const answer = await mine.client.libraryCatalog(tag());
      if (!isMine()) return;
      const pause = answer ? (now() - since) * PART_OF_TIME : 0;
      quietUntil = now() + Math.min(Math.max(pause, PAUSE_MS), LONGEST_PAUSE_MS);
      if (changes !== changesThen) again = 'now';
      else if (answer) take(answer.catalog, answer.tag);
      else if (about()) note({ ...about()!, at: now() });
      reachable = true;
      // (Something may have changed while it was on its way.)
      behind = again !== null;
      onAnswer?.();
      if (!behind) setLate(false, HOLD_MS);
      else if (!late) {
        // (It was right until just now.)
        setLate(false, 0);
        startWaiting();
      }
      tell();
      for (const id of about()?.ask ?? []) {
        if (!(await check(id))) return;
        if (!isMine()) return;
        const left = about();
        if (left) note({ ...left, ask: left.ask.filter((other) => other !== id) });
      }
    } catch (error) {
      if (!isMine()) return;
      quietUntil = now() + PAUSE_MS;
      // (Not at once: it would only fail again.)
      if (again) again = 'soon';
      // (Until the next sign-in or start. An older server says it every time.)
      if ((error as { code?: string }).code === 'server_too_old') mine.tooOld = true;
      reachable = answered(error);
      behind = !mine.tooOld;
      setLate(false, 0);
      tell();
    } finally {
      if (link === mine) {
        asking = false;
        if (again) ask(again);
        else if (behind) askIn(RETRY_MS);
      }
    }
  };

  /** Unless it is asked for sooner anyway. */
  const askIn = (wait: number) => {
    if (!link || link.tooOld || isClosed()) return;
    // (The phone's clock can be set back.)
    const next = now() + wait;
    if (timer !== undefined && due <= next && due - now() <= LONGEST_PAUSE_MS) return;
    clearTimeout(timer);
    due = next;
    timer = setTimeout(() => {
      timer = undefined;
      void refresh();
    }, wait);
  };

  /** Ask again: now, or a little later when that was just done. */
  const ask = (when: 'soon' | 'now') => {
    if (!link || link.tooOld || isClosed()) return;
    if (!behind) {
      behind = true;
      startWaiting();
      tell();
    }
    if (asking) again = again === 'now' ? again : when;
    else askIn(when === 'now' ? 0 : Math.min(Math.max(quietUntil - now(), 0), LONGEST_PAUSE_MS));
  };

  const stop = () => {
    link = null;
    clearTimeout(timer);
    timer = undefined;
    asking = false;
    again = null;
    quietUntil = 0;
    reachable = null;
    behind = false;
    setLate(false, 0);
  };

  return {
    /** The server can be asked from here on, or not any more: what is here can still be looked through. */
    connect(client: Asks | null) {
      stop();
      if (!isClosed() && client) {
        link = { client };
        readable = null;
        ask('now');
      }
      tell();
    },
    /** Something may have changed: the app is on screen again, or the server says so. */
    refresh: () => ask('soon'),
    /** It was changed here, or the connection was lost: that is to be seen at once. */
    refreshNow: () => ask('now'),
    /**
     * One book of it, by what the server said about that book alone. (It has to give the whole of it again after
     * that, also when nothing else has changed.)
     */
    change(bookId: string, by: (book: CatalogBook) => CatalogBook) {
      const known = isClosed() ? null : catalog();
      changes++;
      const book = known?.books.find((b) => b.id === bookId);
      const next = book && by(book);
      if (!known || !next || JSON.stringify(next) === JSON.stringify(book)) return;
      read = { ...known, books: known.books.map((b) => (b === book ? next : b)) };
      keep(read, { ...about()!, tag: null });
      tell();
    },
    /** For good. */
    close() {
      stop();
      unwritten = null;
      read = null;
      listeners.clear();
    },
    get at(): number | null {
      return at();
    },
    /** As in `state`, without reading the library for it. */
    get reachable(): boolean | null {
      return reachable;
    },
    /** The same of the books and shelves: also for every cover in a long list. */
    get library(): LibraryCatalog | null {
      return catalog();
    },
    state,
    /** Hear of a change of `state`. Returns how to stop that. */
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    /** By title, as the server has them. Null: there is no catalog here. */
    books: () => catalog()?.books ?? null,
    book: (id: string) => catalog()?.books.find((b) => b.id === id),
    shelves: () => catalog()?.shelves ?? null,
  };
}
