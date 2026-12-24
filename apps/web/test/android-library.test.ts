/**
 * What the Android app's library screens work out themselves: which books to go on with, of when the library is, and
 * how a list stays where it is when books come and go.
 */
import {
  placeInBook,
  type BookDetail,
  type BookSummary,
  type CatalogBook,
  type Edition,
  type Progress,
  type PutProgressRequest,
} from '@carrel/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import { asOf, booksToContinue, offsetAfter, placesHere } from '../../mobile/src/offline/library';
import { openPhone, type Asked, type Phone } from '../../mobile/src/offline/phone';
import { folderDisk, type FolderDisk } from './folder-disk';
import { makeServer, offline } from './phone-server';

const time = (minute: number) => new Date(Date.UTC(2026, 11, 24, 10, minute)).toISOString();
const place = (minute: number, fraction = 0.3) => ({
  kind: 'ebook' as const,
  fraction,
  label: `At ${minute}`,
  updatedAt: time(minute),
});
const book = (id: string) => ({ id, title: id }) as CatalogBook;
const named = (id: string, minute: number, fraction?: number) =>
  ({ ...book(id), progress: place(minute, fraction) }) as BookSummary;
type Place = ReturnType<typeof place> & Pick<Edition, 'extent'>;
const phoneWith = (books: Record<string, (Place | undefined)[]>) => {
  const all = Object.entries(books).map(
    ([id, places]) =>
      ({
        id,
        editions: places.map((p) => ({ progress: p, kind: 'ebook', extent: p?.extent })),
      }) as never,
  );
  return { downloads: { books: () => all }, withPlaces: (b: BookDetail) => b } as never;
};

describe('the books to go on with', () => {
  const library = ['a', 'b', 'c', 'd'].map(book);
  const lines = (books: BookSummary[]) => books.map((b) => `${b.id} ${b.progress!.label}`);

  it('are those on the phone when the server says nothing', () => {
    const here = placesHere(phoneWith({ a: [place(1)], b: [place(5), place(3)], c: [] }));
    expect(lines(booksToContinue(library, undefined, here))).toEqual(['b At 5', 'a At 1']);
  });

  it('go by the book itself, not by an excerpt or companion of it', () => {
    const but = (extent: 'full' | 'companion' | 'excerpt', p: ReturnType<typeof place>) => ({
      ...p,
      extent,
    });
    const phone = phoneWith({
      a: [place(1), but('companion', place(9, 1))],
      b: [but('full', place(2)), but('excerpt', place(8))],
      // Not begun, though what goes with it is.
      c: [undefined, but('companion', place(7))],
      // There is nothing else of this one.
      d: [but('excerpt', place(3))],
    });
    expect(lines(booksToContinue(library, undefined, placesHere(phone)))).toEqual([
      'd At 3',
      'b At 2',
      'a At 1',
    ]);
  });

  it('go by the newer place, wherever it is from', () => {
    const here = placesHere(phoneWith({ a: [place(4)], b: [place(5)] }));
    const theirs = [named('b', 9), named('d', 6), named('a', 2)];
    expect(lines(booksToContinue(library, theirs, here))).toEqual(['b At 9', 'd At 6', 'a At 4']);
  });

  it('leave out finished ones, in any edition, and those that aren’t in the library', () => {
    const here = placesHere(
      phoneWith({ a: [place(8, 1), place(9, 0.1)], b: [place(5, 0.996)], gone: [place(7)] }),
    );
    const theirs = [named('b', 4), named('c', 3), named('other', 9)];
    expect(lines(booksToContinue(library, theirs, here))).toEqual(['c At 3']);
  });
});

