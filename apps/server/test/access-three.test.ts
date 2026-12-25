/**
 * Three people with a full library each, private: the one who runs the server, and two others. Whatever one of
 * them asks or changes, it is as if the other two had nothing. (access.test.ts has someone without a library.)
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vite-plus/test';
import * as access from '../src/services/access.js';
import type { PersonCtx } from '../src/services/context.js';
import { runLibraryJob } from '../src/services/library-jobs.js';
import { samplesOf } from './access-samples.js';
import type { FullLibrary } from './full-library.js';
import { system, withAccess } from './people.js';
import {
  agentSays,
  answers,
  ask,
  asOther,
  asOwner,
  asThird,
  connectAs,
  ctx,
  everyRow,
  everything,
  expectNothingOf,
  forTheServer,
  hearing,
  library,
  NAMES,
  other,
  reset,
  resetWithThree,
  routes,
  sampleOf,
  sendEpub,
  startWorld,
  stopWorld,
  tokenOf,
  tools,
  useAgreed,
  WHOSE,
  world,
} from './access-world.js';
import { idIn } from './id-in.js';

beforeAll(() => startWorld('three'));
afterAll(stopWorld);
beforeEach(resetWithThree);

// ---------------------------------------------------------------------------- one another's things

describe.each(NAMES)('%s, asking for what the others have', (name) => {
  it('gets nothing of it from any route, and changes nothing', async () => {
    const { p, others, marks } = world(name);
    const before = await everything(p.id);
    for (const { p: whose, l } of others)
      for (const r of routes.filter((r) => !(name === 'owner' && forTheServer(r.needs)))) {
        const s = sampleOf(r, l, await tokenOf(whose));
        const { session } = r.key === 'POST /auth/logout' ? await withAccess(ctx, p.id) : p;
        const all = r.method === 'GET' ? null : await everyRow();
        const a = await ask(r, s, { bearer: session });
        // (Undoing the last review is about one's own, and they have one.)
        const own = r.key === 'POST /review/undo';
        if (own) expect([200, 404]).toContain(a.status);
        else expect(answers(s.other), `${r.key}: ${a.status} ${a.text}`).toContain(a.status);
        expectNothingOf(before, a.text, r.key, { marks, me: p.id });
        for (const path of s.also ?? []) {
          const more = await ask(r, { ...s, path }, { bearer: session });
          expect(more.status, path).toBe(200);
          expectNothingOf(before, more.text, path, { marks, me: p.id });
        }
        if (!all) continue;
        expect(await everything(p.id), r.key).toEqual(before);
        // What is refused leaves their own things as they were too: every check comes before any write.
        if (a.status >= 400) expect(await everyRow(), r.key).toEqual(all);
      }
  });

  it('gets nothing of it through an agent, and changes nothing', async () => {
    const { p, others, marks } = world(name);
    const every = (await tools()).filter((t) => !(name === 'owner' && forTheServer(t.needs)));
    const client = await connectAs(p.writeToken);
    const before = await everything(p.id);
    for (const { l } of others)
      for (const { name: tool, needs } of every) {
        for (const s of samplesOf(tool, l)) {
          if (name === 'owner' && s.server) continue;
          const all = needs.token === 'write' ? await everyRow() : null;
          const a = await useAgreed(client, tool, s.args);
          expect(a.isError, `${s.what}: ${a.text}`).toBe(s.other === 'error');
          expect(a.text, s.what).not.toContain('Something went wrong');
          expectNothingOf(before, a.text, s.what, { marks, me: p.id });
          if (!all) continue;
          expect(await everything(p.id), s.what).toEqual(before);
          if (a.isError) expect(await everyRow(), s.what).toEqual(all);
        }
      }
  });
});

// ---------------------------------------------------------------------------- their id in one's own request

/**
 * Requests about something of one's own (`l`), with one id in them of someone else's: `x` is that person's
 * library. The same request with an id of one's own there works, so it's the id that is refused.
 */
