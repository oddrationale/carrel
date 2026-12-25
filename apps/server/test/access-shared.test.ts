/**
 * A book that everyone sees, read by two people. What each of them keeps for themselves stays theirs: where
 * they are, which edition opens. (These say so in the database; sharing.test.ts does it by the API.
 * access-study.test.ts has cards and notes, and access.test.ts the narration someone adds to such a book.)
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vite-plus/test';
import { furthestInBook } from '../src/services/books.js';
import {
  agentSays,
  asOther,
  asOwner,
  asThird,
  ctx,
  everyRow,
  everything,
  ids,
  library,
  other,
  owner,
  reset,
  startWorld,
  stopWorld,
} from './access-world.js';
import { addNarration } from './full-library.js';

beforeAll(() => startWorld('shared'));
afterAll(stopWorld);
beforeEach(async () => {
  await reset();
  await ctx.sql`update books set shared_at = now() where id in (${library.book}::uuid, ${library.other}::uuid)`;
});

const place = (editionId: string, fraction: number, audioMs?: number) => ({
  locator: { editionId, fraction, ...(audioMs !== undefined ? { audioMs } : {}) },
  fraction,
  label: 'Theirs',
  clientUpdatedAt: new Date().toISOString(),
});

/** All that says where someone is in the two books, and which editions open for them. */
async function asSeenBy(as: typeof asOwner) {
  const urls = [
    `/books/${library.book}`,
    `/books/${library.other}`,
    '/library/home',
    '/books',
    '/books?sort=opened',
    `/editions/${library.ebook}`,
    `/editions/${library.extra}`,
    `/editions/${library.audiobook}`,
    `/progress/${library.ebook}`,
    `/progress/${library.audiobook}`,
  ];
  return Object.fromEntries(
    await Promise.all(urls.map(async (u) => [u, await as('GET', u)] as const)),
  );
}

