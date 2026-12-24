import { beforeEach, describe, expect, it, vi } from 'vite-plus/test';

/** Enough of an <audio> element for the engine: the test moves its clock. */
class FakeAudio extends EventTarget {
  static all: FakeAudio[] = [];
  static refuse = new Set<FakeAudio>();
  /** Say that it paused a moment later, after one more `timeupdate`, as browsers do. */
  static latePause = false;
  src = '';
  preload = '';
  paused = true;
  ended = false;
  error: unknown = null;
  seeking = false;
  duration = Number.NaN;
  currentTime = 0;
  playbackRate = 1;
  defaultPlaybackRate = 1;
  loads: string[] = [];
  constructor() {
    super();
    FakeAudio.all.push(this);
  }
  removeAttribute(name: string) {
    if (name === 'src') this.src = '';
  }
  load() {
    this.loads.push(this.src);
    this.paused = true;
    this.ended = false;
    this.currentTime = 0;
    this.duration = this.src ? 100 : Number.NaN;
    if (this.src) this.dispatchEvent(new Event('loadedmetadata'));
  }
  async play() {
    if (FakeAudio.refuse.has(this)) throw new DOMException('no', 'NotAllowedError');
    this.paused = false;
    this.dispatchEvent(new Event('play'));
    this.dispatchEvent(new Event('playing'));
  }
  pause() {
    if (this.paused) return;
    this.paused = true;
    if (!FakeAudio.latePause) return void this.dispatchEvent(new Event('pause'));
    setTimeout(() => {
      this.dispatchEvent(new Event('timeupdate'));
      this.dispatchEvent(new Event('pause'));
    });
  }
  /** The clock gets to `sec`. */
  at(sec: number) {
    this.currentTime = sec;
    this.dispatchEvent(new Event('timeupdate'));
  }
  end() {
    this.currentTime = this.duration;
    this.paused = true;
    this.ended = true;
    this.dispatchEvent(new Event('ended'));
  }
}

const putProgress = vi.fn(async (_id: string, _body: unknown) => {});
vi.mock('../src/lib/api', () => ({
  qk: { book: (id: string) => ['book', id], home: ['home'] },
  queryClient: { invalidateQueries: vi.fn(), fetchQuery: vi.fn() },
  api: {
    edition: async (id: string) => ({ id, title: 'A book' }),
    audio: async () => ({
      durationMs: 300_000,
      chapters: [],
      tracks: [0, 1, 2].map((i) => ({
        title: `Part ${i + 1}`,
        url: `/file/${i}`,
        startMs: i * 100_000,
        durationMs: 100_000,
      })),
    }),
    progress: async () => null,
    putProgress: (id: string, body: unknown) => putProgress(id, body),
  },
}));

const IPHONE =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.2 Mobile/15E148 Safari/604.1';
const ANDROID =
  'Mozilla/5.0 (Linux; Android 16) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36';

type Handler = (d: MediaSessionActionDetails) => void;
let doc: EventTarget & { hidden: boolean; visibilityState: string };
let handlers: Map<string, Handler>;
let session: { playbackState: string; metadata: unknown; position?: MediaPositionState };
let audioSession: { type: string };
const beacon = vi.fn(async (_url: string, _init: RequestInit) => ({ ok: true, status: 200 }));

async function start(userAgent: string) {
  vi.resetModules();
  FakeAudio.all = [];
  FakeAudio.refuse.clear();
  FakeAudio.latePause = false;
  putProgress.mockClear();
  beacon.mockClear();
  const store = new Map<string, string>();
  doc = Object.assign(new EventTarget(), { hidden: false, visibilityState: 'visible' });
  handlers = new Map();
  audioSession = { type: 'auto' };
  session = { playbackState: 'none', metadata: null };
  vi.stubGlobal('Audio', FakeAudio);
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => store.set(k, v),
    removeItem: (k: string) => store.delete(k),
  });
  vi.stubGlobal('location', new URL('http://carrel.test/'));
  vi.stubGlobal('document', doc);
  vi.stubGlobal('fetch', beacon);
  vi.stubGlobal(
    'MediaMetadata',
    class {
      constructor(public init: unknown) {}
    },
  );
  vi.stubGlobal('navigator', {
    userAgent,
    maxTouchPoints: 5,
    audioSession,
    mediaSession: Object.assign(session, {
      setActionHandler: (a: string, fn: Handler) => handlers.set(a, fn),
      setPositionState: (p: MediaPositionState) => {
        session.position = p;
        session.playbackState = 'reset';
      },
    }),
  });
  vi.stubGlobal(
    'window',
    Object.assign(new EventTarget(), {
      setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms),
      clearTimeout: (t: number) => clearTimeout(t),
      matchMedia: () => ({ matches: false }),
    }),
  );
  const { audio } = await import('../src/audio/engine');
  await audio.load('ed');
  await vi.waitFor(() => expect(audio.getSnapshot().playing).toBe(true));
  return audio;
}
const lock = () => {
  doc.hidden = true;
  doc.visibilityState = 'hidden';
  doc.dispatchEvent(new Event('visibilitychange'));
};
const current = (a: { element: unknown }) => a.element as FakeAudio;

