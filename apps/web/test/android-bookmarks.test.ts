import type { AudioResponse, Bookmark, CarrelClient, PutBookmarkRequest } from '@carrel/client';
import { afterEach, beforeEach, expect, it, vi } from 'vite-plus/test';
import { newBookmark, whereIs } from '../../mobile/src/lib/bookmark';
import { openPhone, type Phone } from '../../mobile/src/offline/phone';
import { audioPlace, msIn } from '../../mobile/src/offline/timeline';
import { leave } from '../../mobile/src/session/session-store';
import { folderDisk, type FolderDisk, type Trouble } from './folder-disk';

// Bookmarks on Android: kept on the phone first, and sent until the server has them.

let disk: FolderDisk;
let phone: Phone;
let time: number;
/** What the server has. Null: it was deleted there. */
let server: Map<string, Bookmark | null>;
let asked: string[];
/** The book can't be opened by them now. */
let hidden: boolean;
/** What happens to the next request: it never arrives, or its answer gets lost. */
let trouble: null | 'offline' | 'lost';
/** The audiobook as the server has it. */
let audio: AudioResponse | null;
/** Called while a request is on its way. */
let meanwhile: (() => void) | null;

const fail = (status: number, code: string) => Object.assign(new Error(code), { status, code });
async function request<T>(name: string, act: () => T): Promise<T> {
  asked.push(name);
  if (trouble === 'offline') throw fail(0, 'network_error');
  const answer = act();
  const now = meanwhile;
  meanwhile = null;
  now?.();
  await Promise.resolve();
  if (trouble === 'lost') throw fail(0, 'network_error');
  return answer;
}
const client = {
  libraryCatalog: () =>
    request('library', () => {
      throw fail(500, 'internal');
    }),
  bookmarks: (tag?: string) =>
    request('all', () => {
      const bookmarks = hidden ? [] : [...server.values()].filter((b) => b !== null);
      const now = JSON.stringify(bookmarks);
      return now === tag ? null : { tag: now, bookmarks };
    }),
  putBookmark: (id: string, { userId, ...body }: PutBookmarkRequest) =>
    request(`put ${id} ${body.name}`, () => {
      expect(userId).toBe(phone.userId);
      const old = server.get(id);
      if (old === null) throw fail(410, 'deleted');
      if (hidden) throw fail(404, 'not_found');
      if (!old) server.set(id, { id, ...body });
      else if (old.changedAt < body.changedAt)
        server.set(id, { ...old, name: body.name, changedAt: body.changedAt });
      return server.get(id)!;
    }),
  deleteBookmark: (id: string) =>
    request(`delete ${id}`, () => {
      if (server.has(id)) server.set(id, null);
    }),
  audio: () =>
    request('audio', () => {
      if (!audio) throw fail(404, 'not_found');
      return audio;
    }),
} as unknown as CarrelClient;

function start(userId = 'ishmael') {
  phone = openPhone({ disk, userId, now: () => time });
  return phone;
}
const connect = () =>
  phone.connect({ client, url: 'http://carrel.test', remote: { url: '', headers: {} } as never });
const sync = () => phone.bookmarks.sync();
const save = (id: string, name: string | null = null) =>
  phone.bookmarks.save({
    id,
    name,
    editionId: 'moby',
    locator: { editionId: 'moby', href: 'c1' },
    fraction: 0.1,
    label: 'Chapter 1',
    createdAt: '2026-12-25T10:00:00.000Z',
  });
const here = () => phone.bookmarks.all.map((b) => `${b.id} ${b.name}`);
const there = () => [...server.values()].flatMap((b) => (b ? [`${b.id} ${b.name}`] : []));
const puts = () => asked.filter((a) => /^(put|delete)/.test(a));

