/**
 * The library that the Android app keeps to look through without a connection. It is always one that the server gave
 * as a whole, it is only ever its own person's, and what isn't theirs to see any more goes with the next answer.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ApiError, type LibraryCatalog } from '@carrel/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import { openPhone, type Phone } from '../../mobile/src/offline/phone';
import { SmallFile } from '../../mobile/src/offline/small-file';
import { folderDisk, type FolderDisk, type Trouble } from './folder-disk';
import { makeServer, noBookmarksOrCards, offline } from './phone-server';

const START = Date.parse('2026-12-24T10:00:00Z');
const KINDS: Trouble[] = ['fails', 'cut', 'ends', 'full', 'unreadable', 'blank', 'blind'];
/** Long enough for the longest pause between two answers. */
const later = () => vi.advanceTimersByTimeAsync(61_000);
const soon = () => vi.advanceTimersByTimeAsync(1);

function makeWorld(like?: FolderDisk) {
  const disk = folderDisk(like);
  const servers = new Map<string, ReturnType<typeof makeServer>>();
  const world = {
    disk,
    phone: null as unknown as Phone,
    of(person: string) {
      let server = servers.get(person);
      if (!server) servers.set(person, (server = makeServer(() => disk)));
      return server;
    },
    /** The app starts, or someone signs in. */
    start(person: string, connected = true) {
      world.phone?.close();
      disk.restart();
      world.phone = openPhone({ disk, userId: person });
      if (connected) world.connect(person);
      return world.phone;
    },
    connect(person: string) {
      const server = world.of(person);
      const client = {
        book: (id: string) => server.remote.book(id),
        ...noBookmarksOrCards,
        progress: async () => null,
        putProgress: () => Promise.reject(offline()),
        libraryCatalog: (tag?: string) => server.libraryCatalog(tag),
      };
      world.phone.connect({ client, url: `https://${person}`, remote: server.remote });
    },
    /** What the lists would show. */
    get here() {
      const { catalog } = world.phone;
      return catalog.books()?.map((b) => `${b.title} (${b.filesTag})`) ?? null;
    },
    /** What is in the files, whatever counts. */
    get written() {
      return disk
        .all()
        .filter((f) => f.startsWith('catalog/'))
        .map((f) => readFileSync(join(disk.root, f), 'utf8'))
        .join('\n');
    },
    times: (person: string) => world.of(person).asked.filter((a) => a === 'catalog').length,
    end() {
      world.phone?.close();
      disk.end();
    },
  };
  return world;
}
type World = ReturnType<typeof makeWorld>;

let w: World;
beforeEach(() => {
  vi.useFakeTimers({ now: START });
  w = makeWorld();
});
afterEach(() => {
  w.end();
  vi.useRealTimers();
});

const titled = (person: string, ...ids: string[]) => {
  for (const id of ids) w.of(person).ebook(id, `PK ${id}`, {}, 'epub');
};
const line = (id: string) => `${id} (${id}-e)`;

