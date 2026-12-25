/**
 * Reading places on their way to the server, for the web app and the Android app. A place has the time when
 * the person moved there, however long it takes to arrive: the newest one wins, and that must not be the one
 * that was sent last. What can't be sent is kept on the device, for the person it belongs to.
 */
import { readOnFrom, type Progress, type PutProgressRequest } from '@carrel/shared';
import type { Moment, ServerClock } from './clock.js';

export interface UnsavedPlace {
  userId: string;
  /** `clientUpdatedAt` is when they moved there, by the server's clock: not later than that. */
  body: PutProgressRequest;
  /** The same by the device's clock, and how far that was behind. To set the time right after a restart. */
  own: number;
  diff: number | null;
}

/** What the reader knows of a place. The rest is up to the keeper. */
export type PlaceToKeep = Omit<PutProgressRequest, 'clientUpdatedAt' | 'userId'>;

/**
 * What stays on the device when the app is closed. Another window can write to it at the same moment, so
 * nothing in it is replaced: the keeper takes away what isn't needed any more.
 */
export interface PlaceStore {
  /** Two windows can each have left one for the same edition. */
  all(): UnsavedPlace[];
  add(place: UnsavedPlace): void;
  /** Only this one: of the same person, edition and time. */
  remove(place: UnsavedPlace): void;
}

export interface PlaceKeeperOptions {
  store: PlaceStore;
  clock: ServerClock;
  /** Must give up by itself after a while. `leaving`: the page is about to go, so send it right away. */
  put: (editionId: string, body: PutProgressRequest, leaving: boolean) => Promise<Progress>;
  /** The server says that someone else is signed in by now. */
  onOtherPerson?: () => void;
  /** The server has answered a place that was kept, with what counts now. Nothing waits for that edition then. */
  onSaved?: (progress: Progress) => void;
}

const RETRY_MS = 15_000;
const RETRY_MAX_MS = 5 * 60_000;
/** After a long time without the server there can be many places. */
const AT_ONCE = 3;
/** A time that is off by less than this is left as it is. */
const CLOSE_MS = 1000;
const LONG_AGO = new Date(0).toISOString();

const idOf = (place: UnsavedPlace) => place.body.locator.editionId;
const timeOf = (place: UnsavedPlace) => Date.parse(place.body.clientUpdatedAt);

/**
 * The server has understood it and won't have it: the book is gone, or the place is someone else's. Only Carrel
 * itself can say so: a proxy, or the page of a hotel, answers with the same numbers, but not with its codes.
 */
export const isRefused = (error: unknown) => {
  const { status, code } = error as { status?: unknown; code?: unknown };
  return (
    typeof code === 'string' &&
    code !== '' &&
    !code.startsWith('http_') &&
    code !== 'server_too_old' &&
    typeof status === 'number' &&
    status >= 400 &&
    status < 500 &&
    // Signed out, too slow, too old an app, too many: it can still work later.
    ![401, 408, 425, 426, 429].includes(status)
  );
};

