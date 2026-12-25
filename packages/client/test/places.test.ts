import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import type { Progress, PutProgressRequest } from '@carrel/shared';
import {
  createPlaceKeeper,
  createPlaceSender,
  createServerClock,
  followReading,
  type PlaceToKeep,
  type UnsavedPlace,
} from '../src/index.js';

const START = Date.parse('2026-05-01T10:00:00Z');
const iso = (seconds: number) => new Date(START + seconds * 1000).toISOString();
const placeAt = (fraction: number, editionId = 'e1'): PlaceToKeep => ({
  locator: { editionId, href: `c.xhtml#${fraction}`, fraction },
  fraction,
  label: `at ${fraction}`,
});

const wait = (seconds: number) =>
  seconds ? new Promise<void>((done) => setTimeout(done, seconds * 1000)) : Promise.resolve();

/** What stays on a device, whatever happens to the app. */
function device() {
  const kept: UnsavedPlace[] = [];
  return {
    kept,
    /** What its own clock shows is this wrong, in seconds. */
    off: 0,
    /** For how long it has slept: the timer stood still. */
    slept: 0,
    store: {
      all: () => structuredClone(kept),
      add: (p: UnsavedPlace) => void kept.push(structuredClone(p)),
      remove(p: UnsavedPlace) {
        const at = kept.findIndex(
          (other) =>
            other.userId === p.userId &&
            other.body.locator.editionId === p.body.locator.editionId &&
            other.body.clientUpdatedAt === p.body.clientUpdatedAt,
        );
        if (at >= 0) kept.splice(at, 1);
      },
    },
  };
}

/** The newest place wins, as on the server. */
function server() {
  const places = new Map<string, Progress>();
  const got: (PutProgressRequest & { leaving: boolean })[] = [];
  const s = {
    places,
    got,
    status: 200,
    code: '',
    /** How long a request and its answer are on the way, in seconds. */
    way: [0, 0] as [number, number],
    atOnce: 0,
    most: 0,
    put: async (editionId: string, body: PutProgressRequest, leaving: boolean) => {
      got.push({ ...body, leaving });
      s.most = Math.max(s.most, ++s.atOnce);
      await wait(s.way[0]);
      s.atOnce--;
      if (s.status !== 200)
        throw Object.assign(new Error('no'), { status: s.status, code: s.code });
      const now = places.get(editionId);
      const { locator, fraction, label } = body;
      const updatedAt = new Date(
        Math.min(Date.parse(body.clientUpdatedAt), Date.now()),
      ).toISOString();
      if (!now || now.updatedAt <= updatedAt)
        places.set(editionId, { editionId, locator, fraction, label, updatedAt });
      return places.get(editionId)!;
    },
  };
  return s;
}

const tick = async (ms = 0): Promise<void> => {
  await vi.advanceTimersByTimeAsync(ms);
};

/** The app, open on this device. Its timer begins when it is opened, and counts while the device is awake. */
function open(d: ReturnType<typeof device>, s: ReturnType<typeof server>) {
  const [opened, sleptBefore] = [Date.now(), d.slept];
  const clock = createServerClock(
    () => Date.now() - opened - (d.slept - sleptBefore) * 1000 + 5000,
    () => Date.now() + d.off * 1000,
  );
  let others = 0;
  /** An answer that was on its way for some seconds. */
  const heard = (late = 0) => clock.heard(Date.now() - late * 1000);
  const app = createPlaceKeeper({
    store: d.store,
    clock,
    onOtherPerson: () => others++,
    async put(editionId, body, leaving) {
      const answered = await s.put(editionId, body, leaving);
      const at = Date.now();
      await wait(s.way[1]);
      clock.heard(at);
      return answered;
    },
  });
  return {
    ...app,
    heard,
    others: () => others,
    /** They move, and it is kept `later` seconds after that. */
    async read(fraction: number, { later = 0, editionId = 'e1' } = {}) {
      const moment = app.moved();
      await tick(later * 1000);
      app.keep(placeAt(fraction, editionId), moment);
    },
  };
}

beforeEach(() => void vi.useFakeTimers({ now: START }));
afterEach(() => void vi.useRealTimers());

