import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test';

/**
 * The Android app's player, on a pretend playlist. (The Android app has no tests of its own, so this one
 * runs here.) An audiobook's links run out; what the player does then decides whether a long listen goes on
 * by itself or stops with a message nobody can do anything about.
 */

type Status = {
  currentIndex: number;
  trackCount: number;
  currentTime: number;
  duration: number;
  playing: boolean;
  isBuffering: boolean;
  isLoaded: boolean;
  playbackRate: number;
  didJustFinish: boolean;
  error?: { code?: number; message?: string };
};

/** Enough of expo-audio's AudioPlaylist for the player. The test says what it reports. */
class FakePlaylist {
  static all: FakePlaylist[] = [];
  sources: string[];
  currentIndex = 0;
  currentTime = 0;
  playbackRate = 1;
  playing = false;
  released = false;
  lockScreen: { artworkUrl?: string; artist?: string } | null = null;
  private listeners = new Map<string, Set<(e: never) => void>>();

  constructor(opts: { sources: { uri: string }[] }) {
    this.sources = opts.sources.map((s) => s.uri);
    FakePlaylist.all.push(this);
  }
  addListener(name: string, fn: (e: never) => void) {
    if (!this.listeners.has(name)) this.listeners.set(name, new Set());
    this.listeners.get(name)!.add(fn);
    return { remove: () => void this.listeners.get(name)!.delete(fn) };
  }
  play() {
    this.playing = true;
  }
  pause() {
    this.playing = false;
  }
  skipTo(index: number) {
    this.currentIndex = index;
  }
  async seekTo(seconds: number) {
    this.currentTime = seconds;
  }
  setActiveForLockScreen(_on: boolean, meta: { artworkUrl?: string }) {
    this.lockScreen = meta;
  }
  updateLockScreenMetadata(meta: { artworkUrl?: string }) {
    this.lockScreen = meta;
  }
  clearLockScreenControls() {
    this.lockScreen = null;
  }
  destroy() {}
  release() {
    this.released = true;
  }
  /** What the real one reports twice a second. */
  report(over: Partial<Status> = {}) {
    const status: Status = {
      currentIndex: this.currentIndex,
      trackCount: this.sources.length,
      currentTime: this.currentTime,
      duration: 600,
      playing: this.playing,
      isBuffering: false,
      isLoaded: true,
      playbackRate: this.playbackRate,
      didJustFinish: false,
      ...over,
    };
    for (const fn of this.listeners.get('playlistStatusUpdate') ?? []) fn(status as never);
  }
  /** The server refused a track: its link has run out (or was never good). */
  refuse() {
    this.playing = false;
    this.report({ isLoaded: false, error: { code: 2004 } });
  }
}

vi.mock('../../mobile/node_modules/expo-audio', () => ({
  createAudioPlaylist: (opts: { sources: { uri: string }[] }) => new FakePlaylist(opts),
  setAudioModeAsync: async () => {},
}));

const { ExpoAudioPlayer } = await import('../../mobile/src/audio/expoAudio');

const MINUTE = 60_000;
/** Two tracks of ten minutes, with links numbered by how often they were asked for. */
const tracks = (n: number) => [
  { url: `/files/a?k=${n}`, startMs: 0, durationMs: 10 * MINUTE },
  { url: `/files/b?k=${n}`, startMs: 10 * MINUTE, durationMs: 10 * MINUTE },
];
const meta = (n: number) => ({ title: 'A book', artist: 'Chapter 1', artworkUrl: `/cover?k=${n}` });

