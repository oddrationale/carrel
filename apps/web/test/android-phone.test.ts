import { appendFileSync } from 'node:fs';
import {
  ApiError,
  type Progress,
  type PutProgressRequest,
  type UnsavedPlace,
  type User,
} from '@carrel/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import { openPhone, type Phone } from '../../mobile/src/offline/phone';
import { SmallFile } from '../../mobile/src/offline/small-file';
import {
  createSessionStore,
  provenFetch,
  replaceSignIn,
  SESSION_KEYS,
} from '../../mobile/src/session/session-store';
import { folderDisk, type FolderDisk, type Trouble } from './folder-disk';
import { makeServer } from './phone-server';

/**
 * What nothing may break: no single fault of the phone's storage, wherever it comes, takes a book or a place
 * away, and nothing of one person ever reaches another. So these go through every step on the way.
 */
const START = Date.parse('2026-12-24T10:00:00Z');
const OLD = 'PK Call me Ishmael.';
const NEW = 'PK Call me Ishmael, please.';
/** What is there can't be seen until it is over. */
const HIDES: Trouble[] = ['unreadable', 'blind'];
const KINDS: Trouble[] = ['fails', 'cut', 'ends', 'full', 'unreadable', 'blank', 'blind'];
/** Long enough for every pause between two tries, and for the next refresh. */
const awhile = () => vi.advanceTimersByTimeAsync(11 * 60_000);

/** One phone with a server for each person, who can come and go. */
function makeWorld(like?: {
  disk: FolderDisk;
  before: UnsavedPlace[];
  secrets: Map<string, string>;
}) {
  const disk = folderDisk(like?.disk);
  /** The phone's secure storage. */
  const secrets = new Map(like?.secrets);
  const sessions = createSessionStore({
    get: async (key) => (disk.touch('get', key), secrets.get(key) ?? null),
    set: async (key, value) => (disk.touch('set', key), void secrets.set(key, value)),
    remove: async (key) => (disk.touch('set', key), void secrets.delete(key)),
  });
  const people = new Map<string, ReturnType<typeof makePerson>>();
  const makePerson = (userId: string) => {
    const server = makeServer(() => disk);
    const saved = new Map<string, Progress>();
    const online = () => {
      if (disk.ended) throw new ApiError(0, 'network_error', '');
      if (server.down) throw server.down();
    };
    const client = {
      book: (id: string) => server.remote.book(id),
      progress: async (editionId: string) => {
        server.asked.push(`place ${editionId}`);
        online();
        return saved.get(editionId) ?? null;
      },
      putProgress: async (editionId: string, body: PutProgressRequest) => {
        server.asked.push(`save ${editionId}`);
        online();
        if (body.userId !== userId) throw new Error('Someone else’s place');
        const { locator, fraction, label, clientUpdatedAt } = body;
        const now = { editionId, locator, fraction, label, updatedAt: clientUpdatedAt };
        const old = saved.get(editionId);
        if (old && Date.parse(old.updatedAt) > Date.parse(clientUpdatedAt)) return old;
        saved.set(editionId, now);
        return now;
      },
      libraryCatalog: (tag?: string) => server.libraryCatalog(tag),
    };
    return { server, saved, client };
  };
  const world = {
    disk,
    secrets,
    sessions,
    phone: null as unknown as Phone,
    /** What an app from before had with the sign-in. */
    before: [] as UnsavedPlace[],
    of(userId: string) {
      let person = people.get(userId);
      if (!person) people.set(userId, (person = makePerson(userId)));
      return person;
    },
    /** The app starts, or someone signs in. */
    start(userId: string, connected = true) {
      if (world.phone) world.phone.close();
      disk.restart();
      return world.enter(userId, connected);
    },
    /** The same, with the trouble there is. */
    enter(userId: string, connected = true) {
      if (world.phone) world.phone.close();
      world.phone = openPhone({
        disk,
        userId,
        before: { take: () => world.before, clear: () => void (world.before = []) },
      });
      world.phone.connect(connected ? world.connection(userId) : null);
      return world.phone;
    },
    connection(userId: string) {
      const { client, server } = world.of(userId);
      return { client, url: `https://${userId}`, remote: server.remote };
    },
    read(editionId: string, fraction: number) {
      const { places } = world.phone;
      const locator = { editionId, href: `at ${fraction}` };
      places.keep({ locator, fraction, label: `${fraction}` }, places.moved());
    },
    at: (editionId: string) => world.phone.lastPlace(editionId)?.fraction,
    textOf: (editionId: string) =>
      world.phone.downloads
        .copy(editionId)
        ?.files.map((f) => disk.text(f.uri.slice(`file://${disk.root}/`.length)))
        .join('|'),
    /** Everything of theirs, byte for byte. */
    filesOf: (userId: string) =>
      Object.fromEntries(
        disk
          .all()
          .filter((f) => f.includes(`/${userId}/`))
          .map((f) => [f, disk.text(f)]),
      ),
    end() {
      world.phone?.close();
      disk.end();
    },
  };
  if (like) world.before = [...like.before];
  return world;
}
type World = ReturnType<typeof makeWorld>;

