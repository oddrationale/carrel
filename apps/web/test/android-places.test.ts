import {
  type BookDetail,
  type Progress,
  type PutProgressRequest,
  type UnsavedPlace,
} from '@carrel/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import type { Remote } from '../../mobile/src/offline/downloads';
import { openPhone, type PhoneOptions } from '../../mobile/src/offline/phone';
import { folderDisk, type FolderDisk } from './folder-disk';
import { offline } from './phone-server';

const START = Date.parse('2026-12-24T10:00:00Z');
const MINUTE = 60_000;
let disk: FolderDisk;
let remote: Remote;
/** What the server has. */
let saved: Map<string, Progress>;
let connected: boolean;

/** The app, as it is after a start. */
function start(person = 'ishmael', options: Partial<PhoneOptions> = {}) {
  const phone = openPhone({ disk, userId: person, ...options });
  const client = {
    book: async () => Promise.reject(offline()),
    libraryCatalog: async () => Promise.reject(offline()),
    progress: async (editionId: string) => {
      hear();
      return saved.get(editionId) ?? null;
    },
    putProgress: async (editionId: string, body: PutProgressRequest) => {
      hear();
      const old = saved.get(editionId);
      if (old && Date.parse(old.updatedAt) > Date.parse(body.clientUpdatedAt)) return old;
      const { locator, fraction, label, clientUpdatedAt } = body;
      const now = { editionId, locator, fraction, label, updatedAt: clientUpdatedAt };
      saved.set(editionId, now);
      return now;
    },
  };
  const hear = () => {
    if (!connected) throw offline();
    phone.clock.heard(Date.now());
  };
  phone.connect({ client, url: 'https://a', remote });
  const { places } = phone;
  return {
    phone,
    client,
    read: (editionId: string, fraction: number) =>
      places.keep(
        { locator: { editionId, href: `at ${fraction}` }, fraction, label: `${fraction}` },
        places.moved(),
      ),
    at: (editionId: string) => phone.lastPlace(editionId)?.fraction,
    /** What Android does: nothing more is run or written. */
    kill: () => phone.close(),
  };
}
const minutes = (n: number) => vi.advanceTimersByTimeAsync(n * MINUTE);