describe('keeping reading places until the server has them', () => {
  const setUp = (person = 'ann') => {
    const [d, s] = [device(), server()];
    const app = open(d, s);
    app.heard();
    app.signedIn(person);
    return { d, s, app };
  };

  it('sends a place with the time of the move, however late', async () => {
    const { d, s, app } = setUp();
    s.status = 0;
    await app.read(0.13, { later: 1.5 });
    const first = app.send('e1');
    await tick();
    expect(await first).toBeNull();
    // Meanwhile they read on somewhere else.
    s.places.set('e1', { ...placeAt(0.32), editionId: 'e1', updatedAt: iso(30) });
    s.status = 200;
    await tick(60_000);
    expect(s.got.at(-1)).toMatchObject({ clientUpdatedAt: iso(0), userId: 'ann' });
    expect(s.places.get('e1')!.fraction).toBe(0.32);
    expect(d.kept).toEqual([]);
    const sent = s.got.length;
    await tick(60 * 60_000);
    expect(s.got.length).toBe(sent);
  });

  it('is patient, and tries at once when there is news of the connection', async () => {
    const { s, app } = setUp();
    s.status = 503;
    await app.read(0.2);
    void app.send('e1');
    await tick(3 * 3600_000);
    expect(s.got.length).toBeGreaterThan(20);
    expect(s.got.length).toBeLessThan(60);
    s.status = 200;
    app.wake();
    await tick();
    expect(s.places.get('e1')!.updatedAt).toBe(iso(0));
  });

  it('sends it the next time when the app was closed first', async () => {
    const { d, s, app } = setUp();
    s.status = 0;
    await app.read(0.4);
    void app.send('e1', true);
    // (Right away: nothing runs any more once the page is closed.)
    expect(s.got).toHaveLength(1);
    expect(s.got[0]!.leaving).toBe(true);
    await tick();
    app.signedOut();
    s.status = 200;
    await tick(5000);
    open(d, s).signedIn('ann');
    await tick();
    expect(s.places.get('e1')).toMatchObject({ fraction: 0.4, updatedAt: iso(0) });
    expect(d.kept).toEqual([]);
  });

  it('never sends one person’s place for another', async () => {
    const { d, s, app } = setUp();
    s.status = 0;
    await app.read(0.4);
    void app.send('e1');
    await tick();
    s.got.length = 0;
    s.status = 200;
    // The session ran out: it waits for the same person.
    app.signedOut();
    await tick(3600_000);
    expect(s.got).toEqual([]);
    expect(d.kept).toHaveLength(1);
    app.signedIn('ben');
    await tick(3600_000);
    expect(await app.lookUp('e1', () => Promise.resolve(null))).toBeNull();
    app.signedIn('ann');
    await tick(3600_000);
    expect(s.got).toEqual([]);
    expect(d.kept).toEqual([]);
  });

  it('drops a place for good when the server says that someone else is here', async () => {
    const { d, s, app } = setUp();
    Object.assign(s, { status: 409, code: 'other_person' });
    await app.read(0.4);
    void app.send('e1');
    await tick();
    expect(d.kept).toEqual([]);
    expect(app.others()).toBe(1);
    await tick(3600_000);
    expect(s.got).toHaveLength(1);
  });

  it('forgets only their own when someone else is signed in already', async () => {
    const { d, s, app } = setUp();
    s.status = 503;
    await app.read(0.4);
    const ben = open(d, s);
    ben.signedIn('ben');
    expect(d.kept).toEqual([]);
    await ben.read(0.6);
    app.forget('ben');
    // The old window saves nothing any more.
    await app.read(0.5);
    expect(d.kept.map((p) => [p.userId, p.body.fraction])).toEqual([['ben', 0.6]]);
  });

  it('keeps nothing after signing out', async () => {
    const { d, s, app } = setUp();
    s.status = 0;
    await app.read(0.4);
    const sending = app.send('e1');
    app.forget();
    await tick();
    await sending;
    s.got.length = 0;
    app.signedIn('ann');
    await tick(3600_000);
    expect(s.got).toEqual([]);
    expect(d.kept).toEqual([]);
  });

  it('keeps the last move when the session ends before it was to be saved', async () => {
    const { d, s, app } = setUp();
    s.way = [5, 0];
    s.status = 401;
    await app.read(0.87);
    void app.send('e1');
    await tick(1000);
    const moment = app.moved();
    const done = app.beforeEnd(() => app.keep(placeAt(0.51), moment));
    await tick(500);
    app.signedOut();
    done();
    await tick(60_000);
    expect(d.kept.map((p) => p.body.fraction)).toEqual([0.51]);
    s.way = [0, 0];
    s.status = 200;
    app.signedIn('ann');
    await tick();
    expect(s.places.get('e1')).toMatchObject({ fraction: 0.51, updatedAt: iso(1) });
  });

  it('sends the newest place after the one that is on its way, and a refused one never again', async () => {
    const { d, s, app } = setUp();
    await app.read(0.1);
    const first = app.send('e1');
    await app.read(0.2, { later: 1 });
    await app.read(0.3, { later: 1 });
    const rest = [app.send('e1'), app.send('e1')];
    await tick();
    await Promise.all([first, ...rest]);
    expect(s.got.map((p) => p.fraction)).toEqual([0.1, 0.3]);
    Object.assign(s, { status: 404, code: 'not_found' });
    await app.read(0.5);
    void app.send('e1');
    await tick(3600_000);
    expect(s.got).toHaveLength(3);
    expect(d.kept).toEqual([]);
  });

  it.each(['http_403', '', undefined])(
    'keeps a place that something on the way refuses (%s), until Carrel has it',
    async (code) => {
      const { d, s, app } = setUp();
      Object.assign(s, { status: 403, code });
      await app.read(0.5);
      void app.send('e1');
      await tick(3600_000);
      expect(d.kept.map((p) => p.body.fraction)).toEqual([0.5]);
      s.status = 200;
      await tick(3600_000);
      expect(s.places.get('e1')?.fraction).toBe(0.5);
      expect(d.kept).toEqual([]);
    },
  );

  it('keeps the later of two windows’ places, whichever is saved last', async () => {
    const { d, s, app: one } = setUp();
    s.status = 503;
    const two = open(d, s);
    two.heard();
    two.signedIn('ann');
    const first = one.moved();
    await tick(500);
    await two.read(0.69);
    void two.send('e1', true);
    // The other window closes. This one saves only now.
    await tick(700);
    two.signedOut();
    one.keep(placeAt(0.87), first);
    void one.send('e1');
    await tick();
    expect(d.kept.map((p) => p.body.fraction)).toEqual([0.69]);
    s.status = 200;
    await tick(60_000);
    expect(s.places.get('e1')).toMatchObject({ fraction: 0.69, updatedAt: iso(0.5) });
    expect(d.kept).toEqual([]);
  });

  it('keeps the later one also when only one of the windows has heard the server since a sleep', async () => {
    const HOUR = 3600;
    for (const closed of [true, false])
      for (const first of ['heard', 'not'] as const) {
        vi.setSystemTime(START);
        const { d, s, app: hears } = setUp();
        const sleeper = open(d, s);
        sleeper.heard();
        sleeper.signedIn('ann');
        await tick();
        s.status = 0;
        d.slept = 8 * HOUR;
        await tick(d.slept * 1000);
        hears.heard();
        const [one, two] = first === 'heard' ? [hears, sleeper] : [sleeper, hears];
        await one.read(0.5);
        await tick(600_000);
        await two.read(0.7);
        if (closed) two.signedOut();
        expect(d.kept.map((p) => p.body.fraction)).toContain(0.7);
        // The first one has more to do with it, before the server is back.
        void one.send('e1');
        await tick(60_000);
        s.status = 200;
        await tick(3600_000);
        const what = `${first}, ${closed ? 'closed' : 'open'}`;
        expect(s.places.get('e1'), what).toMatchObject({
          fraction: 0.7,
          updatedAt: iso(8 * HOUR + 600),
        });
        expect(d.kept, what).toEqual([]);
        one.signedOut();
        two.signedOut();
      }
  });

  it('sends a few at a time when there are many', async () => {
    const { d, s, app } = setUp();
    s.status = 503;
    for (let i = 0; i < 60; i++) await app.read(0.5, { editionId: `e${i}` });
    app.signedOut();
    s.way = [0.2, 0];
    app.signedIn('ann');
    // As long as it fails, not all of them are tried.
    await tick(10_000);
    expect(s.got.length).toBeLessThanOrEqual(3);
    s.status = 200;
    await tick(60_000);
    expect(s.most).toBe(3);
    expect(s.places.size).toBe(60);
    expect(d.kept).toEqual([]);
  });

  it('opens a book at the newest place there is', async () => {
    const { s, app } = setUp();
    const lookUp = async (read = () => Promise.resolve(s.places.get('e1') ?? null)) => {
      const found = app.lookUp('e1', read);
      found.catch(() => {});
      await tick();
      return found;
    };
    expect(await lookUp()).toBeNull();
    await app.read(0.5);
    s.status = 503;
    expect((await lookUp())?.fraction).toBe(0.5);
    s.places.set('e1', { ...placeAt(0.7), editionId: 'e1', updatedAt: iso(20) });
    expect((await lookUp())?.fraction).toBe(0.7);
    s.status = 200;
    expect((await lookUp())?.fraction).toBe(0.7);
    // When the server can't be asked, that is said, as before.
    await expect(lookUp(() => Promise.reject(new Error('offline')))).rejects.toThrow();
  });
});

