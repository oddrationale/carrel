/**
 * Where someone was last in each book, on the Android app: by what the server told of all of them, kept on the phone,
 * and by the places from here that it couldn't know.
 */
import {
  placeInBook,
  type LibraryPlace,
  type Progress,
  type PutProgressRequest,
} from '@carrel/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import { goOnWith } from '../../mobile/src/offline/library';
import { openPhone, type Phone } from '../../mobile/src/offline/phone';
import { folderDisk, type FolderDisk } from './folder-disk';
import { makeServer, noBookmarksOrCards, offline } from './phone-server';

const START = Date.parse('2026-12-24T10:00:00Z');
let disk: FolderDisk;
let phone: Phone;
let server: ReturnType<typeof makeServer>;
/** What the server has, from every device. */
let saved: Map<string, Progress>;
/** How far the phone's clock is ahead of the server's. */
let ahead: number;

const pass = (ms = 1000) => vi.advanceTimersByTimeAsync(ms);
const hear = () => {
  if (server.down) throw server.down();
  phone.clock.heard(Date.now() - ahead);
};
const start = (connected = true) => {
  phone?.close();
  phone = openPhone({ disk, userId: 'ishmael' });
  if (!connected) return;
  const client = {
    book: (id: string) => server.remote.book(id),
    ...noBookmarksOrCards,
    progress: async (id: string) => {
      hear();
      return saved.get(id) ?? null;
    },
    putProgress: async (id: string, body: PutProgressRequest) => {
      hear();
      const { locator, fraction, label, clientUpdatedAt } = body;
      const old = saved.get(id);
      if (old && Date.parse(old.updatedAt) > Date.parse(clientUpdatedAt)) return old;
      const now = { editionId: id, locator, fraction, label, updatedAt: clientUpdatedAt };
      saved.set(id, now);
      return now;
    },
    libraryCatalog: (tag?: string) => server.libraryCatalog(tag),
  };
  phone.connect({ client, url: 'https://ishmael', remote: server.remote });
};
const told = (): LibraryPlace[] =>
  [...server.books.values()].flatMap(({ id, editions }) => {
    const place = placeInBook(
      editions.map((e) => {
        const progress = saved.get(e.id);
        return progress ? { ...e, progress } : e;
      }),
    );
    return place ? [{ bookId: id, ...place }] : [];
  });
/** The server is asked. Its answer is of now, and comes when it is taken. */
const ask = () => {
  let answer!: () => void;
  const waits = new Promise<void>((r) => (answer = r));
  const items = told();
  const asked = phone.askPlaces({
    libraryPlaces: async () => {
      await waits;
      hear();
      return { items };
    },
  });
  asked.catch(() => {});
  return async () => {
    answer();
    await asked;
  };
};
const askNow = () => ask()();
const read = (edition: string, fraction: number) => {
  const locator = { editionId: edition };
  phone.places.keep({ locator, fraction, label: `${fraction}` }, phone.places.moved());
  void phone.places.send(edition);
};
const elsewhere = (editionId: string, fraction: number, at = Date.now()) =>
  void saved.set(editionId, {
    editionId,
    locator: { editionId },
    fraction,
    label: '',
    updatedAt: new Date(at).toISOString(),
  });