describe('the library on the phone', () => {
  it('comes at the start, and is there without a connection', async () => {
    titled('ishmael', 'moby', 'typee');
    w.of('ishmael').shelves.set('s1', 'At sea');
    w.start('ishmael');
    expect(w.here).toBeNull();
    await soon();
    expect(w.here).toEqual([line('moby'), line('typee')]);
    w.start('ishmael', false);
    expect(w.here).toEqual([line('moby'), line('typee')]);
    expect(w.phone.catalog.book('typee')).toMatchObject({ title: 'typee' });
    expect(w.phone.catalog.shelves()).toMatchObject([{ name: 'At sea' }]);
    expect(w.phone.catalog.at).toBe(START);
  });

  it('isn’t sent again when nothing changed', async () => {
    titled('ishmael', 'moby');
    const asked = vi.spyOn(w.of('ishmael'), 'libraryCatalog');
    w.start('ishmael');
    await soon();
    const [{ tag }] = (await Promise.all(asked.mock.results.map((r) => r.value))) as {
      tag: string;
    }[];
    w.start('ishmael');
    await soon();
    expect(asked.mock.calls).toEqual([[undefined], [tag]]);
    expect(await asked.mock.results[1]!.value).toBeNull();
    expect(w.here).toEqual([line('moby')]);
    // It was right again just now.
    expect(w.phone.catalog.at).toBe(START + 1);
  });

  it('is asked for once when several things ask', async () => {
    titled('ishmael', 'moby');
    w.start('ishmael');
    w.phone.wake();
    w.phone.catalog.refresh();
    w.phone.catalog.refreshNow();
    await soon();
    expect(w.times('ishmael')).toBe(1);
  });

  it.each([
    // [an answer takes, a book is there within, asked at most so often in ten minutes]
    [50, 6_000, 125],
    [1_500, 18_000, 40],
    [20_000, 100_000, 9],
  ])('is asked for less often when an answer takes %i ms', async (takes, within, most) => {
    titled('ishmael', 'moby');
    const server = w.of('ishmael');
    const real = server.libraryCatalog.bind(server);
    vi.spyOn(server, 'libraryCatalog').mockImplementation(async (tag) => {
      const answer = real(tag);
      await new Promise((r) => setTimeout(r, takes));
      return answer;
    });
    w.start('ishmael');
    await vi.advanceTimersByTimeAsync(takes + 1);
    // A book every second for ten minutes, each of which the server tells.
    let late = 0;
    for (let i = 0; i < 600; i++) {
      titled('ishmael', `b${i}`);
      w.phone.catalog.refresh();
      await vi.advanceTimersByTimeAsync(1000);
      late = Math.max(late, i + 2 - w.here!.length);
      if (w.here!.length < i + 2) expect(w.phone.catalog.state().behind).toBe(true);
    }
    expect(late * 1000).toBeLessThanOrEqual(within);
    expect(w.times('ishmael')).toBeLessThanOrEqual(most);
    await vi.advanceTimersByTimeAsync(within);
    expect(w.here).toHaveLength(601);
    expect(w.phone.catalog.state().behind).toBe(false);
    const times = w.times('ishmael');
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(w.times('ishmael')).toBe(times);
  });

  it('shows at once what was changed here, also while an answer is on its way', async () => {
    titled('ishmael', 'moby');
    w.start('ishmael');
    await soon();
    titled('ishmael', 'typee');
    w.phone.catalog.refreshNow();
    await soon();
    expect(w.here).toHaveLength(2);
    const server = w.of('ishmael');
    const real = server.libraryCatalog.bind(server);
    let go!: () => void;
    const old = real();
    vi.spyOn(server, 'libraryCatalog').mockImplementationOnce(async () => {
      await new Promise<void>((r) => (go = r));
      return old;
    });
    w.phone.catalog.refreshNow();
    await soon();
    titled('ishmael', 'omoo');
    w.phone.catalog.refreshNow();
    w.phone.catalog.refresh();
    go();
    await soon();
    await soon();
    expect(w.here).toHaveLength(3);
    // (And one that would have waited isn't waited for.)
    titled('ishmael', 'mardi');
    w.phone.catalog.refresh();
    w.phone.catalog.refreshNow();
    await soon();
    expect(w.here).toHaveLength(4);
  });

  it('isn’t asked for again at once when it couldn’t be had, whatever asks', async () => {
    titled('ishmael', 'moby');
    const server = w.of('ishmael');
    w.start('ishmael');
    await soon();
    const asked = vi.spyOn(server, 'libraryCatalog').mockImplementation(() => {
      // (As the app does with every request that fails.)
      w.phone.catalog.refreshNow();
      return Promise.reject(offline());
    });
    w.phone.catalog.refreshNow();
    await vi.advanceTimersByTimeAsync(4_000);
    expect(asked).toHaveBeenCalledTimes(1);
  });

  it('is asked for again by itself after it couldn’t be had, and no more after that', async () => {
    titled('ishmael', 'moby');
    w.of('ishmael').down = offline;
    w.start('ishmael');
    await soon();
    w.of('ishmael').down = null;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(w.here).toEqual([line('moby')]);
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(w.times('ishmael')).toBe(2);
  });

  it('still asks when the phone’s clock is set back', async () => {
    titled('ishmael', 'moby');
    w.start('ishmael');
    await soon();
    vi.setSystemTime(START - 86_400_000);
    titled('ishmael', 'typee');
    w.phone.wake();
    await later();
    expect(w.here).toHaveLength(2);
  });

  it('stays as it is with every answer that isn’t a whole one', async () => {
    titled('ishmael', 'moby');
    w.start('ishmael');
    await soon();
    titled('ishmael', 'typee');
    for (const error of [
      offline(),
      new ApiError(200, 'bad_answer', ''),
      new ApiError(401, 'http_401', ''),
      new ApiError(404, 'not_found', ''),
      new ApiError(500, 'internal', ''),
      new TypeError('aborted'),
    ]) {
      w.of('ishmael').down = () => error;
      w.phone.wake();
      await later();
      expect(w.here).toEqual([line('moby')]);
      w.start('ishmael');
      expect(w.here).toEqual([line('moby')]);
    }
    w.of('ishmael').down = null;
    w.phone.wake();
    await later();
    expect(w.here).toEqual([line('moby'), line('typee')]);
  });

  it('stays and can be read when they have to sign in again, and nothing is asked', async () => {
    titled('ishmael', 'moby');
    w.start('ishmael');
    await soon();
    w.phone.connect(null);
    w.phone.wake();
    await later();
    expect(w.times('ishmael')).toBe(1);
    expect(w.here).toEqual([line('moby')]);
  });

  it('is fetched again when a newer app wrote it', async () => {
    titled('ishmael', 'moby');
    w.start('ishmael');
    await soon();
    w.phone.close();
    new SmallFile(w.disk, 'catalog/ishmael/about').write({ version: 2, other: 'things' }, true);
    w.start('ishmael', false);
    expect(w.here).toBeNull();
    w.start('ishmael');
    await soon();
    expect(w.here).toEqual([line('moby')]);
    w.start('ishmael', false);
    expect(w.here).toEqual([line('moby')]);
  });

  it('counts as nothing when its file was changed or cut off, and is fetched again', async () => {
    titled('ishmael', 'moby');
    for (const spoil of [
      (text: string) => text.slice(0, -5),
      (text: string) => '\0'.repeat(text.length),
      (text: string) => text.replace('"books"', '"bouks"'),
    ]) {
      w.start('ishmael');
      await soon();
      expect(w.here).toEqual([line('moby')]);
      const file = w.disk.all().find((f) => f.startsWith('catalog/ishmael/all-'))!;
      w.disk.put(file, spoil(w.disk.text(file)!));
      w.start('ishmael', false);
      expect(w.here).toBeNull();
    }
  });
});