const stock = (w: World) => {
  const { server } = w.of('ishmael');
  server.audiobook('moby', ['one', 'two']);
  server.ebook('moby', OLD, { coverUrl: '/cover?v=1' }, 'epub');
  w.of('ahab').server.ebook('whale', 'PK Thar she blows', {}, 'epub');
};

/** Both have a book and a place that isn't sent. Ishmael is signed in. */
async function lived() {
  const w = makeWorld();
  stock(w);
  w.start('ahab');
  w.phone.downloads.download(w.of('ahab').server.books.get('whale')!, 'whale-e');
  await awhile();
  w.start('ahab', false);
  w.read('whale-e', 0.9);
  w.start('ishmael');
  const book = w.of('ishmael').server.books.get('moby')!;
  w.phone.downloads.download(book, 'moby-e');
  w.phone.downloads.download(book, 'moby-a');
  await awhile();
  w.start('ishmael', false);
  w.read('moby-e', 0.1);
  await vi.advanceTimersByTimeAsync(1000);
  w.read('moby-a', 0.2);
  await vi.advanceTimersByTimeAsync(1000);
  expect(w.textOf('moby-e')).toBe(OLD);
  expect(w.textOf('moby-a')).toBe('one|two');
  return w;
}

let worlds: World[];
const track = (w: World) => (worlds.push(w), w);
beforeEach(() => {
  vi.useFakeTimers({ now: START });
  worlds = [];
});
afterEach(() => {
  for (const w of worlds) w.end();
  vi.useRealTimers();
});

/** `act` with each kind of trouble at each step of it, and `check` after the app was started again. */
async function everywhere(
  base: World,
  act: (w: World) => unknown,
  check: (w: World, kind: Trouble) => unknown,
  signedIn = true,
) {
  const steps: Record<string, number> = {};
  for (const kind of KINDS)
    for (let n = 1; ; n++) {
      const w = makeWorld(base);
      stock(w);
      try {
        if (signedIn) w.start('ishmael', false);
        w.disk.makesRoom = 'reserve';
        w.disk.troubleAt(kind, n);
        await act(w);
        if (!w.disk.hit) {
          steps[kind] = n - 1;
          break;
        }
        await check(w, kind);
      } catch (error) {
        throw new Error(`${kind} at step ${n}, ${w.disk.hit}: ${String(error)}`, { cause: error });
      } finally {
        w.end();
      }
    }
  // (It did go through them.)
  for (const kind of KINDS) expect(steps[kind]).toBeGreaterThan(5);
  if (process.env.STEPS) appendFileSync(process.env.STEPS, `${JSON.stringify(steps)}\n`);
}

/** The app starts with what lasts, is used for a while, and then all is well again. */
async function laterOn(w: World, connected = true) {
  w.start('ishmael', false);
  if (connected) {
    w.start('ishmael');
    await awhile();
  }
  w.disk.heal();
  w.start('ishmael', false);
}
const ahabsAreThere = (w: World, sent = false) => {
  w.start('ahab', false);
  expect(w.textOf('whale-e')).toBe('PK Thar she blows');
  expect(w.at('whale-e')).toBe(0.9);
  expect(w.phone.unsent).toBe(sent ? 0 : 1);
};