beforeEach(() => {
  vi.useFakeTimers({ now: Date.parse('2026-12-25T10:00:00Z') });
  time = Date.now();
  disk = folderDisk();
  server = new Map();
  asked = [];
  hidden = false;
  trouble = null;
  meanwhile = null;
  audio = null;
  start();
});
afterEach(() => {
  phone.close();
  vi.useRealTimers();
  disk.end();
});

it('keeps one made offline over a restart, and sends it once', async () => {
  trouble = 'offline';
  connect();
  save('a');
  await sync();
  phone.close();
  start();
  expect([here(), phone.bookmarks.unsent]).toEqual([['a null'], 1]);
  trouble = null;
  asked = [];
  connect();
  await sync();
  expect([there(), phone.bookmarks.unsent]).toEqual([['a null'], 0]);
  await sync();
  expect(puts()).toEqual(['put a null']);
});

it('goes when the library can be reached again', async () => {
  save('a');
  const reachable = {
    ...client,
    libraryCatalog: async () => ({ tag: 'a', catalog: { books: [], shelves: [] } }) as never,
  } as CarrelClient;
  phone.connect({ client: reachable, url: 'http://carrel.test', remote: {} as never });
  await vi.waitFor(() => expect(there()).toEqual(['a null']));
});

it('tries again by itself when only sending it failed', async () => {
  connect();
  await sync();
  trouble = 'offline';
  save('a');
  await vi.advanceTimersByTimeAsync(40_000);
  trouble = null;
  expect(there()).toEqual([]);
  await vi.advanceTimersByTimeAsync(30_000);
  expect([there(), phone.bookmarks.unsent]).toEqual([['a null'], 0]);
  asked = [];
  await vi.advanceTimersByTimeAsync(300_000);
  expect(asked.filter((a) => a !== 'library')).toEqual([]);
});

it('shows what was added, renamed and deleted elsewhere', async () => {
  connect();
  save('a');
  save('b');
  await sync();
  server.set('a', { ...server.get('a')!, name: 'Web', changedAt: '2026-12-26T10:00:00.000Z' });
  server.set('b', null);
  server.set('c', { ...server.get('a')!, id: 'c', fraction: 0.05 });
  await sync();
  expect(here()).toEqual(['c Web', 'a Web']);
});

it('counts once when the answer got lost, and a later name from elsewhere stays', async () => {
  save('a', 'Here');
  trouble = 'lost';
  connect();
  await sync();
  expect([there(), phone.bookmarks.unsent]).toEqual([['a Here'], 1]);
  server.set('a', { ...server.get('a')!, name: 'Web', changedAt: '2026-12-26T10:00:00.000Z' });
  trouble = null;
  await sync();
  expect([here(), there(), phone.bookmarks.unsent]).toEqual([['a Web'], ['a Web'], 0]);
});

it('a name counts after the one before, also when the clock went back', async () => {
  connect();
  save('a', 'One');
  await sync();
  vi.setSystemTime(Date.parse('2026-12-20T10:00:00Z'));
  save('a', 'Two');
  await sync();
  expect([here(), there()]).toEqual([['a Two'], ['a Two']]);
});

it.each(['add', 'rename'])('changes made while an %s is sent go right after it', async (first) => {
  connect();
  if (first === 'rename') {
    save('a');
    await sync();
  }
  asked = [];
  meanwhile = () => {
    save('a', 'Later');
    save('b');
  };
  save('a', 'First');
  // (Once: nothing else has to happen for them to go.)
  await sync();
  expect(puts()).toEqual(['put a First', 'put a Later', 'put b null']);
  expect([there(), phone.bookmarks.unsent]).toEqual([['a Later', 'b null'], 0]);
});

it.each(['add', 'rename'])('one deleted while its %s is sent stays deleted', async (first) => {
  connect();
  if (first === 'rename') {
    save('a');
    await sync();
  }
  asked = [];
  meanwhile = () => phone.bookmarks.remove('a');
  save('a', 'First');
  await sync();
  expect(puts()).toEqual(['put a First', 'delete a']);
  expect([here(), there(), phone.bookmarks.unsent]).toEqual([[], [], 0]);
});