export function createPlaceKeeper({
  store,
  clock,
  put,
  onOtherPerson,
  onSaved,
}: PlaceKeeperOptions) {
  const places = new Map<string, UnsavedPlace>();
  /** When the places of this run were reached. What is known of it can still get better. */
  const moments = new WeakMap<UnsavedPlace, Moment>();
  const sending = new Map<string, Promise<unknown>>();
  /** On their way with the page closing behind them. */
  const leftWith = new WeakSet<UnsavedPlace>();
  const readers = new Set<() => void>();
  let person: string | null = null;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let pause = RETRY_MS;

  const momentOf = (place: UnsavedPlace): Moment =>
    moments.get(place) ?? { at: timeOf(place), own: place.own, diff: place.diff };

  /**
   * Which was reached last. Two windows, or two runs of the app, don't know the same about the time. So it is
   * the one from after the server was last heard. If both are, the device's clock is what they have in common.
   * (That was set back if a place seems yet to come.)
   */
  const isLater = (a: UnsavedPlace, b: UnsavedPlace) => {
    const [one, other] = [momentOf(a), momentOf(b)];
    const [oneKnown, otherKnown] = [clock.heardSince(one), clock.heardSince(other)];
    if (oneKnown && otherKnown) return clock.timeOf(one) > clock.timeOf(other);
    if (oneKnown !== otherKnown) return otherKnown;
    if (one.ticks !== undefined && other.ticks !== undefined) return one.ticks > other.ticks;
    const now = clock.now().own;
    return one.own <= now && (one.own > other.own || other.own > now);
  };

  /** Takes away what was reached before this place. Another window can have left a later one. */
  const clean = (place: UnsavedPlace) => {
    for (const other of store.all())
      if (
        other.userId === place.userId &&
        idOf(other) === idOf(place) &&
        timeOf(other) !== timeOf(place) &&
        !isLater(other, place)
      )
        store.remove(other);
  };

  const settle = (place: UnsavedPlace) => {
    if (places.get(idOf(place)) === place) places.delete(idOf(place));
    clean(place);
    store.remove(place);
  };

  /** Also what other windows, or the app before it was closed, have left. The newest of each edition. */
  const look = () => {
    for (const place of store.all()) {
      if (place.userId !== person) continue;
      const mine = places.get(idOf(place));
      if (!mine || isLater(place, mine)) places.set(idOf(place), place);
    }
  };

  /** Sets the time right, by what is known of it now. Returns whether that changed it. */
  const setTime = (place: UnsavedPlace): boolean => {
    const before = timeOf(place);
    const at = Math.round(clock.timeOf(momentOf(place)));
    if (Math.abs(at - before) < CLOSE_MS) return false;
    const old = { ...place };
    place.body = { ...place.body, clientUpdatedAt: new Date(at).toISOString() };
    // (From a guess to something that is known.)
    place.diff ??= clock.now().diff;
    if (places.get(idOf(place)) === place) {
      store.add(place);
      store.remove(old);
      clean(place);
    }
    return true;
  };

  const retryLater = () => {
    if (retry !== undefined || !person || !places.size) return;
    // (Not all devices at the same moment, when the server is back.)
    const wait = pause * (0.75 + Math.random() / 2);
    retry = setTimeout(() => {
      retry = undefined;
      pause = Math.min(pause * 2, RETRY_MAX_MS);
      void sendAll();
    }, wait);
  };

  const attempt = async (place: UnsavedPlace, leaving: boolean): Promise<Progress | null> => {
    try {
      setTime(place);
      const offer = (body = place.body) =>
        put(idOf(place), { ...body, userId: place.userId }, leaving);
      // Before the first answer the time is only what this device says. That mustn't win over another place.
      const unsure = place.diff === null && !clock.known;
      let progress = await offer(unsure ? { ...place.body, clientUpdatedAt: LONG_AGO } : undefined);
      // The answer had the server's time. At the start, or after a sleep, that is news.
      if ((setTime(place) || unsure) && person === place.userId) progress = await offer();
      settle(place);
      pause = RETRY_MS;
      if (person !== place.userId) return null;
      if (!places.has(idOf(place))) onSaved?.(progress);
      return progress;
    } catch (error) {
      if (isRefused(error)) settle(place);
      else retryLater();
      if ((error as { code?: unknown }).code === 'other_person' && person === place.userId)
        onOtherPerson?.();
      return null;
    }
  };

  /** Sends the edition's place, if one is waiting. Resolves to what the server has then, or null. */
  const send = async (editionId: string, leaving = false): Promise<Progress | null> => {
    // One at a time. But a page that is closing can't wait for the one before.
    if (!leaving) while (sending.has(editionId)) await sending.get(editionId);
    look();
    const place = places.get(editionId);
    if (!place || place.userId !== person || leftWith.has(place)) return null;
    if (leaving) {
      leftWith.add(place);
      return attempt(place, true).finally(() => leftWith.delete(place));
    }
    const job = attempt(place, false);
    sending.set(editionId, job);
    try {
      return await job;
    } finally {
      sending.delete(editionId);
    }
  };

  const sendAll = async () => {
    look();
    const waiting = [...places.keys()];
    const some = async () => {
      for (let id = waiting.shift(); id; id = waiting.shift()) {
        // (One has failed since: the others would too, and have their turn with it.)
        if (retry !== undefined) return;
        await send(id);
      }
    };
    await Promise.all(Array.from({ length: AT_ONCE }, some));
  };

  const stop = () => {
    person = null;
    places.clear();
    clearTimeout(retry);
    retry = undefined;
    pause = RETRY_MS;
  };

  return {
    /** Who is using the app now. What was kept for them is sent; what was kept for anyone else is forgotten. */
    signedIn(userId: string) {
      if (person === userId) return;
      stop();
      person = userId;
      for (const place of store.all()) if (place.userId !== userId) store.remove(place);
      void sendAll();
    },
    get person() {
      return person;
    },
    /** The server couldn't be reached. What waits is sent again by itself. */
    get waiting() {
      return retry !== undefined;
    },
    /** The session has ended by itself. Their places wait until they sign in again. */
    signedOut() {
      for (const tell of readers) tell();
      stop();
    },
    /** They have signed out: nothing of theirs stays here. Someone else (`but`) can have signed in already. */
    forget(but?: string | null) {
      stop();
      for (const place of store.all()) if (place.userId !== but) store.remove(place);
    },
    /** For what isn't kept yet: `tell` must do that when the session ends. Returns how to take it back. */
    beforeEnd(tell: () => void) {
      readers.add(tell);
      return () => void readers.delete(tell);
    },
    /** They have moved just now. For `keep`. */
    moved: () => clock.now(),
    /** Where they were then. Kept until the server has it, also when the app is closed; `send` sends it. */
    keep(body: PlaceToKeep, moment: Moment) {
      if (!person) return;
      const place = {
        userId: person,
        body: { ...body, clientUpdatedAt: new Date(moment.at).toISOString() },
        own: moment.own,
        diff: moment.diff,
      };
      moments.set(place, moment);
      setTime(place);
      look();
      const other = places.get(idOf(place));
      if (other) {
        setTime(other);
        // Another window has a later one.
        if (isLater(other, place)) return;
      }
      places.set(idOf(place), place);
      store.add(place);
      clean(place);
    },
    send,
    /** The connection may be back, or the app is on screen again. */
    wake() {
      clearTimeout(retry);
      retry = undefined;
      pause = RETRY_MS;
      void sendAll();
    },
    /** Where to open a book: `read` asks the server, after it got what is waiting here. */
    async lookUp(
      editionId: string,
      read: () => Promise<Progress | null>,
    ): Promise<Progress | null> {
      const sent = await send(editionId);
      if (sent) return sent;
      const saved = await read();
      const place = places.get(editionId);
      // (The answer had the server's time.)
      if (place) setTime(place);
      if (!place || (saved && Date.parse(saved.updatedAt) >= timeOf(place))) return saved;
      const { locator, fraction, label, clientUpdatedAt } = place.body;
      return { editionId, locator, fraction, label, updatedAt: clientUpdatedAt };
    },
  };
}

