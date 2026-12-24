import { useEffect, useState, useSyncExternalStore } from 'react';
import { ApiError, API_LEVEL_HEADER } from '@carrel/client';
import type { AudioTrack, BookDetail, Chapter, Progress, PutProgressRequest } from '@carrel/shared';
import { api, qk, queryClient } from '../lib/api';
import { isIOS } from '../lib/ios';

export type SleepTimer =
  | { kind: 'off' }
  | { kind: 'time'; endsAt: number; minutes: number }
  | { kind: 'chapter'; endMs: number };

export interface AudioBook {
  id: string;
  title: string;
  authors: { id: string; name: string }[];
  coverUrl?: string;
  coverColor: string;
  coverInk?: string;
  coverAspect?: number;
}

export interface AudioSnapshot {
  editionId: string | null;
  book: AudioBook | null;
  tracks: AudioTrack[];
  chapters: Chapter[];
  durationMs: number;
  positionMs: number;
  playing: boolean;
  /** Waiting for data (buffering or loading the edition) */
  loading: boolean;
  /** Play was pressed, but there is no sound yet */
  waiting: boolean;
  reconnecting: boolean;
  rate: number;
  sleep: SleepTimer;
  error: string | null;
}

const LAST_KEY = 'carrel.audio.last';
const RATE_KEY = 'carrel.audio.rate';
const SAVE_EVERY_MS = 15_000;
const STALL_MS = 6_000;
const RETRY_FOR_MS = 5 * 60_000;
const RETRY_MAX_DELAY_MS = 30_000;
export const WAITING_FOR_CONNECTION = 'Waiting for a connection…';
const RETRY = 'Can’t reach your server. Press Play to try again.';
const UNPLAYABLE = 'This part of the audiobook couldn’t be played.';
const SIGN_IN = 'Sign in again to keep listening.';
/** iOS: get the next file ready when this much of the current one is left (in seconds of listening). */
const PREPARE_SEC = 60;
/** iOS, with the screen locked: start the next file this long before the current one ends. */
const OVERLAP_SEC = 0.4;

type PendingPlace = {
  body: PutProgressRequest;
  bookId?: string;
  refresh: boolean;
  compareAfter: number | null;
};

function readRate(): number {
  const r = Number(localStorage.getItem(RATE_KEY));
  return r >= 0.5 && r <= 3 ? r : 1;
}

/**
 * iOS: this is what the user is listening to, not a sound effect. It goes on with the screen locked and
 * the ringer off, and iOS doesn't let go of it between two files.
 */
function claimSound(yes: boolean) {
  const session = (navigator as Navigator & { audioSession?: { type: string } }).audioSession;
  const type = yes ? 'playback' : 'auto';
  if (isIOS && session && session.type !== type) session.type = type;
}

/**
 * All of Carrel's answers have this header. One without it is from something in between, such as a proxy while the
 * server restarts or the sign-in page of a Wi-Fi. That is no answer, so what was asked or sent has to wait.
 */
async function askCarrel(url: string, init: RequestInit): Promise<Response> {
  const res = await fetch(url, { credentials: 'include', ...init });
  if (!res.headers.has(API_LEVEL_HEADER))
    throw new ApiError(0, 'network_error', 'Your server didn’t answer.');
  return res;
}

class AudioEngine {
  private el: HTMLAudioElement;
  /**
   * iOS only: a second element that gets the book's next file ready. With the screen locked, iOS puts
   * the page to sleep as soon as nothing plays, so the next file has to start before this one is over.
   * The two swap roles at each file.
   */
  private spare: HTMLAudioElement | null = null;
  /** The track the spare element holds, not played yet. */
  private spareIndex = -1;
  /** iOS lets an element play by itself once it was loaded in a tap. */
  private unlocked = false;
  private listeners = new Set<() => void>();
  private snap: AudioSnapshot = {
    editionId: null,
    book: null,
    tracks: [],
    chapters: [],
    durationMs: 0,
    positionMs: 0,
    playing: false,
    loading: false,
    waiting: false,
    reconnecting: false,
    rate: readRate(),
    sleep: { kind: 'off' },
    error: null,
  };
  private trackIndex = -1;
  private pendingSeekSec: number | null = null;
  private lastSavedAt = 0;
  private lastSavedMs = -1;
  private placeChanged = false;
  private pendingPlaces = new Map<string, PendingPlace>();
  private saving = new Map<string, Promise<void>>();
  private placeSession = 0;
  /** When the place last changed: a save that comes late mustn't pass for a newer place. */
  private movedAt = Date.now();
  private sleepTimer: number | undefined;
  private loadToken = 0;
  private lastPositionStateAt = 0;
  /** Playing, or will be as soon as there is something to play. */
  private wantsToPlay = false;
  private allowNativeResume = false;
  private source = 0;
  private stallTimer: number | undefined;
  private retryTimer: number | undefined;
  private recovery: { until: number; delay: number; probe?: AbortController } | null = null;
  /** The place's time before a disconnected seek or reload can change it. */
  private interruptedAt: number | null = null;
  private reloadNeeded = false;
  /** The edition's tracks are still being fetched. */
  private fetching = false;

