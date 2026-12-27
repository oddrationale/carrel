import {
  splitEditions,
  type AudioResponse,
  type BookDetail,
  type CarrelClient,
  type Chapter,
  type Locator,
  type Progress,
} from '@carrel/client';
import { useSyncExternalStore } from 'react';
import { AppState } from 'react-native';

import { runDue } from '../lib/later';
import { KEYS, storage } from '../lib/storage';
import type { Phone } from '../offline/phone';
import { audioPlace, msIn, sameTracks } from '../offline/timeline';

import { player } from './index';
import type { LoadOptions, PlayerState } from './types';

/** Closer together than this, two places are the same. */
const SAME_PLACE_MS = 5000;
/** Farther than that since the last status: they went there. */
const JUMP_MS = 4000;

/**
 * What is loaded in the app-wide player, plus the listening-progress saver and the sleep timer.
 * Progress is saved as an `audioMs` locator every ~10 s while playing, on pause, on seek, at the next part, at
 * the end and when the app goes to the background. First on the phone, then on the server (offline/phone.ts).
 *
 * An audiobook that is on the phone plays from there, without asking the server anything.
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
let lastSavedAt = 0;
let lastSavedMs = -1;
let lastMs = 0;
let wasPlaying = false;
let lastChapter = -1;
/** Of whoever this plays for. When it is closed, the player stops. */
let phone: Phone | null = null;
let leavePhone: (() => void) | null = null;
let onSaved: (() => void) | null = null;
/** Saved at a pause or a seek, so the screens should show it. */
const toShow = new Set<string>();
let savedRate = 1;
/** Which was asked for last, and which is in the player. One that can't be loaded leaves the other alone. */
let asked = 0;
let loaded = 0;
/** What is in the player. */
let tracks: AudioResponse['tracks'] = [];
/** The place was kept, and is sent once the player has got there. `true`: at a pause, so the screens show it. */
let toSend: boolean | null = null;
let wasSeeking = false;
let sleepTimer: ReturnType<typeof setTimeout> | undefined;
let sleepChapterEnd: number | undefined;
/** While the files on the phone are playing: how to say that they aren't needed any more. */
let release: (() => void) | null = null;
/** The same audiobook from the phone, for when it streams and the connection goes. */
let fromPhone: (() => Promise<void> | void) | null = null;
let switching = false;
let onElsewhere: ((progress: Progress, goThere: () => void) => void) | null = null;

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

/** For a bookmark: the place at `ms` of what is loaded, and where one is in it. */
export const placeAt = (editionId: string, ms: number) => audioPlace(editionId, tracks, ms);
export const msOf = (locator: Locator) => msIn(tracks, locator) ?? 0;

/** A later place on another device, found while an audiobook from the phone plays. It stays where it is. */
export function setOnListenedElsewhere(
  fn: ((progress: Progress, goThere: () => void) => void) | null,
) {
  onElsewhere = fn;
}

/** Their places come from here now, and what plays ends with their sign-in. */
function playFor(whose: Phone) {
  if (phone === whose) return;
  leavePhone?.();
  phone = whose;
  const stopTelling = whose.onPlaceSaved((progress) => {
    if (toShow.delete(progress.editionId)) onSaved?.();
  });
  // (The place is kept by that too.)
  const stopWaiting = whose.places.beforeEnd(() => void stopPlayback(false));
  // (A player that waits says nothing more by itself.)
  const stopWatching = whose.downloads.subscribe(() => goOnFromPhone(player.getState()));
  leavePhone = () => {
    stopTelling();
    stopWatching();
    stopWaiting();
  };
}

/** Keeps where the player is on the phone. Returns whether that is worth sending. */
function keep(state: PlayerState, notify: boolean): boolean {
  const b = store.book;
  if (!b || !phone || state.idle || !state.positionUpdatedAt) return false;
  const ms = Math.round(state.positionMs);
  // (Until it has arrived somewhere, a stream can still turn out to have lost its connection before that.)
  const cut = state.interruptedAt ?? (release ? undefined : state.seekingSince);
  // (By the server's clock, as far as that is known.)
  const since = cut === undefined ? undefined : phone.momentAt(cut).at;
  if (ms !== lastSavedMs && (notify || Math.abs(ms - lastSavedMs) >= 500)) {
    lastSavedMs = ms;
    const duration = state.durationMs || b.durationMs || 1;
    const { chapter } = chapterAt(b.chapters, ms);
    phone.setInterrupted(b.editionId, since);
    if (notify) toShow.add(b.editionId);
    phone.places.keep(
      {
        locator: audioPlace(b.editionId, tracks, ms),
        fraction: Math.max(0, Math.min(1, ms / duration)),
        label: chapter?.title ?? 'Audiobook',
      },
      phone.momentAt(state.positionUpdatedAt),
    );
  } else if (since !== undefined) phone.setInterrupted(b.editionId, since);
  return true;
}

async function save(state: PlayerState, notify: boolean, recovering = false) {
  const b = store.book;
  if (!b || !keep(state, notify) || !phone) return null;
  if ((state.reconnecting || state.seekingSince !== undefined) && !recovering) return null;
  lastSavedAt = Date.now();
  // (Without a connection this would ask every ten seconds. The keeper asks less and less often.)
  if (!notify && phone.places.waiting) return null;
  return phone.places.send(b.editionId);
}