describe('a shared book that someone else reads', () => {
  it('returns search books only to people who can see them', async () => {
    await ctx.sql`
      insert into books (owner_id, shared_at, title, sort_title, norm_title, folder, cover_color)
      select owner_id, shared_at, title, title, lower(title), 'Test/' || title, '#333'
      from (values
        (${ids.owner}::uuid, null::timestamptz, 'Tidepool by owner'),
        (${ids.other}::uuid, null::timestamptz, 'Tidepool by member'),
        (${ids.other}::uuid, now(), 'Tidepool shared')
      ) b(owner_id, shared_at, title)`;
    for (const [as, title] of [
      [asOwner, 'Tidepool by owner'],
      [asOther, 'Tidepool by member'],
    ] as const) {
      const seen = await as('GET', '/library/search-books?q=tidepool');
      expect(seen.total).toBe(2);
      expect(seen.items.map((book: { title: string }) => book.title)).toEqual([
        title,
        'Tidepool shared',
      ]);
      expect(await as('GET', '/library/home')).toMatchObject({ hasOtherPeople: true });
    }
  });

  it('indexes only the filtered books each person can see', async () => {
    await ctx.sql`
      insert into books (owner_id, shared_at, title, sort_title, norm_title, folder, cover_color)
      select owner_id, shared_at, title, title, lower(title), 'Test/' || title, '#333'
      from (values
        (${ids.owner}::uuid, null::timestamptz, 'Q Letter scope'),
        (${ids.other}::uuid, null::timestamptz, 'X Letter scope'),
        (${ids.other}::uuid, now(), 'Z Letter scope')
      ) b(owner_id, shared_at, title)`;
    for (const [as, own, seesOthers] of [
      [asOwner, ['Q'], true],
      [asOther, ['X', 'Z'], false],
    ] as const) {
      const letters = async (sort: string, extra = '') =>
        as('GET', `/library/letters?q=Letter%20scope&sort=${sort}${extra}`);
      const entries = (letters: readonly string[]) =>
        letters.map((letter, offset) => ({ letter, offset, count: 1 }));
      expect(await letters('title')).toEqual({
        total: 2,
        hasSharedBy: seesOthers,
        letters: entries([own[0], 'Z']),
      });
      expect(await letters('title', '&whose=mine')).toEqual({
        total: own.length,
        hasSharedBy: false,
        letters: entries(own),
      });
      expect(await letters('author', `&whose=shared&sharedBy=${ids.other}`)).toEqual({
        total: 1,
        hasSharedBy: seesOthers,
        letters: entries(['#']),
      });
      expect(await letters('opened', '&whose=shared')).toEqual({
        total: 1,
        hasSharedBy: seesOthers,
        letters: [],
      });
    }
  });

  it('shows them nothing of where its owner is, or of which edition the owner opens', async () => {
    await asOwner('PATCH', `/editions/${library.extra}`, { preferred: true });
    const theirs = await asSeenBy(asOwner);
    expect(theirs[`/books/${library.book}`]).toMatchObject({
      progress: { fraction: 0.4 },
      listening: { fraction: 0.4 },
      furthest: 0.4,
      preferred: { ebook: library.extra },
    });
    expect(theirs[`/editions/${library.ebook}`].progress).toMatchObject({ fraction: 0.4 });
    expect(theirs['/library/home'].continue.map((b: any) => b.id)).toEqual([library.book]);

    const seen = await asSeenBy(asOther);
    const book = seen[`/books/${library.book}`];
    expect(book.progress).toBeUndefined();
    expect(book.reading).toBeUndefined();
    expect(book.listening).toBeUndefined();
    expect(book.jump).toBeUndefined();
    expect(book.furthest).toBe(0);
    expect(book.editions).toHaveLength(3);
    for (const e of book.editions) {
      expect(e.progress, e.id).toBeUndefined();
      expect(e.preferred, e.id).toBeFalsy();
    }
    // Carrel's choice, not the owner's.
    expect(book.preferred).toEqual({ ebook: library.ebook, audiobook: library.audiobook });
    expect(seen['/library/home'].continue).toEqual([]);
    for (const list of ['/library/home', '/books', '/books?sort=opened']) {
      const items = seen[list].items ?? seen[list].recentlyAdded;
      expect(items).toHaveLength(2);
      for (const b of items) expect(b.progress, list).toBeUndefined();
    }
    // By when they opened them themselves: neither, so the newest first.
    expect(seen['/books?sort=opened'].items.map((b: any) => b.id)).toEqual([
      library.other,
      library.book,
    ]);
    expect(theirs['/books?sort=opened'].items.map((b: any) => b.id)).toEqual([
      library.book,
      library.other,
    ]);
    for (const e of [library.ebook, library.extra, library.audiobook]) {
      expect(seen[`/editions/${e}`].progress, e).toBeUndefined();
      expect(seen[`/editions/${e}`].preferred, e).toBeFalsy();
    }
    expect(seen[`/progress/${library.ebook}`]).toBeNull();
    expect(seen[`/progress/${library.audiobook}`]).toBeNull();
    expect(await furthestInBook(other.ctx, library.book)).toBe(0);
    expect(await furthestInBook(owner.ctx, library.book)).toBe(0.4);
  });

  it('keeps their own place and choice, and leaves the owner’s as they were', async () => {
    await asOwner('PATCH', `/editions/${library.extra}`, { preferred: true });
    const theirs = await asSeenBy(asOwner);
    const before = await everything(ids.other);

    await asOther('PUT', `/progress/${library.ebook}`, place(library.ebook, 0.9));
    await asOther('PUT', `/progress/${library.audiobook}`, place(library.audiobook, 0.8, 48_000));
    await asOther('PATCH', `/editions/${library.ebook}`, { preferred: true });
    const seen = await asSeenBy(asOther);
    expect(seen[`/books/${library.book}`]).toMatchObject({
      progress: { fraction: 0.8 },
      reading: { fraction: 0.9, label: 'Theirs' },
      listening: { fraction: 0.8 },
      furthest: 0.9,
      preferred: { ebook: library.ebook, audiobook: library.audiobook },
    });
    expect(seen['/library/home'].continue.map((b: any) => b.id)).toEqual([library.book]);
    expect(seen['/books?sort=opened'].items.map((b: any) => b.id)).toEqual([
      library.book,
      library.other,
    ]);
    expect(
      seen[`/books/${library.book}`].editions.filter((e: any) => e.preferred).map((e: any) => e.id),
    ).toEqual([library.ebook]);
    expect(await furthestInBook(owner.ctx, library.book)).toBe(0.4);
    expect(await asSeenBy(asOwner)).toEqual(theirs);
    expect(await everything(ids.other)).toEqual(before);

    // Letting Carrel choose again is about their own choice: the owner's of that edition stays.
    await asOther('PATCH', `/editions/${library.extra}`, { preferred: false });
    await asOther('PATCH', `/editions/${library.ebook}`, { preferred: false });
    expect(await asSeenBy(asOwner)).toEqual(theirs);
    expect(await everything(ids.other)).toEqual(before);
    const again = await asOther('GET', `/books/${library.book}`);
    expect(again.editions.filter((e: any) => e.preferred)).toEqual([]);
    // (And the other way round.)
    await asOther('PATCH', `/editions/${library.ebook}`, { preferred: true });
    const mine = await asSeenBy(asOther);
    await asOwner('PATCH', `/editions/${library.ebook}`, { preferred: false });
    await asOwner('PATCH', `/editions/${library.extra}`, { preferred: false });
    await asOwner('PUT', `/progress/${library.ebook}`, place(library.ebook, 0.1));
    expect(await asSeenBy(asOther)).toEqual(mine);
  });

  it('moves each reader’s own place when its owner adds chapter audio', async () => {
    await asOther('PUT', `/progress/${library.audiobook}`, place(library.audiobook, 0.8, 48_000));
    await asOwner('POST', `/editions/${library.audiobook}/segments`, {
      segments: [{ upload: library.audio }],
    });
    const [mine, theirs] = await Promise.all(
      [asOther, asOwner].map((as) => as('GET', `/progress/${library.audiobook}`)),
    );
    expect(mine.locator.audioMs).toBe(48_000);
    expect(mine.label).toBe('Theirs');
    expect(theirs.locator.audioMs).toBe(24_000);
    // The book got longer, so both are less far into it, and still twice as far apart.
    expect(mine.fraction).toBeLessThan(0.8);
    expect(mine.fraction / theirs.fraction).toBeCloseTo(2, 5);
  });

  it('keeps the last edition that came with it, whatever others added', async () => {
    const [only] = await ctx.sql<{ id: string }[]>`
      select id from editions where book_id = ${library.other}::uuid`;
    const added = await addNarration(
      other.ctx,
      { book: library.other, ebook: only!.id },
      'Fedallah',
    );
    const before = await everyRow();
    for (const [method, url] of [
      ['DELETE', `/editions/${only!.id}`],
      ['POST', `/editions/${only!.id}/separate`],
    ] as const)
      await expect(asOwner(method, url), url).rejects.toThrow(/^409 .*no other ebook or audiobook/);
    expect(await everyRow()).toEqual(before);
    // Whoever added to it can take theirs away again.
    await asOther('DELETE', `/editions/${added.edition}`);
  });

  it('forgets everyone’s choice of an edition that becomes a book of its own', async () => {
    await asOther('PATCH', `/editions/${library.extra}`, { preferred: true });
    await asOwner('PATCH', `/editions/${library.extra}`, { preferred: true });
    await asOwner('POST', `/editions/${library.extra}/separate`);
    expect(
      await ctx.sql`select user_id from user_books
        where ${library.extra}::uuid in (preferred_ebook_id, preferred_audiobook_id)`,
    ).toEqual([]);
    expect((await asOther('GET', `/books/${library.book}`)).preferred.ebook).toBe(library.ebook);
  });
});

