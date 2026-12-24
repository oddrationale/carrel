/**
 * Reading places on their way to the server, for the web app and the Android app. A place has the time when
 * the person moved there, however long it takes to arrive: the newest one wins, and that must not be the one
 * that was sent last. What can't be sent is kept on the device, for the person it belongs to.
 */
import { readOnFrom, type Progress, type PutProgressRequest } from '@carrel/shared';

export interface UnsavedPlace {
  userId: string;
  /** `clientUpdatedAt` is when they moved there. */
  body: PutProgressRequest;
}

/** What stays on the device when the app is closed. One place for an edition: the last. */
export interface PlaceStore {
  all(): UnsavedPlace[];
  set(place: UnsavedPlace): void;
  /** Unless there is a newer one by now. */
  remove(place: UnsavedPlace): void;
}

export interface PlaceKeeperOptions {
  store: PlaceStore;
  /** Must give up by itself after a while. `leaving`: the page is about to go, so send it right away. */
  put: (editionId: string, body: PutProgressRequest, leaving: boolean) => Promise<Progress>;
}

const RETRY_MS = 15_000;
const RETRY_MAX_MS = 5 * 60_000;

const idOf = (place: UnsavedPlace) => place.body.locator.editionId;
const timeOf = (place: UnsavedPlace) => Date.parse(place.body.clientUpdatedAt);

/** The server has understood it and won't have it: the book is gone, for example. */
const isRefused = (error: unknown) => {
  const status = (error as { status?: unknown }).status;
  return (
    typeof status === 'number' &&
    status >= 400 &&
    status < 500 &&
    // Signed out, someone else is signed in, too slow, too old an app, too many: it can still work later.
    ![401, 408, 409, 425, 426, 429].includes(status)
  );
};

export type PlaceKeeper = ReturnType<typeof createPlaceKeeper>;

export function createPlaceKeeper({ store, put }: PlaceKeeperOptions) {
  const places = new Map<string, UnsavedPlace>();
  const sending = new Map<string, Promise<unknown>>();
  /** On their way with the page closing behind them. */
  const leftWith = new WeakSet<UnsavedPlace>();
  let person: string | null = null;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let pause = RETRY_MS;

  const settle = (place: UnsavedPlace) => {
    if (places.get(idOf(place)) === place) places.delete(idOf(place));
    store.remove(place);
  };

  const retryLater = () => {
    if (retry !== undefined || !person || !places.size) return;
    retry = setTimeout(() => {
      retry = undefined;
      pause = Math.min(pause * 2, RETRY_MAX_MS);
      void sendAll();
    }, pause);
  };

  const attempt = async (place: UnsavedPlace, leaving: boolean): Promise<Progress | null> => {
    try {
      const body = { ...place.body, userId: place.userId, sentAt: new Date().toISOString() };
      const progress = await put(idOf(place), body, leaving);
      settle(place);
      pause = RETRY_MS;
      return person === place.userId ? progress : null;
    } catch (error) {
      if (isRefused(error)) settle(place);
      else retryLater();
      return null;
    }
  };

  /** Sends the edition's place, if one is waiting. Resolves to what the server has then, or null. */
  const send = async (editionId: string, leaving = false): Promise<Progress | null> => {
    // One at a time. But a page that is closing can't wait for the one before.
    if (!leaving) while (sending.has(editionId)) await sending.get(editionId);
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
    await Promise.all([...places.keys()].map((id) => send(id)));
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
      for (const place of store.all())
        if (place.userId === userId) places.set(idOf(place), place);
        else store.remove(place);
      void sendAll();
    },
    /** The session has ended by itself. Their places wait until they sign in again. */
    signedOut: stop,
    /** They have signed out: nothing of theirs stays here. */
    forget() {
      stop();
      for (const place of store.all()) store.remove(place);
    },
    /** They are here now. Kept until the server has it, also when the app is closed; `send` sends it. */
    keep(body: PutProgressRequest) {
      if (!person) return;
      const place = { userId: person, body };
      places.set(idOf(place), place);
      store.set(place);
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
      if (!place || (saved && Date.parse(saved.updatedAt) >= timeOf(place))) return saved;
      const { locator, fraction, label, clientUpdatedAt } = place.body;
      return { editionId, locator, fraction, label, updatedAt: clientUpdatedAt };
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
