import type { CarrelClient, LibraryCatalog } from '@carrel/client';

import type { About, CatalogStore } from './catalog-file';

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
  now?: () => number;
}

type Asks = Pick<CarrelClient, 'libraryCatalog'>;

/** After one that was new. While books are being added, the whole of it is new every time. */
const PAUSE_MS = 60_000;
/** After any other. Several things ask at once when the app comes back. */
const SHORT_PAUSE_MS = 5_000;

export function createCatalog({
  store,
  isClosed,
  downloaded,
  check,
  now = Date.now,
}: CatalogOptions) {
  /** The server, for one sign-in. Whatever waits for an answer holds the one it began with. */
  let link: { client: Asks; tooOld?: boolean } | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let asking = false;
  let again = false;
  let quietUntil = 0;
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
  const catalog = () => (read ??= unwritten?.catalog ?? open());

  /**
   * What to ask with. The server only says that nothing has changed then, so what is here has to be readable: a
   * damaged file can have its old size. (It is opened for that once after a start or sign-in, not every time.)
   */
  const tag = () => {
    const known = about();
    if (!known?.tag) return undefined;
    return unwritten || (readable ?? !!open()) ? known.tag : undefined;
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
    if (read) read = next;
    keep(next, { tag, at: now(), seen, ask: [...ask] });
  };

  const refresh = async () => {
    const mine = link;
    if (!mine) return;
    asking = true;
    again = false;
    const isMine = () => link === mine && !isClosed();
    try {
      if (unwritten) keep(unwritten.catalog, unwritten.about);
      const answer = await mine.client.libraryCatalog(tag());
      if (!isMine()) return;
      quietUntil = now() + (answer ? PAUSE_MS : SHORT_PAUSE_MS);
      if (answer) take(answer.catalog, answer.tag);
      else if (about()) note({ ...about()!, at: now() });
      for (const id of about()?.ask ?? []) {
        if (!(await check(id))) return;
        if (!isMine()) return;
        const left = about();
        if (left) note({ ...left, ask: left.ask.filter((other) => other !== id) });
      }
    } catch (error) {
      if (link !== mine) return;
      quietUntil = now() + SHORT_PAUSE_MS;
      // (Until the next sign-in or start. An older server says it every time.)
      if ((error as { code?: string }).code === 'server_too_old') mine.tooOld = true;
    } finally {
      if (link === mine) {
        asking = false;
        if (again) soon();
      }
    }
  };

  /** Ask again: at once, or a little later when that was just done. */
  const soon = () => {
    if (!link || link.tooOld || isClosed() || timer !== undefined) return;
    if (asking) return void (again = true);
    // (The phone's clock can be set back.)
    const wait = Math.min(Math.max(quietUntil - now(), 0), PAUSE_MS);
    timer = setTimeout(() => {
      timer = undefined;
      void refresh();
    }, wait);
  };

  const stop = () => {
    link = null;
    clearTimeout(timer);
    timer = undefined;
    asking = false;
    again = false;
    quietUntil = 0;
  };

  return {
    /** The server can be asked from here on, or not any more: what is here can still be looked through. */
    connect(client: Asks | null) {
      stop();
      if (isClosed() || !client) return;
      link = { client };
      readable = null;
      soon();
    },
    /** Something may have changed: the app is on screen again, the server says so, or it was changed here. */
    refresh: soon,
    /** For good. */
    close() {
      stop();
      unwritten = null;
      read = null;
    },
    /** When the server last said that it is right. Null: there is none here. */
    get at(): number | null {
      return unwritten || readable !== false ? (about()?.at ?? null) : null;
    },
    /** By title, as the server has them. Null: there is no catalog here. */
    books: () => catalog()?.books ?? null,
    book: (id: string) => catalog()?.books.find((b) => b.id === id),
    shelves: () => catalog()?.shelves ?? null,
  };
}