describe('what a screen hears', () => {
  const state = () => w.phone.catalog.state();

  it('is the same thing until something changes', async () => {
    titled('ishmael', 'moby');
    w.start('ishmael');
    const heard = vi.fn<() => void>();
    const stop = w.phone.catalog.subscribe(heard);
    expect(state()).toEqual({
      library: null,
      at: null,
      reachable: null,
      behind: true,
      late: false,
      tooOld: false,
    });
    expect(state()).toBe(state());
    await soon();
    expect(heard).toHaveBeenCalled();
    const first = state();
    expect(first).toMatchObject({ at: START, reachable: true, behind: false });
    expect(first.library!.books).toHaveLength(1);
    // Asked again: there is nothing new, and the books are the same object.
    w.phone.wake();
    expect(state()).toMatchObject({ behind: true, reachable: true });
    expect(state().library).toBe(first.library);
    await later();
    expect(state().library).toBe(first.library);
    expect(state().behind).toBe(false);
    expect(state().at).toBeGreaterThan(START);
    heard.mockClear();
    stop();
    w.phone.catalog.refreshNow();
    await soon();
    expect(heard).not.toHaveBeenCalled();
  });

  it('says when the server can’t be reached, and of when the library is', async () => {
    titled('ishmael', 'moby');
    w.start('ishmael');
    await soon();
    w.of('ishmael').down = offline;
    w.phone.catalog.refreshNow();
    await soon();
    expect(state()).toMatchObject({ reachable: false, behind: true, at: START });
    await later();
    expect(state()).toMatchObject({ reachable: false, at: START });
    w.of('ishmael').down = null;
    w.phone.wake();
    await later();
    expect(state()).toMatchObject({ reachable: true, behind: false });
  });

  describe('of a library that is out of date for longer than a moment (“Updating your library…”)', () => {
    /** The server takes this long from here on. Its answer is of when it was asked. */
    const slow = (takes: () => number) => {
      const server = w.of('ishmael');
      const real = server.libraryCatalog.bind(server);
      vi.spyOn(server, 'libraryCatalog').mockImplementation(async (tag) => {
        const answer = real(tag).then(
          (value) => () => value,
          (error: unknown) => () => {
            throw error;
          },
        );
        await new Promise((r) => setTimeout(r, takes()));
        return (await answer)();
      });
    };
    const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);
    /** What a list says, each time that it changes. */
    const said = () => {
      const all: [seconds: number, boolean][] = [];
      const since = Date.now();
      let last = state().late;
      w.phone.catalog.subscribe(() => {
        if (state().late !== last)
          all.push([Math.round((Date.now() - since) / 1000), (last = state().late)]);
      });
      return all;
    };
    const begin = async () => {
      titled('ishmael', 'moby');
      w.start('ishmael');
      await soon();
      await later();
    };

    it('says so after eight seconds, and no more soon after the answer', async () => {
      await begin();
      slow(() => 20_000);
      const heard = said();
      titled('ishmael', 'typee');
      w.phone.catalog.refreshNow();
      await pass(7_900);
      expect(state()).toMatchObject({ behind: true, late: false });
      await pass(200);
      expect(state().late).toBe(true);
      // (The books stay the ones they were, until the answer.)
      expect(w.here).toHaveLength(1);
      await pass(11_800);
      expect(state().late).toBe(true);
      await pass(200);
      expect(w.here).toHaveLength(2);
      await pass(4_000);
      expect(state().late).toBe(false);
      await pass(3_600_000);
      expect(heard).toEqual([
        [8, true],
        [24, false],
      ]);
    });

    it('says nothing of an answer that comes sooner', async () => {
      await begin();
      slow(() => 7_000);
      const heard = said();
      titled('ishmael', 'typee');
      w.phone.catalog.refreshNow();
      await pass(3_600_000);
      expect(w.here).toHaveLength(2);
      expect(heard).toEqual([]);
    });

    it.each([
      ['the connection is lost', offline, false],
      ['the server can’t say', () => new ApiError(500, 'internal', ''), true],
    ])('says no more at once when %s', async (_, error, reachable) => {
      await begin();
      let takes = 20_000;
      slow(() => takes);
      const heard = said();
      w.of('ishmael').down = error;
      w.phone.catalog.refreshNow();
      await pass(20_001);
      expect(heard).toEqual([
        [8, true],
        [20, false],
      ]);
      expect(state()).toMatchObject({ reachable, behind: true });
      // Nor while it is tried again and again, when each time ends soon.
      takes = 1_000;
      await pass(300_000);
      expect(heard).toHaveLength(2);
    });

    it('says nothing while the server can’t be reached, however long that takes', async () => {
      await begin();
      w.of('ishmael').down = offline;
      w.phone.catalog.refreshNow();
      await soon();
      slow(() => 15_000);
      const heard = said();
      await pass(300_000);
      expect(w.times('ishmael')).toBeGreaterThan(5);
      w.of('ishmael').down = null;
      await pass(300_000);
      expect(state()).toMatchObject({ reachable: true, behind: false });
      expect(heard).toEqual([]);
    });

    it('says nothing of the very first copy', async () => {
      titled('ishmael', 'moby');
      slow(() => 20_000);
      w.start('ishmael');
      const heard = said();
      await pass(60_000);
      expect(w.here).toHaveLength(1);
      expect(heard).toEqual([]);
    });

    it('says nothing any more when they sign out meanwhile', async () => {
      await begin();
      slow(() => 20_000);
      w.phone.catalog.refreshNow();
      await pass(9_000);
      expect(state().late).toBe(true);
      w.phone.connect(null);
      expect(state().late).toBe(false);
      const heard = said();
      await pass(60_000);
      expect(heard).toEqual([]);
    });

    it.each([50, 1_500, 20_000])(
      'doesn’t come and go while many books are added and an answer takes %i ms',
      async (takes) => {
        await begin();
        slow(() => takes);
        const heard = said();
        for (let i = 0; i < 300; i++) {
          titled('ishmael', `b${i}`);
          w.phone.catalog.refresh();
          await pass(2_000);
        }
        await pass(200_000);
        expect(w.here).toHaveLength(301);
        // (With quick answers it isn't said at all.)
        expect(heard.map(([, late]) => late)).toEqual(takes === 50 ? [] : [true, false]);
      },
    );
  });

  it.each([
    [new ApiError(500, 'internal', ''), true],
    [new ApiError(401, 'unauthorized', ''), true],
    [new ApiError(502, 'http_502', ''), false],
    [new ApiError(200, 'bad_answer', ''), false],
    [new TypeError('aborted'), false],
  ])('tells an answer of Carrel from one of whatever is in between: %o', async (error, reached) => {
    titled('ishmael', 'moby');
    w.start('ishmael');
    await soon();
    w.of('ishmael').down = () => error;
    w.phone.catalog.refreshNow();
    await soon();
    expect(state()).toMatchObject({ reachable: reached, behind: true, at: START });
    expect(w.phone.catalog.reachable).toBe(reached);
  });

  it('says when the server is too old for the app, keeps all there is, and goes on when it is new', async () => {
    titled('ishmael', 'moby');
    w.start('ishmael');
    await soon();
    w.phone.places.keep(
      { locator: { editionId: 'moby-e' }, fraction: 0.4, label: '' },
      w.phone.places.moved(),
    );
    w.of('ishmael').down = () => new ApiError(0, 'server_too_old', 'Update your Carrel server.');
    w.phone.catalog.refreshNow();
    await soon();
    expect(state()).toMatchObject({ tooOld: true, reachable: false, at: START });
    // Also after a restart.
    w.start('ishmael');
    await soon();
    expect(state()).toMatchObject({ tooOld: true, reachable: false, at: START });
    expect(w.here).toEqual([line('moby')]);
    expect(w.phone.lastPlace('moby-e')?.fraction).toBe(0.4);
    expect(w.phone.unsent).toBe(1);
    w.of('ishmael').down = offline;
    await later();
    expect(state()).toMatchObject({ tooOld: false, reachable: false });
    w.of('ishmael').down = null;
    await later();
    expect(state()).toMatchObject({ tooOld: false, reachable: true, behind: false });
  });

  it('doesn’t open a damaged file again and again', async () => {
    titled('ishmael', 'moby');
    w.start('ishmael');
    await soon();
    const file = w.disk.all().find((f) => f.startsWith('catalog/ishmael/all-'))!;
    w.disk.put(file, '\0'.repeat(w.disk.text(file)!.length));
    const read = vi.spyOn(w.disk, 'read');
    w.start('ishmael', false);
    for (let i = 0; i < 5; i++) expect(state().library).toBeNull();
    expect(read.mock.calls.filter(([f]) => f === file)).toHaveLength(1);
  });
});

