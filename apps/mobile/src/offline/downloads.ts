import type { AudioResponse, BookDetail, Edition } from '@carrel/client';

import { bytes } from '../lib/format';
import type { Carried, Carrier } from './carrier';
import { closable, type Disk } from './disk';
import { SmallFile } from './small-file';

/**
 * One person's books on this phone. Each has a folder with its files and an index (small-file.ts), which says
 * what belongs there:
 *
 *   books/<person>/<book>/book.<n>.json        what the server said of the book, and the copies of its editions
 *   books/<person>/<book>/<file>-<version>.…   a whole file: its size and checksum are right
 *   books/<person>/<book>/….part               one that is on its way; it goes on from there
 *
 * A file gets its name only once it is whole, so whether a copy is complete can always be seen from the files.
 *
 * Nothing goes from the phone, or is replaced, because of an error, a doubt or a full phone. It goes when the
 * person says so, or when Carrel itself says that this very thing isn't there for them any more. So the index
 * names what is to go (`trash`), and nothing else is ever removed. A whole file that no index knows is taken in.
 *
 * Who writes to a `.part`: on Android 14 and later a job of Android's (carrier.ts), which goes on when the app is
 * closed. Otherwise this does, and only this: an edition is with one of the two, never with both, and a file that
 * this has written to stays with it until the app is started again.
 *
 * This belongs to the person it was opened for, until it is closed. Whatever is still going on then changes
 * nothing any more. Nothing here knows about Expo or React: phone.ts and index.ts do.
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
  /**
   * They cancelled this newer version, by its files: it isn't fetched again before there is yet another one. Empty:
   * the one that the server has when it is asked next.
   */
  skip?: string;
}
interface BookRecord {
  version: 1;
  /** By the server's last answer. */
  book: BookDetail;
  /** `of`: the address it is from, which changes with the cover. */
  cover?: { file: string; of: string };
  editions: Record<string, Kept>;
  /** Files that aren't needed any more. They go as soon as this is written, and the book isn't open. */
  trash?: string[];
  /** The whole book is to go. */
  removed?: true;
}

/** `waiting`: for a connection. It goes on by itself. */
export type Step = 'queued' | 'running' | 'waiting' | 'problem';
export interface CopyState {
  /** Can be opened without a connection. */
  ready: boolean;
  /** What it takes on the phone. */
  bytes: number;
  /** What is on its way: a first copy or, when it is `ready`, a newer version. */
  coming?: { step: Step; done: number; total: number; problem?: string; forWifi?: boolean };
}

/** The server, as far as this needs it. */
export interface Remote {
  server: string;
  /** Says who asks. */
  headers(): Record<string, string>;
  addressOf(fileId: string): string;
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
  cover(url: string): Promise<Uint8Array>;
  /** It has said, about a file, that they have to sign in again. */
  ended(): void;
}

export interface DownloadsOptions {
  disk: Disk;
  /** Nobody: there is nothing, and it stays that way. */
  person: string | null;
  /** `gone`: Carrel says that it isn't there (any more) for this person. `ended`: they have to sign in again. */
  why: (error: unknown) => 'gone' | 'ended' | 'connection';
  /** Where Android can go on with a download by itself. */
  carrier?: Carrier | null;
  /** Called with every answer about a book. */
  onBook?: (book: BookDetail) => void;
  now?: () => number;
}

const ROOT = 'books';
/** The index before it had numbers. */
const OLD_INDEX = ['book.json.new', 'book.json', 'book.json.old'];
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
/** By its name on the phone. */
const isFileOf = (fileId: string) => (name: string) => name.startsWith(`${safe(fileId)}-`);
const isSameTag = (a: string | undefined, b: string) =>
  a !== undefined && safe(a).slice(0, 16) === safe(b).slice(0, 16);
/** Tells what `checkFiles` finds from what it found before. */
const versionOf = ({ audio, files }: Copy) =>
  (audio ? files?.map((f) => f.id).join() : files?.[0]?.tag && safe(files[0].tag).slice(0, 16)) ??
  '';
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

/** What this has fetched itself since the app was started. Its last bytes can still be on their way. */
const fetchedHere = new Set<string>();
const AT_ONCE = 6;

const isFull = (error: unknown) => /ENOSPC|no space left/i.test(String(error));

export type Downloads = ReturnType<typeof createDownloads>;