/** A player that has played for `listened`, with the server ready to give new links. */
async function listening(opts: { listened?: number; autoplay?: boolean; renew?: boolean } = {}) {
  let asked = 0;
  let answer: 'links' | 'fails' | 'waits' = 'links';
  const waiting: (() => void)[] = [];
  const renew = vi.fn(async () => {
    const n = ++asked + 1;
    if (answer === 'fails') throw new Error('offline');
    if (answer === 'waits') await new Promise<void>((go) => waiting.push(go));
    return { tracks: tracks(n), artworkUrl: `/cover?k=${n}` };
  });
  const player = new ExpoAudioPlayer();
  const errors: string[] = [];
  player.subscribe((e) => {
    if (e.type === 'error') errors.push(e.message);
  });
  await player.load(tracks(1), meta(1), {
    startAtMs: 12 * MINUTE,
    autoplay: opts.autoplay ?? true,
    renew: opts.renew === false ? undefined : renew,
  });
  const first = FakePlaylist.all.at(-1)!;
  first.report();
  vi.advanceTimersByTime(opts.listened ?? 13 * 60 * MINUTE);
  return {
    player,
    first,
    renew,
    errors,
    latest: () => FakePlaylist.all.at(-1)!,
    server: (a: typeof answer) => void (answer = a),
    /** Lets a waiting answer through. */
    arrive: async () => {
      for (const go of waiting.splice(0)) go();
      await settle();
    },
  };
}

/** Lets what was started finish. */
const settle = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};

beforeEach(() => {
  FakePlaylist.all = [];
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-06-01T08:00:00Z'));
});
afterEach(() => {
  vi.useRealTimers();
});

describe('links that run out while listening', () => {
  it('gets new ones and goes on at the same place, by itself', async () => {
    const t = await listening();
    expect(t.first.sources).toEqual(['/files/a?k=1', '/files/b?k=1']);
    expect(t.first.playing).toBe(true);
    t.first.currentTime = 200; // 13:20 into the book, in the second track
    t.first.refuse();
    await settle();
    expect(t.renew).toHaveBeenCalledTimes(1);
    const now = t.latest();
    expect(now).not.toBe(t.first);
    expect(t.first.released).toBe(true);
    expect(now.sources).toEqual(['/files/a?k=2', '/files/b?k=2']);
    expect([now.currentIndex, now.currentTime]).toEqual([1, 200]);
    expect(now.playing).toBe(true);
    expect(now.lockScreen?.artworkUrl).toBe('/cover?k=2');
    expect(t.errors).toEqual([]);
    expect(t.player.getState().error).toBeNull();
    expect(t.player.getState().positionMs).toBe(10 * MINUTE + 200_000);
  });

  it('stays paused when it was paused', async () => {
    const t = await listening({ autoplay: false });
    expect(t.first.playing).toBe(false);
    t.first.currentTime = 30;
    t.first.refuse();
    await settle();
    expect(t.latest().sources[0]).toBe('/files/a?k=2');
    expect(t.latest().playing).toBe(false);
    expect(t.latest().currentTime).toBe(30);
    expect(t.player.getState().waiting).toBe(false);
  });

  it('says so, and doesn’t ask again and again, when new links are refused too', async () => {
    const t = await listening();
    t.first.refuse();
    await settle();
    const second = t.latest();
    // Refused again within the minute: the links aren't the trouble.
    vi.advanceTimersByTime(5_000);
    second.refuse();
    await settle();
    expect(t.renew).toHaveBeenCalledTimes(1);
    expect(t.latest()).toBe(second);
    expect(t.errors).toEqual(['The audiobook stopped loading. Press Play to try again.']);
    expect(t.player.getState().playing).toBe(false);
    expect(t.player.getState().waiting).toBe(false);
    // Play is the way to try again, with new links.
    t.player.play();
    await settle();
    expect(t.renew).toHaveBeenCalledTimes(2);
    expect(t.latest().sources[0]).toBe('/files/a?k=3');
    expect(t.latest().playing).toBe(true);
  });

  it('shows the error at once when the audiobook has only just been loaded', async () => {
    const t = await listening({ listened: 20_000 });
    t.first.refuse();
    await settle();
    expect(t.renew).not.toHaveBeenCalled();
    expect(t.errors).toHaveLength(1);
  });

  it('shows the error when there is no way to get new links', async () => {
    const t = await listening({ renew: false });
    t.first.refuse();
    await settle();
    expect(FakePlaylist.all).toHaveLength(1);
    expect(t.errors).toEqual(['The audiobook stopped loading. Press Play to try again.']);
  });

  it('keeps the place and the old links when the server can’t be reached, and Play tries again', async () => {
    const t = await listening();
    t.server('fails');
    t.first.currentTime = 45;
    t.first.refuse();
    await settle();
    // A new player on the old links, at the same place: they are refused again, and this time it says so.
    const second = t.latest();
    expect(second.sources).toEqual(['/files/a?k=1', '/files/b?k=1']);
    expect([second.currentIndex, second.currentTime]).toEqual([1, 45]);
    second.refuse();
    await settle();
    expect(t.errors).toHaveLength(1);
    expect(t.player.getState().positionMs).toBe(10 * MINUTE + 45_000);
    t.server('links');
    t.player.play();
    await settle();
    expect(t.latest().sources[1]).toBe('/files/b?k=3');
    expect([t.latest().currentIndex, t.latest().currentTime]).toEqual([1, 45]);
    expect(t.latest().playing).toBe(true);
  });
});