export function saveListeningNow() {
  return save(player.getState(), true);
}

const keepNow = () => void keep(player.getState(), true);
AppState.addEventListener('change', (state) => {
  if (state !== 'active') void saveListeningNow();
});

/**
 * A stream that has to wait goes on from the phone, once the whole audiobook is there: on a dead connection
 * Android can take minutes to say so.
 */
function goOnFromPhone(s: PlayerState) {
  if (!fromPhone || switching || !store.book || !isStuck(s)) return;
  if (!phone?.downloads.copy(store.book.editionId)?.audio) return;
  switching = true;
  // Not while the player is telling this. (By then the sleep timer can have paused it, say.)
  void Promise.resolve()
    .then(() => {
      switching = false;
      return fromPhone?.();
    })
    .catch(() => {});
}

const isStuck = (s: PlayerState) => s.waiting || s.reconnecting || s.error !== null;

player.subscribe((e) => {
  // (The next status says where it is.)
  if (e.type === 'trackChanged') lastSavedAt = 0;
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
  const went = Math.abs(s.positionMs - lastMs) > JUMP_MS;
  lastMs = s.positionMs;
  const seeking = s.seekingSince !== undefined;
  if (wasSeeking && !seeking && !s.reconnecting) phone?.setInterrupted(b.editionId, undefined);
  wasSeeking = seeking;
  // At once on the phone, and to the server when the player is there: only then is it sure that the connection
  // wasn't lost before they went.
  if (paused || (!s.playing && !s.waiting && s.positionMs !== lastSavedMs)) {
    if (keep(s, true)) toSend = true;
  } else if (went && keep(s, false)) toSend ??= false;
  if (toSend !== null && !seeking && !s.reconnecting) {
    const show = toSend;
    toSend = null;
    void save(s, show);
  } else if (s.playing && Date.now() - lastSavedAt > 10_000) void save(s, false);
  goOnFromPhone(s);
  // (Without timers in the background, a download that lost its connection would wait until the app is opened.)
  runDue();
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

type Audio = Pick<AudioResponse, 'tracks' | 'durationMs'>;
const audioMsOf = (p: Progress | null | undefined, audio: Audio) =>
  p ? (msIn(audio.tracks, p.locator) ?? Math.round(p.fraction * audio.durationMs)) : undefined;

/** The audiobook's files on this phone, if all of them are there. */
function phoneCopy({ downloads }: Phone, editionId: string): AudioResponse | null {
  const copy = downloads.copy(editionId);
  if (!copy?.audio) return null;
  const uris = new Map(copy.files.map((f) => [f.id, f.uri]));
  const tracks = copy.audio.tracks.map((t) => ({ ...t, url: uris.get(t.fileId) ?? '' }));
  return tracks.every((t) => t.url) ? { ...copy.audio, tracks } : null;
}

/**
 * Load a book's audiobook into the player (`editionId`, else `listenEdition`). Resumes from
 * `startAtMs`, else that edition's saved listening place. If it is already loaded, it only seeks/plays.
 * `visit`: just to look at `startAtMs`. It is paused there, and the saved place stays until they play.
 * The first argument is the session of whoever listens (useSession).
 */
export async function playBook(
  { client: c, phone: whose }: { client: CarrelClient; phone: Phone },
  book: PlayableBook,
  opts: { autoplay?: boolean; startAtMs?: number; editionId?: string; visit?: boolean } = {},
) {
  // (They asked for it before someone else signed in.)
  if (whose.closed) return;
  const edition = opts.editionId
    ? book.editions.find((e) => e.id === opts.editionId && e.kind === 'audiobook')
    : listenEdition(book);
  if (!edition) throw new Error('This book has no audiobook.');
  const autoplay = !opts.visit && (opts.autoplay ?? true);
  // (Its place is kept by that. And to seek would save the new one, so it is loaded anew.)
  if (opts.visit) player.pause();
  // Already loaded: only seek/play. After a playback error, load it again (a new player).
  else if (store.book?.editionId === edition.id && !player.getState().idle) {
    const seek = opts.startAtMs !== undefined ? player.seekTo(opts.startAtMs) : undefined;
    if (autoplay) player.play();
    await seek;
    return;
  }
  const ask = ++asked;
  let mine = 0;
  const stillLoaded = () => mine === loaded && !whose.closed;
  if (store.book && !player.getState().idle) void save(player.getState(), true, true);

  const local = phoneCopy(whose, edition.id);
  if (local) {
    const known =
      whose.lastPlace(edition.id) ??
      (book.listening?.editionId === edition.id ? book.listening : null);
    const startAtMs = opts.startAtMs ?? audioMsOf(known, local) ?? 0;
    const playing = open(whose, book, edition.id, local, whose.downloads.cover(book), {
      startAtMs,
      autoplay,
    });
    mine = loaded;
    if (opts.startAtMs === undefined)
      void lookElsewhere(c, whose, edition.id, stillLoaded, known, startAtMs);
    return playing;
  }

  const links = () =>
    Promise.all([
      c.audioLinks(edition.id),
      book.coverUrl ? c.coverLink(book.id).catch(() => undefined) : undefined,
    ]);
  const [[audio, artworkUrl], progress] = await Promise.all([
    links(),
    opts.startAtMs === undefined ? whose.lookUpPlace(c, edition.id) : null,
  ]);
  if (ask !== asked || whose.closed) return;
  const startAtMs =
    opts.startAtMs ??
    (progress ? msIn(audio.tracks, progress.locator) : undefined) ??
    (book.listening?.editionId === edition.id ? book.listening.locator.audioMs : undefined) ??
    0;
  const playing = open(whose, book, edition.id, audio, artworkUrl, {
    startAtMs,
    autoplay,
    renew: async () => {
      const [fresh, cover] = await links();
      if (stillLoaded() && store.book) {
        ({ tracks } = fresh);
        set({ book: { ...store.book, artworkUrl: cover } });
      }
      return { tracks: fresh.tracks, artworkUrl: cover };
    },
    beforeReconnect: async (since, isCurrent) => {
      // (If someone listened elsewhere since then, sending what waits here answers with that.)
      const sent = await save(player.getState(), true, true);
      if (!stillLoaded() || !isCurrent()) return;
      const now = sent ?? (await c.progress(edition.id));
      if (!stillLoaded() || !isCurrent()) return;
      if (!now || !whose.isElsewhere(now, whose.momentAt(since).at)) return;
      return (lastSavedMs = audioMsOf(now, audio)!);
    },
  });
  mine = loaded;
  // Downloaded while it streams: then it goes on from the phone when the connection goes.
  fromPhone = () => {
    const s = player.getState();
    const copy = phoneCopy(whose, edition.id);
    if (!copy || !stillLoaded() || !isStuck(s) || !sameTracks(copy.tracks, tracks)) return;
    const { sleep } = store;
    const until = sleepChapterEnd;
    keepNow();
    const going = open(whose, book, edition.id, copy, whose.downloads.cover(book), {
      startAtMs: s.positionMs,
      autoplay: s.playing || s.waiting,
      goesOn: true,
    });
    setSleep(sleep);
    sleepChapterEnd = until;
    return going;
  };
  return playing;
}

/** Puts an audiobook in the player, in place of what was there. */
function open(
  whose: Phone,
  book: PlayableBook,
  editionId: string,
  audio: AudioResponse,
  artworkUrl: string | undefined,
  opts: Omit<LoadOptions, 'rate'> & { startAtMs: number },
) {
  if (whose.closed) return Promise.resolve();
  const { startAtMs } = opts;
  loaded++;
  ({ tracks } = audio);
  playFor(whose);
  const next: NowPlayingBook = {
    bookId: book.id,
    editionId,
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
  const fromTheEnd = !opts.goesOn && !!audio.durationMs && startAtMs >= audio.durationMs - 1000;
  lastSavedMs = fromTheEnd ? 0 : startAtMs;
  lastMs = lastSavedMs;
  lastSavedAt = Date.now();
  fromPhone = null;
  const before = release;
  // (Streaming: `renew` gets new links.)
  release = opts.renew ? null : whose.downloads.hold(editionId);
  setSleep({ mode: 'off' });
  set({ book: next });
  const { chapter } = chapterAt(next.chapters, startAtMs);
  const loading = player.load(
    audio.tracks,
    {
      title: next.title,
      artist: chapter?.title ?? next.author,
      album: next.author,
      artworkUrl,
    },
    { ...opts, rate: savedRate },
  );
  before?.();
  return loading;
}

/** An audiobook from the phone starts at the phone's place. The server can have a later one. */
async function lookElsewhere(
  c: CarrelClient,
  whose: Phone,
  editionId: string,
  stillLoaded: () => boolean,
  known: Progress | null,
  startAtMs: number,
) {
  const there = await whose.lookUpPlace(c, editionId).catch(() => null);
  if (!there || !stillLoaded() || !store.book) return;
  if (!whose.isElsewhere(there, known ? Date.parse(known.updatedAt) : 0)) return;
  const ms = audioMsOf(there, { tracks, durationMs: store.book.durationMs })!;
  if (Math.abs(ms - startAtMs) < SAME_PLACE_MS) return;
  onElsewhere?.(there, () => {
    if (stillLoaded()) void player.seekTo(ms);
  });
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

/** The sign-in has ended, or the server has moved. What plays from the phone goes on. */
export function stopStreaming() {
  if (!release) void stopPlayback(false);
  // (Nor does what is still being asked for.)
  else asked++;
}

/** Stop playback. The place stays on the phone until the server has it. `sendIt`: now, and wait for that. */
export async function stopPlayback(sendIt = true) {
  asked++;
  loaded++;
  const sent = sendIt ? save(player.getState(), true, true) : null;
  if (!sendIt) keepNow();
  setSleep({ mode: 'off' });
  set({ book: null });
  player.unload();
  release?.();
  release = null;
  fromPhone = null;
  await sent;
}
