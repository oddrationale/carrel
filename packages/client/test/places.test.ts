import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import type { Progress, PutProgressRequest } from '@carrel/shared';
import { createPlaceKeeper, followReading, type UnsavedPlace } from '../src/index.js';

const START = Date.parse('2026-05-01T10:00:00Z');
const iso = (seconds: number) => new Date(START + seconds * 1000).toISOString();
const placeAt = (fraction: number, seconds: number, editionId = 'e1'): PutProgressRequest => ({
  locator: { editionId, href: `c.xhtml#${fraction}`, fraction },
  fraction,
  label: `at ${fraction}`,
  clientUpdatedAt: iso(seconds),
});

/** What stays on a device, whatever happens to the app. */
function device() {
  const kept = new Map<string, UnsavedPlace>();
  const id = (p: UnsavedPlace) => p.body.locator.editionId;
  return {
    kept,
    store: {
      all: () => [...kept.values()],
      set: (p: UnsavedPlace) => void kept.set(id(p), p),
      remove(p: UnsavedPlace) {
        if (kept.get(id(p))?.body.clientUpdatedAt === p.body.clientUpdatedAt) kept.delete(id(p));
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
    put: async (editionId: string, body: PutProgressRequest, leaving: boolean) => {
      got.push({ ...body, leaving });
      await Promise.resolve();
      if (s.status !== 200) throw Object.assign(new Error('no'), { status: s.status });
      const now = places.get(editionId);
      const { locator, fraction, label, clientUpdatedAt: updatedAt } = body;
      if (!now || now.updatedAt <= updatedAt)
        places.set(editionId, { editionId, locator, fraction, label, updatedAt });
      return places.get(editionId)!;
    },
  };
  return s;
}

const tick = (ms = 0) => vi.advanceTimersByTimeAsync(ms);

beforeEach(() => void vi.useFakeTimers({ now: START }));
afterEach(() => void vi.useRealTimers());

describe('keeping reading places until the server has them', () => {
  it('sends a place with the time of the move, however late', async () => {
    const [d, s] = [device(), server()];
    const app = createPlaceKeeper({ store: d.store, put: s.put });
    app.signedIn('ann');
    s.status = 0;
    app.keep(placeAt(0.13, 0));
    await tick(1500);
    expect(await app.send('e1')).toBeNull();
    // Meanwhile they read on somewhere else.
    s.places.set('e1', { ...placeAt(0.32, 30), editionId: 'e1', updatedAt: iso(30) });
    s.status = 200;
    await tick(60_000);
    expect(s.got.at(-1)).toMatchObject({ clientUpdatedAt: iso(0), userId: 'ann' });
    expect(s.got.at(-1)!.sentAt! > iso(1)).toBe(true);
    expect(s.places.get('e1')!.fraction).toBe(0.32);
    expect(d.kept.size).toBe(0);
    const sent = s.got.length;
    await tick(60 * 60_000);
    expect(s.got.length).toBe(sent);
  });

  it('is patient, and tries at once when there is news of the connection', async () => {
    const [d, s] = [device(), server()];
    const app = createPlaceKeeper({ store: d.store, put: s.put });
    app.signedIn('ann');
    s.status = 503;
    app.keep(placeAt(0.2, 0));
    await app.send('e1');
    await tick(3 * 3600_000);
    expect(s.got.length).toBeLessThan(50);
    s.status = 200;
    app.wake();
    await tick();
    expect(s.places.get('e1')!.updatedAt).toBe(iso(0));
  });

  it('sends it the next time when the app was closed first', async () => {
    const [d, s] = [device(), server()];
    s.status = 0;
    const before = createPlaceKeeper({ store: d.store, put: s.put });
    before.signedIn('ann');
    before.keep(placeAt(0.4, 5));
    void before.send('e1', true);
    // (Right away: nothing runs any more once the page is closed.)
    expect(s.got).toHaveLength(1);
    expect(s.got[0]!.leaving).toBe(true);
    await tick();
    before.signedOut();
    s.status = 200;
    const after = createPlaceKeeper({ store: d.store, put: s.put });
    after.signedIn('ann');
    await tick();
    expect(s.places.get('e1')).toMatchObject({ fraction: 0.4, updatedAt: iso(5) });
    expect(d.kept.size).toBe(0);
  });

  it('never sends one person’s place for another', async () => {
    const [d, s] = [device(), server()];
    s.status = 0;
    const app = createPlaceKeeper({ store: d.store, put: s.put });
    app.signedIn('ann');
    app.keep(placeAt(0.4, 5));
    await app.send('e1');
    s.got.length = 0;
    s.status = 200;
    // The session ran out: it waits for the same person.
    app.signedOut();
    await tick(3600_000);
    expect(s.got).toEqual([]);
    expect(d.kept.size).toBe(1);
    app.signedIn('ben');
    await tick(3600_000);
    expect(await app.lookUp('e1', () => Promise.resolve(null))).toBeNull();
    app.signedIn('ann');
    await tick(3600_000);
    expect(s.got).toEqual([]);
    expect(d.kept.size).toBe(0);
  });

  it('keeps nothing after signing out', async () => {
    const [d, s] = [device(), server()];
    s.status = 0;
    const app = createPlaceKeeper({ store: d.store, put: s.put });
    app.signedIn('ann');
    app.keep(placeAt(0.4, 5));
    const sending = app.send('e1');
    app.forget();
    await sending;
    s.got.length = 0;
    app.signedIn('ann');
    await tick(3600_000);
    expect(s.got).toEqual([]);
    expect(d.kept.size).toBe(0);
  });

  it('sends the newest place after the one that is on its way, and a refused one never again', async () => {
    const [d, s] = [device(), server()];
    const app = createPlaceKeeper({ store: d.store, put: s.put });
    app.signedIn('ann');
    app.keep(placeAt(0.1, 0));
    const first = app.send('e1');
    app.keep(placeAt(0.2, 1));
    app.keep(placeAt(0.3, 2));
    await Promise.all([first, app.send('e1'), app.send('e1')]);
    expect(s.got.map((p) => p.fraction)).toEqual([0.1, 0.3]);
    s.status = 404;
    app.keep(placeAt(0.5, 3));
    await app.send('e1');
    await tick(3600_000);
    expect(s.got).toHaveLength(3);
    expect(d.kept.size).toBe(0);
  });

  it('opens a book at the newest place there is', async () => {
    const [d, s] = [device(), server()];
    const app = createPlaceKeeper({ store: d.store, put: s.put });
    const read = () => Promise.resolve(s.places.get('e1') ?? null);
    app.signedIn('ann');
    expect(await app.lookUp('e1', read)).toBeNull();
    app.keep(placeAt(0.5, 10));
    s.status = 503;
    expect((await app.lookUp('e1', read))?.fraction).toBe(0.5);
    s.places.set('e1', { ...placeAt(0.7, 20), editionId: 'e1', updatedAt: iso(20) });
    expect((await app.lookUp('e1', read))?.fraction).toBe(0.7);
    s.status = 200;
    expect((await app.lookUp('e1', read))?.fraction).toBe(0.7);
    // When the server can't be asked, that is said, as before.
    await expect(app.lookUp('e1', () => Promise.reject(new Error('offline')))).rejects.toThrow();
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
