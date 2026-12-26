import { createHash } from 'node:crypto';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { withSureLists, type Db, type Disk } from '../../mobile/src/offline/disk.js';

/**
 * What goes wrong at the operation with this number:
 * - `fails`: only that one does. A write is cut off.
 * - `cut`: the same with a write, but it doesn't say so.
 * - `ends`: Android ends the app there. Nothing happens any more, until `restart`.
 * - `full`: from there on nothing can be written, until `heal`.
 * - `unreadable`: what is read there can't be read any more, until `heal`.
 * - `blank`: a listing there says that the folder is empty, as Android does when it fails.
 * - `blind`: the same, and for that folder until `heal`.
 */
export type Trouble = 'fails' | 'cut' | 'ends' | 'full' | 'unreadable' | 'blank' | 'blind';

/** The Android app's storage, on a folder of this computer. `like`: with a copy of what is there. */
export function folderDisk(like?: { root: string }) {
  const root = mkdtempSync(join(tmpdir(), 'carrel-phone-'));
  if (like) cpSync(like.root, root, { recursive: true });
  const at = (path: string) => join(root, path);
  let trouble: { kind: Trouble; at: number } | null = null;
  const step = (op: string, path: string) => {
    if (disk.ended) throw new Error('the app was ended');
    const now = ++disk.steps === trouble?.at ? trouble.kind : null;
    if (now) disk.hit = `${op} ${path}`;
    if (now === 'full') disk.full = true;
    if (now === 'unreadable' && op === 'read') disk.unreadable = path;
    if (now === 'cut') return op === 'write' ? 'cut' : undefined;
    if (now === 'blind' && op === 'list') disk.blind = path;
    if (now === 'blank' && op === 'list') return 'blank';
    if (now !== 'fails' && now !== 'ends') return;
    disk.ended = now === 'ends';
    if (op === 'write') return 'half';
    throw new Error(`${op} failed: EIO`);
  };
  const disk = {
    root,
    room: 10 * 1024 ** 3,
    full: false,
    /** Taking this away is enough to write again. */
    makesRoom: null as string | null,
    /** What starts like this can't be read now. */
    unreadable: null as string | null,
    /** This folder seems to be empty now. */
    blind: null as string | null,
    ended: false,
    steps: 0,
    /** Where the trouble came. */
    hit: null as string | null,
    troubleAt(kind: Trouble, n: number) {
      trouble = { kind, at: n };
      disk.steps = 0;
      disk.hit = null;
    },
    /** The app starts again. What lasts, stays. */
    restart() {
      trouble = null;
      disk.ended = false;
    },
    heal() {
      disk.unreadable = null;
      disk.blind = null;
      disk.full = false;
    },

    read(path: string) {
      step('read', path);
      if (disk.unreadable && path.startsWith(disk.unreadable)) throw new Error('read failed: EIO');
      return existsSync(at(path)) ? readFileSync(at(path), 'utf8') : null;
    },
    write(path: string, content: string | Uint8Array) {
      const half = step('write', path);
      mkdirSync(dirname(at(path)), { recursive: true });
      if (half || disk.full) writeFileSync(at(path), content.slice(0, content.length / 2));
      else writeFileSync(at(path), content);
      if (disk.full) throw new Error('write failed: ENOSPC (No space left on device)');
      if (half === 'half') throw new Error('write failed: EIO');
    },
    // (As Expo does it on Android.)
    move(from: string, to: string) {
      if (existsSync(at(to))) {
        step('remove', to);
        rmSync(at(to), { recursive: true });
      }
      step('move', to);
      renameSync(at(from), at(to));
    },
    remove(path: string) {
      step('remove', path);
      rmSync(at(path), { recursive: true, force: true });
      // What was taken away makes room.
      if (disk.full && path === disk.makesRoom) disk.full = false;
    },
    list(path: string) {
      if (step('list', path) === 'blank' || disk.blind === path) return [];
      return existsSync(at(path)) ? readdirSync(at(path)).sort() : [];
    },
    size(path: string) {
      step('size', path);
      return existsSync(at(path)) ? statSync(at(path)).size : null;
    },
    start(path: string, length: number) {
      step('start', path);
      return readFileSync(at(path)).subarray(0, length).toString('latin1');
    },
    async sha256(path: string) {
      step('sha256', path);
      return createHash('sha256')
        .update(readFileSync(at(path)))
        .digest('hex');
    },
    free: () => (disk.full ? 0 : disk.room),
    uri: (path: string) => `file://${at(path)}`,

    /** On Node's own SQLite. What only looks can't fill the phone. */
    openDb(path: string): Db {
      step('open', path);
      mkdirSync(dirname(at(path)), { recursive: true });
      const db = new DatabaseSync(at(path));
      return {
        run(sql, ...values) {
          disk.touch(/^(begin|rollback|pragma)/.test(sql) ? 'get' : 'set', path);
          db.prepare(sql).run(...values);
        },
        all(sql, ...values) {
          disk.touch('get', path);
          return db.prepare(sql).all(...values) as never;
        },
        close: () => db.isOpen && db.close(),
      };
    },

    /** A step of something else, like the secure storage, that can have the same trouble. */
    touch(op: 'get' | 'set' | 'remove', key: string) {
      step(op, key);
      if (op === 'set' && disk.full) throw new Error('set failed: ENOSPC');
    },

    /** For the tests, without any trouble. */
    text: (path: string) => (existsSync(at(path)) ? readFileSync(at(path), 'utf8') : null),
    put(path: string, content: string) {
      mkdirSync(dirname(at(path)), { recursive: true });
      writeFileSync(at(path), content);
    },
    /** Every file. */
    all: () =>
      (existsSync(root) ? (readdirSync(root, { recursive: true }) as string[]) : [])
        .filter((f) => !f.endsWith('.here') && statSync(join(root, f)).isFile())
        .sort(),
    /** The same, without the small numbered ones, the reserve, and the catalogs, which are only copies. */
    files: () => disk.all().filter((f) => !/\.\d+\.json$|^reserve$|^catalog\//.test(f)),
    end: () => rmSync(root, { recursive: true, force: true }),
  };
  // (As the app has it.)
  const sure = withSureLists({ ...disk, isThere: (path) => existsSync(at(path)) });
  disk.list = (path) => sure.list(path);
  return disk satisfies Disk;
}

export type FolderDisk = ReturnType<typeof folderDisk>;
