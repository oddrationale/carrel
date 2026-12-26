import {
  ApiError,
  askedWords,
  createHowSure,
  createWhoSees,
  editionSeenBy,
  inWords,
  LOOK_AGAIN,
  NOT_KNOWN,
  shareBooks,
  STILL_BUSY,
  type Answer,
  type BookDetail,
  type OneShared,
  type WhoSeesOptions,
} from '@carrel/client';
import { QueryObserver } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import { queryClient } from '../../mobile/src/api/query-client';
import { isOnlyYours } from '../../mobile/src/lib/in-lists';
import { openPhone, type Phone } from '../../mobile/src/offline/phone';
import { folderDisk } from './folder-disk';
import { makeServer, noBookmarksOrCards, offline } from './phone-server';

/** Whoever reads "Only you" has to be able to rely on it: a kept copy never proves it. */

const soon = () => vi.advanceTimersByTimeAsync(1);
const ONLY_YOU = 'Only you';
const LAST_CHECKED = 'Only you, when last checked';
const UNKNOWN = 'Can’t check who sees this';

describe('who sees a file, by what the phone has heard', () => {
  let disk: ReturnType<typeof folderDisk>;
  let server: ReturnType<typeof makeServer>;
  let phone: Phone;
  /** What the page of the book has: the last answer it got, or what is on the phone. */
  let page: BookDetail & Answer;

  /** One's own shared book, with a second file that others see or not. */
  const book = (hidden: boolean) => {
    const it = server.ebook('moby', 'PK Call me Ishmael.', { shared: true }, 'epub');
    const [first] = it.editions;
    const second = { ...first!, id: 'moby-2', files: [], ...(hidden ? { hidden: true } : {}) };
    const next = { ...it, editions: [first!, second] };
    server.books.set('moby', next);
    return next;
  };
  const start = async (connected = true) => {
    phone?.close();
    disk.restart();
    phone = openPhone({ disk, userId: 'ishmael' });
    page = phone.downloads.book('moby') ?? page;
    if (connected) connect();
    await soon();
  };
  const client = {
    book: (id: string) => server.remote.book(id),
    ...noBookmarksOrCards,
    progress: async () => null,
    putProgress: () => Promise.reject(offline()),
    libraryCatalog: (tag?: string) => server.libraryCatalog(tag),
  };
  const connect = () => phone.connect({ client, url: 'https://here', remote: server.remote });
  const look = async () => {
    page = await phone.book(client, 'moby').catch(() => page);
  };
  const said = () =>
    inWords(
      editionSeenBy(
        page,
        page.editions.find((e) => e.id === 'moby-2')!,
      ).label,
      phone.howSure.sure('moby', [page]),
    );
  /** What the lists go by. */
  const inLists = () =>
    phone.howSure.sure('moby', [{ id: 'library', heard: phone.catalog.state().heard }]);
  /** The server is told to show it, and this is what comes back. */
  const show = (answer: () => Promise<unknown> = async () => {}) =>
    phone.howSure
      .change(['moby'], async () => {
        book(false);
        return answer();
      })
      .catch(() => {});

  beforeEach(async () => {
    vi.useFakeTimers({ now: Date.parse('2026-12-24T10:00:00Z') });
    disk = folderDisk();
    server = makeServer(() => disk);
    const it = book(true);
    await start();
    phone.downloads.download(it, 'moby-e');
    await soon();
    expect(phone.downloads.state('moby-e')?.ready).toBe(true);
    await look();
    expect(said()).toBe(ONLY_YOU);
    expect(inLists()).toBe('now');
  });
  afterEach(() => {
    phone.close();
    disk.end();
    vi.useRealTimers();
  });

  it('is only said plainly in the run of the app in which the server said so', async () => {
    await start(false);
    expect(said()).toBe(LAST_CHECKED);
    expect(inLists()).toBe('kept');
    connect();
    await soon();
    // (The lists have their answer, and the page is still what was kept.)
    expect(said()).toBe(LAST_CHECKED);
    expect(inLists()).toBe('now');
    await look();
    expect(said()).toBe(ONLY_YOU);
  });

  it('is only said plainly while the server can be reached', async () => {
    server.down = offline;
    phone.catalog.refreshNow();
    await soon();
    expect(said()).toBe(LAST_CHECKED);
    expect(inLists()).toBe('kept');
    server.down = null;
    phone.catalog.refreshNow();
    await soon();
    expect(said()).toBe(ONLY_YOU);
  });

  it('isn’t said plainly when they have to sign in again, until the server has answered', async () => {
    phone.connect(null);
    expect(said()).toBe(LAST_CHECKED);
    connect();
    expect(said()).toBe(LAST_CHECKED);
    await soon();
    expect(said()).toBe(ONLY_YOU);
  });

  it('is as old as the last answer when a later question about it had none', async () => {
    // (Nothing else has noticed yet.)
    server.down = offline;
    await look();
    expect(said()).toBe(LAST_CHECKED);
    expect(inLists()).toBe('now');
    server.down = null;
    await look();
    expect(said()).toBe(ONLY_YOU);
  });

  it('isn’t known while it is changed, nor after that until the server is asked again', async () => {
    for (const end of ['done', 'refused', 'lost'] as const) {
      book(true);
      await look();
      phone.catalog.refreshNow();
      await soon();
      expect(said()).toBe(ONLY_YOU);
      let go!: () => void;
      const wait = new Promise<void>((r) => (go = r));
      const changing = show(async () => {
        await wait;
        if (end === 'refused') throw new ApiError(409, 'changed', '');
        if (end === 'lost') throw offline();
      });
      expect(said()).toBe(UNKNOWN);
      expect(inLists()).toBe('unknown');
      // Also with an answer that was asked for meanwhile: it can be from before it.
      await look();
      expect(said()).toBe(UNKNOWN);
      go();
      await changing;
      expect(said()).toBe(UNKNOWN);
      expect(inLists()).toBe('unknown');
      await look();
      expect(said()).toBe('Everyone');
      phone.catalog.refreshNow();
      await soon();
      expect(inLists()).toBe('now');
    }
  });

  it('isn’t taken from an answer that was on its way when it was changed', async () => {
    const before = structuredClone(server.books.get('moby')!);
    let go!: () => void;
    const wait = new Promise<void>((r) => (go = r));
    vi.spyOn(server.remote, 'book').mockImplementationOnce(async () => (await wait, before));
    const looking = look();
    const old = await server.libraryCatalog();
    vi.spyOn(server, 'libraryCatalog').mockImplementationOnce(async () => (await wait, old));
    phone.catalog.refreshNow();
    await soon();
    await show();
    go();
    await looking;
    await soon();
    expect(inLists()).toBe('unknown');
    expect(editionSeenBy(page, page.editions[1]!).who).toBe('you');
    expect(said()).toBe(UNKNOWN);
  });

  it('never says more after a restart, whatever could or couldn’t be written, and wherever it was changed', async () => {
    // On a full phone, with an answer from before the change kept last, and by another device.
    disk.full = true;
    await show(() => Promise.reject(offline()));
    server.down = offline;
    await start();
    expect(said()).toBe(LAST_CHECKED);
    expect(inLists()).toBe('kept');
    disk.full = false;
    server.down = null;
    phone.catalog.refreshNow();
    await soon();
    await look();
    expect(said()).toBe('Everyone');
  });

  it('isn’t known of anything in a book that was shared, also what another device showed before that', async () => {
    book(false);
    await phone.howSure.change(['moby'], async () => {});
    expect(editionSeenBy(page, page.editions[1]!).who).toBe('you');
    expect(said()).toBe(UNKNOWN);
    await look();
    expect(said()).toBe('Everyone');
  });

  it('is asked for once more when it was changed elsewhere before the first answer came', async () => {
    // (As on the page of a book that isn't on the phone, and as `ServerEvents` says that there is news.)
    const answers: ((book: BookDetail) => void)[] = [];
    const slow = { book: () => new Promise<BookDetail>((resolve) => answers.push(resolve)) };
    const queryKey = ['me', 'book', 'moby'];
    const news = () => {
      phone.howSure.outdate('moby');
      void queryClient.invalidateQueries({ queryKey: ['me', 'book'] });
    };
    const stop = new QueryObserver(queryClient, {
      queryKey,
      queryFn: () => phone.book(slow, 'moby'),
    }).subscribe(({ data }) => data && (page = data));
    try {
      const before = server.books.get('moby')!;
      const after = book(false);
      for (let i = 0; i < 5; i++) news();
      await soon();
      expect(answers).toHaveLength(1);
      answers[0]!(before);
      await soon();
      expect(said()).toBe(LAST_CHECKED);
      expect(answers).toHaveLength(2);
      answers[1]!(after);
      await soon();
      expect(said()).toBe('Everyone');
      await vi.advanceTimersByTimeAsync(60_000);
      expect(answers).toHaveLength(2);
    } finally {
      stop();
      queryClient.clear();
    }
  });

  it('is said of a chosen book by what the newest lists have, not by what they had when it was chosen', async () => {
    const shared = (yes: boolean) =>
      server.books.set('moby', { ...server.books.get('moby')!, shared: yes });
    const refresh = async () => {
      phone.catalog.refreshNow();
      await soon();
    };
    const onlyYours = () =>
      isOnlyYours(phone.catalog.state(), (...of) => phone.howSure.sure(...of), 'moby');
    shared(false);
    await refresh();
    const chosen = phone.catalog.state().library!.books.find((b) => b.id === 'moby')!;
    expect(chosen.shared).toBeFalsy();
    expect(onlyYours()).toBe(true);
    // Shared on another device: the lists are newer than what was chosen, and sure of it.
    shared(true);
    await refresh();
    expect(chosen.shared).toBeFalsy();
    expect(inLists()).toBe('now');
    expect(onlyYours()).toBe(false);
    // The same after it was shared here.
    shared(false);
    await refresh();
    expect(onlyYours()).toBe(true);
    await phone.howSure.change(['moby'], async () => shared(true));
    expect(onlyYours()).toBe(false);
    await refresh();
    expect(onlyYours()).toBe(false);
    // Nothing is said of one that the lists don't have.
    server.books.delete('moby');
    await refresh();
    expect(onlyYours()).toBe(false);
  });

  it('keeps nothing of this with the book', async () => {
    await look();
    expect(page.heard).toBeDefined();
    expect(phone.downloads.book('moby')).not.toHaveProperty('heard');
  });
});

