import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import { API_LEVEL, API_LEVEL_HEADER, earlierPlaces } from '@carrel/client';
import {
  SERVER_TIME_HEADER,
  type BookDetail,
  type Progress,
  type PutProgressRequest,
} from '@carrel/shared';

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
    this.error = null;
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
  fail(code = 2) {
    this.error = { code };
    this.paused = true;
    // Some browsers reset their clock when the resource fails.
    this.currentTime = 0;
    this.dispatchEvent(new Event('error'));
    this.dispatchEvent(new Event('pause'));
  }
}

const AUDIO = {
  durationMs: 300_000,
  chapters: [],
  tracks: [0, 1, 2].map((i) => ({
    title: `Part ${i + 1}`,
    url: `/file/${i}`,
    startMs: i * 100_000,
    durationMs: 100_000,
  })),
};

/** What the browser keeps when the page is closed. */
class Kept {
  getItem(key: string) {
    return (this as Record<string, unknown>)[key] ?? null;
  }
  setItem(key: string, value: string) {
    Object.assign(this, { [key]: value });
  }
  removeItem(key: string) {
    delete (this as Record<string, unknown>)[key];
  }
}

const IPHONE =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.2 Mobile/15E148 Safari/604.1';
const ANDROID =
  'Mozilla/5.0 (Linux; Android 16) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36';

type Handler = (d: MediaSessionActionDetails) => void;
let doc: EventTarget & { hidden: boolean; visibilityState: string };
let handlers: Map<string, Handler>;
let session: { playbackState: string; metadata: unknown; position?: MediaPositionState };
let audioSession: { type: string };
let active: typeof import('../src/audio/engine').audio | undefined;
let online: boolean;
let reachable: boolean;
let head: number;
let remote: Progress | null;
/** What the server itself says. Without this header it is from something in between. */
const carrels = () => ({
  headers: { [API_LEVEL_HEADER]: String(API_LEVEL), [SERVER_TIME_HEADER]: String(Date.now()) },
});
/** Answers in the server's place */
let between: (() => Response) | undefined;
/** Who is signed in, for the server. */
let person: string;
let kept = new Kept();
let places: typeof import('../src/lib/places');
const request = vi.fn(async (url: string, init: RequestInit = {}) => {
  if (!reachable) throw new TypeError('offline');
  if (between) return between();
  if (url.endsWith('/audio')) return Response.json(AUDIO, carrels());
  if (url.includes('/editions/'))
    return Response.json({ id: url.split('/').at(-1), title: 'A book' }, carrels());
  if (init.method === 'HEAD') return new Response(null, { status: head, ...carrels() });
  if (init.method === 'PUT') {
    const body = JSON.parse(init.body as string) as PutProgressRequest;
    if (body.userId !== person)
      return Response.json({ error: { code: 'other_person' } }, { status: 409, ...carrels() });
    if (!remote || body.clientUpdatedAt >= remote.updatedAt) {
      remote = {
        editionId: body.locator.editionId,
        locator: body.locator,
        updatedAt: body.clientUpdatedAt,
        device: body.device,
        label: body.label,
        fraction: body.fraction,
      };
    }
  }
  return Response.json(remote, carrels());
});
const puts = () => request.mock.calls.filter(([, init]) => init?.method === 'PUT');
const probes = () => request.mock.calls.filter(([, init]) => init?.method === 'HEAD');

