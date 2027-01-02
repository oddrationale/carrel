import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import {
  API_LEVEL,
  API_LEVEL_HEADER,
  type AudioResponse,
  type BookDetail,
  type CarrelClient,
} from '@carrel/client';
import { later } from '../../mobile/src/lib/later';
import { openPhone, type Phone } from '../../mobile/src/offline/phone';
import { folderDisk, type FolderDisk } from './folder-disk';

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
/** What the phone keeps for the player. */
const keeps = vi.hoisted(() => new Map<string, string>());
vi.mock('../../mobile/src/lib/storage', () => ({
  KEYS: { playbackRate: 'rate', skipBack: 'back', skipForward: 'forward' },
  storage: {
    get: async (key: string) => keeps.get(key) ?? null,
    getNow: (key: string) => keeps.get(key) ?? null,
    set: async (key: string, value: string) => void keeps.set(key, value),
    setJSON: async (key: string, value: unknown) => void keeps.set(key, JSON.stringify(value)),
    remove: async (key: string) => void keeps.delete(key),
  },
}));
vi.mock('../../mobile/node_modules/react-native', () => ({
  AppState: { addEventListener: (_: string, tell: (s: string) => void) => void screens.add(tell) },
}));
/** Who hears that the app goes to the background, or comes back. */
const screens = vi.hoisted(() => new Set<(state: string) => void>());
/** What is on the phone, and the audiobooks that are downloaded. */
let disk: FolderDisk;
let phone: Phone;
const copies = new Map<string, { audio: AudioResponse; files: { id: string; uri: string }[] }>();
/** The audiobook as the server has it, when that isn't what is on the phone. */
let onServer: AudioResponse | null = null;
const held = new Map<string, number>();
/** Who hears that a download got further. */
const downloads = new Set<() => void>();
const { msOf, placeAt, playBook, setOnListenedElsewhere, setSleep, stopPlayback, stopStreaming } =
  await import('../../mobile/src/audio/nowPlaying');

/** Whoever signs in on this phone. The one before is gone then. */
function signIn(client: CarrelClient, who = 'ishmael') {
  if (phone.closed || phone.userId !== who) {
    phone.close();
    phone = openPhone({ disk, userId: who });
    vi.spyOn(phone.downloads, 'copy').mockImplementation((id) => (copies.get(id) ?? null) as never);
    vi.spyOn(phone.downloads, 'subscribe').mockImplementation((tell) => {
      downloads.add(tell);
      return () => void downloads.delete(tell);
    });
    vi.spyOn(phone.downloads, 'cover').mockImplementation(() => 'file:///phone/cover');
    vi.spyOn(phone.downloads, 'hold').mockImplementation((id) => {
      held.set(id, (held.get(id) ?? 0) + 1);
      return () => void held.set(id, held.get(id)! - 1);
    });
  }
  const none = async () => Promise.reject(new TypeError('offline'));
  const remote = {
    server: 'https://a',
    headers: () => ({}),
    addressOf: (id: string) => id,
    book: none,
    audio: none,
    file: none,
    download: none,
    cover: none,
    ended: () => {},
  };
  phone.connect({ client, url: 'https://a', remote });
  return { client, phone };
}
const signOut = () => void phone.signOut();