it('is as sure as the oldest of the answers that say it together, and about that book only', async () => {
  const howSure = createHowSure({ isReached: () => true });
  const about = (id: string) => howSure.about(id, async () => ({ id }));
  const [book, item] = [await about('moby'), await about('summary')];
  expect(howSure.sure('moby', [book, item])).toBe('now');
  expect(howSure.sure('moby', [book, { id: 'summary' }])).toBe('kept');
  // (One that was kept from another run of the app says when it was asked for there.)
  const { heard }: Answer = await createHowSure({ isReached: () => true }).about(
    'moby',
    async () => ({ id: 'moby' }),
  );
  expect(howSure.sure('moby', [{ ...book, heard: { ...heard!, at: 1000 } }])).toBe('kept');
  // Somewhere else something was changed: about one book, or it isn't known what.
  howSure.outdate('emma');
  expect(howSure.sure('emma', [book])).toBe('kept');
  expect(howSure.sure('moby', [book, item])).toBe('now');
  howSure.outdate();
  expect(howSure.sure('moby', [book, item])).toBe('kept');
  expect(howSure.sure('moby', [await about('moby'), item])).toBe('kept');
  const again = await about('summary');
  expect(howSure.sure('moby', [await about('moby'), again])).toBe('now');
  await howSure.change(['moby', 'emma'], async () => {});
  expect(howSure.sure('moby', [await about('moby'), again])).toBe('unknown');
  expect(howSure.sure('emma', [{ id: 'emma' }])).toBe('unknown');
  expect(howSure.sure('other', [again])).toBe('now');
  expect(howSure.sure('moby', [await about('moby'), await about('summary')])).toBe('now');
  // Two at once: it isn't known until both have ended.
  let end!: () => void;
  const long = howSure.change(['moby'], () => new Promise<void>((r) => (end = r)));
  await howSure.change(['moby'], async () => {});
  expect(howSure.sure('moby', [await about('moby')])).toBe('unknown');
  end();
  await long;
  expect(howSure.sure('moby', [await about('moby')])).toBe('now');
});

