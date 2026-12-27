import { isRefused } from '@carrel/client';

import type { Db } from './disk';
import { oneAtATime } from './one-at-a-time';
import type { OwnDb } from './own-db';

interface Mark {
  id: string;
  fraction: number;
  createdAt: string;
  changedAt: string;
  /** Null: it waits, but not because they changed it. */
  mine?: string | null;
}
interface Row {
  id: string;
  body: string;
  waits: 'save' | 'delete' | null;
}

/** How one kind of them goes to the server and comes from there, for one round of sending. */
export interface MarksThere<T> {
  /** Answers with what the server has now. `note` writes something down with it first, whatever they change meanwhile. */
  put(mark: T, note: (more: Partial<T>) => void): Promise<T>;
  remove(id: string): Promise<unknown>;
  /** All of them. Null: nothing changed since this tag. */
  all(tag: string | undefined): Promise<{ tag: string | null; marks: T[] } | null>;
}

/**
 * Someone's bookmarks, or their highlights: what the server last told, and over it what it doesn't have yet. A row that
 * waits is its own place in the queue. It is sent as it is now, as often as it takes. What waits is only changed by the
 * person, or by the answer to exactly what was sent.
 */
export function createMarks<T extends Mark, Client>({
  table,
  own,
  now,
  isClosed,
  there,
}: {
  table: 'bookmarks' | 'highlights';
  own: OwnDb;
  now: () => number;
  isClosed: () => boolean;
  /** `check` fails when it is no longer theirs to ask: they left, or signed in anew. */
  there: (client: Client, check: () => void) => MarksThere<T>;
}) {
  let read: { list: readonly T[]; unsent: number | null } | null = null;
  let client: Client | null = null;
  /** Of the server's last list. */
  let tag: string | undefined;
  const none: readonly T[] = [];
  const listeners = new Set<() => void>();

  const rows = (): Row[] =>
    own.exists ? own.open().all<Row>(`select id, body, waits from ${table} order by rowid`) : [];
  const rowOf = (db: Db, id: string) =>
    db.all<Row>(`select id, body, waits from ${table} where id = ?`, id)[0];
  const markOf = (row: Row) => JSON.parse(row.body) as T;
  const look = () => {
    if (read) return read;
    try {
      const all = rows();
      const list = all
        .filter((r) => r.waits !== 'delete')
        .map(markOf)
        .sort((a, b) => a.fraction - b.fraction || a.createdAt.localeCompare(b.createdAt));
      const theirs = all.filter(
        (r) => r.waits === 'delete' || (r.waits && markOf(r).mine !== null),
      );
      return (read = { list, unsent: theirs.length });
    } catch {
      return { list: none, unsent: null }; // Not now.
    }
  };
  /** Fails when it can't be written. Nothing has changed then. */
  const change = (act: (db: Db) => void) => {
    own.change(act);
    read = null;
    for (const listener of listeners) listener();
  };
  const forget = (id: string) => change((db) => db.run(`delete from ${table} where id = ?`, id));
  const write = (db: Db, mark: T, waits: Row['waits']) =>
    db.run(
      `insert into ${table} (id, body, waits) values (?, ?, ?)
        on conflict (id) do update set body = excluded.body, waits = excluded.waits`,
      mark.id,
      JSON.stringify(mark),
      waits,
    );

  /** Everything that waits goes, one after the other. Then what the server has takes the place of what was here. */
  const round = async () => {
    const mine = client;
    const over = () => isClosed() || client !== mine;
    if (!mine || over()) return;
    const server = there(mine, () => {
      if (over()) throw new Error('Someone else can be signed in by now.');
    });
    for (const { id } of rows().filter((r) => r.waits)) {
      const row = rowOf(own.open(), id);
      try {
        if (row?.waits === 'delete') {
          await server.remove(id);
          if (over()) return;
          forget(id);
        } else if (row?.waits === 'save') {
          const mark = markOf(row);
          const kept = await server.put(mark, (more) =>
            change((db) => {
              const is = rowOf(db, id);
              if (is) write(db, { ...markOf(is), ...more }, is.waits);
            }),
          );
          if (over()) return;
          change((db) => {
            const is = rowOf(db, id);
            // (Unless they changed or deleted it here meanwhile.)
            if (is?.waits === 'save' && markOf(is).changedAt === mark.changedAt)
              write(db, kept, null);
          });
        }
      } catch (error) {
        if (over()) return;
        if ((error as { code?: unknown }).code === 'deleted') forget(id);
        // The book isn't there for them now. It can come back, so this stays, and is tried again later.
        else if (!isRefused(error)) throw error;
      }
    }
    const told = await server.all(tag);
    if (over() || !told) return;
    change((db) => {
      db.run(`delete from ${table} where waits is null`);
      const add = `insert into ${table} (id, body) values (?, ?) on conflict (id) do nothing`;
      for (const mark of told.marks) db.run(add, mark.id, JSON.stringify(mark));
    });
    tag = told.tag ?? undefined;
  };
  const { go, stop } = oneAtATime(
    () =>
      round().catch((error: { code?: unknown }) => {
        // (Trying again soon doesn't help then.)
        if (error.code !== 'server_too_old') throw error;
      }),
    isClosed,
  );

  return {
    /** The next answer of the library lets them go (`sync`). */
    connect(next: Client | null) {
      client = next;
      tag = undefined;
    },
    sync: go,
    /** In the order of the book. The same object until something changes. */
    get all() {
      return look().list;
    },
    /** Kept at once, and sent when that can be done. `next` gets the one that is here. Fails when the phone is full. */
    edit(id: string, next: (here: T | undefined) => Omit<T, 'changedAt'>) {
      change((db) => {
        const row = rowOf(db, id);
        if (row?.waits === 'delete') return;
        const here = row && markOf(row);
        // (Later than the one before, whatever the clock says.)
        const at = Math.max(Math.floor(now()), here ? Date.parse(here.changedAt) + 1 : 0);
        write(db, { ...next(here), changedAt: new Date(at).toISOString() } as T, 'save');
      });
      void go();
    },
    /** The server is told, also of one that it may never have seen: the answer to that can have been lost. */
    remove(id: string) {
      change((db) => db.run(`update ${table} set waits = 'delete' where id = ?`, id));
      void go();
    },
    /** How many have a change of theirs that the server doesn't have. Null: that can't be read now. */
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
