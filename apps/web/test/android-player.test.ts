import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import type { BookDetail, CarrelClient } from '@carrel/client';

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
  static loaded = true;
  sources: string[];
  currentIndex = 0;
  currentTime = 0;
  playbackRate = 1;
  playing = false;
  failOnSeek = false;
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
    this.currentTime = 0;
  }
  async seekTo(seconds: number) {
    this.currentTime = seconds;
    if (this.failOnSeek) {
      this.currentTime = 0; // Media3 can report zero during a failed load.
      this.disconnect();
    }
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
  get currentStatus(): Status {
    return {
      currentIndex: this.currentIndex,
      trackCount: this.sources.length,
      currentTime: this.currentTime,
      duration: 600,
      playing: this.playing,
      isBuffering: false,
      isLoaded: FakePlaylist.loaded,
      playbackRate: this.playbackRate,
      didJustFinish: false,
    };
  }
  report(over: Partial<Status> = {}) {
    const status = { ...this.currentStatus, ...over };
    for (const fn of this.listeners.get('playlistStatusUpdate') ?? []) fn(status as never);
  }
  /** The server refused a track: its link has run out (or was never good). */
  refuse() {
    this.playing = false;
    this.report({ isLoaded: false, error: { code: 2004 } });
  }
  disconnect() {
    this.playing = false;
    this.report({ isLoaded: false, error: { code: 2001 } });
  }
}

vi.mock('../../mobile/node_modules/expo-audio', () => ({
  createAudioPlaylist: (opts: { sources: { uri: string }[] }) => new FakePlaylist(opts),
  setAudioModeAsync: async () => {},
}));

const { ExpoAudioPlayer } = await import('../../mobile/src/audio/expoAudio');
const progressPlayer = new ExpoAudioPlayer();
vi.mock('../../mobile/src/audio/index', () => ({ player: progressPlayer }));
vi.mock('../../mobile/src/lib/storage', () => ({
  KEYS: { playbackRate: 'rate' },
  storage: { get: async () => null },
}));
const { playBook, setSleep, stopPlayback } = await import('../../mobile/src/audio/nowPlaying');

const MINUTE = 60_000;
/** Two tracks of ten minutes, with links numbered by how often they were asked for. */
const tracks = (n: number) => [
  { url: `/files/a?k=${n}`, startMs: 0, durationMs: 10 * MINUTE },
  { url: `/files/b?k=${n}`, startMs: 10 * MINUTE, durationMs: 10 * MINUTE },
];
const meta = (n: number) => ({ title: 'A book', artist: 'Chapter 1', artworkUrl: `/cover?k=${n}` });

/** A player that has played for `listened`, with the server ready to give new links. */
async function listening(
  opts: {
    listened?: number;
    autoplay?: boolean;
    renew?: boolean;
    beforeReconnect?: (since: number) => Promise<number | undefined>;
  } = {},
) {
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
    beforeReconnect: opts.beforeReconnect,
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

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => (resolve = done));
  return { promise, resolve };
}

let connected = true;
let status = 200;
const head = vi.fn(async (_url: string, _init: RequestInit) => {
  if (!connected) throw new TypeError('offline');
  return new Response(null, { status });
});

