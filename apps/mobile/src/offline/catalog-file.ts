import type { LibraryCatalog } from '@carrel/client';

import type { Disk } from './disk';
import { SmallFile } from './small-file';

/** What is known of a catalog without opening it. */
export interface About {
  /** What the server calls this one. Null: ask for all of it. */
  tag: string | null;
  /** When the server last said that it is right. */
  at: number;
  /** By book with files on this phone: which of its files the person saw (`filesTag`), or null when it wasn't there. */
  seen: Record<string, string | null>;
  /** Books with files on this phone that the server still has to be asked about. */
  ask: string[];
}

/**
 * Where one person's catalog is kept: files now, and perhaps a database later. It is only a copy of what the server
 * says. So it is replaced as a whole or not at all, and whatever is in doubt counts as nothing and is fetched again.
 */
export interface CatalogStore {
  about(): About | null;
  read(): LibraryCatalog | null;
  /** Fails when it can't be written. What was there stays then. */
  replace(catalog: LibraryCatalog, about: About): void;
  /** The same catalog, with something else to know about it. Fails when it can't be written. */
  note(about: About): void;
  /** Fails when something stays. */
  remove(): void;
}

/**
 *   catalog/<person>/about.<n>.json   which of the others counts, and how large it is (small-file.ts)
 *   catalog/<person>/all-<n>.json     the catalog
 *
 * A new one gets a name of its own, and counts from when `about` says so. Android can end the app in between.
 */
interface Index extends About {
  version: 1;
  file: string;
  size: number;
}

const ROOT = 'catalog';
const safe = (s: string) => s.replace(/[^A-Za-z0-9_-]/g, '');
const folderOf = (person: string) => `${ROOT}/${safe(person)}`;
const numberOf = (name: string) => Number(/^all-(\d+)\.json$/.exec(name)?.[1] ?? 0);

const isCatalog = (c: unknown): c is LibraryCatalog =>
  !!c && Array.isArray((c as LibraryCatalog).books) && Array.isArray((c as LibraryCatalog).shelves);

function parse(text: string | null): LibraryCatalog | null {
  try {
    const catalog: unknown = JSON.parse(text ?? 'null');
    return isCatalog(catalog) ? catalog : null;
  } catch {
    return null;
  }
}

export function createCatalogFile(disk: Disk, person: string): CatalogStore {
  const folder = folderOf(person);
  let small = new SmallFile<Index>(disk, `${folder}/about`);
  let index: Index | null = null;
  /** Nothing else is in the folder. (After a start that isn't known.) */
  let tidied = false;

  const look = (): Index | null => {
    if (small.unsure) {
      const [found] = small.look();
      // (Written by a newer app, before an update was taken back: as if there was none.)
      // Nor does an older one count that can be read by now.
      if (found?.version === 1 && Array.isArray(found.ask)) {
        if (numberOf(found.file) > numberOf(index?.file ?? '')) index = found;
      }
    }
    // (An older one than the newest, which can't be read now, isn't to be trusted.)
    return small.stale ? null : index;
  };

  /** Returns whether it is sure that this one counts after the next start, and not the one before. */
  const save = (next: Index): boolean => {
    const sure = small.write(next, true);
    index = next;
    return sure;
  };

  /** All but this one: an older library can have what isn't theirs to see any more. */
  const tidy = (file: string) => {
    tidied = false;
    try {
      for (const name of disk.list(folder))
        if (numberOf(name) && name !== file) disk.remove(`${folder}/${name}`);
      tidied = true;
    } catch {
      // It doesn't count, and is tried again with the server's next answer.
    }
  };

  const remove = () => {
    removeCatalog(disk, person);
    small = new SmallFile<Index>(disk, `${folder}/about`);
    index = null;
  };

  return {
    about() {
      try {
        const known = look();
        return known && disk.size(`${folder}/${known.file}`) === known.size ? known : null;
      } catch {
        return null;
      }
    },
    read() {
      try {
        const known = look();
        if (!known || disk.size(`${folder}/${known.file}`) !== known.size) return null;
        const catalog = parse(disk.read(`${folder}/${known.file}`));
        // (Damaged. As long as it counts, the server would only say that nothing has changed.)
        if (!catalog) remove();
        return catalog;
      } catch {
        return null;
      }
    },
    replace(catalog, about) {
      look();
      let n = Math.max(numberOf(index?.file ?? ''), ...disk.list(folder).map(numberOf)) + 1;
      while (disk.size(`${folder}/all-${n}.json`) !== null) n++;
      const file = `all-${n}.json`;
      const path = `${folder}/${file}`;
      const text = JSON.stringify(catalog);
      let sure: boolean;
      try {
        disk.write(path, text);
        if (disk.read(path) !== text) throw new Error('It wasn’t written as it is.');
        sure = save({ ...about, version: 1, file, size: disk.size(path)! });
      } catch (error) {
        try {
          disk.remove(path);
        } catch {
          // It doesn't count, and goes with the next one.
        }
        throw error;
      }
      if (sure) tidy(file);
      else tidied = false;
    },
    note(about) {
      if (!index) return;
      if (save({ ...index, ...about }) && !tidied) tidy(index.file);
    },
    remove,
  };
}

/** All of someone's. First what says that there is one: the rest counts as nothing from then on. */
export function removeCatalog(disk: Disk, person: string) {
  const folder = folderOf(person);
  if (!disk.list(folder).length) return;
  new SmallFile(disk, `${folder}/about`).remove();
  disk.remove(folder);
}

/** Who has a catalog here, and how much room it takes. */
export function catalogsOnPhone(disk: Disk): { person: string; bytes: number }[] {
  return disk.list(ROOT).flatMap((person) => {
    const folder = `${ROOT}/${person}`;
    const sizes = disk.list(folder).map((f) => disk.size(`${folder}/${f}`) ?? 0);
    return sizes.length ? [{ person, bytes: sizes.reduce((n, size) => n + size, 0) }] : [];
  });
}

/** Goes on with what an earlier removal couldn't, for everyone. */
export function finishCatalogs(disk: Disk) {
  for (const person of disk.list(ROOT)) {
    const folder = `${ROOT}/${person}`;
    if (!disk.list(folder).some((name) => name.startsWith('about.'))) disk.remove(folder);
  }
}