describe('a damaged file of the same size', () => {
  const file = () => w.disk.all().find((f) => f.startsWith('catalog/ishmael/all-'))!;
  const spoil = () => w.disk.put(file(), '\0'.repeat(w.disk.text(file())!.length));

  it('is found at the next start and fetched again, when nothing has changed and nobody looks', async () => {
    titled('ishmael', 'moby');
    w.start('ishmael');
    await soon();
    w.phone.close();
    spoil();
    const asked = vi.spyOn(w.of('ishmael'), 'libraryCatalog');
    w.start('ishmael');
    await soon();
    expect(asked.mock.calls).toEqual([[undefined]]);
    w.start('ishmael', false);
    expect(w.here).toEqual([line('moby')]);
  });

  it('is found after signing in again, and when a screen comes upon it', async () => {
    titled('ishmael', 'moby');
    w.start('ishmael');
    await soon();
    w.phone.connect(null);
    spoil();
    w.connect('ishmael');
    await soon();
    expect(w.here).toEqual([line('moby')]);

    // One that just came, and that nobody has looked at yet.
    titled('ahab', 'whale');
    w.start('ahab');
    await soon();
    const his = w.disk.all().find((f) => f.startsWith('catalog/ahab/all-'))!;
    w.disk.put(his, '\0'.repeat(w.disk.text(his)!.length));
    expect(w.here).toBeNull();
    expect(w.phone.catalog.at).toBeNull();
    w.phone.wake();
    await later();
    expect(w.here).toEqual([line('whale')]);
  });

  it('is asked for in whole until it comes', async () => {
    titled('ishmael', 'moby');
    w.start('ishmael');
    await soon();
    w.phone.close();
    spoil();
    const server = w.of('ishmael');
    const asked = vi.spyOn(server, 'libraryCatalog');
    server.down = offline;
    w.start('ishmael');
    await soon();
    server.down = null;
    w.phone.wake();
    await later();
    expect(asked.mock.calls).toEqual([[undefined], [undefined]]);
    expect(w.here).toEqual([line('moby')]);
  });

  it('doesn’t lose which books the server still has to be asked about', async () => {
    titled('ishmael', 'moby');
    const server = w.of('ishmael');
    const moby = server.books.get('moby')!;
    w.start('ishmael');
    w.phone.downloads.download(moby, 'moby-e');
    await later();
    w.phone.catalog.refresh();
    await later();
    // Their file of it was hidden, and the connection goes before the book itself could be asked about.
    server.books.set('moby', {
      ...moby,
      editions: [{ ...moby.editions[0]!, id: 'moby-2', files: [] }],
    });
    const book = vi.spyOn(server.remote, 'book').mockRejectedValue(offline());
    w.phone.catalog.refresh();
    await later();
    expect(w.phone.downloads.copy('moby-e')).not.toBeNull();
    // (A start asks about every downloaded book anyway. So it is found while the app is open.)
    spoil();
    expect(w.here).toBeNull();
    book.mockRestore();
    w.phone.catalog.refresh();
    await later();
    expect(w.here).toHaveLength(1);
    expect(w.phone.downloads.copy('moby-e')).toBeNull();
  });

  it('isn’t looked for again each time the app comes back', async () => {
    titled('ishmael', 'moby');
    w.start('ishmael');
    await soon();
    const read = vi.spyOn(w.disk, 'read');
    w.start('ishmael');
    const opened = () => read.mock.calls.filter(([f]) => f === file()).length;
    await soon();
    expect(opened()).toBe(1);
    for (let i = 0; i < 5; i++) {
      w.phone.wake();
      await later();
    }
    expect(w.times('ishmael')).toBe(7);
    expect(opened()).toBe(1);
  });
});