export function createDownloads({
  disk: storage,
  person,
  why,
  carrier: android = null,
  onBook,
  now = Date.now,
}: DownloadsOptions) {
  // (Whoever isn't signed in has no say in it.)
  const carrier = person === null ? null : android;
  let carried: Carried = { ids: [], isRunning: false, isWaiting: false, results: {} };
  /** Editions that Android didn't take, or that were begun here: they need the app to stay open. */
  const doneHere = new Set<string>();
  /** Books that were removed, and that isn't on the phone yet: they would be back after the next start. */
  const unremoved = new Map<string, BookRecord>();
  /** Editions of which Android said that the server has another version, since they last went well. */
  const changedAgain = new Set<string>();
  const access = closable(storage);
  const { disk } = access;
  if (person === null) access.close();
  const root = `${ROOT}/${safe(person ?? '')}`;
  /**
   * The server, for one sign-in. Everything that waits for an answer holds the one it began with, and stops when
   * that isn't this one any more.
   */
  let link: { from: Remote } | null = null;
  const books = new Map<string, BookRecord>();
  const indexes = new Map<string, { file: SmallFile<BookRecord>; written: string | null }>();
  /** What is being fetched now. */
  let current: { editionId: string; stop: AbortController } | null = null;
  let waiting = false;
  /** The file that is being fetched here right now. */
  let transfer: AbortController | null = null;
  /** For what isn't fetched by Android, which sees to it by itself. */
  const needsWifi = () => !!carrier?.wifiOnly && !carrier.isOnWifi();
  let retry: ReturnType<typeof setTimeout> | undefined;
  let pause = RETRY_MS;
  const problems = new Map<string, string>();
  const damaged = new Map<string, number>();
  /** By book: how often it is open now. Its files stay until it is closed. */
  const open = new Map<string, number>();
  /** Books that were removed while they were open, as a whole or one edition, with files that are still there. */
  const leaving = new Map<string, string[]>();
  let refreshedAt = -Infinity;
  let refreshing = false;
  let refreshAgain = false;
  let refreshLater: ReturnType<typeof setTimeout> | undefined;
  /** Books whose index couldn't be written: the phone is full. It is tried again. */
  const unsaved = new Set<string>();
  /** Folders with a book in them whose index can't be read. The server knows what it was. */
  const lost = new Set<string>();
  let unread = person !== null;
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

  const folderOf = (bookId: string) => `${root}/${safe(bookId)}`;
  const pathOf = (bookId: string, f: CopyFile) => `${folderOf(bookId)}/${nameOf(f)}`;
  const isWhole = (bookId: string, f: CopyFile) =>
    f.tag !== undefined && disk.size(pathOf(bookId, f)) === f.size;
  const isComplete = (bookId: string, copy: Copy | undefined): copy is Copy =>
    !!copy?.files?.length && copy.files.every((f) => isWhole(bookId, f));

  const bookOf = (editionId: string) => {
    for (const record of books.values()) if (record.editions[editionId]) return record;
    return undefined;
  };

  const indexOf = (bookId: string) => {
    let index = indexes.get(bookId);
    if (!index) {
      const file = new SmallFile<BookRecord>(disk, `${folderOf(bookId)}/book`, OLD_INDEX);
      indexes.set(bookId, (index = { file, written: null }));
    }
    return index;
  };

  const write = (record: BookRecord) => {
    const { id } = record.book;
    const index = indexOf(id);
    const text = JSON.stringify(record);
    unsaved.add(id);
    if (index.written === text) return void unsaved.delete(id);
    // (If it can't be read back, it may not be there after the next start.)
    if (!index.file.write(record)) return;
    index.written = text;
    unsaved.delete(id);
  };

  /** Returns whether it is written. If not, what is in memory counts until the app is closed. */
  const save = (record: BookRecord): boolean => {
    try {
      write(record);
    } catch {
      // `wake` tries again.
    }
    return !unsaved.has(record.book.id);
  };

  const list = (bookId: string): string[] => {
    try {
      return disk.list(folderOf(bookId));
    } catch {
      return [];
    }
  };

  const neededOf = (record: BookRecord) => {
    const needed = new Set<string>(record.cover ? [record.cover.file] : []);
    for (const { now, next } of Object.values(record.editions))
      for (const f of [...(now?.files ?? []), ...(next?.files ?? [])])
        needed.add(nameOf(f)).add(`${nameOf(f)}.part`);
    return needed;
  };

  /** Everything there is of these files, except what is needed. */
  const discard = (record: BookRecord, fileIds: Iterable<string>, more: string[] = []) => {
    const names = [...list(record.book.id), ...more];
    const needed = neededOf(record);
    const trash = new Set(record.trash);
    for (const id of fileIds)
      for (const name of names.filter(isFileOf(id))) if (!needed.has(name)) trash.add(name);
    record.trash = [...trash];
  };

  /** `anyway`: also when the index can't be written, which may need the room. Only if the person said so. */
  const emptyTrash = (record: BookRecord, anyway = false) => {
    const { id } = record.book;
    if (!record.trash?.length || open.has(id) || (!anyway && unsaved.has(id))) return;
    const needed = neededOf(record);
    record.trash = record.trash.filter((name) => {
      if (needed.has(name)) return false;
      try {
        disk.remove(`${folderOf(id)}/${name}`);
        return false;
      } catch {
        // The next time.
        return true;
      }
    });
  };

  const clear = (bookId: string) => {
    clearFolder(disk, folderOf(bookId), indexOf(bookId).file);
    indexes.delete(bookId);
  };

  /** Returns whether it stays away after the next start. */
  const dropBook = (record: BookRecord): boolean => {
    const { id } = record.book;
    coverRevision++;
    books.delete(id);
    record.removed = true;
    const saved = save(record);
    unsaved.delete(id);
    if (!saved) unremoved.set(id, record);
    if (open.has(id)) {
      const files = [...(record.trash ?? []), ...(record.cover ? [record.cover.file] : [])];
      leaving.set(id, files);
      return saved;
    }
    try {
      clear(id);
      unremoved.delete(id);
      return true;
    } catch {
      // The next start goes on with it.
      return saved;
    }
  };

  /** Once more, for what couldn't be written then. Returns whether these stay away now. */
  const removeAgain = (record: BookRecord): boolean => {
    unremoved.delete(record.book.id);
    return dropBook(record);
  };

  /** Nothing is written for this edition any more, by whoever was at it. */
  const halt = (editionId: string) => {
    if (current?.editionId === editionId) current.stop.abort();
    if (!carried.ids.includes(editionId)) return;
    carrier!.remove(editionId);
    carried = { ...carried, ids: carried.ids.filter((id) => id !== editionId) };
  };

  /** The person said so, or Carrel doesn't have it for them any more. */
  const dropEdition = (record: BookRecord, editionId: string): boolean => {
    halt(editionId);
    problems.delete(editionId);
    const { now, next } = record.editions[editionId]!;
    const files = [...(now?.files ?? []), ...(next?.files ?? [])];
    const listed = record.book.editions.find((e) => e.id === editionId)?.files ?? [];
    delete record.editions[editionId];
    discard(
      record,
      [...files, ...listed].map((f) => f.id),
      files.map(nameOf),
    );
    if (!Object.keys(record.editions).length) return dropBook(record);
    // On a full phone there is only room for the index once the files have gone.
    const saved = save(record);
    if (open.has(record.book.id)) {
      leaving.set(record.book.id, []);
      return saved;
    }
    emptyTrash(record, true);
    return saved || save(record);
  };

  /** Reads what is on the phone. Never fails: the app has to start. */
  const load = () => {
    coverRevision++;
    // (A second time: a phone can be busy for a moment.)
    for (let tries = 0; tries < 2 && (unread || lost.size); tries++) {
      try {
        for (const id of disk.list(root)) if (!books.has(id)) loadBook(id);
        unread = false;
      } catch {
        // `wake` tries again.
      }
    }
  };

  const loadBook = (id: string) => {
    if (unremoved.has(id)) return;
    lost.delete(id);
    indexes.delete(id);
    const { file } = indexOf(id);
    try {
      const names = disk.list(folderOf(id));
      const [record] = file.look();
      // (Written by a newer app: left alone.)
      if (record && record.version > 1) return;
      // (The file is how a version that nobody had yet marked it.)
      if ((record?.removed && !file.stale) || names.includes('removed')) {
        books.delete(id);
        try {
          clear(id);
        } catch {
          // The next start goes on with it.
        }
        return;
      }
      if (record?.version !== 1 || record.removed || !record.book?.id || !record.editions) {
        if (names.length && !books.has(id)) lost.add(id);
        return;
      }
      // There is a newer index, which can't be read now. By that one, what was trash can be needed again.
      if (file.stale) record.trash = [];
      else indexOf(id).written = JSON.stringify(record);
      books.set(id, record);
      for (const [editionId, kept] of Object.entries(record.editions)) {
        // (Complete, but the app was ended before it could say so.)
        if (isComplete(id, kept.next)) {
          if (file.stale) record.editions[editionId] = { now: kept.next };
          else finish(record, editionId);
        }
        // Something has taken a file away. It is fetched again.
        else if (kept.now && !isComplete(id, kept.now)) {
          kept.next ??= kept.now;
          delete kept.now;
        }
      }
      takeIn(record, names);
      if (file.stale) return;
      const covers = names.filter(
        (name) => name.startsWith('cover-') && name !== record.cover?.file,
      );
      if (covers.length) record.trash = [...new Set([...(record.trash ?? []), ...covers])];
      if (save(record)) emptyTrash(record);
    } catch {
      // It can't be read now. That says nothing about the book.
      if (!books.has(id)) lost.add(id);
    }
  };

  /** A whole file that the index doesn't know. The next refresh compares it with the server's. */
  const takeIn = (record: BookRecord, names: string[]) => {
    const { id } = record.book;
    for (const edition of record.book.editions) {
      const f = edition.files[0];
      if (edition.kind === 'audiobook' || !f || record.editions[edition.id]?.now) continue;
      const ext = extOf(f.name);
      const name = names.find(
        (n) =>
          isFileOf(f.id)(n) &&
          n.endsWith(ext) &&
          !n.endsWith('.part') &&
          !record.trash?.includes(n) &&
          disk.size(`${folderOf(id)}/${n}`) === f.sizeBytes &&
          canBe(ext, disk.start(`${folderOf(id)}/${n}`, 1024)),
      );
      if (!name) continue;
      const tag = name.slice(safe(f.id).length + 1, name.length - ext.length);
      const found = { stamp: stampOf(edition), files: [{ id: f.id, size: f.sizeBytes, ext, tag }] };
      const next = record.editions[edition.id]?.next;
      record.editions[edition.id] = {
        now: found,
        ...(next && next.stamp !== found.stamp ? { next } : {}),
      };
    }
  };

  /** The files of these books are there, but not what they are. */
  const findLost = async (mine: NonNullable<typeof link>) => {
    // (Not `lost` itself: looking at one takes it out, and can put it back.)
    const ids = [...lost];
    for (const id of ids) {
      loadBook(id);
      if (!lost.has(id)) continue;
      let book: BookDetail;
      try {
        book = await mine.from.book(id);
      } catch (error) {
        if (link !== mine) return;
        if (why(error) !== 'gone') throw error;
        // Carrel says that it isn't there for them any more.
        lost.delete(id);
        clear(id);
        continue;
      }
      if (link !== mine) return;
      if (!lost.has(id) || books.has(id) || !isBook(book, id)) continue;
      const names = disk.list(folderOf(id));
      const record: BookRecord = { version: 1, book, editions: {} };
      takeIn(record, names);
      // (The rest of it is still missing, or what an audiobook's parts are. What is there isn't fetched again.)
      for (const e of book.editions)
        if (!record.editions[e.id] && e.files.some((f) => names.some(isFileOf(f.id))))
          record.editions[e.id] = { next: { stamp: stampOf(e), files: null } };
      if (!Object.keys(record.editions).length) continue;
      lost.delete(id);
      books.set(id, record);
      save(record);
    }
  };

  const finish = (record: BookRecord, editionId: string) => {
    const { now, next } = record.editions[editionId]!;
    record.editions[editionId] = { now: next! };
    const old = now?.files ?? [];
    discard(record, new Set([...old, ...next!.files!].map((f) => f.id)), old.map(nameOf));
    if (save(record)) emptyTrash(record);
  };

  const plan = async (
    record: BookRecord,
    editionId: string,
    from: Remote,
    here: () => boolean,
  ): Promise<Copy> => {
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
      // It has got a file since the book was looked up. (This then starts anew, knowing how big it is.)
      if (copy.audio.tracks.some((t) => !edition.files.some((f) => f.id === t.fileId))) {
        const book = await from.book(record.book.id);
        if (here()) follow(record, book);
      }
      copy.files = [...new Set(copy.audio.tracks.map((t) => t.fileId))].map(fileFor);
    } else {
      copy.files = edition.files.slice(0, 1).map((f) => fileFor(f.id));
    }
    if (!copy.files.length) throw new Problem(GONE);
    return copy;
  };

  const missingOf = (bookId: string, copy: Copy) => {
    let missing = 0;
    for (const f of copy.files ?? []) {
      if (isWhole(bookId, f)) continue;
      const there = f.tag ? (disk.size(`${pathOf(bookId, f)}.part`) ?? 0) : 0;
      missing += Math.max(0, f.size - there);
    }
    return missing;
  };

  const roomFor = (bookId: string, copy: Copy) => {
    const missing = missingOf(bookId, copy);
    let free = disk.free();
    // (What comes before it needs its room too.)
    for (const id of carried.ids) {
      const record = bookOf(id);
      const next = record?.editions[id]?.next;
      if (record && next && next !== copy) free -= missingOf(record.book.id, next);
    }
    free = Math.max(0, free);
    if (missing + SPARE_BYTES > free)
      throw new Problem(`${FULL} ${bytes(missing)} more is needed, and ${bytes(free)} is free.`);
  };

  /** By the book's details. */
  const sizeOf = (record: BookRecord, fileId: string) =>
    record.book.editions.flatMap((e) => e.files).find((f) => f.id === fileId)?.sizeBytes;

  /**
   * Which version of the file the server has: it can be another one than when this began. Never add to a file from
   * another one. `replaces`: there is a copy that opens, and this is to be the next.
   */
  const lookAt = async (
    record: BookRecord,
    f: CopyFile,
    from: Remote,
    stop: AbortController,
    replaces: boolean,
  ): Promise<string> => {
    const bookId = record.book.id;
    const { tag, size } = await from.file(f.id);
    if (stop.signal.aborted) return tag;
    const listed = sizeOf(record, f.id);
    if (replaces && listed && size !== null && size !== listed) throw new Doubt();
    if (f.tag !== tag || (size !== null && size !== f.size)) {
      if (f.tag !== undefined && !isSameTag(f.tag, tag)) disk.remove(`${pathOf(bookId, f)}.part`);
      f.tag = tag;
      if (size !== null) f.size = size;
      write(record);
    }
    return tag;
  };

  const getFile = async (
    record: BookRecord,
    f: CopyFile,
    from: Remote,
    stop: AbortController,
    replaces: boolean,
  ): Promise<void> => {
    const bookId = record.book.id;
    const here = () => !stop.signal.aborted;
    const tag = await lookAt(record, f, from, stop, replaces);
    if (!here() || isWhole(bookId, f)) return;
    const part = `${pathOf(bookId, f)}.part`;
    fetchedHere.add(disk.uri(part));
    let there = disk.size(part) ?? 0;
    if (there > f.size) {
      disk.remove(part);
      there = 0;
    }
    if (there < f.size || there === 0) {
      if (needsWifi()) throw new Error('Not on mobile data.');
      const mine = new AbortController();
      const end = () => mine.abort();
      stop.signal.addEventListener('abort', end, { once: true });
      transfer = mine;
      await from.download({
        id: f.id,
        to: part,
        from: there,
        tag,
        signal: mine.signal,
        onProgress: () => {
          if (!here()) return;
          // The connection works: after the next drop it doesn't have to wait long.
          pause = RETRY_MS;
          if (now() - toldAt < TELL_MS) return;
          toldAt = now();
          if (needsWifi()) end();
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

  /** Android gets the files of this one, also when the app is closed. False: it has to be done here. */
  const handOver = async (
    carrier: Carrier,
    record: BookRecord,
    editionId: string,
    from: Remote,
    stop: AbortController,
  ): Promise<boolean> => {
    const { id, title } = record.book;
    const { next, now: old } = record.editions[editionId]!;
    const files = next!.files!;
    const todo = files.filter((f) => !isWhole(id, f));
    const looks = [...todo];
    let failed: { error: unknown } | undefined;
    // (Several at a time: the person can put the phone away any moment, and only an app on the screen may ask.)
    await Promise.all(
      Array.from({ length: AT_ONCE }, async () => {
        for (let f = looks.shift(); f && !stop.signal.aborted; f = looks.shift())
          await lookAt(record, f, from, stop, !!old).catch((error) => {
            looks.length = 0;
            failed ??= { error };
          });
      }),
    );
    if (stop.signal.aborted) return true;
    // (Only now that none of them is on its way any more: a late answer could undo what the next try finds.)
    if (failed) throw failed.error;
    const missing = todo.filter((f) => !isWhole(id, f));
    const uriOf = (f: CopyFile) => disk.uri(pathOf(id, f));
    if (
      !missing.length ||
      missing.some((f) => !f.size || !checksumOf(f.tag!) || fetchedHere.has(`${uriOf(f)}.part`))
    )
      return false;
    roomFor(id, next!);
    write(record);
    const answer = carrier.add(
      {
        id: editionId,
        title,
        items: missing.map((f) => ({
          url: from.addressOf(f.id),
          part: `${uriOf(f)}.part`,
          path: uriOf(f),
          size: f.size,
          tag: f.tag!,
        })),
      },
      from.headers(),
    );
    // (The app isn't on the screen any more. When it is again, this goes on.)
    if (answer === 'later') throw new Error('Not now.');
    if (answer === 'no') return false;
    carried = carrier.state();
    return true;
  };

  /** Something about what Android fetches has changed, maybe while the app was closed. */
  const hear = () => {
    if (!carrier || access.closed) return;
    carried = carrier.state();
    let again = false;
    for (const [id, result] of Object.entries(carried.results)) {
      const record = bookOf(id);
      if (result === 'cancelled') {
        if (isCancelled(record, id)) carrier.heard(id);
        continue;
      }
      carrier.heard(id);
      if (!record?.editions[id]?.next) continue;
      if (result === 'full') problems.set(id, FULL);
      else if (result === 'damaged') problems.set(id, DAMAGED);
      else if (result === 'ended') {
        waiting = true;
        link?.from.ended();
      }
      // Gone, or another version. The server is asked what it has now. (If it never fits, not without a pause.)
      else if (changedAgain.has(id)) {
        waiting = true;
        retryLater();
      } else {
        changedAgain.add(id);
        again = true;
      }
    }
    if (Object.keys(carried.results).length) carried = carrier.state();
    for (const record of books.values())
      for (const [id, kept] of Object.entries(record.editions))
        if (current?.editionId !== id && isComplete(record.book.id, kept.next)) {
          finish(record, id);
          problems.delete(id);
          changedAgain.delete(id);
          if (link) void getCover(record, link.from);
        }
    changed();
    if (again) void run();
  };

  /** In the notification, maybe while the app was closed. Returns whether that is done, and written down. */
  const isCancelled = (record: BookRecord | undefined, editionId: string): boolean => {
    if (!record) {
      const has = ({ book }: BookRecord) => book.editions.some((e) => e.id === editionId);
      const removed = [...unremoved.values()].find(has);
      if (removed) return removeAgain(removed);
      const others = [...books.values()].find(has);
      if (others) return !unsaved.has(others.book.id) || save(others);
      // (Its index can't be read now.)
      return !unread && !lost.size;
    }
    // (Or only an older one.)
    if (indexOf(record.book.id).file.stale) return false;
    if (record.editions[editionId]!.next) return cancel(record, editionId);
    return !unsaved.has(record.book.id) || save(record);
  };

  /** Stops a download. A copy that opens stays. Returns whether that is written. */
  const cancel = (record: BookRecord, editionId: string): boolean => {
    const kept = record.editions[editionId]!;
    if (!kept.now) return dropEdition(record, editionId);
    if (!kept.next) return true;
    halt(editionId);
    kept.now.stamp = kept.next.stamp;
    kept.skip = versionOf(kept.next);
    const files = kept.next.files ?? [];
    delete kept.next;
    problems.delete(editionId);
    discard(
      record,
      files.map((f) => f.id),
    );
    if (!save(record)) return false;
    emptyTrash(record);
    return true;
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
        const next = await plan(record, editionId, from, here);
        if (!here()) return;
        kept.next = next;
        write(record);
      }
      const copy = kept.next!;
      if (carrier && (await handOver(carrier, record, editionId, from, stop)))
        return void doneHere.delete(editionId);
      if (!here()) return;
      doneHere.add(editionId);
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
      } else if (error instanceof Problem) problems.set(editionId, error.message);
      // (The phone filled up while it was written.)
      else if (isFull(error) || disk.free() < SPARE_BYTES / 4) problems.set(editionId, FULL);
      else throw error;
    } finally {
      if (current === mine) current = null;
      changed();
    }
  };

  const upNext = () => {
    for (const record of books.values())
      for (const [id, kept] of Object.entries(record.editions))
        if (
          kept.next &&
          !problems.has(id) &&
          !carried.ids.includes(id) &&
          carried.results[id] !== 'cancelled'
        )
          return { record, id };
    return undefined;
  };

  let running: object | null = null;
  const run = async () => {
    const mine = link;
    if (!mine || running === mine) return;
    running = mine;
    try {
      for (let next = upNext(); next; next = upNext()) {
        const { record, id } = next;
        try {
          await getEdition(record, id, mine.from);
          if (link !== mine) return;
          pause = RETRY_MS;
          waiting = false;
        } catch (error) {
          if (link !== mine) return;
          const reason = why(error);
          if (reason === 'gone') {
            // Its files have changed, or it isn't there for this person any more. The server knows.
            const answered = await check(record, mine, id);
            if (link !== mine) return;
            if (answered) continue;
          }
          waiting = true;
          changed();
          if (reason === 'ended') mine.from.ended();
          else retryLater();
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
    const { id } = record.book;
    const mine = link;
    try {
      const image = await from.cover(of);
      if (link !== mine || books.get(id) !== record) return;
      const file = `cover-${now().toString(36)}`;
      const old = record.cover?.file;
      disk.write(`${folderOf(id)}/${file}`, image);
      record.cover = { file, of };
      if (old && old !== file) record.trash = [...(record.trash ?? []), old];
      coverRevision++;
      if (save(record)) emptyTrash(record);
      changed();
    } catch {
      // The book opens without one too.
    }
  };

  /** What the server says about the book now. The copies on the phone follow. */
  const follow = (record: BookRecord, book: BookDetail) => {
    if (!isBook(book, record.book.id)) throw new Error('This isn’t Carrel’s answer.');
    record.book = book;
    for (const [id, kept] of Object.entries(record.editions)) {
      const edition = book.editions.find((e) => e.id === id);
      if (!edition) {
        dropEdition(record, id);
        continue;
      }
      const stamp = stampOf(edition);
      if ((kept.next ?? kept.now)!.stamp === stamp) continue;
      halt(id);
      problems.delete(id);
      kept.next = { stamp, files: null };
      delete kept.skip;
    }
    if (books.get(book.id) !== record) return;
    if (save(record)) emptyTrash(record);
  };

  const isSkipped = ({ skip }: Kept, version: string) => skip === '' || skip === version;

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
      const version = [...new Set(audio.tracks.map((t) => t.fileId))].join();
      if (version === versionOf(copy)) {
        copy.audio = audio;
        delete kept.skip;
      } else if (isSkipped(kept, version)) kept.skip = version;
      else {
        kept.next = { stamp: copy.stamp, files: null };
        delete kept.skip;
      }
    } else {
      const { id: fileId, ext, tag: old } = copy.files[0]!;
      const { tag, size } = await from.file(fileId);
      if (!stillHere() || record.editions[editionId] !== kept || isSameTag(old, tag)) return;
      const listed = sizeOf(record, fileId) ?? 0;
      // (Not what the server itself says that it has.)
      if (size !== null && size !== listed) return;
      const version = safe(tag).slice(0, 16);
      if (isSkipped(kept, version)) kept.skip = version;
      else {
        kept.next = { stamp: copy.stamp, files: [{ id: fileId, size: listed, ext }] };
        delete kept.skip;
      }
    }
    save(record);
  };

  /**
   * Asks about one book. Returns whether the server answered. `failed`: the edition with a file that the server
   * didn't have.
   */
  const check = async (
    record: BookRecord,
    mine: NonNullable<typeof link>,
    failed?: string,
  ): Promise<boolean> => {
    const { from } = mine;
    const { id } = record.book;
    const stillHere = () => link === mine && books.get(id) === record;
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
    link = null;
    current?.stop.abort();
    current = null;
    clearTimeout(retry);
    retry = undefined;
    waiting = false;
    pause = RETRY_MS;
    clearTimeout(refreshLater);
    refreshLater = undefined;
    refreshing = false;
    refreshAgain = false;
  };

  const refresh = async (force = false) => {
    const mine = link;
    if (!mine) return;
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
    refreshing = true;
    refreshAgain = false;
    try {
      if (lost.size) await findLost(mine);
      if (link !== mine) return;
      for (const record of books.values()) {
        const answered = await check(record, mine);
        if (link !== mine || !answered) return;
      }
      refreshedAt = now();
      changed();
      void run();
    } catch {
      // The server can't be reached. The next time.
    } finally {
      if (link === mine) {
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
    if (access.closed) return;
    // (Of a copy: what fails again is put back.)
    const again = [...unremoved.values()];
    for (const record of again) removeAgain(record);
    if (unread || lost.size) load();
    for (const [id, record] of books) {
      // (Not while it is being changed.)
      if (indexOf(id).file.stale && !(current && record.editions[current.editionId])) loadBook(id);
      else if (unsaved.has(id) && save(record)) emptyTrash(record);
    }
    carrier?.wake();
    hear();
    void run();
    void refresh();
    changed();
  };

  /** Of what Android fetches. It doesn't begin before there is a connection. */
  const stepOf = (turn: number): Step =>
    !carried.isRunning
      ? 'waiting'
      : turn > 0
        ? 'queued'
        : carried.isWaiting
          ? 'waiting'
          : 'running';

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
    const turn = carried.ids.indexOf(editionId);
    const step = problem
      ? 'problem'
      : turn >= 0
        ? stepOf(turn)
        : current?.editionId === editionId
          ? 'running'
          : waiting || !link
            ? 'waiting'
            : 'queued';
    const forWifi =
      turn >= 0
        ? !carried.isRunning && carrier!.wifiOnly
        : step === 'waiting' && !!link && needsWifi();
    const total = files?.reduce((n, f) => n + f.size, 0) || edition?.sizeBytes || 0;
    state.coming = {
      step,
      done,
      total,
      ...(problem ? { problem } : {}),
      ...(forWifi ? { forWifi } : {}),
    };
    if (!kept.now) state.bytes = done;
    return state;
  };

  load();
  const unsubscribe = carrier?.subscribe(hear);
  return {
    /** The server can be asked from here on, or not any more: the books stay, and still open. */
    connect(from: Remote | null) {
      stopAll();
      if (access.closed) return;
      link = from && { from };
      // What Android has goes on if it is for the same person and server.
      if (from) carrier?.open(person!, from.server, from.headers());
      else carrier?.clear();
      hear();
      changed();
      void run();
      void refresh();
    },
    /** For good. */
    close() {
      stopAll();
      // (Before anything is removed: from here on nobody writes to these files.)
      if (!access.closed) carrier?.clear();
      unsubscribe?.();
      carried = { ids: [], isRunning: false, isWaiting: false, results: {} };
      access.close();
      changed();
    },
    download(book: BookDetail, editionId: string) {
      if (access.closed) return;
      const edition = book.editions.find((e) => e.id === editionId);
      if (!edition) return;
      problems.delete(editionId);
      const old = books.get(book.id);
      const record: BookRecord = old ?? { version: 1, book, editions: {} };
      const kept = record.editions[editionId];
      if (!kept?.next && !kept?.now)
        record.editions[editionId] = { next: { stamp: stampOf(edition), files: null } };
      else if (kept.skip !== undefined) delete kept.skip;
      // (They want it after all.)
      if (carried.results[editionId] === 'cancelled') {
        carrier!.heard(editionId);
        carried = carrier!.state();
      }
      lost.delete(book.id);
      unremoved.delete(book.id);
      // What it had before, it has again. The files that are still open go when they are closed, unless this needs them.
      if (!old) {
        indexOf(book.id).file.look();
        const files = leaving.get(book.id);
        if (files?.length) record.trash = files;
      }
      leaving.delete(book.id);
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
      if (!record?.editions[editionId]?.now) return;
      cancel(record, editionId);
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
    /**
     * Asks about one book now, not with the next refresh, and does what the server says. Returns whether that is
     * done, or the book isn't here.
     */
    async check(bookId: string): Promise<boolean> {
      const mine = link;
      const record = books.get(bookId);
      if (!record) return true;
      if (!mine || !(await check(record, mine))) return false;
      void run();
      return true;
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
      const id = bookOf(editionId)?.book.id;
      if (!id) return () => {};
      open.set(id, (open.get(id) ?? 0) + 1);
      let held = true;
      return () => {
        if (!held) return;
        held = false;
        const left = open.get(id)! - 1;
        if (left > 0) return void open.set(id, left);
        open.delete(id);
        const removed = leaving.delete(id);
        const record = books.get(id);
        if (record) {
          emptyTrash(record, removed);
          // (Now there can be room for the index on a full phone. Without it the next start gets them again.)
          if (removed && unsaved.has(id)) save(record);
          return;
        }
        if (!removed) return;
        try {
          clear(id);
        } catch {
          // The next start goes on with it.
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
      try {
        const state = readState(editionId);
        states.set(editionId, state);
        return state;
      } catch {
        // The phone can't say now how far it is.
        const kept = bookOf(editionId)?.editions[editionId];
        return kept ? { ready: !!kept.now, bytes: 0 } : null;
      }
    },
    /** Whether Android can download while the app is closed. */
    inBackground: carrier !== null,
    /** Whether everything that is on its way goes on when the app is closed now. */
    get goesOn() {
      return carrier !== null && ![...doneHere].some((id) => bookOf(id)?.editions[id]?.next);
    },
    get wifiOnly() {
      return carrier?.wifiOnly ?? false;
    },
    set wifiOnly(only: boolean) {
      if (!carrier) return;
      carrier.wifiOnly = only;
      if (needsWifi()) transfer?.abort();
      hear();
      if (!only) void run();
    },
    /** Whether anything is being fetched here, by the app itself. */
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

/** (The sign-in page of a hotel is an answer too.) */
const isBook = (book: BookDetail | undefined, id: string) =>
  book?.id === id && Array.isArray(book.editions);

/** Who has books here, and how much room they take. */
export function booksOnPhone(disk: Disk): { person: string; bytes: number }[] {
  return disk.list(ROOT).flatMap((person) => {
    const mine = `${ROOT}/${person}`;
    const paths = disk
      .list(mine)
      .flatMap((book) => disk.list(`${mine}/${book}`).map((f) => `${mine}/${book}/${f}`));
    if (!paths.length) return [];
    return [{ person, bytes: paths.reduce((n, path) => n + (disk.size(path) ?? 0), 0) }];
  });
}

/** The index goes last: until then it says that the rest is to go. */
function clearFolder(disk: Disk, folder: string, index: SmallFile<BookRecord>) {
  for (const name of disk.list(folder))
    if (!/^book\.(\d+\.)?json/.test(name)) disk.remove(`${folder}/${name}`);
  index.remove();
  disk.remove(folder);
}

/** Goes on with what an earlier removal couldn't, for everyone. */
export function finishRemovals(disk: Disk) {
  for (const person of disk.list(ROOT)) {
    const mine = `${ROOT}/${person}`;
    for (const id of disk.list(mine)) {
      const index = new SmallFile<BookRecord>(disk, `${mine}/${id}/book`, OLD_INDEX);
      if (index.look()[0]?.removed && !index.stale) clearFolder(disk, `${mine}/${id}`, index);
    }
  }
}

/** All of someone's. Fails when something stays; each book that was reached is marked, and goes at the next start. */
export function removeBooks(disk: Disk, person: string) {
  const mine = `${ROOT}/${safe(person)}`;
  let failure: unknown;
  for (const id of disk.list(mine)) {
    const folder = `${mine}/${id}`;
    const index = new SmallFile<BookRecord>(disk, `${folder}/book`, OLD_INDEX);
    try {
      const book = { id } as BookDetail;
      index.write({ version: 1, book, editions: {}, removed: true }, true);
    } catch {
      // (A full phone.) Then it is up to removing them.
    }
    try {
      clearFolder(disk, folder, index);
    } catch (error) {
      failure = error;
    }
  }
  if (failure) throw failure;
  disk.remove(mine);
}