it('one deleted while the list is on its way stays deleted', async () => {
  connect();
  save('a');
  await sync();
  save('b');
  meanwhile = () => (meanwhile = () => phone.bookmarks.remove('a'));
  await sync();
  expect([here(), there()]).toEqual([['b null'], ['b null']]);
});

it.each([null, 'lost'] as const)('added and deleted offline: gone (add: %s)', async (add) => {
  if (add) {
    trouble = add;
    connect();
  }
  save('a');
  await sync();
  trouble = 'offline';
  phone.bookmarks.remove('a');
  await sync();
  expect([here(), phone.bookmarks.unsent]).toEqual([[], 1]);
  phone.close();
  start();
  expect(here()).toEqual([]);
  trouble = 'lost'; // The answer to the deletion too.
  connect();
  await sync();
  expect(phone.bookmarks.unsent).toBe(1);
  trouble = null;
  await sync();
  expect([here(), there(), phone.bookmarks.unsent]).toEqual([[], [], 0]);
});

it('a deletion beats a name, on either side', async () => {
  connect();
  save('a');
  save('b');
  await sync();
  trouble = 'offline';
  phone.bookmarks.remove('a');
  save('a', 'Too late');
  save('b', 'Mine');
  await sync();
  server.set('a', { ...server.get('a')!, name: 'Web', changedAt: '2026-12-26T10:00:00.000Z' });
  server.set('b', null);
  trouble = null;
  await sync();
  expect([here(), there(), phone.bookmarks.unsent]).toEqual([[], [], 0]);
});

it('waits while the book isn’t shared, but not a deletion', async () => {
  connect();
  save('old');
  await sync();
  hidden = true;
  save('new');
  phone.bookmarks.remove('old');
  await sync();
  expect([here(), phone.bookmarks.unsent]).toEqual([['new null'], 1]);
  hidden = false;
  await sync();
  expect([here(), there(), phone.bookmarks.unsent]).toEqual([['new null'], ['new null'], 0]);
});

it('one that the server won’t have doesn’t hold up the others', async () => {
  const put = client.putBookmark;
  const picky = {
    ...client,
    putBookmark: (id: string, body: PutBookmarkRequest) =>
      id === 'bad' ? Promise.reject(fail(400, 'bad_request')) : put(id, body),
  } as CarrelClient;
  save('bad');
  save('good');
  phone.connect({ client: picky, url: 'http://carrel.test', remote: {} as never });
  await sync();
  expect([there(), phone.bookmarks.unsent]).toEqual([['good null'], 1]);
});

it('stays with whoever made it, and goes when they sign out', async () => {
  save('a');
  save('b');
  phone.bookmarks.remove('b');
  phone.close();
  expect(() => save('c')).toThrow();
  start('ahab');
  connect();
  await sync();
  expect([here(), there(), puts()]).toEqual([[], [], []]);
  expect(phone.leftByOthers()).toBeGreaterThan(0);
  phone.close();
  start();
  expect([here(), phone.bookmarks.unsent]).toEqual([['a null'], 2]);
  expect(phone.signOut()).toBe(true);
  expect(disk.list('own')).toEqual(['ahab.db']);
  start('ahab');
  expect(phone.leftByOthers()).toBe(null);
});

it('says so when it can’t be read what the server doesn’t have', () => {
  save('a');
  phone.close();
  start();
  disk.troubleAt('fails', 1);
  expect(phone.bookmarks.unsent).toBe(null);
  expect(phone.bookmarks.unsent).toBe(1);
});

it('goes when they sign out, also when the database can’t be closed', () => {
  phone.close();
  const openDb = disk.openDb.bind(disk);
  disk.openDb = (path) => {
    const db = openDb(path);
    const close = () => {
      db.close();
      throw new Error('close failed');
    };
    return { ...db, close };
  };
  start();
  save('a');
  expect(phone.signOut()).toBe(true);
  expect([phone.closed, disk.list('own')]).toEqual([true, []]);
  expect(() => save('b')).toThrow();
});