it('gets tracks and the saved place while it looks up the edition', async () => {
  const audio = await start(ANDROID);
  const { api, queryClient } = await import('../src/lib/api');
  let giveEdition = () => {};
  let giveTracks = () => {};
  const edition = new Promise<void>((resolve) => {
    giveEdition = resolve;
  });
  const tracks = new Promise<void>((resolve) => {
    giveTracks = resolve;
  });
  const getTracks = api.audio;
  const lookupBook = vi.spyOn(queryClient, 'fetchQuery');
  const requests = [
    vi.spyOn(api, 'edition').mockImplementationOnce(async () => {
      await edition;
      return {
        id: 'next',
        bookId: 'book',
        kind: 'audiobook',
        format: 'm4b',
        title: 'The next book',
        narrators: [],
        sizeBytes: 100,
        files: [],
      };
    }),
    vi.spyOn(api, 'audio').mockImplementationOnce(async (id) => {
      await tracks;
      return getTracks(id);
    }),
    vi.spyOn(api, 'progress'),
  ];
  const loading = audio.load('next');
  try {
    await vi.waitFor(() =>
      requests.forEach((request) => expect(request).toHaveBeenCalledWith('next')),
    );
    giveEdition();
    await vi.waitFor(() =>
      expect(lookupBook).toHaveBeenCalledWith(
        expect.objectContaining({ queryKey: ['book', 'book'] }),
      ),
    );
  } finally {
    giveEdition();
    giveTracks();
    await loading;
    for (const request of [...requests, lookupBook]) request.mockRestore();
    audio.close();
  }
});

describe('the player on an iPhone', () => {
  beforeEach(() => vi.useRealTimers());

  it('gets both elements allowed to play in the tap that starts the book', async () => {
    await start(IPHONE);
    expect(FakeAudio.all).toHaveLength(2);
    for (const el of FakeAudio.all) expect(el.loads[0]).toBe('');
    expect(audioSession.type).toBe('playback');
  });

  it('starts the next file before the current one ends while the screen is locked', async () => {
    const audio = await start(IPHONE);
    const [first, second] = FakeAudio.all;
    lock();
    first.at(30);
    expect(second.src).toBe('');
    first.at(50);
    expect(second.src).toBe('/file/1');
    expect(second.paused).toBe(true);
    first.at(99.7);
    // Something plays at every moment: the old file sounds out while the new one starts.
    expect(second.paused).toBe(false);
    expect(first.paused).toBe(false);
    expect(current(audio)).toBe(second);
    first.end();
    expect(audio.getSnapshot()).toMatchObject({ playing: true, positionMs: 100_000 });
    second.at(5);
    expect(audio.getSnapshot().positionMs).toBe(105_000);
    // And back to the first element for the third file.
    second.at(60);
    expect(first.src).toBe('/file/2');
    second.at(99.8);
    expect(current(audio)).toBe(first);
    first.end();
    expect(audio.getSnapshot()).toMatchObject({ playing: false, positionMs: 300_000 });
  });

  it('measures the hand-over in listening time at a faster speed', async () => {
    const audio = await start(IPHONE);
    audio.setRate(2);
    lock();
    const [first, second] = FakeAudio.all;
    first.at(99);
    expect(second.paused).toBe(true);
    expect(second.playbackRate).toBe(2);
    first.at(99.3);
    expect(second.paused).toBe(false);
    expect(second.playbackRate).toBe(2);
  });

  it('waits for the end of the file while the app is on screen', async () => {
    const audio = await start(IPHONE);
    const [first, second] = FakeAudio.all;
    first.at(99.8);
    expect(second.paused).toBe(true);
    first.end();
    expect(current(audio)).toBe(second);
    expect(second.paused).toBe(false);
  });

  it('uses the element that was playing if the prepared one may not start or is broken', async () => {
    for (const broken of [false, true]) {
      const audio = await start(IPHONE);
      const [first, second] = FakeAudio.all;
      lock();
      if (!broken) FakeAudio.refuse.add(second);
      first.at(50);
      if (broken) second.error = { code: 2 };
      first.at(99.8);
      if (broken) first.end();
      await vi.waitFor(() => expect(first.src).toBe('/file/1'));
      expect(current(audio)).toBe(first);
      await vi.waitFor(() => expect(first.paused).toBe(false));
      expect(audio.getSnapshot().positionMs).toBe(100_000);
    }
  });

  it('silences the end of the old file on pause and on a skip', async () => {
    for (const stop of ['pause', 'seek'] as const) {
      const audio = await start(IPHONE);
      const [first] = FakeAudio.all;
      lock();
      first.at(50);
      first.at(99.8);
      expect(first.paused).toBe(false);
      if (stop === 'pause') audio.pause();
      else audio.seek(150_000);
      expect(first.paused).toBe(true);
    }
  });

  it('does not start the next file when the sleep timer ends with this one', async () => {
    const audio = await start(IPHONE);
    const [first, second] = FakeAudio.all;
    audio.setSleep('chapter');
    lock();
    first.at(50);
    first.at(99.65);
    expect(second.paused).toBe(true);
    first.at(99.8);
    expect(audio.getSnapshot().playing).toBe(false);
    expect(second.paused).toBe(true);
  });

  it('stays silent after a pause in the last moment of a file, though the browser says so later', async () => {
    for (const by of ['chapter', 'pause'] as const) {
      const audio = await start(IPHONE);
      const [first, second] = FakeAudio.all;
      FakeAudio.latePause = true;
      if (by === 'chapter') audio.setSleep('chapter');
      lock();
      first.at(50);
      if (by === 'pause') {
        first.currentTime = 99.7;
        audio.pause();
      } else first.at(99.8);
      await vi.waitFor(() => expect(audio.getSnapshot().playing).toBe(false));
      expect(first.paused).toBe(true);
      expect(second.paused).toBe(true);
      expect(current(audio)).toBe(first);
    }
  });

  it('ends a timed sleep by the clock, as timers stand still with the screen locked', async () => {
    const audio = await start(IPHONE);
    audio.setSleep(15);
    const now = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now + 14 * 60_000);
    current(audio).at(10);
    expect(audio.getSnapshot().playing).toBe(true);
    clock.mockReturnValue(now + 15 * 60_000 + 1);
    current(audio).at(11);
    expect(audio.getSnapshot()).toMatchObject({ playing: false, sleep: { kind: 'off' } });
    clock.mockRestore();
  });

  it('goes on after a phone call', async () => {
    const audio = await start(IPHONE);
    const el = current(audio);
    el.at(10);
    el.pause(); // iOS, not the user
    expect(audio.getSnapshot().playing).toBe(false);
    expect(session.playbackState).toBe('paused');
    await el.play(); // iOS again
    expect(audio.getSnapshot().playing).toBe(true);
    expect(session.playbackState).toBe('playing');
    // A skip right after that keeps playing.
    audio.seek(150_000);
    expect(current(audio).src).toBe('/file/1');
    expect(current(audio).paused).toBe(false);
  });

  it('sets the lock screen’s buttons again once it plays', async () => {
    const audio = await start(IPHONE);
    handlers.clear();
    await current(audio).play();
    for (const a of ['play', 'pause', 'seekbackward', 'seekforward', 'seekto', 'nexttrack'])
      expect(handlers.has(a)).toBe(true);
    handlers.get('seekto')!({ action: 'seekto', seekTime: 42 });
    expect(session.position).toMatchObject({ position: 42, duration: 300 });
    handlers.get('seekforward')!({ action: 'seekforward', seekOffset: 15 });
    expect(session.position?.position).toBe(57);
  });
});

