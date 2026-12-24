import {
  ApiError,
  createPlaceKeeper,
  createServerClock,
  type BookDetail,
  type Progress,
  type PutProgressRequest,
  type UnsavedPlace,
} from '@carrel/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import { createDownloads, type Remote } from '../../mobile/src/offline/downloads';
import { createPlaceFile } from '../../mobile/src/offline/place-file';
import { whyItFailed } from '../../mobile/src/offline/why';
import { folderDisk } from './folder-disk';

const START = Date.parse('2026-12-24T10:00:00Z');
const MINUTE = 60_000;
let disk: ReturnType<typeof folderDisk>;
/** What the server has. */
let saved: Map<string, Progress>;
let connected: boolean;

/** The app, as it is after a start. */
function start(person = 'ishmael', before?: Parameters<typeof createPlaceFile>[1]) {
  const file = createPlaceFile(disk, before);
  const began = Date.now();
  const clock = createServerClock(() => Date.now() - began);
  const hear = () => {
    if (!connected) throw new ApiError(0, 'network_error', '');
    clock.heard(Date.now());
  };
  const places = createPlaceKeeper({
    store: file.store,
    clock,
    put: async (editionId, body: PutProgressRequest) => {
      hear();
      const old = saved.get(editionId);
      if (old && Date.parse(old.updatedAt) > Date.parse(body.clientUpdatedAt)) return old;
      const { locator, fraction, label, clientUpdatedAt } = body;
      const now = { editionId, locator, fraction, label, updatedAt: clientUpdatedAt };
      saved.set(editionId, now);
      return now;
    },
    onSaved: (progress) => file.heard(person, progress, true),
  });
  places.signedIn(person);
  return {
    file,
    places,
    read: (editionId: string, fraction: number) =>
      places.keep(
        { locator: { editionId, href: `at ${fraction}` }, fraction, label: `${fraction}` },
        places.moved(),
      ),
    at: (editionId: string) => file.last(person, editionId)?.fraction,
    /** What Android does: nothing more is run or written. */
    kill: () => places.signedOut(),
  };
}
const minutes = (n: number) => vi.advanceTimersByTimeAsync(n * MINUTE);

beforeEach(() => {
  vi.useFakeTimers({ now: START });
  disk = folderDisk();
  saved = new Map();
  connected = true;
});
afterEach(() => {
  vi.useRealTimers();
  disk.end();
});