describe('what isn’t theirs to see any more', () => {
  /** With a copy of `moby` on the phone. */
  async function downloaded() {
    titled('ishmael', 'moby', 'typee', 'omoo');
    w.start('ishmael');
    w.phone.downloads.download(w.of('ishmael').books.get('moby')!, 'moby-e');
    await later();
    expect(w.phone.downloads.copy('moby-e')).not.toBeNull();
    w.of('ishmael').asked.length = 0;
  }
  const asksAbout = (id: string) => w.of('ishmael').asked.filter((a) => a === `book ${id}`).length;

  it('is in no list and in no file after the next answer', async () => {
    titled('ishmael', 'moby', 'quokka');
    w.of('ishmael').shelves.set('s1', 'Bilby');
    w.start('ishmael');
    await soon();
    expect(w.written).toContain('quokka');
    w.of('ishmael').books.delete('quokka');
    w.of('ishmael').shelves.clear();
    w.phone.catalog.refresh();
    await later();
    expect(w.here).toEqual([line('moby')]);
    expect(w.written).not.toMatch(/quokka|Bilby/);
  });

  it('is in no file either when the new library can’t be written', async () => {
    titled('ishmael', 'moby', 'quokka');
    w.start('ishmael');
    await soon();
    w.of('ishmael').books.delete('quokka');
    w.disk.full = true;
    w.phone.catalog.refresh();
    await later();
    expect(w.here).toEqual([line('moby')]);
    expect(w.written).not.toContain('quokka');
    w.disk.heal();
    w.phone.wake();
    await later();
    w.start('ishmael', false);
    expect(w.here).toEqual([line('moby')]);
  });

  it('keeps the last good one on a full phone when nothing has gone', async () => {
    titled('ishmael', 'moby');
    w.start('ishmael');
    await soon();
    titled('ishmael', 'typee');
    w.disk.full = true;
    w.phone.catalog.refresh();
    await later();
    expect(w.here).toHaveLength(2);
    w.disk.full = false;
    w.start('ishmael', false);
    expect(w.here).toEqual([line('moby')]);
  });

  it('takes a book’s files only when Carrel says that this book isn’t there', async () => {
    await downloaded();
    const { books } = w.of('ishmael');
    const moby = books.get('moby')!;
    // Not in the library, but there for them: in their trash, say.
    const all = vi.spyOn(w.of('ishmael'), 'libraryCatalog').mockResolvedValue({
      tag: 'other',
      catalog: { books: [], shelves: [] } as LibraryCatalog,
    });
    w.phone.catalog.refresh();
    await later();
    expect(asksAbout('moby')).toBe(1);
    expect(w.phone.downloads.copy('moby-e')).not.toBeNull();
    // (It was answered. The same again isn’t asked about again.)
    w.phone.catalog.refresh();
    await later();
    expect(asksAbout('moby')).toBe(1);
    all.mockRestore();

    books.delete('moby');
    w.phone.catalog.refresh();
    await later();
    // It was missing before too, so this is left to the ordinary refresh of what is on the phone.
    books.set('moby', moby);
    w.phone.catalog.refresh();
    await later();
    books.delete('moby');
    w.phone.catalog.refresh();
    await later();
    expect(w.phone.downloads.copy('moby-e')).toBeNull();
    expect(w.disk.files().filter((f) => f.startsWith('books/'))).toEqual([]);
  });

  it('asks about the book until there is an answer, also after a start', async () => {
    await downloaded();
    const server = w.of('ishmael');
    server.books.delete('moby');
    const book = vi.spyOn(server.remote, 'book').mockRejectedValue(offline());
    w.phone.catalog.refresh();
    await later();
    expect(book).toHaveBeenCalled();
    expect(w.here).not.toContain(line('moby'));
    expect(w.phone.downloads.copy('moby-e')).not.toBeNull();
    // Nothing is new in the library, and still it is asked.
    w.start('ishmael', false);
    book.mockClear();
    w.connect('ishmael');
    await soon();
    expect(book).toHaveBeenCalled();
    expect(w.phone.downloads.copy('moby-e')).not.toBeNull();
    book.mockRestore();
    w.phone.wake();
    await later();
    expect(w.phone.downloads.copy('moby-e')).toBeNull();
  });

  it('asks about the rest later when the connection goes in between', async () => {
    await downloaded();
    const server = w.of('ishmael');
    w.phone.downloads.download(server.books.get('typee')!, 'typee-e');
    await later();
    w.phone.catalog.refresh();
    await later();
    server.books.delete('moby');
    server.books.delete('typee');
    const { remote } = server;
    const real = remote.book.bind(remote);
    const once = vi.spyOn(server.remote, 'book');
    once.mockImplementationOnce(real).mockRejectedValue(offline());
    w.phone.catalog.refresh();
    await later();
    expect(w.phone.downloads.books().map((b) => b.id)).toEqual(['typee']);
    once.mockRestore();
    w.phone.catalog.refresh();
    await later();
    expect(w.phone.downloads.books()).toEqual([]);
  });

  it('asks about a book when they see other files of it', async () => {
    await downloaded();
    const { books } = w.of('ishmael');
    const moby = books.get('moby')!;
    // The file that is on the phone was hidden. Another one of the book is there.
    const other = { ...moby.editions[0]!, id: 'moby-2', files: [] };
    books.set('moby', { ...moby, editions: [other] });
    w.phone.catalog.refresh();
    await later();
    expect(w.phone.downloads.copy('moby-e')).toBeNull();
    // Not about books of which nothing is here.
    expect(asksAbout('typee')).toBe(0);
  });

  it('leaves the place in it, which can still be sent', async () => {
    await downloaded();
    const locator = { editionId: 'moby-e', href: 'c1' };
    w.phone.places.keep({ locator, fraction: 0.4, label: 'One' }, w.phone.places.moved());
    w.of('ishmael').books.delete('moby');
    w.phone.catalog.refresh();
    await later();
    expect(w.phone.downloads.copy('moby-e')).toBeNull();
    expect(w.phone.lastPlace('moby-e')).toMatchObject({ fraction: 0.4 });
    expect(w.phone.unsent).toBe(1);
  });

  it('is never there after a whole answer, whatever changes', async () => {
    // (A generator of its own, so that it goes the same way every time.)
    let seed = 7;
    const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    const server = w.of('ishmael');
    const names = Array.from({ length: 12 }, (_, i) => `book${i}x`);
    titled('ishmael', ...names.slice(0, 6));
    w.start('ishmael');
    await soon();
    let known = w.here;
    let whole = 0;
    for (let i = 0; i < 300; i++) {
      const name = names[random(names.length)]!;
      const what = random(6);
      if (what < 2) server.books.delete(name);
      else if (what === 2) titled('ishmael', name);
      else if (what === 3) server.ebook(name, 'x', { title: `${name} ${i}` });
      else if (what === 4 && server.books.get(name))
        w.phone.downloads.download(server.books.get(name)!, `${name}-e`);
      server.down = random(4) === 0 ? offline : null;
      if (random(8) === 0) w.start('ishmael');
      else w.phone.wake();
      await later();
      const real = [...server.books.values()].map((b) => `${b.title} (${b.id}-e)`);
      if (server.down) expect(w.here).toEqual(known);
      else {
        whole++;
        expect(w.here).toEqual(real);
        for (const other of names)
          if (!server.books.has(other)) expect(w.written).not.toContain(`"title":"${other}`);
        for (const b of w.phone.downloads.books()) expect(server.books.has(b.id)).toBe(true);
      }
      known = w.here;
      // (What was read is what is in the file.)
      if (random(5) === 0) {
        w.start('ishmael', false);
        expect(w.here).toEqual(known);
        w.connect('ishmael');
      }
    }
    expect(whole).toBeGreaterThan(150);
  });
});

