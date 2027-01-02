import { ApiError, API_LEVEL_HEADER } from '@carrel/client';
import {
  createAudioPlaylist,
  setAudioModeAsync,
  type AudioPlaylist,
  type AudioPlaylistStatus,
} from 'expo-audio';
import { fetchWithTimeout } from '../lib/url';
import {
  IDLE_STATE,
  type CarrelPlayer,
  type LoadOptions,
  type NowPlaying,
  type PlayerEvent,
  type PlayerState,
  type PlayerTrack,
} from './types';

/** Farther than that from one status to the next: a button on the lock screen or the headphones. */
const JUMP_MS = 4000;
const RETRY_FOR_MS = 5 * 60_000;
const MAX_RETRY_DELAY_MS = 15_000;
const probeFile = fetchWithTimeout(5_000);
export const WAITING_FOR_CONNECTION = 'Waiting for connection…';
const CONNECTION_ERROR = 'Can’t reach the server. Try again.';
const SIGN_IN = 'Sign in again.';
const UNPLAYABLE = 'Can’t play this audiobook.';

type Recovery = {
  until: number;
  since: number;
  delay: number;
  timer?: ReturnType<typeof setTimeout>;
  probe?: AbortController;
  preparing?: boolean;
  nativePlaying?: boolean;
};

/**
 * CarrelPlayer on expo-audio's AudioPlaylist (Media3/ExoPlayer on Android). Background playback
 * and the lock-screen / notification controls come from expo-audio's media foreground service
 * (config plugin `enableBackgroundPlayback`), activated with setActiveForLockScreen.
 *
 * Each load gets a NEW playlist and the old one is released. expo-audio prepares a playlist's
 * ExoPlayer only once, when it is created, and has no way to prepare it again: replacing the
 * tracks of a playlist that had finished (or failed) left the new audiobook unloaded, and Play did
 * nothing until the app restarted.
 *
 * The same goes for a player that stopped on an error (a seek while the connection was gone, say): it
 * ignores Play and seeks from then on, so both load the audiobook again at the right place.
 *
 * The links in the tracks last for a day's listening. When they have run out, the player gets new ones and
 * goes on by itself.
 */
export class ExpoAudioPlayer implements CarrelPlayer {
  private playlist: AudioPlaylist | null = null;
  private tracks: (PlayerTrack & { startMs: number })[] = [];
  private state: PlayerState = { ...IDLE_STATE };
  private listeners = new Set<(e: PlayerEvent) => void>();
  private subs: { remove(): void }[] = [];
  private meta: NowPlaying | null = null;
  /** Playing, or would be if it hadn't stopped on an error. */
  private wantsToPlay = false;
  /** While `load` finds its place: a status then says nothing about Play or Pause. */
  private loading = false;
  private loadedAt = 0;
  private renew: LoadOptions['renew'];
  private beforeReconnect: LoadOptions['beforeReconnect'];
  /** While `reload` gets new links: where to go on. */
  private resumeAt: number | null = null;
  private recovery: Recovery | null = null;
  private seek: { positionMs: number; since: number } | null = null;
  private previousPlaylist: AudioPlaylist | null = null;
  private controlsTimer: ReturnType<typeof setTimeout> | undefined;
  private backgrounded = false;
  private skips = { back: 30, forward: 30 };

  getState() {
    return this.state;
  }

