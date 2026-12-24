/**
 * What downloads and places need of the phone's storage. The app has it on expo-file-system (phone-disk.ts),
 * the tests on an ordinary folder. Paths are relative to a folder that only this app can read.
 */
export interface Disk {
  /** Null when it isn't there. */
  read(path: string): string | null;
  /** Makes the folders on the way. */
  write(path: string, text: string): void;
  /** Takes the place of what is there. */
  move(from: string, to: string): void;
  /** A file, or a folder with all that is in it. */
  remove(path: string): void;
  list(folder: string): string[];
  /** Null when it isn't there. */
  size(path: string): number | null;
  /** In hexadecimal. */
  sha256(path: string): Promise<string>;
  /** How much room is left on the phone, in bytes. */
  free(): number;
  uri(path: string): string;
}

const NEW = '.new';

/**
 * Writes a small file so that a crash halfway leaves the old one or the new one, never half of one: Android
 * can end the app at any moment.
 */
export function writeSafely(disk: Disk, path: string, value: unknown) {
  disk.write(path + NEW, JSON.stringify(value));
  disk.move(path + NEW, path);
}

/** What `writeSafely` wrote last. `null`: there is nothing. `undefined`: it can't be read. */
export function readSafely<T>(disk: Disk, path: string): T | null | undefined {
  let found = false;
  // (The new one first: when it is complete, only moving it was still to be done.)
  for (const p of [path + NEW, path]) {
    const text = disk.read(p);
    if (text === null) continue;
    found = true;
    try {
      const value: unknown = JSON.parse(text);
      if (value && typeof value === 'object') return value as T;
    } catch {
      // Half written. The other one is whole.
    }
  }
  return found ? undefined : null;
}
