import type { AudioResponse, BookDetail, Edition } from '@carrel/client';

import { bytes } from '../lib/format';
import { placesOf, readSafely, writeSafely, type Disk } from './disk';

/**
 * The books on this phone. Each has a folder with its files and `book.json`, which says what belongs there:
 *
 *   books/<person>/<book>/book.json            what the server said of the book, and the copies of its editions
 *   books/<person>/<book>/<file>-<version>.…   a whole file: its size and checksum are right
 *   books/<person>/<book>/….part               one that is on its way; it goes on from there
 *
 * A file gets its name only once it is whole, so whether a copy is complete can always be seen from the files.
 *
 * Nothing goes from the phone, or is replaced, because of an error, a doubt or a full phone. It goes when the
 * person says so, or when Carrel itself says that this very thing isn't there for them any more.
 * Nothing here knows about Expo or React: phone.ts does.
 */
export interface CopyFile {
  id: string;
  size: number;
  ext: string;
  /** What the server calls this version of the file (its ETag). Unknown until it is asked for. */
  tag?: string;
}
export interface Copy {
  /** What the edition's files were by the book's details: when it changes, there is a newer version. */
  stamp: string;
  /** Null until the server was asked which files these are. */
  files: CopyFile[] | null;
  /** An audiobook's parts and chapters. (Without addresses: those are for a while, and these are on the phone.) */
  audio?: AudioResponse;
}
interface Kept {
  /** The one that opens. */
  now?: Copy;
  /** On its way, or a newer version on its way. The other one stays until this is complete. */
  next?: Copy;
}
interface BookRecord {
  version: 1;
  /** By the server's last answer. */
  book: BookDetail;
  /** `of`: the address it is from, which changes with the cover. */
  cover?: { file: string; of: string };
  editions: Record<string, Kept>;
}

/** `waiting`: for a connection. It goes on by itself. */
export type Step = 'queued' | 'running' | 'waiting' | 'problem';
export interface CopyState {
  /** Can be opened without a connection. */
  ready: boolean;
  /** What it takes on the phone. */
  bytes: number;
  /** What is on its way: a first copy or, when it is `ready`, a newer version. */
  coming?: { step: Step; done: number; total: number; problem?: string };
}

/** The server, as far as this needs it. */
export interface Remote {
  book(id: string): Promise<BookDetail>;
  audio(editionId: string): Promise<AudioResponse>;
  /** Asks about a file without getting it. */
  file(id: string): Promise<{ tag: string; size: number | null }>;
  /**
   * Gets a file, from byte `from` on, which is how much of it is there. If it is another version by now, the
   * whole file. Rejects when it stops halfway; what was written stays.
   */
  download(o: {
    id: string;
    to: string;
    from: number;
    tag: string;
    onProgress: () => void;
    signal: AbortSignal;
  }): Promise<void>;
  cover(url: string, to: string): Promise<void>;
}

export interface DownloadsOptions {
  disk: Disk;
  /** `gone`: Carrel says that it isn't there (any more) for this person. `ended`: they have to sign in again. */
  why: (error: unknown) => 'gone' | 'ended' | 'connection';
  /** Called with every answer about a book. */
  onBook?: (book: BookDetail) => void;
  now?: () => number;
}

const ROOT = 'books';
const INDEX = 'book.json';
/** What the index becomes when the book is removed: the rest of the folder can go, also at the next start. */
const REMOVED = 'removed';
/** Room to leave on the phone, so that it goes on working. */
const SPARE_BYTES = 100 * 1024 * 1024;
const RETRY_MS = 5_000;
const RETRY_MAX_MS = 60_000;
const REFRESH_MS = 10 * 60_000;

const DAMAGED = 'The file arrived damaged. Try again.';
const GONE = 'Your server doesn’t have this file any more.';
const FULL = 'There isn’t enough room on this phone.';
/** How often the progress is told, at most. */
const TELL_MS = 250;

class Problem extends Error {}
/** What the server has isn't what it says that it has. The copy on the phone stays. */
class Doubt extends Error {}