describe('the books to go on with, beside what the server said', () => {
  let disk: FolderDisk;
  let phone: Phone;
  let server: ReturnType<typeof makeServer>;
  /** What the server has, from every device. */
  let saved: Map<string, Progress>;
  /** The server takes a place, and its answer waits for this. */
  let slow: Promise<void> | null;
  /** Its last answer for the front page, as the app keeps it. */
  let answer: { asked: Asked; continue: BookSummary[] } | undefined;
  const pass = (ms = 1000) => vi.advanceTimersByTimeAsync(ms);

  const start = (connected = true) => {
    phone?.close();
    answer = undefined;
    phone = openPhone({ disk, userId: 'ishmael' });
    if (!connected) return;
    const client = {
      book: (id: string) => server.remote.book(id),
      progress: async (id: string) => saved.get(id) ?? null,
      putProgress: async (id: string, body: PutProgressRequest) => {
        if (server.down) throw server.down();
        await slow;
        const { locator, fraction, label, clientUpdatedAt } = body;
        const now = { editionId: id, locator, fraction, label, updatedAt: clientUpdatedAt };
        const old = saved.get(id);
        if (old && Date.parse(old.updatedAt) > Date.parse(clientUpdatedAt)) return old;
        saved.set(id, now);
        return now;
      },
      libraryCatalog: (tag?: string) => server.libraryCatalog(tag),
    };
    phone.connect({ client, url: 'https://ishmael', remote: server.remote });
  };
  /** The front page is asked for. The answer is of now, and comes when it is taken. */
  const ask = () => {
    const asked = phone.asking();
    const continues = [...server.books.values()].flatMap((b): BookSummary[] => {
      const editions = b.editions.map((e) => {
        const progress = saved.get(e.id);
        return progress ? { ...e, progress } : e;
      });
      const place = placeInBook(editions);
      if (!place || place.finished) return [];
      const { finished: _, ...progress } = place;
      return [{ id: b.id, title: b.title, progress } as BookSummary];
    });
    return () => void (answer = { asked, continue: continues });
  };
  const read = (id: string, fraction: number, edition = `${id}-e`) => {
    const locator = { editionId: edition };
    phone.places.keep({ locator, fraction, label: `${fraction}` }, phone.places.moved());
    void phone.places.send(locator.editionId);
  };
  const elsewhere = (id: string, fraction: number, editionId = `${id}-e`) => {
    const updatedAt = new Date().toISOString();
    saved.set(editionId, { editionId, locator: { editionId }, fraction, label: '', updatedAt });
  };
  const shown = () =>
    booksToContinue(
      [...server.books.keys()].map(book),
      answer?.continue,
      placesHere(phone, answer?.asked),
    ).map((b) => `${b.id} ${b.progress!.fraction}`);

  beforeEach(async () => {
    vi.useFakeTimers({ now: Date.parse('2026-12-24T10:00:00Z') });
    disk = folderDisk();
    server = makeServer(() => disk);
    saved = new Map();
    slow = null;
    for (const id of ['moby', 'typee']) server.ebook(id, `PK ${id}`, {}, 'epub');
    start();
    for (const b of server.books.values()) phone.downloads.download(b, b.editions[0]!.id);
    await pass();
    expect(phone.downloads.books()).toHaveLength(2);
  });
  afterEach(() => {
    phone.close();
    disk.end();
    vi.useRealTimers();
  });

  it('leave out one that was finished on another device', async () => {
    read('moby', 0.3);
    await pass();
    ask()();
    expect(shown()).toEqual(['moby 0.3']);
    elsewhere('moby', 1);
    await pass();
    expect(shown()).toEqual(['moby 0.3']);
    ask()();
    expect(shown()).toEqual([]);
    // Also when the connection is lost after that. (The place here is still the old one.)
    server.down = offline;
    await pass();
    expect(shown()).toEqual([]);
    expect(phone.lastPlace('moby-e')!.fraction).toBe(0.3);
    // It is opened again, and read on.
    read('moby', 0.1);
    expect(shown()).toEqual(['moby 0.1']);
    // Without any answer there are only the places here.
    start(false);
    expect(shown()).toEqual(['moby 0.1']);
  });

  it('leave out one that was finished here, also before the server knows', async () => {
    read('moby', 0.3);
    read('typee', 0.5);
    await pass();
    ask()();
    server.down = offline;
    await pass();
    read('moby', 1);
    expect(shown()).toEqual(['typee 0.5']);
    server.down = null;
    // The server still names it: it is asked before the place gets there.
    const late = ask();
    phone.wake();
    await pass(60_000);
    expect(saved.get('moby-e')!.fraction).toBe(1);
    late();
    expect(shown()).toEqual(['typee 0.5']);
    ask()();
    expect(shown()).toEqual(['typee 0.5']);
  });

  it('have one that was just opened here, at every moment until the server names it', async () => {
    ask()();
    await pass();
    // The place is on its way when the page is asked for, and gets there before that answer does.
    let go!: () => void;
    slow = new Promise((r) => (go = r));
    read('typee', 0.01);
    expect(shown()).toEqual(['typee 0.01']);
    await pass();
    const late = ask();
    expect(phone.unsent).toBe(1);
    go();
    await pass();
    expect(phone.unsent).toBe(0);
    expect(shown()).toEqual(['typee 0.01']);
    late();
    expect(answer!.continue).toEqual([]);
    expect(shown()).toEqual(['typee 0.01']);
    // Opened after the page was asked for, and sent before the answer comes.
    const later = ask();
    await pass();
    read('moby', 0.02);
    await pass();
    expect(phone.unsent).toBe(0);
    later();
    expect(shown()).toEqual(['moby 0.02', 'typee 0.01']);
    ask()();
    expect(shown()).toEqual(['moby 0.02', 'typee 0.01']);
  });

  it('leave out one that was finished in another of its files before', async () => {
    server.audiobook('moby', ['one', 'two']);
    await phone.book(server.remote, 'moby');
    read('moby', 1);
    await pass();
    ask()();
    expect(shown()).toEqual([]);
    // They listen to it now: the server says that it is finished, before that place gets there and after.
    server.down = offline;
    read('moby', 0.1, 'moby-a');
    expect(shown()).toEqual([]);
    server.down = null;
    phone.wake();
    await pass(60_000);
    expect(phone.unsent).toBe(0);
    expect(shown()).toEqual([]);
    ask()();
    expect(shown()).toEqual([]);
    // Unless they began that one again on another device: then the server names the book.
    elsewhere('moby', 0.2);
    ask()();
    await pass();
    read('moby', 0.3, 'moby-a');
    expect(phone.lastPlace('moby-e')!.fraction).toBe(1);
    expect(shown()).toEqual(['moby 0.3']);
    // Finished here meanwhile, while they went on in the other one elsewhere.
    server.down = offline;
    read('moby', 1, 'moby-a');
    await pass();
    elsewhere('moby', 0.4);
    ask()();
    expect(shown()).toEqual([]);
  });

  it('go by the server’s clock, whatever this phone’s says', async () => {
    // (The phone is an hour ahead, and asks before it has heard the server's time.)
    const late = ask();
    phone.clock.heard(Date.now() - 3_600_000);
    late();
    await pass();
    read('moby', 0.2);
    await pass();
    expect(phone.unsent).toBe(0);
    expect(shown()).toEqual(['moby 0.2']);
  });

  it('have one with a place that still has this phone’s time, which is behind', async () => {
    const late = ask();
    server.down = offline;
    read('moby', 0.2);
    phone.clock.heard(Date.now() + 3_600_000);
    late();
    expect(phone.unsent).toBe(1);
    expect(shown()).toEqual(['moby 0.2']);
  });
});