  constructor() {
    this.el = this.makeElement();
    if (isIOS) this.spare = this.makeElement();
    window.addEventListener('pagehide', () => void this.save(true, true));
    window.addEventListener('offline', () => {
      if (this.trackIndex >= 0) this.interruptedAt ??= this.movedAt;
    });
    window.addEventListener('online', () => this.checkConnection());
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') void this.save(true, true);
      else this.checkConnection();
    });
    this.setupMediaSession();
  }

  private makeElement(): HTMLAudioElement {
    const el = new Audio();
    el.preload = 'auto';
    // The spare element's events are nobody's business until it takes over.
    const on = (type: string, fn: () => void) =>
      el.addEventListener(type, () => {
        if (el === this.el) fn();
      });
    on('loadedmetadata', () => {
      this.applySeek();
      el.playbackRate = this.snap.rate;
    });
    on('seeked', () => this.onTime());
    on('timeupdate', () => this.onTime());
    on('play', () => {
      if (el.paused || this.fetching || this.recovery?.probe) return;
      // After a phone call iOS starts it again by itself.
      if (!this.wantsToPlay && !this.allowNativeResume) {
        el.pause();
        return;
      }
      this.wantsToPlay = true;
      this.set({ playing: true, error: null });
      this.updatePositionState(true);
    });
    on('playing', () => {
      if (el.paused || !this.wantsToPlay || this.recovery?.probe) return;
      this.set({ playing: true, loading: false });
      this.watchForStall();
      // iOS forgets handlers that were set before anything played.
      if (isIOS) this.setupMediaSession();
      this.updatePositionState(true);
    });
    on('pause', () => {
      if (
        !el.paused ||
        el.ended ||
        el.error ||
        this.fetching ||
        this.recovery ||
        this.reloadNeeded ||
        (this.wantsToPlay && navigator.onLine === false)
      )
        return;
      this.wantsToPlay = false;
      this.clearStall();
      this.set({ playing: false, loading: false });
      this.updatePositionState(true);
      void this.save(true);
    });
    on('waiting', () => {
      if (!this.wantsToPlay) return;
      this.set({ loading: true });
      this.watchForStall();
    });
    on('stalled', () => {
      if (el.readyState < 3) this.watchForStall();
    });
    on('canplay', () => {
      if (!this.recovery) this.set({ loading: false });
    });
    on('ended', () => this.onEnded());
    on('error', () => {
      if (!el.error || this.trackIndex < 0 || this.fetching) return;
      // A failed initial request can also be reported as “source not supported”.
      if (el.error.code === 2 || el.error.code === 4) this.connectionLost();
      else this.stopWithError(UNPLAYABLE);
    });
    return el;
  }

  private applySeek() {
    if (this.pendingSeekSec == null) return;
    try {
      this.el.currentTime = this.seekTime();
      if (!this.el.seeking && this.el.currentTime === this.seekTime()) this.pendingSeekSec = null;
    } catch {
      // The requested place stays authoritative until the element reaches it.
    }
  }

  private seekTime() {
    return Math.min(this.pendingSeekSec!, Math.max(0, (this.el.duration || Infinity) - 0.25));
  }

  /**
   * iOS: call it in the tap that starts the sound. Fetching the book comes between that tap and `play()`,
   * and later files start without any tap; loading an element in a tap allows both.
   */
  private unlock() {
    if (!this.spare || this.unlocked) return;
    const inTap = navigator.userActivation?.isActive ?? true;
    if (!inTap) return;
    this.unlocked = true;
    // (One that has a file gets its permission from the `play()` that follows.)
    if (!this.el.src) this.el.load();
    if (!this.spare.src) this.spare.load();
  }

  /** The element's last file may still be sounding out after a hand-over. */
  private quietSpare() {
    if (this.spare && !this.spare.paused) this.spare.pause();
  }

  // ------------------------------------------------------------------ store
  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };
  getSnapshot = () => this.snap;
  private set(patch: Partial<AudioSnapshot>) {
    this.snap = { ...this.snap, ...patch };
    this.snap.waiting = this.wantsToPlay && (this.snap.loading || !this.snap.playing);
    this.listeners.forEach((l) => l());
  }

  /** The underlying element (tests and devtools). */
  get element() {
    return this.el;
  }

  // ------------------------------------------------------------------ loading
  /** Restore the last audiobook after a reload, paused at its saved place. */
  async restore() {
    const last = localStorage.getItem(LAST_KEY);
    if (!last || this.snap.editionId) return;
    try {
      await this.load(last, { autoplay: false });
    } catch {
      localStorage.removeItem(LAST_KEY);
    }
  }

  async load(
    editionId: string,
    opts: { startMs?: number; autoplay?: boolean; book?: BookDetail } = {},
  ) {
    const autoplay = opts.autoplay ?? true;
    if (this.snap.editionId === editionId && this.snap.tracks.length) {
      if (opts.startMs != null) this.seek(opts.startMs);
      if (autoplay) this.play();
      return;
    }
    if (this.snap.editionId) void this.save(true);
    this.cancelRecovery();
    this.interruptedAt = null;
    this.reloadNeeded = false;
    this.unsupportedOnce = false;
    const token = ++this.loadToken;
    this.fetching = true;
    this.wantsToPlay = autoplay;
    this.allowNativeResume = autoplay;
    this.el.pause();
    this.quietSpare();
    this.spareIndex = -1;
    if (isIOS) {
      this.el.removeAttribute('src');
      if (autoplay) this.unlock();
    }
    this.set({
      loading: true,
      reconnecting: false,
      error: null,
      editionId,
      playing: false,
      tracks: [],
    });
    this.trackIndex = -1;
    try {
      await this.fetchAndStart(editionId, opts, token);
    } catch (e) {
      if (token === this.loadToken) {
        this.fetching = false;
        this.wantsToPlay = false;
        this.set({ loading: false });
      }
      throw e;
    }
  }

  private async fetchAndStart(
    editionId: string,
    opts: { startMs?: number; book?: BookDetail },
    token: number,
  ) {
    const knownBook = opts.book;
    const knownEdition = knownBook?.editions.find((e) => e.id === editionId);
    const loadEdition =
      knownBook && knownEdition
        ? Promise.resolve({ ...knownEdition, bookId: knownBook.id })
        : api.edition(editionId);
    const [edition, audio, book, progress] = await Promise.all([
      loadEdition,
      api.audio(editionId),
      knownBook ??
        loadEdition.then(({ bookId }) =>
          bookId
            ? queryClient.fetchQuery({ queryKey: qk.book(bookId), queryFn: () => api.book(bookId) })
            : null,
        ),
      opts.startMs == null ? api.progress(editionId) : Promise.resolve(null),
    ]);
    if (token !== this.loadToken) return;
    this.fetching = false;
    const tracks = [...audio.tracks].sort((a, b) => a.startMs - b.startMs);
    const chapters =
      audio.chapters.length > 0
        ? audio.chapters
        : tracks.map((t, i) => ({
            index: i,
            title: t.title || `Part ${i + 1}`,
            startMs: t.startMs,
            endMs: t.startMs + t.durationMs,
          }));
    const durationMs =
      audio.durationMs || tracks.reduce((s, t) => Math.max(s, t.startMs + t.durationMs), 0);
    const pending = this.pendingPlaces.get(editionId)?.body;
    const saved = progress?.locator.audioMs ?? 0;
    const local = pending && (!progress || pending.clientUpdatedAt > progress.updatedAt);
    let start = opts.startMs ?? (local ? pending.locator.audioMs! : saved);
    if (start >= durationMs - 1000) start = 0;
    this.trackIndex = -1;
    this.set({
      editionId,
      book: book
        ? {
            id: book.id,
            title: book.title,
            authors: book.authors,
            coverUrl: book.coverUrl,
            coverColor: book.coverColor,
            coverInk: book.coverInk,
            coverAspect: book.coverAspect,
          }
        : { id: edition.bookId ?? '', title: edition.title, authors: [], coverColor: '#1f3a4d' },
      tracks,
      chapters,
      durationMs,
      positionMs: start,
      sleep: { kind: 'off' },
    });
    this.movedAt = Date.parse(progress?.updatedAt ?? '') || Date.now();
    this.lastSavedMs = saved;
    this.lastSavedAt = Date.now();
    this.placeChanged = false;
    localStorage.setItem(LAST_KEY, editionId);
    // Play or Pause may have been pressed while it was fetched.
    this.loadAt(start, this.wantsToPlay, { moved: opts.startMs != null });
    this.updateMediaMetadata();
    if (!this.wantsToPlay) this.set({ loading: false });
  }

  /** Stop and forget the current audiobook (hides the mini player). */
  close(save = true) {
    if (save) void this.save(true);
    else {
      this.placeSession++;
      this.pendingPlaces.clear();
      this.saving.clear();
      window.clearTimeout(this.placeRetryTimer);
      this.placeRetryTimer = undefined;
    }
    this.cancelRecovery();
    window.clearTimeout(this.saveTimer);
    this.interruptedAt = null;
    this.reloadNeeded = false;
    this.loadToken++;
    this.fetching = false;
    this.wantsToPlay = false;
    this.allowNativeResume = false;
    for (const el of [this.el, this.spare]) {
      if (!el) continue;
      el.pause();
      el.removeAttribute('src');
      el.load();
    }
    this.spareIndex = -1;
    claimSound(false);
    this.trackIndex = -1;
    localStorage.removeItem(LAST_KEY);
    window.clearTimeout(this.sleepTimer);
    this.set({
      editionId: null,
      book: null,
      tracks: [],
      chapters: [],
      durationMs: 0,
      positionMs: 0,
      playing: false,
      loading: false,
      reconnecting: false,
      error: null,
      sleep: { kind: 'off' },
    });
    if ('mediaSession' in navigator) {
      navigator.mediaSession.metadata = null;
      navigator.mediaSession.playbackState = 'none';
    }
  }

  private trackAt(ms: number): number {
    const t = this.snap.tracks;
    for (let i = t.length - 1; i >= 0; i--) if (ms >= t[i].startMs) return i;
    return 0;
  }

  private loadAt(
    globalMs: number,
    autoplay: boolean,
    { reload = false, moved = true }: { reload?: boolean; moved?: boolean } = {},
  ) {
    const i = this.trackAt(globalMs);
    const t = this.snap.tracks[i];
    if (!t) return;
    const offset = Math.max(0, (globalMs - t.startMs) / 1000);
    this.quietSpare();
    if (moved) this.markPlace();
    this.pendingSeekSec = offset;
    this.set({ positionMs: globalMs });
    if (reload || i !== this.trackIndex) {
      this.source++;
      this.trackIndex = i;
      this.el.src = t.url;
      this.el.defaultPlaybackRate = this.snap.rate;
      this.el.playbackRate = this.snap.rate;
      this.el.load();
    } else this.applySeek();
    if (autoplay) void this.playEl();
  }

  /**
   * iOS: the next file, ready in the spare element. Called a few times a second while it plays;
   * `timeupdate` is the one clock that keeps going with the screen locked.
   */
  private prepareNext() {
    const spare = this.spare;
    const i = this.trackIndex + 1;
    const next = this.snap.tracks[i];
    if (!spare || !next || this.spareIndex === i || !this.snap.playing) return;
    if (!spare.paused || this.leftInTrackSec() > PREPARE_SEC) return;
    this.spareIndex = i;
    spare.src = next.url;
    spare.defaultPlaybackRate = this.snap.rate;
    spare.playbackRate = this.snap.rate;
    spare.load();
  }

  private spareReady(): boolean {
    return !!this.spare && this.spareIndex === this.trackIndex + 1 && !this.spare.error;
  }

  /** Go on with the next file in the spare element. The old one plays its last moment out. */
  private handOver() {
    const next = this.spare!;
    const old = this.el;
    const source = ++this.source;
    this.el = next;
    this.spare = old;
    this.trackIndex = this.spareIndex;
    this.spareIndex = -1;
    this.pendingSeekSec = null;
    next.playbackRate = this.snap.rate;
    const startMs = this.snap.tracks[this.trackIndex].startMs;
    this.markPlace();
    this.set({ positionMs: startMs });
    next.play().catch((err: Error) => {
      if (
        err?.name === 'AbortError' ||
        source !== this.source ||
        !this.wantsToPlay ||
        this.recovery
      )
        return;
      // It may not start by itself. The element that was playing may.
      this.el = old;
      this.spare = next;
      this.trackIndex = -1;
      this.loadAt(startMs, true, { moved: false });
    });
  }

  /** Seconds of listening left in the current file, at the current speed. */
  private leftInTrackSec(): number {
    const { duration, currentTime } = this.el;
    const len = Number.isFinite(duration)
      ? duration
      : (this.snap.tracks[this.trackIndex]?.durationMs ?? Infinity) / 1000;
    return (len - currentTime) / this.snap.rate;
  }

  /** The sleep timer ends with this file, so the next one mustn't start. */
  private sleepsAtTrackEnd(): boolean {
    const sl = this.snap.sleep;
    const next = this.snap.tracks[this.trackIndex + 1];
    return sl.kind === 'chapter' && !!next && Math.abs(sl.endMs - next.startMs) < 1000;
  }

  private async playEl() {
    const source = this.source;
    claimSound(true);
    this.watchForStall();
    try {
      await this.el.play();
    } catch (err) {
      if (source !== this.source || !this.wantsToPlay || this.fetching || this.recovery?.probe)
        return;
      switch ((err as Error)?.name) {
        case 'AbortError':
          break;
        case 'NotAllowedError':
          this.stopWithError('Press Play to continue.');
          break;
        case 'NotSupportedError':
          this.connectionLost();
          break;
        default:
          this.stopWithError(UNPLAYABLE);
      }
    }
  }

  private clearStall() {
    window.clearTimeout(this.stallTimer);
    this.stallTimer = undefined;
  }

  private watchForStall() {
    if (!this.wantsToPlay || this.stallTimer !== undefined || this.recovery?.probe) return;
    this.stallTimer = window.setTimeout(() => {
      this.clearStall();
      this.connectionLost();
    }, STALL_MS);
  }

  private cancelRecovery() {
    this.clearStall();
    window.clearTimeout(this.retryTimer);
    this.recovery?.probe?.abort();
    this.recovery = null;
  }

  private stopWithError(error: string) {
    this.reloadNeeded = true;
    if (error === SIGN_IN) {
      this.placeChanged = false;
      if (this.snap.editionId) this.pendingPlaces.delete(this.snap.editionId);
    }
    this.pause();
    this.set({ error });
  }

  private connectionLost() {
    if ((this.reloadNeeded && this.recovery) || this.trackIndex < 0) return;
    this.clearStall();
    this.reloadNeeded = true;
    this.interruptedAt ??= this.movedAt;
    const pending = this.snap.editionId && this.pendingPlaces.get(this.snap.editionId);
    if (pending) pending.compareAfter ??= this.interruptedAt;
    this.el.pause();
    this.quietSpare();
    this.spareIndex = -1;
    if (!this.wantsToPlay) {
      this.set({ playing: false, loading: false });
      return;
    }
    this.recovery ??= { until: Date.now() + RETRY_FOR_MS, delay: 1000 };
    this.set({ reconnecting: true, playing: false, loading: true, error: null });
    this.updatePositionState(true);
    this.capturePlace(true);
    this.scheduleRetry();
  }

  private scheduleRetry() {
    const r = this.recovery;
    if (!r) return;
    window.clearTimeout(this.retryTimer);
    const left = r.until - Date.now();
    if (left <= 0) return this.stopWithError(RETRY);
    this.retryTimer = window.setTimeout(
      () => void this.retryAudio(),
      Math.min(left, navigator.onLine === false ? left : r.delay),
    );
    r.delay = Math.min(RETRY_MAX_DELAY_MS, r.delay * 2);
  }

  private checkConnection() {
    if (this.sleepExpired()) this.pauseForSleep();
    if (this.recovery && this.reloadNeeded) {
      window.clearTimeout(this.retryTimer);
      void this.retryAudio();
    } else {
      void this.save(true);
    }
  }

  private async retryAudio() {
    const r = this.recovery;
    const editionId = this.snap.editionId;
    const track = this.snap.tracks[this.trackIndex];
    if (!r || r.probe || !this.wantsToPlay || !editionId || !track) return;
    if (this.sleepExpired()) return this.pauseForSleep();
    if (Date.now() >= r.until) return this.stopWithError(RETRY);
    if (navigator.onLine === false) return this.scheduleRetry();
    const probe = new AbortController();
    r.probe = probe;
    const timeout = window.setTimeout(
      () => probe.abort(),
      Math.min(STALL_MS, r.until - Date.now()),
    );
    try {
      // MediaError has no HTTP status. HEAD checks the same file and cookie without downloading it.
      const response = await askCarrel(track.url, {
        method: 'HEAD',
        cache: 'no-store',
        signal: probe.signal,
      });
      if (r !== this.recovery) return;
      if (response.status === 401) return this.stopWithError(SIGN_IN);
      if (!response.ok) {
        if (response.status >= 500 || response.status === 429) return;
        return this.stopWithError(UNPLAYABLE);
      }
      // A readable file can still be in a format the browser doesn't support.
      if (this.el.error?.code === 4 && this.unsupportedOnce) return this.stopWithError(UNPLAYABLE);
      if (this.el.error?.code === 4) this.unsupportedOnce = true;
      const progress = await this.readPlace(editionId, probe.signal);
      if (r !== this.recovery) return;
      if (this.takenOver(progress, this.interruptedAt)) return;
      if (this.sleepExpired()) return this.pauseForSleep();
      this.capturePlace(true);
      // Send the interrupted place with its original time. A writer that won the race is returned.
      await this.sendPlace(editionId, probe.signal, { progress });
      if (r !== this.recovery || probe.signal.aborted) return;
      if (this.sleepExpired()) return this.pauseForSleep();
      // A seek may have changed the track while the probe was running.
      if (track !== this.snap.tracks[this.trackIndex]) return;
      r.probe = undefined;
      this.reloadNeeded = false;
      this.loadAt(this.snap.positionMs, true, { reload: true, moved: false });
    } catch (err) {
      if (r !== this.recovery) return;
      if ((err as { status?: number }).status === 401) this.stopWithError(SIGN_IN);
      else if ((err as { status?: number }).status === 404) this.stopWithError(UNPLAYABLE);
    } finally {
      window.clearTimeout(timeout);
      if (r === this.recovery && r.probe === probe) {
        r.probe = undefined;
        this.scheduleRetry();
      }
    }
  }

  private unsupportedOnce = false;

  // ------------------------------------------------------------------ transport
  play() {
    if (!this.snap.editionId) return;
    this.wantsToPlay = true;
    this.allowNativeResume = true;
    this.unlock();
    this.set({});
    if (this.fetching) return; // It starts once the tracks are here.
    if (!this.snap.tracks.length) {
      // They couldn't be fetched last time: try again.
      this.load(this.snap.editionId).catch(() =>
        this.set({ error: 'This audiobook couldn’t be loaded.' }),
      );
      return;
    }
    // Do this within the tap so Safari can grant playback permission.
    if (this.reloadNeeded || this.snap.error) {
      this.cancelRecovery();
      this.unsupportedOnce = false;
      this.reloadNeeded = false;
      this.set({ reconnecting: false, loading: true, error: null });
      this.loadAt(this.snap.positionMs, true, { reload: true, moved: false });
    } else if (this.el.ended) {
      this.loadAt(0, true);
    } else void this.playEl();
  }
  pause() {
    this.wantsToPlay = false;
    this.allowNativeResume = false;
    this.reloadNeeded ||= this.snap.reconnecting;
    this.cancelRecovery();
    this.el.pause();
    this.quietSpare();
    this.set({ playing: false, loading: false, reconnecting: false });
    this.updatePositionState(true);
    void this.save(true);
  }
  toggle() {
    if (this.snap.playing || this.snap.waiting) this.pause();
    else this.play();
  }
  seek(ms: number) {
    const clamped = Math.max(0, Math.min(this.snap.durationMs - 250, ms));
    if (this.reloadNeeded) {
      this.markPlace();
      this.trackIndex = this.trackAt(clamped);
      this.pendingSeekSec = null;
      this.set({ positionMs: clamped });
    } else {
      this.loadAt(clamped, this.wantsToPlay);
    }
    this.updatePositionState(true);
    this.scheduleSave();
  }
  skip(deltaMs: number) {
    this.seek(this.snap.positionMs + deltaMs);
  }
  chapterIndexAt(ms = this.snap.positionMs): number {
    const c = this.snap.chapters;
    for (let i = c.length - 1; i >= 0; i--) if (ms >= c[i].startMs - 1) return i;
    return 0;
  }
  prevChapter() {
    const ms = this.snap.positionMs;
    const i = this.chapterIndexAt(ms);
    const ch = this.snap.chapters[i];
    // Like most players: within 3 s of a chapter start, go to the previous chapter; else restart this one.
    if (ch && ms - ch.startMs > 3000) this.seek(ch.startMs);
    else this.seek(this.snap.chapters[Math.max(0, i - 1)]?.startMs ?? 0);
  }
  nextChapter() {
    const i = this.chapterIndexAt(this.snap.positionMs);
    const next = this.snap.chapters[i + 1];
    if (next) this.seek(next.startMs);
  }
  goToChapter(index: number) {
    const ch = this.snap.chapters[index];
    if (ch) {
      this.seek(ch.startMs);
      if (!this.snap.playing) this.play();
    }
  }
  setRate(rate: number) {
    for (const el of [this.el, this.spare]) {
      if (!el) continue;
      el.playbackRate = rate;
      el.defaultPlaybackRate = rate;
    }
    localStorage.setItem(RATE_KEY, String(rate));
    this.set({ rate });
    this.updatePositionState(true);
  }
  setSleep(kind: 'off' | 'chapter' | number) {
    window.clearTimeout(this.sleepTimer);
    if (kind === 'off') return this.set({ sleep: { kind: 'off' } });
    if (kind === 'chapter') {
      const ch = this.snap.chapters[this.chapterIndexAt()];
      return this.set({ sleep: { kind: 'chapter', endMs: ch ? ch.endMs : this.snap.durationMs } });
    }
    const endsAt = Date.now() + kind * 60_000;
    this.sleepTimer = window.setTimeout(() => this.pauseForSleep(), kind * 60_000);
    this.set({ sleep: { kind: 'time', endsAt, minutes: kind } });
  }

  private markPlace() {
    this.movedAt = Date.now();
    this.placeChanged = true;
  }

  private sleepExpired() {
    const sl = this.snap.sleep;
    return sl.kind === 'time'
      ? Date.now() >= sl.endsAt
      : sl.kind === 'chapter' && this.snap.positionMs >= sl.endMs - 300;
  }

  private pauseForSleep() {
    this.pause();
    this.setSleep('off');
  }

  private onTime() {
    const track = this.snap.tracks[this.trackIndex];
    if (!track || this.fetching || this.reloadNeeded || this.el.error || this.el.seeking) return;
    if (this.pendingSeekSec != null) {
      if (Math.abs(this.el.currentTime - this.seekTime()) > 0.5) return;
      this.pendingSeekSec = null;
    }
    const ms = track.startMs + this.el.currentTime * 1000;
    const moved = ms - this.snap.positionMs;
    if (Math.abs(moved) >= 1) this.markPlace();
    if (moved > 0 && this.wantsToPlay && !this.el.paused) {
      this.cancelRecovery();
      this.interruptedAt = null;
      this.unsupportedOnce = false;
      // WebKit doesn't always say that the wait is over; the clock does.
      this.set({ positionMs: ms, loading: false, reconnecting: false });
    } else {
      this.set({ positionMs: ms });
    }
    if (this.sleepExpired()) this.pauseForSleep();
    if (this.snap.playing && Date.now() - this.lastSavedAt > SAVE_EVERY_MS) void this.save(false);
    this.updatePositionState(false);
    // (A pause, by the sleep timer just above for example, shows in `snap.playing` only a moment later.)
    if (!this.wantsToPlay || this.el.paused) return;
    this.prepareNext();
    if (
      document.hidden &&
      this.snap.playing &&
      this.spareReady() &&
      this.leftInTrackSec() <= OVERLAP_SEC &&
      !this.sleepsAtTrackEnd()
    )
      this.handOver();
  }

  private onEnded() {
    if (this.reloadNeeded || this.el.error || !this.el.ended || this.trackIndex < 0) return;
    this.cancelRecovery();
    const next = this.snap.tracks[this.trackIndex + 1];
    if (this.sleepExpired()) this.pauseForSleep();
    if (next && this.wantsToPlay && this.spareReady()) {
      this.handOver();
      return;
    }
    if (next) {
      if (this.wantsToPlay) this.loadAt(next.startMs, true);
      return;
    }
    this.wantsToPlay = false;
    this.allowNativeResume = false;
    this.markPlace();
    this.set({
      playing: false,
      loading: false,
      reconnecting: false,
      positionMs: this.snap.durationMs,
    });
    this.updatePositionState(true);
    void this.save(true);
  }

  // ------------------------------------------------------------------ progress
  private saveTimer: number | undefined;
  private placeRetryTimer: number | undefined;
  private scheduleSave() {
    window.clearTimeout(this.saveTimer);
    this.saveTimer = window.setTimeout(() => void this.save(true), 1200);
  }

  private capturePlace(refresh: boolean) {
    const { editionId, durationMs, chapters, book } = this.snap;
    if (!editionId || !durationMs || !this.snap.tracks.length || !this.placeChanged) return;
    const ms = Math.round(this.snap.positionMs);
    if (!refresh && Math.abs(ms - this.lastSavedMs) < 1000) return;
    this.placeChanged = false;
    this.lastSavedMs = ms;
    this.lastSavedAt = Date.now();
    const ch = chapters[this.chapterIndexAt(ms)];
    const body: PutProgressRequest = {
      locator: { editionId, audioMs: ms },
      fraction: Math.max(0, Math.min(1, ms / durationMs)),
      label: ch?.title ?? '',
      clientUpdatedAt: new Date(this.movedAt).toISOString(),
      device: 'Web',
    };
    this.pendingPlaces.set(editionId, {
      body,
      bookId: book?.id,
      refresh,
      compareAfter: this.interruptedAt,
    });
  }

  async save(refresh: boolean, unloading = false) {
    this.capturePlace(refresh);
    if (navigator.onLine === false) return;
    await Promise.all(
      [...this.pendingPlaces.keys()].map(async (id) => {
        if (unloading) return this.sendKeepalivePlace(id).catch(() => this.retryPlaces());
        if (id === this.snap.editionId && this.recovery) return;
        await this.sendPlace(id).catch(() => this.retryPlaces());
      }),
    );
  }

  private retryPlaces() {
    if (this.placeRetryTimer !== undefined || !this.pendingPlaces.size) return;
    this.placeRetryTimer = window.setTimeout(() => {
      this.placeRetryTimer = undefined;
      void this.save(true);
    }, RETRY_MAX_DELAY_MS);
  }

  private placeUrl(editionId: string) {
    return `/api/v1/progress/${encodeURIComponent(editionId)}`;
  }

  private async readPlace(editionId: string, signal: AbortSignal): Promise<Progress | null> {
    const res = await askCarrel(this.placeUrl(editionId), {
      cache: 'no-store',
      signal,
    });
    if (!res.ok) throw new ApiError(res.status, 'progress', 'Reading place unavailable.');
    return res.json();
  }

  private takenOver(progress: Progress | null, after: number | null) {
    if (!progress || after === null || Date.parse(progress.updatedAt) <= after) return false;
    const editionId = progress.editionId;
    this.pendingPlaces.delete(editionId);
    if (editionId === this.snap.editionId) {
      this.placeChanged = false;
      this.interruptedAt = null;
      this.stopWithError('Listening continued on another device.');
      const ms = progress.locator.audioMs ?? Math.round(progress.fraction * this.snap.durationMs);
      this.movedAt = Date.parse(progress.updatedAt);
      this.lastSavedMs = ms;
      this.trackIndex = this.trackAt(ms);
      this.set({ positionMs: ms });
      this.updatePositionState(true);
    }
    return true;
  }

  private async sendPlace(
    editionId: string,
    signal?: AbortSignal,
    checked?: { progress: Progress | null },
  ) {
    const session = this.placeSession;
    let inFlight: Promise<void> | undefined;
    while ((inFlight = this.saving.get(editionId))) {
      await inFlight.catch(() => {});
      signal?.throwIfAborted();
      if (session !== this.placeSession) return;
    }
    const pending = this.pendingPlaces.get(editionId);
    if (!pending) return;
    const send = async () => {
      const { bookId, refresh, compareAfter } = pending;
      try {
        const timeout = signal ?? AbortSignal.timeout(STALL_MS);
        if (compareAfter !== null) {
          const remote = checked ? checked.progress : await this.readPlace(editionId, timeout);
          if (this.pendingPlaces.get(editionId) !== pending) return;
          if (this.takenOver(remote, compareAfter)) return;
        }
        await this.writePlace(editionId, pending, document.hidden, timeout);
        if (session === this.placeSession && refresh && bookId) {
          void queryClient.invalidateQueries({ queryKey: qk.book(bookId) });
          void queryClient.invalidateQueries({ queryKey: qk.home });
        }
      } catch (err) {
        if (
          err instanceof ApiError &&
          err.status >= 400 &&
          err.status < 500 &&
          err.status !== 429
        ) {
          if (this.pendingPlaces.get(editionId) === pending) this.pendingPlaces.delete(editionId);
          if (
            err.status === 401 &&
            session === this.placeSession &&
            this.snap.editionId === editionId
          )
            this.stopWithError(SIGN_IN);
        }
        throw err;
      }
    };
    const job = send();
    this.saving.set(editionId, job);
    try {
      await job;
    } finally {
      if (this.saving.get(editionId) === job) this.saving.delete(editionId);
      if (this.pendingPlaces.get(editionId) && this.pendingPlaces.get(editionId) !== pending)
        this.retryPlaces();
    }
  }

  private async sendKeepalivePlace(editionId: string) {
    const pending = this.pendingPlaces.get(editionId);
    if (!pending) return;
    // Dispatch before pagehide returns, even if a foreground write is still pending.
    // Preserve a place another device saved during the outage without waiting for a GET here.
    await this.writePlace(editionId, pending, true);
  }

  private async writePlace(
    editionId: string,
    pending: PendingPlace,
    keepalive: boolean,
    signal?: AbortSignal,
  ) {
    const session = this.placeSession;
    const { body, compareAfter } = pending;
    const at = Date.parse(body.clientUpdatedAt);
    const writtenAt = !signal && compareAfter !== null ? Math.min(compareAfter, at) : at;
    const res = await askCarrel(this.placeUrl(editionId), {
      method: 'PUT',
      keepalive,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...body, clientUpdatedAt: new Date(writtenAt).toISOString() }),
      signal,
    });
    if (!res.ok) throw new ApiError(res.status, 'progress', 'Reading place unavailable.');
    const result: Progress | null = await res.json();
    if (session !== this.placeSession) return;
    const latest = this.pendingPlaces.get(editionId);
    if (!latest) return;
    if (latest === pending) this.pendingPlaces.delete(editionId);
    if (compareAfter === null || !result || this.takenOver(result, writtenAt)) return;
    if (latest.compareAfter !== null)
      latest.compareAfter = Math.max(writtenAt, latest.compareAfter);
    if (this.snap.editionId === editionId && this.interruptedAt !== null)
      this.interruptedAt = Math.max(writtenAt, this.interruptedAt);
  }

  // ------------------------------------------------------------------ media session
  private setupMediaSession() {
    if (!('mediaSession' in navigator)) return;
    const ms = navigator.mediaSession;
    const on = (a: MediaSessionAction, fn: MediaSessionActionHandler) => {
      try {
        ms.setActionHandler(a, fn);
      } catch {
        /* unsupported action */
      }
    };
    on('play', () => this.play());
    on('pause', () => this.pause());
    on('stop', () => this.pause());
    on('seekbackward', (d) => this.skip(-(d.seekOffset ?? 30) * 1000));
    on('seekforward', (d) => this.skip((d.seekOffset ?? 30) * 1000));
    on('previoustrack', () => this.prevChapter());
    on('nexttrack', () => this.nextChapter());
    on('seekto', (d) => {
      if (d.seekTime != null) this.seek(d.seekTime * 1000);
    });
  }

  private lastChapterForMeta = -1;
  private updateMediaMetadata() {
    if (!('mediaSession' in navigator) || !this.snap.book) return;
    const b = this.snap.book;
    const ch = this.snap.chapters[this.chapterIndexAt()];
    this.lastChapterForMeta = this.chapterIndexAt();
    const artwork = b.coverUrl
      ? [
          {
            src: new URL(
              b.coverUrl + (b.coverUrl.includes('?') ? '&' : '?') + 'size=sm',
              location.href,
            ).href,
            sizes: '320x480',
            type: 'image/jpeg',
          },
          { src: new URL(b.coverUrl, location.href).href, sizes: '1200x1800', type: 'image/jpeg' },
        ]
      : [
          {
            src: new URL('/icon-512.png', location.href).href,
            sizes: '512x512',
            type: 'image/png',
          },
        ];
    navigator.mediaSession.metadata = new MediaMetadata({
      title: ch?.title ?? b.title,
      artist: b.authors.map((a) => a.name).join(', '),
      album: b.title,
      artwork,
    });
  }

  private updatePositionState(force: boolean) {
    if (!('mediaSession' in navigator)) return;
    const now = Date.now();
    if (!force && now - this.lastPositionStateAt < 1000) return;
    this.lastPositionStateAt = now;
    if (!this.snap.book || !this.snap.tracks.length) return;
    if (this.chapterIndexAt() !== this.lastChapterForMeta) this.updateMediaMetadata();
    const d = this.snap.durationMs / 1000;
    try {
      navigator.mediaSession.setPositionState({
        duration: d,
        position: Math.min(d, Math.max(0, this.snap.positionMs / 1000)),
        playbackRate: this.snap.rate,
      });
    } catch {
      /* ignore */
    }
    // After the position: iOS works the state out again from that.
    navigator.mediaSession.playbackState = this.snap.playing ? 'playing' : 'paused';
  }
}

