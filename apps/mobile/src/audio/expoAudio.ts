import {
  createAudioPlaylist,
  setAudioModeAsync,
  type AudioPlaylist,
  type AudioPlaylistStatus,
} from 'expo-audio';
import {
  IDLE_STATE,
  type CarrelPlayer,
  type LoadOptions,
  type NowPlaying,
  type PlayerEvent,
  type PlayerState,
  type PlayerTrack,
} from './types';

const SKIP_SECONDS = 30;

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
  /** While `reload` gets new links: where to go on. */
  private resumeAt: number | null = null;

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
    if (s.isLoaded && !s.error && !s.isBuffering && !this.loading)
      // Also follows Pause and Play on the lock screen.
      this.wantsToPlay = s.playing;
    const patch: Partial<PlayerState> = {
      idle: false,
      // While it buffers, expo-audio goes on saying "playing" after a Pause.
      playing: s.playing && (this.wantsToPlay || !s.isBuffering),
      buffering: s.isBuffering,
      loaded: s.isLoaded,
      trackIndex: s.currentIndex,
      trackCount: s.trackCount,
      positionMs: Math.round((t?.startMs ?? 0) + s.currentTime * 1000),
      durationMs,
      // Media3 reports the rate as a float32 (0.8 comes back as 0.800000011920929).
      rate: Math.round(s.playbackRate * 100) / 100,
      ended,
    };
    if (s.error?.code === REFUSED && this.renew && Date.now() - this.loadedAt > 60_000) {
      this.setState({ positionMs: patch.positionMs, playing: false });
      return void this.reload(this.state.positionMs, this.wantsToPlay);
    }
    if (s.error) patch.error = errorText(s.error.code);
    else if (s.isLoaded) patch.error = null;
    const failed = s.error || (this.state.error && !s.isLoaded);
    patch.waiting =
      this.wantsToPlay && !failed && !s.didJustFinish && (s.isBuffering || !s.isLoaded);
    this.setState(patch);
    if (s.error) this.emit({ type: 'error', message: patch.error! });
    if (ended) this.emit({ type: 'ended' });
  };

  /** Stop and free the current playlist (its ExoPlayer, media session and lock-screen controls). */
  private releasePlaylist() {
    const pl = this.playlist;
    this.playlist = null;
    for (const sub of this.subs) sub.remove();
    this.subs = [];
    if (!pl) return;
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
    if (tracks.length === 0) throw new Error('No tracks to play');
    this.releasePlaylist();
    this.meta = meta;
    this.wantsToPlay = !!opts.autoplay;
    this.loading = true;
    this.loadedAt = Date.now();
    this.renew = opts.renew;
    this.resumeAt = null;
    let at = 0;
    this.tracks = tracks.map((t) => {
      const startMs = t.startMs ?? at;
      at = startMs + (t.durationMs ?? 0);
      return { ...t, startMs };
    });
    const pl = this.createPlaylist(this.tracks);
    this.setState({
      ...IDLE_STATE,
      idle: false,
      trackCount: this.tracks.length,
      durationMs: this.totalMs(),
      rate: opts.rate ?? 1,
      waiting: this.wantsToPlay,
    });
    if (opts.rate && opts.rate !== 1) pl.playbackRate = opts.rate;
    // Listening again to one that was finished: start over.
    const total = this.totalMs();
    const startAtMs = total && (opts.startAtMs ?? 0) >= total - 1000 ? 0 : opts.startAtMs;
    try {
      if (startAtMs) await this.seekTo(startAtMs);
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
    pl.setActiveForLockScreen(true, this.lockMeta(meta), {
      showSeekBackward: true,
      showSeekForward: true,
      seekBackwardIntervalSeconds: SKIP_SECONDS,
      seekForwardIntervalSeconds: SKIP_SECONDS,
      showNextTrack: false,
      showPreviousTrack: false,
    });
    // Play or Pause may have been pressed since.
    if (this.wantsToPlay) this.play();
  }

  private lockMeta(m: NowPlaying) {
    return { title: m.title, artist: m.artist, albumTitle: m.album, artworkUrl: m.artworkUrl };
  }

  /** After an error: a new player for the same audiobook, with new links if the server has them. */
  private async reload(startAtMs: number, autoplay: boolean) {
    const pl = this.playlist;
    if (!pl) return;
    this.wantsToPlay = autoplay;
    this.resumeAt = startAtMs;
    this.setState({ positionMs: startAtMs, waiting: autoplay, error: null });
    const renew = this.renew;
    const fresh = await renew?.().catch(() => null);
    // Stopped, or something else was loaded in the meantime.
    if (this.playlist !== pl || !this.meta) return;
    if (fresh) this.meta = { ...this.meta, artworkUrl: fresh.artworkUrl };
    await this.load(fresh?.tracks ?? this.tracks, this.meta, {
      startAtMs: this.resumeAt ?? startAtMs,
      autoplay: this.wantsToPlay,
      rate: this.state.rate,
      renew,
    });
  }

  play() {
    if (this.resumeAt !== null) {
      this.wantsToPlay = true;
      return this.setState({ waiting: true });
    }
    if (this.state.error) return void this.reload(this.state.positionMs, true);
    // At the end there's nothing left to play: start over. (By place too: a later status clears `ended`.)
    const total = this.totalMs();
    if (this.state.ended || (total > 0 && this.state.positionMs >= total - 250))
      return void this.seekTo(0).then(() => {
        this.wantsToPlay = true;
        this.playlist?.play();
      });
    this.wantsToPlay = true;
    if (this.playlist && (this.loading || !this.state.loaded || this.state.buffering))
      this.setState({ waiting: true });
    if (this.loading) return; // `load` starts it.
    // No POST_NOTIFICATIONS needed: media-session notifications are exempt (verified on API 35).
    this.playlist?.play();
  }

  pause() {
    this.wantsToPlay = false;
    this.playlist?.pause();
    if (this.state.waiting) this.setState({ waiting: false, playing: false });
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
    if (this.resumeAt !== null) {
      this.resumeAt = clamped;
      return this.setState({ positionMs: clamped });
    }
    if (this.state.error) return this.reload(clamped, this.wantsToPlay);
    const [index, seconds] = this.locate(clamped);
    if (index !== pl.currentIndex) pl.skipTo(index);
    await pl.seekTo(seconds);
    this.setState({ positionMs: clamped, trackIndex: index, ended: false });
  }

  seekBy(deltaMs: number) {
    return this.seekTo(this.state.positionMs + deltaMs);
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
    this.tracks = [];
    this.renew = undefined;
    this.resumeAt = null;
    this.wantsToPlay = false;
    this.loading = false;
    this.setState({ ...IDLE_STATE });
  }
}

/** Media3's code for an answer that isn't the file: here, that the link has run out. */
const REFUSED = 2004;

/** Media3's error codes: 2000–2999 are about reading the file; 2001 and 2002 are the connection. */
function errorText(code: number | undefined): string {
  if (code === 2001 || code === 2002) return 'Can’t reach your server. Press Play to try again.';
  if (code !== undefined && code >= 2000 && code < 3000)
    return 'The audiobook stopped loading. Press Play to try again.';
  return 'This audiobook couldn’t be played. Press Play to try again.';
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
