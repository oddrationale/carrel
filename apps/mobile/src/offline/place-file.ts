import type { PlaceStore, Progress, UnsavedPlace } from '@carrel/client';

import { placesOf, readSafely, writeSafely, type Disk } from './disk';

/**
 * Two things about each edition, in one small file on the phone:
 * - where to open it: the last place known here, which stays. Without a connection it is all there is.
 * - what the server still has to get, which goes once the server has exactly that.
 * Removing a download leaves both alone. So does someone else signing in: everyone only sees their own, and
 * only their own sign-in sends it.
 */
interface Places {
  version: 1;
  unsent: UnsavedPlace[];
  /** By person, then by edition. */
  last: Record<string, Record<string, Progress>>;
}

const PATH = 'places.json';
/** Kept to give up when the phone is full: a place has to fit always. */
const RESERVE = 'reserve';
const RESERVE_BYTES = 256 * 1024;
/** Only of places that the server has too. What it doesn't have is never dropped. */
const MOST = 1000;

const idOf = (place: UnsavedPlace) => place.body.locator.editionId;
const timeOf = (iso: string) => Date.parse(iso);

export type PlaceFile = ReturnType<typeof createPlaceFile>;

export interface PlaceFileOptions {
  /** The unsent places of an app from before this file. */
  before?: { take(): UnsavedPlace[]; clear(): void };
  /** A place can't be written, not even with the reserve. Told once, until it works again. */
  onFull?: () => void;
}