export const audio = new AudioEngine();
(window as unknown as { __carrelAudio: AudioEngine }).__carrelAudio = audio;

export function useAudio(): AudioSnapshot {
  return useSyncExternalStore(audio.subscribe, audio.getSnapshot);
}

/**
 * What a play button shows. `on`: playing or about to, so a press pauses. `loading`: Play was pressed
 * and the sound is taking its time (a skip that is over in a moment doesn't count).
 */
export function usePlayButton(): { on: boolean; loading: boolean } {
  const { playing, waiting } = useAudio();
  const [late, setLate] = useState(false);
  useEffect(() => {
    if (!waiting) return;
    const t = window.setTimeout(() => setLate(true), 300);
    return () => {
      window.clearTimeout(t);
      setLate(false);
    };
  }, [waiting]);
  return { on: playing || waiting, loading: waiting && late };
}

/** Derived numbers for the current chapter. */
export function chapterInfo(s: AudioSnapshot) {
  const i = audio.chapterIndexAt(s.positionMs);
  const ch = s.chapters[i];
  const chLen = ch ? ch.endMs - ch.startMs : 0;
  const intoCh = ch ? s.positionMs - ch.startMs : 0;
  return {
    index: i,
    chapter: ch,
    count: s.chapters.length,
    leftInChapterMs: ch ? Math.max(0, ch.endMs - s.positionMs) / s.rate : 0,
    leftInBookMs: Math.max(0, s.durationMs - s.positionMs) / s.rate,
    chapterFraction: chLen ? intoCh / chLen : 0,
  };
}