describe('with trouble at every step of the storage', () => {
  const OLD = [line('moby'), line('quokka')];
  const NEW = [line('moby'), line('typee')];

  /** Two people have a library here. Ishmael's has changed since. */
  async function lived() {
    titled('ahab', 'whale');
    titled('ishmael', 'moby', 'quokka');
    w.start('ahab');
    await soon();
    w.start('ishmael');
    await soon();
    expect(w.here).toEqual(OLD);
  }
  async function everywhere(
    act: (now: World) => unknown,
    check: (now: World, kind: Trouble) => unknown,
  ) {
    const base = w;
    for (const kind of KINDS)
      for (let n = 1; ; n++) {
        w = makeWorld(base.disk);
        titled('ahab', 'whale');
        titled('ishmael', 'moby', 'typee');
        try {
          w.start('ishmael', false);
          w.disk.troubleAt(kind, n);
          await act(w);
          if (!w.disk.hit) {
            expect(n).toBeGreaterThan(5);
            break;
          }
          await check(w, kind);
          w.disk.heal();
          w.start('ahab', false);
          expect(w.here).toEqual([line('whale')]);
        } catch (error) {
          throw new Error(`${kind} at step ${n}, ${w.disk.hit}: ${String(error)}`, {
            cause: error,
          });
        } finally {
          w.end();
        }
      }
    w = base;
  }

  it(
    'it is the old one, the new one or none, and then the new one',
    { timeout: 60_000 },
    async () => {
      await lived();
      await everywhere(
        async () => {
          w.connect('ishmael');
          await soon();
        },
        async () => {
          const { ended } = w.disk;
          // (An app that was ended shows nothing.)
          if (!ended && w.times('ishmael')) expect([NEW]).toContainEqual(w.here);
          w.start('ishmael', false);
          expect([OLD, NEW, null]).toContainEqual(w.here);
          w.disk.heal();
          w.start('ishmael', false);
          expect([OLD, NEW, null]).toContainEqual(w.here);
          w.start('ishmael');
          await later();
          expect(w.here).toEqual(NEW);
          expect(w.written).not.toContain('quokka');
          w.start('ishmael', false);
          expect(w.here).toEqual(NEW);
        },
      );
    },
  );

  it('nothing of it stays after signing out, or the app says so', { timeout: 60_000 }, async () => {
    await lived();
    let gone = false;
    await everywhere(
      () => {
        gone = false;
        try {
          gone = w.phone.signOut();
        } catch {
          expect(w.disk.ended).toBe(true);
        }
      },
      () => {
        w.disk.heal();
        // Someone else signs in: it goes on with what was left.
        w.start('ahab', false);
        const left = w.disk.all().filter((f) => f.startsWith('catalog/ishmael/'));
        if (gone) expect(left).toEqual([]);
        // What is still there can be taken away.
        else {
          expect(w.phone.leftByOthers() !== null).toBe(left.length > 0);
          expect(w.phone.removeOthers()).toBe(true);
          expect(w.disk.all().filter((f) => f.startsWith('catalog/ishmael/'))).toEqual([]);
        }
      },
    );
  });
});