describe('someone else’s id inside a request about one’s own things', () => {
  const provenance = { madeBy: 'owner' };
  const note = { kind: 'summary', title: 'Mine', format: 'markdown', provenance };
  const spans = [{ href: 'c1.xhtml', para: 0, startMs: 0, endMs: 900 }];
  type Body = (l: FullLibrary, x: FullLibrary) => [method: string, url: string, body: unknown];
  const ROUTES_WITH_IDS: Record<string, Body> = {
    'a book to merge': (l, x) => ['POST', `/books/${l.book}/merge`, { bookIds: [x.other] }],
    'one of several books to merge': (l, x) => [
      'POST',
      `/books/${l.book}/merge`,
      { bookIds: [l.other, x.other] },
    ],
    'a book for a shelf': (l, x) => ['POST', `/shelves/${l.shelf}/books`, { bookId: x.other }],
    'the ebook of a read-along': (l, x) => [
      'PUT',
      `/editions/${l.audiobook}/alignment`,
      { ebookEditionId: x.ebook, granularity: 'paragraph', coverage: 1, spans, provenance },
    ],
    'the file of an edition': (l, x) => [
      'POST',
      `/books/${l.book}/editions`,
      { files: [{ upload: x.audio }] },
    ],
    'the edition another was made from': (l, x) => [
      'POST',
      `/books/${l.book}/editions`,
      { files: [{ upload: l.audio }], sourceEditionId: x.ebook },
    ],
    'the audio of a chapter': (l, x) => [
      'POST',
      `/editions/${l.audiobook}/segments`,
      { segments: [{ upload: x.audio }] },
    ],
    'the file of a note': (l, x) => [
      'POST',
      `/books/${l.book}/derived`,
      { ...note, upload: x.text },
    ],
    'the file of a note’s next version': (l, x) => [
      'POST',
      `/derived/${l.notes}/versions`,
      { format: 'markdown', provenance, upload: x.text },
    ],
    'what a note was made from': (l, x) => [
      'POST',
      `/books/${l.book}/derived`,
      { ...note, body: 'Mine', sources: [x.ebook] },
    ],
    'the edition a note is about': (l, x) => [
      'POST',
      `/books/${l.book}/derived`,
      { ...note, body: 'Mine', scope: { editionId: x.ebook } },
    ],
  };

  it.each(Object.entries(ROUTES_WITH_IDS))('%s', async (_what, make) => {
    const { p, l, marks } = world('other');
    const [method, url, body] = make(l, library);
    const [before, all] = [await everything(p.id), await everyRow()];
    const e = await asOther(method, url, body).then(
      () => null,
      (e: Error) => e.message,
    );
    expect(e).toMatch(/^4(00|04) /);
    expectNothingOf(before, e!, url, { marks, me: p.id, sent: JSON.stringify(body) });
    expect(await everyRow()).toEqual(all);
    await asOther(...make(l, l));
  });

  const TOOLS_WITH_IDS: [
    tool: string,
    args: (l: FullLibrary, x: FullLibrary) => Record<string, unknown>,
  ][] = Object.entries({
    move_files: (l, x) => ({ book_id: l.book, from_book_ids: [x.other], as: 'companion' }),
    add_to_shelf: (l, x) => ({ shelf_id: l.shelf, book_ids: [l.other, x.other] }),
    move_to_trash: (l, x) => ({ book_ids: [l.other, x.other] }),
    'move_to_trash back': (l, x) => ({ book_ids: [l.trashed, x.trashed], restore: true }),
    delete_for_good: (l, x) => ({ what: 'books', book_ids: [l.trashed, x.trashed] }),
    set_sharing: (l, x) => ({
      book_ids: [l.other, x.other],
      shared: true,
    }),
    add_book: (_l, x) => ({ files: [{ upload_id: x.audio }], origin: 'user_file' }),
    // (Opening a book without a deck makes it an empty one, refused or not; this one has a deck.)
    'add_book edition': (l, x) => ({
      origin: 'made',
      book_id: l.book,
      files: [{ upload_id: x.audio }],
    }),
    add_chapter_audio: (l, x) => ({ edition_id: l.audiobook, chapters: [{ upload_id: x.audio }] }),
    'add_transcript_or_read_along read-along': (l, x) => ({
      kind: 'read_along',
      audiobook_edition_id: l.audiobook,
      ebook_edition_id: x.ebook,
      upload_id: l.spans,
    }),
    'add_transcript_or_read_along transcript': (l, x) => ({
      kind: 'transcript',
      audiobook_edition_id: l.audiobook,
      upload_id: x.lines,
    }),
    save_notes: (l, x) => ({
      book_id: l.book,
      kind: 'summary',
      title: 'Mine',
      markdown: 'Mine',
      edition_id: x.ebook,
    }),
    read_text: (l, x) => ({ book_id: l.book, edition_id: x.audiobook }),
    search_library: (_l, x) => ({ query: 'road', book_id: x.book }),
  } satisfies Record<string, (l: FullLibrary, x: FullLibrary) => Record<string, unknown>>);

  it.each(TOOLS_WITH_IDS)('by an agent: %s', async (what, make) => {
    const tool = what.split(' ')[0]!;
    const { p, l, marks } = world('other');
    const client = await connectAs(p.writeToken);
    const [before, all] = [await everything(p.id), await everyRow()];
    const a = await useAgreed(client, tool, make(l, library));
    if (tool !== 'search_library') expect(a.isError, a.text).toBe(true);
    expect(a.text).not.toContain('Something went wrong');
    expectNothingOf(before, a.text, tool, { marks, me: p.id });
    expect(await everyRow()).toEqual(all);
    const own = await useAgreed(client, tool, make(l, l));
    expect(own.isError, own.text).toBe(false);
  });

  it('a filter finds nothing by it', async () => {
    const { l } = world('other');
    const x = library;
    const count = async (url: string) => {
      const a = await asOther('GET', url);
      return a.total ?? a.passages?.length ?? a.items?.length ?? a.remaining;
    };
    for (const make of [
      (o: FullLibrary) => `/books?shelf=${o.shelf}`,
      (o: FullLibrary) => `/books?author=${o.author}`,
      (o: FullLibrary) => `/search?q=road&bookId=${o.book}`,
      (o: FullLibrary) => `/review/next?deckId=${o.deck}`,
    ]) {
      expect(await count(make(x)), make(x)).toBe(0);
      expect(await count(make(l)), make(l)).toBeGreaterThan(0);
    }
  });
});