describe('when a place was reached, by the server’s clock', () => {
  /** Reads somewhere, and says when the server then thinks that was, in seconds from the start. */
  const when = async (
    { way = [0, 0], off = 0 }: { way?: [number, number]; off?: number },
    between: (d: ReturnType<typeof device>) => Promise<void> | void = () => {},
    heard = 0 as number | null,
  ) => {
    const [d, s] = [device(), server()];
    d.off = off;
    const app = open(d, s);
    if (heard !== null) app.heard(heard);
    app.signedIn('ann');
    await app.read(0.5);
    await between(d);
    s.way = way;
    void app.send('e1');
    await tick(60_000);
    return (Date.parse(s.places.get('e1')!.updatedAt) - START) / 1000;
  };

  it('is the same when the request takes long', async () => {
    expect(await when({ way: [12, 0] }, () => tick(2000))).toBe(0);
    vi.setSystemTime(START);
    expect(await when({ way: [0, 12] }, () => tick(2000))).toBe(0);
  });
  it('is right with a wrong clock, also when it is put right before the place is sent', async () => {
    for (const off of [3600, -86_400]) {
      vi.setSystemTime(START);
      expect(await when({ off })).toBe(0);
      vi.setSystemTime(START);
      const setRight = async (d: ReturnType<typeof device>) => {
        await tick(20_000);
        d.off = 0;
        await tick(20_000);
      };
      expect(await when({ off }, setRight)).toBe(0);
    }
  });
  it('is never later than it was, and right once an answer came quickly', async () => {
    expect(await when({}, undefined, 4)).toBe(0);
    vi.setSystemTime(START);
    // Nothing heard before the move, and the clock is an hour fast.
    expect(await when({ off: 3600 }, () => tick(3000), null)).toBe(0);
  });
  it('is right after a sleep, during which the timer stood still', async () => {
    const [d, s] = [device(), server()];
    const app = open(d, s);
    app.heard();
    app.signedIn('ann');
    // Reads in the morning, before anything was heard from the server.
    d.slept = 8 * 3600;
    await tick(d.slept * 1000);
    await app.read(0.5);
    void app.send('e1');
    await tick(1000);
    expect(s.places.get('e1')!.updatedAt).toBe(iso(d.slept));
    // Read in the evening, sent in the morning.
    s.status = 0;
    const evening = Date.now();
    await app.read(0.6);
    void app.send('e1');
    await tick(1000);
    d.slept *= 2;
    await tick(8 * 3600_000);
    s.status = 200;
    app.wake();
    await tick(1000);
    expect(Date.parse(s.places.get('e1')!.updatedAt)).toBe(evening);
  });
});