beforeEach(() => {
  FakePlaylist.all = [];
  FakePlaylist.loaded = true;
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-06-01T08:00:00Z'));
  connected = true;
  status = 200;
  head.mockClear();
  vi.stubGlobal('fetch', head);
});
afterEach(() => {
  void stopPlayback(false);
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('saving the listening place across a drop', () => {
  type Request = Parameters<CarrelClient['putProgress']>[1];
  type Place = Awaited<ReturnType<CarrelClient['putProgress']>>;
  function library() {
    let place: Place | null = null;
    const put = vi.fn(async (id: string, body: Request) => {
      if (!connected) throw new TypeError('offline');
      if (!place || place.updatedAt <= body.clientUpdatedAt) {
        place = {
          editionId: id,
          locator: body.locator,
          fraction: body.fraction,
          label: body.label,
          updatedAt: body.clientUpdatedAt,
        };
      }
      return place;
    });
    const get = vi.fn(async () => place);
    const client = {
      putProgress: put,
      progress: get,
      audioLinks: async () => ({ tracks: tracks(1), durationMs: 20 * MINUTE, chapters: [] }),
    } as unknown as CarrelClient;
    return { place: () => place, put, get, client };
  }
  const book: Pick<BookDetail, 'id' | 'title' | 'editions' | 'authors' | 'coverColor'> = {
    id: 'b',
    title: 'Test book',
    authors: [],
    coverColor: '#000000',
    editions: [
      {
        id: 'a',
        kind: 'audiobook',
        format: 'm4b',
        title: 'Test book',
        narrators: [],
        sizeBytes: 100,
        files: [],
      },
    ],
  };

  it('saves the offline seek with its original time and recognizes it after a second drop', async () => {
    const lib = library();
    await playBook(lib.client, book, { editionId: 'a' });
    const first = FakePlaylist.all.at(-1)!;
    first.currentTime = 30;
    first.report();
    connected = false;
    first.disconnect();
    await vi.advanceTimersByTimeAsync(5000);
    await progressPlayer.seekTo(145_123);
    const when = new Date().toISOString();
    await vi.advanceTimersByTimeAsync(3000);
    connected = true;
    progressPlayer.retryConnection();
    await settle();
    const second = FakePlaylist.all.at(-1)!;
    expect(lib.place()).toMatchObject({ locator: { audioMs: 145_123 }, updatedAt: when });
    second.disconnect();
    progressPlayer.retryConnection();
    await settle();
    expect(FakePlaylist.all.at(-1)?.playing).toBe(true);
    expect(progressPlayer.getState().positionMs).toBe(145_123);
  });

  it('cancels the old account’s retries and saves the next account’s place', async () => {
    const old = library();
    await playBook(old.client, book, { editionId: 'a', autoplay: false });
    connected = false;
    await progressPlayer.seekTo(30_000);
    await settle();
    expect(old.put).toHaveBeenCalledTimes(1);
    await stopPlayback(false);
    const next = library();
    await playBook(next.client, book, { editionId: 'a', autoplay: false });
    expect(progressPlayer.getState().positionMs).toBe(0);
    await progressPlayer.seekTo(10_000);
    await settle();
    connected = true;
    await vi.advanceTimersByTimeAsync(15_000);
    expect(old.put).toHaveBeenCalledTimes(1);
    expect(next.place()?.locator.audioMs).toBe(10_000);
  });

  it('flushes an offline seek when Stop and close beats the next player retry', async () => {
    const lib = library();
    await playBook(lib.client, book, { editionId: 'a' });
    connected = false;
    FakePlaylist.all.at(-1)!.disconnect();
    await progressPlayer.seekTo(145_123);
    const when = new Date().toISOString();
    connected = true;
    await stopPlayback();
    expect(progressPlayer.getState().idle).toBe(true);
    expect(lib.place()).toMatchObject({ locator: { audioMs: 145_123 }, updatedAt: when });
  });

  it('retains the listening place when the server is still unreachable at close', async () => {
    const lib = library();
    await playBook(lib.client, book, { editionId: 'a' });
    connected = false;
    FakePlaylist.all.at(-1)!.disconnect();
    await progressPlayer.seekTo(145_123);
    const when = new Date().toISOString();
    await stopPlayback();
    expect(progressPlayer.getState().idle).toBe(true);
    expect(lib.place()).toBeNull();
    connected = true;
    await playBook(lib.client, book, { editionId: 'a', autoplay: false });
    expect(progressPlayer.getState().positionMs).toBe(145_123);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(lib.place()).toMatchObject({ locator: { audioMs: 145_123 }, updatedAt: when });
  });

  it('keeps a newer device’s place when closing after an offline seek', async () => {
    const lib = library();
    await playBook(lib.client, book, { editionId: 'a' });
    FakePlaylist.all.at(-1)!.disconnect();
    vi.setSystemTime(Date.now() + 100);
    await lib.client.putProgress('a', {
      locator: { editionId: 'a', audioMs: 934_567 },
      fraction: 0.75,
      label: 'Part 2',
      clientUpdatedAt: new Date().toISOString(),
    });
    vi.setSystemTime(Date.now() + 100);
    await progressPlayer.seekTo(145_123);
    await stopPlayback();
    expect(lib.put).toHaveBeenCalledTimes(1);
    expect(lib.place()?.locator.audioMs).toBe(934_567);
  });

  it('saves a manual seek during a playback error with the time it was chosen', async () => {
    const lib = library();
    await playBook(lib.client, book, { editionId: 'a', autoplay: false });
    FakePlaylist.all.at(-1)!.refuse();
    expect(progressPlayer.getState().error).toBeTruthy();
    vi.setSystemTime(Date.now() + 100);
    await lib.client.putProgress('a', {
      locator: { editionId: 'a', audioMs: 100_000 },
      fraction: 0.1,
      label: 'Part 1',
      clientUpdatedAt: new Date().toISOString(),
    });
    vi.setSystemTime(Date.now() + 100);
    const when = new Date().toISOString();
    await progressPlayer.seekTo(200_000);
    await stopPlayback();
    expect(lib.place()).toMatchObject({ locator: { audioMs: 200_000 }, updatedAt: when });
  });

  it('keeps the new player’s pending save when reopening the same edition', async () => {
    const lib = library();
    await playBook(lib.client, book, { editionId: 'a', autoplay: false });
    FakePlaylist.all.at(-1)!.disconnect();
    const request = deferred<Place>();
    lib.get.mockImplementationOnce(() => request.promise);
    progressPlayer.retryConnection();
    await settle();
    vi.setSystemTime(Date.now() + 100);
    const remote = {
      editionId: 'a',
      locator: { editionId: 'a', audioMs: 100_000 },
      fraction: 0.1,
      label: 'Part 1',
      updatedAt: new Date().toISOString(),
    };
    await stopPlayback();
    await playBook(lib.client, book, { editionId: 'a', autoplay: false });
    connected = false;
    vi.setSystemTime(Date.now() + 100);
    await progressPlayer.seekTo(200_000);
    await settle();
    request.resolve(remote);
    await settle();
    connected = true;
    await vi.advanceTimersByTimeAsync(15_000);
    expect(lib.place()?.locator.audioMs).toBe(200_000);
  });

  it('honors the sleep timer while reconciliation is waiting for progress', async () => {
    const lib = library();
    await playBook(lib.client, book, { editionId: 'a' });
    setSleep({ mode: 'minutes', endsAt: Date.now() + MINUTE, minutes: 1 });
    const request = deferred<null>();
    lib.get.mockImplementationOnce(() => request.promise);
    FakePlaylist.all.at(-1)!.disconnect();
    progressPlayer.retryConnection();
    await settle();
    await vi.advanceTimersByTimeAsync(MINUTE);
    request.resolve(null);
    await settle();
    expect(FakePlaylist.all.at(-1)?.playing).toBe(false);
  });

  it('saves and stays paused when the sleep timer ends before the connection comes back', async () => {
    const lib = library();
    await playBook(lib.client, book, { editionId: 'a' });
    const first = FakePlaylist.all.at(-1)!;
    first.currentTime = 18;
    first.report();
    setSleep({ mode: 'minutes', endsAt: Date.now() + MINUTE, minutes: 1 });
    connected = false;
    first.disconnect();
    await vi.advanceTimersByTimeAsync(MINUTE);
    connected = true;
    progressPlayer.retryConnection();
    await settle();
    expect(FakePlaylist.all.at(-1)?.playing).toBe(false);
    expect(lib.place()?.locator.audioMs).toBe(18_000);
  });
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

describe('a dropped connection', () => {
  describe.each(['file probe', 'link renewal', 'foreground progress', 'native progress'] as const)(
    'while waiting for %s',
    (stage) => {
      it.each(['play', 'pause', 'seek', 'close'] as const)(
        'honors %s before the answer',
        async (action) => {
          const response = deferred<Response>();
          const place = deferred<number | undefined>();
          const reconcile = vi.fn(async (): Promise<number | undefined> => undefined);
          if (stage.endsWith('progress')) reconcile.mockImplementationOnce(() => place.promise);
          if (stage === 'file probe') head.mockImplementationOnce(() => response.promise);
          if (stage === 'link renewal')
            head.mockResolvedValueOnce(new Response(null, { status: 401 }));
          const t = await listening({ autoplay: action !== 'play', beforeReconnect: reconcile });
          if (stage === 'link renewal') t.server('waits');
          if (stage === 'native progress') {
            t.player.setBackgrounded(true);
            FakePlaylist.loaded = false;
          }
          t.first.disconnect();
          t.player.retryConnection();
          await settle();
          if (stage === 'native progress') {
            FakePlaylist.loaded = true;
            t.latest().report();
          }
          if (action === 'play') t.player.play();
          if (action === 'pause') t.player.pause();
          if (action === 'seek') await t.player.seekTo(200_000);
          if (action === 'close') t.player.unload();
          // A seek makes the old answer obsolete, even if it carries a server place.
          place.resolve(action === 'seek' ? 100_000 : undefined);
          response.resolve(new Response(null, { status: 200 }));
          await t.arrive();
          if (action === 'close') expect(t.player.getState().idle).toBe(true);
          else if (action === 'seek') expect(t.player.getState().positionMs).toBe(200_000);
          else expect(t.latest().playing).toBe(action === 'play');
        },
      );
    },
  );

  it('keeps a system Pause after system Play during native reconciliation', async () => {
    const place = deferred<undefined>();
    const t = await listening({ beforeReconnect: () => place.promise });
    t.player.setBackgrounded(true);
    FakePlaylist.loaded = false;
    t.first.disconnect();
    await settle();
    const replacement = t.latest();
    FakePlaylist.loaded = true;
    replacement.report();
    replacement.play();
    replacement.report();
    vi.setSystemTime(Date.now() + 5_000);
    replacement.currentTime += 5;
    replacement.pause();
    replacement.report();
    place.resolve(undefined);
    await settle();
    expect(replacement.playing).toBe(false);
    expect(t.player.getState()).toMatchObject({
      playing: false,
      waiting: false,
      positionMs: 725_000,
      positionUpdatedAt: Date.now(),
    });
  });

  it('uses native load events while the screen is locked and JS timers are suspended', async () => {
    const saved = vi.fn(async () => undefined);
    const t = await listening({ beforeReconnect: saved });
    t.player.setBackgrounded(true);
    FakePlaylist.loaded = false;
    t.first.disconnect();
    await settle();
    const attempt = t.latest();
    expect(attempt).not.toBe(t.first);
    expect(attempt.playing).toBe(false);
    // Native failures may be quick. Move the clock without running any JS timers.
    vi.setSystemTime(Date.now() + 500);
    attempt.disconnect();
    await settle();
    const next = t.latest();
    expect(next).not.toBe(attempt);
    vi.setSystemTime(Date.now() + 500);
    next.disconnect();
    await settle();
    const ready = t.latest();
    expect(ready).not.toBe(next);
    expect(ready.playing).toBe(false);
    FakePlaylist.loaded = true;
    ready.report();
    await settle();
    expect(ready.playing).toBe(true);
    expect(ready.currentTime).toBe(120);
    expect(saved).toHaveBeenCalledTimes(1);
    expect(head).not.toHaveBeenCalled();
  });

  it('pauses the native player if another device wins while Play is pending', async () => {
    let adopt!: (position: number) => void;
    const t = await listening({
      beforeReconnect: () => new Promise((resolve) => (adopt = resolve)),
    });
    t.player.setBackgrounded(true);
    FakePlaylist.loaded = false;
    t.first.disconnect();
    await settle();
    const replacement = t.latest();
    FakePlaylist.loaded = true;
    replacement.report();
    t.player.play();
    expect(replacement.playing).toBe(false);
    replacement.play(); // Lock-screen Play reaches Media3 directly.
    replacement.report();
    adopt(934_567);
    await settle();
    replacement.report();
    expect(replacement.playing).toBe(false);
    expect(t.player.getState()).toMatchObject({ playing: false, positionMs: 934_567 });
  });

  it.each([5000, 3 * MINUTE])('goes on at the held place after %i ms offline', async (duration) => {
    const saved = vi.fn(async () => undefined);
    const t = await listening({ beforeReconnect: saved });
    t.first.currentTime = 167.341;
    t.first.report();
    connected = false;
    t.first.disconnect();
    expect(t.player.getState()).toMatchObject({
      positionMs: 10 * MINUTE + 167_341,
      reconnecting: true,
      waiting: true,
    });
    await vi.advanceTimersByTimeAsync(duration);
    expect(FakePlaylist.all).toHaveLength(1);
    expect(head.mock.calls.length).toBeGreaterThan(0);
    connected = true;
    for (let i = 0; i < 16 && t.latest() === t.first; i++) await vi.advanceTimersByTimeAsync(1000);
    const now = t.latest();
    expect([now.currentIndex, now.currentTime, now.playing]).toEqual([1, 167.341, true]);
    expect(saved).toHaveBeenCalledTimes(1);
    expect(t.renew).not.toHaveBeenCalled();
    expect(now.lockScreen?.artworkUrl).toBe('/cover?k=1');
    now.report();
    expect(t.player.getState().reconnecting).toBe(false);
  });

  it('holds the target when the download fails during a seek', async () => {
    const t = await listening();
    connected = false;
    t.first.failOnSeek = true;
    await t.player.seekTo(745_125);
    expect(t.player.getState().positionMs).toBe(745_125);
    connected = true;
    await vi.advanceTimersByTimeAsync(1_000);
    expect([t.latest().currentIndex, t.latest().currentTime]).toEqual([1, 145.125]);
    expect(t.latest().playing).toBe(true);
  });

  it('starts the file that failed at the part change, and still reaches the end of the book', async () => {
    const p = new ExpoAudioPlayer();
    await p.load(tracks(1), meta(1), { autoplay: true });
    const first = FakePlaylist.all.at(-1)!;
    first.currentTime = 599.5;
    first.report();
    connected = false;
    first.skipTo(1);
    first.disconnect();
    expect(p.getState().positionMs).toBe(10 * MINUTE);
    connected = true;
    await vi.advanceTimersByTimeAsync(1_000);
    const next = FakePlaylist.all.at(-1)!;
    expect([next.currentIndex, next.currentTime, next.playing]).toEqual([1, 0, true]);
    next.currentTime = 600;
    next.playing = false;
    next.report({ didJustFinish: true });
    next.report();
    expect(p.getState()).toMatchObject({ ended: true, positionMs: 20 * MINUTE, playing: false });
  });

  it('prepares a paused player when Pause was pressed while offline', async () => {
    const t = await listening();
    connected = false;
    t.first.disconnect();
    await vi.advanceTimersByTimeAsync(5_000);
    t.player.pause();
    expect(t.player.getState().waiting).toBe(false);
    connected = true;
    await vi.advanceTimersByTimeAsync(8_000);
    const ready = t.latest();
    expect(ready).not.toBe(t.first);
    expect(ready.playing).toBe(false);
    // A system Play acts on the ready native playlist.
    ready.play();
    ready.report();
    expect(t.player.getState()).toMatchObject({ playing: true, reconnecting: false });
  });

  it('opens at the other device’s newer place without playing', async () => {
    const t = await listening({ beforeReconnect: async () => 234_567 });
    t.first.disconnect();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(t.latest().currentTime).toBe(234.567);
    expect(t.latest().currentIndex).toBe(0);
    expect(t.latest().playing).toBe(false);
  });

  it('stops retrying after a long outage and Play tries again', async () => {
    const t = await listening();
    connected = false;
    t.first.disconnect();
    await vi.advanceTimersByTimeAsync(6 * MINUTE);
    expect(t.renew).not.toHaveBeenCalled();
    expect(t.errors).toEqual(['Can’t reach your server. Press Play to try again.']);
    connected = true;
    t.player.play();
    await settle();
    expect(t.renew).toHaveBeenCalledTimes(1);
    expect(t.latest().sources[0]).toBe('/files/a?k=2');
  });

  it('stops checking when the file can’t be played or the sign-in ended', async () => {
    const t = await listening({ renew: false });
    status = 404;
    t.first.disconnect();
    await vi.advanceTimersByTimeAsync(MINUTE);
    expect(head).toHaveBeenCalledTimes(1);
    expect(t.player.getState().error).toBe('This audiobook couldn’t be played.');
    const u = await listening({ renew: false });
    status = 401;
    u.first.disconnect();
    await vi.advanceTimersByTimeAsync(MINUTE);
    expect(head).toHaveBeenCalledTimes(2);
    expect(u.player.getState().error).toBe('Sign in again to keep listening.');
  });

  it('plays an on-device file without asking the server', async () => {
    connected = false;
    const player = new ExpoAudioPlayer();
    await player.load([{ url: 'file:///fictional/book.m4b', durationMs: MINUTE }], meta(1), {
      autoplay: true,
    });
    const tile = FakePlaylist.all.at(-1)!;
    tile.report();
    await player.seekTo(27_000);
    tile.report();
    expect(player.getState()).toMatchObject({ playing: true, positionMs: 27_000, error: null });
    expect(head).not.toHaveBeenCalled();
  });
});
