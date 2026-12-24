import {
  editionsThatCount,
  type BookDetail,
  type Edition,
  type PlaceStore,
  type Progress,
  type UnsavedPlace,
} from '@carrel/client';

import type { Disk } from './disk';
import { SmallFile } from './small-file';

/**
 * Two things about each edition, in a small file of the person's own:
 * - where to open it: the last place known here, which stays. Without a connection it is all there is.
 * - what the server still has to get, which goes once the server has exactly that.
 * Removing a download leaves both alone.
 */
interface Places {
  version: 2;
  unsent: UnsavedPlace[];
  /** By edition, the newest last. */
  last: Record<string, Progress>;
  /**
   * By edition: an unsent place that was reached after the connection was lost, and when that was, by the
   * server's clock. It only counts if nobody was elsewhere on another device since then.
   */
  cut?: Record<string, number>;
  /** By edition: which book its place is in. For those that this phone has asked for since that is kept. */
  of?: Record<string, InBook>;
  /** What was kept before everyone had their own file is in here. */
  took?: boolean;
}

export interface InBook {
  bookId: string;
  kind: Edition['kind'];
  /** Whether a place in it is a place in the book (`editionsThatCount`). */
  counts: boolean;
  /** It is the only one of those: whoever finished the book, finished this. */
  alone: boolean;
}
const same = (a: InBook, b: InBook) =>
  a.bookId === b.bookId && a.counts === b.counts && a.alone === b.alone;

/** Of all editions of a book. */
export function inBook({ id, editions }: BookDetail): [editionId: string, InBook][] {
  const count = editionsThatCount(editions);
  return editions.map((e) => {
    const counts = count.includes(e);
    return [e.id, { bookId: id, kind: e.kind, counts, alone: counts && count.length === 1 }];
  });
}

const ROOT = 'places';
/** Kept to give up when the phone is full: a place has to fit always. */
const RESERVE = 'reserve';
const RESERVE_BYTES = 256 * 1024;
/** Only of places that the server has too. What it doesn't have is never dropped. */
const MOST = 1000;

const safe = (s: string) => s.replace(/[^A-Za-z0-9_-]/g, '');
const idOf = (place: UnsavedPlace) => place.body.locator.editionId;
const timeOf = (iso: string) => Date.parse(iso);
const fileOf = (disk: Disk, person: string) =>
  new SmallFile<Places>(disk, `${ROOT}/${safe(person)}/places`);

export type PlaceFile = ReturnType<typeof createPlaceFile>;

