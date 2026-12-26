/**
 * The covers that the Android app keeps of books someone has looked at in a list: only of books in their library, only
 * those they have seen, and gone with the answer that takes the book away.
 */
import type { CatalogBook, LibraryCatalog } from '@carrel/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import { openPhone, type Phone } from '../../mobile/src/offline/phone';
import { folderDisk, type FolderDisk, type Trouble } from './folder-disk';
import { makeServer, noBookmarksOrCards, offline } from './phone-server';

const KINDS: Trouble[] = ['fails', 'cut', 'ends', 'full', 'unreadable', 'blank', 'blind'];
let disk: FolderDisk;
let phone: Phone;
let server: ReturnType<typeof makeServer>;
/** The library as the server has it: which version of its cover each book has. */
let library: Map<string, number | null>;
/** The shelves, which have nothing to do with covers. */
let shelves: { id: string }[];
/** The covers that were asked for. */
let asked: string[];
/** How often the cache of all images was emptied. */
let emptied: number;
/** Covers wait for this. */
let slow: Promise<void> | null;
let stops: (() => void)[];

/** Emptying it waits for this. */
let busy: Promise<void> | null;

const emptyImages = async () => {
  emptied++;
  await busy;
};
const pass = (ms = 1000) => vi.advanceTimersByTimeAsync(ms);
/** The longest pause between two answers. */
const refresh = async () => {
  phone.catalog.refreshNow();
  await pass();
};
const coverUrl = (id: string) => {
  const v = library.get(id);
  return v ? `/api/v1/books/${id}/cover?v=${v}` : undefined;
};
const book = (id: string) => ({ id, coverUrl: coverUrl(id) });
const connect = () => {
  const client = {
    book: (id: string) => server.remote.book(id),
    ...noBookmarksOrCards,
    progress: async () => null,
    putProgress: () => Promise.reject(offline()),
    libraryCatalog: async (tag?: string) => {
      server.asked.push('catalog');
      if (server.down) throw server.down();
      const books = [...library.keys()].map(
        (id) => ({ ...book(id), title: id, filesTag: '' }) as unknown as CatalogBook,
      );
      const now = JSON.stringify([books, shelves]);
      const catalog = { books, shelves } as LibraryCatalog;
      return now === tag ? null : { tag: now, catalog: structuredClone(catalog) };
    },
  };
  const cover = async (url: string) => {
    asked.push(url.replace(/^.*books\//, ''));
    if (disk.ended || server.down) throw offline();
    await slow;
    return new TextEncoder().encode(`picture ${url}`);
  };
  phone.connect({ client, url: 'https://ishmael', remote: { ...server.remote, cover } });
};
const start = (person = 'ishmael', connected = true) => {
  phone?.close();
  disk.restart();
  phone = openPhone({ disk, userId: person, emptyImages });
  phone.catalog.subscribe(() => {});
  if (connected) connect();
};
/** They are on screen, until it is called. */
const show = (...ids: string[]) => {
  const all = ids.map((id) => phone.covers.watch(book(id), () => {}));
  const stop = () => all.forEach((s) => s());
  stops.push(stop);
  return stop;
};
/** What a list shows of it: the version of the cover. */
const seen = (id: string) => {
  const uri = phone.covers.uri(book(id));
  const text = uri && disk.text(uri.slice(`file://${disk.root}/`.length));
  return text ? /v=(\d+)&size=xs$/.exec(text)?.[1] : undefined;
};
const kept = (person = 'ishmael') =>
  disk
    .all()
    .filter((f) => f.startsWith(`covers/${person}/`))
    .map((f) => f.slice(`covers/${person}/`.length));

beforeEach(async () => {
  vi.useFakeTimers({ now: Date.parse('2026-12-24T10:00:00Z') });
  disk = folderDisk();
  server = makeServer(() => disk);
  library = new Map([
    ['moby', 1],
    ['typee', 1],
    ['omoo', 1],
    ['mardi', null],
  ]);
  asked = [];
  emptied = 0;
  busy = null;
  shelves = [];
  slow = null;
  stops = [];
  start();
  await pass();
});
afterEach(() => {
  phone.close();
  disk.end();
  vi.useRealTimers();
});

describe('the covers in a list', () => {
  it('are fetched small, only of books they look at, and are there without a connection', async () => {
    expect(asked).toEqual([]);
    show('moby', 'mardi');
    await pass();
    expect(asked).toEqual(['moby/cover?v=1&size=xs']);
    expect(seen('moby')).toBe('1');
    start('ishmael', false);
    show('moby', 'typee');
    await pass();
    expect(seen('moby')).toBe('1');
    expect(seen('typee')).toBeUndefined();
    expect(asked).toHaveLength(1);
    // Back again: only what isn't here.
    connect();
    await pass();
    expect(asked.slice(1)).toEqual(['typee/cover?v=1&size=xs']);
  });

  it('come in the order of the list, and not of books that were only scrolled past', async () => {
    let go!: () => void;
    slow = new Promise((r) => (go = r));
    for (let i = 0; i < 40; i++) library.set(`b${i}`, 1);
    await refresh();
    show('b0', 'b1', 'b2', 'b3');
    await pass();
    const past = show(...Array.from({ length: 30 }, (_, i) => `b${i + 4}`));
    show('b38', 'b39');
    await pass();
    past();
    go();
    await pass();
    expect(asked.map((a) => a.split('/')[0])).toEqual(['b0', 'b1', 'b2', 'b3', 'b38', 'b39']);
  });

  it('aren’t asked for while the server can’t be reached, and are when it answers again', async () => {
    server.down = offline;
    await refresh();
    show('moby');
    await pass(20_000);
    expect(asked).toEqual([]);
    server.down = null;
    await pass(40_000);
    expect(seen('moby')).toBe('1');
  });

  it('are asked for again after one couldn’t be had, but not again and again', async () => {
    const heard = vi.fn();
    phone.covers.watch(book('moby'), heard);
    server.down = offline;
    await pass();
    expect(asked).toHaveLength(1);
    show('typee');
    await pass(3_000);
    expect(asked).toHaveLength(2);
    server.down = null;
    await refresh();
    expect(seen('moby')).toBe('1');
    expect(heard).toHaveBeenCalledTimes(1);
  });
});

describe('when the library changes', () => {
  beforeEach(async () => {
    show('moby', 'typee', 'omoo')();
    show('moby', 'typee', 'omoo');
    await pass();
    expect(kept()).toEqual(['moby.1', 'omoo.1', 'typee.1']);
    stops.forEach((stop) => stop());
    asked = [];
  });

  it('a book that isn’t in it any more takes its cover along, and the cache of images once', async () => {
    library.delete('moby');
    library.delete('omoo');
    await refresh();
    expect(kept()).toEqual(['typee.1']);
    expect(emptied).toBe(1);
    // Nothing more to do.
    library.set('new', 1);
    await refresh();
    start();
    await pass();
    expect(emptied).toBe(1);
    expect(seen('typee')).toBe('1');
  });

  it('the cache of images stays when only a shelf is gone', async () => {
    shelves = [{ id: 'whales' }, { id: 'islands' }];
    await refresh();
    shelves = [{ id: 'islands' }];
    await refresh();
    expect(phone.catalog.library?.shelves).toHaveLength(1);
    expect(emptied).toBe(0);
    // Also in the first answer after a start.
    start('ishmael', false);
    shelves = [];
    connect();
    await pass();
    expect(phone.catalog.library?.shelves).toHaveLength(0);
    expect(emptied).toBe(0);
    expect(kept()).toEqual(['moby.1', 'omoo.1', 'typee.1']);
  });

  it('nothing goes because of an answer that failed, or with one that says that nothing is new', async () => {
    const before = new Map(library);
    library.delete('moby');
    server.down = offline;
    await refresh();
    await pass(120_000);
    expect(kept()).toHaveLength(3);
    server.down = null;
    library = before;
    await refresh();
    expect(kept()).toHaveLength(3);
    expect(emptied).toBe(0);
  });

  it('a changed cover shows as it was until the new one is here', async () => {
    library.set('moby', 2);
    await refresh();
    expect(seen('moby')).toBe('1');
    expect(emptied).toBe(0);
    show('moby');
    await pass();
    expect(seen('moby')).toBe('2');
    expect(kept()).toEqual(['moby.2', 'omoo.1', 'typee.1']);
    // And one that was taken away doesn't.
    library.set('moby', null);
    await refresh();
    expect(seen('moby')).toBeUndefined();
    expect(kept()).toEqual(['omoo.1', 'typee.1']);
  });

  it('a cover that arrives after its book has left isn’t kept', async () => {
    let go!: () => void;
    slow = new Promise((r) => (go = r));
    library.set('moby', 2);
    await refresh();
    show('moby');
    await pass();
    library.delete('moby');
    await refresh();
    go();
    await pass();
    expect(kept()).toEqual(['omoo.1', 'typee.1']);
  });

  it('is emptied at the next start when the app was ended before', async () => {
    library.delete('moby');
    phone.close();
    let finish!: () => void;
    phone = openPhone({
      disk,
      userId: 'ishmael',
      emptyImages: () => new Promise<void>((r) => (finish = r)),
    });
    connect();
    await pass();
    expect(kept()).toContain('empty');
    start('ishmael', false);
    await pass();
    expect(emptied).toBe(1);
    expect(kept()).not.toContain('empty');
    finish();
  });

  it('is emptied once more when another book leaves meanwhile', async () => {
    let done!: () => void;
    busy = new Promise((r) => (done = r));
    library.delete('moby');
    await refresh();
    library.delete('omoo');
    await refresh();
    expect(emptied).toBe(1);
    expect(kept()).toContain('empty');
    done();
    await pass();
    expect(emptied).toBe(2);
    expect(kept()).not.toContain('empty');
  });
});

describe('on a phone that others use too', () => {
  it('they are each person’s own, and go when they sign out', async () => {
    show('moby');
    await pass();
    start('ahab');
    await pass();
    expect(seen('moby')).toBeUndefined();
    show('typee');
    await pass();
    expect(kept('ishmael')).toEqual(['moby.1']);
    expect(kept('ahab')).toEqual(['typee.1']);
    expect(phone.signOut()).toBe(true);
    expect(emptied).toBe(1);
    expect(kept('ahab')).toEqual([]);
    expect(kept('ishmael')).toEqual(['moby.1']);
    start('queequeg');
    expect(phone.leftByOthers()).toBeGreaterThan(0);
    expect(phone.removeOthers()).toBe(true);
    expect(kept('ishmael')).toEqual([]);
  });

  it('one that arrives after they left is nobody’s', async () => {
    let go!: () => void;
    slow = new Promise((r) => (go = r));
    show('moby');
    await pass();
    phone.signOut();
    start('ahab');
    go();
    await pass();
    expect(disk.all().filter((f) => f.startsWith('covers/'))).toEqual([]);
  });
});

describe('a cover that can’t be kept', () => {
  const asks = (id: string) => phone.covers.asksServer(book(id));

  it('is asked for by the list itself, and all that isn’t here with it', async () => {
    show('moby');
    await pass();
    disk.full = true;
    const heard = vi.fn();
    stops.push(phone.covers.watch(book('typee'), heard));
    expect(asks('typee')).toBe(false);
    await pass();
    expect(heard).toHaveBeenCalled();
    expect([asks('typee'), asks('omoo'), asks('moby')]).toEqual([true, true, false]);
    expect(seen('moby')).toBe('1');
    // It isn't fetched in vain with every answer.
    const before = asked.length;
    show('omoo');
    await refresh();
    await refresh();
    expect(asked).toHaveLength(before);
    // With room again it is kept from the next start on.
    disk.heal();
    start();
    show('typee');
    await pass();
    expect(asks('typee')).toBe(false);
    expect(seen('typee')).toBe('1');
  });

  it('is the new one when the old one is still here', async () => {
    show('moby')();
    show('moby');
    await pass();
    library.set('moby', 2);
    disk.full = true;
    await refresh();
    show('moby');
    await pass();
    expect(asks('moby')).toBe(true);
  });

  it('is asked for too when the phone can’t say what is here', async () => {
    show('moby');
    await pass();
    const list = disk.list.bind(disk);
    disk.list = (path) => {
      if (path.startsWith('covers/')) throw new Error('list failed: EIO');
      return list(path);
    };
    start();
    await pass();
    const heard = vi.fn();
    stops.push(phone.covers.watch(book('moby'), heard));
    expect(phone.covers.uri(book('moby'))).toBeUndefined();
    expect(heard).not.toHaveBeenCalled();
    await pass();
    expect(heard).toHaveBeenCalled();
    expect(asks('moby')).toBe(true);
  });

  it('isn’t one that the server couldn’t give', async () => {
    server.down = offline;
    show('moby');
    await pass();
    expect(asked).toHaveLength(1);
    expect(asks('moby')).toBe(false);
  });
});

describe('a kept file that can’t be shown as a picture', () => {
  it('is fetched once more, and not again until the next start', async () => {
    show('moby');
    await pass();
    const heard = vi.fn();
    stops.push(phone.covers.watch(book('moby'), heard));
    // (Two lists can have it on screen.)
    phone.covers.failed(book('moby'));
    phone.covers.failed(book('moby'));
    expect(heard).toHaveBeenCalledTimes(1);
    expect(phone.covers.uri(book('moby'))).toBeUndefined();
    expect(kept()).toEqual([]);
    await pass();
    expect(seen('moby')).toBe('1');
    expect(asked).toHaveLength(2);
    for (let i = 0; i < 3; i++) {
      phone.covers.failed(book('moby'));
      await refresh();
    }
    expect(asked).toHaveLength(2);
    expect(heard).toHaveBeenCalledTimes(2);
    start();
    show('moby');
    phone.covers.uri(book('moby'));
    phone.covers.failed(book('moby'));
    await pass();
    expect(asked).toHaveLength(3);
  });

  it('is fetched when the server answers again, when it can’t be reached now', async () => {
    show('moby');
    await pass();
    server.down = offline;
    await refresh();
    phone.covers.failed(book('moby'));
    await pass();
    expect(asked).toHaveLength(1);
    server.down = null;
    await pass(40_000);
    expect(asked).toHaveLength(2);
    expect(seen('moby')).toBe('1');
  });
});

it('whatever goes wrong with the storage, no cover is broken or outlives its book', async () => {
  show('moby', 'typee');
  await pass();
  const base = disk;
  phone.close();
  let steps = 0;
  for (const kind of KINDS)
    for (let n = 1; ; n++) {
      library = new Map([
        ['moby', 2],
        ['omoo', 1],
      ]);
      disk = folderDisk(base);
      phone = openPhone({ disk, userId: 'ishmael', emptyImages });
      disk.troubleAt(kind, n);
      phone.catalog.subscribe(() => {});
      connect();
      await pass();
      show('moby', 'omoo');
      await pass();
      const { hit } = disk;
      const what = `${kind} at ${n} (${hit})`;
      for (const id of ['moby', 'omoo']) {
        expect([undefined, '1', '2'], what).toContain(seen(id));
        // Nobody sees a drawn cover because of the phone, while there is a connection.
        const now = library.get(id) === Number(seen(id)) || phone.covers.asksServer(book(id));
        if (!disk.ended) expect(now, `${id}, ${what}`).toBe(true);
      }
      disk.heal();
      start();
      await pass();
      show('moby', 'omoo');
      await pass();
      await refresh();
      expect([seen('moby'), seen('omoo')], what).toEqual(['2', '1']);
      start();
      show('moby');
      await pass();
      expect(kept(), what).toEqual(['moby.2', 'omoo.1']);
      phone.close();
      disk.end();
      if (!hit) break;
      steps++;
    }
  expect(steps).toBeGreaterThan(100);
  disk = base;
  // (More than a hundred turns: a few seconds on a busy computer.)
}, 30_000);