/** "typee 0.5", and "typee 1 finished", the last opened first. */
const shown = () =>
  [...phone.placesOfBooks()]
    .sort(([, a], [, b]) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
    .map(([id, p]) => `${id} ${p.fraction}${p.finished ? ' finished' : ''}`);

beforeEach(() => {
  vi.useFakeTimers({ now: START });
  disk = folderDisk();
  server = makeServer(() => disk);
  saved = new Map();
  ahead = 0;
  for (const id of ['moby', 'typee', 'omoo']) server.ebook(id, `PK ${id}`, {}, 'epub');
  start();
});
afterEach(() => {
  phone.close();
  disk.end();
  vi.useRealTimers();
});

describe('where they were last in each book', () => {
  it('is what the server told, also after a restart without a connection', async () => {
    expect(phone.placesTold).toBeNull();
    elsewhere('moby-e', 0.4);
    await pass();
    elsewhere('typee-e', 1);
    let heard = 0;
    phone.onPlacesTold(() => heard++);
    await askNow();
    expect(heard).toBe(1);
    expect(shown()).toEqual(['typee 1 finished', 'moby 0.4']);
    start(false);
    expect(shown()).toEqual(['typee 1 finished', 'moby 0.4']);
    const library = [{ id: 'typee' }, { id: 'moby' }] as never;
    expect(goOnWith(library, phone.placesOfBooks()).map((b) => b.id)).toEqual(['moby']);
  });

  it('is what this phone knows itself while the server has never told, also without a connection', async () => {
    const library = [{ id: 'typee' }, { id: 'moby' }, { id: 'omoo' }] as never;
    const toContinue = () => goOnWith(library, phone.placesOfBooks()).map((b) => b.id);
    phone.downloads.download(await phone.book(server.remote, 'moby'), 'moby-e');
    await pass();
    // The library is on the phone, and only this didn't come.
    await expect(
      phone.askPlaces({ libraryPlaces: () => Promise.reject(offline()) }),
    ).rejects.toThrow();
    server.down = offline;
    start();
    expect(phone.downloads.state('moby-e')?.ready).toBe(true);
    expect([phone.placesTold, shown(), toContinue()]).toEqual([null, [], []]);
    read('moby-e', 0.3);
    expect([shown(), toContinue()]).toEqual([['moby 0.3'], ['moby']]);
    await pass();
    start();
    expect([shown(), toContinue()]).toEqual([['moby 0.3'], ['moby']]);
    // Then it tells: what was read here still counts.
    server.down = null;
    elsewhere('typee-e', 0.5);
    start();
    await pass();
    await askNow();
    expect(phone.placesTold).not.toBeNull();
    expect(shown().sort()).toEqual(['moby 0.3', 'typee 0.5']);
  });

  it('corrects an older place on this phone, which still opens the book there', async () => {
    await phone.book(server.remote, 'moby');
    read('moby-e', 0.2);
    await pass();
    expect(phone.unsent).toBe(0);
    elsewhere('moby-e', 0.7);
    await pass();
    await askNow();
    expect(shown()).toEqual(['moby 0.7']);
    expect(phone.lastPlace('moby-e')!.fraction).toBe(0.2);
  });

  it('is an unsent place of this phone, in any book that was opened here', async () => {
    elsewhere('moby-e', 0.4);
    await pass();
    await askNow();
    // (Neither is downloaded.)
    await phone.book(server.remote, 'moby');
    await phone.book(server.remote, 'typee');
    server.down = offline;
    await pass();
    read('moby-e', 0.5);
    await pass();
    read('typee-e', 0.1);
    await pass();
    expect(shown()).toEqual(['typee 0.1', 'moby 0.5']);
    start(false);
    expect(phone.unsent).toBe(2);
    expect(shown()).toEqual(['typee 0.1', 'moby 0.5']);
  });

  it('is an unsent place whatever the server says, until it has been there', async () => {
    await phone.book(server.remote, 'moby');
    server.down = offline;
    read('moby-e', 0.3);
    await pass(60_000);
    elsewhere('moby-e', 0.8);
    // The place can't get through, and the question does.
    server.down = null;
    await askNow();
    expect(phone.unsent).toBe(1);
    expect(shown()).toEqual(['moby 0.3']);
    // Now it does, and the server has a later one.
    phone.wake();
    await pass(60_000);
    expect(phone.unsent).toBe(0);
    expect(shown()).toEqual(['moby 0.8']);
  });

  it('is one that was sent while the server answered, and stays so', async () => {
    await phone.book(server.remote, 'moby');
    elsewhere('moby-e', 0.2);
    await pass();
    const late = ask();
    await pass();
    read('moby-e', 0.3);
    await pass();
    expect(phone.unsent).toBe(0);
    await late();
    expect(shown()).toEqual(['moby 0.3']);
    await askNow();
    expect(shown()).toEqual(['moby 0.3']);
  });

  it('goes by the server’s clock, whatever this phone’s says', async () => {
    await phone.book(server.remote, 'moby');
    for (const hour of [1, -1]) {
      ahead = hour * 3_600_000;
      phone.clock.reset();
      // (It is asked before the phone has heard the server's time.)
      const late = ask();
      await pass();
      read('moby-e', 0.3 + hour / 10);
      await pass();
      await late();
      expect(shown()).toEqual([`moby ${0.3 + hour / 10}`]);
      saved.clear();
    }
  });

  it('is the last answer, not an earlier one that comes later', async () => {
    elsewhere('moby-e', 0.2);
    const first = ask();
    elsewhere('moby-e', 0.6);
    await askNow();
    await first();
    expect(shown()).toEqual(['moby 0.6']);
  });

  it('is in the book itself, not in an excerpt of it', async () => {
    server.audiobook('moby', ['one']);
    const book = server.books.get('moby')!;
    book.editions.find((e) => e.id === 'moby-a')!.extent = 'excerpt';
    await phone.book(server.remote, 'moby');
    await askNow();
    read('moby-a', 0.9);
    expect(shown()).toEqual([]);
    read('moby-e', 0.1);
    expect(shown()).toEqual(['moby 0.1']);
  });

  it('is still of its book when the download it was reached in goes, also when nobody asked for that book since', async () => {
    await phone.book(server.remote, 'moby');
    await askNow();
    phone.downloads.download(server.books.get('moby')!, 'moby-e');
    await pass(5000);
    expect(phone.downloads.copy('moby-e')).not.toBeNull();
    server.down = offline;
    start();
    read('moby-e', 0.3);
    expect(shown()).toEqual(['moby 0.3']);
    phone.downloads.remove('moby-e');
    expect(phone.downloads.books()).toEqual([]);
    expect(shown()).toEqual(['moby 0.3']);
    start();
    expect(phone.unsent).toBe(1);
    expect(shown()).toEqual(['moby 0.3']);
  });

  it('is the same object until something changes', async () => {
    elsewhere('moby-e', 0.2);
    await askNow();
    const first = phone.placesOfBooks();
    expect(phone.placesOfBooks()).toBe(first);
    await phone.book(server.remote, 'typee');
    read('typee-e', 0.1);
    expect(phone.placesOfBooks()).not.toBe(first);
  });
});

describe('a book that was finished', () => {
  beforeEach(async () => {
    server.audiobook('moby', ['one', 'two']);
    await phone.book(server.remote, 'moby');
  });

  it('is finished as soon as it is here', async () => {
    elsewhere('moby-e', 0.9);
    await pass();
    await askNow();
    server.down = offline;
    read('moby-e', 1);
    expect(shown()).toEqual(['moby 1 finished']);
  });

  it('stays finished when the other kind may have been finished too, until the server says', async () => {
    // (This phone has never heard of the place in the audiobook.)
    elsewhere('moby-a', 1);
    await pass();
    elsewhere('moby-e', 1);
    await pass();
    await askNow();
    server.down = offline;
    read('moby-e', 0.1);
    expect(shown()).toEqual(['moby 0.1 finished']);
    saved.delete('moby-a');
    server.down = null;
    phone.wake();
    await pass(60_000);
    await askNow();
    expect(shown()).toEqual(['moby 0.1']);
  });

  it('is begun again when they go on in its only file here', async () => {
    await phone.book(server.remote, 'typee');
    elsewhere('typee-e', 1);
    await pass();
    await askNow();
    server.down = offline;
    read('typee-e', 0.1);
    expect(shown()).toEqual(['typee 0.1']);
  });

  it('stays finished when it may be another of its ebooks that they go on in', async () => {
    const book = server.books.get('moby')!;
    const pdf = { ...book.editions.find((e) => e.id === 'moby-e')!, id: 'moby-pdf' };
    server.books.set('moby', { ...book, editions: [...book.editions, pdf] });
    await phone.book(server.remote, 'moby');
    elsewhere('moby-pdf', 1);
    await pass();
    await askNow();
    server.down = offline;
    read('moby-e', 0.1);
    expect(shown()).toEqual(['moby 0.1 finished']);
  });

  it('stays finished when they go on in another of its files', async () => {
    elsewhere('moby-e', 1);
    await pass();
    await askNow();
    server.down = offline;
    read('moby-a', 0.1);
    expect(shown()).toEqual(['moby 0.1 finished']);
    // Also when the server didn't say which one that was.
    server.down = null;
    phone.wake();
    await pass(60_000);
    await askNow();
    server.down = offline;
    await pass();
    read('moby-a', 0.2);
    expect(shown()).toEqual(['moby 0.2 finished']);
  });
});

describe('what the phone keeps of it', () => {
  it('stays when the server can’t be reached', async () => {
    elsewhere('moby-e', 0.2);
    await askNow();
    server.down = offline;
    await expect(askNow()).rejects.toThrow();
    expect(shown()).toEqual(['moby 0.2']);
  });

  it('is nobody else’s, and goes when they sign out', async () => {
    elsewhere('moby-e', 0.2);
    await askNow();
    const late = ask();
    expect(disk.all().some((f) => f.includes('/told.'))).toBe(true);
    expect(phone.signOut()).toBe(true);
    // (An answer that comes after that is nobody's.)
    await late();
    expect(disk.all().filter((f) => f.includes('ishmael') && !f.includes('places'))).toEqual([]);
    phone = openPhone({ disk, userId: 'queequeg' });
    expect([phone.placesTold, shown()]).toEqual([null, []]);
  });

  it('is of when it was asked last, also when nothing is new', async () => {
    await phone.book(server.remote, 'moby');
    await askNow();
    await pass();
    read('moby-e', 0.2);
    await pass();
    expect(phone.unsent).toBe(0);
    // The file is deleted on another device, and the place with it: the server says the same as before.
    saved.clear();
    await pass();
    await askNow();
    expect(shown()).toEqual([]);
    start(false);
    expect(shown()).toEqual([]);
  });

  it('doesn’t matter on a full phone', async () => {
    elsewhere('moby-e', 0.2);
    await askNow();
    disk.full = true;
    elsewhere('moby-e', 0.5);
    await askNow();
    expect(shown()).toEqual(['moby 0.5']);
  });

  it('is left out where it is broken', async () => {
    elsewhere('moby-e', 0.2);
    await phone.askPlaces({
      libraryPlaces: async () => ({ items: [...told(), { bookId: 'typee' } as LibraryPlace] }),
    });
    start(false);
    expect(shown()).toEqual(['moby 0.2']);
  });
});
