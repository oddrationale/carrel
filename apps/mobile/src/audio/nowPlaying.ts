import {
  ApiError,
  splitEditions,
  type BookDetail,
  type CarrelClient,
  type Chapter,
} from '@carrel/client';
import { useSyncExternalStore } from 'react';

import { KEYS, storage } from '../lib/storage';

import { player } from './index';
import type { PlayerState } from './types';

/**
 * What is loaded in the app-wide player, plus the listening-progress saver and the sleep timer.
 * Progress is saved as an `audioMs` locator every ~10 s while playing, on pause, on seek and at the end.
 */
export interface NowPlayingBook {
  bookId: string;
  editionId: string;
  title: string;
  author: string;
  coverUrl?: string;
  /** The cover for the lock screen. */
  artworkUrl?: string;
  coverColor: string;
  coverInk?: string;
  coverAspect?: number;
  chapters: Chapter[];
  durationMs: number;
}

export type SleepTimer =
  | { mode: 'off' }
  | { mode: 'minutes'; endsAt: number; minutes: number }
  | { mode: 'chapter' };

interface Store {
  book: NowPlayingBook | null;
  sleep: SleepTimer;
}

let store: Store = { book: null, sleep: { mode: 'off' } };
const listeners = new Set<() => void>();
let client: CarrelClient | null = null;
let lastSavedAt = 0;
let lastSavedMs = -1;
let wasPlaying = false;
let lastChapter = -1;
let onSaved: (() => void) | null = null;
let savedRate = 1;
let account = 0;
let playbackLoad = 0;
let sleepTimer: ReturnType<typeof setTimeout> | undefined;
let sleepChapterEnd: number | undefined;
let saveRetry: ReturnType<typeof setTimeout> | undefined;
type ListeningPlace = {
  body: PutProgressRequest;
  client: CarrelClient;
  notify: boolean;
  interruptedAt?: number;
};
type Progress = Awaited<ReturnType<CarrelClient['putProgress']>>;
type PutProgressRequest = Parameters<CarrelClient['putProgress']>[1];
const pending = new Map<string, ListeningPlace>();
const sending = new Map<string, Promise<Progress | undefined>>();
const accepted = new Map<string, number>();

storage
  .get(KEYS.playbackRate)
  .then((r) => {
    const n = r ? Number(r) : 1;
    if (n > 0) savedRate = n;
  })
  .catch(() => {});

function set(patch: Partial<Store>) {
  store = { ...store, ...patch };
  listeners.forEach((l) => l());
}

export function useNowPlaying(): Store {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => store,
    () => store,
  );
}

export function getNowPlaying() {
  return store;
}

/** Root layout hooks this up to invalidate book/library queries after a save on pause. */
export function setOnProgressSaved(fn: (() => void) | null) {
  onSaved = fn;
}

export function chapterAt(
  chapters: Chapter[],
  ms: number,
): { chapter: Chapter | null; index: number } {
  if (!chapters.length) return { chapter: null, index: -1 };
  let lo = 0;
  for (let i = 0; i < chapters.length; i++) {
    if (chapters[i]!.startMs <= ms) lo = i;
    else break;
  }
  return { chapter: chapters[lo]!, index: lo };
}

async function save(state: PlayerState, notify: boolean, recovering = false) {
  const b = store.book;
  if (!b || !client || state.idle || !state.positionUpdatedAt) return;
  const ms = Math.round(state.positionMs);
  if (ms !== lastSavedMs && (notify || Math.abs(ms - lastSavedMs) >= 500)) {
    lastSavedMs = ms;
    const duration = state.durationMs || b.durationMs || 1;
    const { chapter } = chapterAt(b.chapters, ms);
    pending.set(b.editionId, {
      client,
      notify,
      interruptedAt: state.interruptedAt,
      body: {
        locator: { editionId: b.editionId, audioMs: ms },
        fraction: Math.max(0, Math.min(1, ms / duration)),
        label: chapter?.title ?? 'Audiobook',
        clientUpdatedAt: new Date(state.positionUpdatedAt).toISOString(),
      },
    });
  }
  const held = pending.get(b.editionId);
  if (held) held.interruptedAt ??= state.interruptedAt;
  if (state.reconnecting && !recovering) return;
  lastSavedAt = Date.now();
  try {
    return await sendPlace(b.editionId);
  } catch (err) {
    if (recovering) throw err;
  }
}

function retryPlaces() {
  if (saveRetry !== undefined || !pending.size) return;
  saveRetry = setTimeout(() => {
    saveRetry = undefined;
    for (const id of pending.keys()) {
      if (id !== store.book?.editionId || !player.getState().reconnecting)
        void sendPlace(id).catch(() => {});
    }
  }, 15_000);
}

