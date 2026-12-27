/** Tools that do several things: what belongs together, and that nothing is done, or left out, when it doesn't. */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vite-plus/test';
import {
  asOwner,
  connectAs,
  everyRow,
  library,
  owner,
  agentAgrees,
  agentSays,
  reset,
  sendEpub,
  startWorld,
  stopWorld,
  use,
} from './access-world.js';
import { MARK } from './full-library.js';

beforeAll(() => startWorld('agent_tools'));
afterAll(stopWorld);
beforeEach(reset);

const says = (tool: string, args: Record<string, unknown>) => agentSays(owner, tool, args);

it('tells agents what they need in few words, since they read it with every question', async () => {
  const client = await connectAs(owner.writeToken);
  const words = (text = '') => text.split(/\s+/).length;
  expect(words(client.getInstructions())).toBeLessThan(300);
  const { tools } = await client.listTools();
  expect(tools.filter((t) => words(t.description) > 200).map((t) => t.name)).toEqual([]);
});

it('refuses what doesn’t belong together, and changes nothing', async () => {
  const l = library;
  const upload = l.audio;
  const client = await connectAs(owner.writeToken);
  const before = await everyRow();
  const refused: [string, Record<string, unknown>, RegExp][] = [
    ['search_library', { titles: ['Emma'], query: 'Emma' }, /without query\./],
    ['search_library', { book_id: l.book }, /send only a query/],
    ['get_study_material', {}, /item_id .* or a book_id/],
    ['add_to_shelf', { book_ids: [l.other] }, /shelf_id .* or .* new_shelf/],
    ['add_to_shelf', { shelf_id: l.shelf, new_shelf: 'Both', book_ids: [l.other] }, /new_shelf/],
    [
      'add_to_shelf',
      { shelf_id: l.shelf, shared: true, book_ids: [l.other] },
      /existing shelf can’t become shared/,
    ],
    ['add_to_shelf', { shelf_id: l.shelf }, /Send the books as book_ids/],
    ['change_shelf', { shelf_id: l.shelf }, /Send a name or remove_book_ids/],
    ['save_notes', { markdown: 'New' }, /need a book_id/],
    [
      'save_notes',
      { item_id: l.notes, markdown: 'New', from_chapter: 1 },
      /without from_chapter\./,
    ],
    ['update_details', { title: 'New' }, /Send either/],
    ['update_details', { book_id: l.book, edition_id: l.ebook, title: 'New' }, /Send either/],
    ['update_details', { book_id: l.book, title: 'New', narrators: ['Ann'] }, /narrators/],
    ['update_details', { edition_id: l.ebook, title: 'New', authors: ['Ann'] }, /authors/],
    ['move_files', { book_id: l.book, from_book_ids: [l.other] }, /and as\./],
    ['move_files', { book_id: l.book, edition_id: l.extra }, /only its edition_id/],
    ['move_files', { edition_id: l.extra, share_with_everyone: true }, /only its edition_id/],
    ['set_sharing', { edition_id: l.extra, item_id: l.notes, shared: true }, /only one of/],
    [
      'add_book',
      { files: [{ upload_id: upload }], origin: 'made', share_with_everyone: true },
      /without share_with_everyone\./,
    ],
    ['add_book', { files: [{ upload_id: upload }] }, /origin/],
    [
      'add_book',
      { files: [{ upload_id: upload, title: 'One' }], origin: 'made', narrators: ['Ann'] },
      /without narrators, file titles\./,
    ],
    [
      'add_transcript_or_read_along',
      { kind: 'read_along', audiobook_edition_id: l.audiobook, upload_id: l.spans },
      /needs an ebook_edition_id/,
    ],
    [
      'add_transcript_or_read_along',
      {
        kind: 'transcript',
        audiobook_edition_id: l.audiobook,
        ebook_edition_id: l.ebook,
        upload_id: l.lines,
      },
      /without ebook_edition_id\./,
    ],
    ['delete_for_good', { edition_id: l.extra }, /what/],
    ['delete_for_good', { what: 'books', edition_id: l.extra }, /send book_ids and no other/],
    [
      'delete_for_good',
      { what: 'replaced_audio', edition_id: l.audiobook, book_ids: [l.trashed] },
      /send edition_id and no other/,
    ],
    ['set_sharing', { shared: true }, /only one of/],
    ['set_sharing', { book_ids: [l.book], edition_id: l.extra, shared: true }, /only one of/],
    [
      'add_chapter_audio',
      { edition_id: l.audiobook, chapters: [{ upload_id: upload, replace: 1, insert_before: 1 }] },
      /not both/,
    ],
    // The user shares neither book, so this would share nothing.
    [
      'add_book',
      {
        book_id: l.book,
        files: [{ upload_id: upload }],
        origin: 'made',
        share_with_everyone: true,
      },
      /without share_with_everyone\./,
    ],
    [
      'move_files',
      {
        book_id: l.book,
        from_book_ids: [l.other],
        as: 'companion',
        share_with_everyone: true,
      },
      /without share_with_everyone\./,
    ],
    // An argument that isn't there would be left out in silence otherwise.
    ['move_to_trash', { book_ids: [l.trashed], restored: true }, /Unrecognized key/],
    ['add_book', { files: [{ upload_id: upload, name: 'One' }], origin: 'made' }, /Unrecognized/],
  ];
  for (const [tool, args, why] of refused) {
    const { text, isError } = await use(client, tool, args);
    expect(isError, `${tool} ${JSON.stringify(args)}: ${text}`).toBe(true);
    expect(text, `${tool} ${JSON.stringify(args)}`).toMatch(why);
    expect(text).not.toContain('and code:');
  }
  expect(await everyRow()).toEqual(before);
});

