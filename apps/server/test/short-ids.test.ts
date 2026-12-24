/** The ids agents get are short, and lead to what they see and nothing else. Every person and book here is made up. */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vite-plus/test';
import type { Client } from '@modelcontextprotocol/client';
import { idOf, takesIdOf, withShortIds } from '../src/mcp/ids.js';
import { shortIds, wholeIds } from '../src/services/short-ids.js';
import {
  codeIn,
  connectAs,
  ctx,
  library,
  other,
  owner,
  reset,
  startWorld,
  stopWorld,
  use,
  useAgreed,
  UUIDS,
} from './access-world.js';
import { SAMPLED_TOOLS, samplesOf } from './access-samples.js';
import type { TestPerson } from './people.js';

beforeAll(() => startWorld('short_ids'));
afterAll(stopWorld);
let agent: Client;
beforeEach(async () => {
  await reset();
  agent = await connectAs(owner.writeToken);
});

const says = async (name: string, args: Record<string, unknown> = {}) =>
  (await use(agent, name, args)).text;
/** An id that begins as this one does. */
const like = (id: string, n = 8) => id.slice(0, n) + randomUUID().slice(n);
async function addBook(p: TestPerson, id: string, title: string) {
  await ctx.sql`
    insert into books (id, owner_id, title, sort_title, norm_title, folder, cover_color)
    values (${id}::uuid, ${p.id}::uuid, ${title}, ${title}, ${title}, ${title}, '#333')`;
}

describe('a short id', () => {
  it('is what answers have, and does as well as the whole one', async () => {
    const short = library.book.slice(0, 8);
    const list = await says('search_library');
    expect(list).toContain(short);
    expect(list).not.toContain(library.book);
    const whole = await says('get_book', { book_id: library.book });
    expect(await says('get_book', { book_id: short })).toBe(whole);
    expect(await says('get_book', { book_id: ` ${short.toUpperCase()} ` })).toBe(whole);
    // (A link opens the app, which has no short ones.)
    expect(whole).toContain(`/books/${library.book}`);
  });

  it('works for each kind of thing', async () => {
    const s = (id: string) => id.slice(0, 8);
    const [author] = await ctx.sql<{ id: string }[]>`
      select author_id as id from book_authors where book_id = ${library.book}::uuid`;
    const [card] = await ctx.sql<{ id: string }[]>`
      select id from cards where book_id = ${library.book}::uuid limit 1`;
    const [note] = await ctx.sql<{ id: string }[]>`
      select id from derived_items where book_id = ${library.book}::uuid and kind = 'summary' limit 1`;
    const [look] = await ctx.sql<{ id: string }[]>`
      insert into needs_look (user_id, kind, title, reason, source_label)
      values (${owner.id}::uuid, 'unreadable', 'Torn', 'It ends early', 'Uploads') returning id`;
    expect(await says('library_overview', { show: 'authors' })).toContain(
      `author_id: ${s(author!.id)}`,
    );
    for (const [tool, args] of [
      ['search_library', { author_id: s(author!.id) }],
      ['search_library', { shelf_id: s(library.shelf) }],
      ['get_download_links', { edition_id: s(library.ebook) }],
      ['get_study_material', { item_id: s(note!.id) }],
      ['update_card', { card_id: s(card!.id), question: 'And then?' }],
      ['add_to_shelf', { shelf_id: s(library.shelf), book_ids: [s(library.other)] }],
      ['settle_needs_a_look', { item_id: s(look!.id) }],
    ] as const)
      expect(await use(agent, tool, args), tool).toMatchObject({ isError: false });
  });

  it('is longer when two would be the same, and is never a guess', async () => {
    const twin = like(library.book);
    await addBook(owner, twin, 'Its twin');
    const list = await says('search_library');
    expect(list).toContain(library.book.slice(0, 13));
    expect(list).toContain(twin.slice(0, 13));
    const which = await use(agent, 'get_book', { book_id: twin.slice(0, 8) });
    expect(which.isError).toBe(true);
    expect(which.text).toContain('more than one book');
    expect(which.text).not.toContain('twin');
    expect(await says('get_book', { book_id: twin.slice(0, 13) })).toContain('Its twin');
    const closer = like(twin, 18);
    await addBook(owner, closer, 'Closer');
    const short = await shortIds(owner.ctx, 'book', [closer, twin, library.book]);
    expect([...short.values()]).toEqual([
      closer.slice(0, 23),
      twin.slice(0, 23),
      library.book.slice(0, 13),
    ]);
    for (const [id, s] of short) expect(await wholeIds(owner.ctx, 'book', [s])).toEqual([id]);
  });

  it('says nothing of what others have', async () => {
    const theirs = like(library.book);
    await addBook(other, theirs, 'Private');
    const short = theirs.slice(0, 8);
    expect(await says('search_library')).toMatch(new RegExp(`${short}(?!-)`));
    expect(await says('get_book', { book_id: short })).toContain(library.book);
    const nothing = async (id: string) => says('get_book', { book_id: id });
    const [seen, unknown] = [theirs.slice(0, 13), like(theirs, 9).slice(0, 13)];
    expect((await nothing(seen)).replace(seen, '…')).toBe(
      (await nothing(unknown)).replace(unknown, '…'),
    );
    // Shared, it is one of two.
    await ctx.sql`update books set shared_at = now() where id = ${theirs}::uuid`;
    expect(await nothing(short)).toContain('more than one book');
  });

  it('asks the same question as the whole one, with the same code', async () => {
    const short = library.book.slice(0, 8);
    const asked = await says('move_to_trash', { book_ids: [short] });
    expect(await says('move_to_trash', { book_ids: [library.book, short] })).toBe(asked);
    const code = codeIn(asked);
    expect(code).toBeTruthy();
    // Another one that begins like it, by the time they say yes: nothing is moved.
    const twin = like(library.book);
    await addBook(owner, twin, 'Its twin');
    expect(await says('move_to_trash', { book_ids: [short], code })).toContain('more than one');
    expect(await says('move_to_trash', { book_ids: [library.book], code })).toContain('trash');
    const gone = await ctx.sql`
      select id from books where deleted_at is not null and id in (${library.book}::uuid, ${twin}::uuid)`;
    expect([...gone]).toEqual([{ id: library.book }]);
  });

  it('has to be one', async () => {
    for (const id of ['', 'emma', library.book.slice(0, 7), `${library.book}0`, "a'; --"])
      expect(await use(agent, 'get_book', { book_id: id }), id).toMatchObject({
        isError: true,
        text: expect.stringContaining('isn’t valid'),
      });
    // Uploads and jobs only have whole ones.
    const upload = await use(agent, 'add_book', {
      files: [{ upload_id: randomUUID().slice(0, 8) }],
      origin: 'user_file',
    });
    expect(upload.text).toContain('isn’t valid');
  });
});

