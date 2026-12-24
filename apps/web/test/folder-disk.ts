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
  const step = () => {
    if (disk.stepsLeft-- <= 0) throw new Error('the app was ended');
  };
  const disk = {
    root,
    room: 10 * 1024 ** 3,
    full: false,
    /** Taking this away is enough to write again. */
    makesRoom: null as string | null,
    /** Android ends the app when this file is written: half of it is there. */
    diesAt: null as string | null,
    /** Or after this many steps that change something: from then on nothing happens any more. */
    stepsLeft: Infinity,
    /** This can't be read now. */
    unreadable: null as string | null,
    read(path: string) {
      if (disk.unreadable && path.startsWith(disk.unreadable)) throw new Error('read failed: EIO');
      return existsSync(at(path)) ? readFileSync(at(path), 'utf8') : null;
    },
    write(path: string, text: string) {
      step();
      if (disk.full) throw new Error('write failed: ENOSPC (No space left on device)');
      mkdirSync(dirname(at(path)), { recursive: true });
      if (disk.diesAt && path.startsWith(disk.diesAt)) {
        writeFileSync(at(path), text.slice(0, text.length / 2));
        throw new Error('the app was ended');
      }
      writeFileSync(at(path), text);
    },
    // (As Expo does it on Android.)
    move(from: string, to: string) {
      if (existsSync(at(to))) {
        step();
        rmSync(at(to), { recursive: true });
      }
      step();
      renameSync(at(from), at(to));
    },
    remove(path: string) {
      step();
      rmSync(at(path), { recursive: true, force: true });
      // What was taken away makes room.
      if (disk.full && path === disk.makesRoom) disk.full = false;
    },
    list: (path: string) => (existsSync(at(path)) ? readdirSync(at(path)) : []),
    size: (path: string) => (existsSync(at(path)) ? statSync(at(path)).size : null),
    start: (path: string, length: number) =>
      readFileSync(at(path)).subarray(0, length).toString('latin1'),
    sha256: async (path: string) =>
      createHash('sha256')
        .update(readFileSync(at(path)))
        .digest('hex'),
    free: () => disk.room,
    uri: (path: string) => `file://${at(path)}`,
    /** Every file, for looking at what is left. (Not the small ones that are there in case of trouble.) */
    files: () =>
      (existsSync(root) ? (readdirSync(root, { recursive: true }) as string[]) : [])
        .filter((f) => statSync(join(root, f)).isFile() && !/\.old$|^reserve$/.test(f))
        .sort(),
    end: () => rmSync(root, { recursive: true, force: true }),
  };
  return disk satisfies Disk;
}
