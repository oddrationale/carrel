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

it('refuses what doesn’t belong together, and changes nothing', async () => {
  const l = library;
  const upload = l.audio;
  const client = await connectAs(owner.writeToken);
  const before = await everyRow();
  const refused: [string, Record<string, unknown>, RegExp][] = [
    ['search_library', { titles: ['Emma'], query: 'Emma' }, /Leave the rest out/],
    ['search_library', { book_id: l.book }, /as query/],
    ['get_study_material', {}, /item_id .* or a book_id/],
    ['add_to_shelf', { book_ids: [l.other] }, /shelf_id .* or .* new_shelf/],
    ['add_to_shelf', { shelf_id: l.shelf, new_shelf: 'Both', book_ids: [l.other] }, /new_shelf/],
    ['add_to_shelf', { shelf_id: l.shelf, shared: true, book_ids: [l.other] }, /Only a new shelf/],
    ['add_to_shelf', { shelf_id: l.shelf }, /which books/],
    ['change_shelf', { shelf_id: l.shelf }, /what to change/],
    ['save_notes', { markdown: 'New' }, /need a book_id/],
    ['save_notes', { item_id: l.notes, markdown: 'New', from_chapter: 1 }, /same chapters/],
    ['update_details', { title: 'New' }, /one of them/],
    ['update_details', { book_id: l.book, edition_id: l.ebook, title: 'New' }, /one of them/],
    ['update_details', { book_id: l.book, title: 'New', narrators: ['Ann'] }, /narrators/],
    ['update_details', { edition_id: l.ebook, title: 'New', authors: ['Ann'] }, /authors/],
    ['move_files', { book_id: l.book, from_book_ids: [l.other] }, /and as\./],
    ['move_files', { book_id: l.book, edition_id: l.extra }, /only its edition_id/],
    ['move_files', { edition_id: l.extra, share_with_everyone: true }, /only its edition_id/],
    ['set_sharing', { edition_id: l.extra, item_id: l.notes, shared: true }, /one of them/],
    [
      'add_book',
      { files: [{ upload_id: upload }], origin: 'made', share_with_everyone: true },
      /share_with_everyone can’t be sent/,
    ],
    ['add_book', { files: [{ upload_id: upload }] }, /origin/],
    [
      'add_book',
      { files: [{ upload_id: upload, title: 'One' }], origin: 'made', narrators: ['Ann'] },
      /narrators, file titles can’t be sent/,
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
      /has no ebook_edition_id/,
    ],
    ['delete_for_good', { edition_id: l.extra }, /what/],
    ['delete_for_good', { what: 'books', edition_id: l.extra }, /send book_ids and no other/],
    [
      'delete_for_good',
      { what: 'replaced_audio', edition_id: l.audiobook, book_ids: [l.trashed] },
      /send edition_id and no other/,
    ],
    ['set_sharing', { shared: true }, /one of them/],
    ['set_sharing', { book_ids: [l.book], edition_id: l.extra, shared: true }, /one of them/],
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

describe('a shelf', () => {
  const shelves = async () => (await asOwner('GET', '/shelves')).items.map((s: any) => s.name);

  it('is made with its books, or not at all', async () => {
    expect(await says('add_to_shelf', { new_shelf: 'Sea', book_ids: [library.book] })).toMatch(
      /^Made the shelf “Sea” with 1 book\. shelf_id: /,
    );
    const { items } = await asOwner('GET', '/shelves');
    expect(items.find((s: any) => s.name === 'Sea')).toMatchObject({ bookCount: 1 });
    // One that everyone sees takes no private book.
    const all = { new_shelf: 'All', shared: true, book_ids: [library.book] };
    await expect(says('add_to_shelf', all)).rejects.toThrow('isn’t shared');
    expect(await shelves()).not.toContain('All');
  });

  it('of the user’s own is asked about before it’s deleted, and can be made again as it says', async () => {
    const shelf = { what: 'shelf', shelf_id: library.shelf };
    await expect(says('delete_for_good', shelf)).rejects.toThrow(
      `The shelf “${MARK} shelf” with 1 book is deleted. The books on it stay in your library.`,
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
      `Renamed the shelf “${MARK} shelf” to “Sea”.\nTook 1 book off the shelf “Sea”.`,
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