/** `again`: the page was closed, and is opened once more in the same browser. */
async function start(userAgent: string, { again = false } = {}) {
  active?.close(false);
  vi.resetModules();
  FakeAudio.all = [];
  FakeAudio.refuse.clear();
  FakeAudio.latePause = false;
  request.mockClear();
  if (!again) {
    remote = null;
    kept = new Kept();
  }
  person = 'ann';
  reachable = online = true;
  head = 200;
  between = undefined;
  doc = Object.assign(new EventTarget(), { hidden: false, visibilityState: 'visible' });
  handlers = new Map();
  audioSession = { type: 'auto' };
  session = { playbackState: 'none', metadata: null };
  vi.stubGlobal('Audio', FakeAudio);
  vi.stubGlobal('localStorage', kept);
  vi.stubGlobal('location', new URL('http://carrel.test/'));
  vi.stubGlobal('document', doc);
  vi.stubGlobal('fetch', request);
  vi.stubGlobal(
    'MediaMetadata',
    class {
      constructor(public init: unknown) {}
    },
  );
  vi.stubGlobal('navigator', {
    userAgent,
    get onLine() {
      return online;
    },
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
  places = await import('../src/lib/places');
  places.signedIn('ann');
  active = audio;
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
const disconnect = (browserKnows = true) => {
  reachable = false;
  if (browserKnows) {
    online = false;
    window.dispatchEvent(new Event('offline'));
  }
};
const reconnect = () => {
  reachable = online = true;
  window.dispatchEvent(new Event('online'));
};

afterEach(() => {
  active?.close(false);
  active = undefined;
  vi.clearAllTimers();
  vi.useRealTimers();
});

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
  const lookupBook = vi.spyOn(queryClient, 'fetchQuery').mockResolvedValue(null);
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
        expect.objectContaining({ queryKey: ['library', 'book', 'book'] }),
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
    window.dispatchEvent(new Event('pagehide'));
    await vi.waitFor(() => expect(puts()).toHaveLength(1));
    expect(puts()[0][1]).toMatchObject({ method: 'PUT', keepalive: true });
  });

  it('is saved again after a save that failed, with the time it was heard', async () => {
    const audio = await start(IPHONE);
    request.mockRejectedValueOnce(new Error('offline'));
    const heard = Date.now();
    current(audio).at(20);
    current(audio).pause();
    await vi.waitFor(() => expect(puts()).toHaveLength(1));
    await new Promise((r) => setTimeout(r, 5));
    const later = vi.spyOn(Date, 'now').mockReturnValue(heard + 3_600_000);
    lock();
    later.mockRestore();
    await vi.waitFor(() => expect(puts()).toHaveLength(2));
    const body = JSON.parse(puts()[1][1]!.body as string);
    expect(body.locator.audioMs).toBe(20_000);
    expect(Math.abs(Date.parse(body.clientUpdatedAt) - heard)).toBeLessThan(5_000);
  });

  it('sends the latest place at pagehide even while a foreground save is still in flight', async () => {
    const audio = await start(ANDROID);
    let finish!: (response: Response) => void;
    request.mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)));
    current(audio).at(20);
    const old = audio.save(true);
    try {
      current(audio).at(25);
      window.dispatchEvent(new Event('pagehide'));
      expect(puts()).toHaveLength(2);
      expect(puts()[1][1]?.keepalive).toBe(true);
      expect(remote?.locator.audioMs).toBe(25_000);
    } finally {
      finish(Response.json(remote, carrels()));
      await old;
    }
  });

  it.each(['playing', 'paused', 'not loaded'])(
    'stays when a link opens a passage while the audiobook is %s',
    async (how) => {
      vi.useFakeTimers();
      const audio = await start(ANDROID);
      current(audio).at(20);
      if (how !== 'playing') audio.pause();
      if (how === 'not loaded') audio.close();
      await audio.load('ed', { startMs: 130_000, visit: true });
      current(audio).at(30);
      expect(audio.getSnapshot()).toMatchObject({ playing: false, positionMs: 130_000 });
      expect(current(audio).paused).toBe(true);
      lock();
      window.dispatchEvent(new Event('pagehide'));
      await vi.advanceTimersByTimeAsync(5_000);
      expect(remote?.locator.audioMs).toBe(20_000);
      // From Play on, that is their place.
      audio.play();
      current(audio).at(35);
      await audio.save(true);
      expect(remote?.locator.audioMs).toBe(135_000);
    },
  );

  const foreign: [string, () => Response][] = [
    ['a proxy’s 404', () => new Response('404 page not found', { status: 404 })],
    ['a proxy’s 401', () => new Response(null, { status: 401 })],
    ['the sign-in page of a Wi-Fi', () => new Response('<html>', { status: 200 })],
    ['an answer that looks like a place', () => Response.json(null)],
  ];
  it.each(foreign)('keeps the place waiting after %s', async (_, answer) => {
    vi.useFakeTimers();
    const audio = await start(ANDROID);
    current(audio).at(20);
    between = answer;
    await audio.save(true);
    expect(puts()).toHaveLength(1);
    expect(remote).toBeNull();
    expect(audio.getSnapshot().error).toBeFalsy();
    between = undefined;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(remote?.locator.audioMs).toBe(20_000);
  });

  /** They listened to 0:20, and the page is closed without a connection. */
  const closedOffline = async () => {
    const audio = await start(ANDROID);
    current(audio).at(20);
    const heardAt = new Date().toISOString();
    disconnect();
    window.dispatchEvent(new Event('pagehide'));
    await vi.advanceTimersByTimeAsync(1_000);
    expect(remote).toBeNull();
    return heardAt;
  };

  it('waits in the browser when the page is closed without a connection', async () => {
    vi.useFakeTimers();
    const heardAt = await closedOffline();
    const audio = await start(ANDROID, { again: true });
    expect(audio.getSnapshot().positionMs).toBe(20_000);
    expect(remote).toMatchObject({ locator: { audioMs: 20_000 }, updatedAt: heardAt });
  });

  it('waits for its own person, and is nobody else’s', async () => {
    vi.useFakeTimers();
    const audio = await start(ANDROID);
    current(audio).at(20);
    // The session ends by itself.
    places.places.signedOut();
    audio.close(false);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(puts()).toHaveLength(0);
    places.signedIn('ann');
    await vi.advanceTimersByTimeAsync(0);
    expect(remote?.locator.audioMs).toBe(20_000);
    // And this page doesn't know yet that someone else has signed in.
    await audio.load('ed');
    const reload = vi.fn();
    places.setOtherPersonHandler(reload);
    person = 'ben';
    current(audio).at(50);
    await audio.save(true);
    expect(remote?.locator.audioMs).toBe(20_000);
    expect(reload).toHaveBeenCalledOnce();
  });

  it('retries the next account’s save without carrying an offline seek through sign-out', async () => {
    vi.useFakeTimers();
    const audio = await start(ANDROID);
    current(audio).at(20);
    disconnect(false);
    await audio.save(true); // Queues a timer.
    audio.seek(125_000);
    window.dispatchEvent(new Event('pagehide'));
    await vi.advanceTimersByTimeAsync(0);
    audio.close(false);
    places.signedOut();
    reachable = true;
    person = 'ben';
    places.newSession('ben');
    await audio.load('ed');
    await vi.advanceTimersByTimeAsync(0);
    expect(audio.getSnapshot().positionMs).toBe(0);
    current(audio).at(5);
    request.mockRejectedValueOnce(new TypeError('offline'));
    await audio.save(true);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(remote?.locator.audioMs).toBe(5_000);
    const last = puts().at(-1)?.[1];
    expect(JSON.parse(last?.body as string).locator.audioMs).toBe(5_000);
  });
});

