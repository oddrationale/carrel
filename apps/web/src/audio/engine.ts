import { useEffect, useState, useSyncExternalStore } from 'react';
import type { AudioTrack, BookDetail, Chapter } from '@carrel/shared';
import { api, qk, queryClient } from '../lib/api';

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
  rate: number;
  sleep: SleepTimer;
  error: string | null;
}

const LAST_KEY = 'carrel.audio.last';
const RATE_KEY = 'carrel.audio.rate';
const SAVE_EVERY_MS = 15_000;

function readRate(): number {
  const r = Number(localStorage.getItem(RATE_KEY));
  return r >= 0.5 && r <= 3 ? r : 1;
}

class AudioEngine {
  private el: HTMLAudioElement;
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
    rate: readRate(),
    sleep: { kind: 'off' },
    error: null,
  };
  private trackIndex = -1;
  private pendingSeekSec: number | null = null;
  private lastSavedAt = 0;
  private lastSavedMs = -1;
  private sleepTimer: number | undefined;
  private loadToken = 0;
  private lastPositionStateAt = 0;
  /** Playing, or will be as soon as there is something to play. */
  private wantsToPlay = false;
  /** The edition's tracks are still being fetched. */
  private fetching = false;

  constructor() {
    this.el = new Audio();
    this.el.preload = 'auto';
    const el = this.el;
    el.addEventListener('loadedmetadata', () => {
      if (this.pendingSeekSec != null) {
        try {
          el.currentTime = Math.min(
            this.pendingSeekSec,
            Math.max(0, (el.duration || Infinity) - 0.25),
          );
        } catch {
          /* ignore */
        }
        this.pendingSeekSec = null;
      }
      el.playbackRate = this.snap.rate;
    });
    el.addEventListener('timeupdate', () => this.onTime());
    el.addEventListener('play', () => this.set({ playing: true, error: null }));
    el.addEventListener('playing', () => this.set({ playing: true, loading: false }));
    el.addEventListener('pause', () => {
      if (el.ended || this.fetching) return;
      this.wantsToPlay = false;
      this.set({ playing: false });
      void this.save(true);
    });
    el.addEventListener('waiting', () => this.set({ loading: true }));
    el.addEventListener('canplay', () => this.set({ loading: false }));
    el.addEventListener('ended', () => this.onEnded());
    el.addEventListener('error', () => {
      if (!el.src) return;
      this.wantsToPlay = false;
      this.set({
        playing: false,
        loading: false,
        error: 'This part of the audiobook couldn’t be played.',
      });
    });
    window.addEventListener('pagehide', () => void this.save(true, true));
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') void this.save(true, true);
    });
    this.setupMediaSession();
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
    if (this.snap.editionId) await this.save(true);
    const token = ++this.loadToken;
    this.fetching = true;
    this.wantsToPlay = autoplay;
    this.el.pause();
    this.set({ loading: true, error: null, editionId, playing: false, tracks: [] });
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
    const edition = await api.edition(editionId);
    const [audio, book, progress] = await Promise.all([
      api.audio(editionId),
      opts.book ??
        (edition.bookId
          ? queryClient.fetchQuery({
              queryKey: qk.book(edition.bookId),
              queryFn: () => api.book(edition.bookId!),
            })
          : null),
      opts.startMs == null ? api.progress(editionId).catch(() => null) : Promise.resolve(null),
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
    let start = opts.startMs ?? progress?.locator.audioMs ?? 0;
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
    this.lastSavedMs = start;
    localStorage.setItem(LAST_KEY, editionId);
    // Play or Pause may have been pressed while it was fetched.
    this.loadAt(start, this.wantsToPlay);
    this.updateMediaMetadata();
    if (!this.wantsToPlay) this.set({ loading: false });
  }

  /** Stop and forget the current audiobook (hides the mini player). */
  close() {
    void this.save(true);
    this.loadToken++;
    this.fetching = false;
    this.wantsToPlay = false;
    this.el.pause();
    this.el.removeAttribute('src');
    this.el.load();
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
      sleep: { kind: 'off' },
    });
    if ('mediaSession' in navigator) navigator.mediaSession.metadata = null;
  }

  private trackAt(ms: number): number {
    const t = this.snap.tracks;
    for (let i = t.length - 1; i >= 0; i--) if (ms >= t[i].startMs) return i;
    return 0;
  }

  private loadAt(globalMs: number, autoplay: boolean) {
    const i = this.trackAt(globalMs);
    const t = this.snap.tracks[i];
    if (!t) return;
    const offset = Math.max(0, (globalMs - t.startMs) / 1000);
    if (i !== this.trackIndex) {
      this.trackIndex = i;
      this.pendingSeekSec = offset;
      this.el.src = t.url;
      this.el.defaultPlaybackRate = this.snap.rate;
      this.el.playbackRate = this.snap.rate;
      this.el.load();
    } else {
      try {
        this.el.currentTime = offset;
      } catch {
        this.pendingSeekSec = offset;
      }
    }
    this.set({ positionMs: globalMs });
    if (autoplay) void this.playEl();
  }

  private async playEl() {
    try {
      await this.el.play();
    } catch (err) {
      // Another load or a Pause got in first.
      if ((err as Error)?.name === 'AbortError') return;
      this.wantsToPlay = false;
      this.set({ playing: false, loading: false });
    }
  }

  // ------------------------------------------------------------------ transport
  play() {
    if (!this.snap.editionId) return;
    this.wantsToPlay = true;
    this.set({});
    if (this.fetching) return; // It starts once the tracks are here.
    if (!this.snap.tracks.length) {
      // They couldn't be fetched last time: try again.
      this.load(this.snap.editionId).catch(() =>
        this.set({ error: 'This audiobook couldn’t be loaded.' }),
      );
      return;
    }
    // The element ignores Play after an error: give it the file again.
    if (this.snap.error) this.trackIndex = -1;
    if (this.trackIndex < 0) this.loadAt(this.snap.positionMs, true);
    else void this.playEl();
  }
  pause() {
    this.wantsToPlay = false;
    this.el.pause();
    this.set({});
  }
  toggle() {
    if (this.snap.playing || this.snap.waiting) this.pause();
    else this.play();
  }
  seek(ms: number) {
    const clamped = Math.max(0, Math.min(this.snap.durationMs - 250, ms));
    this.loadAt(clamped, this.snap.playing || this.wantsToPlay);
    this.scheduleSave();
  }
  skip(deltaMs: number) {
    this.seek(this.currentMs() + deltaMs);
  }
  chapterIndexAt(ms = this.snap.positionMs): number {
    const c = this.snap.chapters;
    for (let i = c.length - 1; i >= 0; i--) if (ms >= c[i].startMs - 1) return i;
    return 0;
  }
  prevChapter() {
    const ms = this.currentMs();
    const i = this.chapterIndexAt(ms);
    const ch = this.snap.chapters[i];
    // Like most players: within 3 s of a chapter start, go to the previous chapter; else restart this one.
    if (ch && ms - ch.startMs > 3000) this.seek(ch.startMs);
    else this.seek(this.snap.chapters[Math.max(0, i - 1)]?.startMs ?? 0);
  }
  nextChapter() {
    const i = this.chapterIndexAt(this.currentMs());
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
    this.el.playbackRate = rate;
    this.el.defaultPlaybackRate = rate;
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
    this.sleepTimer = window.setTimeout(() => {
      this.pause();
      this.set({ sleep: { kind: 'off' } });
    }, kind * 60_000);
    this.set({ sleep: { kind: 'time', endsAt, minutes: kind } });
  }

  private currentMs(): number {
    const t = this.snap.tracks[this.trackIndex];
    if (!t) return this.snap.positionMs;
    const sec = this.pendingSeekSec ?? this.el.currentTime;
    return t.startMs + sec * 1000;
  }

  private onTime() {
    if (this.trackIndex < 0) return;
    const ms = this.currentMs();
    this.set({ positionMs: ms });
    const sl = this.snap.sleep;
    if (sl.kind === 'chapter' && ms >= sl.endMs - 300) {
      this.pause();
      this.set({ sleep: { kind: 'off' } });
    }
    if (this.snap.playing && Date.now() - this.lastSavedAt > SAVE_EVERY_MS) void this.save(false);
    this.updatePositionState(false);
  }

  private onEnded() {
    const next = this.snap.tracks[this.trackIndex + 1];
    if (next) {
      this.loadAt(next.startMs, true);
      return;
    }
    this.wantsToPlay = false;
    this.set({ playing: false, positionMs: this.snap.durationMs });
    void this.save(true);
  }

  // ------------------------------------------------------------------ progress
  private saveTimer: number | undefined;
  private scheduleSave() {
    window.clearTimeout(this.saveTimer);
    this.saveTimer = window.setTimeout(() => void this.save(true), 1200);
  }

  async save(refresh: boolean, unloading = false) {
    const { editionId, durationMs, chapters, book } = this.snap;
    if (!editionId || !durationMs || !this.snap.tracks.length) return;
    const ms = Math.round(this.currentMs());
    if (Math.abs(ms - this.lastSavedMs) < 1000) return;
    this.lastSavedMs = ms;
    this.lastSavedAt = Date.now();
    const ch = chapters[this.chapterIndexAt(ms)];
    const body = {
      locator: { editionId, audioMs: ms },
      fraction: Math.max(0, Math.min(1, ms / durationMs)),
      label: ch?.title ?? '',
      clientUpdatedAt: new Date().toISOString(),
      device: 'Web',
    };
    try {
      if (unloading) {
        await fetch(`/api/v1/progress/${encodeURIComponent(editionId)}`, {
          method: 'PUT',
          credentials: 'include',
          keepalive: true,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        });
        return;
      }
      await api.putProgress(editionId, body);
      if (refresh && book?.id) {
        void queryClient.invalidateQueries({ queryKey: qk.book(book.id) });
        void queryClient.invalidateQueries({ queryKey: qk.home });
      }
    } catch {
      /* offline: the next save will carry the place */
    }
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
    if (this.chapterIndexAt() !== this.lastChapterForMeta) this.updateMediaMetadata();
    navigator.mediaSession.playbackState = this.snap.playing ? 'playing' : 'paused';
    const d = this.snap.durationMs / 1000;
    if (!d) return;
    try {
      navigator.mediaSession.setPositionState({
        duration: d,
        position: Math.min(d, Math.max(0, this.snap.positionMs / 1000)),
        playbackRate: this.snap.rate,
      });
    } catch {
      /* ignore */
    }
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