describe('while new links are on their way', () => {
  it('a seek is where it goes on', async () => {
    const t = await listening();
    t.server('waits');
    t.first.refuse();
    await settle();
    await t.player.seekTo(3 * MINUTE);
    expect(t.player.getState().positionMs).toBe(3 * MINUTE);
    // The old player's last reports change nothing.
    t.first.report({ currentTime: 500 });
    expect(t.player.getState().positionMs).toBe(3 * MINUTE);
    await t.arrive();
    expect([t.latest().currentIndex, t.latest().currentTime]).toEqual([0, 180]);
    expect(t.latest().playing).toBe(true);
  });

  it('Pause means it comes back paused, and Play means playing', async () => {
    const t = await listening();
    t.server('waits');
    t.first.refuse();
    await settle();
    expect(t.player.getState().waiting).toBe(true);
    t.player.pause();
    expect(t.player.getState().waiting).toBe(false);
    await t.arrive();
    expect(t.latest().sources[0]).toBe('/files/a?k=2');
    expect(t.latest().playing).toBe(false);

    const u = await listening({ autoplay: false });
    u.server('waits');
    u.first.refuse();
    await settle();
    u.player.play();
    expect(u.player.getState().waiting).toBe(true);
    await u.arrive();
    expect(u.latest().playing).toBe(true);
  });

  it('signing out stops it for good', async () => {
    const t = await listening();
    t.server('waits');
    t.first.refuse();
    await settle();
    t.player.unload();
    await t.arrive();
    expect(FakePlaylist.all).toHaveLength(1);
    expect(t.first.released).toBe(true);
    expect(t.player.getState().idle).toBe(true);
  });

  it('another audiobook started in the meantime is left alone', async () => {
    const t = await listening();
    t.server('waits');
    t.first.refuse();
    await settle();
    await t.player.load([{ url: '/files/other?k=9', durationMs: MINUTE }], meta(9), {});
    const other = t.latest();
    await t.arrive();
    expect(t.latest()).toBe(other);
    expect(other.released).toBe(false);
    expect(other.lockScreen?.artworkUrl).toBe('/cover?k=9');
  });
});

describe('other trouble', () => {
  it('a lost connection is named, and isn’t taken for links that ran out', async () => {
    const t = await listening();
    t.first.playing = false;
    t.first.report({ isLoaded: false, error: { code: 2001 } });
    await settle();
    expect(t.renew).not.toHaveBeenCalled();
    expect(t.errors).toEqual(['Can’t reach your server. Press Play to try again.']);
    // Play loads it again; the links may have run out while it was away, so it asks for new ones.
    t.player.play();
    await settle();
    expect(t.renew).toHaveBeenCalledTimes(1);
    expect(t.latest().sources[0]).toBe('/files/a?k=2');
  });
});