const MINUTE = 60_000;
/** Two tracks of ten minutes, with links numbered by how often they were asked for. */
const tracks = (n: number) => [
  { fileId: 'one', url: `/files/a?k=${n}`, startMs: 0, durationMs: 10 * MINUTE },
  { fileId: 'two', url: `/files/b?k=${n}`, startMs: 10 * MINUTE, durationMs: 10 * MINUTE },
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
/** What the server itself says. Without this header it is from something in between. */
const carrels = { headers: { [API_LEVEL_HEADER]: String(API_LEVEL) } };
let between: ResponseInit | undefined;
const head = vi.fn(async (_url: string, _init: RequestInit) => {
  if (!connected) throw new TypeError('offline');
  return new Response(null, between ?? { status, ...carrels });
});

beforeEach(() => {
  disk = folderDisk();
  phone = openPhone({ disk, userId: null });
  FakePlaylist.all = [];
  FakePlaylist.loaded = true;
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-06-01T08:00:00Z'));
  connected = true;
  status = 200;
  between = undefined;
  head.mockClear();
  vi.stubGlobal('fetch', head);
});
afterEach(() => {
  signOut();
  disk.end();
  copies.clear();
  keeps.clear();
  onServer = null;
  held.clear();
  setOnListenedElsewhere(null);
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** An audiobook of these files, with their minutes. */
const recording = (...files: [string, number][]) => {
  let startMs = 0;
  const parts = files.map(([fileId, minutes]) => {
    const track = { fileId, url: '', startMs, durationMs: minutes * MINUTE };
    startMs += track.durationMs;
    return track;
  });
  return { tracks: parts, durationMs: startMs, chapters: [] } as unknown as AudioResponse;
};
type Request = Parameters<CarrelClient['putProgress']>[1];
type Place = Awaited<ReturnType<CarrelClient['putProgress']>>;
/** A server for whoever signs in now. */
function library(who = 'ishmael') {
  let place: Place | null = null;
  const answer = () => {
    if (!connected) throw new TypeError('offline');
    phone.clock.heard(Date.now());
  };
  const put = vi.fn(async (id: string, body: Request) => {
    answer();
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
  const get = vi.fn(async () => {
    answer();
    return place;
  });
  const audio = vi.fn(async () => {
    answer();
    return onServer ?? copies.get('a')?.audio ?? recording(['one', 10], ['two', 10]);
  });
  const client = {
    putProgress: put,
    progress: get,
    audio,
    audioLinks: async () => ({ tracks: tracks(1), durationMs: 20 * MINUTE, chapters: [] }),
  } as unknown as CarrelClient;
  const on = signIn(client, who);
  return { ...on, place: () => place, put, get, audio };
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

describe('saving the listening place across a drop', () => {
  it('saves the offline seek with its original time and recognizes it after a second drop', async () => {
    const lib = library();
    await playBook(lib, book, { editionId: 'a' });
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
    await playBook(old, book, { editionId: 'a', autoplay: false });
    connected = false;
    await progressPlayer.seekTo(30_000);
    FakePlaylist.all.at(-1)!.report();
    await settle();
    expect(old.audio).toHaveBeenCalledTimes(1);
    signOut();
    const next = library('queequeg');
    connected = true;
    await playBook(next, book, { editionId: 'a', autoplay: false });
    connected = false;
    expect(progressPlayer.getState().positionMs).toBe(0);
    await progressPlayer.seekTo(10_000);
    FakePlaylist.all.at(-1)!.report();
    await settle();
    connected = true;
    await vi.advanceTimersByTimeAsync(20_000);
    expect(old.audio).toHaveBeenCalledTimes(1);
    expect(old.put).not.toHaveBeenCalled();
    expect(next.place()?.locator.audioMs).toBe(10_000);
  });

  it('flushes an offline seek when Stop and close beats the next player retry', async () => {
    const lib = library();
    await playBook(lib, book, { editionId: 'a' });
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
    await playBook(lib, book, { editionId: 'a' });
    connected = false;
    FakePlaylist.all.at(-1)!.disconnect();
    await progressPlayer.seekTo(145_123);
    const when = new Date().toISOString();
    await stopPlayback();
    expect(progressPlayer.getState().idle).toBe(true);
    expect(lib.place()).toBeNull();
    connected = true;
    await playBook(lib, book, { editionId: 'a', autoplay: false });
    expect(progressPlayer.getState().positionMs).toBe(145_123);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(lib.place()).toMatchObject({ locator: { audioMs: 145_123 }, updatedAt: when });
  });

  it('keeps a newer device’s place when closing after an offline seek', async () => {
    const lib = library();
    await playBook(lib, book, { editionId: 'a' });
    FakePlaylist.all.at(-1)!.disconnect();
    vi.advanceTimersByTime(100);
    await lib.client.putProgress('a', {
      locator: { editionId: 'a', audioMs: 934_567 },
      fraction: 0.75,
      label: 'Part 2',
      clientUpdatedAt: new Date().toISOString(),
    });
    vi.advanceTimersByTime(100);
    await progressPlayer.seekTo(145_123);
    await stopPlayback();
    expect(lib.put).toHaveBeenCalledTimes(1);
    expect(lib.place()?.locator.audioMs).toBe(934_567);
  });

  it('saves a manual seek during a playback error with the time it was chosen', async () => {
    const lib = library();
    await playBook(lib, book, { editionId: 'a', autoplay: false });
    FakePlaylist.all.at(-1)!.refuse();
    expect(progressPlayer.getState().error).toBeTruthy();
    vi.advanceTimersByTime(100);
    await lib.client.putProgress('a', {
      locator: { editionId: 'a', audioMs: 100_000 },
      fraction: 0.1,
      label: 'Part 1',
      clientUpdatedAt: new Date().toISOString(),
    });
    vi.advanceTimersByTime(100);
    const when = new Date().toISOString();
    await progressPlayer.seekTo(200_000);
    await stopPlayback();
    expect(lib.place()).toMatchObject({ locator: { audioMs: 200_000 }, updatedAt: when });
  });

  it('keeps the new player’s pending save when reopening the same edition', async () => {
    const lib = library();
    await playBook(lib, book, { editionId: 'a', autoplay: false });
    FakePlaylist.all.at(-1)!.disconnect();
    const request = deferred<Place>();
    lib.get.mockImplementationOnce(() => request.promise);
    progressPlayer.retryConnection();
    await settle();
    vi.advanceTimersByTime(100);
    const remote = {
      editionId: 'a',
      locator: { editionId: 'a', audioMs: 100_000 },
      fraction: 0.1,
      label: 'Part 1',
      updatedAt: new Date().toISOString(),
    };
    await stopPlayback();
    await playBook(lib, book, { editionId: 'a', autoplay: false });
    connected = false;
    vi.advanceTimersByTime(100);
    await progressPlayer.seekTo(200_000);
    FakePlaylist.all.at(-1)!.report();
    await settle();
    request.resolve(remote);
    await settle();
    connected = true;
    await vi.advanceTimersByTimeAsync(20_000);
    expect(lib.place()?.locator.audioMs).toBe(200_000);
  });

  it('honors the sleep timer while reconciliation is waiting for progress', async () => {
    const lib = library();
    await playBook(lib, book, { editionId: 'a' });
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
    await playBook(lib, book, { editionId: 'a' });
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

describe('a jump in a stream', () => {
  /** Playing at 0:30. Then someone listens on another device, up to 15:34. */
  const elsewhere = async () => {
    const lib = library();
    await playBook(lib, book, { editionId: 'a' });
    const player = FakePlaylist.all.at(-1)!;
    player.currentTime = 30;
    player.report();
    await settle();
    vi.advanceTimersByTime(100);
    await lib.client.putProgress('a', {
      locator: { editionId: 'a', audioMs: 934_567 },
      fraction: 0.75,
      label: 'Part 2',
      clientUpdatedAt: new Date().toISOString(),
    });
    lib.put.mockClear();
    vi.advanceTimersByTime(100);
    return { lib, player };
  };
  const reconnect = async () => {
    progressPlayer.retryConnection();
    await settle();
  };

  it('is kept at once, and sent when the player is there', async () => {
    const { lib, player } = await elsewhere();
    await progressPlayer.seekTo(145_000);
    const when = new Date().toISOString();
    expect(phone.lastPlace('a')).toMatchObject({ locator: { audioMs: 145_000 } });
    player.report({ isBuffering: true });
    // (Nor when the app goes to the background meanwhile, or something else sends what waits.)
    for (const tell of screens) tell('background');
    await settle();
    expect(lib.put).not.toHaveBeenCalled();
    vi.advanceTimersByTime(2000);
    player.report();
    await settle();
    expect(lib.place()).toMatchObject({ locator: { audioMs: 145_000 }, updatedAt: when });
  });

  it.each([
    ['in the app', () => progressPlayer.seekTo(145_000)],
    [
      'on the lock screen',
      async () => {
        const player = FakePlaylist.all.at(-1)!;
        player.currentTime = 145;
        player.report({ isBuffering: true });
      },
    ],
  ])('%s, after the connection was lost, leaves a later place alone', async (_, jump) => {
    const { lib, player } = await elsewhere();
    await jump();
    // Whatever sends what waits.
    phone.wake();
    await settle();
    vi.advanceTimersByTime(5000);
    player.disconnect();
    await settle();
    await reconnect();
    expect(lib.put).not.toHaveBeenCalled();
    expect(lib.place()?.locator.audioMs).toBe(934_567);
    expect(progressPlayer.getState()).toMatchObject({ positionMs: 934_567, playing: false });
  });

  it('leaves a later place alone after a restart too', async () => {
    const { lib, player } = await elsewhere();
    connected = false;
    player.disconnect();
    await progressPlayer.seekTo(145_000);
    await settle();
    disk.ended = true;
    phone.close();
    disk.restart();
    connected = true;
    const again = signIn(lib.client);
    expect(again.phone.lastPlace('a')).toMatchObject({ locator: { audioMs: 145_000 } });
    await settle();
    expect(lib.put).not.toHaveBeenCalled();
    expect(again.phone.unsent).toBe(0);
    expect(again.phone.lastPlace('a')).toMatchObject({ locator: { audioMs: 934_567 } });
  });

  it('isn’t sent any more once they have left', async () => {
    const { lib, player } = await elsewhere();
    connected = false;
    player.disconnect();
    await progressPlayer.seekTo(145_000);
    connected = true;
    const there = deferred<null>();
    lib.get.mockImplementationOnce(() => there.promise);
    phone.wake();
    await settle();
    library('queequeg');
    there.resolve(null);
    await settle();
    expect(lib.put).not.toHaveBeenCalled();
  });
});

describe('an audiobook on the phone', () => {
  /** Both parts are there. */
  const download = () => {
    copies.set('a', {
      audio: {
        editionId: 'a',
        durationMs: 20 * MINUTE,
        tracks: [
          { fileId: 'one', url: '', startMs: 0, durationMs: 10 * MINUTE },
          { fileId: 'two', url: '', startMs: 10 * MINUTE, durationMs: 10 * MINUTE },
        ],
        chapters: [
          { index: 0, title: 'Loomings', startMs: 0, endMs: 5 * MINUTE },
          { index: 1, title: 'The Carpet-Bag', startMs: 5 * MINUTE, endMs: 20 * MINUTE },
        ],
      } as unknown as AudioResponse,
      files: [
        { id: 'one', uri: 'file:///phone/one.mp3' },
        { id: 'two', uri: 'file:///phone/two.mp3' },
      ],
    });
    for (const tell of downloads) tell();
  };
  const latest = () => FakePlaylist.all.at(-1)!;
  /** As the player tells it, twice a second. */
  const listen = async (seconds: number) => {
    for (let i = 0; i < seconds * 2; i++) {
      await vi.advanceTimersByTimeAsync(500);
      latest().currentTime += 0.5;
      latest().report();
    }
  };
  /** What a start of the app finds: only what was written. */
  const onDisk = () => openPhone({ disk, userId: 'ishmael' }).lastPlace('a')!;
  /** Android ends the app: nothing more is written. */
  const restart = () => {
    disk.ended = true;
    phone.close();
    disk.restart();
  };

  it('runs what is due while it plays, where timers stand still', async () => {
    download();
    await playBook(library(), book, { editionId: 'a' });
    const timer = vi.spyOn(globalThis, 'setTimeout').mockReturnValue(0 as never);
    const ran = vi.fn();
    later(ran, 1500);
    timer.mockRestore();
    await listen(1);
    expect(ran).not.toHaveBeenCalled();
    await listen(1);
    expect(ran).toHaveBeenCalledOnce();
  });

  it('is listened to on a plane, and the place arrives afterwards', async () => {
    download();
    let lib = library();
    connected = false;
    const started = playBook(lib, book, { editionId: 'a' });
    // (Nothing to wait for.)
    expect(latest().sources).toEqual(['file:///phone/one.mp3', 'file:///phone/two.mp3']);
    expect(latest().lockScreen).toMatchObject({
      artist: 'Loomings',
      artworkUrl: 'file:///phone/cover',
    });
    await started;
    await listen(30);
    // Android can end the app at any moment.
    expect(onDisk().locator.audioMs).toBeGreaterThanOrEqual(19_000);
    await progressPlayer.seekTo(12 * MINUTE);
    expect(onDisk()).toMatchObject({
      locator: { audioMs: 12 * MINUTE },
      label: 'The Carpet-Bag',
    });
    // Back, on purpose.
    await progressPlayer.seekTo(6 * MINUTE);
    const when = new Date().toISOString();
    progressPlayer.pause();
    latest().report();
    await settle();

    restart();
    lib = library();
    await vi.advanceTimersByTimeAsync(MINUTE);
    await playBook(lib, book, { editionId: 'a', autoplay: false });
    expect(progressPlayer.getState().positionMs).toBe(6 * MINUTE);
    expect(lib.place()).toBeNull();
    // The download is removed. The place isn't.
    copies.clear();
    await stopPlayback(false);
    connected = true;
    phone.wake();
    await settle();
    expect(lib.place()).toMatchObject({ locator: { audioMs: 6 * MINUTE }, updatedAt: when });
    expect(phone.unsent).toBe(0);

    restart();
    connected = false;
    download();
    await playBook(library(), book, { editionId: 'a', autoplay: false });
    expect(progressPlayer.getState().positionMs).toBe(6 * MINUTE);
  });

  it('doesn’t ask for the server every ten seconds while there is none', async () => {
    download();
    const lib = library();
    connected = false;
    await playBook(lib, book, { editionId: 'a' });
    await listen(9 * 60);
    expect(onDisk().locator.audioMs).toBeGreaterThan(8.5 * MINUTE);
    expect(lib.put.mock.calls.length + lib.get.mock.calls.length).toBeLessThan(10);
  });

  it('keeps the place when the app goes to the background', async () => {
    download();
    await playBook(library(), book, { editionId: 'a' });
    await listen(3);
    for (const tell of screens) tell('background');
    expect(onDisk().locator.audioMs).toBe(3000);
  });

  it('starts at the phone’s place, and offers a later one from another device', async () => {
    download();
    const lib = library();
    await lib.client.putProgress('a', {
      locator: { editionId: 'a', audioMs: 15 * MINUTE },
      fraction: 0.75,
      label: 'The Carpet-Bag',
      clientUpdatedAt: new Date().toISOString(),
    });
    const offers: [number | undefined, () => void][] = [];
    setOnListenedElsewhere((there, go) => offers.push([there.locator.audioMs, go]));
    await playBook(lib, book, { editionId: 'a' });
    expect(latest().currentIndex).toBe(0);
    await settle();
    expect(progressPlayer.getState().positionMs).toBe(0);
    expect(offers.map(([ms]) => ms)).toEqual([15 * MINUTE]);
    offers[0]![1]();
    await settle();
    expect(progressPlayer.getState().positionMs).toBe(15 * MINUTE);
    // Its own place is no news.
    await listen(20);
    await stopPlayback();
    await playBook(lib, book, { editionId: 'a' });
    await settle();
    expect(offers).toHaveLength(1);
  });

  it('takes over from the stream when the connection goes', async () => {
    const lib = library();
    await playBook(lib, book, { editionId: 'a' });
    expect(latest().sources[0]).toBe('/files/a?k=1');
    await listen(40);
    setSleep({ mode: 'minutes', endsAt: Date.now() + MINUTE, minutes: 1 });
    download();
    await listen(1);
    expect(latest().sources[0]).toBe('/files/a?k=1');
    connected = false;
    latest().disconnect();
    await settle();
    expect(latest().sources[0]).toBe('file:///phone/one.mp3');
    expect(latest().playing).toBe(true);
    expect(latest().currentTime).toBe(41);
    latest().report();
    expect(progressPlayer.getState()).toMatchObject({ reconnecting: false, error: null });
    // The sleep timer goes on too.
    await listen(61);
    expect(latest().playing).toBe(false);
  });

  it('takes over as soon as the stream has to wait, without an error from Android', async () => {
    await playBook(library(), book, { editionId: 'a' });
    download();
    await listen(30);
    // A connection that is there, but dead: nothing arrives, and nothing fails.
    latest().report({ isBuffering: true, playing: false });
    await settle();
    expect(latest().sources[0]).toBe('file:///phone/one.mp3');
    expect(latest().currentTime).toBe(30);
    expect(latest().playing).toBe(true);
  });

  it('takes over from a stream that was waiting already when the download got done', async () => {
    await playBook(library(), book, { editionId: 'a' });
    await listen(30);
    latest().report({ isBuffering: true, playing: false });
    await settle();
    expect(latest().sources[0]).toBe('/files/a?k=1');
    download();
    await settle();
    expect(latest().sources[0]).toBe('file:///phone/one.mp3');
    expect(latest().currentTime).toBe(30);
    // Only once.
    const players = FakePlaylist.all.length;
    latest().report({ isBuffering: true, playing: false });
    download();
    await settle();
    expect(FakePlaylist.all.length).toBe(players);
  });

  const stuck = () => latest().report({ isBuffering: true, playing: false });

  it.each([
    ['playing', false],
    ['paused', false],
    ['playing', true],
    ['paused', true],
  ])(
    'keeps the place when a link opens a passage in it: %s, on the phone: %s',
    async (how, here) => {
      const lib = library();
      if (here) download();
      await playBook(lib, book, { editionId: 'a' });
      await listen(30);
      if (how === 'paused') {
        progressPlayer.pause();
        latest().report();
      }
      await playBook(lib, book, { editionId: 'a', startAtMs: 12 * MINUTE, visit: true });
      latest().report();
      for (const tell of screens) tell('background');
      vi.advanceTimersByTime(60_000);
      await settle();
      expect(latest().playing).toBe(false);
      expect(progressPlayer.getState()).toMatchObject({ playing: false, positionMs: 12 * MINUTE });
      expect(lib.place()!.locator.audioMs).toBe(30_000);
      expect(phone.lastPlace('a')!.locator.audioMs).toBe(30_000);
      // From Play on, that is their place.
      progressPlayer.play();
      await listen(1);
      expect(lib.place()!.locator.audioMs).toBeGreaterThan(12 * MINUTE);
    },
  );

  it('does what was asked for just before it takes over', async () => {
    await playBook(library(), book, { editionId: 'a' });
    download();
    await listen(30);
    stuck();
    void progressPlayer.seekTo(12 * MINUTE);
    await settle();
    expect(latest().sources[0]).toBe('file:///phone/one.mp3');
    expect(progressPlayer.getState().positionMs).toBe(12 * MINUTE);

    await stopPlayback();
    copies.clear();
    await playBook(library(), book, { editionId: 'a', startAtMs: 30_000 });
    download();
    stuck();
    progressPlayer.pause();
    await settle();
    expect(latest().playing).toBe(false);
    expect(progressPlayer.getState()).toMatchObject({ playing: false, waiting: false });
    // And Play still finds the copy.
    latest().report({ isBuffering: true, playing: false });
    progressPlayer.play();
    await settle();
    expect(latest().sources[0]).toBe('file:///phone/one.mp3');
    expect(latest().playing).toBe(true);
  });

  it('stays paused when the chapter that was to be the last has just ended', async () => {
    const lib = library();
    lib.client.audioLinks = async () =>
      ({
        tracks: tracks(1),
        durationMs: 20 * MINUTE,
        chapters: [
          { index: 0, title: 'Loomings', startMs: 0, endMs: 5 * MINUTE },
          { index: 1, title: 'The Carpet-Bag', startMs: 5 * MINUTE, endMs: 20 * MINUTE },
        ],
      }) as never;
    await playBook(lib, book, { editionId: 'a', startAtMs: 5 * MINUTE - 1000 });
    setSleep({ mode: 'chapter' });
    download();
    latest().currentTime = 5 * 60 - 0.1;
    stuck();
    await settle();
    expect(latest().playing).toBe(false);
    expect(progressPlayer.getState()).toMatchObject({ playing: false, waiting: false });
  });

  it('takes over in the last second without starting the book again', async () => {
    await playBook(library(), book, { editionId: 'a', startAtMs: 15 * MINUTE });
    download();
    latest().currentTime = 599.5;
    stuck();
    await settle();
    expect(latest().sources[0]).toBe('file:///phone/one.mp3');
    expect(progressPlayer.getState().positionMs).toBe(20 * MINUTE - 500);
    // Whoever opens a finished book starts it again.
    await stopPlayback();
    await playBook(library(), book, { editionId: 'a', startAtMs: 20 * MINUTE });
    expect(progressPlayer.getState().positionMs).toBe(0);
  });

  it('takes over also after another book couldn’t be opened', async () => {
    const lib = library();
    const links = lib.client.audioLinks;
    lib.client.audioLinks = async (id) => {
      if (id === 'other') throw new TypeError('offline');
      return links(id);
    };
    await playBook(lib, book, { editionId: 'a' });
    await listen(30);
    const other = { ...book, id: 'o', editions: [{ ...book.editions[0]!, id: 'other' }] };
    await expect(playBook(lib, other)).rejects.toThrow('offline');
    download();
    stuck();
    await settle();
    expect(latest().sources[0]).toBe('file:///phone/one.mp3');
    expect(progressPlayer.getState().positionMs).toBe(30_000);
  });

  /** The audiobook on the server and on the phone changes: a new chapter of two minutes, or a new recording. */
  const change = (...files: [string, number][]) => {
    copies.set('a', {
      audio: recording(...files),
      files: files.map(([id]) => ({ id, uri: `file:///phone/${id}.mp3` })),
    });
    for (const tell of downloads) tell();
  };

  it('doesn’t take over with a copy that has other times', async () => {
    await playBook(library(), book, { editionId: 'a', startAtMs: 12 * MINUTE });
    change(['preface', 2], ['one', 10], ['two', 10]);
    stuck();
    await settle();
    expect(latest().sources[0]).toBe('/files/a?k=1');
    // Nor with the same files, when one is longer by now.
    change(['one', 11], ['two', 10]);
    stuck();
    await settle();
    expect(latest().sources[0]).toBe('/files/a?k=1');
  });

  it('keeps the place in the file when the audiobook changes while an older copy plays', async () => {
    download();
    let lib = library();
    await playBook(lib, book, { editionId: 'a', startAtMs: 12 * MINUTE });
    change(['preface', 2], ['one', 10], ['two', 10]);
    await listen(11);
    expect(latest().sources).toHaveLength(2);
    // To the server by the new times.
    expect(lib.place()!.locator.audioMs).toBeGreaterThan(14 * MINUTE + 9000);
    expect(lib.place()!.locator.audioMs).toBeLessThan(14 * MINUTE + 11_000);
    expect(lib.place()!.fraction).toBeCloseTo((14 * MINUTE + 10_000) / (22 * MINUTE), 2);
    expect(Object.keys(lib.place()!.locator).sort()).toEqual(['audioMs', 'editionId']);

    // The same without a connection and after a restart.
    connected = false;
    await listen(10);
    restart();
    lib = library();
    await playBook(lib, book, { editionId: 'a', autoplay: false });
    expect(latest().sources).toHaveLength(3);
    const at = progressPlayer.getState().positionMs;
    expect(at).toBeGreaterThan(14 * MINUTE + 15_000);
    expect(at).toBeLessThan(14 * MINUTE + 22_000);
  });

  describe('that is older than on the server', () => {
    const minute = () => progressPlayer.getState().positionMs / MINUTE;
    const minuteThere = (lib: ReturnType<typeof library>) => lib.place()!.locator.audioMs! / MINUTE;
    /** The app is started again, and the audiobook opened. */
    const reopen = async (lib = library()) => {
      restart();
      const next = { ...lib, ...signIn(lib.client) };
      await playBook(next, book, { editionId: 'a', autoplay: false });
      await settle();
      return next;
    };

    it('sends the place by the server’s times, and asks for those once', async () => {
      download();
      onServer = recording(['one-again', 13], ['two', 10]);
      const lib = library();
      await playBook(lib, book, { editionId: 'a', startAtMs: 12 * MINUTE });
      await listen(35);
      expect(lib.put.mock.calls.length).toBeGreaterThan(2);
      expect(lib.audio).toHaveBeenCalledOnce();
      expect(minuteThere(lib)).toBeCloseTo(15.5, 1);
      expect(lib.place()!.fraction).toBeCloseTo(15.5 / 23, 2);
      expect(Object.keys(lib.place()!.locator).sort()).toEqual(['audioMs', 'editionId']);
      await stopPlayback();

      // In the older copy it is still where they were, also in a chapter that was replaced. And so in the new one.
      await playBook(lib, book, { editionId: 'a' });
      expect(minute()).toBeCloseTo(12.6, 1);
      await progressPlayer.seekTo(4 * MINUTE);
      await listen(12);
      await stopPlayback();
      expect(minuteThere(lib)).toBe(0);
      let again = await reopen(lib);
      expect(minute()).toBeCloseTo(4.2, 1);
      await progressPlayer.seekTo(12 * MINUTE);
      await listen(1);
      await stopPlayback();
      change(['one-again', 13], ['two', 10]);
      again = await reopen(again);
      expect(minute()).toBeCloseTo(15, 1);
    });

    it('sends what was listened to offline by the times of when it is sent', async () => {
      download();
      const lib = library();
      await playBook(lib, book, { editionId: 'a', startAtMs: 12 * MINUTE });
      await listen(12);
      expect(minuteThere(lib)).toBeCloseTo(12.2, 1);
      connected = false;
      await listen(30);
      onServer = recording(['one-again', 13], ['two', 10]);
      await stopPlayback();
      connected = true;
      phone.places.wake();
      await settle();
      expect(phone.unsent).toBe(0);
      expect(minuteThere(lib)).toBeCloseTo(15.7, 1);
    });

    it('asks for the times again when the library has changed', async () => {
      download();
      const lib = library();
      lib.client.libraryCatalog = async () => ({ tag: 'new', catalog: { books: [], shelves: [] } });
      await playBook(lib, book, { editionId: 'a', startAtMs: 12 * MINUTE });
      await listen(12);
      onServer = recording(['one-again', 13], ['two', 10]);
      phone.catalog.refreshNow();
      await listen(25);
      expect(minuteThere(lib)).toBeCloseTo(15.5, 1);
      expect(lib.audio).toHaveBeenCalledTimes(2);
    });

    it('has its place sent, whatever becomes of asking for the times', async () => {
      download();
      onServer = recording(['one-again', 13], ['two', 10]);
      const lib = library();
      // The server answers, but not with that: as before, by the copy.
      lib.audio.mockRejectedValue(Object.assign(new Error('no'), { status: 500 }));
      await playBook(lib, book, { editionId: 'a', startAtMs: 12 * MINUTE });
      await listen(12);
      expect(minuteThere(lib)).toBeCloseTo(12.2, 1);
      // It can't be reached: the place waits, and is on the phone.
      lib.audio.mockRejectedValue(new TypeError('offline'));
      await listen(12);
      expect([phone.unsent, onDisk().locator.audioMs! > 12.3 * MINUTE]).toEqual([1, true]);
      expect(minuteThere(lib)).toBeCloseTo(12.2, 1);
      lib.audio.mockResolvedValue(onServer);
      await listen(20);
      expect(phone.unsent).toBe(0);
      expect(minuteThere(lib)).toBeGreaterThan(15);
    });

    it('has a place sent that an app before this one kept', async () => {
      // The file as 0.31.1 wrote it.
      const text =
        '["69b0317fce62cc311e9",{"value":{"version":2,"unsent":[{"userId":"ishmael","body":{"locator":{"editionId":"a","audioMs":720000,"inFile":{"id":"two","ms":120000,"after":"one"}},"fraction":0.6,"label":"The Carpet-Bag","clientUpdatedAt":"2026-06-01T07:00:00.000Z"},"own":1780297200000,"diff":null}],"last":{"a":{"editionId":"a","locator":{"editionId":"a","audioMs":720000,"inFile":{"id":"two","ms":120000,"after":"one"}},"fraction":0.6,"label":"The Carpet-Bag","updatedAt":"2026-06-01T07:00:00.000Z"}}},"unread":[]}]';
      disk.write('places/ishmael/places.1.json', text);
      download();
      onServer = recording(['one-again', 13], ['two', 10]);
      const lib = library();
      expect(phone.unsent).toBe(1);
      await settle();
      expect(phone.unsent).toBe(0);
      expect(lib.place()).toMatchObject({
        locator: { audioMs: 15 * MINUTE },
        updatedAt: '2026-06-01T07:00:00.000Z',
      });
      await playBook(lib, book, { editionId: 'a', autoplay: false });
      expect(minute()).toBe(12);
    });

    it('opens at the place of another device', async () => {
      download();
      onServer = recording(['one-again', 13], ['two', 10]);
      const lib = library();
      const elsewhere = (audioMs: number) =>
        lib.client.putProgress('a', {
          locator: { editionId: 'a', audioMs },
          fraction: audioMs / onServer!.durationMs,
          label: '',
          clientUpdatedAt: new Date().toISOString(),
        });
      await elsewhere(15 * MINUTE);
      const offers: (() => void)[] = [];
      setOnListenedElsewhere((_, go) => void offers.push(go));
      await playBook(lib, book, { editionId: 'a', autoplay: false });
      await settle();
      offers[0]!();
      await settle();
      expect(minute()).toBe(12);
      await stopPlayback();

      // Also when it was heard before, with the book, and there is no connection any more.
      await vi.advanceTimersByTimeAsync(MINUTE);
      const progress = await elsewhere(20 * MINUTE);
      const editions = [{ ...book.editions[0]!, progress }];
      await phone.book({ book: async () => ({ ...book, editions }) as never }, 'b');
      await settle();
      connected = false;
      await reopen(lib);
      expect(minute()).toBe(17);
    });

    it('sends the place in a stream that began before that too', async () => {
      const lib = library();
      await playBook(lib, book, { editionId: 'a', startAtMs: 12 * MINUTE });
      onServer = recording(['one-again', 13], ['two', 10]);
      await listen(12);
      expect(minuteThere(lib)).toBeCloseTo(15.2, 1);
    });
  });

  it('has the time in the file for a bookmark, by what is loaded', async () => {
    download();
    await playBook(library(), book, { editionId: 'a' });
    change(['preface', 2], ['one', 10], ['two', 10]);
    const { audioMs, inFile } = placeAt('a', 12 * MINUTE);
    expect([audioMs, inFile]).toEqual([12 * MINUTE, { id: 'two', ms: 2 * MINUTE, after: 'one' }]);
    expect(msOf(placeAt('a', 12 * MINUTE))).toBe(12 * MINUTE);
    await stopPlayback();
    await playBook(library(), book, { editionId: 'a' });
    expect(msOf({ editionId: 'a', audioMs, inFile } as never)).toBe(14 * MINUTE);
  });

  it('starts at a new recording of the chapter that was playing', async () => {
    download();
    connected = false;
    await playBook(library(), book, { editionId: 'a', startAtMs: 12 * MINUTE });
    await listen(12);
    change(['preface', 2], ['one', 10], ['two-again', 9]);
    restart();
    const lib = library();
    await playBook(lib, book, { editionId: 'a', autoplay: false });
    expect(progressPlayer.getState().positionMs).toBe(12 * MINUTE);
    connected = true;
    phone.wake();
    await settle();
    expect(lib.place()?.locator.audioMs).toBe(12 * MINUTE);
  });

  it('goes on when the sign-in ends, and a stream doesn’t', async () => {
    const lib = library();
    await playBook(lib, book, { editionId: 'a' });
    stopStreaming();
    expect(progressPlayer.getState().idle).toBe(true);
    download();
    await playBook(lib, book, { editionId: 'a' });
    stopStreaming();
    expect(progressPlayer.getState().idle).toBe(false);
    // Its files are needed until it is closed.
    expect(held.get('a')).toBe(1);
    await stopPlayback();
    expect(held.get('a')).toBe(0);
  });

  it('stops when someone else signs in, with the place kept for its owner', async () => {
    download();
    connected = false;
    await playBook(library(), book, { editionId: 'a' });
    await listen(3);
    const files = held.get('a');
    connected = true;
    const next = library('queequeg');
    expect(files).toBe(1);
    expect(held.get('a')).toBe(0);
    expect(progressPlayer.getState().idle).toBe(true);
    await playBook(next, book, { editionId: 'a' });
    expect(progressPlayer.getState().positionMs).toBe(0);
    await listen(20);
    expect(next.place()!.locator.audioMs).toBeLessThan(21_000);
    const back = library();
    await settle();
    expect(back.place()).toMatchObject({ locator: { audioMs: 3000 } });
  });

  it('doesn’t play for someone who has left, also from the phone', async () => {
    download();
    const lib = library();
    const next = library('queequeg');
    await playBook(lib, book, { editionId: 'a', startAtMs: MINUTE });
    expect(FakePlaylist.all).toHaveLength(0);
    // Nor moves what plays for the next one.
    await playBook(next, book, { editionId: 'a' });
    await playBook(lib, book, { editionId: 'a', startAtMs: MINUTE });
    expect(FakePlaylist.all).toHaveLength(1);
    expect(progressPlayer.getState().positionMs).toBe(0);
  });

  it('doesn’t start what was asked for before someone else signed in', async () => {
    const lib = library();
    const links = deferred<never>();
    lib.client.audioLinks = () => links.promise;
    const starting = playBook(lib, book, { editionId: 'a' });
    await settle();
    library('queequeg');
    links.resolve({ tracks: tracks(1), durationMs: 20 * MINUTE, chapters: [] } as never);
    await starting;
    expect(FakePlaylist.all).toHaveLength(0);
  });

  it('signing out takes the place away, also while it plays', async () => {
    download();
    connected = false;
    await playBook(library(), book, { editionId: 'a' });
    await listen(20);
    signOut();
    expect(progressPlayer.getState().idle).toBe(true);
    expect(onDisk()).toBeNull();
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
    expect(t.errors).toEqual(['The audiobook stopped loading. Try again.']);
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
    expect(t.errors).toEqual(['The audiobook stopped loading. Try again.']);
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
            head.mockResolvedValueOnce(new Response(null, { status: 401, ...carrels }));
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
          response.resolve(new Response(null, { status: 200, ...carrels }));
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
    expect(t.errors).toEqual(['Can’t reach the server. Try again.']);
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
    expect(t.player.getState().error).toBe('Can’t play this audiobook.');
    const u = await listening({ renew: false });
    status = 401;
    u.first.disconnect();
    await vi.advanceTimersByTimeAsync(MINUTE);
    expect(head).toHaveBeenCalledTimes(2);
    expect(u.player.getState().error).toBe('Sign in again.');
  });

  it.each([
    ['a proxy’s 404', { status: 404 }],
    ['a proxy’s 401', { status: 401 }],
    ['the sign-in page of a Wi-Fi', { headers: { 'Content-Type': 'text/html' } }],
  ])('keeps trying after %s, and goes on when the server answers', async (_, answer) => {
    const t = await listening({ renew: false });
    const place = t.player.getState().positionMs;
    between = answer;
    t.first.disconnect();
    await vi.advanceTimersByTimeAsync(MINUTE);
    expect(head.mock.calls.length).toBeGreaterThan(1);
    expect(t.player.getState()).toMatchObject({ error: null, reconnecting: true });
    between = undefined;
    await vi.advanceTimersByTimeAsync(20_000);
    await t.arrive();
    expect(t.latest()).not.toBe(t.first);
    expect(t.latest().playing).toBe(true);
    expect(t.player.getState().positionMs).toBe(place);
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

describe('after a pause, on the phone', () => {
  const heard = (seconds: number) => {
    const playlist = FakePlaylist.all.at(-1)!;
    playlist.currentTime = seconds;
    playlist.report();
  };

  it('starts a little earlier, and the saved place stays until it is passed', async () => {
    const lib = library();
    await playBook(lib, book, { editionId: 'a' });
    heard(2);
    heard(60);
    progressPlayer.pause();
    heard(60);
    await settle();
    const saved = () => phone.lastPlace('a')?.locator.audioMs;
    expect(saved()).toBe(60_000);
    vi.setSystemTime(Date.now() + 2 * 60 * MINUTE);
    progressPlayer.play();
    heard(60);
    await settle();
    expect(progressPlayer.getState().positionMs).toBe(40_000);
    heard(41);
    await settle();
    expect(saved()).toBe(60_000);
    heard(62);
    progressPlayer.pause();
    heard(62);
    await settle();
    expect(saved()).toBe(62_000);
  });

  it('does not go back again when paused just short of the saved place', async () => {
    const lib = library();
    await playBook(lib, book, { editionId: 'a' });
    heard(2);
    heard(60);
    progressPlayer.pause();
    heard(60);
    await settle();
    vi.setSystemTime(Date.now() + 2 * 60 * MINUTE);
    progressPlayer.play();
    heard(60);
    await settle();
    // (Played up to there, which is no jump.)
    for (let seconds = 41; seconds <= 59; seconds += 3) heard(seconds);
    progressPlayer.pause();
    heard(59);
    progressPlayer.play();
    heard(59);
    await settle();
    expect(progressPlayer.getState().positionMs).toBe(59_000);
    expect(phone.lastPlace('a')?.locator.audioMs).toBe(60_000);
  });

  it('does not go back from a place they chose', async () => {
    const lib = library();
    await playBook(lib, book, { editionId: 'a' });
    heard(60);
    progressPlayer.pause();
    heard(60);
    await progressPlayer.seekTo(50_000);
    await progressPlayer.seekTo(60_000);
    vi.setSystemTime(Date.now() + 2 * 60 * MINUTE);
    progressPlayer.play();
    heard(60);
    await settle();
    expect(progressPlayer.getState().positionMs).toBe(60_000);
  });
});