async function sendPlace(id: string) {
  const session = account;
  let ongoing: Promise<Progress | undefined> | undefined;
  while ((ongoing = sending.get(id))) {
    await ongoing.catch(() => {});
    if (session !== account) return;
  }
  const place = pending.get(id);
  if (!place) return;
  const job = sendIfCurrent(id, place, session);
  sending.set(id, job);
  try {
    const result = await job;
    if (session !== account || !result) return;
    if (pending.get(id) === place) pending.delete(id);
    const at = Date.parse(place.body.clientUpdatedAt);
    if (
      Date.parse(result.updatedAt) === at &&
      result.locator.audioMs === place.body.locator.audioMs
    )
      accepted.set(id, Math.max(at, accepted.get(id) ?? 0));
    if (place.notify) onSaved?.();
    return result;
  } catch (err) {
    if (
      session === account &&
      err instanceof ApiError &&
      err.status >= 400 &&
      err.status < 500 &&
      err.status !== 429 &&
      pending.get(id) === place
    )
      pending.delete(id);
    throw err;
  } finally {
    if (sending.get(id) === job) sending.delete(id);
    retryPlaces();
  }
}

function isNewer(id: string, progress: Progress, since: number) {
  return Date.parse(progress.updatedAt) > Math.max(since, accepted.get(id) ?? 0);
}

async function sendIfCurrent(id: string, place: ListeningPlace, session: number) {
  if (place.interruptedAt !== undefined) {
    const remote = await place.client.progress(id);
    if (session !== account || pending.get(id) !== place) return;
    if (remote && isNewer(id, remote, place.interruptedAt)) return remote;
  }
  return place.client.putProgress(id, place.body);
}

export function saveListeningNow() {
  return save(player.getState(), true);
}

player.subscribe((e) => {
  if (e.type !== 'state') return;
  const s = e.state;
  const b = store.book;
  if (!b) return;
  // Chapter change → lock-screen subtitle.
  const { chapter, index } = chapterAt(b.chapters, s.positionMs);
  if (index !== lastChapter && chapter) {
    lastChapter = index;
    player.setNowPlaying({
      title: b.title,
      artist: chapter.title,
      album: b.author,
      artworkUrl: b.artworkUrl,
    });
  }
  const paused = wasPlaying && !s.playing;
  wasPlaying = s.playing;
  if (s.playing && Date.now() - lastSavedAt > 10_000) void save(s, false);
  if (paused || (!s.playing && !s.waiting && s.positionMs !== lastSavedMs)) void save(s, true);
  // Sleep timer.
  const sl = store.sleep;
  if (
    (s.playing || s.waiting) &&
    ((sl.mode === 'minutes' && Date.now() >= sl.endsAt) ||
      (sl.mode === 'chapter' && sleepChapterEnd != null && s.positionMs >= sleepChapterEnd - 400))
  )
    pauseForSleep();
});

type PlayableBook = Pick<
  BookDetail,
  | 'id'
  | 'title'
  | 'authors'
  | 'coverUrl'
  | 'coverColor'
  | 'coverInk'
  | 'coverAspect'
  | 'editions'
  | 'listening'
> &
  Partial<Pick<BookDetail, 'readAlong' | 'preferred'>>;

/**
 * Which audiobook Listen plays when a book has several (e.g. a bought one and AI narrations): the one
 * loaded now, else the one the server says opens (the owner's pick, else the most recent place),
 * else the one last listened to, else one Carrel didn't narrate, else the read-along one.
 * Excerpts and adaptations count only when the book has nothing in full.
 * (Read-along always uses the aligned narration; see readalong/useReadAlong.ts.)
 */
export function listenEdition(book: PlayableBook) {
  const audio = splitEditions(book.editions).book.filter((e) => e.kind === 'audiobook');
  const loaded = store.book && audio.find((e) => e.id === store.book!.editionId);
  if (loaded && !player.getState().idle) return loaded;
  return (
    audio.find((e) => e.id === book.preferred?.audiobook) ??
    audio.find((e) => e.id === book.listening?.editionId) ??
    audio.find((e) => !e.narration) ??
    audio.find((e) => e.id === book.readAlong?.audioEditionId) ??
    audio[0]
  );
}

/**
 * Load a book's audiobook into the player (`editionId`, else `listenEdition`). Resumes from
 * `startAtMs`, else that edition's saved listening place. If it is already loaded, it only seeks/plays.
 */
