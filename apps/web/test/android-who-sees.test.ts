import {
  ApiError,
  editionSeenBy,
  isUnsure,
  type AudienceNow,
  type BookDetail,
  type BookSummary,
  type OneShared,
} from '@carrel/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import { inLists } from '../../mobile/src/lib/in-lists';
import {
  createWhoSees,
  NOT_KNOWN,
  STILL_BUSY,
  type WhoSeesOptions,
} from '../../mobile/src/lib/who-sees';
import { openPhone, type Phone } from '../../mobile/src/offline/phone';
import { folderDisk } from './folder-disk';
import { makeServer, offline } from './phone-server';

/** Whoever reads "Only you" has to be able to rely on it, also when the connection goes right after a change. */

const FILE: OneShared = { type: 'file', id: 'moby-2' };
const soon = () => vi.advanceTimersByTimeAsync(1);

describe('who sees a file, in what the phone keeps', () => {
  let disk: ReturnType<typeof folderDisk>;
  let server: ReturnType<typeof makeServer>;
  let phone: Phone;

  /** One's own shared book, with a second file that others see or not. */
  const book = (hidden: boolean) => {
    const it = server.ebook('moby', 'PK Call me Ishmael.', { shared: true }, 'epub');
    const [first] = it.editions;
    const second = { ...first!, id: 'moby-2', files: [], ...(hidden ? { hidden: true } : {}) };
    const next = { ...it, editions: [first!, second], ...(hidden ? { onlyYou: 1 } : {}) };
    if (!hidden) delete (next as Partial<BookDetail>).onlyYou;
    server.books.set('moby', next);
    return next;
  };
  const start = async (connected = true) => {
    phone?.close();
    disk.restart();
    phone = openPhone({ disk, userId: 'ishmael' });
    if (connected) connect();
    await soon();
  };
  const client = {
    book: (id: string) => server.remote.book(id),
    progress: async () => null,
    putProgress: () => Promise.reject(offline()),
    libraryCatalog: (tag?: string) => server.libraryCatalog(tag),
  };
  const connect = () => phone.connect({ client, url: 'https://here', remote: server.remote });
  /** What the page says without a connection, and what the lists count. */
  const said = () => {
    const here = phone.downloads.book('moby')!;
    const file = here.editions.find((e) => e.id === 'moby-2')!;
    return {
      who: isUnsure(file) ? 'unsure' : editionSeenBy(here, file).who,
      onlyYou: phone.catalog.book('moby')?.onlyYou,
    };
  };

  beforeEach(async () => {
    vi.useFakeTimers({ now: Date.parse('2026-12-24T10:00:00Z') });
    disk = folderDisk();
    server = makeServer(() => disk);
    const it = book(true);
    await start();
    phone.downloads.download(it, 'moby-e');
    await soon();
    expect(phone.downloads.state('moby-e')?.ready).toBe(true);
    expect(said()).toEqual({ who: 'you', onlyYou: 1 });
  });
  afterEach(() => {
    phone.close();
    disk.end();
    vi.useRealTimers();
  });

  it('is what the server answered to a change, also when the connection goes right after it', async () => {
    const before = server.books.get('moby')!;
    book(false);
    server.down = offline;
    phone.setAudience(before, FILE, {});
    phone.catalog.refreshNow();
    await soon();
    expect(said()).toEqual({ who: 'everyone', onlyYou: undefined });
    await start(false);
    expect(said()).toEqual({ who: 'everyone', onlyYou: undefined });
  });

  it('isn’t known when no answer came, until the server says it', async () => {
    const before = server.books.get('moby')!;
    server.down = offline;
    phone.setAudience(before, FILE, 'unsure');
    await soon();
    expect(said()).toEqual({ who: 'unsure', onlyYou: undefined });
    // (Also when the app was ended before there was one.)
    await start(false);
    expect(said()).toEqual({ who: 'unsure', onlyYou: undefined });

    // It hadn't arrived there: nothing is new, and the server says so once more.
    server.down = null;
    connect();
    await vi.advanceTimersByTimeAsync(11 * 60_000);
    expect(said()).toEqual({ who: 'you', onlyYou: 1 });
  });

  it('is as it was when the server refused it', async () => {
    const before = server.books.get('moby')!;
    server.down = offline;
    phone.setAudience(before, FILE, 'unsure');
    phone.setAudience(before, FILE, 'asBefore');
    expect(said()).toEqual({ who: 'you', onlyYou: 1 });
  });

  it('isn’t taken from an answer that was asked for before the change', async () => {
    const before = server.books.get('moby')!;
    // All are on their way, and will say how it was: for the page, for the downloads and for the lists.
    let go!: () => void;
    const wait = new Promise<void>((r) => (go = r));
    const [oldBook, oldCatalog] = [structuredClone(before), await server.libraryCatalog()];
    const old = async () => (await wait, oldBook);
    vi.spyOn(server.remote, 'book').mockImplementationOnce(old).mockImplementationOnce(old);
    vi.spyOn(server, 'libraryCatalog').mockImplementationOnce(async () => (await wait, oldCatalog));
    const page = phone.book(client, 'moby').then(
      () => 'an answer',
      () => 'none',
    );
    const check = phone.downloads.check('moby');
    phone.catalog.refreshNow();
    await soon();
    book(false);
    phone.setAudience(before, FILE, {});
    server.down = offline;
    go();
    await soon();
    expect(await page).toBe('none');
    expect(await check).toBe(false);
    expect(said()).toEqual({ who: 'everyone', onlyYou: undefined });

    server.down = null;
    phone.wake();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(said()).toEqual({ who: 'everyone', onlyYou: undefined });
  });
});