it('goes when they sign out, also when another request hears that the token is gone', async () => {
  save('a');
  let token: string | null = 'token';
  const gone = await leave({
    letGo: () => void (token = null),
    // (As SessionProvider's `sessionEnded` does without books on the phone.)
    revoke: async () => {
      if (token) phone.close();
    },
    clear: async () => !phone.closed && phone.signOut(),
  });
  expect([gone, disk.list('own')]).toEqual([true, []]);
});

it('stays when their account can’t be deleted, and so does the sign-in', async () => {
  save('a');
  let token: string | null = 'token';
  const left = leave({
    letGo: () => void (token = null),
    revoke: () => Promise.reject(new Error('Sign in again')),
    clear: async () => phone.signOut(),
    goBack: () => void (token = 'token'),
  });
  await expect(left).rejects.toThrow('Sign in again');
  expect([token, phone.closed, phone.bookmarks.unsent]).toEqual(['token', false, 1]);
});

it('an answer for someone who has left changes nothing', async () => {
  save('a');
  connect();
  meanwhile = () => phone.close();
  await sync();
  start();
  expect(phone.bookmarks.unsent).toBe(1);
});

it('goes on in a new database when the old one is broken', () => {
  disk.put('own/ishmael.db', 'This is no database.'.repeat(100));
  expect(here()).toEqual([]);
  save('a');
  expect(here()).toEqual(['a null']);
  expect(phone.signOut()).toBe(true);
  expect(disk.list('own')).toEqual([]);
});

it('a full phone, or an app that ends, takes nothing away and brings nothing back', async () => {
  const kinds: Trouble[] = ['fails', 'ends', 'full'];
  for (const kind of kinds)
    for (let n = 1; ; n++) {
      phone.close();
      disk.end();
      disk = folderDisk();
      server.clear();
      trouble = 'offline';
      start();
      save('a');
      save('b');
      phone.close();
      start();
      trouble = null;
      connect();
      disk.troubleAt(kind, n);
      const done = { add: true, remove: true };
      try {
        save('c');
      } catch {
        done.add = false;
      }
      try {
        phone.bookmarks.remove('b');
      } catch {
        done.remove = false;
      }
      await sync();
      const { hit } = disk;
      phone.close();
      disk.restart();
      disk.heal();
      start();
      const at = `${kind} at ${n} (${hit})`;
      expect(here(), at).toContain('a null');
      if (done.add) expect(here(), at).toContain('c null');
      if (done.remove) expect(here(), at).not.toContain('b null');
      connect();
      await sync();
      const last = ['a', ...(done.remove ? [] : ['b']), ...(done.add ? ['c'] : [])];
      expect([here().sort(), there().sort()], at).toEqual([
        last.map((id) => `${id} null`),
        last.map((id) => `${id} null`),
      ]);
      expect(phone.bookmarks.unsent, at).toBe(0);
      if (!hit) break;
    }
});

/** An audiobook of these files, with their minutes. */
const recording = (...files: [string, number][]) => {
  let startMs = 0;
  const tracks = files.map(([fileId, minutes]) => {
    const track = { fileId, startMs, durationMs: minutes * MINUTE };
    startMs += track.durationMs;
    return track;
  });
  return { tracks, durationMs: startMs, chapters: [] } as unknown as AudioResponse;
};
const MINUTE = 60_000;
const listenTo = (id: string, from: AudioResponse, minute: number) => {
  const place = { locator: audioPlace('moby', from.tracks, minute * MINUTE), chapterLabel: 'Two' };
  const fraction = (minute * MINUTE) / from.durationMs;
  phone.bookmarks.save(newBookmark('moby', { ...place, fraction }, id, time));
};
const minutesThere = (id: string) => server.get(id)!.locator.audioMs! / MINUTE;