it('is in every answer, but for links, work and uploads', async () => {
  for (const name of SAMPLED_TOOLS)
    for (const i of samplesOf(name, library).keys()) {
      await reset();
      agent = await connectAs(owner.writeToken);
      const { args, what } = samplesOf(name, library)[i]!;
      const { text } = await useAgreed(agent, name, args);
      expect(text, what).not.toContain('\u0001');
      expect(
        text.replace(/https?:\S+|job_id: \S+/g, '').match(UUIDS),
        `${what}: ${text}`,
      ).toBeNull();
    }
});

it('keeps a list of 50 books short', async () => {
  await ctx.sql`
    insert into books (owner_id, title, sort_title, norm_title, folder, cover_color)
    select ${owner.id}::uuid, 'The Clockmaker of Street ' || n, n, n, 'street-' || n, '#333' from generate_series(1, 60) n`;
  const list = await says('search_library', { limit: 50 });
  expect(list.match(/^\[[0-9a-f]{8}\] “/gm)).toHaveLength(50);
  expect(list).toMatch(/\n\d+ more: call again with offset=50\.$/);
  // (It was 5,100 characters with whole ids and their name in each line.)
  expect(list.length).toBeLessThan(3300);
  expect((await says('search_library')).match(/^\[/gm)).toHaveLength(25);
});

it('leaves a book’s own words alone', async () => {
  const id = library.book;
  const text = `\u0001job:${id}\u0001 and book_id: ${id}, ${idOf('book', id)}`;
  expect(await withShortIds(owner.ctx, text)).toBe(
    `\u0001job:${id}\u0001 and book_id: ${id}, ${id.slice(0, 8)}`,
  );
});

it('knows what every argument is the id of', async () => {
  const names = (schema: any): string[] =>
    schema && typeof schema === 'object'
      ? Object.entries(schema).flatMap(([k, v]) => [
          ...(k === 'properties' ? Object.keys(v as object) : []),
          ...names(v),
        ])
      : [];
  const { tools } = await agent.listTools();
  const ids = new Set(tools.flatMap((t) => names(t.inputSchema)).filter((n) => /_ids?$/.test(n)));
  expect(ids.size).toBeGreaterThan(10);
  for (const name of ids) expect(takesIdOf(name), name).toBeTruthy();
});