describe('with trouble at every step of the storage', () => {
  it('saving a place never loses one', { timeout: 60_000 }, async () => {
    const base = track(await lived());
    let kept: Record<string, number> = {};
    /** The one that was being written when the app ended. It can be there, or not. */
    let during: [string, number] | null = null;
    await everywhere(
      base,
      async (w) => {
        kept = { 'moby-e': 0.1, 'moby-a': 0.2 };
        during = null;
        for (const [id, fraction] of [
          ['moby-e', 0.3],
          ['moby-e', 0.05],
          ['pip-e', 0.6],
          ['moby-a', 0.7],
        ] as const) {
          await vi.advanceTimersByTimeAsync(1000);
          w.read(id, fraction);
          if (w.disk.ended) {
            during = [id, fraction];
            return;
          }
          kept[id] = fraction;
        }
      },
      async (w, kind) => {
        const isRight = () => {
          for (const [id, fraction] of Object.entries(kept))
            expect(during?.[0] === id ? [fraction, during[1]] : [fraction]).toContain(w.at(id));
        };
        w.start('ishmael', false);
        if (!HIDES.includes(kind)) isRight();
        await laterOn(w, false);
        isRight();
        const unsent = w.phone.unsent;
        expect(unsent).toBeGreaterThanOrEqual(Object.keys(kept).length);
        w.start('ishmael');
        await awhile();
        expect(w.of('ishmael').saved.size).toBe(unsent);
        expect(w.of('ishmael').saved.get('moby-e')?.fraction).toBe(w.at('moby-e'));
        ahabsAreThere(w);
      },
    );
  });

  it('a download and a newer version never lose what is there', { timeout: 60_000 }, async () => {
    const base = track(await lived());
    await everywhere(
      base,
      async (w) => {
        const { server } = w.of('ishmael');
        server.ebook('moby', NEW, {}, 'epub');
        const pip = server.ebook('pip', 'PK Pip', {}, 'epub');
        w.phone.connect(w.connection('ishmael'));
        w.phone.downloads.download(pip, 'pip-e');
        await awhile();
      },
      async (w, kind) => {
        w.start('ishmael', false);
        if (!HIDES.includes(kind)) {
          expect([OLD, NEW]).toContain(w.textOf('moby-e'));
          expect(w.textOf('moby-a')).toBe('one|two');
        }
        await laterOn(w);
        await laterOn(w);
        expect(w.textOf('moby-e')).toBe(NEW);
        expect(w.textOf('moby-a')).toBe('one|two');
        if (w.phone.downloads.state('pip-e')) expect(w.textOf('pip-e')).toBe('PK Pip');
        else expect(kind).toBe('ends');
        ahabsAreThere(w);
      },
    );
  });

  it(
    'starting never loses anything, also with what an older app has left',
    { timeout: 60_000 },
    async () => {
      const base = track(await lived());
      base.phone.close();
      // As they were before the numbers, and before everyone had places of their own.
      const { disk } = base;
      const newest = (folder: string, name: string) => {
        const file = disk.all().findLast((f) => f.startsWith(`${folder}/${name}.`))!;
        const { value } = (JSON.parse(disk.text(file)!) as [string, { value: unknown }])[1];
        for (const f of disk.all()) if (f.startsWith(`${folder}/${name}.`)) disk.remove(f);
        return value as { unsent: UnsavedPlace[]; last: object };
      };
      const [mine, his] = [newest('places/ishmael', 'places'), newest('places/ahab', 'places')];
      disk.remove('places');
      disk.put(
        'places.json',
        JSON.stringify({
          version: 1,
          unsent: [...mine.unsent.slice(0, 1), ...his.unsent],
          last: { ishmael: mine.last, ahab: his.last },
        }),
      );
      base.before = mine.unsent.slice(1);
      for (const book of ['ishmael/moby', 'ahab/whale'])
        disk.put(`books/${book}/book.json`, JSON.stringify(newest(`books/${book}`, 'book')));
      const bookFiles = (w: World) => w.disk.files().filter((f) => !/\.json$|cover/.test(f));
      const files = bookFiles(base);
      expect(files).toHaveLength(4);

      await everywhere(
        base,
        (w) => {
          w.enter('ishmael', false);
          w.enter('ahab', false);
        },
        async (w) => {
          await laterOn(w);
          expect(w.textOf('moby-e')).toBe(OLD);
          expect(w.textOf('moby-a')).toBe('one|two');
          expect([w.at('moby-e'), w.at('moby-a')]).toEqual([0.1, 0.2]);
          w.start('ishmael');
          await awhile();
          expect(w.of('ishmael').saved.size).toBe(2);
          expect(w.of('ishmael').server.asked.filter((a) => a.startsWith('get'))).toEqual([]);
          ahabsAreThere(w);
          expect(bookFiles(w)).toEqual(files);
          expect(w.before).toEqual([]);
        },
        // (`start` in `everywhere` would do all of it before the trouble comes.)
        false,
      );
    },
  );

  it('finding a book again never loses a file of it', { timeout: 60_000 }, async () => {
    const base = track(await lived());
    base.phone.close();
    const { disk } = base;
    for (const f of disk.all())
      if (/ishmael.moby.book\.\d+\.json$/.test(f)) disk.put(f, '["12",{"val');
    const files = disk.files().filter((f) => !f.includes('cover'));
    for (const has of [true, false])
      await everywhere(
        base,
        async (w) => {
          // (The server lists it, but can't find the file now.)
          if (!has) w.of('ishmael').server.files.delete('moby-f');
          w.phone.connect(w.connection('ishmael'));
          await awhile();
        },
        async (w) => {
          expect(w.disk.files()).toEqual(expect.arrayContaining(files));
          await laterOn(w);
          await laterOn(w);
          expect(w.textOf('moby-e')).toBe(OLD);
          expect(w.textOf('moby-a')).toBe('one|two');
          expect(w.of('ishmael').server.asked.filter((a) => a.startsWith('get'))).toEqual([]);
          ahabsAreThere(w);
        },
      );
  });

  it('removing an edition, or the book, leaves the rest', { timeout: 60_000 }, async () => {
    const base = track(await lived());
    for (const ids of [['moby-a'], ['moby-e', 'moby-a']])
      await everywhere(
        base,
        async (w) => {
          // (Its files make room for the index.)
          w.disk.makesRoom = w.disk.files().find((f) => f.includes('moby-a0'))!;
          for (const id of ids) w.phone.downloads.remove(id);
          await awhile();
        },
        async (w, kind) => {
          await laterOn(w);
          expect([w.at('moby-e'), w.at('moby-a')]).toEqual([0.1, 0.2]);
          expect(w.of('ishmael').saved.size).toBe(2);
          for (const id of ids) if (kind !== 'ends') expect(w.phone.downloads.state(id)).toBeNull();
          if (ids.length === 1) expect(w.textOf('moby-e')).toBe(OLD);
          if (ids.length === 1 && kind !== 'ends')
            expect(w.disk.files().filter((f) => f.endsWith('.mp3'))).toEqual([]);
          ahabsAreThere(w);
        },
      );
  });

  it(
    'signing out takes all of theirs away for good, and nobody else’s',
    { timeout: 60_000 },
    async () => {
      const base = track(await lived());
      let gone = true;
      await everywhere(
        base,
        (w) => {
          gone = w.phone.signOut();
        },
        async (w, kind) => {
          // (Or it says that it couldn't.)
          if (kind !== 'ends' && kind !== 'blind') expect(gone).toBe(true);
          w.disk.heal();
          ahabsAreThere(w);
          w.start('ishmael', false);
          if (gone) {
            expect(w.phone.downloads.books()).toEqual([]);
            expect([w.at('moby-e'), w.at('moby-a'), w.phone.unsent]).toEqual([
              undefined,
              undefined,
              0,
            ]);
            expect(w.disk.files().filter((f) => f.includes('ishmael'))).toEqual([]);
          }
          ahabsAreThere(w);
          expect(w.phone.leftByOthers() === null || !gone).toBe(true);
        },
      );
    },
  );

  it('removing what others left leaves one’s own', { timeout: 60_000 }, async () => {
    const base = track(await lived());
    let gone = true;
    await everywhere(
      base,
      // (It says so when it couldn't, and can be asked again.)
      (w) => {
        gone = w.phone.removeOthers() || w.phone.removeOthers();
        if (!gone && !w.disk.ended) expect(w.phone.leftByOthers()).not.toBeNull();
      },
      async (w, kind) => {
        if (kind !== 'ends' && kind !== 'blind') expect(gone).toBe(true);
        await laterOn(w, false);
        if (!gone) expect(w.phone.removeOthers()).toBe(true);
        expect(w.textOf('moby-e')).toBe(OLD);
        expect(w.textOf('moby-a')).toBe('one|two');
        expect([w.at('moby-e'), w.at('moby-a'), w.phone.unsent]).toEqual([0.1, 0.2, 2]);
        w.start('ahab', false);
        expect([w.at('whale-e'), w.phone.unsent]).toEqual([undefined, 0]);
        expect(w.phone.downloads.books()).toEqual([]);
      },
    );
  });

  it('doesn’t say that all of it has gone while what older apps left can’t be read', async () => {
    const w = track(await lived());
    const place = {
      userId: 'pip',
      body: {
        locator: { editionId: 'castaway-e' },
        fraction: 0.5,
        label: '',
        clientUpdatedAt: new Date().toISOString(),
      },
      own: Date.now(),
      diff: 0,
    };
    w.disk.put('places.json', JSON.stringify({ version: 1, unsent: [place], last: {} }));
    w.disk.unreadable = 'places.json';
    expect(w.phone.removeOthers()).toBe(false);
    expect(w.phone.leftByOthers()).not.toBeNull();
    w.disk.heal();
    expect(w.phone.removeOthers()).toBe(true);
    expect(w.phone.leftByOthers()).toBeNull();
    w.start('pip');
    await awhile();
    expect(w.of('pip').saved.size).toBe(0);
  });

  it('never writes a small file over one that is there, whatever the listing says', () => {
    const { disk } = track(makeWorld());
    new SmallFile<string[]>(disk, 'x/places').write(['one']);
    const lies = { ...disk, list: () => [] };
    new SmallFile<string[]>(lies, 'x/places').write(['two']);
    expect(new SmallFile<string[]>(disk, 'x/places').look()[0]).toEqual(['two']);
    expect(disk.text('x/places.1.json')).toContain('one');
  });

  it('removes nothing for someone who has left by then', async () => {
    const w = track(await lived());
    const { phone } = w;
    w.start('ahab', false);
    expect(phone.removeOthers()).toBe(false);
    ahabsAreThere(w);
  });

  it('a book removed on a full phone while it was open stays removed', async () => {
    const w = track(await lived());
    const close = w.phone.downloads.hold('moby-e');
    w.disk.full = true;
    w.disk.makesRoom = w.disk.files().find((f) => f.endsWith('.epub') && f.includes('moby'))!;
    w.phone.downloads.remove('moby-e');
    expect(w.disk.text(w.disk.makesRoom)).toBe(OLD);
    close();
    expect(w.disk.full).toBe(false);
    w.start('ishmael', false);
    expect(w.phone.downloads.state('moby-e')).toBeNull();
    expect(w.textOf('moby-a')).toBe('one|two');
  });

  it('a book that an unreleased version had marked as removed stays away', async () => {
    const w = track(await lived());
    w.phone.close();
    const index = w.disk.all().findLast((f) => /ishmael.moby.book/.test(f))!;
    const { value } = (JSON.parse(w.disk.text(index)!) as [string, { value: unknown }])[1];
    for (const f of w.disk.all()) if (/ishmael.moby.book/.test(f)) w.disk.remove(f);
    w.disk.put('books/ishmael/moby/book.json.old', JSON.stringify(value));
    w.disk.put('books/ishmael/moby/removed', '');
    w.of('ishmael').server.asked = [];
    w.start('ishmael');
    await awhile();
    expect(w.phone.downloads.books()).toEqual([]);
    expect(w.of('ishmael').server.asked.filter((a) => a.startsWith('get'))).toEqual([]);
  });
});