it('changes one book in a list, whatever the list looks like, and nothing else', () => {
  const moby = { id: 'moby', hasEbook: true, onlyYou: 1 } as BookSummary;
  const emma = { id: 'emma', hasEbook: true } as BookSummary;
  const put = (b: BookSummary) => ({ ...b, onlyYou: 2 });
  const page = { items: [emma, moby], total: 2 };
  const next = inLists({ pages: [page] }, 'moby', put);
  expect(next.pages[0]!.items).toEqual([emma, { ...moby, onlyYou: 2 }]);
  expect(next.pages[0]!.items[0]).toBe(emma);
  expect(inLists(page, 'other', put)).toBe(page);
  expect(inLists(undefined, 'moby', put)).toBe(undefined);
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
    const audience: [string, AudienceNow, string?][] = [];
    const messages: string[] = [];
    const lastShared: string[] = [];
    const all = {
      serverLevel: () => 28,
      previewChange: vi.fn(async (r: { input: { id: string } }) => shows(r.input.id)),
      shareEdition: vi.fn(async () => ({ shared: true })),
      hideEdition: vi.fn(async () => ({ hidden: true })),
      ...client,
    };
    const who = createWhoSees(() => ({
      client: all as unknown as WhoSeesOptions['client'],
      onAudience: (_b, { id }, now, sent) => void audience.push(sent ? [id, now, sent] : [id, now]),
      onLastShared: (note) => void lastShared.push(note),
      say: (m) => void messages.push(m),
      onSettled: () => {},
    }));
    return { who, client: all, audience, messages, lastShared };
  };

  it('asks first, sends the mark of what was agreed to, and says who sees it from the answer', async () => {
    const t = make({});
    await t.who.change(book, one, 'share');
    expect(t.who.asked).toMatchObject({ one, what: 'share', answer: { mark: 'mark of one' } });
    expect(t.audience).toEqual([]);
    await t.who.yes();
    expect(t.client.shareEdition).toHaveBeenCalledWith('one', true, 'mark of one');
    expect(t.audience).toEqual([
      ['one', 'unsure', 'sent'],
      ['one', { shared: true }],
    ]);
    expect(t.who.asked).toBeNull();
    expect(t.messages).toEqual(['Everyone here sees it now.']);
  });

  it('says that it isn’t known when no answer came, and that nothing changed when it was refused', async () => {
    const lost = make({ shareEdition: () => Promise.reject(offline()) });
    await lost.who.change(book, one, 'share');
    await lost.who.yes();
    expect(lost.audience.at(-1)).toEqual(['one', 'unsure']);
    expect(lost.messages).toEqual([NOT_KNOWN]);
    expect(lost.who.asked).toBeNull();

    const refused = make({
      hideEdition: () => Promise.reject(new ApiError(409, 'last_shared', 'The only one.')),
    });
    await refused.who.change(book, one, 'hide');
    expect(refused.audience.at(-1)).toEqual(['one', 'asBefore']);
    expect(refused.lastShared).toHaveLength(1);
    expect(refused.messages).toEqual([]);
  });

  it('has one change at a time, so an earlier one never closes or replaces the question about another', async () => {
    for (const end of ['done', 'last shared'] as const) {
      const hiding = later<object>();
      const t = make({ hideEdition: () => hiding.promise });
      const first = t.who.change(book, one, 'hide');
      await t.who.change(book, other, 'share');
      expect(t.who.asked).toBeNull();
      expect(t.messages).toEqual([STILL_BUSY]);
      if (end === 'done') hiding.yes({ hidden: true });
      else hiding.no(new ApiError(409, 'last_shared', ''));
      await first;
      await t.who.change(book, other, 'share');
      expect(t.who.asked).toMatchObject({ one: other, answer: { mark: 'mark of other' } });
    }
  });

  it('is asked again when it changed meanwhile, and sends nothing with the old mark', async () => {
    let n = 0;
    const t = make({
      previewChange: async () => shows('one', `mark ${++n}`),
      shareEdition: vi
        .fn()
        .mockRejectedValueOnce(new ApiError(409, 'changed', ''))
        .mockResolvedValue({ shared: true }),
    });
    await t.who.change(book, one, 'share');
    await t.who.yes();
    await vi.waitFor(() => expect(t.who.asked?.answer?.mark).toBe('mark 2'));
    expect(t.who.asked?.problem).toMatch(/It changed/);
    expect(t.audience.at(-1)).toEqual(['one', 'asBefore']);
    await t.who.yes();
    expect(t.client.shareEdition).toHaveBeenLastCalledWith('one', true, 'mark 2');
  });

  it('does nothing with an answer to a question that was closed, or was about something else', async () => {
    const [a, b] = [later<object>(), later<object>()];
    const t = make({
      previewChange: (r: { input: { id: string } }) => (r.input.id === 'one' ? a : b).promise,
    });
    const first = t.who.change(book, one, 'share');
    t.who.close();
    const second = t.who.change(book, other, 'share');
    a.yes(shows('one'));
    await first;
    expect(t.who.asked).toMatchObject({ one: other });
    expect(t.who.asked!.answer).toBeUndefined();
    await t.who.yes();
    expect(t.client.shareEdition).not.toHaveBeenCalled();
    b.yes(shows('other'));
    await second;
    expect(t.who.asked!.answer).toEqual(shows('other'));
  });
});
