import type { PlaceStore, Progress, UnsavedPlace } from '@carrel/client';

import { readSafely, writeSafely, type Disk } from './disk';

/**
 * Two things about each edition, in one small file on the phone:
 * - where to open it: the last place known here, which stays. Without a connection it is all there is.
 * - what the server still has to get, which goes once the server has exactly that.
 * Removing a download leaves both alone.
 */
interface Places {
  version: 1;
  unsent: UnsavedPlace[];
  /** By person, then by edition. */
  last: Record<string, Record<string, Progress>>;
}

const PATH = 'places.json';
/** Only of places that the server has too. What it doesn't have is never dropped. */
const MOST = 1000;

const idOf = (place: UnsavedPlace) => place.body.locator.editionId;
const timeOf = (iso: string) => Date.parse(iso);

export type PlaceFile = ReturnType<typeof createPlaceFile>;

/** `before`: the unsent places of an app from before this file. */
export function createPlaceFile(disk: Disk, before?: { take(): UnsavedPlace[]; clear(): void }) {
  let places: Places | undefined;

  const load = (): Places => {
    if (places) return places;
    let kept: Places | null | undefined;
    try {
      kept = readSafely<Places>(disk, PATH);
    } catch {
      // As if there were nothing. It is written anew.
    }
    places = {
      version: 1,
      unsent: Array.isArray(kept?.unsent) ? kept.unsent : [],
      last: kept?.last && typeof kept.last === 'object' ? kept.last : {},
    };
    const old = before?.take() ?? [];
    if (old.length) {
      for (const place of old) {
        if (places.unsent.some((p) => p.userId === place.userId && idOf(p) === idOf(place)))
          continue;
        places.unsent.push(place);
        remember(places, place);
      }
      if (save()) before?.clear();
    }
    return places;
  };

  const save = (): boolean => {
    try {
      // (At once, not in a moment: Android can end the app as soon as it is in the background.)
      writeSafely(disk, PATH, places);
      return true;
    } catch {
      // The phone is full. They are kept while the app runs, and written with the next one.
      return false;
    }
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
    all: () => [...load().unsent],
    // (There is only one window here, and it adds nothing older than what it has.)
    add(place) {
      const p = load();
      const copy = { ...place, body: { ...place.body } };
      p.unsent = p.unsent.filter((o) => o.userId !== copy.userId || idOf(o) !== idOf(copy));
      p.unsent.push(copy);
      remember(p, copy);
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

  return {
    store,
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
    /** Nothing stays here, except of this person. */
    forget(but?: string | null) {
      const p = load();
      const isOther = (userId: string) => userId !== but;
      if (!p.unsent.some((o) => isOther(o.userId)) && !Object.keys(p.last).some(isOther)) return;
      p.unsent = p.unsent.filter((o) => o.userId === but);
      p.last = but && p.last[but] ? { [but]: p.last[but] } : {};
      save();
    },
  };
}
