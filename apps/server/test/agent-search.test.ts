/** What agents find with `search_library`: the same books with the passages as in a list of their own. */
import { afterAll, beforeAll, expect, it } from 'vite-plus/test';
import {
  agentSays,
  ctx,
  library,
  other,
  owner,
  reset,
  startWorld,
  stopWorld,
} from './access-world.js';
import { MARK } from './full-library.js';

/** In the order they are listed. */
const books = (text: string) => [...text.matchAll(/^\[([0-9a-f]{8})\] “/gm)].map((m) => m[1]!);
const says = (args: object, p = owner) => agentSays(p, 'search_library', { ...args });

beforeAll(async () => {
  await startWorld('agent_search');
  await reset();
  // Thirteen of the user's own by one author, and one that someone else keeps to themselves.
  await ctx.sql`
    with who as (insert into authors (name, sort_name, norm_name)
      values ('Wilhelmina Harker', 'Harker, Wilhelmina', 'wilhelmina harker') returning id),
    made as (
      insert into books (owner_id, title, sort_title, norm_title, folder, cover_color)
      select case when n > 13 then ${other.id}::uuid else ${owner.id}::uuid end,
        'Volume ' || chr(64 + n), 'volume ' || chr(64 + n), 'volume ' || n, 'volume-' || n, '#333'
      from generate_series(1, 14) n returning id)
    insert into book_authors (book_id, author_id, position) select made.id, who.id, 0 from made, who`;
});
afterAll(stopWorld);

const MISSPELT = 'Wilhelmena Harkr';

it('lists all the books that a search finds under a misspelt name, page by page', async () => {
  const found = await says({ query: MISSPELT });
  expect(found).toContain('by Wilhelmina Harker');
  expect(found).toContain('For more books, call again with books_only.');
  const ten = books(found);
  expect(ten).toHaveLength(10);

  // As it says: all of them, and those from before come first.
  const list = await says({ query: MISSPELT, books_only: true });
  expect(list).toMatch(/^13 books:/);
  const all = books(list);
  expect(new Set(all).size).toBe(13);
  expect(all.slice(0, 10)).toEqual(ten);

  const page = { query: MISSPELT, books_only: true, limit: 5 };
  const second = await says({ ...page, offset: 5 });
  expect(second).toMatch(/^13 books, showing 6–10:/);
  expect(second).toMatch(/\n3 more: call again with offset=10\.$/);
  expect(books(second)).toEqual(all.slice(5, 10));
  expect(books(await says({ ...page, offset: 10 }))).toEqual(all.slice(10));
  expect(await says({ ...page, offset: 15 })).toBe('No more books.');
});

it('finds the same within a shelf, by owner and in another order', async () => {
  const list = { query: MISSPELT, books_only: true };
  const all = books(await says(list));
  expect(books(await says({ ...list, whose: 'mine' }))).toEqual(all);
  expect(await says({ ...list, whose: 'shared' })).toBe('No books match.');
  expect(books(await says({ query: MISSPELT, sort: 'title' }))).toEqual(all);
  await ctx.sql`insert into shelf_books (shelf_id, book_id)
    select ${library.shelf}::uuid, id from books where title = 'Volume C'`;
  expect(await says({ ...list, shelf_id: library.shelf })).toMatch(/^1 book:\n.*“Volume C”/);
  // Someone else's own isn't among them, nor counted, and they find only theirs.
  expect(await says({ query: MISSPELT, books_only: true }, other)).toMatch(
    /^1 book:\n.*“Volume N”/,
  );
});

it('looks for passages in the user’s own books only, by an author or on a shelf', async () => {
  const [{ id: author }] = await ctx.sql<[{ id: string }]>`
    select author_id as id from book_authors where book_id = ${library.book}::uuid`;
  const [{ id: none }] = await ctx.sql<[{ id: string }]>`
    select id from authors where name = 'Wilhelmina Harker'`;
  await ctx.sql`
    insert into shelf_books (shelf_id, book_id) values (${library.shelf}::uuid, ${library.book}::uuid)
    on conflict do nothing`;
  const query = MARK;
  const passages = (text: string) => Number(/^Passages \(.* of (\d+)/m.exec(text)?.[1] ?? 0);
  const all = passages(await says({ query }));
  expect(all).toBeGreaterThan(0);
  expect(passages(await says({ query, whose: 'mine' }))).toBe(all);
  expect(passages(await says({ query, shelf_id: library.shelf }))).toBeGreaterThan(0);
  expect(passages(await says({ query, author_id: author }))).toBeGreaterThan(0);
  const nothing = 'No passages match. Try fewer or other words.';
  expect(await says({ query, whose: 'shared' })).toBe(nothing);
  expect(await says({ query, author_id: none })).toBe(nothing);
  // For someone else there is nothing, whatever they ask with.
  for (const more of [{}, { whose: 'shared' }, { whose: 'mine' }, { author_id: author }])
    expect(await says({ query, ...more }, other)).toBe(nothing);
});

it('looks up titles among the user’s own books, or the shared ones', async () => {
  const titles = ['Volume C', 'Volume N'];
  expect(await says({ titles, whose: 'mine' })).toMatch(/^“Volume C”:\n.*“Volume C” by/);
  expect(await says({ titles, whose: 'shared' })).toBe(
    '“Volume C”: not in the library.\n“Volume N”: not in the library.',
  );
});