export async function playBook(
  c: CarrelClient,
  book: PlayableBook,
  opts: { autoplay?: boolean; startAtMs?: number; editionId?: string } = {},
) {
  const edition = opts.editionId
    ? book.editions.find((e) => e.id === opts.editionId && e.kind === 'audiobook')
    : listenEdition(book);
  if (!edition) throw new Error('This book has no audiobook.');
  client = c;
  const autoplay = opts.autoplay ?? true;
  // Already loaded: only seek/play. After a playback error, load it again (a new player).
  if (store.book?.editionId === edition.id && !player.getState().idle) {
    const seek = opts.startAtMs !== undefined ? player.seekTo(opts.startAtMs) : undefined;
    if (autoplay) player.play();
    await seek;
    return;
  }
  const load = ++playbackLoad;
  const stillLoaded = () => load === playbackLoad;
  if (store.book && !player.getState().idle) await save(player.getState(), false);
  if (!stillLoaded()) return;
  const links = () =>
    Promise.all([
      c.audioLinks(edition.id),
      book.coverUrl ? c.coverLink(book.id).catch(() => undefined) : undefined,
    ]);
  const [[audio, artworkUrl], progress] = await Promise.all([
    links(),
    opts.startAtMs === undefined ? c.progress(edition.id) : Promise.resolve(null),
  ]);
  if (!stillLoaded()) return;
  const held = pending.get(edition.id);
  const useHeld =
    held?.client === c &&
    (!progress ||
      !isNewer(edition.id, progress, held.interruptedAt ?? Date.parse(held.body.clientUpdatedAt)));
  const startAtMs =
    opts.startAtMs ??
    (useHeld ? held.body.locator.audioMs : undefined) ??
    progress?.locator.audioMs ??
    (book.listening?.editionId === edition.id ? book.listening.locator.audioMs : undefined) ??
    0;
  const next: NowPlayingBook = {
    bookId: book.id,
    editionId: edition.id,
    title: book.title,
    author: book.authors.map((a) => a.name).join(', '),
    coverUrl: book.coverUrl,
    artworkUrl,
    coverColor: book.coverColor,
    coverInk: book.coverInk,
    coverAspect: book.coverAspect,
    chapters: audio.chapters.length
      ? audio.chapters
      : audio.tracks.map((t, i) => ({
          index: i,
          title: t.title ?? `Part ${i + 1}`,
          startMs: t.startMs,
          endMs: t.startMs + t.durationMs,
        })),
    durationMs: audio.durationMs,
  };
  lastChapter = -1;
  lastSavedMs = audio.durationMs && startAtMs >= audio.durationMs - 1000 ? 0 : startAtMs;
  lastSavedAt = Date.now();
  setSleep({ mode: 'off' });
  set({ book: next });
  const { chapter } = chapterAt(next.chapters, startAtMs);
  await player.load(
    audio.tracks,
    {
      title: next.title,
      artist: chapter?.title ?? next.author,
      album: next.author,
      artworkUrl,
    },
    {
      startAtMs,
      autoplay,
      rate: savedRate,
      renew: async () => {
        const [{ tracks }, cover] = await links();
        if (stillLoaded() && store.book) set({ book: { ...store.book, artworkUrl: cover } });
        return { tracks, artworkUrl: cover };
      },
      beforeReconnect: async (since, isCurrent) => {
        const stillHere = () => stillLoaded() && isCurrent();
        const newer = (p: Progress | null | undefined) => {
          if (!p || !isNewer(edition.id, p, since)) return;
          pending.delete(edition.id);
          const ms = p.locator.audioMs ?? Math.round(p.fraction * next.durationMs);
          lastSavedMs = ms;
          return ms;
        };
        await sending.get(edition.id)?.catch(() => {});
        if (!stillHere()) return;
        const remote = await c.progress(edition.id);
        if (!stillHere()) return;
        const elsewhere = newer(remote);
        if (elsewhere !== undefined) return elsewhere;
        const saved = await save(player.getState(), true, true);
        if (stillHere()) return newer(saved);
      },
    },
  );
}

export function setRate(rate: number) {
  savedRate = rate;
  player.setRate(rate);
  storage.set(KEYS.playbackRate, String(rate)).catch(() => {});
}

export function setSleep(sleep: SleepTimer) {
  clearTimeout(sleepTimer);
  sleepChapterEnd =
    sleep.mode === 'chapter'
      ? chapterAt(store.book?.chapters ?? [], player.getState().positionMs).chapter?.endMs
      : undefined;
  set({ sleep });
  if (sleep.mode === 'minutes')
    sleepTimer = setTimeout(pauseForSleep, Math.max(0, sleep.endsAt - Date.now()));
}

function pauseForSleep() {
  setSleep({ mode: 'off' });
  player.pause();
}

/** Stop playback. A normal close leaves a failed save queued for this sign-in. */
export async function stopPlayback(saveFirst = true) {
  playbackLoad++;
  const finalSave = saveFirst ? save(player.getState(), true, true).catch(() => {}) : undefined;
  if (!saveFirst) {
    account++;
    clearTimeout(saveRetry);
    saveRetry = undefined;
    pending.clear();
    sending.clear();
    accepted.clear();
    client = null;
  }
  setSleep({ mode: 'off' });
  set({ book: null });
  player.unload();
  await finalSave;
}
