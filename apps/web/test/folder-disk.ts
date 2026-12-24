import { createHash } from 'node:crypto';
import {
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
import type { Disk } from '../../mobile/src/offline/disk';

/** The Android app's storage, on a folder of this computer. */
export function folderDisk() {
  const root = mkdtempSync(join(tmpdir(), 'carrel-phone-'));
  const at = (path: string) => join(root, path);
  const disk = {
    root,
    room: 10 * 1024 ** 3,
    full: false,
    /** Android ends the app when this file is written: half of it is there. */
    diesAt: null as string | null,
    read: (path: string) => (existsSync(at(path)) ? readFileSync(at(path), 'utf8') : null),
    write(path: string, text: string) {
      if (disk.full) throw new Error('write failed: ENOSPC (No space left on device)');
      mkdirSync(dirname(at(path)), { recursive: true });
      if (disk.diesAt && path.startsWith(disk.diesAt)) {
        writeFileSync(at(path), text.slice(0, text.length / 2));
        throw new Error('the app was ended');
      }
      writeFileSync(at(path), text);
    },
    move: (from: string, to: string) => renameSync(at(from), at(to)),
    remove: (path: string) => rmSync(at(path), { recursive: true, force: true }),
    list: (path: string) => (existsSync(at(path)) ? readdirSync(at(path)) : []),
    size: (path: string) => (existsSync(at(path)) ? statSync(at(path)).size : null),
    sha256: async (path: string) =>
      createHash('sha256')
        .update(readFileSync(at(path)))
        .digest('hex'),
    free: () => disk.room,
    uri: (path: string) => `file://${at(path)}`,
    /** Every file, for looking at what is left. */
    files: () =>
      (existsSync(root) ? (readdirSync(root, { recursive: true }) as string[]) : [])
        .filter((f) => statSync(join(root, f)).isFile())
        .sort(),
    end: () => rmSync(root, { recursive: true, force: true }),
  };
  return disk satisfies Disk;
}
