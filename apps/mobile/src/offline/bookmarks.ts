import { isRefused, type Bookmark, type CarrelClient } from '@carrel/client';

import type { Db } from './disk';
import { oneAtATime } from './one-at-a-time';
import type { OwnDb } from './own-db';
import { askOnce, audioPlace, inTimesOf, type AudioPlace } from './timeline';

export type BookmarkAsks = Pick<
  CarrelClient,
  'bookmarks' | 'putBookmark' | 'deleteBookmark' | 'audio'
>;
type Waits = 'save' | 'delete' | null;
interface Row {
  id: string;
  body: string;
  waits: Waits;
}

export type Bookmarks = ReturnType<typeof createBookmarks>;

const NONE: readonly Bookmark[] = [];

/**
 * Someone's bookmarks: what the server last told, and over it what it doesn't have yet. A row that waits is its own
 * place in the queue. It is sent as it is now, as often as it takes: its id and `changedAt` make the same one count
 * once. What waits is only changed by the person, or by the answer to exactly what was sent.
 *
 * In an audiobook on the phone they have the time in the file too (timeline.ts): a chapter can get new audio on the
 * server while the older copy still plays. The server's own times of that moment turn one into the other.
 */
export function createBookmarks({
  own,
  person,
  now,
  isClosed,
  isHere,
}: {
  own: OwnDb;
  person: string;
  now: () => number;
  isClosed: () => boolean;
  /** Whether this edition is on the phone. */
  isHere: (editionId: string) => boolean;
}) {
  let read: { list: readonly Bookmark[]; unsent: number | null } | null = null;
  let client: BookmarkAsks | null = null;
  /** Of the server's last list. */
  let tag: string | undefined;
  const listeners = new Set<() => void>();

  const rows = (): Row[] =>
    own.exists ? own.open().all<Row>('select id, body, waits from bookmarks order by rowid') : [];
  const look = () => {
    if (read) return read;
    try {
      const all = rows();
      const list = all
        .filter((r) => r.waits !== 'delete')
        .map((r) => JSON.parse(r.body) as Bookmark)
        .sort((a, b) => a.fraction - b.fraction || a.createdAt.localeCompare(b.createdAt));
      return (read = { list, unsent: all.filter((r) => r.waits).length });
    } catch {
      return { list: NONE, unsent: null }; // Not now.
    }
  };
  /** Fails when it can't be written. Nothing has changed then. */
  const change = (act: (db: Db) => void) => {
    own.change(act);
    read = null;
    for (const listener of listeners) listener();
  };
  const forget = (id: string) => change((db) => db.run('delete from bookmarks where id = ?', id));

  /** Everything that waits goes, one after the other. Then what the server has takes the place of what was here. */
  const { go, stop } = oneAtATime(async () => {
    const mine = client;
    const over = () => isClosed() || client !== mine;
    if (!mine || over()) return;
    const audioOf = askOnce((editionId) => mine.audio(editionId));
    for (const { id, body, waits } of rows()) {
      if (!waits) continue;
      try {
        if (waits === 'delete') {
          await mine.deleteBookmark(id, person);
          if (over()) return;
          forget(id);
          continue;
        }
        const { id: _, ...bookmark } = JSON.parse(body) as Bookmark;
        const { inFile }: AudioPlace = bookmark.locator;
        const there = inFile ? inTimesOf(await audioOf(bookmark.editionId), bookmark) : bookmark;
        if (over()) return;
        const kept = JSON.stringify(await mine.putBookmark(id, { ...there, userId: person }));
        if (over()) return;
        // (Unless it was renamed or deleted here meanwhile.)
        const sent =
          "update bookmarks set body = ?, waits = null where id = ? and body = ? and waits = 'save'";
        change((db) => db.run(sent, kept, id, body));
      } catch (error) {
        if (over()) return;
        if ((error as { code?: unknown }).code === 'deleted') forget(id);
        // The book isn't there for them now. It can come back, so this stays, and is tried again later.
        else if (!isRefused(error)) throw error;
      }
    }
    const told = await mine.bookmarks(tag);
    if (over() || !told) return;
    const list: Bookmark[] = [];
    for (const b of told.bookmarks) {
      const { audioMs } = b.locator;
      const audio = audioMs !== undefined && isHere(b.editionId) && (await audioOf(b.editionId));
      const place = audio && audioPlace(b.editionId, audio.tracks, audioMs!);
      list.push(place ? { ...b, locator: { ...b.locator, ...place } } : b);
    }
    if (over()) return;
    change((db) => {
      db.run('delete from bookmarks where waits is null');
      const add = 'insert into bookmarks (id, body) values (?, ?) on conflict (id) do nothing';
      for (const b of list) db.run(add, b.id, JSON.stringify(b));
    });
    tag = told.tag ?? undefined;
  }, isClosed);

  return {
    /** The next answer of the library lets them go (`sync`). */
    connect(next: BookmarkAsks | null) {
      client = next;
      tag = undefined;
    },
    sync: go,
    /** In the order of the book. The same object until something changes. */
    get all() {
      return look().list;
    },
    /** Kept at once, and sent when that can be done. Fails when the phone is full. */
    save(bookmark: Omit<Bookmark, 'changedAt'>) {
      const last = look().list.find((b) => b.id === bookmark.id)?.changedAt;
      // (Later than the one before, whatever the clock says.)
      const at = Math.max(Math.floor(now()), last ? Date.parse(last) + 1 : 0);
      const body = JSON.stringify({ ...bookmark, changedAt: new Date(at).toISOString() });
      const put = `insert into bookmarks (id, body, waits) values (?, ?, 'save')
        on conflict (id) do update set body = excluded.body, waits = 'save' where waits is not 'delete'`;
      change((db) => db.run(put, bookmark.id, body));
      void go();
    },
    /** The server is told, also of one that it may never have seen: the answer to that can have been lost. */
    remove(id: string) {
      change((db) => db.run("update bookmarks set waits = 'delete' where id = ?", id));
      void go();
    },
    /** How many have a change that the server doesn't have. Null: that can't be read now. */
    get unsent() {
      return look().unsent;
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    close: stop,
  };
}