describe('reading places on the phone', () => {
  it('brings six books read on a plane to the server, and still opens them there without it', async () => {
    const books = ['a', 'b', 'c', 'd', 'e', 'f'];
    let app = start();
    for (const b of books) app.read(b, 0.5);
    app.places.wake();
    await minutes(1);
    expect(saved.size).toBe(6);
    app.kill();

    connected = false;
    app = start();
    for (const [i, b] of books.entries()) {
      expect(app.at(b)).toBe(0.5);
      await minutes(1);
      // (One goes back to read something again.)
      app.read(b, b === 'c' ? 0.1 : 0.6 + i / 100);
    }
    const there = Object.fromEntries(books.map((b) => [b, app.at(b)]));
    app.kill();
    app = start();
    expect(Object.fromEntries(books.map((b) => [b, app.at(b)]))).toEqual(there);
    expect(app.file.unsent('ishmael')).toBe(6);

    connected = true;
    app.places.wake();
    await minutes(1);
    expect(Object.fromEntries([...saved].map(([b, p]) => [b, p.fraction]))).toEqual(there);
    expect(saved.get('c')?.fraction).toBe(0.1);
    expect(app.file.unsent('ishmael')).toBe(0);
    app.kill();

    connected = false;
    app = start();
    expect(Object.fromEntries(books.map((b) => [b, app.at(b)]))).toEqual(there);
  });

  it('keeps a place that hasn’t been sent when its download is removed', async () => {
    const edition = (id: string) => ({
      id: `${id}-e`,
      kind: 'ebook',
      format: 'epub',
      title: id,
      sizeBytes: 4,
      files: [{ id: `${id}-f`, name: `${id}.epub`, sizeBytes: 4, mime: '', url: '' }],
    });
    const books = ['a', 'b', 'c', 'd', 'e', 'f'].map(
      (id) => ({ id, title: id, editions: [edition(id)] }) as unknown as BookDetail,
    );
    const unreachable = async () => {
      throw new ApiError(0, 'network_error', '');
    };
    const downloads = (remote: Remote | null) => {
      const made = createDownloads({ disk, why: whyItFailed });
      made.signedIn('ishmael', remote);
      return made;
    };
    let phone = downloads({
      book: async (id) => books.find((b) => b.id === id)!,
      audio: unreachable,
      file: async () => ({ tag: 'v1', size: 4 }),
      download: async ({ to }) => disk.write(to, 'text'),
      cover: unreachable,
    });
    for (const b of books) phone.download(b, `${b.id}-e`);
    await vi.waitFor(() => expect(books.every((b) => phone.state(`${b.id}-e`)?.ready)).toBe(true));
    phone.ended();

    connected = false;
    let app = start();
    phone = downloads(null);
    for (const [i, b] of books.entries()) {
      expect(phone.copy(`${b.id}-e`)).not.toBeNull();
      app.read(`${b.id}-e`, 0.2 + i / 10);
      await minutes(1);
    }
    app.kill();
    app = start();
    phone = downloads(null);
    phone.remove('c-e');

    connected = true;
    app.places.wake();
    await minutes(1);
    expect(saved.size).toBe(6);
    expect(saved.get('c-e')?.fraction).toBe(0.4);
    app.kill();

    connected = false;
    app = start();
    phone = downloads(null);
    expect(phone.books().map((b) => b.id)).toEqual(['a', 'b', 'd', 'e', 'f']);
    for (const b of phone.books())
      expect(app.at(`${b.id}-e`)).toBe(saved.get(`${b.id}-e`)!.fraction);
  });

  it('takes a later place from elsewhere, but never over a move that the server hasn’t got', async () => {
    const app = start();
    app.read('a', 0.5);
    app.places.wake();
    await minutes(1);
    const other = (fraction: number, updatedAt: number): Progress => ({
      editionId: 'a',
      locator: { editionId: 'a' },
      fraction,
      label: '',
      updatedAt: new Date(updatedAt).toISOString(),
    });
    // An answer that was on its way for long.
    app.file.heard('ishmael', other(0.2, START - MINUTE));
    expect(app.at('a')).toBe(0.5);
    app.file.heard('ishmael', other(0.8, Date.now()));
    expect(app.at('a')).toBe(0.8);
    connected = false;
    await minutes(1);
    app.read('a', 0.3);
    app.file.heard('ishmael', other(0.9, Date.now() + MINUTE));
    expect(app.at('a')).toBe(0.3);
  });

  it('opens where the server says after it has answered with a later place', async () => {
    const app = start();
    connected = false;
    app.read('a', 0.5);
    await minutes(5);
    const later = {
      editionId: 'a',
      locator: { editionId: 'a' },
      fraction: 0.7,
      label: '',
      updatedAt: new Date(Date.now()).toISOString(),
    };
    saved.set('a', later);
    connected = true;
    app.places.wake();
    await minutes(1);
    expect(app.at('a')).toBe(0.7);
    expect(app.file.unsent('ishmael')).toBe(0);
  });

  it('takes over what an older app has kept, once', () => {
    const body = { locator: { editionId: 'a' }, fraction: 0.4, label: '' };
    const old: UnsavedPlace = {
      userId: 'ishmael',
      body: { ...body, clientUpdatedAt: new Date(START).toISOString() },
      own: START,
      diff: 0,
    };
    let kept = [old];
    const before = { take: () => kept, clear: () => void (kept = []) };
    connected = false;
    let app = start('ishmael', before);
    expect(app.at('a')).toBe(0.4);
    expect(app.file.unsent('ishmael')).toBe(1);
    expect(kept).toEqual([]);
    app.kill();
    app = start('ishmael', before);
    expect(app.file.unsent('ishmael')).toBe(1);
  });

  it('leaves the old or the new places when Android ends the app while it writes', () => {
    connected = false;
    let app = start();
    app.read('a', 0.4);
    disk.diesAt = 'places.json';
    app.read('a', 0.5);
    disk.diesAt = null;
    app.kill();
    app = start();
    expect(app.at('a')).toBe(0.4);
    expect(app.file.unsent('ishmael')).toBe(1);
  });

  it('has nothing for someone else, and nothing after signing out', () => {
    connected = false;
    let app = start();
    app.read('a', 0.4);
    app.kill();
    app = start('ahab');
    app.file.forget('ahab');
    expect(app.at('a')).toBeUndefined();
    expect(app.file.last('ishmael', 'a')).toBeNull();
    app.read('a', 0.9);
    app.places.forget();
    app.file.forget();
    expect(disk.files().map((f) => disk.read(f))).toEqual([
      JSON.stringify({ version: 1, unsent: [], last: {} }),
    ]);
  });
});