describe('when a place was reached, and the clock is set back while the device sleeps', () => {
  it('is never later than it was, with the app open or closed', async () => {
    for (const back of [1, 3, 8, 9, 30])
      for (const restart of [true, false]) {
        vi.setSystemTime(START);
        const [d, s] = [device(), server()];
        let app = open(d, s);
        app.heard();
        app.signedIn('ann');
        await tick(1000);
        s.status = 0;
        await app.read(0.6);
        void app.send('e1');
        await tick();
        if (restart) app.signedOut();
        d.slept = 8 * 3600;
        d.off = -back * 3600;
        // Meanwhile another device moves on.
        await tick(8 * 3600_000);
        s.places.set('e1', { ...placeAt(0.9), editionId: 'e1', updatedAt: iso(3600) });
        if (restart) {
          app = open(d, s);
          app.signedIn('ann');
        }
        await tick();
        app.wake();
        await tick();
        s.status = 200;
        await tick(3600_000);
        const what = `${back} hours, ${restart ? 'closed' : 'open'}`;
        expect(s.got.at(-1), what).toMatchObject({ fraction: 0.6, clientUpdatedAt: iso(1) });
        expect(s.places.get('e1')!.fraction, what).toBe(0.9);
        app.signedOut();
      }
  });

  it('isn’t taken for a later one when the clock was set forward, either', async () => {
    const [d, s] = [device(), server()];
    const app = open(d, s);
    app.heard();
    app.signedIn('ann');
    d.off = 3 * 3600;
    await tick(60_000);
    await app.read(0.6);
    s.places.set('e1', { ...placeAt(0.9), editionId: 'e1', updatedAt: iso(600) });
    await tick(1200_000);
    void app.send('e1');
    await tick(1000);
    expect(s.got.map((p) => p.clientUpdatedAt)).toEqual([iso(60)]);
    expect(s.places.get('e1')!.fraction).toBe(0.9);
  });
});