/**
 * Sends places, for `put` of the keeper. Listening goes on for a while after the connection is lost, and they can go
 * somewhere else in it meanwhile. That only counts if nobody listened on another device `since` it was lost (by the
 * server's clock). If someone did, their place is the answer.
 */
export function createPlaceSender({
  read,
  write,
}: {
  read: (editionId: string) => Promise<Progress | null>;
  write: (editionId: string, body: PutProgressRequest, leaving: boolean) => Promise<Progress>;
}) {
  /** What the server last took from this device, by edition: coming from there it isn't news. */
  const taken = new Map<string, number>();
  /** Whether it was reached after `since`, and not on this device. */
  const isElsewhere = (progress: Progress, since: number) =>
    Date.parse(progress.updatedAt) > Math.max(since, taken.get(progress.editionId) ?? 0);
  return {
    isElsewhere,
    async send(
      editionId: string,
      body: PutProgressRequest,
      since: number | undefined,
      leaving = false,
    ): Promise<Progress> {
      let sent = body;
      if (since !== undefined && leaving) {
        // A page that closes can't ask first. With this time a place from elsewhere is the later one.
        const at = Math.min(since, Date.parse(body.clientUpdatedAt));
        sent = { ...body, clientUpdatedAt: new Date(at).toISOString() };
      } else if (since !== undefined) {
        const there = await read(editionId);
        if (there && isElsewhere(there, since)) return there;
      }
      const progress = await write(editionId, sent, leaving);
      const at = Date.parse(progress.updatedAt);
      if (
        at === Date.parse(sent.clientUpdatedAt) &&
        progress.locator.audioMs === sent.locator.audioMs &&
        progress.fraction === sent.fraction
      )
        taken.set(editionId, Math.max(at, taken.get(editionId) ?? 0));
      return progress;
    },
  };
}

/**
 * Tells reading from only looking. Give it every place the reader reports; it says whether that one is to be
 * saved. Opening a book isn't reading. `visit`: it was opened at a search hit or a link, and the saved place
 * stays until they have read on from there.
 */
export function followReading(visit: boolean) {
  let from: number | null = null;
  let went = false;
  return ({ fraction, moved }: { fraction: number; moved: boolean }): boolean => {
    if (!moved) {
      if (!went) from = fraction;
      return false;
    }
    went = true;
    if (!visit) return true;
    from ??= fraction;
    if (!readOnFrom(from, fraction)) return false;
    visit = false;
    return true;
  };
}