it('stops saying Loading when the sound moves on, also if WebKit says nothing', async () => {
  const audio = await start(IPHONE);
  current(audio).at(30);
  current(audio).dispatchEvent(new Event('waiting'));
  current(audio).at(30);
  expect(audio.getSnapshot().loading).toBe(true);
  current(audio).at(30.25);
  expect(audio.getSnapshot().loading).toBe(false);
});

describe('the place', () => {
  it('is saved with a request that outlives the page while the screen is locked', async () => {
    const audio = await start(IPHONE);
    lock();
    current(audio).at(20);
    await vi.waitFor(() => expect(beacon).toHaveBeenCalled());
    expect(beacon.mock.calls.at(-1)![1]).toMatchObject({ method: 'PUT', keepalive: true });
    expect(putProgress).not.toHaveBeenCalled();
  });

  it('is saved again after a save that failed, with the time it was heard', async () => {
    const audio = await start(IPHONE);
    putProgress.mockRejectedValueOnce(new Error('offline'));
    const heard = Date.now();
    current(audio).at(20);
    current(audio).pause();
    await vi.waitFor(() => expect(putProgress).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 5));
    const later = vi.spyOn(Date, 'now').mockReturnValue(heard + 3_600_000);
    lock();
    later.mockRestore();
    await vi.waitFor(() => expect(beacon).toHaveBeenCalled());
    const body = JSON.parse(beacon.mock.calls[0][1].body as string);
    expect(body.locator.audioMs).toBe(20_000);
    expect(Math.abs(Date.parse(body.clientUpdatedAt) - heard)).toBeLessThan(5_000);
  });
});

describe('the player elsewhere', () => {
  it('keeps to one element and changes its file at the end', async () => {
    const audio = await start(ANDROID);
    expect(FakeAudio.all).toHaveLength(1);
    const [el] = FakeAudio.all;
    expect(el.loads).toEqual(['/file/0']);
    lock();
    el.at(99.8);
    expect(el.src).toBe('/file/0');
    el.end();
    expect(el.src).toBe('/file/1');
    expect(audio.getSnapshot()).toMatchObject({ playing: true, positionMs: 100_000 });
    expect(audioSession.type).toBe('auto');
  });
});