/** Which files an edition has: another chapter, another size, another version. */
const stampOf = (e: Edition) =>
  [e.version ?? 1, ...e.files.map((f) => `${f.id}:${f.sizeBytes}`)].join(' ');

const safe = (s: string) => s.replace(/[^A-Za-z0-9_-]/g, '');
/** Sixteen characters tell versions of one file apart. */
const nameOf = (f: CopyFile) => `${safe(f.id)}-${safe(f.tag ?? '').slice(0, 16)}${f.ext}`;
const extOf = (name: string) => /\.[A-Za-z0-9]{1,8}$/.exec(name)?.[0].toLowerCase() ?? '';
/** The start of the file's SHA-256, if that is what the server's ETag is. */
const checksumOf = (tag: string) => /^[0-9a-f]{32}$/.exec(tag)?.[0];

/** Whether it can be that file at all. An answer of something else can have the right size. */
const canBe = (ext: string, start: string) => {
  if (/^(ï»¿)?\s*</.test(start)) return false;
  if (ext === '.epub') return start.startsWith('PK');
  if (ext === '.pdf') return start.includes('%PDF');
  return true;
};

export type Downloads = ReturnType<typeof createDownloads>;

export function createDownloads({ disk, why, onBook, now = Date.now }: DownloadsOptions) {
  let person: string | null = null;
  let remote: Remote | null = null;
  /** A new one for each sign-in: what was started before it has no say any more. */
  let turn = {};
  const books = new Map<string, BookRecord>();
  /** What is being fetched now. */
  let current: { editionId: string; stop: AbortController } | null = null;
  let waiting = false;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let pause = RETRY_MS;
  const problems = new Map<string, string>();
  const damaged = new Map<string, number>();
  /** Open now. Their files stay until they are closed. */
  const open = new Map<string, number>();
  let refreshedAt = -Infinity;
  let refreshing = false;
  let refreshAgain = false;
  let refreshLater: ReturnType<typeof setTimeout> | undefined;
  /** Books whose index couldn't be written: the phone is full. It is tried again. */
  const unsaved = new Set<string>();
  /** Folders with a book in them whose index can't be read. The server knows what it was. */
  const lost = new Set<string>();
  let unread = false;
  let revision = 0;
  let coverRevision = 0;
  const listeners = new Set<() => void>();
  const states = new Map<string, CopyState | null>();
  let toldAt = 0;

  const changed = () => {
    revision++;
    states.clear();
    for (const tell of listeners) tell();
  };

  const folderOf = (bookId: string) => `${ROOT}/${safe(person!)}/${safe(bookId)}`;
  const recordOf = (bookId: string) => `${folderOf(bookId)}/${INDEX}`;
  const pathOf = (bookId: string, f: CopyFile) => `${folderOf(bookId)}/${nameOf(f)}`;
  const isWhole = (bookId: string, f: CopyFile) =>
    f.tag !== undefined && disk.size(pathOf(bookId, f)) === f.size;
  const isComplete = (bookId: string, copy: Copy | undefined): copy is Copy =>
    !!copy?.files?.length && copy.files.every((f) => isWhole(bookId, f));

  const bookOf = (editionId: string) => {
    for (const record of books.values()) if (record.editions[editionId]) return record;
    return undefined;
  };

  /** Returns whether it is written. If not, what is in memory counts until the app is closed. */
  const save = (record: BookRecord): boolean => {
    const { id } = record.book;
    try {
      writeSafely(disk, recordOf(id), record);
      unsaved.delete(id);
      return true;
    } catch {
      unsaved.add(id);
      return false;
    }
  };

  /**
   * Takes away what no copy of the book needs, except while the book is open. Not before the index says so too,
   * unless that needs the room (`now`).
   */
  const tidy = (record: BookRecord, now = false) => {
    if (Object.keys(record.editions).some((id) => open.has(id))) return;
    if (unsaved.has(record.book.id) && !now) return;
    const needed = new Set(placesOf(INDEX));
    if (record.cover) needed.add(record.cover.file);
    for (const { now, next } of Object.values(record.editions))
      for (const f of [...(now?.files ?? []), ...(next?.files ?? [])]) {
        needed.add(nameOf(f));
        needed.add(`${nameOf(f)}.part`);
      }
    // What an edition needs isn't known until the server was asked. Until then all of its files can be of use.
    const maybe = Object.entries(record.editions)
      .filter(([, { next }]) => next && !next.files)
      .flatMap(([id]) => record.book.editions.find((e) => e.id === id)?.files ?? [])
      .map((f) => `${safe(f.id)}-`);
    const folder = folderOf(record.book.id);
    try {
      for (const name of disk.list(folder))
        if (!needed.has(name) && !maybe.some((start) => name.startsWith(start)))
          disk.remove(`${folder}/${name}`);
    } catch {
      // The next start tries again.
    }
  };

  const dropBook = (bookId: string) => {
    const record = books.get(bookId);
    if (!record) return;
    coverRevision++;
    books.delete(bookId);
    unsaved.delete(bookId);
    const folder = folderOf(bookId);
    try {
      // First what says that it is there: if the app ends now, the next start takes away the rest.
      const index = placesOf(recordOf(bookId)).find((path) => disk.size(path) !== null);
      if (index) disk.move(index, `${folder}/${REMOVED}`);
      if (!Object.keys(record.editions).some((id) => open.has(id))) disk.remove(folder);
    } catch {
      // The next start tries again.
    }
  };

  const dropEdition = (record: BookRecord, editionId: string) => {
    if (current?.editionId === editionId) current.stop.abort();
    problems.delete(editionId);
    if (Object.keys(record.editions).every((id) => id === editionId)) {
      dropBook(record.book.id);
    } else {
      delete record.editions[editionId];
      // On a full phone there is only room for the index once the file has gone.
      if (!save(record)) {
        tidy(record, true);
        save(record);
      }
      tidy(record);
    }
  };

  /** Reads what is on the phone, and takes away what a removal has left. Never fails: the app has to start. */
  const load = () => {
    coverRevision++;
    books.clear();
    unsaved.clear();
    lost.clear();
    unread = false;
    const mine = `${ROOT}/${safe(person!)}`;
    try {
      for (const id of disk.list(mine)) loadBook(id, `${mine}/${id}`);
    } catch {
      unread = true;
    }
  };

  const loadBook = (id: string, folder: string) => {
    try {
      if (disk.size(`${folder}/${REMOVED}`) !== null) return disk.remove(folder);
      const record = readSafely<BookRecord>(disk, `${folder}/${INDEX}`);
      // (Written by a newer app: left alone.)
      if (record && record.version > 1) return;
      if (record?.version !== 1 || !record.book?.id || !record.editions) {
        if (disk.list(folder).length) lost.add(id);
        return;
      }
      books.set(record.book.id, record);
      for (const [editionId, kept] of Object.entries(record.editions)) {
        // (Complete, but the app was ended before it could say so.)
        if (isComplete(record.book.id, kept.next)) finish(record, editionId);
        // Something has taken a file away. It is fetched again.
        else if (kept.now && !isComplete(record.book.id, kept.now)) {
          kept.next ??= kept.now;
          delete kept.now;
          save(record);
        }
      }
      tidy(record);
    } catch {
      // It can't be read now. That says nothing about the book.
      if (!books.has(id)) lost.add(id);
    }
  };

  /** The files of these books are there, but not what they are. The next download goes on from them. */
  const findLost = async (from: Remote) => {
    const mine = turn;
    for (const id of lost) {
      const folder = folderOf(id);
      loadBook(id, folder);
      if (books.has(id)) {
        lost.delete(id);
        continue;
      }
      let book: BookDetail;
      try {
        book = await from.book(id);
      } catch (error) {
        if (why(error) !== 'gone') throw error;
        if (mine !== turn) return;
        lost.delete(id);
        if (!books.has(id)) disk.remove(folder);
        continue;
      }
      if (mine !== turn) return;
      lost.delete(id);
      if (books.has(id) || book?.id !== id || !Array.isArray(book.editions)) continue;
      const names = disk.list(folder);
      const editions: BookRecord['editions'] = {};
      for (const e of book.editions)
        if (e.files.some((f) => names.some((name) => name.startsWith(`${safe(f.id)}-`))))
          editions[e.id] = { next: { stamp: stampOf(e), files: null } };
      if (!Object.keys(editions).length) continue;
      const record: BookRecord = { version: 1, book, editions };
      books.set(id, record);
      save(record);
    }
  };

  const finish = (record: BookRecord, editionId: string) => {
    const kept = record.editions[editionId]!;
    record.editions[editionId] = { now: kept.next! };
    save(record);
    tidy(record);
  };

  const plan = async (record: BookRecord, editionId: string, from: Remote): Promise<Copy> => {
    const edition = record.book.editions.find((e) => e.id === editionId);
    if (!edition) throw new Problem(GONE);
    const copy: Copy = { stamp: stampOf(edition), files: null };
    const known = record.editions[editionId]?.now?.files ?? [];
    const fileFor = (id: string): CopyFile => {
      const f = edition.files.find((x) => x.id === id);
      const old = known.find((x) => x.id === id && (!f || x.size === f.sizeBytes));
      return old ? { ...old } : { id, size: f?.sizeBytes ?? 0, ext: extOf(f?.name ?? '') };
    };
    if (edition.kind === 'audiobook') {
      copy.audio = withoutAddresses(await from.audio(editionId));
      copy.files = [...new Set(copy.audio.tracks.map((t) => t.fileId))].map(fileFor);
    } else {
      copy.files = edition.files.slice(0, 1).map((f) => fileFor(f.id));
    }
    if (!copy.files.length) throw new Problem(GONE);
    return copy;
  };

  const roomFor = (bookId: string, copy: Copy) => {
    let missing = 0;
    for (const f of copy.files!) {
      if (isWhole(bookId, f)) continue;
      const there = f.tag ? (disk.size(`${pathOf(bookId, f)}.part`) ?? 0) : 0;
      missing += Math.max(0, f.size - there);
    }
    const free = disk.free();
    if (missing + SPARE_BYTES > free)
      throw new Problem(`${FULL} ${bytes(missing)} more is needed, and ${bytes(free)} is free.`);
  };

  /** By the book's details. */
  const sizeOf = (record: BookRecord, fileId: string) =>
    record.book.editions.flatMap((e) => e.files).find((f) => f.id === fileId)?.sizeBytes;

  /** `replaces`: there is a copy that opens, and this is to be the next. */
  const getFile = async (
    record: BookRecord,
    f: CopyFile,
    from: Remote,
    stop: AbortController,
    replaces: boolean,
  ): Promise<void> => {
    const bookId = record.book.id;
    const here = () => !stop.signal.aborted;
    // It can be another version than when this began. Never add to a file from another one.
    const { tag, size } = await from.file(f.id);
    if (!here()) return;
    const listed = sizeOf(record, f.id);
    if (replaces && listed && size !== null && size !== listed) throw new Doubt();
    if (f.tag !== tag || (size !== null && size !== f.size)) {
      if (f.tag !== undefined && f.tag !== tag) disk.remove(`${pathOf(bookId, f)}.part`);
      f.tag = tag;
      if (size !== null) f.size = size;
      if (!save(record)) throw new Problem(FULL);
      if (isWhole(bookId, f)) return;
    }
    const part = `${pathOf(bookId, f)}.part`;
    let there = disk.size(part) ?? 0;
    if (there > f.size) {
      disk.remove(part);
      there = 0;
    }
    if (there < f.size || there === 0) {
      await from.download({
        id: f.id,
        to: part,
        from: there,
        tag,
        signal: stop.signal,
        onProgress: () => {
          if (!here() || now() - toldAt < TELL_MS) return;
          toldAt = now();
          changed();
        },
      });
      if (!here()) return;
      const got = disk.size(part) ?? 0;
      if (got < f.size) throw new Error('The download stopped halfway.');
      // (A server that doesn't say how big it is. The checksum decides.)
      if (!f.size && checksumOf(tag)) f.size = got;
    }
    const checksum = checksumOf(tag);
    const right =
      disk.size(part) === f.size &&
      canBe(f.ext, disk.start(part, 1024)) &&
      (!checksum || (await disk.sha256(part)).startsWith(checksum));
    if (!here()) return;
    if (!right) {
      disk.remove(part);
      const times = (damaged.get(f.id) ?? 0) + 1;
      damaged.set(f.id, times);
      // Once can happen: it can have changed on the server meanwhile.
      if (times > 1) {
        damaged.delete(f.id);
        throw new Problem(DAMAGED);
      }
      return getFile(record, f, from, stop, replaces);
    }
    damaged.delete(f.id);
    disk.move(part, pathOf(bookId, f));
  };

  const getEdition = async (record: BookRecord, editionId: string, from: Remote) => {
    const stop = new AbortController();
    const mine = { editionId, stop };
    current = mine;
    const here = () => !stop.signal.aborted;
    changed();
    try {
      const kept = record.editions[editionId]!;
      if (!kept.next!.files) {
        const next = await plan(record, editionId, from);
        if (!here()) return;
        kept.next = next;
        if (!save(record)) throw new Problem(FULL);
      }
      const copy = kept.next!;
      for (const f of copy.files!) {
        if (isWhole(record.book.id, f)) continue;
        roomFor(record.book.id, copy);
        await getFile(record, f, from, stop, !!kept.now);
        if (!here()) return;
        changed();
      }
      finish(record, editionId);
      problems.delete(editionId);
      void getCover(record, from);
    } catch (error) {
      if (!here()) return;
      if (error instanceof Doubt) {
        // The next refresh looks again.
        delete record.editions[editionId]?.next;
        save(record);
        tidy(record);
      } else if (error instanceof Problem) problems.set(editionId, error.message);
      // (The phone filled up while it was written.)
      else if (/ENOSPC|no space left/i.test(String(error)) || disk.free() < SPARE_BYTES / 4)
        problems.set(editionId, FULL);
      else throw error;
    } finally {
      if (current === mine) current = null;
      changed();
    }
  };

  const upNext = () => {
    for (const record of books.values())
      for (const [id, kept] of Object.entries(record.editions))
        if (kept.next && !problems.has(id)) return { record, id };
    return undefined;
  };

  let running: object | null = null;
  const run = async () => {
    const mine = turn;
    if (running === mine || !remote) return;
    running = mine;
    try {
      for (let next = upNext(); next && remote; next = upNext()) {
        const { record, id } = next;
        try {
          await getEdition(record, id, remote);
          if (mine !== turn) return;
          pause = RETRY_MS;
          waiting = false;
        } catch (error) {
          if (mine !== turn) return;
          const reason = why(error);
          if (reason === 'gone') {
            // Its files have changed, or it isn't there for this person any more. The server knows.
            if (await check(record, id)) continue;
            if (mine !== turn) return;
          }
          waiting = true;
          changed();
          if (reason !== 'ended') retryLater();
          return;
        }
      }
    } finally {
      if (running === mine) running = null;
    }
  };

  const retryLater = () => {
    clearTimeout(retry);
    retry = setTimeout(() => {
      retry = undefined;
      void run();
    }, pause);
    pause = Math.min(pause * 2, RETRY_MAX_MS);
  };

  const getCover = async (record: BookRecord, from: Remote) => {
    const of = record.book.coverUrl;
    if (!of || record.cover?.of === of) return;
    const file = `cover-${now().toString(36)}`;
    const mine = turn;
    try {
      await from.cover(of, `${folderOf(record.book.id)}/${file}`);
      if (mine !== turn || books.get(record.book.id) !== record) return;
      record.cover = { file, of };
      coverRevision++;
      save(record);
      tidy(record);
      changed();
    } catch {
      // The book opens without one too.
    }
  };

  /** What the server says about the book now. The copies on the phone follow. */
  const follow = (record: BookRecord, book: BookDetail) => {
    // (The sign-in page of a hotel is an answer too.)
    if (book?.id !== record.book.id || !Array.isArray(book.editions))
      throw new Error('This isn’t Carrel’s answer.');
    record.book = book;
    for (const [id, kept] of Object.entries(record.editions)) {
      const edition = book.editions.find((e) => e.id === id);
      if (!edition) {
        dropEdition(record, id);
        continue;
      }
      const stamp = stampOf(edition);
      if ((kept.next ?? kept.now)!.stamp === stamp) continue;
      if (current?.editionId === id) current.stop.abort();
      problems.delete(id);
      kept.next = { stamp, files: null };
    }
    if (books.get(book.id) !== record) return;
    save(record);
    tidy(record);
  };

  /** Whether the server has a newer version of what is on the phone. `follow` has looked at the book's details. */
  const checkFiles = async (
    record: BookRecord,
    editionId: string,
    from: Remote,
    stillHere: () => boolean,
  ) => {
    const kept = record.editions[editionId]!;
    const copy = kept.now;
    if (kept.next || !copy?.files) return;
    if (copy.audio) {
      // (Chapters can be named or moved while the files stay the same.)
      const audio = withoutAddresses(await from.audio(editionId));
      if (!stillHere() || record.editions[editionId] !== kept) return;
      const same = copy.files.map((f) => f.id).join();
      if ([...new Set(audio.tracks.map((t) => t.fileId))].join() === same) copy.audio = audio;
      else kept.next = { stamp: copy.stamp, files: null };
    } else {
      const { id: fileId, ext, tag: old } = copy.files[0]!;
      const { tag, size } = await from.file(fileId);
      if (!stillHere() || record.editions[editionId] !== kept || tag === old) return;
      const listed = sizeOf(record, fileId) ?? 0;
      // (Not what the server itself says that it has.)
      if (size !== null && size !== listed) return;
      kept.next = { stamp: copy.stamp, files: [{ id: fileId, size: listed, ext }] };
    }
    save(record);
  };

  /**
   * Asks about one book. Returns whether the server answered. `failed`: the edition with a file that the server
   * didn't have.
   */
  const check = async (record: BookRecord, failed?: string): Promise<boolean> => {
    const from = remote!;
    const mine = turn;
    const { id } = record.book;
    const stillHere = () => mine === turn && books.get(id) === record;
    try {
      const book = await from.book(id);
      if (!stillHere()) return true;
      const before = failed && JSON.stringify(record.editions[failed]?.next);
      follow(record, book);
      onBook?.(book);
      for (const editionId of Object.keys(record.editions)) {
        if (!stillHere() || !record.editions[editionId]) continue;
        try {
          await checkFiles(record, editionId, from, stillHere);
        } catch (error) {
          // The server can't find a file of an edition that it still lists. That takes nothing away here.
          if (stillHere() && why(error) !== 'gone') return false;
        }
      }
      if (stillHere()) {
        void getCover(record, from);
        // It says that nothing has changed, and still the file isn't there: don't ask for ever.
        const next = failed && record.editions[failed]?.next;
        if (next && JSON.stringify(next) === before) problems.set(failed, GONE);
      }
      changed();
      return true;
    } catch (error) {
      if (!stillHere()) return true;
      // The book itself isn't there for them. Only Carrel can say so: an outage, or the page of a hotel, never
      // takes a book away.
      if (why(error) !== 'gone') return false;
      for (const editionId of Object.keys(record.editions)) dropEdition(record, editionId);
      changed();
      return true;
    }
  };

  const stopAll = () => {
    turn = {};
    current?.stop.abort();
    current = null;
    clearTimeout(retry);
    retry = undefined;
    waiting = false;
    pause = RETRY_MS;
    clearTimeout(refreshLater);
    refreshLater = undefined;
    remote = null;
    refreshing = false;
    refreshAgain = false;
  };

  const refresh = async (force = false) => {
    if (!remote) return;
    // (The one that is going on can still fail.)
    if (refreshing) return void (refreshAgain = true);
    const wait = refreshedAt + REFRESH_MS - now();
    if (!force && wait > 0) {
      refreshLater ??= setTimeout(() => {
        refreshLater = undefined;
        void refresh();
      }, wait);
      return;
    }
    const mine = turn;
    refreshing = true;
    refreshAgain = false;
    try {
      if (lost.size) await findLost(remote);
      if (mine !== turn) return;
      for (const record of books.values()) {
        if (books.get(record.book.id) !== record) continue;
        const answered = await check(record);
        if (mine !== turn) return;
        if (!answered) return;
      }
      refreshedAt = now();
      changed();
      void run();
    } catch {
      // The server can't be reached. The next time.
    } finally {
      if (mine === turn) {
        refreshing = false;
        // (At once if this one failed, otherwise when it is time.)
        if (refreshAgain) void refresh();
      }
    }
  };

  const wake = () => {
    clearTimeout(retry);
    retry = undefined;
    pause = RETRY_MS;
    waiting = false;
    if (person && unread) load();
    for (const id of unsaved) {
      const record = books.get(id);
      if (record && save(record)) tidy(record);
    }
    void run();
    void refresh();
    changed();
  };

  const readState = (editionId: string): CopyState | null => {
    const record = bookOf(editionId);
    const kept = record?.editions[editionId];
    if (!record || !kept) return null;
    const { id } = record.book;
    const state: CopyState = {
      ready: !!kept.now,
      bytes: (kept.now?.files ?? []).reduce((n, f) => n + f.size, 0),
    };
    if (!kept.next) return state;
    const { files } = kept.next;
    const edition = record.book.editions.find((e) => e.id === editionId);
    let done = 0;
    for (const f of files ?? []) {
      if (isWhole(id, f)) done += f.size;
      else if (f.tag) done += disk.size(`${pathOf(id, f)}.part`) ?? 0;
    }
    const problem = problems.get(editionId);
    const step = problem
      ? 'problem'
      : current?.editionId === editionId
        ? 'running'
        : waiting || !remote
          ? 'waiting'
          : 'queued';
    const total = files?.reduce((n, f) => n + f.size, 0) || edition?.sizeBytes || 0;
    state.coming = { step, done, total, ...(problem ? { problem } : {}) };
    if (!kept.now) state.bytes = done;
    return state;
  };

  const othersFolders = () =>
    disk
      .list(ROOT)
      .filter((name) => name !== safe(person ?? ''))
      .map((name) => `${ROOT}/${name}`);

  return {
    /** What is on the phone for this person can be used from here on, with or without the server. */
    signedIn(userId: string, from: Remote | null) {
      stopAll();
      if (person !== userId) {
        person = userId;
        problems.clear();
        refreshedAt = -Infinity;
        // (What anyone else has here stays, and isn't shown: they can have to sign in again.)
        load();
      }
      remote = from;
      changed();
      void run();
      void refresh();
    },
    /** The session has ended by itself. The books stay, and still open. */
    ended() {
      stopAll();
      changed();
    },
    /** What others have on this phone, in bytes. Null: nothing. */
    others(): number | null {
      try {
        const folders = othersFolders();
        if (!folders.length) return null;
        const paths = folders.flatMap((mine) =>
          disk
            .list(mine)
            .flatMap((book) => disk.list(`${mine}/${book}`).map((f) => `${mine}/${book}/${f}`)),
        );
        return paths.reduce((n, path) => n + (disk.size(path) ?? 0), 0);
      } catch {
        return null;
      }
    },
    removeOthers() {
      for (const folder of othersFolders()) disk.remove(folder);
      changed();
    },
    /** They have signed out: their books go from the phone. */
    forget() {
      stopAll();
      const mine = person;
      person = null;
      coverRevision++;
      books.clear();
      problems.clear();
      open.clear();
      unsaved.clear();
      lost.clear();
      try {
        if (mine) disk.remove(`${ROOT}/${safe(mine)}`);
      } catch {
        // Only they would see it, and could remove it then.
      }
      changed();
    },
    download(book: BookDetail, editionId: string) {
      if (!person) return;
      const edition = book.editions.find((e) => e.id === editionId);
      if (!edition) return;
      problems.delete(editionId);
      const old = books.get(book.id);
      const record: BookRecord = old ?? { version: 1, book, editions: {} };
      const kept = record.editions[editionId];
      if (!kept?.next && !isComplete(book.id, kept?.now))
        record.editions[editionId] = { next: { stamp: stampOf(edition), files: null } };
      try {
        disk.remove(`${folderOf(book.id)}/${REMOVED}`);
      } catch {
        // Then it isn't there after the next start.
      }
      lost.delete(book.id);
      // Not even this fits.
      if (!save(record)) problems.set(editionId, FULL);
      books.set(book.id, record);
      changed();
      wake();
    },
    /** Stops a download, or takes the copy off the phone. A place that waits for the server isn't here. */
    remove(editionId: string) {
      const record = bookOf(editionId);
      if (!record) return;
      dropEdition(record, editionId);
      changed();
      void run();
    },
    /** Stops a newer version on its way. The copy that is there stays. */
    keepOld(editionId: string) {
      const record = bookOf(editionId);
      const kept = record?.editions[editionId];
      if (!record || !kept?.now || !kept.next) return;
      if (current?.editionId === editionId) current.stop.abort();
      kept.now.stamp = kept.next.stamp;
      delete kept.next;
      problems.delete(editionId);
      save(record);
      tidy(record);
      changed();
    },
    /** The connection may be back, or the app is on screen again. */
    wake,
    refresh,
    /** Something else got an answer about this book. */
    saw(book: BookDetail) {
      const record = books.get(book.id);
      if (!record || record.book === book) return;
      follow(record, book);
      changed();
      void run();
    },
    /** Carrel says that this book isn't there for this person. */
    gone(bookId: string) {
      const record = books.get(bookId);
      if (!record) return;
      for (const id of Object.keys(record.editions)) dropEdition(record, id);
      changed();
    },
    /** While a book is open its files stay, whatever happens. Returns how to say that it is closed. */
    hold(editionId: string) {
      open.set(editionId, (open.get(editionId) ?? 0) + 1);
      const bookId = bookOf(editionId)?.book.id;
      const mine = person;
      return () => {
        const left = (open.get(editionId) ?? 1) - 1;
        if (left > 0) return void open.set(editionId, left);
        open.delete(editionId);
        if (!bookId || person !== mine) return;
        const record = books.get(bookId);
        try {
          if (record) tidy(record);
          else disk.remove(folderOf(bookId));
        } catch {
          // The next start tries again.
        }
      };
    },
    /** The books on this phone, and those on their way. */
    books: () => [...books.values()].map((r) => r.book),
    book: (id: string): BookDetail | undefined => books.get(id)?.book,
    bookOfEdition: (id: string): BookDetail | undefined => bookOf(id)?.book,
    /** The copy that opens, or null. */
    copy(editionId: string) {
      const record = bookOf(editionId);
      const copy = record?.editions[editionId]?.now;
      if (!record || !copy?.files) return null;
      return {
        audio: copy.audio,
        files: copy.files.map((f) => ({
          id: f.id,
          size: f.size,
          uri: disk.uri(pathOf(record.book.id, f)),
        })),
      };
    },
    cover(book: { id: string }): string | undefined {
      const record = books.get(book.id);
      return record?.cover && disk.uri(`${folderOf(book.id)}/${record.cover.file}`);
    },
    /** The same, by the address of the cover: only if it is that one. */
    coverAt(url: string): string | undefined {
      const of = url.replace(/&size=\w+$/, '');
      for (const record of books.values())
        if (record.cover?.of === of) return this.cover(record.book);
      return undefined;
    },
    state(editionId: string): CopyState | null {
      const known = states.get(editionId);
      if (known !== undefined) return known;
      const state = readState(editionId);
      states.set(editionId, state);
      return state;
    },
    /** Whether anything is being fetched. */
    get busy() {
      return current !== null;
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    get revision() {
      return revision;
    },
    /** Only of the covers: they are in long lists, and a download changes much more often. */
    get coverRevision() {
      return coverRevision;
    },
  };
}

function withoutAddresses(audio: AudioResponse): AudioResponse {
  return { ...audio, tracks: audio.tracks.map((t) => ({ ...t, url: '' })) };
}