it('says of when the library is', () => {
  const now = new Date(2026, 11, 24, 10, 12).getTime();
  expect(asOf(now, now)).toMatch(/^10:12\sAM$/);
  expect(asOf(new Date(2026, 11, 23, 22, 5).getTime(), now)).toMatch(/^yesterday, 10:05\sPM$/);
  expect(asOf(new Date(2026, 11, 5).getTime(), now)).toBe('December 5');
  // (A phone's clock can be set back.)
  expect(asOf(now + 3_600_000, now)).toMatch(/^11:12\sAM$/);
});

describe('a list that changes above what is on screen', () => {
  const items = (text: string) => text.split('').map((id) => ({ id }));
  const at = (offset: number, columns = 1) => ({ offset, row: 100, columns });

  it('stays where it is', () => {
    // C and what follows is at the top of the screen, a little scrolled past.
    expect(offsetAfter(items('ABCDEF'), items('ABxCDEF'), at(230))).toBe(330);
    expect(offsetAfter(items('ABCDEF'), items('CDEF'), at(230))).toBe(30);
    expect(offsetAfter(items('ABCDEF'), items('ABCDxEF'), at(230))).toBe(230);
    // It is gone itself: then what came after it.
    expect(offsetAfter(items('ABCDEF'), items('xyABDEF'), at(230))).toBe(330);
  });

  it('goes by rows when there are several beside each other', () => {
    expect(offsetAfter(items('ABCDEFGHI'), items('xABCDEFGHI'), at(130, 3))).toBe(130);
    expect(offsetAfter(items('ABCDEFGHI'), items('xyzABCDEFGHI'), at(130, 3))).toBe(230);
  });

  it('shows what is new at its very top, and is left alone when nothing of it is known', () => {
    expect(offsetAfter(items('ABC'), items('xABC'), at(20))).toBe(20);
    expect(offsetAfter(items('ABC'), items('xyz'), at(130))).toBe(130);
    expect(offsetAfter([undefined, undefined], items('AB'), at(130))).toBe(130);
  });
});