// ---------------------------------------------------------------------------- the rules by themselves

/**
 * Most queries ask two rules, one behind the other: a card of a book in the library, say. These ask one at a
 * time, with every book and edition shared, so that nothing else could be what keeps someone's things apart.
 */
describe('each rule by itself, when every book is shared', () => {
  const { ownBook, ownDeck, ownCard, ownPlace, ownShelf, ownReview, ownSchedule } = access;
  const { ownSetting, ownChoice, ownNeedsLook, ownJob } = access;
  const RULES: [string, (c: PersonCtx, row: string) => access.Condition, string][] = [
    ['books', ownBook, 'ownBook'],
    ['cards', ownCard, 'ownCard'],
    ['decks', ownDeck, 'ownDeck'],
    ['card_states', ownSchedule, 'ownSchedule'],
    ['card_reviews', ownReview, 'ownReview'],
    ['progress', ownPlace, 'ownPlace'],
    ['shelves', ownShelf, 'ownShelf'],
    ['user_settings', ownSetting, 'ownSetting'],
    ['user_books', ownChoice, 'ownChoice'],
    ['needs_look', ownNeedsLook, 'ownNeedsLook'],
    ['jobs', ownJob, 'ownJob'],
  ];

  beforeEach(async () => {
    for (const n of NAMES) {
      const { p, l } = world(n);
      await ctx.sql`insert into user_books (user_id, book_id, preferred_ebook_id)
        values (${p.id}::uuid, ${l.book}::uuid, ${l.ebook}::uuid)`;
    }
    await ctx.sql`update books set shared_at = now()`;
  });

  it.each(RULES)('$2, of $0', async (table, rule) => {
    for (const n of NAMES) {
      const { p } = world(n);
      const found = await ctx.sql<{ row: string }[]>`
        select t::text as row from ${ctx.sql(table)} t where ${rule(p.ctx, 't')} order by 1`;
      // (What the server does for nobody shows for whoever runs it.)
      const mine = `((${WHOSE[table]}) = $1::uuid ${n === 'owner' ? `or (${WHOSE[table]}) is null` : ''})`;
      const expected = await ctx.sql.unsafe<{ row: string }[]>(
        `select t::text as row from ${table} t where ${mine} order by 1`,
        [p.id],
      );
      expect(expected.length, n).toBeGreaterThan(0);
      expect([...found], n).toEqual([...expected]);
    }
  });

  it('studying is as it was before the others shared their books', async () => {
    const urls = ['/decks', '/study/summary', '/study/stats', '/review/next?limit=50'];
    const { p, l } = world('other');
    const study = async () => {
      const out = await Promise.all(urls.map((u) => asOther('GET', u)));
      return [...out, await agentSays(p, 'library_overview', { show: 'decks' })];
    };
    const shared = await study();
    expect((await asOther('GET', '/books')).total).toBe(6);
    await ctx.sql`update books set shared_at = null where owner_id <> ${p.id}::uuid`;
    expect((await asOther('GET', '/books')).total).toBe(2);
    expect(await study()).toEqual(shared);
    expect(JSON.stringify(shared)).toContain(l.card);
  });
});

// ---------------------------------------------------------------------------- what the worker does

