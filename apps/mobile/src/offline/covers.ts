import type { LibraryCatalog } from '@carrel/client';

import type { Disk } from './disk';

/**
 * The covers of books that someone has looked at in a list, small, to show them again without a connection. Only of
 * books in their catalog: those that aren't in it any more go with the answer that says so.
 *
 *   covers/<person>/<book>.<version>    the picture. The version is from its address, and changes with the book.
 *   covers/<person>/<book>.<version>+   the same while it is being written
 *   covers/<person>/empty               the app's image cache still has to be emptied
 *
 * What is in the folder is all there is to know. A cover that is lost is fetched again.
 */
export type Covers = ReturnType<typeof createCovers>;

export interface CoversOptions {
  disk: Disk;
  person: string;
  /** Whether it was closed. Nothing can be written then. */
  isClosed: () => boolean;
  library: () => LibraryCatalog | null;
  /** Nothing is asked for while the server can't be reached. */
  isAway: () => boolean;
  /**
   * Empties the cache that the app has of all images. It is one for everything, so a single book can't be taken out
   * of it.
   */
  emptyCache: () => Promise<unknown>;
}

type Asks = { cover(url: string): Promise<Uint8Array> };
type Book = { id: string; coverUrl?: string | undefined };

const ROOT = 'covers';
const EMPTY = 'empty';
/** How many are fetched at once. */
const AT_ONCE = 4;

const safe = (s: string) => s.replace(/[^A-Za-z0-9_-]/g, '');
const folderOf = (person: string) => `${ROOT}/${safe(person)}`;
/** Null: it is no address of a cover as Carrel writes them. */
const nameOf = ({ id, coverUrl }: Book) => {
  const version = /[?&]v=(\w+)$/.exec(coverUrl ?? '')?.[1];
  return version && safe(id) === id ? `${id}.${version}` : null;
};
const bookOf = (name: string) => name.slice(0, name.indexOf('.'));