describe('a read-along', () => {
  it('shows only to whoever sees both of its editions', async () => {
    // Someone adds an ebook to the book and shares it, and the book's owner syncs their audiobook with it.
    const [e] = await ctx.sql<{ id: string }[]>`
      insert into editions (book_id, added_by, shared_at, kind, format, title, content_hash)
      values (${library.book}::uuid, ${ids.other}::uuid, now(), 'ebook', 'epub', 'Fedallah’s copy', 'fedallah')
      returning id`;
    const made = await asOwner('PUT', `/editions/${library.audiobook}/alignment`, {
      ebookEditionId: e!.id,
      granularity: 'paragraph',
      coverage: 1,
      spans: [{ href: 'c1.xhtml', para: 0, startMs: 0, endMs: 900 }],
      provenance: { madeBy: 'owner' },
    });
    const whoSees = async ({ inBook = true } = {}) => {
      const out: string[] = [];
      for (const [name, as] of [
        ['owner', asOwner],
        ['adder', asOther],
        ['third', asThird],
      ] as const) {
        const found = (url: string) =>
          as('GET', url).then(
            () => true,
            (err: Error) => {
              expect(err.message, url).toMatch(/^404 /);
              return false;
            },
          );
        const sees = await found(`/editions/${library.audiobook}/alignment?ebook=${e!.id}`);
        expect(await found(`/derived/${made.id}`), name).toBe(sees);
        expect(await found(`/derived/${made.id}/content`), name).toBe(sees);
        const b = await as('GET', `/books/${library.book}`);
        expect(
          b.readAlongs.some((r: any) => r.ebookEditionId === e!.id),
          name,
        ).toBe(sees && (inBook || name !== 'owner'));
        expect(
          b.derived.some((d: any) => d.id === made.id),
          name,
        ).toBe(sees);
        expect(JSON.stringify(b).includes(made.id), name).toBe(sees);
        // Without saying which ebook, it's one they can see: the newest of those.
        const any = await as('GET', `/editions/${library.audiobook}/alignment`);
        expect(any.ebookEditionId, name).toBe(sees ? e!.id : library.ebook);
        if (sees) out.push(name);
      }
      return out;
    };
    expect(await whoSees()).toEqual(['owner', 'adder', 'third']);
    await ctx.sql`update editions set hidden_at = now() where id = ${e!.id}::uuid`;
    // (Its owner still can, but the book doesn't offer it: see access-added.test.ts.)
    expect(await whoSees({ inBook: false })).toEqual(['owner', 'adder']);
    await ctx.sql`update editions set hidden_at = null, shared_at = null where id = ${e!.id}::uuid`;
    expect(await whoSees()).toEqual(['adder']);
  });

  it('goes when its ebook isn’t in the same book any more', async () => {
    const readAlongs = async () => (await asOwner('GET', `/books/${library.book}`)).readAlongs;
    expect(await readAlongs()).toHaveLength(1);
    await asOwner('GET', `/editions/${library.audiobook}/alignment`);
    await ctx.sql`update editions set book_id = ${library.other}::uuid where id = ${library.ebook}::uuid`;
    expect(await readAlongs()).toEqual([]);
    await expect(asOwner('GET', `/editions/${library.audiobook}/alignment`)).rejects.toThrow(
      /^404 /,
    );
    const text = await agentSays(owner, 'get_book', { book_id: library.book });
    expect(text).not.toMatch(/read-along/i);
  });
});