describe('with several people on one phone', () => {
  it('never shows or changes one’s library for the other', async () => {
    titled('ahab', 'whale');
    titled('ishmael', 'moby');
    w.start('ahab');
    await soon();
    const phone = w.start('ishmael', false);
    expect(w.here).toBeNull();
    expect(phone.leftByOthers()).toBeGreaterThan(0);
    w.connect('ishmael');
    await soon();
    expect(w.here).toEqual([line('moby')]);
    w.start('ahab', false);
    expect(w.here).toEqual([line('whale')]);
    expect(w.phone.removeOthers()).toBe(true);
    expect(w.phone.leftByOthers()).toBeNull();
    w.start('ishmael', false);
    expect(w.here).toBeNull();
  });

  it.each(['signOut', 'close'] as const)('takes no answer that comes after %s', async (leave) => {
    titled('ishmael', 'moby');
    w.start('ishmael');
    let answer!: (a: { tag: string; catalog: LibraryCatalog }) => void;
    const server = w.of('ishmael');
    const real = await server.libraryCatalog();
    vi.spyOn(server, 'libraryCatalog').mockReturnValue(new Promise((r) => (answer = r)));
    await soon();
    const before = w.phone;
    before[leave]();
    w.start('ahab', false);
    answer(real!);
    await later();
    expect(before.catalog.books()).toBeNull();
    expect(w.here).toBeNull();
    expect(w.written).toBe('');
  });
});