describe('who is signed in', () => {
  const signInOf = (id: string) => ({
    serverUrl: 'https://a',
    token: `token of ${id}`,
    user: { id } as User,
  });

  it('is one or the other, whatever goes wrong, and never a mix', { timeout: 60_000 }, async () => {
    const base = track(await lived());
    let faults = 0;
    for (const old of [true, false]) {
      base.secrets.clear();
      if (old) {
        base.secrets.set(SESSION_KEYS.oldServerUrl, 'https://a');
        base.secrets.set(SESSION_KEYS.oldToken, 'token of ishmael');
        base.secrets.set(SESSION_KEYS.oldUser, '{"id":"ishmael"}');
      } else await base.sessions.signedIn(signInOf('ishmael'));
      for (const next of ['ahab', 'ended', 'nobody'] as const)
        for (const kind of KINDS)
          for (let n = 1; ; n++) {
            const w = makeWorld(base);
            stock(w);
            w.start('ishmael', false);
            w.disk.troubleAt(kind, n);
            let done = true;
            try {
              if (next === 'ahab') {
                await w.sessions.signedIn(signInOf('ahab'));
                w.enter('ahab', false);
              } else if (next === 'ended') await w.sessions.ended(signInOf('ishmael'));
              else {
                w.phone.signOut();
                await w.sessions.signedOut();
              }
            } catch {
              done = false;
            }
            const { hit } = w.disk;
            const at = `${next}, ${kind} at ${n}: ${hit}`;
            w.phone.close();
            w.disk.restart();
            w.disk.heal();
            const found = await w.sessions.read();
            const before = { ...signInOf('ishmael'), ...(old ? { unproven: true } : {}) };
            const after = {
              ahab: signInOf('ahab'),
              ended: { ...signInOf('ishmael'), token: '' },
              nobody: null,
            }[next];
            expect(done ? [after] : [before, after], at).toContainEqual(found);
            // Whoever it is, the app starts for them.
            if (found?.token) w.start(found.user.id);
            await awhile();
            if (next !== 'nobody') {
              w.start('ishmael', false);
              expect(w.textOf('moby-e'), at).toBe(OLD);
              expect(w.at('moby-e'), at).toBe(0.1);
            }
            ahabsAreThere(w, found?.token === 'token of ahab');
            w.end();
            if (!hit) break;
            faults++;
          }
    }
    expect(faults).toBeGreaterThan(100);
  });

  it('starting reads it as it is, or fails', async () => {
    const w = track(makeWorld());
    await w.sessions.signedIn(signInOf('ishmael'));
    w.disk.troubleAt('fails', 1);
    await expect(w.sessions.read()).rejects.toThrow();
    expect(await w.sessions.read()).toEqual(signInOf('ishmael'));
    // Two at once: the last one asked for stays.
    void w.sessions.ended(signInOf('ishmael'));
    await w.sessions.signedIn(signInOf('ahab'));
    expect(await w.sessions.read()).toEqual(signInOf('ahab'));
  });

  it('isn’t believed when it comes from separate values, until the server has said it', async () => {
    const w = track(makeWorld());
    w.secrets.set(SESSION_KEYS.oldServerUrl, 'https://a');
    w.secrets.set(SESSION_KEYS.oldToken, 'token of ahab');
    w.secrets.set(SESSION_KEYS.oldUser, '{"id":"ishmael"}');
    expect(await w.sessions.read()).toMatchObject({ user: { id: 'ishmael' }, unproven: true });
    // (Without a token there is nothing to send with.)
    w.secrets.delete(SESSION_KEYS.oldToken);
    expect(await w.sessions.read()).toEqual({ ...signInOf('ishmael'), token: '' });

    const using = vi.fn(async () => new Response('{}'));
    let answer = 'none';
    const prove = vi.fn(async () => {
      if (answer !== 'right') throw new Error(answer);
    });
    const ask = provenFetch(prove, using);
    for (answer of ['none', 'other'])
      await expect(Promise.all([ask('/a'), ask('/b')])).rejects.toThrow(answer);
    expect(using).not.toHaveBeenCalled();
    expect(prove).toHaveBeenCalledTimes(2);
    answer = 'right';
    await Promise.all([ask('/a'), ask('/b')]);
    await ask('/c');
    expect(using).toHaveBeenCalledTimes(3);
    expect(prove).toHaveBeenCalledTimes(3);
  });
});