describe('sharing whole books', () => {
  const run = async (send: (ids: string[]) => Promise<unknown>, n = 1) => {
    const howSure = createHowSure({ isReached: () => true });
    const ids = Array.from({ length: n }, (_, i) => `b${i}`);
    const before = howSure.ask();
    const sureOf = (id: string) => howSure.sure(id, [{ id: 'library', heard: before }]);
    const during: string[] = [];
    const onLate = vi.fn(() => void sure.push(howSure.sure(ids[0]!, [answer()])));
    /** What an answer that is asked for then says. */
    const sure: string[] = [];
    const answer = () => ({ id: 'library', heard: howSure.ask() });
    const result = await shareBooks(
      {
        previewChange: () => Promise.reject(new Error('not asked')),
        shareBooks: (some) => {
          during.push(sureOf(some[0]!));
          return send(some) as never;
        },
      },
      ids,
      true,
      {
        shown: undefined,
        change: howSure.change,
        onLate,
        onProgress: () => {},
        stopped: () => false,
      },
    );
    return { during, result, after: ids.map(sureOf), late: () => sure };
  };
  const refuse = (status: number, code: string) => () =>
    Promise.reject(new ApiError(status, code, ''));

  it('leaves nothing said of those that were sent, and says when it isn’t known whether it was done', async () => {
    const done = await run(async () => ({ failed: [] }));
    expect(done).toMatchObject({ during: ['unknown'], after: ['unknown'] });
    expect(done.result).toEqual({ done: ['b0'], left: [], unknown: false, already: [] });
    const refused = await run(refuse(409, 'changed'));
    expect(refused.result).toMatchObject({ left: ['b0'], unknown: false });
    // The first hundred went, the answer about the second got lost, and the rest was never sent.
    let n = 0;
    const lost = await run(
      () => (n++ ? Promise.reject(offline()) : Promise.resolve({ failed: [] })),
      250,
    );
    expect(lost.result).toMatchObject({ unknown: true, left: { length: 150 } });
    expect(lost.after.map((s) => s === 'unknown').lastIndexOf(true)).toBe(199);
  });

  it('goes on being a change when no answer comes in time, for as long as one can still come', async () => {
    vi.useFakeTimers();
    try {
      const waiting = run(() => new Promise(() => {}));
      await vi.advanceTimersByTimeAsync(10 * 60_000);
      const { result, after } = await waiting;
      expect(result).toMatchObject({ left: ['b0'], unknown: true });
      expect(after).toEqual(['unknown']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('says so when an answer comes after all, and then the server can be asked how it is', async () => {
    vi.useFakeTimers();
    try {
      let answer!: () => void;
      const waiting = run(() => new Promise((r) => (answer = () => r({ failed: [] }))));
      await vi.advanceTimersByTimeAsync(60_000);
      const { late } = await waiting;
      expect(late()).toEqual([]);
      answer();
      await soon();
      expect(late()).toEqual(['now']);
      // One that is in time is asked about by whoever shares.
      expect((await run(async () => ({ failed: [] }))).late()).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('takes a book for gone only when the server says so', async () => {
    const gone = await run(refuse(404, 'not_found'));
    expect(gone.result).toEqual({ done: [], left: [], unknown: false, already: [] });
    const other = await run(refuse(429, 'rate_limited'));
    expect(other.result).toMatchObject({ done: [], left: ['b0'], unknown: false });
    const trouble = await run(refuse(500, 'internal'));
    expect(trouble.result).toMatchObject({ done: [], left: ['b0'], unknown: true });
  });
});

describe('changing who sees something', () => {
  const book = { id: 'b', title: 'Emma', editions: [] } as unknown as BookDetail;
  const one: OneShared = { type: 'file', id: 'one' };
  const other: OneShared = { type: 'file', id: 'other' };
  const shows = (id: string, mark = `mark of ${id}`) => ({
    ask: true,
    mark,
    effects: {
      operation: 'setEditionSharing' as const,
      book: { title: 'Emma', authors: [] },
      edition: { id, title: id },
      shared: true,
      already: false,
      undo: { how: 'opposite' as const },
    },
  });
  /** Answers when told to. */
  const later = <T>() => {
    let yes!: (value: T) => void;
    let no!: (error: unknown) => void;
    const promise = new Promise<T>((a, b) => ((yes = a), (no = b)));
    return { promise, yes, no };
  };
  const make = (client: Record<string, unknown>) => {
    const changes: string[] = [];
    const messages: string[] = [];
    const all = {
      previewChange: vi.fn(async (r: { input: { id: string } }) => shows(r.input.id)),
      shareEdition: vi.fn(async (id: string) => ({ id, shared: true })),
      hideEdition: vi.fn(async (id: string) => ({ id, hidden: true })),
      ...client,
    };
    const who = createWhoSees(() => ({
      client: all as unknown as WhoSeesOptions['client'],
      change: async (ids, run) => {
        changes.push(`${ids.join()} begins`);
        try {
          return await run();
        } finally {
          changes.push('ends');
        }
      },
      say: (m) => void messages.push(m),
      onSettled: () => void changes.push('all is asked again'),
    }));
    return { who, client: all, changes, messages };
  };

  it('asks first, sends the mark of what was agreed to, and asks how everything is once that has ended', async () => {
    const t = make({});
    await t.who.change(book, [one], 'share');
    expect(t.who.asked).toMatchObject({
      ones: [one],
      what: 'share',
      answers: [{ mark: 'mark of one' }],
    });
    expect(t.changes).toEqual([]);
    await t.who.yes();
    expect(t.client.shareEdition).toHaveBeenCalledWith('one', true, 'mark of one');
    expect(t.changes).toEqual(['b begins', 'ends', 'all is asked again']);
    expect(t.who.asked).toBeNull();
    expect(t.messages).toEqual(['Shared with everyone.']);
  });

  it('says that it isn’t known when no answer came, or the server had trouble, and why it was refused', async () => {
    const lost = make({ shareEdition: () => Promise.reject(offline()) });
    await lost.who.change(book, [one], 'share');
    await lost.who.yes();
    expect(lost.changes).toEqual(['b begins', 'ends', 'all is asked again']);
    expect(lost.messages).toEqual([NOT_KNOWN]);
    expect(lost.who.asked).toBeNull();

    const trouble = make({
      hideEdition: () => Promise.reject(new ApiError(500, 'internal', 'Something went wrong.')),
    });
    await trouble.who.change(book, [one], 'hide');
    expect(trouble.messages).toEqual([NOT_KNOWN]);

    const refused = make({
      hideEdition: () => Promise.reject(new ApiError(409, 'last_shared', 'The only one.')),
    });
    const lastShared = vi.fn();
    await refused.who.change(book, [one], 'hide', lastShared);
    expect(lastShared).toHaveBeenCalledOnce();
    expect(refused.messages).toEqual([]);
  });

  it('has one change at a time, so an earlier one never closes or replaces the question about another', async () => {
    for (const end of ['done', 'last shared'] as const) {
      const hiding = later<object>();
      const t = make({ hideEdition: () => hiding.promise });
      const first = t.who.change(book, [one], 'hide');
      await t.who.change(book, [other], 'share');
      expect(t.who.asked).toBeNull();
      expect(t.messages).toEqual([STILL_BUSY]);
      if (end === 'done') hiding.yes({ id: 'one', hidden: true });
      else hiding.no(new ApiError(409, 'last_shared', ''));
      await first;
      await t.who.change(book, [other], 'share');
      expect(t.who.asked).toMatchObject({ ones: [other], answers: [{ mark: 'mark of other' }] });
    }
  });

  it('is asked again when it changed meanwhile, and sends nothing with the old mark', async () => {
    let n = 0;
    const t = make({
      previewChange: async () => shows('one', `mark ${++n}`),
      shareEdition: vi
        .fn()
        .mockRejectedValueOnce(new ApiError(409, 'changed', ''))
        .mockResolvedValue({ id: 'one', shared: true }),
    });
    await t.who.change(book, [one], 'share');
    await t.who.yes();
    await vi.waitFor(() => expect(t.who.asked?.answers?.[0]?.mark).toBe('mark 2'));
    expect(t.who.asked?.problem).toMatch(/This changed/);
    await t.who.yes();
    expect(t.client.shareEdition).toHaveBeenLastCalledWith('one', true, 'mark 2');
  });

  it('does nothing with an answer to a question that was closed, or was about something else', async () => {
    const [a, b] = [later<object>(), later<object>()];
    const t = make({
      previewChange: (r: { input: { id: string } }) => (r.input.id === 'one' ? a : b).promise,
    });
    const first = t.who.change(book, [one], 'share');
    t.who.close();
    const second = t.who.change(book, [other], 'share');
    a.yes(shows('one'));
    await first;
    expect(t.who.asked).toMatchObject({ ones: [other] });
    expect(t.who.asked!.answers).toBeUndefined();
    await t.who.yes();
    expect(t.client.shareEdition).not.toHaveBeenCalled();
    b.yes(shows('other'));
    await second;
    expect(t.who.asked!.answers).toEqual([shows('other')]);
  });

  describe('several files at once', () => {
    const files = [one, other];
    const two = {
      ...book,
      editions: [
        { id: 'one', kind: 'ebook', format: 'epub', sizeBytes: 6000, files: [{ name: 'a.epub' }] },
        {
          id: 'other',
          kind: 'ebook',
          format: 'epub',
          sizeBytes: 6000,
          files: [{ name: 'b.epub' }],
        },
      ],
    } as unknown as BookDetail;
    /** A server where showing one file changes the marks of the others. */
    const server = () => {
      const shown: string[] = [];
      const titles: Record<string, string> = {};
      const fails: Record<string, Error> = {};
      /** (In another shared book.) */
      const moved = new Set<string>();
      const previewChange = async ({ input: { id } }: { input: { id: string } }) => {
        const lost = fails[`look at ${id}`];
        if (lost) throw lost;
        return {
          ask: true,
          mark: `${id} after ${shown.length}`,
          effects: {
            operation: 'setEditionHidden' as const,
            book: { id: moved.has(id) ? 'c' : 'b', title: 'Emma', authors: [] },
            edition: { id, title: titles[id] ?? id },
            hidden: false,
            already: false,
            seenBy: 'everyone' as const,
            undo: { how: 'opposite' as const },
          },
        };
      };
      const hideEdition = async (id: string, _hidden: boolean, mark?: string) => {
        if (fails[id]) throw fails[id];
        if (mark !== `${id} after ${shown.length}`) throw new ApiError(409, 'changed', '');
        shown.push(id);
        return { id };
      };
      return { shown, titles, fails, moved, ...make({ previewChange, hideEdition }) };
    };

    it('asks once, naming each, and shows them all', async () => {
      const t = server();
      await t.who.change(two, files, 'show');
      expect(askedWords(t.who.asked!)).toMatchObject({
        title: 'Show 2 files to everyone?',
        paragraphs: [
          'Everyone who sees “Emma” will be able to read, listen to and download:\nEPUB · 6 KB · a.epub\nEPUB · 6 KB · b.epub',
          expect.any(String),
          expect.any(String),
        ],
      });
      expect(t.shown).toEqual([]);
      await t.who.yes();
      expect(t.shown).toEqual(['one', 'other']);
      expect(t.changes).toEqual(['b begins', 'ends', 'all is asked again']);
      expect(t.messages).toEqual(['Everyone can see them now.']);
    });

    const SOME = 'Everyone can see 1 of the 2 files now.';

    it('stops at one that isn’t what was agreed to, or is refused, and asks about the rest', async () => {
      const t = server();
      await t.who.change(two, files, 'show');
      t.titles.other = 'Another one';
      await t.who.yes();
      await vi.waitFor(() => expect(t.who.asked?.answers).toHaveLength(1));
      expect(t.who.asked).toMatchObject({ ones: [other], problem: `${SOME} ${LOOK_AGAIN}` });
      expect(t.shown).toEqual(['one']);
      t.fails.other = new ApiError(400, 'bad_request', 'Not now.');
      await t.who.yes();
      expect(t.who.asked).toMatchObject({ ones: [other], problem: 'Not now.' });
      delete t.fails.other;
      await t.who.yes();
      expect(t.shown).toEqual(['one', 'other']);
      expect(t.messages).toEqual(['Everyone can see it now.']);
    });

    it('says what others see when the rest fails, and that it isn’t known only when it was sent', async () => {
      const lost = server();
      await lost.who.change(two, files, 'show');
      lost.fails['look at other'] = offline();
      await lost.who.yes();
      expect(lost.who.asked).toMatchObject({ ones: [other], answers: [{ mark: 'other after 0' }] });
      expect(lost.who.asked!.problem).toMatch(new RegExp(`^${SOME} Can’t reach the server`));

      const sent = server();
      await sent.who.change(two, files, 'show');
      sent.fails.other = offline();
      await sent.who.yes();
      expect(sent.who.asked).toBeNull();
      expect(sent.messages).toEqual([`${SOME} ${NOT_KNOWN}`]);
    });

    it.each(['changed', 'refused', 'done'] as const)(
      'asks nothing more once they are on another page: %s',
      async (end) => {
        const t = server();
        await t.who.change(two, files, 'show');
        if (end === 'changed') t.moved.add('other');
        if (end === 'refused') t.fails.other = new ApiError(400, 'bad_request', 'Not now.');
        const going = t.who.yes();
        t.who.close();
        expect(t.who.asked?.busy).toBe(true);
        t.who.leave();
        expect(t.who.asked).toBeNull();
        await going;
        await new Promise((r) => setTimeout(r));
        expect(t.who.asked).toBeNull();
        expect(t.messages).toEqual([
          {
            changed: `${SOME} ${LOOK_AGAIN}`,
            refused: `${SOME} Not now.`,
            done: 'Everyone can see them now.',
          }[end],
        ]);
      },
    );
  });
});