/** `onFull`: a place can't be written, not even with the reserve. Told once, until it works again. */
export function createPlaceFile(disk: Disk, person: string, onFull?: () => void) {
  const file = fileOf(disk, person);
  let places: Places = { version: 2, unsent: [], last: {} };
  let told = false;
  /** Goes up with every change. */
  let revision = 0;
  /** The books that were asked for since the start, or are on the phone. */
  const books = new Map<string, InBook>();
  const bookOf = (editionId: string) => books.get(editionId) ?? places.of?.[editionId];

  /** With what is in the file. If the phone can't read it now, that is added when it can. */
  const load = (): Places => {
    if (!file.unsure) return places;
    for (const found of file.look()) {
      places = merge(places, whole(found));
      revision++;
    }
    return places;
  };

  /** At once, not in a moment: Android can end the app as soon as it is in the background. */
  const save = (): boolean => {
    revision++;
    const of = Object.keys(places.last).flatMap((id) => {
      const book = bookOf(id);
      return book ? [[id, book] as const] : [];
    });
    if (of.length) places.of = Object.fromEntries(of);
    else delete places.of;
    try {
      try {
        file.write(places);
      } catch {
        disk.remove(RESERVE);
        file.write(places);
      }
    } catch {
      // It stays in memory, and is written with the next one.
      if (!told) onFull?.();
      told = true;
      return false;
    }
    told = false;
    try {
      if (disk.size(RESERVE) === null && disk.free() > 100 * RESERVE_BYTES)
        disk.write(RESERVE, ' '.repeat(RESERVE_BYTES));
    } catch {
      // The next time.
    }
    return true;
  };

  const store: PlaceStore = {
    all: () => [...load().unsent],
    // (There is only one window here, and it adds nothing older than what it has.)
    add(place) {
      const p = load();
      const copy = { ...place, body: { ...place.body } };
      p.unsent = [...p.unsent.filter((o) => idOf(o) !== idOf(copy)), copy];
      setLast(p, asProgress(copy));
      save();
    },
    remove(place) {
      const p = load();
      const rest = p.unsent.filter(
        (o) => idOf(o) !== idOf(place) || o.body.clientUpdatedAt !== place.body.clientUpdatedAt,
      );
      if (rest.length === p.unsent.length) return;
      p.unsent = rest;
      save();
    },
  };

  load();
  return {
    store,
    /** Where to open it. */
    last: (editionId: string): Progress | null => load().last[editionId] ?? null,
    /**
     * The server told a place. `settled`: as the answer to one of this phone, so it is what counts now.
     * Otherwise it can be from before the last move here.
     */
    heard(progress: Progress, settled = false) {
      const p = load();
      const { editionId } = progress;
      if (p.unsent.some((o) => idOf(o) === editionId)) return;
      const mine = p.last[editionId];
      if (mine) {
        if (mine.updatedAt === progress.updatedAt && mine.fraction === progress.fraction) return;
        if (!settled && timeOf(mine.updatedAt) > timeOf(progress.updatedAt)) return;
      }
      setLast(p, progress);
      save();
    },
    /** What is known of a book now: that the places in its editions are in it. Kept when its download goes. */
    know(book: BookDetail) {
      const p = load();
      let news = false;
      for (const [id, now] of inBook(book)) {
        const was = bookOf(id);
        books.set(id, now);
        if (p.last[id] && !(was && same(was, now))) news = true;
      }
      if (news) save();
    },
    bookOf,
    /** The last places here, of all editions. */
    get all(): Progress[] {
      return Object.values(load().last);
    },
    get revision() {
      load();
      return revision;
    },
    cutSince: (editionId: string): number | undefined => load().cut?.[editionId],
    setCut(editionId: string, since: number | undefined) {
      const p = load();
      if (p.cut?.[editionId] === since) return;
      const { [editionId]: _, ...others } = p.cut ?? {};
      p.cut = since === undefined ? others : { ...others, [editionId]: since };
      // (Otherwise it is written with the place that comes.)
      if (p.unsent.some((o) => idOf(o) === editionId)) save();
    },
    /** How many wait for the server. */
    get unsent() {
      return load().unsent.length;
    },
    /** Of which editions. */
    waiting: (): Set<string> => new Set(load().unsent.map(idOf)),
    /** From before everyone had their own file, once. `all`: there is nothing more to come. */
    takeOver(before: UnsavedPlace[], last: Record<string, Progress>, all: boolean): boolean {
      const p = load();
      if (p.took) return true;
      const old: Places = { version: 2, unsent: [], last: { ...last } };
      for (const place of before)
        if (!old.unsent.some((o) => idOf(o) === idOf(place))) old.unsent.push(place);
      places = merge(old, p);
      if (all) places.took = true;
      return save();
    },
  };
}

const asProgress = ({ body }: UnsavedPlace): Progress => {
  const { locator, fraction, label, clientUpdatedAt, device } = body;
  return {
    editionId: locator.editionId,
    locator,
    fraction,
    label,
    updatedAt: clientUpdatedAt,
    ...(device ? { device } : {}),
  };
};

const setLast = (p: Places, progress: Progress) => {
  // (At the end, as the newest.)
  const { [progress.editionId]: _, ...others } = p.last;
  p.last = { ...others, [progress.editionId]: progress };
  const ids = Object.keys(p.last);
  if (ids.length <= MOST) return;
  const unsent = new Set(p.unsent.map(idOf));
  for (const id of ids.filter((i) => !unsent.has(i)).slice(0, ids.length - MOST)) delete p.last[id];
};

const whole = (p: Places): Places => ({
  version: 2,
  unsent: Array.isArray(p.unsent) ? p.unsent : [],
  last: p.last && typeof p.last === 'object' ? p.last : {},
  ...(p.cut && typeof p.cut === 'object' ? { cut: p.cut } : {}),
  ...(p.of && typeof p.of === 'object' ? { of: p.of } : {}),
  ...(p.took ? { took: true } : {}),
});

