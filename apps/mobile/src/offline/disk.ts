/**
 * What downloads and places need of the phone's storage. The app has it on expo-file-system (phone-disk.ts),
 * the tests on an ordinary folder. Paths are relative to a folder that only this app can read.
 */
export interface Disk {
  /** Null when it isn't there. */
  read(path: string): string | null;
  /** Makes the folders on the way. */
  write(path: string, text: string): void;
  /** Takes the place of what is there. On Android that is deleted first, so there can be neither for a moment. */
  move(from: string, to: string): void;
  /** A file, or a folder with all that is in it. */
  remove(path: string): void;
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
}

const NEW = '.new';
const OLD = '.old';
/** Where a small file can be, by which was written last. */
export const placesOf = (path: string) => [path + NEW, path, path + OLD];

/**
 * Writes a small file so that a whole one is there at any moment: Android can end the app in the middle, and a
 * battery can run out before the phone has really written the last one. So the one before stays too.
 */
export function writeSafely(disk: Disk, path: string, value: unknown) {
  disk.write(path + NEW, JSON.stringify(value));
  putInPlace(disk, path);
}

function putInPlace(disk: Disk, path: string) {
  if (disk.size(path) !== null) disk.move(path, path + OLD);
  disk.move(path + NEW, path);
}

/**
 * The last whole one that `writeSafely` wrote. `null`: there is nothing. `undefined`: there is something, but it
 * is broken. Throws when the phone can't read it now, which says nothing about what is in it.
 */
export function readSafely<T>(disk: Disk, path: string): T | null | undefined {
  let found = false;
  for (const p of placesOf(path)) {
    const text = disk.read(p);
    if (text === null) continue;
    found = true;
    let value: unknown;
    try {
      value = JSON.parse(text);
    } catch {
      // Half written. The one before is whole.
      continue;
    }
    if (!value || typeof value !== 'object') continue;
    if (p === path + NEW) {
      try {
        putInPlace(disk, path);
      } catch {
        // It is read from there the next time too.
      }
    }
    return value as T;
  }
  return found ? undefined : null;
}
