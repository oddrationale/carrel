import { splitEditions, type BookDetail, type CarrelClient, type Chapter } from '@carrel/client';
import { useSyncExternalStore } from 'react';

import { KEYS, storage } from '@/lib/storage';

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

async function save(state: PlayerState, notify: boolean) {
  const b = store.book;
  if (!b || !client || state.idle) return;
  const ms = Math.round(state.positionMs);
  if (Math.abs(ms - lastSavedMs) < 500 && !notify) return;
  lastSavedAt = Date.now();
  lastSavedMs = ms;
  const duration = state.durationMs || b.durationMs || 1;
  const { chapter } = chapterAt(b.chapters, ms);
  try {
    await client.putProgress(b.editionId, {
      locator: { editionId: b.editionId, audioMs: ms },
      fraction: Math.max(0, Math.min(1, ms / duration)),
      label: chapter?.title ?? 'Audiobook',
      clientUpdatedAt: new Date().toISOString(),
    });
    if (notify) onSaved?.();
  } catch {
    // Offline or signed out: the next save will catch up.
  }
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
  if (s.playing && Date.now() - lastSavedAt > 10_000) void save(s, false);
  if (wasPlaying && !s.playing) void save(s, true);
  wasPlaying = s.playing;
  // Sleep timer.
  const sl = store.sleep;
  if (s.playing && sl.mode === 'minutes' && Date.now() >= sl.endsAt) {
    player.pause();
    set({ sleep: { mode: 'off' } });
  } else if (s.playing && sl.mode === 'chapter' && chapter && s.positionMs >= chapter.endMs - 400) {
    player.pause();
    set({ sleep: { mode: 'off' } });
  }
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
  if (store.book?.editionId === edition.id && !player.getState().idle && !player.getState().error) {
    if (opts.startAtMs !== undefined) await player.seekTo(opts.startAtMs);
    if (autoplay) player.play();
    return;
  }
  if (store.book && !player.getState().idle) await save(player.getState(), false);
  const links = () =>
    Promise.all([
      c.audioLinks(edition.id),
      book.coverUrl ? c.coverLink(book.id).catch(() => undefined) : undefined,
    ]);
  const [[audio, artworkUrl], progress] = await Promise.all([
    links(),
    opts.startAtMs === undefined ? c.progress(edition.id).catch(() => null) : Promise.resolve(null),
  ]);
  const startAtMs =
    opts.startAtMs ??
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
  lastSavedMs = -1;
  lastSavedAt = Date.now();
  set({ book: next, sleep: { mode: 'off' } });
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
        if (store.book?.editionId === edition.id)
          set({ book: { ...store.book, artworkUrl: cover } });
        return { tracks, artworkUrl: cover };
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
  set({ sleep });
}

/** Stop and forget (sign-out, book deleted). */
export async function stopPlayback(saveFirst = true) {
  if (saveFirst) await save(player.getState(), false);
  player.unload();
  set({ book: null, sleep: { mode: 'off' } });
}