describe('a job someone started', () => {
  it('adds to their own library', async () => {
    const { p, l } = world('third');
    const before = await everything(p.id);
    const work = {
      op: 'add_book',
      req: { files: [l.audio], provenance: { madeBy: 'owner' }, label: 'Theirs' },
    };
    const [job] = await ctx.sql<{ id: string }[]>`
      insert into jobs (kind, status, label, payload, user_id) values ('import', 'queued', 'Adding theirs',
        ${ctx.sql.json({ work } as never)}, ${p.id}::uuid) returning id`;
    const heard = await hearing('third', (during) =>
      during(() => runLibraryJob(system(ctx), job!.id)),
    );
    const [done] = await ctx.sql`select status, error from jobs where id = ${job!.id}::uuid`;
    expect(done).toEqual({ status: 'done', error: null });
    expect(await everything(p.id)).toEqual(before);
    expect((await asThird('GET', '/books')).total).toBe(3);
    expect((await asOwner('GET', '/books')).total).toBe(2);
    expect(heard.third.length).toBeGreaterThan(0);
    expect([...heard.owner, ...heard.other]).toEqual([]);
  });
});

// ---------------------------------------------------------------------------- starting from nothing

/** The other person's agent adds a book for them. */
async function theirBook(title = 'Mine'): Promise<string> {
  const text = await agentSays(other, 'add_book', {
    files: [{ upload_id: await sendEpub(asOther, title) }],
    origin: 'user_file',
  });
  return idIn(ctx.sql, 'book', text);
}

describe('everyone has a library of their own', () => {
  beforeEach(reset);

  /** Whatever they do, nothing of the owner's changes, and the owner doesn't see it. */
  async function apart(work: () => Promise<void>, urls: string[]) {
    const before = await everything();
    const seen = async () => Promise.all(urls.map((u) => asOwner('GET', u)));
    const saw = await seen();
    await work();
    expect(await everything()).toEqual(before);
    expect(await seen()).toEqual(saw);
  }

  it('has shelves', () =>
    apart(async () => {
      const s = await asOther('POST', '/shelves', { name: 'Mine' });
      await asOther('PATCH', `/shelves/${s.id}`, { name: 'Still mine' });
      await agentSays(other, 'add_to_shelf', { new_shelf: 'My agent’s' });
      const { items } = await asOther('GET', '/shelves');
      expect(items.map((i: any) => i.name)).toEqual(['My agent’s', 'Still mine']);
    }, ['/shelves']));

  it('has settings', () =>
    apart(async () => {
      await asOther('PATCH', '/settings', { newCardsPerDay: 30 });
      expect(await asOther('GET', '/settings')).toEqual({ newCardsPerDay: 30, theme: 'system' });
    }, ['/settings']));

  it('has books, which not even whoever runs the server sees', () =>
    apart(async () => {
      const book = await theirBook();
      expect((await asOther('GET', `/books/${book}`)).title).toBe('Mine');
      expect((await asOther('GET', '/library/home')).total).toBe(1);
      await expect(asOwner('GET', `/books/${book}`)).rejects.toThrow('404');
    }, [
      '/books',
      '/library/letters',
      '/library/home',
      '/authors',
      '/series',
      '/search?q=mine&passageBooksOffset=0',
      '/jobs',
    ]));

  it('reads, chooses what opens, makes cards and notes', () =>
    apart(async () => {
      const book = await theirBook();
      const [e] = (await asOther('GET', `/books/${book}`)).editions;
      await asOther('PUT', `/progress/${e.id}`, {
        locator: { editionId: e.id, fraction: 0.5 },
        fraction: 0.5,
        label: 'Half',
        clientUpdatedAt: new Date().toISOString(),
      });
      await asOther('PATCH', `/editions/${e.id}`, { preferred: true });
      const card = await asOther('POST', '/cards', { bookId: book, question: 'Q', answer: 'A' });
      await asOther('POST', `/review/${card.id}`, { rating: 'good', durationMs: 900 });
      await asOther('POST', `/books/${book}/derived`, {
        kind: 'summary',
        title: 'Mine',
        format: 'markdown',
        body: 'Mine',
        provenance: { madeBy: 'owner' },
      });
      const b = await asOther('GET', `/books/${book}`);
      expect(b).toMatchObject({ reading: { fraction: 0.5 }, deck: { total: 1 } });
      expect(b.derived).toHaveLength(1);
      expect(b.editions[0].preferred).toBe(true);
      expect((await asOther('GET', '/study/stats')).reviewsToday).toBe(1);
    }, ['/library/home', '/decks', '/study/stats', '/study/summary', '/review/next']));

  it('puts a book in the trash and takes it out again', () =>
    apart(async () => {
      const book = await theirBook();
      await asOther('DELETE', `/books/${book}`);
      expect((await asOther('GET', '/trash')).items).toHaveLength(1);
      await asOther('POST', `/trash/${book}/restore`);
      await asOther('DELETE', `/books/${book}`);
      await asOther('DELETE', '/trash');
      expect((await asOther('GET', '/library/home')).total).toBe(0);
    }, ['/trash', '/library/home']));
});