beforeEach(() => {
  vi.useFakeTimers({ now: START });
  disk = folderDisk();
  saved = new Map();
  connected = true;
  const unreachable = async () => Promise.reject(offline());
  remote = {
    server: 'https://a',
    headers: () => ({}),
    addressOf: (id) => id,
    book: unreachable,
    audio: unreachable,
    file: unreachable,
    download: unreachable,
    cover: unreachable,
    ended: () => {},
  };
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
    app.phone.wake();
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
    expect(app.phone.unsent).toBe(6);

    connected = true;
    app.phone.wake();
    await minutes(1);
    expect(Object.fromEntries([...saved].map(([b, p]) => [b, p.fraction]))).toEqual(there);
    expect(saved.get('c')?.fraction).toBe(0.1);
    expect(app.phone.unsent).toBe(0);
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
    remote = {
      ...remote,
      book: async (id) => books.find((b) => b.id === id)!,
      file: async () => ({ tag: 'v1', size: 4 }),
      download: async ({ to }) => disk.put(to, 'PK..'),
    };
    let app = start();
    let phone = app.phone.downloads;
    for (const b of books) phone.download(b, `${b.id}-e`);
    await vi.waitFor(() => expect(books.every((b) => phone.state(`${b.id}-e`)?.ready)).toBe(true));
    app.kill();

    connected = false;
    app = start();
    phone = app.phone.downloads;
    for (const [i, b] of books.entries()) {
      expect(phone.copy(`${b.id}-e`)).not.toBeNull();
      app.read(`${b.id}-e`, 0.2 + i / 10);
      await minutes(1);
    }
    app.kill();
    app = start();
    phone = app.phone.downloads;
    phone.remove('c-e');

    connected = true;
    app.phone.wake();
    await minutes(1);
    expect(saved.size).toBe(6);
    expect(saved.get('c-e')?.fraction).toBe(0.4);
    app.kill();

    connected = false;
    app = start();
    phone = app.phone.downloads;
    expect(phone.books().map((b) => b.id)).toEqual(['a', 'b', 'd', 'e', 'f']);
    for (const b of phone.books())
      expect(app.at(`${b.id}-e`)).toBe(saved.get(`${b.id}-e`)!.fraction);
  });

  it('takes a later place from elsewhere, but never over a move that the server hasn’t got', async () => {
    const app = start();
    app.read('a', 0.5);
    app.phone.wake();
    await minutes(1);
    const other = (fraction: number, updatedAt: number): Progress => ({
      editionId: 'a',
      locator: { editionId: 'a' },
      fraction,
      label: '',
      updatedAt: new Date(updatedAt).toISOString(),
    });
    const hears = async (progress: Progress) => {
      const client = { ...app.client, progress: async () => progress };
      await app.phone.lookUpPlace(client, 'a').catch(() => {});
    };
    // An answer that was on its way for long.
    await hears(other(0.2, START - MINUTE));
    expect(app.at('a')).toBe(0.5);
    await hears(other(0.8, Date.now()));
    expect(app.at('a')).toBe(0.8);
    connected = false;
    await minutes(1);
    app.read('a', 0.3);
    await hears(other(0.9, Date.now() + MINUTE));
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
    app.phone.wake();
    await minutes(1);
    expect(app.at('a')).toBe(0.7);
    expect(app.phone.unsent).toBe(0);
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
    let app = start('ishmael', { before });
    expect(app.at('a')).toBe(0.4);
    expect(app.phone.unsent).toBe(1);
    expect(kept).toEqual([]);
    app.kill();
    app = start('ishmael', { before });
    expect(app.phone.unsent).toBe(1);
  });

  it('takes over the file that everyone shared, each their own part', () => {
    connected = false;
    const place = (userId: string, editionId: string, fraction: number): UnsavedPlace => ({
      userId,
      body: {
        locator: { editionId },
        fraction,
        label: '',
        clientUpdatedAt: new Date(START).toISOString(),
      },
      own: START,
      diff: 0,
    });
    const last = (editionId: string, fraction: number) => ({
      [editionId]: {
        editionId,
        locator: { editionId },
        fraction,
        label: '',
        updatedAt: new Date(START).toISOString(),
      },
    });
    const shared = JSON.stringify({
      version: 1,
      unsent: [place('ishmael', 'a', 0.4), place('ahab', 'a', 0.9)],
      last: { ishmael: last('b', 0.2), ahab: last('b', 0.8) },
    });
    disk.put('places.json', shared);
    // It can't be read at first, and they leave before it can.
    disk.unreadable = 'places.json';
    let app = start('ahab');
    app.read('c', 0.3);
    expect(app.phone.signOut()).toBe(true);
    app = start('ishmael');
    app.read('c', 0.6);
    disk.heal();
    app.kill();
    app = start('ishmael');
    expect(['a', 'b', 'c'].map(app.at)).toEqual([0.4, 0.2, 0.6]);
    expect(app.phone.unsent).toBe(2);
    expect(app.phone.leftByOthers()).toBeNull();
    expect(disk.all().filter((f) => !f.startsWith('places/ishmael/'))).toEqual(['reserve']);
    app.kill();
    app = start('ahab');
    expect(['a', 'b', 'c'].map(app.at)).toEqual([undefined, undefined, undefined]);
  });

  it('keeps what waits while the file can’t be read, over many starts', async () => {
    connected = false;
    let app = start();
    app.read('a', 0.4);
    app.read('b', 0.5);
    app.kill();
    // (Only this one: what is written now can be read.)
    disk.unreadable = disk.all().findLast((f) => f.startsWith('places/'))!;
    app = start();
    app.read('c', 0.6);
    app.kill();
    app = start();
    app.read('d', 0.7);
    app.kill();
    app = start();
    expect([app.at('c'), app.at('d')]).toEqual([0.6, 0.7]);
    disk.heal();
    expect(['a', 'b', 'c', 'd'].map(app.at)).toEqual([0.4, 0.5, 0.6, 0.7]);
    connected = true;
    app.phone.wake();
    await minutes(1);
    expect(saved.size).toBe(4);
  });

  it('goes on after a broken file', () => {
    connected = false;
    start().read('a', 0.4);
    for (const f of disk.all()) if (f.startsWith('places/')) disk.put(f, '["12",{"val');
    let app = start();
    app.read('b', 0.5);
    app.kill();
    app = start();
    expect(app.at('b')).toBe(0.5);
  });

  it('can still write a place when the phone is full, and says so when it can’t', () => {
    connected = false;
    const onFull = vi.fn();
    let app = start('ishmael', { onFull });
    app.read('a', 0.4);
    disk.full = true;
    disk.makesRoom = 'reserve';
    app.read('a', 0.5);
    app.kill();
    app = start('ishmael', { onFull });
    expect(app.at('a')).toBe(0.5);
    expect(onFull).not.toHaveBeenCalled();
    disk.full = true;
    disk.makesRoom = null;
    app.read('a', 0.6);
    app.read('a', 0.7);
    expect(onFull).toHaveBeenCalledTimes(1);
    expect(app.at('a')).toBe(0.7);
  });
});