it('stays at its place in an older copy of an audiobook, and on the server', async () => {
  const old = recording(['one', 10], ['two', 10]);
  const copy = vi
    .spyOn(phone.downloads, 'copy')
    .mockReturnValue({ audio: old, files: [] } as never);
  listenTo('here', old, 12);
  // There is a longer first chapter now, and an introduction.
  audio = recording(['preface', 2], ['one-again', 13], ['two', 10]);
  trouble = 'offline';
  connect();
  await sync();
  trouble = null;
  await sync();
  expect(server.get('here')!.locator).toEqual({ editionId: 'moby', audioMs: 17 * MINUTE });
  expect(server.get('here')!.fraction).toBeCloseTo(17 / 25);

  const add = (id: string, minute: number) => {
    const b = { ...server.get('here')!, id, fraction: minute / 25 };
    server.set(id, { ...b, locator: { editionId: 'moby', audioMs: minute * MINUTE } });
  };
  add('elsewhere', 20);
  add('new chapter', 9);
  asked = [];
  await sync();
  const inCopy = () =>
    phone.bookmarks.all.map((b) => [b.id, msIn(old.tracks, b.locator)! / MINUTE]);
  // (What isn't in the copy is at the start of it.)
  expect(inCopy()).toEqual([
    ['new chapter', 0],
    ['here', 12],
    ['elsewhere', 15],
  ]);
  expect(asked).toEqual(['all', 'audio']);

  // A name goes with the place that it has there.
  phone.bookmarks.save({ ...phone.bookmarks.all[2]!, name: 'Whale' });
  await sync();
  expect([server.get('elsewhere')!.name, minutesThere('elsewhere')]).toEqual(['Whale', 20]);
  expect(inCopy()[2]).toEqual(['elsewhere', 15]);
  copy.mockRestore();
});

it('is as far in the audiobook as it is now, also when only a later chapter changed', async () => {
  audio = recording(['one', 10], ['two-again', 30]);
  listenTo('a', recording(['one', 10], ['two', 10]), 5);
  connect();
  await sync();
  expect([minutesThere('a'), server.get('a')!.fraction]).toEqual([5, 5 / 40]);
});

it('is where it was made when the audiobook is played from the server', async () => {
  audio = recording(['one', 10], ['two', 10]);
  listenTo('a', audio, 12);
  connect();
  await sync();
  expect(server.get('a')!.locator).toEqual({ editionId: 'moby', audioMs: 12 * MINUTE });
  expect(phone.bookmarks.all[0]!.locator).toEqual({ editionId: 'moby', audioMs: 12 * MINUTE });
  // The audiobook can't be opened now: that is for the bookmark itself to hear.
  audio = null;
  listenTo('b', recording(['one', 10], ['two', 10]), 3);
  await sync();
  expect(minutesThere('b')).toBe(3);
});

it('is saved and named as on the web', () => {
  const at = (href: string, more: { chapterLabel?: string; page?: number }) => {
    const place = { locator: { href, cfi: 'cfi' }, fraction: 0.5, chapterLabel: '', ...more };
    const made = newBookmark('moby', place, 'a', time);
    return [made.locator.href, whereIs({ ...made, changedAt: '' }).join(' · ')];
  };
  expect(at('c1', { chapterLabel: 'Chapter 1' })).toEqual(['c1', 'Chapter 1 · 50%']);
  expect(at('c1', {})).toEqual(['c1', '50%']);
  expect(at('c1', { chapterLabel: 'x'.repeat(600) })[1]).toBe(`${'x'.repeat(500)} · 50%`);
  expect(at('#page=12&y=0.25', { page: 12 })).toEqual(['#page=12&y=0.25', 'Page 12']);
  expect(at('#page=11&y=0.9', { page: 12 })).toEqual(['#page=12', 'Page 12']);
});