export function createPlaceFile(disk: Disk, { before, onFull }: PlaceFileOptions = {}) {
  /** Until the file could be read, only what came since. */
  let places: Places = { version: 1, unsent: [], last: {} };
  let known = false;
  let who: string | null = null;
  let told = false;
  /** Whose places were taken away before the file could be read. */
  const dropped: ((userId: string) => boolean)[] = [];

  const load = (): Places => {
    if (known) return places;
    let kept: Places | null | undefined;
    try {
      kept = readSafely<Places>(disk, PATH);
      // Broken for good. It isn't thrown away: someone may want to look at it.
      if (kept === undefined) setAside();
    } catch {
      // It can't be read now, which doesn't mean that it is empty. The next time.
      return places;
    }
    known = true;
    const since = places;
    places = {
      version: 1,
      unsent: Array.isArray(kept?.unsent) ? kept.unsent : [],
      last: kept?.last && typeof kept.last === 'object' ? kept.last : {},
    };
    const old = before?.take() ?? [];
    for (const place of old) {
      if (places.unsent.some((p) => p.userId === place.userId && idOf(p) === idOf(place))) continue;
      places.unsent.push(place);
      remember(places, place);
    }
    for (const isGone of dropped) drop(places, isGone);
    for (const place of since.unsent) put(places, place);
    const isNew = old.length || since.unsent.length || dropped.length;
    if (isNew && save() && old.length) before?.clear();
    return places;
  };

  const setAside = () => {
    const name = `places-broken-${Date.now()}`;
    for (const [i, path] of placesOf(PATH).entries())
      if (disk.size(path) !== null) disk.move(path, `${name}-${i}.json`);
  };

  /** At once, not in a moment: Android can end the app as soon as it is in the background. */
  const save = (): boolean => {
    if (!known) return false;
    const write = () => {
      try {
        writeSafely(disk, PATH, places);
        return true;
      } catch {
        return false;
      }
    };
    let done = write();
    if (done) return keepReserve();
    try {
      disk.remove(RESERVE);
      done = write();
    } catch {
      // Then it stays in memory, and is written with the next one.
    }
    if (!done && !told) onFull?.();
    told = !done;
    return done;
  };

  const keepReserve = () => {
    told = false;
    try {
      if (disk.size(RESERVE) === null && disk.free() > 100 * RESERVE_BYTES)
        disk.write(RESERVE, ' '.repeat(RESERVE_BYTES));
    } catch {
      // The next time.
    }
    return true;
  };

  /** In place of the one before. */
  const put = (p: Places, place: UnsavedPlace) => {
    p.unsent = p.unsent.filter((o) => o.userId !== place.userId || idOf(o) !== idOf(place));
    p.unsent.push(place);
    remember(p, place);
  };

  const setLast = (p: Places, userId: string, progress: Progress) => {
    const mine = { ...p.last[userId] };
    // (At the end, as the newest.)
    delete mine[progress.editionId];
    mine[progress.editionId] = progress;
    const ids = Object.keys(mine);
    const extra = ids.length - MOST;
    if (extra > 0) {
      const unsent = new Set(p.unsent.map(idOf));
      for (const id of ids.filter((i) => !unsent.has(i)).slice(0, extra)) delete mine[id];
    }
    p.last[userId] = mine;
  };

  const remember = (p: Places, { userId, body }: UnsavedPlace) => {
    const { locator, fraction, label, clientUpdatedAt, device } = body;
    setLast(p, userId, {
      editionId: locator.editionId,
      locator,
      fraction,
      label,
      updatedAt: clientUpdatedAt,
      ...(device ? { device } : {}),
    });
  };

  const isUnsent = (userId: string, editionId: string) =>
    load().unsent.some((p) => p.userId === userId && idOf(p) === editionId);

  const store: PlaceStore = {
    // (Those of others wait for their own sign-in.)
    all: () => load().unsent.filter((p) => p.userId === who),
    // (There is only one window here, and it adds nothing older than what it has.)
    add(place) {
      put(load(), { ...place, body: { ...place.body } });
      save();
    },
    remove(place) {
      const p = load();
      const rest = p.unsent.filter(
        (o) =>
          o.userId !== place.userId ||
          idOf(o) !== idOf(place) ||
          o.body.clientUpdatedAt !== place.body.clientUpdatedAt,
      );
      if (rest.length === p.unsent.length) return;
      p.unsent = rest;
      save();
    },
  };

  const drop = (p: Places, isGone: (userId: string) => boolean) => {
    p.unsent = p.unsent.filter((o) => !isGone(o.userId));
    p.last = Object.fromEntries(Object.entries(p.last).filter(([userId]) => !isGone(userId)));
  };

  const without = (isGone: (userId: string) => boolean) => {
    drop(load(), isGone);
    if (!known) dropped.push(isGone);
    save();
    try {
      // (The one from before this still has them.)
      if (known) for (const path of placesOf(PATH)) if (path !== PATH) disk.remove(path);
    } catch {
      // It goes with the next place.
    }
  };

  return {
    store,
    /** Whose places are sent from here on. */
    signedIn(userId: string) {
      who = userId;
      load();
    },
    /** Where to open it. */
    last: (userId: string, editionId: string): Progress | null =>
      load().last[userId]?.[editionId] ?? null,
    /**
     * The server told a place. `settled`: as the answer to one of this phone, so it is what counts now.
     * Otherwise it can be from before the last move here.
     */
    heard(userId: string, progress: Progress, settled = false) {
      const { editionId } = progress;
      if (isUnsent(userId, editionId)) return;
      const p = load();
      const mine = p.last[userId]?.[editionId];
      if (mine) {
        if (mine.updatedAt === progress.updatedAt && mine.fraction === progress.fraction) return;
        if (!settled && timeOf(mine.updatedAt) > timeOf(progress.updatedAt)) return;
      }
      setLast(p, userId, progress);
      save();
    },
    /** How many wait for the server. */
    unsent: (userId: string) => load().unsent.filter((p) => p.userId === userId).length,
    /** They have signed out: nothing of theirs stays here. */
    forget() {
      const mine = who;
      who = null;
      if (mine) without((userId) => userId === mine);
    },
    /** Whether anyone else has places here. */
    get hasOthers() {
      const p = load();
      return [...p.unsent.map((o) => o.userId), ...Object.keys(p.last)].some((id) => id !== who);
    },
    removeOthers: () => without((userId) => userId !== who),
  };
}
