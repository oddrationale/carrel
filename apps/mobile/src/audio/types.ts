/**
 * Playback interface the app talks to. One implementation today (expo-audio, see expoAudio.ts);
 * screens and the mini player only use this, so the engine can change without touching them.
 *
 * Positions are in milliseconds of the WHOLE book ("global" time), matching the API's
 * AudioTrack.startMs / Chapter.startMs / Locator.audioMs. The wrapper maps them onto tracks.
 */
export interface PlayerTrack {
  /** A link that works by itself: on Android, expo-audio's playlist sends no headers. */
  url: string;
  /** Offset of this track in the whole book. If omitted, tracks are laid end to end by durationMs. */
  startMs?: number;
  durationMs?: number;
  title?: string;
}

export interface NowPlaying {
  title: string;
  /** Shown under the title on the lock screen (author or chapter). */
  artist?: string;
  album?: string;
  /** Fetched without headers, so it's a link that works by itself. */
  artworkUrl?: string;
}

export interface PlayerState {
  /** Nothing loaded yet. */
  idle: boolean;
  playing: boolean;
  buffering: boolean;
  /** Play was pressed, but there is no sound yet: the audio is still on its way. */
  waiting: boolean;
  /** A streamed track stopped and the player is checking the connection. */
  reconnecting: boolean;
  /** Last listening time before this interruption, even if the listener sought while offline. */
  interruptedAt?: number;
  /** They went to another place and it isn't there yet. The last listening time before that. */
  seekingSince?: number;
  /** Current track has loaded enough to play. */
  loaded: boolean;
  trackIndex: number;
  trackCount: number;
  /** Global position / duration in ms. durationMs is 0 until known. */
  positionMs: number;
  /** Time the last listening position was actually reached or selected. */
  positionUpdatedAt: number;
  durationMs: number;
  rate: number;
  /** Reached the end of the last track. */
  ended: boolean;
  error: string | null;
}

export interface LoadOptions {
  startAtMs?: number;
  autoplay?: boolean;
  /** It was playing already, from somewhere else: at the end it doesn't start over. */
  goesOn?: boolean;
  rate?: number;
  /** New links, for when these have run out. */
  renew?: () => Promise<{ tracks: PlayerTrack[]; artworkUrl?: string }>;
  /** Save the held place before resuming. A returned place belongs to a newer listener. */
  beforeReconnect?: (since: number, isCurrent: () => boolean) => Promise<number | undefined>;
}

export type PlayerEvent =
  | { type: 'state'; state: PlayerState }
  | { type: 'trackChanged'; index: number }
  | { type: 'ended' }
  | { type: 'error'; message: string };

export interface CarrelPlayer {
  load(tracks: PlayerTrack[], meta: NowPlaying, opts?: LoadOptions): Promise<void>;
  play(): void;
  pause(): void;
  toggle(): void;
  /** Seek to a global position. */
  seekTo(ms: number): Promise<void>;
  /** Relative seek (e.g. ±30 s). */
  seekBy(deltaMs: number): Promise<void>;
  /** As far as they chose in Settings. */
  skipBack(): Promise<void>;
  skipForward(): Promise<void>;
  /** In seconds; also for the lock screen and notification. */
  setSkips(back: number, forward: number): void;
  setRate(rate: number): void;
  /** Update lock-screen metadata (e.g. when the chapter changes). */
  setNowPlaying(meta: NowPlaying): void;
  unload(): void;
  getState(): PlayerState;
  /** Subscribe to state changes and events. Returns an unsubscribe function. */
  subscribe(listener: (e: PlayerEvent) => void): () => void;
}

export const IDLE_STATE: PlayerState = {
  idle: true,
  playing: false,
  buffering: false,
  waiting: false,
  reconnecting: false,
  loaded: false,
  trackIndex: 0,
  trackCount: 0,
  positionMs: 0,
  positionUpdatedAt: 0,
  durationMs: 0,
  rate: 1,
  ended: false,
  error: null,
};