describe('when a place was reached, after the app was closed before it could be sent', () => {
  const HOUR = 3600;
  /**
   * The app is used at 0:00 (the first time shown), the device sleeps for eight hours, they read on without a
   * connection at 8:00, and the app is closed. At 10:00 it is opened again, with a connection. Meanwhile
   * someone's tablet, or their own, has saved a place at `other`. Resolves to what the server has then: the
   * place, and its time in hours.
   */
  const night = async ({
    off = [0, 0, 0],
    heard = true,
    other = 1,
  }: {
    /** How wrong the device's clock is, in hours: when the server was last heard, at the move, and later. */
    off?: [number, number, number];
    heard?: boolean;
    other?: number;
  }) => {
    vi.setSystemTime(START);
    const [d, s] = [device(), server()];
    d.off = off[0] * HOUR;
    const app = open(d, s);
    if (heard) app.heard();
    app.signedIn('ann');
    s.places.set('e1', { ...placeAt(0.32), editionId: 'e1', updatedAt: iso(other * HOUR) });
    s.status = 0;
    d.slept = 8 * HOUR;
    await tick(d.slept * 1000);
    d.off = off[1] * HOUR;
    await app.read(0.6);
    void app.send('e1', true);
    await tick();
    app.signedOut();
    await tick(2 * HOUR * 1000);
    d.off = off[2] * HOUR;
    s.status = 200;
    const again = open(d, s);
    again.signedIn('ann');
    await tick(1000);
    expect(d.kept).toEqual([]);
    const { fraction, updatedAt } = s.places.get('e1')!;
    return [fraction, (Date.parse(updatedAt) - START) / HOUR / 1000];
  };

  it('is right after a sleep of eight hours', async () => {
    expect(await night({})).toEqual([0.6, 8]);
    // Really later, on another device: that one stays.
    expect(await night({ other: 9 })).toEqual([0.32, 9]);
  });

  it('is right with a clock that is wrong all the time', async () => {
    for (const off of [-50, -1, 1, 50])
      expect(await night({ off: [off, off, off] }), `${off}`).toEqual([0.6, 8]);
  });

  it('is right when the clock was set after the move', async () => {
    for (const off of [-50, 1, 5, 50])
      expect(await night({ off: [off, off, 0] }), `${off}`).toEqual([0.6, 8]);
    for (const off of [-50, -1, -5, 50])
      expect(await night({ off: [0, 0, off] }), `${off}`).toEqual([0.6, 8]);
  });

  it('is right when a clock that was far off was set before the move', async () => {
    for (const off of [-50, 9, 50])
      expect(await night({ off: [off, 0, 0] }), `${off}`).toEqual([0.6, 8]);
  });

  it('is early, never late, when it can’t be known whether the clock was set before or after', async () => {
    // By as much as the clock was set. It still wins over a place from before that,
    expect(await night({ off: [3, 0, 0] })).toEqual([0.6, 5]);
    expect(await night({ off: [-1, -1, 0] })).toEqual([0.6, 7]);
    // and only another device that has moved in between is believed instead.
    expect(await night({ off: [3, 0, 0], other: 6 })).toEqual([0.32, 6]);
  });

  it('goes by the device’s clock when the server had never told its time', async () => {
    expect(await night({ heard: false })).toEqual([0.6, 8]);
    expect(await night({ heard: false, off: [5, 5, 5] })).toEqual([0.6, 8]);
    // Set back since: the move seems yet to come. It isn't lost, and counts as made now.
    expect(await night({ heard: false, off: [5, 5, 0] })).toEqual([0.6, 10]);
  });

  it('keeps the last move also when the clock is set back between two, or the app is closed twice', async () => {
    const [d, s] = [device(), server()];
    s.status = 0;
    d.off = 5 * HOUR;
    let app = open(d, s);
    app.signedIn('ann');
    await app.read(0.1);
    d.off = 0;
    await tick(60_000);
    await app.read(0.2);
    app.signedOut();
    app = open(d, s);
    app.signedIn('ann');
    await tick(60_000);
    await app.read(0.3);
    app.signedOut();
    s.status = 200;
    app = open(d, s);
    app.signedIn('ann');
    await tick(1000);
    expect(s.places.get('e1')).toMatchObject({ fraction: 0.3, updatedAt: iso(120) });
    expect(d.kept).toEqual([]);
  });

  it('opens the book there, also when only the asking works', async () => {
    const [d, s] = [device(), server()];
    const app = open(d, s);
    app.heard();
    app.signedIn('ann');
    s.status = 503;
    d.slept = 8 * HOUR;
    await tick(d.slept * 1000);
    await app.read(0.6);
    app.signedOut();
    const again = open(d, s);
    again.signedIn('ann');
    const tablet = { ...placeAt(0.32), editionId: 'e1', updatedAt: iso(HOUR) };
    const found = again.lookUp('e1', () => {
      again.heard();
      return Promise.resolve(tablet);
    });
    await tick();
    expect(await found).toMatchObject({ fraction: 0.6, updatedAt: iso(8 * HOUR) });
  });
});