describe('when someone else is signed in by the time an answer comes', () => {
  /** Everything that waits for something, all at once. */
  const muchGoingOn = (w: World) => {
    const { server, client, saved } = w.of('ishmael');
    const { phone } = w;
    const pip = server.ebook('pip', 'PK Pip', { coverUrl: '/cover?v=2' }, 'epub');
    server.ebook('moby', NEW, { coverUrl: '/cover?v=3' }, 'epub');
    const there = { locator: { editionId: 'x' }, label: '', updatedAt: new Date().toISOString() };
    saved.set('x-e', { ...there, editionId: 'x-e', fraction: 0.77 });
    phone.connect(w.connection('ishmael'));
    phone.downloads.download(pip, 'pip-e');
    w.read('moby-e', 0.4);
    void phone.book(client, 'moby').catch(() => {});
    void phone.book(client, 'whale').catch(() => {});
    void phone.lookUpPlace(client, 'x-e').catch(() => {});
    void phone.lookUpPlace(client, 'moby-e').catch(() => {});
  };
  const ticks = async (n: number) => {
    for (let i = 0; i < n; i++) await Promise.resolve();
  };

  it(
    'nothing of the first one reaches the other, or is asked for',
    { timeout: 60_000 },
    async () => {
      const base = track(await lived());
      let busiest = 0;
      for (let n = 0; n < 150; n++) {
        const w = makeWorld(base);
        stock(w);
        // Both have it, and only the other one's server still does.
        const his = w.of('ahab').server;
        his.ebook('whale', 'PK Thar she blows', {}, 'epub');
        w.start('ishmael', false);
        muchGoingOn(w);
        await ticks(n);
        const signsOut = n % 2 === 1;
        if (signsOut) expect(w.phone.signOut()).toBe(true);
        w.start('ahab', false);
        const { server } = w.of('ishmael');
        busiest = Math.max(busiest, server.asked.length);
        server.asked = [];
        const [mine, others] = [w.filesOf('ishmael'), w.filesOf('ahab')];
        await awhile();
        expect(server.asked, `after ${n}`).toEqual([]);
        expect(w.filesOf('ishmael'), `after ${n}`).toEqual(mine);
        expect(w.filesOf('ahab'), `after ${n}`).toEqual(others);
        expect(Object.keys(mine).length === 0, `after ${n}`).toBe(signsOut);
        expect(w.at('x-e')).toBeUndefined();
        ahabsAreThere(w);
        if (!signsOut) {
          w.start('ishmael', false);
          expect([OLD, NEW]).toContain(w.textOf('moby-e'));
          expect(w.at('moby-e')).toBe(0.4);
        }
        w.end();
      }
      expect(busiest).toBeGreaterThan(10);
    },
  );

  it('a book that is gone for the first one stays for the other', async () => {
    const w = track(await lived());
    w.start('ishmael');
    const { client, server } = w.of('ishmael');
    let answer = () => {};
    const slow = {
      ...client,
      book: async (id: string) => {
        await new Promise<void>((r) => (answer = r));
        return server.remote.book(id);
      },
    };
    const asked = w.phone.book(slow, 'whale');
    w.start('ahab', false);
    answer();
    await expect(asked).rejects.toMatchObject({ code: 'not_found' });
    ahabsAreThere(w);
  });
});

describe('another address for the same server', () => {
  const next = { serverUrl: 'https://b', token: 't', user: { id: 'ishmael' } as User };

  it('lets go of the one before it is kept, and goes back when that fails', async () => {
    const log: string[] = [];
    const store = (fails: boolean) => ({
      signedIn: async () => {
        log.push('kept');
        if (fails) throw new Error('set failed');
      },
    });
    const steps = { letGo: () => void log.push('let go'), goBack: () => void log.push('back') };
    await replaceSignIn(store(false), next, steps);
    expect(log.splice(0)).toEqual(['let go', 'kept']);
    await expect(replaceSignIn(store(true), next, steps)).rejects.toThrow('set failed');
    expect(log).toEqual(['let go', 'kept', 'back']);
  });
});