describe('a dropped stream', () => {
  beforeEach(() => vi.useFakeTimers());

  it.each([5_000, 3 * 60_000])('goes on at the same place after %i ms offline', async (outage) => {
    const audio = await start(ANDROID);
    const el = current(audio);
    el.at(24.712);
    const heardAt = new Date().toISOString();
    disconnect();
    el.fail();
    expect(audio.getSnapshot()).toMatchObject({
      positionMs: 24_712,
      waiting: true,
      reconnecting: true,
    });
    await vi.advanceTimersByTimeAsync(outage);
    expect(el.paused).toBe(true);
    expect(probes()).toHaveLength(0);
    reconnect();
    await vi.advanceTimersByTimeAsync(0);
    expect(el.currentTime).toBe(24.712);
    expect(el.paused).toBe(false);
    expect(remote).toMatchObject({ locator: { audioMs: 24_712 }, updatedAt: heardAt });
    el.at(25);
    expect(audio.getSnapshot().reconnecting).toBe(false);
  });

  it('backs off when the server is unreachable and retries when the page becomes visible', async () => {
    const audio = await start(IPHONE);
    const el = current(audio);
    lock();
    el.at(10);
    disconnect(false);
    el.fail();
    await vi.advanceTimersByTimeAsync(7_000);
    expect(probes()).toHaveLength(3);
    reachable = true;
    Object.assign(doc, { hidden: false, visibilityState: 'visible' });
    doc.dispatchEvent(new Event('visibilitychange'));
    await vi.advanceTimersByTimeAsync(0);
    expect(el.currentTime).toBe(10);
    expect(el.paused).toBe(false);
  });

  it('keeps the selected place when the connection goes during a seek without a media error', async () => {
    const audio = await start(ANDROID);
    const el = current(audio);
    el.at(23);
    disconnect();
    el.seeking = true;
    audio.seek(73_123);
    el.at(0);
    el.dispatchEvent(new Event('waiting'));
    await vi.advanceTimersByTimeAsync(6_000);
    expect(audio.getSnapshot()).toMatchObject({ positionMs: 73_123, reconnecting: true });
    el.seeking = false;
    reconnect();
    await vi.advanceTimersByTimeAsync(0);
    expect(el.currentTime).toBe(73.123);
    expect(remote?.locator.audioMs).toBe(73_123);
  });

  it('recognizes its own saved offline seek when the restarted stream drops again', async () => {
    const audio = await start(ANDROID);
    const el = current(audio);
    el.at(23);
    disconnect();
    el.fail();
    await vi.advanceTimersByTimeAsync(5000);
    audio.seek(153_123);
    reconnect();
    await vi.advanceTimersByTimeAsync(0);
    expect(remote?.locator.audioMs).toBe(153_123);
    disconnect();
    el.fail();
    reconnect();
    await vi.advanceTimersByTimeAsync(0);
    expect(el.currentTime).toBe(53.123);
    expect(audio.getSnapshot()).toMatchObject({ playing: true, error: null });
  });

  it('opens a part interrupted at its start and still saves the true end of the book', async () => {
    const audio = await start(ANDROID);
    const el = current(audio);
    el.at(99);
    disconnect();
    el.end();
    el.fail(4);
    reconnect();
    await vi.advanceTimersByTimeAsync(0);
    expect(el.src).toBe('/file/1');
    expect(el.paused).toBe(false);
    expect(audio.getSnapshot().positionMs).toBe(100_000);
    el.at(1);
    el.end();
    el.end();
    await vi.advanceTimersByTimeAsync(0);
    expect(audio.getSnapshot()).toMatchObject({
      positionMs: 300_000,
      playing: false,
      waiting: false,
    });
    expect(remote).toMatchObject({ fraction: 1, locator: { audioMs: 300_000 } });
  });

  it.each(['pause', 'sleep'] as const)(
    'saves and stays paused when %s stops it offline',
    async (stop) => {
      const audio = await start(ANDROID);
      const el = current(audio);
      audio.setSleep(1);
      el.at(31.004);
      disconnect();
      el.fail();
      if (stop === 'pause') audio.toggle();
      await vi.advanceTimersByTimeAsync(60_000);
      reconnect();
      await vi.advanceTimersByTimeAsync(0);
      expect(el.paused).toBe(true);
      expect(probes()).toHaveLength(0);
      expect(remote?.locator.audioMs).toBe(31_004);
    },
  );

  it('leaves a place saved by another device and waits for Play', async () => {
    const audio = await start(ANDROID);
    const el = current(audio);
    el.at(18);
    disconnect();
    el.fail();
    await vi.advanceTimersByTimeAsync(5000);
    remote = {
      editionId: 'ed',
      locator: { editionId: 'ed', audioMs: 223_000 },
      fraction: 223 / 300,
      label: 'Part 3',
      updatedAt: new Date().toISOString(),
    };
    reconnect();
    await vi.advanceTimersByTimeAsync(0);
    expect(puts()).toHaveLength(0);
    expect(el.paused).toBe(true);
    expect(audio.getSnapshot()).toMatchObject({ positionMs: 223_000, waiting: false });
    audio.play();
    expect(el.src).toBe('/file/2');
    expect(el.currentTime).toBe(23);
  });

  it.each([401, 404])('stops retrying on HTTP %i', async (status) => {
    const audio = await start(ANDROID);
    current(audio).fail(4);
    head = status;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(probes()).toHaveLength(1);
    expect(audio.getSnapshot()).toMatchObject({
      waiting: false,
      error: status === 401 ? 'Sign in again.' : 'Can’t play this audiobook.',
    });
  });

  it.each([401, 404])('keeps retrying when a proxy says %i', async (status) => {
    const audio = await start(ANDROID);
    const el = current(audio);
    el.at(24);
    between = () => new Response(null, { status });
    el.fail(4);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(probes().length).toBeGreaterThan(1);
    expect(audio.getSnapshot()).toMatchObject({ waiting: true, reconnecting: true });
    between = undefined;
    reconnect();
    await vi.advanceTimersByTimeAsync(0);
    expect(el.currentTime).toBe(24);
    expect(el.paused).toBe(false);
    expect(remote?.locator.audioMs).toBe(24_000);
  });

  it('lets Play try again after the wait runs out', async () => {
    const audio = await start(IPHONE);
    const el = current(audio);
    el.at(24);
    disconnect();
    el.fail();
    await vi.advanceTimersByTimeAsync(6 * 60_000);
    expect(audio.getSnapshot().waiting).toBe(false);
    reconnect();
    expect(el.paused).toBe(true);
    audio.play();
    expect(el.paused).toBe(false);
    expect(el.currentTime).toBe(24);
  });

  it('asks for Play when iOS requires another tap', async () => {
    const audio = await start(IPHONE);
    const el = current(audio);
    el.at(10);
    disconnect();
    el.fail();
    FakeAudio.refuse.add(el);
    reconnect();
    await vi.advanceTimersByTimeAsync(0);
    expect(audio.getSnapshot()).toMatchObject({ waiting: false, error: 'Press Play to continue.' });
    FakeAudio.refuse.delete(el);
    audio.play();
    expect(el.paused).toBe(false);
    expect(el.currentTime).toBe(10);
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

describe('after a pause', () => {
  const saved = () => remote?.locator.audioMs;

  it('starts a little earlier, and the saved place stays until it is passed', async () => {
    const audio = await start(ANDROID);
    const el = current(audio);
    el.at(60);
    audio.pause();
    await vi.waitFor(() => expect(saved()).toBe(60_000));
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.now() + 2 * 60 * 60_000);
    audio.play();
    expect(el.currentTime).toBe(40);
    el.at(45);
    audio.pause();
    expect(puts()).toHaveLength(1);
    // Paused inside what is heard again: no further back.
    vi.setSystemTime(Date.now() + 2 * 60 * 60_000);
    audio.play();
    expect(el.currentTime).toBe(45);
    el.at(61);
    audio.pause();
    await vi.waitFor(() => expect(saved()).toBe(61_000));
  });

  it('does not go back again when paused just short of the saved place', async () => {
    const audio = await start(ANDROID);
    const el = current(audio);
    el.at(60);
    audio.pause();
    await vi.waitFor(() => expect(saved()).toBe(60_000));
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.now() + 2 * 60 * 60_000);
    audio.play();
    el.at(59);
    audio.pause();
    audio.play();
    expect(el.currentTime).toBe(59);
    el.at(59.5);
    audio.pause();
    expect(puts()).toHaveLength(1);
  });

  it('does not go back from a place they chose', async () => {
    const audio = await start(ANDROID);
    current(audio).at(60);
    audio.pause();
    audio.skip(-10_000);
    audio.skip(10_000);
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.now() + 60 * 60_000);
    audio.play();
    expect(current(audio).currentTime).toBe(60);
  });

  it('also goes back when the page was closed in between', async () => {
    const first = await start(ANDROID);
    current(first).at(60);
    first.pause();
    await vi.waitFor(() => expect(saved()).toBe(60_000));
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.now() + 5 * 60_000);
    const audio = await start(ANDROID, { again: true });
    expect(audio.getSnapshot().positionMs).toBe(55_000);
    expect(saved()).toBe(60_000);
  });
});

describe('each book', () => {
  it('keeps its own speed, and another takes the last one chosen', async () => {
    const audio = await start(ANDROID);
    const open = async (id: string) => {
      audio.close();
      await audio.load(`${id}-audio`, {
        book: { id, editions: [{ id: `${id}-audio` }], authors: [] } as unknown as BookDetail,
      });
      return audio.getSnapshot().rate;
    };
    await open('emma');
    audio.setRate(1.5);
    expect(await open('moby')).toBe(1.5);
    audio.setRate(2);
    expect(await open('emma')).toBe(1.5);
    expect(await open('dracula')).toBe(2);
  });

  it('remembers where it was jumped from', async () => {
    const audio = await start(ANDROID);
    current(audio).at(20);
    audio.seek(200_000);
    expect(earlierPlaces(audio.getSnapshot().jumps)).toEqual([20_000]);
  });
});
