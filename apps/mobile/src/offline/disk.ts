/**
 * What downloads and places need of the phone's storage. The app has it on expo-file-system (phone-disk.ts),
 * the tests on an ordinary folder. Paths are relative to a folder that only this app can read. Everything here
 * can fail, and Android can end the app between any two of them.
 */
export interface Disk {
  /** Null when it isn't there. */
  read(path: string): string | null;
  /** Makes the folders on the way. It can stop halfway. */
  write(path: string, content: string | Uint8Array): void;
  /** Takes the place of what is there. On Android that is deleted first, so there can be neither for a moment. */
  move(from: string, to: string): void;
  /** A file, or a folder with all that is in it. */
  remove(path: string): void;
  /** Nothing when it isn't there. Fails when that isn't sure. */
  list(folder: string): string[];
  /** Null when it isn't there. */
  size(path: string): number | null;
  /** The first bytes, a character for each. */
  start(path: string, length: number): string;
  /** In hexadecimal. */
  sha256(path: string): Promise<string>;
  /** How much room is left on the phone, in bytes. */
  free(): number;
  uri(path: string): string;
  /** A database in one file, with the folders on the way. It is made when it isn't there. */
  openDb(path: string): Db;
}

/** On expo-sqlite in the app (phone-db.ts), on Node's own in the tests. */
export interface Db {
  run(sql: string, ...values: (string | null)[]): void;
  all<T>(sql: string, ...values: (string | null)[]): T[];
  close(): void;
}

/** In every folder, so that a listing without it is known to be wrong. */
const MARK = '.here';

/**
 * Android answers a listing that failed as if the folder was empty. That is never believed: what is in there would
 * be taken for gone, and written over. `isThere`: whether there is such a folder.
 */
export function withSureLists(disk: Disk & { isThere(folder: string): boolean }): Disk {
  return {
    ...disk,
    list(folder) {
      let names = disk.list(folder);
      if (!names.includes(MARK)) {
        if (!names.length && !disk.isThere(folder)) return [];
        try {
          disk.write(folder ? `${folder}/${MARK}` : MARK, '');
        } catch (error) {
          // (A full phone.)
          if (names.length) return names;
          throw error;
        }
        names = disk.list(folder);
        if (!names.includes(MARK)) throw new Error('The phone can’t say now what is in there.');
      }
      return names.filter((name) => name !== MARK);
    },
  };
}

/** The same storage for one person. Once it is closed, nothing that is still going on changes anything there. */
export function closable(disk: Disk) {
  let closed = false;
  const only =
    <A extends unknown[], R>(run: (...a: A) => R) =>
    (...a: A) => {
      if (closed) throw new Error('Someone else can be signed in by now.');
      return run(...a);
    };
  return {
    disk: {
      ...disk,
      write: only((path: string, content: string | Uint8Array) => disk.write(path, content)),
      move: only((from: string, to: string) => disk.move(from, to)),
      remove: only((path: string) => disk.remove(path)),
      openDb: only((path: string) => disk.openDb(path)),
    } satisfies Disk,
    get closed() {
      return closed;
    },
    close: () => void (closed = true),
  };
}