  subscribe(listener: (e: PlayerEvent) => void) {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(e: PlayerEvent) {
    for (const l of this.listeners) l(e);
  }

  private setState(patch: Partial<PlayerState>) {
    this.state = { ...this.state, ...patch };
    this.emit({ type: 'state', state: this.state });
  }

  private totalMs() {
    const last = this.tracks[this.tracks.length - 1];
    if (!last) return 0;
    return last.durationMs ? last.startMs + last.durationMs : 0;
  }

  /** Global ms -> [track index, seconds within the track]. */
  private locate(ms: number): [number, number] {
    let i = 0;
    for (let k = 0; k < this.tracks.length; k++) if (this.tracks[k]!.startMs <= ms) i = k;
    return [i, Math.max(0, (ms - this.tracks[i]!.startMs) / 1000)];
  }

  private onStatus = (s: AudioPlaylistStatus & { error?: { message?: string; code?: number } }) => {
    if (this.resumeAt !== null) return;
    const t = this.tracks[s.currentIndex];
    const durationMs =
      this.totalMs() || (this.tracks.length === 1 ? Math.round(s.duration * 1000) : 0);
    const ended = s.didJustFinish && s.currentIndex >= this.tracks.length - 1;
    const position = Math.round((t?.startMs ?? 0) + s.currentTime * 1000);
    const r = this.recovery;
    if (r?.preparing && !s.error && s.isLoaded && !s.isBuffering) {
      // A freshly prepared playlist is paused. Only transitions reflect a system control.
      if (s.playing !== (r.nativePlaying ?? false)) {
        r.nativePlaying = s.playing;
        this.wantsToPlay = s.playing;
        const moved = !this.seek && !this.loading && position !== this.state.positionMs;
        this.setState({
          playing: s.playing,
          waiting: false,
          ...(moved ? { positionMs: position, positionUpdatedAt: Date.now() } : {}),
        });
      }
      if (!r.probe && !this.loading && !this.seek && this.playlist)
        void this.finishNativeAttempt(r, this.playlist);
      return;
    }
    if (!s.error && (this.loading || this.seek || (this.state.error && !s.isLoaded))) return;
    const positionMs =
      ended && durationMs
        ? durationMs
        : (this.seek?.positionMs ??
          (s.error && s.currentIndex === this.state.trackIndex && !s.currentTime
            ? this.state.positionMs
            : position));
    const positionUpdatedAt =
      positionMs === this.state.positionMs ? this.state.positionUpdatedAt : Date.now();
    if (s.error && t && isNetworkError(s.error.code) && !isLocal(t.url)) {
      this.connectionLost(positionMs, positionUpdatedAt);
      return;
    }
    if (r?.preparing && s.error?.code === REFUSED && this.renew) {
      this.resumeAt = positionMs;
      r.preparing = false;
      void this.checkFile(r);
      return;
    }
    if (s.isLoaded && !s.error && !s.isBuffering && (!this.recovery || s.playing))
      // Also follows Pause and Play on the lock screen.
      this.wantsToPlay = s.playing;
    if (ended) this.wantsToPlay = false;
    if (
      this.recovery &&
      !s.error &&
      s.isLoaded &&
      !s.isBuffering &&
      (s.playing || !this.wantsToPlay)
    )
      this.clearRecovery();
    if (s.playing && this.previousPlaylist) this.releasePrevious();
    const patch: Partial<PlayerState> = {
      idle: false,
      // While it buffers, expo-audio goes on saying "playing" after a Pause.
      playing: s.playing && (this.wantsToPlay || !s.isBuffering),
      buffering: s.isBuffering,
      loaded: s.isLoaded,
      trackIndex: s.currentIndex,
      trackCount: s.trackCount,
      positionMs,
      positionUpdatedAt,
      durationMs,
      // Media3 reports the rate as a float32 (0.8 comes back as 0.800000011920929).
      rate: Math.round(s.playbackRate * 100) / 100,
      ended: ended || (this.state.ended && !s.playing && positionMs === durationMs),
      reconnecting: this.recovery !== null,
      interruptedAt: this.recovery?.since,
      seekingSince:
        (s.isLoaded || ended) && !s.isBuffering && !s.error
          ? undefined
          : (this.state.seekingSince ??
            (Math.abs(positionMs - this.state.positionMs) > JUMP_MS
              ? this.state.positionUpdatedAt
              : undefined)),
    };
    if (s.error?.code === REFUSED && this.renew && Date.now() - this.loadedAt > 60_000) {
      this.setState({ positionMs: patch.positionMs, playing: false });
      return void this.reload(this.state.positionMs, this.wantsToPlay);
    }
    if (s.error) {
      this.clearRecovery();
      patch.reconnecting = false;
      patch.error = t && isLocal(t.url) ? UNPLAYABLE : errorText(s.error.code);
    } else if (s.isLoaded) patch.error = null;
    const failed = s.error || (this.state.error && !s.isLoaded);
    patch.waiting =
      this.wantsToPlay && !failed && !s.didJustFinish && (s.isBuffering || !s.isLoaded);
    this.setState(patch);
    if (s.error) this.emit({ type: 'error', message: patch.error! });
    if (ended) this.emit({ type: 'ended' });
  };

  /** Stop and free the current playlist (its ExoPlayer, media session and lock-screen controls). */
  private releasePlaylist(handOff = false) {
    const pl = this.playlist;
    this.playlist = null;
    for (const sub of this.subs) sub.remove();
    this.subs = [];
    this.releasePrevious();
    if (handOff) this.previousPlaylist = pl;
    else if (pl) this.destroyPlaylist(pl);
  }

  private releasePrevious() {
    clearTimeout(this.controlsTimer);
    const pl = this.previousPlaylist;
    this.previousPlaylist = null;
    if (pl) this.destroyPlaylist(pl);
  }

  private destroyPlaylist(pl: AudioPlaylist) {
    try {
      pl.pause();
      // Hand the lock screen back first, so releasing doesn't leave the service pointing at it.
      pl.clearLockScreenControls();
      pl.destroy();
      pl.release();
    } catch {
      // already released
    }
  }

  private createPlaylist(tracks: PlayerTrack[]): AudioPlaylist {
    const pl = createAudioPlaylist({
      sources: tracks.map((t) => ({ uri: t.url })),
      updateInterval: 500,
      loop: 'none',
    });
    // Ignore a released playlist's last events.
    this.subs.push(
      pl.addListener('playlistStatusUpdate', (s) => this.playlist === pl && this.onStatus(s)),
    );
    this.subs.push(
      pl.addListener('trackChanged', ({ currentIndex }) => {
        if (this.playlist === pl) this.emit({ type: 'trackChanged', index: currentIndex });
      }),
    );
    this.playlist = pl;
    return pl;
  }

  async load(tracks: PlayerTrack[], meta: NowPlaying, opts: LoadOptions = {}) {
    this.clearRecovery();
    this.renew = opts.renew;
    this.beforeReconnect = opts.beforeReconnect;
    await this.open(tracks, meta, opts);
  }

  private async open(
    tracks: PlayerTrack[],
    meta: NowPlaying,
    opts: LoadOptions,
    reconnect = false,
    prepareOnly = false,
  ) {
    if (tracks.length === 0) throw new Error('No tracks to play');
    this.releasePlaylist(reconnect && this.recovery !== null);
    this.meta = meta;
    this.wantsToPlay = !!opts.autoplay;
    this.loading = true;
    this.loadedAt = Date.now();
    this.resumeAt = null;
    this.seek = null;
    let at = 0;
    this.tracks = tracks.map((t) => {
      const startMs = t.startMs ?? at;
      at = startMs + (t.durationMs ?? 0);
      return { ...t, startMs };
    });
    const total = this.totalMs();
    const requested = opts.startAtMs ?? 0;
    // A recovery at the very end of a file still starts at the held place.
    const startAtMs =
      !reconnect && !opts.goesOn && total && requested >= total - 1000 ? 0 : requested;
    const previousTime = this.state.positionUpdatedAt;
    const pl = this.createPlaylist(this.tracks);
    this.setState({
      ...IDLE_STATE,
      idle: false,
      trackCount: this.tracks.length,
      durationMs: total,
      positionMs: startAtMs,
      positionUpdatedAt: reconnect ? previousTime : Date.now(),
      rate: opts.rate ?? 1,
      waiting: this.wantsToPlay,
      reconnecting: reconnect && this.recovery !== null,
      interruptedAt: this.recovery?.since,
    });
    if (opts.rate && opts.rate !== 1) pl.playbackRate = opts.rate;
    this.activateControls(pl, meta);
    try {
      if (startAtMs) await this.seekOn(pl, startAtMs);
    } catch (e) {
      if (this.playlist === pl) {
        this.loading = false;
        this.setState({ waiting: false });
        throw e;
      }
    }
    // A newer load replaced this one while it was seeking.
    if (this.playlist !== pl) return;
    this.loading = false;
    if (this.resumeAt !== null || this.state.error) return;
    // Play or Pause may have been pressed since.
    if (this.wantsToPlay && !prepareOnly) pl.play();
    else if (reconnect && pl.currentStatus.isLoaded) this.onStatus(pl.currentStatus);
  }

  private activateControls(pl: AudioPlaylist, meta: NowPlaying) {
    pl.setActiveForLockScreen(true, this.lockMeta(meta), {
      showSeekBackward: true,
      showSeekForward: true,
      seekBackwardIntervalSeconds: this.skips.back,
      seekForwardIntervalSeconds: this.skips.forward,
      showNextTrack: false,
      showPreviousTrack: false,
    });
    // The replacement binds to the media foreground service asynchronously. Keep the old
    // foreground session alive while Android hands the controls over.
    if (this.previousPlaylist) this.controlsTimer = setTimeout(() => this.releasePrevious(), 1500);
  }

  private lockMeta(m: NowPlaying) {
    return { title: m.title, artist: m.artist, albumTitle: m.album, artworkUrl: m.artworkUrl };
  }

  private clearRecovery() {
    if (!this.recovery) return;
    clearTimeout(this.recovery.timer);
    this.recovery.probe?.abort();
    this.recovery = null;
  }

  private fail(message: string) {
    this.clearRecovery();
    this.resumeAt = null;
    this.loading = false;
    this.wantsToPlay = false;
    this.playlist?.pause();
    this.setState({ error: message, reconnecting: false, playing: false, waiting: false });
    this.emit({ type: 'error', message });
  }

  private connectionLost(positionMs: number, positionUpdatedAt: number) {
    this.resumeAt = positionMs;
    this.recovery ??= {
      until: Date.now() + RETRY_FOR_MS,
      since: this.state.seekingSince ?? this.seek?.since ?? this.state.positionUpdatedAt,
      delay: 1000,
    };
    this.recovery.probe?.abort();
    this.recovery.probe = undefined;
    this.recovery.preparing = false;
    this.recovery.nativePlaying = undefined;
    this.setState({
      positionMs,
      positionUpdatedAt,
      trackIndex: this.locate(positionMs)[0],
      playing: false,
      buffering: false,
      loaded: false,
      reconnecting: true,
      interruptedAt: this.recovery.since,
      waiting: this.wantsToPlay,
      error: null,
    });
    if (this.backgrounded) this.retryConnection();
    else this.scheduleRetry(this.recovery);
  }

  private scheduleRetry(recovery: Recovery) {
    const left = recovery.until - Date.now();
    if (left <= 0) return this.fail(CONNECTION_ERROR);
    clearTimeout(recovery.timer);
    recovery.timer = setTimeout(() => this.retryConnection(), Math.min(left, recovery.delay));
    recovery.delay = Math.min(MAX_RETRY_DELAY_MS, recovery.delay * 2);
  }

  setBackgrounded(backgrounded: boolean) {
    this.backgrounded = backgrounded;
    if (backgrounded && this.resumeAt !== null && this.recovery?.probe) {
      this.recovery.probe.abort();
      this.recovery.probe = undefined;
    }
    this.retryConnection();
  }

  retryConnection() {
    const r = this.recovery;
    if (!r || r.probe || this.resumeAt === null) return;
    clearTimeout(r.timer);
    if (Date.now() >= r.until) return this.fail(CONNECTION_ERROR);
    if (this.backgrounded && this.meta) {
      // React Native pauses JS timers when the activity is hidden. Give Media3 a paused
      // playlist so its native loader can handle retry delays and report readiness.
      r.preparing = true;
      void this.open(
        this.tracks,
        this.meta,
        {
          startAtMs: this.resumeAt,
          autoplay: this.wantsToPlay,
          rate: this.state.rate,
        },
        true,
        true,
      ).catch(() => {
        if (this.recovery === r) this.fail(UNPLAYABLE);
      });
      return;
    }
    void this.checkFile(r);
  }

  private beginRecoveryCheck(r: Recovery) {
    const playlist = this.playlist;
    const probe = new AbortController();
    r.probe = probe;
    const isCurrent = () =>
      this.recovery === r &&
      this.playlist === playlist &&
      r.probe === probe &&
      !probe.signal.aborted;
    return { probe, isCurrent };
  }

  private async finishNativeAttempt(r: Recovery, pl: AudioPlaylist) {
    const { isCurrent } = this.beginRecoveryCheck(r);
    try {
      if (Date.now() >= r.until) return this.fail(CONNECTION_ERROR);
      const remote = await this.beforeReconnect?.(r.since, isCurrent);
      if (!isCurrent()) return;
      if (Date.now() >= r.until) return this.fail(CONNECTION_ERROR);
      if (remote !== undefined) {
        this.pause();
        await this.seekOn(pl, remote);
        if (!isCurrent()) return;
      }
      this.clearRecovery();
      this.setState({
        loaded: true,
        buffering: false,
        reconnecting: false,
        interruptedAt: undefined,
        waiting: this.wantsToPlay,
        ...(remote !== undefined ? { positionMs: remote } : {}),
      });
      if (this.playlist === pl && this.wantsToPlay) pl.play();
    } catch (err) {
      if (!isCurrent()) return;
      if (err instanceof ApiError && err.status === 401) return this.fail(SIGN_IN);
      r.probe = undefined;
      this.connectionLost(this.state.positionMs, this.state.positionUpdatedAt);
    }
  }

  private async checkFile(r: Recovery) {
    const [index] = this.locate(this.resumeAt!);
    let tracks: PlayerTrack[] = this.tracks;
    let artworkUrl = this.meta?.artworkUrl;
    const { probe, isCurrent } = this.beginRecoveryCheck(r);
    const check = (url: string) =>
      probeFile(url, {
        method: 'HEAD',
        headers: { 'Cache-Control': 'no-cache' },
        signal: probe.signal,
      });
    try {
      let response = await check(tracks[index]!.url);
      if (!isCurrent()) return;
      if (response.status === 401 && this.renew) {
        const fresh = await this.renew();
        if (!isCurrent()) return;
        tracks = fresh.tracks;
        artworkUrl = fresh.artworkUrl;
        const track = tracks[index];
        if (!track) return this.fail(UNPLAYABLE);
        response = await check(track.url);
      }
      if (!isCurrent()) return;
      // Without this header it is from something in between, such as a proxy or the sign-in page of a Wi-Fi, and that
      // is no answer.
      if (!response.headers.has(API_LEVEL_HEADER)) return;
      if (response.status === 401) return this.fail(SIGN_IN);
      if (!response.ok) {
        if (response.status >= 500 || response.status === 429) return;
        return this.fail(UNPLAYABLE);
      }
      const remote = await this.beforeReconnect?.(r.since, isCurrent);
      if (!isCurrent() || this.resumeAt === null || !this.meta) return;
      if (Date.now() >= r.until) return this.fail(CONNECTION_ERROR);
      const [current] = this.locate(this.resumeAt);
      // The listener may choose another part while a check is in flight.
      if (current !== index) return;
      const startAtMs = remote ?? this.resumeAt;
      if (remote !== undefined) this.wantsToPlay = false;
      r.probe = undefined;
      await this.open(
        tracks,
        { ...this.meta, artworkUrl },
        {
          startAtMs,
          autoplay: this.wantsToPlay,
          rate: this.state.rate,
        },
        true,
      );
      if (this.recovery === r && this.resumeAt === null) {
        r.timer = setTimeout(
          () => {
            if (this.recovery === r && this.resumeAt === null)
              this.connectionLost(this.state.positionMs, this.state.positionUpdatedAt);
          },
          Math.min(8000, Math.max(0, r.until - Date.now())),
        );
      }
    } catch (err) {
      if (this.recovery !== r || probe.signal.aborted) return;
      if (err instanceof ApiError && err.status === 401) this.fail(SIGN_IN);
      else if (err instanceof ApiError && (err.status === 403 || err.status === 404))
        this.fail(UNPLAYABLE);
      else if (this.resumeAt === null) this.fail(UNPLAYABLE);
    } finally {
      if (this.recovery === r && r.probe === probe) {
        r.probe = undefined;
        if (this.backgrounded) this.retryConnection();
        else this.scheduleRetry(r);
      }
    }
  }

  /** After an error: a new player for the same audiobook, with new links if the server has them. */
  private async reload(startAtMs: number, autoplay: boolean) {
    const pl = this.playlist;
    if (!pl) return;
    this.wantsToPlay = autoplay;
    this.resumeAt = startAtMs;
    this.setState({ positionMs: startAtMs, waiting: autoplay, error: null });
    const renew = this.renew;
    const fresh = await renew?.().catch((err: unknown) => {
      if (err instanceof ApiError && err.status === 401 && this.playlist === pl) this.fail(SIGN_IN);
      return null;
    });
    // Stopped, or something else was loaded in the meantime.
    if (this.playlist !== pl || !this.meta || this.resumeAt === null) return;
    if (fresh) this.meta = { ...this.meta, artworkUrl: fresh.artworkUrl };
    const loading = this.open(
      fresh?.tracks ?? this.tracks,
      this.meta,
      {
        startAtMs: this.resumeAt,
        autoplay: this.wantsToPlay,
        rate: this.state.rate,
      },
      true,
    );
    const replacement = this.playlist;
    try {
      await loading;
    } catch {
      if (this.playlist === replacement) this.fail(UNPLAYABLE);
    }
  }

  play() {
    if (this.recovery?.preparing) {
      this.wantsToPlay = true;
      this.setState({ waiting: true });
      return;
    }
    if (this.resumeAt !== null) {
      this.wantsToPlay = true;
      this.setState({ waiting: true });
      return this.retryConnection();
    }
    if (this.state.error) return void this.reload(this.state.positionMs, true);
    // At the end there's nothing left to play: start over. (By place too: a later status clears `ended`.)
    const total = this.totalMs();
    if (this.state.ended || (total > 0 && this.state.positionMs >= total - 250))
      return void this.playFromBeginning();
    this.wantsToPlay = true;
    if (this.playlist && (this.loading || !this.state.loaded || this.state.buffering))
      this.setState({ waiting: true });
    if (this.loading) return; // `load` starts it.
    // No POST_NOTIFICATIONS needed: media-session notifications are exempt (verified on API 35).
    this.playlist?.play();
  }

  pause() {
    this.wantsToPlay = false;
    if (this.recovery?.preparing) this.recovery.nativePlaying = false;
    this.playlist?.pause();
    if (this.state.waiting || this.state.playing) this.setState({ waiting: false, playing: false });
  }

  toggle() {
    if (this.state.playing || this.state.waiting) this.pause();
    else this.play();
  }

  async seekTo(ms: number) {
    const pl = this.playlist;
    if (!pl || this.tracks.length === 0) return;
    const total = this.totalMs();
    const clamped = Math.max(0, total ? Math.min(ms, total - 500) : ms);
    const recovery = this.recovery;
    const checking = !!recovery?.probe;
    if (recovery?.probe) {
      recovery.probe.abort();
      recovery.probe = undefined;
    }
    const since = this.state.positionUpdatedAt;
    const failed = this.state.error !== null;
    this.setState({
      positionMs: clamped,
      positionUpdatedAt: Date.now(),
      ended: false,
      interruptedAt: failed ? undefined : this.state.interruptedAt,
      seekingSince: failed ? undefined : (this.state.seekingSince ?? since),
    });
    if (this.resumeAt !== null) {
      this.resumeAt = clamped;
      if (checking) this.retryConnection();
      return;
    }
    if (failed) return this.reload(clamped, this.wantsToPlay);
    try {
      await this.seekOn(pl, clamped, since);
    } catch (error) {
      // Another player has taken over, and starts there.
      if (this.playlist !== pl) return;
      throw error;
    }
    if (this.playlist === pl && recovery?.preparing && this.recovery === recovery && !this.seek)
      this.onStatus(pl.currentStatus);
  }

  private async seekOn(
    pl: AudioPlaylist,
    positionMs: number,
    since = this.state.positionUpdatedAt,
  ) {
    const seek = { positionMs, since };
    this.seek = seek;
    const [index, seconds] = this.locate(positionMs);
    this.setState({ trackIndex: index });
    try {
      if (index !== pl.currentIndex) pl.skipTo(index);
      await pl.seekTo(seconds);
    } finally {
      if (this.seek === seek) this.seek = null;
    }
  }

  private async playFromBeginning() {
    const pl = this.playlist;
    if (!pl) return;
    this.wantsToPlay = true;
    try {
      await this.seekTo(0);
      if (pl === this.playlist && this.wantsToPlay && this.resumeAt === null) pl.play();
    } catch {
      if (pl === this.playlist) this.fail(UNPLAYABLE);
    }
  }

  seekBy(deltaMs: number) {
    return this.seekTo(this.state.positionMs + deltaMs);
  }

  skipBack() {
    return this.seekBy(-this.skips.back * 1000);
  }

  skipForward() {
    return this.seekBy(this.skips.forward * 1000);
  }

  setSkips(back: number, forward: number) {
    this.skips = { back, forward };
    // (The controls take new lengths only when they are set up again.)
    if (this.playlist && this.meta) this.activateControls(this.playlist, this.meta);
  }

  setRate(rate: number) {
    if (this.playlist) this.playlist.playbackRate = rate;
    this.setState({ rate });
  }

  setNowPlaying(meta: NowPlaying) {
    this.meta = meta;
    this.playlist?.updateLockScreenMetadata(this.lockMeta(meta));
  }

  unload() {
    if (!this.playlist) return;
    this.releasePlaylist();
    this.clearRecovery();
    this.tracks = [];
    this.renew = undefined;
    this.beforeReconnect = undefined;
    this.resumeAt = null;
    this.wantsToPlay = false;
    this.loading = false;
    this.seek = null;
    this.setState({ ...IDLE_STATE });
  }
}

/** Media3's code for an answer that isn't the file: here, that the link has run out. */
const REFUSED = 2004;

/** Media3's error codes: 2000–2999 are about reading the file; 2001 and 2002 are the connection. */
function errorText(code: number | undefined): string {
  if (isNetworkError(code)) return CONNECTION_ERROR;
  if (code !== undefined && code >= 2000 && code < 3000)
    return 'The audiobook stopped loading. Try again.';
  return 'Can’t play this audiobook. Try again.';
}

function isNetworkError(code: number | undefined) {
  return code === 2001 || code === 2002;
}

function isLocal(url: string) {
  return /^(file|content|asset):/i.test(url);
}

/** Audio session for an audiobook app: keep playing in the background, don't mix with other apps. */
export function configureAudioSession() {
  setAudioModeAsync({
    playsInSilentMode: true,
    shouldPlayInBackground: true,
    interruptionMode: 'doNotMix',
    allowsRecording: false,
    shouldRouteThroughEarpiece: false,
  }).catch(() => undefined);
}