/** The later place of each edition, from both. One that the server already has does no harm: it knows the time. */
function merge(a: Places, b: Places): Places {
  const unsent = new Map(a.unsent.map((p) => [idOf(p), p]));
  const cut = { ...a.cut };
  for (const p of b.unsent) {
    const id = idOf(p);
    const other = unsent.get(id);
    if (other && timeOf(p.body.clientUpdatedAt) < timeOf(other.body.clientUpdatedAt)) continue;
    unsent.set(id, p);
    delete cut[id];
    if (b.cut?.[id] !== undefined) cut[id] = b.cut[id];
  }
  for (const id of Object.keys(cut)) if (!unsent.has(id)) delete cut[id];
  const last = { ...a.last };
  for (const [id, p] of Object.entries(b.last))
    if (!last[id] || timeOf(p.updatedAt) >= timeOf(last[id].updatedAt)) last[id] = p;
  for (const [id, p] of unsent) last[id] = asProgress(p);
  return {
    version: 2,
    unsent: [...unsent.values()],
    last,
    ...(Object.keys(cut).length ? { cut } : {}),
    ...(a.of || b.of ? { of: { ...a.of, ...b.of } } : {}),
    ...(a.took || b.took ? { took: true } : {}),
  };
}

/**
 * Takes someone's places away. First there is a new file that says so: whatever happens after that, and what
 * can't be read or removed now, never comes back. Returns whether it is sure that nothing does.
 */
export function removePlaces(disk: Disk, person: string, tookAll: boolean): boolean {
  let empty = false;
  const file = fileOf(disk, person);
  try {
    empty = file.write({ version: 2, unsent: [], last: {}, took: true }, true);
  } catch {
    // (A full phone.) Then it is up to removing them.
  }
  try {
    // Unless something from before could still have places of theirs.
    if (tookAll || !empty) {
      file.remove();
      disk.remove(`${ROOT}/${safe(person)}`);
    }
    return tookAll || empty;
  } catch {
    return empty;
  }
}

/** Who has places here, and how much room they take. Not those who only have a file that says that they left. */
export function placesOnPhone(disk: Disk): { person: string; bytes: number }[] {
  return disk.list(ROOT).flatMap((person) => {
    const folder = `${ROOT}/${person}`;
    const files = disk.list(folder);
    if (!files.length || isEmpty(disk, person)) return [];
    const sizes = files.map((f) => disk.size(`${folder}/${f}`) ?? 0);
    return [{ person, bytes: sizes.reduce((n, size) => n + size, 0) }];
  });
}

const isEmpty = (disk: Disk, person: string) => {
  const file = fileOf(disk, person);
  const [p] = file.look();
  return !file.stale && !!p && !p.unsent.length && !Object.keys(p.last).length;
};

/** The unsent places of an app from before 0.13, which had them with the sign-in. */
export interface PlacesBefore {
  /** Null when they can't be read now. */
  take(): UnsavedPlace[] | null;
  /** Fails when they are still there. */
  clear(): void;
}

interface SharedPlaces {
  unsent: UnsavedPlace[];
  last: Record<string, Record<string, Progress>>;
}

/**
 * Gives everyone their own part of what older apps kept together. Returns whether nothing of that is left; if it
 * is, the next start tries again.
 */
export function shareOut(disk: Disk, before?: PlacesBefore): boolean {
  const shared = new SmallFile<SharedPlaces>(disk, 'places', [
    'places.json.new',
    'places.json',
    'places.json.old',
  ]);
  const [found] = shared.look();
  const kept = before ? before.take() : [];
  const all = !shared.unsure && kept !== null;
  const unsent = [...(Array.isArray(found?.unsent) ? found.unsent : []), ...(kept ?? [])];
  const last = found?.last && typeof found.last === 'object' ? found.last : {};
  let done = all;
  for (const person of new Set([...unsent.map((p) => p.userId), ...Object.keys(last)])) {
    const mine = unsent.filter((p) => p.userId === person);
    if (!createPlaceFile(disk, person).takeOver(mine, last[person] ?? {}, all)) done = false;
  }
  if (!done) return false;
  try {
    shared.remove();
    if (kept?.length) before?.clear();
    // Those who have left needn't say so any more.
    for (const person of disk.list(ROOT))
      if (isEmpty(disk, person)) removePlaces(disk, person, true);
    return true;
  } catch {
    return false;
  }
}
