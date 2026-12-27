import type { Db, Disk } from './disk';

/*
 * What someone made on this phone, in a database of their own (`own/<person>.db`): the server may not have it yet.
 * Everything here can fail, and Android can end the app between any two of them: a transaction is there as a whole, or
 * not at all.
 */

/** Each brings a database one version further. Only add to them: after an update was taken back, older code reads it. */
const VERSIONS = [
  // `waits`: null when the server has it. 'save' or 'delete': that is still to be sent.
  'create table bookmarks (id text primary key, body text not null, waits text)',
  // One row at most: the server's last answer with all flashcards (study.ts).
  'create table cards (body text not null)',
  // Answers to cards that aren't in that copy. `waits`: null when the server has it. 'answer' or 'undo': to be sent.
  'create table answers (id text primary key, body text not null, waits text)',
  // As bookmarks. (Not in their table: an app from before highlights would show them as bookmarks.)
  'create table highlights (id text primary key, body text not null, waits text)',
];

function transaction(db: Db, act: () => void) {
  db.run('begin immediate');
  try {
    act();
    db.run('commit');
  } catch (error) {
    try {
      db.run('rollback');
    } catch {
      // It has done so itself.
    }
    throw error;
  }
}

export type OwnDb = ReturnType<typeof ownDb>;

/** Someone's own database, for everything that keeps something there. It is opened, and made, when it is needed. */
export function ownDb(disk: Disk, person: string) {
  let db: Db | null = null;
  const open = () => (db ??= openOwn(disk, person));
  return {
    open,
    get exists() {
      return !!db || disk.size(`${FOLDER}/${nameOf(person)}`) !== null;
    },
    /** All of it, or it fails and nothing has changed. */
    change(act: (db: Db) => void) {
      const own = open();
      transaction(own, () => act(own));
    },
    close() {
      const own = db;
      db = null;
      try {
        own?.close();
      } catch {
        // Nothing uses it any more. Whoever signs out has more to clear.
      }
    },
  };
}

const FOLDER = 'own';
const nameOf = (person: string) => `${person.replace(/[^A-Za-z0-9_-]/g, '')}.db`;

function openOwn(disk: Disk, person: string): Db {
  const path = `${FOLDER}/${nameOf(person)}`;
  try {
    return prepared(disk.openDb(path));
  } catch (error) {
    if (!/not a database|malformed/.test(String(error))) throw error;
    // It is broken for good. It stays beside a new one, which must not find what SQLite kept for the old one.
    disk.move(path, `${path}.broken`);
    for (const name of disk.list(FOLDER))
      if (name.startsWith(`${nameOf(person)}-`)) disk.remove(`${FOLDER}/${name}`);
    return prepared(disk.openDb(path));
  }
}

function prepared(db: Db): Db {
  try {
    // (Written through to the storage with each change: a battery can run out.)
    db.run('pragma synchronous = full');
    const version = db.all<{ user_version: number }>('pragma user_version')[0]!.user_version;
    if (version < VERSIONS.length)
      transaction(db, () => {
        for (const next of VERSIONS.slice(version)) db.run(next);
        db.run(`pragma user_version = ${VERSIONS.length}`);
      });
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

/** Closed before. What SQLite keeps beside it goes too, and the database last: until then it is found again. */
export function removeOwn(disk: Disk, person: string) {
  const name = nameOf(person);
  const theirs = disk.list(FOLDER).filter((n) => n.startsWith(name));
  for (const n of theirs.sort().reverse()) disk.remove(`${FOLDER}/${n}`);
}

/** Who has something here, and how much room it takes. */
export const ownOnPhone = (disk: Disk): { person: string; bytes: number }[] =>
  disk
    .list(FOLDER)
    .map((n) => ({ person: n.split('.')[0]!, bytes: disk.size(`${FOLDER}/${n}`) ?? 0 }));
