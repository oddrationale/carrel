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
 */
export class ExpoAudioPlayer implements CarrelPlayer {
  private playlist: AudioPlaylist | null = null;
  private tracks: (PlayerTrack & { startMs: number })[] = [];
  private meta: NowPlaying | null = null;
  private state: PlayerState = { ...IDLE_STATE };
  private listeners = new Set<(e: PlayerEvent) => void>();
  private subs: { remove(): void }[] = [];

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

  private onStatus = (s: AudioPlaylistStatus & { error?: { message?: string } }) => {
    const t = this.tracks[s.currentIndex];
    const durationMs =
      this.totalMs() || (this.tracks.length === 1 ? Math.round(s.duration * 1000) : 0);
    const ended = s.didJustFinish && s.currentIndex >= this.tracks.length - 1;
    const patch: Partial<PlayerState> = {
      idle: false,
      playing: s.playing,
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
    if (s.error) patch.error = s.error.message || 'The audiobook couldn’t be played.';
    else if (s.isLoaded) patch.error = null;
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
      sources: tracks.map((t) => (t.headers ? { uri: t.url, headers: t.headers } : { uri: t.url })),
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
    let at = 0;
    this.tracks = tracks.map((t) => {
      const startMs = t.startMs ?? at;
      at = startMs + (t.durationMs ?? 0);
      return { ...t, startMs };
    });
    this.meta = meta;
    const pl = this.createPlaylist(this.tracks);
    this.setState({
      ...IDLE_STATE,
      idle: false,
      trackCount: this.tracks.length,
      durationMs: this.totalMs(),
      rate: opts.rate ?? 1,
    });
    if (opts.rate && opts.rate !== 1) pl.playbackRate = opts.rate;
    try {
      if (opts.startAtMs) await this.seekTo(opts.startAtMs);
    } catch (e) {
      if (this.playlist === pl) throw e;
    }
    // A newer load replaced this one while it was seeking.
    if (this.playlist !== pl) return;
    pl.setActiveForLockScreen(true, this.lockMeta(meta), {
      showSeekBackward: true,
      showSeekForward: true,
      seekBackwardIntervalSeconds: SKIP_SECONDS,
      seekForwardIntervalSeconds: SKIP_SECONDS,
      showNextTrack: false,
      showPreviousTrack: false,
    });
    if (opts.autoplay) this.play();
  }

  private lockMeta(m: NowPlaying) {
    return { title: m.title, artist: m.artist, albumTitle: m.album, artworkUrl: m.artworkUrl };
  }

  play() {
    // No POST_NOTIFICATIONS needed: media-session notifications are exempt (verified on API 35).
    this.playlist?.play();
  }

  pause() {
    this.playlist?.pause();
  }

  toggle() {
    if (this.state.playing) this.pause();
    else this.play();
  }

  async seekTo(ms: number) {
    const pl = this.playlist;
    if (!pl || this.tracks.length === 0) return;
    const total = this.totalMs();
    const clamped = Math.max(0, total ? Math.min(ms, total - 500) : ms);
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
    this.meta = null;
    this.setState({ ...IDLE_STATE });
  }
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