export function createCovers({
  disk,
  person,
  isClosed,
  library,
  isAway,
  emptyCache,
}: CoversOptions) {
  const folder = folderOf(person);
  let link: Asks | null = null;
  /** By book, the name of its file. Null: nobody has looked yet, or the phone couldn't say. */
  let files: Map<string, string> | null = null;
  /** The books on screen, in the order they came. */
  const watched = new Map<string, { book: Book; listeners: Set<() => void> }>();
  /** Those that couldn't be had, by the name of the file, until the server answers again. */
  const missed = new Set<string>();
  const coming = new Set<string>();
  /**
   * The phone couldn't keep one, or say what is here: it is full, most likely. Until the next start the lists ask the
   * server for what isn't here, and nothing is kept.
   */
  let refused = false;
  /** Those that couldn't be shown as a picture, by the name of the file. They are fetched once more, and not again. */
  const spoiled = new Set<string>();
  let emptying = false;
  /** Another book left while it was being emptied: its picture may have come in since. */
  let again = false;

  /** The covers of the books in a catalog, by book. */
  let known: { of: LibraryCatalog; names: Map<string, string> } | null = null;
  const namesIn = (catalog: LibraryCatalog) => {
    if (known?.of !== catalog) {
      const names = catalog.books.flatMap((b): [string, string][] => {
        const name = nameOf(b);
        return name ? [[b.id, name]] : [];
      });
      known = { of: catalog, names: new Map(names) };
    }
    return known.names;
  };

  const drop = (name: string) => {
    try {
      disk.remove(`${folder}/${name}`);
    } catch {
      // It isn't shown any more, and goes the next time that the folder is looked through.
    }
  };

  /** All that isn't of a book in the catalog. (One of an older version stays until there is the newer one.) */
  const tidy = (catalog: LibraryCatalog) => {
    if (!files) return;
    const names = namesIn(catalog);
    for (const [id, name] of files) {
      if (names.has(id)) continue;
      files.delete(id);
      drop(name);
    }
  };

  const look = () => {
    if (files || isClosed()) return files;
    try {
      const found = new Map<string, string>();
      const extra: string[] = [];
      for (const name of disk.list(folder)) {
        if (name === EMPTY) continue;
        const id = bookOf(name);
        if (name.endsWith('+')) extra.push(name);
        else if (!found.has(id)) found.set(id, name);
        else {
          // The newer one was written, and the app was ended before the other went.
          const [older, newer] = [found.get(id)!, name].sort(byVersion) as [string, string];
          found.set(id, newer);
          extra.push(older);
        }
      }
      files = found;
      extra.forEach(drop);
      const catalog = library();
      if (catalog) tidy(catalog);
    } catch {
      // The phone can't say now. Nothing is written over what may be there.
      refuse();
    }
    return files;
  };

  const tell = (id: string) => {
    for (const listener of watched.get(id)?.listeners ?? []) listener();
  };

  const refuse = () => {
    if (refused || isClosed()) return;
    refused = true;
    // (This can be while a list is being drawn.)
    queueMicrotask(() => [...watched.keys()].forEach(tell));
  };

  /**
   * The one to fetch next, in the order they came: a list makes what is on screen first, and then more around it.
   * Those that have left it aren't fetched.
   */
  const next = (): { id: string; name: string; url: string } | null => {
    // (Nobody looks at a list: then the library isn't opened for this either.)
    const catalog = watched.size ? library() : null;
    const here = catalog && look();
    if (!catalog || !here) return null;
    const names = namesIn(catalog);
    for (const { book } of watched.values()) {
      const name = nameOf(book);
      // (A list can be a moment behind the catalog.)
      if (!name || names.get(book.id) !== name || here.get(book.id) === name) continue;
      if (!missed.has(name) && !coming.has(name)) return { id: book.id, name, url: book.coverUrl! };
    }
    return null;
  };

  const fetchOne = async ({ id, name, url }: { id: string; name: string; url: string }) => {
    const mine = link;
    if (!mine) return;
    coming.add(name);
    try {
      const image = await mine.cover(`${url}&size=xs`).catch(() => null);
      if (!image) return void missed.add(name);
      if (link !== mine || isClosed() || !files) return;
      // (It can have left the library meanwhile.)
      const catalog = library();
      if (!catalog || namesIn(catalog).get(id) !== name) return;
      const path = `${folder}/${name}`;
      disk.write(`${path}+`, image);
      if (disk.size(`${path}+`) !== image.length) throw new Error('It wasn’t written as it is.');
      disk.move(`${path}+`, path);
      const old = files.get(id);
      files.set(id, name);
      if (old) drop(old);
      tell(id);
    } catch {
      refuse();
    } finally {
      coming.delete(name);
      fetchMore();
    }
  };

  const fetchMore = () => {
    while (link && !refused && !isClosed() && !isAway() && coming.size < AT_ONCE) {
      const one = next();
      if (!one) return;
      void fetchOne(one);
    }
  };

  /** (Until it is done, also after the app was ended.) */
  const empty = async () => {
    if (emptying) {
      again = true;
      return;
    }
    emptying = true;
    try {
      do {
        again = false;
        await emptyCache();
      } while (again);
      disk.remove(`${folder}/${EMPTY}`);
    } catch {
      // At the next start.
    } finally {
      emptying = false;
    }
  };

  return {
    connect(next: Asks | null) {
      link = next;
      refused = false;
      missed.clear();
      fetchMore();
    },
    /** Goes on with what couldn't be done before. */
    start() {
      try {
        if (disk.size(`${folder}/${EMPTY}`) !== null) void empty();
      } catch {
        // The next time.
      }
    },
    /** The server has answered: what couldn't be fetched is asked for again. */
    answered() {
      missed.clear();
      fetchMore();
    },
    /** The library is this one from now on, by a whole answer of the server. `gone`: books of the last one aren't in it. */
    follow(catalog: LibraryCatalog, gone: boolean) {
      // (Otherwise when somebody looks.)
      if (files) tidy(catalog);
      if (!gone) return;
      try {
        disk.write(`${folder}/${EMPTY}`, '');
      } catch {
        // (A full phone.) It is emptied now all the same.
      }
      void empty();
    },
    /** Whether the cover of this book is kept here: that of every book in the catalog that has one. */
    keeps(book: Book): boolean {
      const catalog = book.coverUrl ? library() : null;
      return !!catalog && namesIn(catalog).has(book.id);
    },
    /** Where it is on this phone, perhaps still the one from before the book changed. */
    uri(book: Book): string | undefined {
      const name = book.coverUrl ? look()?.get(book.id) : undefined;
      return name && disk.uri(`${folder}/${name}`);
    },
    /** Whether a list has to ask the server for it, because this phone can't keep it. */
    asksServer(book: Book): boolean {
      const here = look();
      return refused && here?.get(book.id) !== nameOf(book);
    },
    /** What is kept of this book can't be shown as a picture. */
    failed(book: Book) {
      const name = files?.get(book.id);
      if (!files || !name || spoiled.has(name)) return;
      spoiled.add(name);
      files.delete(book.id);
      drop(name);
      tell(book.id);
      fetchMore();
    },
    /** While a book is on screen, its cover is fetched when it isn't here. Returns how to stop that. */
    watch(book: Book, listener: () => void): () => void {
      const listeners = watched.get(book.id)?.listeners ?? new Set();
      listeners.add(listener);
      watched.set(book.id, { book, listeners });
      // (All that come on screen together first.)
      queueMicrotask(fetchMore);
      return () => {
        listeners.delete(listener);
        if (!listeners.size && watched.get(book.id)?.listeners === listeners)
          watched.delete(book.id);
      };
    },
    close() {
      link = null;
      watched.clear();
    },
  };
}

/** By the number after the dot: when the book last changed. */
const byVersion = (a: string, b: string) => versionOf(a) - versionOf(b);
const versionOf = (name: string) => Number(name.slice(name.indexOf('.') + 1)) || 0;

/** Who has covers here, and how much room they take. */
export function coversOnPhone(disk: Disk, but: string | null): { person: string; bytes: number }[] {
  return disk.list(ROOT).flatMap((person) => {
    if (person === but) return [];
    const sizes = disk
      .list(`${ROOT}/${person}`)
      .map((f) => disk.size(`${ROOT}/${person}/${f}`) ?? 0);
    return sizes.length ? [{ person, bytes: sizes.reduce((n, size) => n + size, 0) }] : [];
  });
}

export function removeCovers(disk: Disk, person: string) {
  if (disk.list(folderOf(person)).length) disk.remove(folderOf(person));
}

/** Goes on with what an earlier removal couldn't, for everyone: nobody has covers without a catalog. */
export function finishCovers(disk: Disk) {
  for (const person of disk.list(ROOT))
    if (!disk.list(`catalog/${person}`).length) disk.remove(`${ROOT}/${person}`);
}