/**
 * Every tool that does several things: how to ask for each, and what else goes with it (`also`). All its other
 * arguments belong to another of them. (Paging does nothing to what has one page.)
 */
interface Use {
  args: Record<string, unknown>;
  also?: string[];
}
const RECORD = ['model', 'service', 'provider', 'voice', 'voice_name', 'cost_usd', 'note'];
const EDITION_ONLY = ['title', 'narrators', 'extent', 'chapter_audio', 'made_from_edition_id'];
const usesOf = (l: typeof library): Record<string, Use[]> => ({
  search_library: [
    { args: { titles: ['Emma'] }, also: ['whose', 'books_only', 'limit', 'offset'] },
    { args: { query: 'road', book_id: l.book }, also: ['limit', 'offset'] },
  ],
  read_text: [{ args: { book_id: l.book }, also: ['chapter', 'edition_id', 'max_characters'] }],
  get_study_material: [
    { args: { item_id: l.notes }, also: ['version', 'limit', 'offset'] },
    { args: { book_id: l.book }, also: ['limit', 'offset'] },
  ],
  save_notes: [
    { args: { item_id: l.notes, markdown: 'New' }, also: ['title', 'model', 'cost_usd', 'code'] },
    {
      args: { book_id: l.book, kind: 'summary', title: 'New', markdown: 'New' },
      also: ['edition_id', 'from_chapter', 'to_chapter', 'spoiler_free', 'model', 'cost_usd'],
    },
  ],
  add_to_shelf: [
    { args: { shelf_id: l.shelf, book_ids: [l.other] } },
    { args: { new_shelf: 'Sea' }, also: ['shared', 'book_ids'] },
  ],
  change_shelf: [{ args: { shelf_id: l.shelf, name: 'Sea' }, also: ['remove_book_ids'] }],
  update_details: [
    { args: { book_id: l.book, title: 'New' }, also: ['authors', 'year', 'description'] },
    { args: { edition_id: l.ebook, title: 'New' }, also: ['narrators', 'preferred', 'extent'] },
  ],
  move_files: [
    {
      args: { book_id: l.book, from_book_ids: [l.other], as: 'companion' },
      also: ['share_with_everyone', 'code'],
    },
    { args: { edition_id: l.extra }, also: ['code'] },
  ],
  add_book: [
    // (With a book_id it's the next of these.)
    { args: { files: [{ upload_id: l.audio }], origin: 'made' }, also: [...RECORD, 'book_id'] },
    { args: { files: [{ upload_id: l.audio }], origin: 'user_file' }, also: ['book_id'] },
    {
      args: { files: [{ upload_id: l.audio }], origin: 'made', book_id: l.book },
      also: [...EDITION_ONLY, ...RECORD, 'preferred', 'share_with_everyone', 'code'],
    },
    {
      args: { files: [{ upload_id: l.audio }], origin: 'user_file', book_id: l.book },
      also: [...EDITION_ONLY, 'preferred', 'share_with_everyone', 'code'],
    },
  ],
  add_transcript_or_read_along: [
    {
      args: { kind: 'transcript', audiobook_edition_id: l.audiobook, upload_id: l.lines },
      also: ['language', ...RECORD],
    },
    {
      args: {
        kind: 'read_along',
        audiobook_edition_id: l.audiobook,
        ebook_edition_id: l.ebook,
        upload_id: l.spans,
      },
      also: RECORD,
    },
  ],
  delete_for_good: [
    { args: { what: 'books', book_ids: [l.trashed] }, also: ['code'] },
    { args: { what: 'edition', edition_id: l.extra }, also: ['code'] },
    { args: { what: 'replaced_audio', edition_id: l.audiobook }, also: ['code'] },
    { args: { what: 'shelf', shelf_id: l.shelf }, also: ['code'] },
  ],
  set_sharing: [
    { args: { book_ids: [l.book], shared: true }, also: ['code'] },
    { args: { edition_id: l.extra, shared: true }, also: ['code'] },
    { args: { item_id: l.notes, shared: true }, also: ['code'] },
  ],
});
/** All that these take goes with all they do. */
const ALL_TOGETHER = [
  'library_overview',
  'get_book',
  'get_download_links',
  'job_status',
  'add_cards',
  'update_card',
  'create_upload_link',
  'add_chapter_audio',
  'list_upkeep',
  'move_to_trash',
  'settle_needs_a_look',
  'stop_job',
  'run_server_job',
  'find_read_operation',
  // (It refuses what an operation doesn’t take: api-reads.test.ts.)
  'run_read_operation',
];