describe('telling reading from looking', () => {
  const at = (fraction: number, moved = true) => ({ fraction, moved });
  it('counts every move, but not opening or a new layout', () => {
    const counts = followReading(false);
    expect([at(0.3, false), at(0.302), at(0.31, false), at(0.302)].map(counts)).toEqual([
      false,
      true,
      false,
      true,
    ]);
  });
  it('counts a visit once they have read on from it', () => {
    const counts = followReading(true);
    const seen = [
      at(0.5, false),
      at(0.52, false),
      at(0.525),
      at(0.526, false),
      at(0.531),
      at(0.52),
    ];
    expect(seen.map(counts)).toEqual([false, false, false, false, true, true]);
  });
});

describe('listening after the connection was lost', () => {
  const setUp = () => {
    const s = server();
    const sender = createPlaceSender({
      read: async (id) => s.places.get(id) ?? null,
      write: s.put,
    });
    /** Someone goes to `fraction` at this second, on this device. */
    const go = (fraction: number, at: number, since?: number, leaving = false) =>
      sender.send(
        'e1',
        { ...placeAt(fraction), clientUpdatedAt: iso(at) },
        since === undefined ? undefined : START + since * 1000,
        leaving,
      );
    const elsewhere = (at: number) =>
      void s.places.set('e1', { ...placeAt(0.9), editionId: 'e1', updatedAt: iso(at) });
    vi.setSystemTime(START + 3600_000);
    return { s, go, elsewhere };
  };

  it('counts, unless they went on elsewhere since then', async () => {
    const { s, go, elsewhere } = setUp();
    elsewhere(10);
    expect(await go(0.4, 60, 20)).toMatchObject({ fraction: 0.4, updatedAt: iso(60) });
    elsewhere(90);
    expect(await go(0.5, 120, 80)).toMatchObject({ fraction: 0.9, updatedAt: iso(90) });
    expect(s.got).toHaveLength(1);
    // With a connection the last move counts.
    expect(await go(0.5, 120)).toMatchObject({ fraction: 0.5 });
  });

  it('knows its own places', async () => {
    const { go } = setUp();
    await go(0.4, 60, 20);
    expect(await go(0.5, 90, 20)).toMatchObject({ fraction: 0.5, updatedAt: iso(90) });
  });

  it('gives way to a place from elsewhere when a closing page can’t ask', async () => {
    const { s, go, elsewhere } = setUp();
    elsewhere(30);
    expect(await go(0.5, 60, 20, true)).toMatchObject({ fraction: 0.9, updatedAt: iso(30) });
    s.places.clear();
    expect(await go(0.5, 60, 20, true)).toMatchObject({ fraction: 0.5, updatedAt: iso(20) });
  });
});