it('never leaves out in silence what belongs to something else that a tool does', async () => {
  const l = library;
  const value: Record<string, unknown> = {
    query: 'road',
    book_id: l.other,
    author_id: l.author,
    shelf_id: l.shelf,
    whose: 'mine',
    sort: 'title',
    books_only: true,
    from_paragraph: 2,
    version: 1,
    item_id: l.notes,
    kind: 'summary',
    edition_id: l.extra,
    from_chapter: 1,
    to_chapter: 1,
    spoiler_free: true,
    shared: true,
    new_shelf: 'Sea',
    narrators: ['Ann'],
    preferred: true,
    extent: 'excerpt',
    authors: ['Ann'],
    year: 1900,
    description: 'New',
    book_ids: [l.other],
    as: 'companion',
    from_book_ids: [l.other],
    share_with_everyone: true,
    title: 'New',
    chapter_audio: true,
    made_from_edition_id: l.ebook,
    code: 'abcdefabcdef',
    model: 'm',
    service: 's',
    provider: 'p',
    voice: 'v',
    voice_name: 'V',
    cost_usd: 1,
    note: 'n',
    language: 'en',
    ebook_edition_id: l.ebook,
    titles: ['Emma'],
  };
  const client = await connectAs(owner.writeToken);
  const { tools } = await client.listTools();
  const uses = usesOf(l);
  expect([...Object.keys(uses), ...ALL_TOGETHER].sort()).toEqual(tools.map((t) => t.name).sort());
  const before = await everyRow();
  let refused = 0;
  for (const [tool, each] of Object.entries(uses)) {
    const takes = Object.keys(tools.find((t) => t.name === tool)!.inputSchema.properties!);
    for (const { args, also = [] } of each)
      for (const name of takes.filter((n) => !(n in args) && !also.includes(n))) {
        const what = `${tool} ${JSON.stringify(args)} with ${name}`;
        expect(value, `a value for ${name}`).toHaveProperty(name);
        const { text, isError } = await use(client, tool, { ...args, [name]: value[name] });
        expect(isError, `${what}: ${text}`).toBe(true);
        // It says which argument that is, and asks nothing.
        expect(text, what).toMatch(new RegExp(`\\b${name}\\b`));
        expect(text, what).not.toContain('and code:');
        refused++;
      }
  }
  expect(refused).toBeGreaterThan(60);
  expect(await everyRow()).toEqual(before);
});

describe('a shelf', () => {
  const shelves = async () => (await asOwner('GET', '/shelves')).items.map((s: any) => s.name);

  it('is made with its books, or not at all', async () => {
    expect(await says('add_to_shelf', { new_shelf: 'Sea', book_ids: [library.book] })).toMatch(
      /^Created the shelf “Sea” with 1 book\. shelf_id: /,
    );
    const { items } = await asOwner('GET', '/shelves');
    expect(items.find((s: any) => s.name === 'Sea')).toMatchObject({ bookCount: 1 });
    // One that everyone sees takes no private book.
    const all = { new_shelf: 'All', shared: true, book_ids: [library.book] };
    await expect(says('add_to_shelf', all)).rejects.toThrow('is not shared');
    expect(await shelves()).not.toContain('All');
  });

  it('of the user’s own is asked about before it’s deleted, and can be made again as it says', async () => {
    const shelf = { what: 'shelf', shelf_id: library.shelf };
    await expect(says('delete_for_good', shelf)).rejects.toThrow(
      `The shelf “${MARK} shelf” with 1 book is permanently deleted. The books stay in your library.`,
    );
    expect(await shelves()).toContain(`${MARK} shelf`);
    const said = await agentAgrees(owner, 'delete_for_good', shelf);
    expect(await shelves()).not.toContain(`${MARK} shelf`);
    const [, new_shelf, ids] = /new_shelf: “(.+)” and book_ids: (.+)$/m.exec(said)!;
    await says('add_to_shelf', { new_shelf, book_ids: ids!.split(', ') });
    const { items } = await asOwner('GET', '/shelves');
    expect(items.find((s: any) => s.name === new_shelf)).toMatchObject({ bookCount: 1 });
  });

  it('gets another name and loses books in one go', async () => {
    const args = { shelf_id: library.shelf, name: 'Sea', remove_book_ids: [library.book] };
    expect(await says('change_shelf', args)).toBe(
      `Renamed the shelf “${MARK} shelf” to “Sea”.\nRemoved 1 book from the shelf “Sea”.`,
    );
  });
});

it('calls an ebook what its only file is called, but not an audiobook', async () => {
  const upload_id = await sendEpub(asOwner, 'As the file has it');
  const file = { upload_id, title: 'Plain English' };
  await says('add_book', { book_id: library.book, files: [file], origin: 'made' });
  const track = { upload_id: library.audio, title: 'Chapter 1' };
  await says('add_book', { book_id: library.book, files: [track], origin: 'made' });
  const { editions } = await asOwner('GET', `/books/${library.book}`);
  const titles = editions.map((e: any) => e.title);
  expect(titles).toContain('Plain English');
  expect(titles).not.toContain('Chapter 1');
});
