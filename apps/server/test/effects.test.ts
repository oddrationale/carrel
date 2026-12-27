/**
 * What an agent does only once its person agreed, by the API: the facts of a preview, the mark that goes with them, and
 * the line in Recent changes, which is saved with the change or not at all. (The same through the agent tools:
 * agent-books.test.ts and agent-told.test.ts.)
 */
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import path from 'node:path';
import { API_LEVEL, API_LEVEL_HEADER, effectWords, type DerivedScope } from '@carrel/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import { forPerson } from '../src/services/context.js';
import {
  addDerivedVersion,
  createDerived,
  getDerived,
  patchDerived,
} from '../src/services/derived.js';
import { patchEdition, removeEdition } from '../src/services/editions.js';
import { mergeBooks, separateEdition } from '../src/services/move-editions.js';
import { previewChange } from '../src/services/preview.js';
import {
  hideDerived,
  hideEdition,
  shareBook,
  shareBooks,
  shareDerived,
  shareEdition,
  stopSharingBook,
} from '../src/services/sharing.js';
import { restoreBook, trashBook } from '../src/services/trash.js';
import {
  app,
  asOther,
  asOwner,
  ctx,
  everyRow,
  library,
  other,
  owner,
  resetWithThree,
  settle,
  startWorld,
  stopWorld,
} from './access-world.js';
import { addTo, filesAreRight, inTurn, place, waiting, whoHears } from './added-world.js';
import { MARK } from './full-library.js';
import { withAccess, type TestPerson } from './people.js';

beforeAll(() => startWorld('effects'));
afterAll(stopWorld);
beforeEach(resetWithThree);

type Answer = { status: number; body: any };
async function ask(
  bearer: string,
  method: string,
  url: string,
  { body, mark }: { body?: unknown; mark?: string | undefined } = {},
): Promise<Answer> {
  const res = await app.request(`/api/v1${url}`, {
    method,
    headers: {
      authorization: `Bearer ${bearer}`,
      [API_LEVEL_HEADER]: String(API_LEVEL),
      'content-type': 'application/json',
      ...(mark === undefined ? {} : { 'Carrel-Agreed': mark }),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  return { status: res.status, body: await res.json() };
}
const previewOf = (operation: string, id: string, bearer = owner.writeToken) =>
  ask(bearer, 'POST', '/preview', { body: { operation, input: { id } } });
const preview = (id: string, bearer = owner.writeToken) => previewOf('deleteEdition', id, bearer);
const remove = (id: string, mark?: string, bearer = owner.writeToken) =>
  ask(bearer, 'DELETE', `/editions/${id}`, { mark });
const rows = async () => {
  await settle();
  const { access_tokens: _a, sessions: _s, ...all } = await everyRow();
  return all;
};
const isThere = async (id: string) =>
  (await ctx.sql`select 1 from editions where id = ${id}::uuid`).length === 1;
const lines = () => ctx.sql<{ tool: string; summary: string; book_id: string }[]>`
  select tool, summary, book_id from token_activity where user_id = ${owner.id}::uuid order by id`;
const note = (p: TestPerson, editionId: string, title = 'About it') =>
  createDerived(p.ctx, library.book, {
    kind: 'summary',
    title,
    scope: { editionId },
    format: 'markdown',
    body: 'Made up.',
    provenance: { madeBy: 'owner' },
  });

describe('a preview', () => {
  it('says what goes, and leaves nothing behind', async () => {
    const { id } = await note(owner, library.ebook);
    const before = await rows();
    const { status, body } = await preview(library.ebook);
    expect(status).toBe(200);
    expect(body).toEqual({
      ask: true,
      mark: expect.stringMatching(/^[0-9a-f]{12}$/),
      effects: {
        operation: 'deleteEdition',
        book: { id: library.book, title: `${MARK} Nights`, authors: [`${MARK} Author`] },
        edition: expect.objectContaining({ id: library.ebook, kind: 'ebook', label: 'EPUB' }),
        seenBy: 'you',
        lost: {
          place: true,
          transcript: false,
          readAlongWith: [{ id: library.audiobook, title: `${MARK} Nights by ear` }],
          notes: expect.arrayContaining([{ id, title: 'About it', kind: 'summary' }]),
        },
        undo: { how: 'none' },
      },
    });
    expect(effectWords(body.effects).paragraphs.join('\n')).toContain('“About it” (Summary)');
    expect(effectWords(body.effects).paragraphs[0]).toContain(
      `is deleted from “${MARK} Nights by ${MARK} Author”`,
    );
    expect(await rows()).toEqual(before);
    // The app gets the same, with a mark of its own.
    const inTheApp = (await preview(library.ebook, owner.session)).body;
    expect(inTheApp).toEqual({ ...body, mark: expect.stringMatching(/^[0-9a-f]{12}$/) });
    expect(await rows()).toEqual(before);
  });

  it('names a place in it only when they have one', async () => {
    const { effects } = (await preview(library.extra)).body;
    expect(effects.lost.place).toBe(false);
    expect(effectWords(effects).paragraphs[0]).not.toContain('reading place');
    await asOwner('PUT', `/progress/${library.extra}`, place(library.extra, 0.1));
    expect((await preview(library.extra)).body.effects.lost.place).toBe(true);
  });

  it('counts the highlights that move or go with it, only their own', async () => {
    const add = (as: typeof asOwner, userId: string) =>
      as('PUT', `/highlights/${randomUUID()}`, {
        userId,
        editionId: library.ebook,
        locator: { cfi: 'epubcfi(/6/2!/4/2,/1:0,/1:12)' },
        fraction: 0.4,
        label: 'Chapter four',
        color: 'yellow',
        createdAt: '2025-01-01T00:00:00.000Z',
        changedAt: '2025-01-01T00:00:00.000Z',
        changeId: randomUUID(),
        baseVersion: null,
      });
    expect((await preview(library.ebook)).body.effects.lost).not.toHaveProperty('highlights');
    await shareBook(owner.ctx, library.book);
    await add(asOwner, owner.id);
    await add(asOwner, owner.id);
    await add(asOther, other.id);
    const { effects } = (await preview(library.ebook)).body;
    expect(effects.lost).not.toHaveProperty('highlights');
    expect(effects.highlightsMove).toEqual({
      count: 2,
      to: { id: library.extra, title: `${MARK} Nights again`, label: 'EPUB' },
    });
    const [what, moves, others] = effectWords(effects).paragraphs;
    expect(what).not.toContain('highlights');
    expect(moves).toBe(
      `Your highlights in it (2), with their notes, move to “${MARK} Nights again” (EPUB).`,
    );
    expect(others).toMatch(/^Everyone else loses it/);
    expect(others).not.toContain('highlights');

    await ctx.sql`update editions set format = 'mobi' where id = ${library.extra}`;
    const without = (await preview(library.ebook)).body.effects;
    expect(without.lost.highlights).toBe(2);
    expect(without).not.toHaveProperty('highlightsMove');
    expect(effectWords(without).paragraphs[0]).toContain(
      'your highlights in it (2), with their notes',
    );
  });

  it('counts the bookmarks that go with it, only their own', async () => {
    const add = (as: typeof asOwner, userId: string, editionId: string, locator: object) =>
      as('PUT', `/bookmarks/${randomUUID()}`, {
        userId,
        editionId,
        locator: { editionId, ...locator },
        fraction: 0.4,
        label: 'Chapter four',
        name: null,
        createdAt: '2025-01-01T00:00:00.000Z',
        changedAt: '2025-01-01T00:00:00.000Z',
      });
    await shareBook(owner.ctx, library.book);
    for (const [edition, locator] of [
      [library.ebook, { cfi: 'epubcfi(/6/2!/4/2)' }],
      [library.audiobook, { audioMs: 1000 }],
    ] as const) {
      await add(asOther, other.id, edition, locator);
      expect((await preview(edition)).body.effects.lost).not.toHaveProperty('bookmarks');
      await add(asOwner, owner.id, edition, locator);
      await add(asOwner, owner.id, edition, locator);
      const { effects } = (await preview(edition)).body;
      expect(effects.lost.bookmarks).toBe(2);
      expect(effects.lost).not.toHaveProperty('highlights');
      const [what, ...rest] = effectWords(effects).paragraphs;
      expect(what).toContain('your bookmarks in it (2)');
      expect(rest.join()).not.toContain('bookmarks');
    }
  });

  it('fails as the change would', async () => {
    const { editions } = await asOwner('GET', `/books/${library.other}`);
    expect((await preview(editions[0].id)).body.error.code).toBe('last_edition');
    expect((await preview(library.extra, other.writeToken)).status).toBe(404);
    expect((await preview(library.extra, owner.readToken)).status).toBe(403);
  });

  it('doesn’t wait long for something else', async () => {
    let answer: Answer | undefined;
    await ctx.sql.begin(async (tx) => {
      await tx`select 1 from books where id = ${library.book}::uuid for update`;
      answer = await preview(library.extra);
    });
    expect(answer).toMatchObject({ status: 409, body: { error: { code: 'busy' } } });
  });
});

describe('with a token', () => {
  it('nothing happens without the mark, or with one that doesn’t fit', async () => {
    const before = await rows();
    const { body } = await preview(library.extra);
    const without = await remove(library.extra);
    expect(without).toMatchObject({ status: 409, body: { error: { code: 'not_agreed' } } });
    expect(without.body.error.preview).toEqual(body);
    for (const mark of ['', '000000000000', (await preview(library.ebook)).body.mark]) {
      const wrong = await remove(library.extra, mark);
      expect(wrong).toMatchObject({ status: 409, body: { error: { code: 'changed' } } });
      expect(wrong.body.error.preview).toEqual(body);
    }
    expect(await rows()).toEqual(before);
  });

  it('it happens with the mark, and Recent changes has it', async () => {
    const { body } = await preview(library.extra);
    expect((await remove(library.extra, body.mark)).status).toBe(200);
    expect(await isThere(library.extra)).toBe(false);
    expect((await lines()).at(-1)).toEqual({
      tool: 'remove_edition',
      summary: effectWords(body.effects).done,
      book_id: library.book,
    });
    expect((await remove(library.extra, body.mark)).status).toBe(404);
  });

  it('a mark fits only for the token or the device that got it', async () => {
    const again = await withAccess(ctx, owner.id);
    const all = [owner.writeToken, again.writeToken, owner.session, again.session];
    const marks: string[] = [];
    for (const one of all) marks.push((await preview(library.extra, one)).body.mark);
    expect(new Set(marks).size).toBe(all.length);
    for (const [i, one] of all.entries())
      for (const mark of marks.filter((_, k) => k !== i))
        expect((await remove(library.extra, mark, one)).body.error.code).toBe('changed');
    expect((await remove(library.extra, marks[0], all[0]!)).status).toBe(200);
  });

  it('the mark no longer fits when anything they were told is different', async () => {
    const changes: (() => Promise<unknown>)[] = [
      () => patchEdition(owner.ctx, library.extra, { title: 'Another name' }),
      () => note(owner, library.extra),
      () => shareBook(owner.ctx, library.book),
    ];
    for (const change of changes) {
      const { mark } = (await preview(library.extra)).body;
      await change();
      const late = await remove(library.extra, mark);
      expect(late.body.error.code).toBe('changed');
      expect(late.body.error.preview.mark).not.toBe(mark);
    }
    expect(await isThere(library.extra)).toBe(true);
  });

  it('what others have to themselves is neither told nor noticed', async () => {
    await shareBook(owner.ctx, library.book);
    const was = (await preview(library.extra)).body;
    expect(was.effects.seenBy).toBe('everyone');
    await note(other, library.extra, 'Theirs alone');
    await addTo(asOther, library.book, 'theirs.epub', 'Theirs alone');
    await asOther('PUT', `/progress/${library.extra}`, place(library.extra, 0.4));
    const now = (await preview(library.extra)).body;
    expect(now).toEqual(was);
    expect((await remove(library.extra, was.mark)).status).toBe(200);
  });

  it('nothing is changed when its line can’t be written', async () => {
    const { mark } = (await preview(library.extra)).body;
    await ctx.sql`alter table token_activity add constraint no_lines check (false) not valid`;
    try {
      const before = await rows();
      expect((await remove(library.extra, mark)).status).toBe(500);
      expect(await rows()).toEqual(before);
      const { files } = await asOwner('GET', `/editions/${library.extra}`);
      const of = `Bearer ${owner.session}`;
      for (const f of files)
        expect(
          (await app.request(`/api/v1/files/${f.id}`, { headers: { authorization: of } })).status,
        ).toBe(200);
    } finally {
      await ctx.sql`alter table token_activity drop constraint no_lines`;
    }
  });

  it.each([
    [
      'the token is gone',
      401,
      () => ctx.sql`delete from access_tokens where user_id = ${owner.id}::uuid`,
    ],
    [
      'it may only read',
      403,
      () => ctx.sql`update access_tokens set scope = 'read' where user_id = ${owner.id}::uuid`,
    ],
    [
      'the person is removed',
      401,
      () =>
        ctx.sql`update users set role = 'member', removed_at = now() where id = ${owner.id}::uuid`,
    ],
  ])('nothing happens when %s by then', async (_what, status, change) => {
    const { mark } = (await preview(library.extra)).body;
    const holdTheBook = () =>
      ctx.sql.begin(async (tx) => {
        await tx`select 1 from books where id = ${library.book}::uuid for update`;
        await change();
      });
    const [first, late] = await inTurn(holdTheBook, () => remove(library.extra, mark));
    expect(first).not.toBeInstanceOf(Error);
    expect((late as Answer).status).toBe(status);
    expect(await isThere(library.extra)).toBe(true);
  });
});

describe('in the app', () => {
  it('no mark is needed, and no line is kept', async () => {
    const before = (await lines()).length;
    expect((await remove(library.extra, undefined, owner.session)).status).toBe(200);
    expect(await lines()).toHaveLength(before);
  });

  it('a mark that is sent is checked all the same', async () => {
    const wrong = await remove(library.extra, '000000000000', owner.session);
    expect(wrong.body.error.code).toBe('changed');
    const { mark } = (await preview(library.extra, owner.session)).body;
    expect((await remove(library.extra, mark, owner.session)).status).toBe(200);
  });
});

it('Carrel itself never does it unasked', async () => {
  const job = forPerson(ctx, { id: owner.id, role: 'owner' }, { kind: 'server', task: 'job' });
  await expect(removeEdition(job, library.extra)).rejects.toThrow('has to be asked about');
  expect(await isThere(library.extra)).toBe(true);
});

// The same for each of the others, by a token.
const replaced = () => ctx.sql`
  insert into files (edition_id, name, rel_path, size_bytes, mime, sha256, replaced_at)
  values (${library.audiobook}::uuid, 'one.mp3', 'one.mp3', 5, 'audio/mpeg', 'one', now())`;
describe.each([
  {
    operation: 'trashBook',
    request: () => ['DELETE', `/books/${library.book}`],
    id: () => library.book,
    tool: 'move_to_trash',
    prepare: async () => {},
  },
  {
    operation: 'restoreBook',
    request: () => ['POST', `/trash/${library.book}/restore`],
    id: () => library.book,
    tool: 'restore_from_trash',
    prepare: async () => {
      await shareBook(owner.ctx, library.book);
      await asOwner('DELETE', `/books/${library.book}`);
    },
  },
  {
    operation: 'deleteTrashedBook',
    request: () => ['DELETE', `/trash/${library.trashed}`],
    id: () => library.trashed,
    tool: 'delete_for_good',
    prepare: async () => {},
  },
  {
    operation: 'deleteReplacedAudio',
    request: () => ['DELETE', `/editions/${library.audiobook}/replaced`],
    id: () => library.audiobook,
    tool: 'remove_replaced_audio',
    prepare: replaced,
  },
])('$operation', ({ operation, request, id, tool, prepare }) => {
  beforeEach(async () => {
    await prepare();
  });
  const doIt = (mark?: string, bearer = owner.writeToken) => {
    const [method, url] = request();
    return ask(bearer, method!, url!, { mark });
  };

  it('only happens with a mark that fits, and Recent changes has it', async () => {
    const before = await rows();
    const { status, body } = await previewOf(operation, id());
    expect(status).toBe(200);
    expect(body).toMatchObject({ ask: true, effects: { operation } });
    const without = await doIt();
    expect(without).toMatchObject({ status: 409, body: { error: { code: 'not_agreed' } } });
    expect(without.body.error.preview).toEqual(body);
    expect((await doIt('000000000000')).body.error.code).toBe('changed');
    expect((await doIt(undefined, owner.readToken)).status).toBe(403);
    expect((await doIt(body.mark, other.writeToken)).status).toBe(404);
    expect(await rows()).toEqual(before);

    expect((await doIt(body.mark)).status).toBe(200);
    expect((await lines()).at(-1)).toMatchObject({ tool, summary: effectWords(body.effects).done });
  });

  it('no longer fits when the book has another name by then', async () => {
    const { mark } = (await previewOf(operation, id())).body;
    await ctx.sql`update books set title = 'Another name'`;
    expect((await doIt(mark)).body.error.code).toBe('changed');
  });

  it('changes nothing when its line can’t be written', async () => {
    const { mark } = (await previewOf(operation, id())).body;
    await ctx.sql`alter table token_activity add constraint no_lines check (false) not valid`;
    try {
      const before = await rows();
      expect((await doIt(mark)).status).toBe(500);
      expect(await rows()).toEqual(before);
    } finally {
      await ctx.sql`alter table token_activity drop constraint no_lines`;
    }
  });

  it('needs no mark in the app, and keeps no line', async () => {
    const before = (await lines()).length;
    expect((await doIt(undefined, owner.session)).status).toBe(200);
    expect(await lines()).toHaveLength(before);
  });
});

describe('sharing', () => {
  const both = () => [library.book, library.other];
  const setBooks = (shared: boolean, bookIds = both()) => ({
    operation: 'setBookSharing',
    url: '/books/sharing',
    input: { bookIds, shared },
    body: { bookIds, shared },
  });
  /** A file of the other person's on the owner's shared book, seen by everyone. */
  const theirs = async () => {
    await shareBook(owner.ctx, library.book);
    const id = await addTo(asOther, library.book, 'theirs.epub', 'Theirs');
    await shareEdition(other.ctx, id, true);
    return id;
  };
  const setHidden = (id: string, hidden: boolean) => ({
    operation: 'setEditionHidden',
    url: `/editions/${id}/hiding`,
    input: { id, hidden },
    body: { hidden },
  });
  const setShared = (id: string, shared: boolean) => ({
    operation: 'setEditionSharing',
    url: `/editions/${id}/sharing`,
    input: { id, shared },
    body: { shared },
  });
  /** A summary of the other person's on the owner's shared book, which they share or not. */
  const theirNote = async (shared: boolean) => {
    await shareBook(owner.ctx, library.book);
    const { id } = await note(other, library.ebook);
    if (shared) await shareDerived(other.ctx, id, true);
    return id;
  };
  const setNote = (what: 'shared' | 'hidden', id: string, on: boolean) => ({
    operation: what === 'shared' ? 'setDerivedSharing' : 'setDerivedHidden',
    url: `/derived/${id}/${what === 'shared' ? 'sharing' : 'hiding'}`,
    input: { id, [what]: on },
    body: { [what]: on },
  });
  type What = ReturnType<typeof setBooks | typeof setHidden | typeof setShared | typeof setNote>;
  const looks = async ({ operation, input }: What, bearer = owner.writeToken) =>
    (await ask(bearer, 'POST', '/preview', { body: { operation, input } })).body;
  const doIt = ({ url, body }: What, mark?: string, bearer = owner.writeToken) =>
    ask(bearer, 'PUT', url, { body, mark });
  const shared = async () =>
    (
      await ctx.sql<{ id: string }[]>`select id from books where shared_at is not null order by id`
    ).map((b) => b.id);
  const linesOf = (p: TestPerson) => ctx.sql<{ tool: string; summary: string; details: string }[]>`
    select tool, split_part(summary, E'\\n', 1) as summary, substring(summary from E'\\n(.*)') as details from token_activity where user_id = ${p.id}::uuid and tool like 'set_%' order by id`;

  it.each([
    ['sharing books', 'set_book_sharing', async () => [setBooks(true), owner] as const],
    [
      'stopping',
      'set_book_sharing',
      async () => {
        await theirs();
        return [setBooks(false, [library.book]), owner] as const;
      },
    ],
    [
      'hiding a file',
      'set_edition_sharing',
      async () => [setHidden(await theirs(), true), owner] as const,
    ],
    [
      'showing it',
      'set_edition_sharing',
      async () => {
        const id = await theirs();
        await hideEdition(owner.ctx, id, true);
        return [setHidden(id, false), owner] as const;
      },
    ],
    [
      'no longer sharing a file',
      'set_edition_sharing',
      async () => [setShared(await theirs(), false), other] as const,
    ],
    [
      'sharing a summary',
      'set_edition_sharing',
      async () => [setNote('shared', await theirNote(false), true), other] as const,
    ],
    [
      'no longer sharing it',
      'set_edition_sharing',
      async () => [setNote('shared', await theirNote(true), false), other] as const,
    ],
    [
      'hiding a summary',
      'set_edition_sharing',
      async () => [setNote('hidden', await theirNote(true), true), owner] as const,
    ],
    [
      'showing a summary',
      'set_edition_sharing',
      async () => {
        const id = await theirNote(true);
        await hideDerived(owner.ctx, id, true);
        return [setNote('hidden', id, false), owner] as const;
      },
    ],
  ])('%s only happens with a mark that fits, and has one line', async (_, tool, prepare) => {
    const [what, p] = await prepare();
    const before = await rows();
    const kept = (await linesOf(p)).length;
    const answer = await looks(what, p.writeToken);
    expect(answer).toMatchObject({ ask: true, effects: { operation: what.operation } });
    const without = await doIt(what, undefined, p.writeToken);
    expect(without).toMatchObject({ status: 409, body: { error: { code: 'not_agreed' } } });
    expect(without.body.error.preview).toEqual(answer);
    expect((await doIt(what, '000000000000', p.writeToken)).body.error.code).toBe('changed');
    expect((await doIt(what, answer.mark, p.readToken)).status).toBe(403);
    expect((await doIt(what, answer.mark, p.session)).body.error.code).toBe('changed');
    expect(await rows()).toEqual(before);

    // Neither does it happen when its line can't be written.
    await ctx.sql`alter table token_activity add constraint no_lines check (false) not valid`;
    try {
      expect((await doIt(what, answer.mark, p.writeToken)).status).toBe(500);
      expect(await rows()).toEqual(before);
    } finally {
      await ctx.sql`alter table token_activity drop constraint no_lines`;
    }

    expect((await doIt(what, answer.mark, p.writeToken)).status).toBe(200);
    const lines = (await linesOf(p)).slice(kept);
    expect(lines).toEqual([
      expect.objectContaining({ tool, summary: effectWords(answer.effects).done }),
    ]);
    // Sent once more, as when the answer got lost, it's done already.
    expect((await doIt(what, answer.mark, p.writeToken)).status).toBe(200);
    expect(await linesOf(p)).toHaveLength(kept + 1);
    expect(await looks(what, p.writeToken)).toMatchObject({ ask: false });
  });

  it('in the app needs no mark, and keeps no line', async () => {
    expect((await doIt(setBooks(true), undefined, owner.session)).body).toEqual({ failed: [] });
    expect(await shared()).toEqual(both().sort());
    expect(await linesOf(owner)).toEqual([]);
  });

  it('has the same mark in whatever order the books are named', async () => {
    const [a, b] = both();
    const { mark } = await looks(setBooks(true, [a!, b!, a!]));
    expect((await doIt(setBooks(true, [b!, a!]), mark)).body).toEqual({ failed: [] });
    expect((await linesOf(owner)).at(-1)).toMatchObject({
      summary: 'Shared 2 books with everyone',
      details: `“${MARK} Days by ${MARK} Author”\n“${MARK} Nights by ${MARK} Author”`,
    });
  });

  it('is only asked about books that aren’t so yet', async () => {
    await shareBook(owner.ctx, library.other);
    const { mark, effects } = await looks(setBooks(true));
    expect(effectWords(effects).title).toBe(`Share “${MARK} Nights by ${MARK} Author”?`);
    // (It's another question when that one stops being shared.)
    await stopSharingBook(owner.ctx, library.other);
    expect((await doIt(setBooks(true), mark)).body.error.code).toBe('changed');
    expect(await shared()).toEqual([]);
  });

  it('does nothing when one of the books is someone else’s', async () => {
    await shareBook(owner.ctx, library.book);
    const before = await rows();
    const mixed = setBooks(true, [library.book]);
    expect((await doIt(mixed, undefined, other.writeToken)).status).toBe(403);
    expect((await looks(mixed, other.writeToken)).error.code).toBe('forbidden');
    expect((await doIt(setBooks(true, [library.other]), undefined, other.writeToken)).status).toBe(
      404,
    );
    expect(await rows()).toEqual(before);
  });

  it('leaves out a book that changed after the others were done, and says which', async () => {
    const [first, second] = [library.other, library.book];
    const { mark } = await looks(setBooks(true));
    // The second gets another name together with the first being shared.
    await ctx.sql.unsafe(`
      create function rename_other() returns trigger language plpgsql as $$ begin
        update books set title = 'Another name' where id = '${second}'; return new; end $$;
      create trigger rename_other after insert on token_activity for each row execute function rename_other()`);
    try {
      const { status, body } = await doIt(setBooks(true), mark);
      expect({ status, body }).toEqual({ status: 200, body: { failed: [second] } });
    } finally {
      await ctx.sql.unsafe('drop function rename_other cascade');
    }
    expect(await shared()).toEqual([first]);
    const all = await linesOf(owner);
    expect(all).toHaveLength(1);
    expect(all[0]!.summary).toMatch(/^Shared “.*” with everyone$/);
    expect(all[0]!.summary).not.toContain('Another name');
  });

  it('says anew what it does when the only book changed just after it was looked at', async () => {
    const input = { bookIds: [library.book], shared: true };
    const { mark } = await previewChange(owner.ctx, { operation: 'setBookSharing', input });
    // It gets another name between looking at all of them and doing this one.
    let looked = false;
    const sql = new Proxy(ctx.sql, {
      get: (of, key) =>
        key !== 'begin'
          ? Reflect.get(of, key)
          : async (work: any) => {
              const done = await of.begin(work);
              if (!looked)
                await ctx.sql`update books set title = 'Another name' where id = ${library.book}::uuid`;
              looked = true;
              return done;
            },
    });
    const e = await shareBooks({ ...owner.ctx, sql }, input.bookIds, true, { mark }).catch(
      (e: unknown) => e as any,
    );
    expect(looked).toBe(true);
    expect(e).toMatchObject({ status: 409, code: 'changed', preview: { ask: true } });
    expect(e.preview.effects.books).toEqual([expect.objectContaining({ title: 'Another name' })]);
    expect(await shared()).toEqual([]);
    expect(await linesOf(owner)).toEqual([]);
    await shareBooks(owner.ctx, input.bookIds, true, { mark: e.preview.mark });
    expect(await shared()).toEqual([library.book]);
  });

  it('tells what is hidden in a book, and nothing of what only others know', async () => {
    const id = await theirs();
    await hideEdition(owner.ctx, id, true);
    await stopSharingBook(owner.ctx, library.other);
    const stop = setBooks(false, [library.book]);
    const was = await looks(stop);
    await addTo(asOther, library.book, 'draft.epub', 'Theirs alone');
    await note(other, library.extra, 'Theirs alone');
    expect(await looks(stop)).toEqual(was);
    await ctx.sql`update books set shared_at = null where id = ${library.book}::uuid`;
    const share = await looks(setBooks(true, [library.book]));
    expect(share.effects.books[0].hidden).toEqual([{ id, title: 'Theirs' }]);
    expect(JSON.stringify(share)).not.toContain('Theirs alone');
    expect(effectWords(share.effects).paragraphs.join('\n')).toContain(
      `“Theirs” in “${MARK} Nights by ${MARK} Author” stays hidden from others until you show it.`,
    );
  });
});

describe('a yes', () => {
  const books = () => [library.book, library.other];
  const setBooks = (shared: boolean) => ({
    operation: 'setBookSharing',
    input: { bookIds: books(), shared },
    send: ['PUT', '/books/sharing', { bookIds: books(), shared }] as const,
  });
  const setFile = (what: 'shared' | 'hidden', id: string, on: boolean) => ({
    operation: what === 'shared' ? 'setEditionSharing' : 'setEditionHidden',
    input: { id, [what]: on },
    send: [
      'PUT',
      `/editions/${id}/${what === 'shared' ? 'sharing' : 'hiding'}`,
      { [what]: on },
    ] as const,
  });
  const setNote = (what: 'shared' | 'hidden', id: string, on: boolean) => ({
    operation: what === 'shared' ? 'setDerivedSharing' : 'setDerivedHidden',
    input: { id, [what]: on },
    send: [
      'PUT',
      `/derived/${id}/${what === 'shared' ? 'sharing' : 'hiding'}`,
      { [what]: on },
    ] as const,
  });
  const trash = () => ({
    operation: 'trashBook',
    input: { id: library.book },
    send: ['DELETE', `/books/${library.book}`, undefined] as const,
  });
  type What = ReturnType<typeof setBooks | typeof setFile | typeof setNote | typeof trash>;
  const looks = async ({ operation, input }: What, p: TestPerson) =>
    (await ask(p.writeToken, 'POST', '/preview', { body: { operation, input } })).body;
  const doIt = ({ send: [method, url, body] }: What, p: TestPerson, mark: string) =>
    ask(p.writeToken, method, url, { body, mark });
  const theirs = async () => {
    await shareBook(owner.ctx, library.book);
    const id = await addTo(asOther, library.book, 'theirs.epub', 'Theirs');
    await shareEdition(other.ctx, id, true);
    return id;
  };

  it.each([
    [
      'sharing books',
      async () => [setBooks(true), owner, () => shareBooks(owner.ctx, books(), false)] as const,
    ],
    [
      'no longer sharing them',
      async () => {
        for (const id of books()) await shareBook(owner.ctx, id);
        return [setBooks(false), owner, () => shareBooks(owner.ctx, books(), true)] as const;
      },
    ],
    [
      'sharing a file',
      async () => {
        const id = await theirs();
        await shareEdition(other.ctx, id, false);
        return [
          setFile('shared', id, true),
          other,
          () => shareEdition(other.ctx, id, false),
        ] as const;
      },
    ],
    [
      'no longer sharing a file',
      async () => {
        const id = await theirs();
        return [
          setFile('shared', id, false),
          other,
          () => shareEdition(other.ctx, id, true),
        ] as const;
      },
    ],
    [
      'hiding a file',
      async () => {
        const id = await theirs();
        return [
          setFile('hidden', id, true),
          owner,
          () => hideEdition(owner.ctx, id, false),
        ] as const;
      },
    ],
    [
      'showing a file',
      async () => {
        const id = await theirs();
        await hideEdition(owner.ctx, id, true);
        return [
          setFile('hidden', id, false),
          owner,
          () => hideEdition(owner.ctx, id, true),
        ] as const;
      },
    ],
    [
      'sharing a summary',
      async () => {
        await shareBook(owner.ctx, library.book);
        const { id } = await note(other, library.ebook);
        return [
          setNote('shared', id, true),
          other,
          () => shareDerived(other.ctx, id, false),
        ] as const;
      },
    ],
    [
      'hiding a summary',
      async () => {
        await shareBook(owner.ctx, library.book);
        const { id } = await note(other, library.ebook);
        await shareDerived(other.ctx, id, true);
        return [
          setNote('hidden', id, true),
          owner,
          () => hideDerived(owner.ctx, id, false),
        ] as const;
      },
    ],
    [
      'moving a book to the trash',
      async () => [trash(), owner, () => restoreBook(owner.ctx, library.book)] as const,
    ],
    [
      'restoring a shared one',
      async () => {
        await shareBook(owner.ctx, library.book);
        await trashBook(owner.ctx, library.book);
        const restore = {
          operation: 'restoreBook',
          input: { id: library.book },
          send: ['POST', `/trash/${library.book}/restore`, undefined] as const,
        };
        return [restore, owner, () => trashBook(owner.ctx, library.book)] as const;
      },
    ],
  ])('to %s counts for one change', async (_, prepare) => {
    const [what, p, undo] = await prepare();
    const { mark } = await looks(what as What, p);
    expect((await doIt(what as What, p, mark)).status).toBe(200);
    await undo();
    const before = await rows();
    const again = await doIt(what as What, p, mark);
    expect(again).toMatchObject({ status: 409, body: { error: { code: 'changed' } } });
    expect(await rows()).toEqual(before);
    // Asked again, it can be done again.
    const next = again.body.error.preview;
    expect(next).toEqual(await looks(what as What, p));
    expect((await doIt(what as What, p, next.mark)).status).toBe(200);
  });

  it('counts for half a day at least, and not for longer than a day', async () => {
    const { mark } = await looks(trash(), owner);
    const now = Date.now();
    const HOUR = 3_600_000;
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(now + 24 * HOUR);
      const late = await doIt(trash(), owner, mark);
      expect(late).toMatchObject({ status: 409, body: { error: { code: 'changed' } } });
      expect(late.body.error.preview.mark).not.toBe(mark);
      vi.setSystemTime(now + 12 * HOUR);
      expect((await doIt(trash(), owner, mark)).status).toBe(200);
    } finally {
      vi.useRealTimers();
    }
  });
});

it('what others have on a shared book of their own doesn’t change the question about the trash', async () => {
  await shareBook(owner.ctx, library.book);
  const was = (await previewOf('trashBook', library.book)).body;
  await note(other, library.extra, 'Theirs alone');
  await addTo(asOther, library.book, 'theirs.epub', 'Theirs alone');
  expect((await previewOf('trashBook', library.book)).body).toEqual(was);
});

describe('when there is nothing to agree to', () => {
  it('a private book comes back without a mark', async () => {
    expect((await previewOf('restoreBook', library.trashed)).body.ask).toBe(false);
    const back = await ask(owner.writeToken, 'POST', `/trash/${library.trashed}/restore`);
    expect(back.status).toBe(200);
  });

  it('what is in the trash already is left there', async () => {
    const { mark } = (await previewOf('trashBook', library.book)).body;
    const trash = () => ask(owner.writeToken, 'DELETE', `/books/${library.book}`, { mark });
    expect((await trash()).status).toBe(200);
    const kept = (await lines()).length;
    expect((await trash()).status).toBe(200);
    expect(await lines()).toHaveLength(kept);
    expect((await previewOf('trashBook', library.book)).body).toMatchObject({
      ask: false,
      effects: { already: true },
    });
  });

  it('what is in the trash already goes when it would have, however it’s asked', async () => {
    const [moved, there] = [library.book, library.trashed];
    await ctx.sql`update books set deleted_at = '2026-01-02T12:00:00Z' where id = ${there}::uuid`;
    const [now, then] = [
      (await previewOf('trashBook', moved)).body.effects,
      (await previewOf('trashBook', there)).body.effects,
    ];
    expect(now.undo).toEqual({ how: 'restore', days: 30 });
    expect(then.undo).toEqual({ how: 'restore', deleteAfter: '2026-02-01T12:00:00.000Z' });
    const left = `“${MARK} Lost by ${MARK} Author” is already in the trash. You can restore it until February 1, 2026. Then it is permanently deleted.`;
    expect(effectWords(then)).toEqual({
      title: 'Already in the trash',
      paragraphs: [left],
      done: `“${MARK} Lost by ${MARK} Author” is already in the trash`,
      which: [],
    });
    const words = effectWords([then, now]);
    expect(words).toMatchObject({ ...effectWords(now), paragraphs: expect.any(Array) });
    expect(words.paragraphs).toEqual([...effectWords(now).paragraphs, left]);
  });

  it('no older audio is no failure, keeps no line and changes nothing', async () => {
    const url = `/editions/${library.audiobook}/replaced`;
    // (Also not to the same: the version of the row says so.)
    const row = () => ctx.sql`
      select e.xmin::text, b.folder from editions e join books b on b.id = e.book_id where e.id = ${library.audiobook}::uuid`;
    const before = [await rows(), await row()] as const;
    const about = path.join(ctx.config.libraryDir, before[1][0]!.folder, 'book.json');
    await rm(about, { force: true });
    const heard = await whoHears('edition_changed', async () => {
      expect((await ask(owner.writeToken, 'DELETE', url)).status).toBe(200);
    });
    expect(heard).toEqual([]);
    expect([await rows(), await row()]).toEqual(before);
    expect(existsSync(about)).toBe(false);
  });
});

it('a token can look in the trash with Full access only, and can’t empty it', async () => {
  expect((await ask(owner.writeToken, 'GET', '/trash')).status).toBe(200);
  expect((await ask(owner.readToken, 'GET', '/trash')).status).toBe(403);
  expect((await ask(owner.writeToken, 'DELETE', '/trash')).status).toBe(403);
});

describe('a second copy that needs a look', () => {
  const doubt = async () => {
    const [n] = await ctx.sql<{ id: string }[]>`
      insert into needs_look ${ctx.sql({
        user_id: owner.id,
        kind: 'duplicate',
        title: 'Doubt',
        reason: 'Why',
        source_label: 'Sources',
        book_id: library.book,
        edition_id: library.extra,
      } as never)} returning id`;
    return n!.id;
  };
  const settleIt = (id: string, action: string) =>
    ask(owner.session, 'POST', `/needs-a-look/${id}`, { body: { action } });

  it('can answer that it can’t be done, and the API says so', async () => {
    const { paths } = (await (await app.request('/api/openapi.json')).json()) as any;
    expect(Object.keys(paths['/api/v1/needs-a-look/{id}'].post.responses)).toContain('409');
  });

  it('is removed and settled together', async () => {
    const id = await doubt();
    expect((await settleIt(id, 'merge')).status).toBe(200);
    expect(await isThere(library.extra)).toBe(false);
    expect(await ctx.sql`select 1 from needs_look where id = ${id}::uuid`).toHaveLength(0);
  });

  it('stays when it was settled in another way meanwhile', async () => {
    const id = await doubt();
    expect((await settleIt(id, 'dismiss')).status).toBe(200);
    const late = await settleIt(id, 'merge');
    expect(late).toMatchObject({ status: 409, body: { error: { code: 'settled' } } });
    expect(await isThere(library.extra)).toBe(true);
  });
});

describe('an edition that went to a book of its own', () => {
  /** `library.extra` there, with another file so that it can be removed. */
  const apart = async () => {
    const { id } = await separateEdition(owner.ctx, library.extra);
    await addTo(asOwner, id, 'more.epub', 'More');
    return id;
  };
  const about = (title: string, scope: DerivedScope, sources: string[]) =>
    createDerived(owner.ctx, library.book, {
      kind: 'summary',
      title,
      scope,
      sources,
      format: 'markdown',
      body: 'Made up.',
      provenance: { madeBy: 'owner' },
    });
  /** What the API says about a note, and what is stored. */
  const told = async (id: string) => {
    const { bookId, scope, sources } = await getDerived(owner.ctx, id);
    return { bookId, scope, sources };
  };
  const stored = async (id: string) =>
    (await ctx.sql`select scope, sources from derived_items where id = ${id}::uuid`)[0];
  /** A note that names the edition everywhere it can, in the book that it isn't in any more. */
  const leftover = async () => {
    const book = await apart();
    const { id } = await about('Left behind', {}, [library.ebook]);
    await ctx.sql`update derived_items set sources = ${[library.extra, library.ebook]}::uuid[],
      scope = ${ctx.sql.json({ editionId: library.extra, start: { editionId: library.extra } })} where id = ${id}::uuid`;
    return { id, book };
  };

  it('no note leads from one of the two books to the other, until they are joined again', async () => {
    const { extra, ebook, book } = library;
    const [atExtra, atEbook] = [
      { editionId: extra, para: 3 },
      { editionId: ebook, para: 5 },
    ];
    const one = { editionId: ebook, start: atExtra, end: atEbook, chapter: 'One' };
    const two = { editionId: extra, start: atExtra, end: atEbook };
    const stays = await about('About the one that stays', one, [extra, ebook]);
    const goes = await about('About the one that goes', two, [ebook, extra]);
    const to = await apart();
    expect(await told(stays.id)).toEqual({
      bookId: book,
      scope: { editionId: ebook, end: atEbook, chapter: 'One' },
      sources: [ebook],
    });
    expect(await told(goes.id)).toEqual({
      bookId: to,
      scope: { editionId: extra, start: atExtra },
      sources: [extra],
    });
    // Neither a new version nor a new name forgets the rest.
    for (const { id } of [stays, goes]) {
      await addDerivedVersion(owner.ctx, id, {
        format: 'markdown',
        body: 'Better.',
        provenance: { madeBy: 'owner' },
      });
      await patchDerived(owner.ctx, id, { title: 'Better' });
    }
    await mergeBooks(owner.ctx, to, book);
    expect(await told(stays.id)).toEqual({ bookId: book, scope: one, sources: [extra, ebook] });
    expect(await told(goes.id)).toEqual({ bookId: book, scope: two, sources: [ebook, extra] });
  });

  it('goes with the notes that show only it, also when they name another one', async () => {
    const { id } = await about('From both', {}, [library.extra, library.ebook]);
    await apart();
    const { id: to } = await separateEdition(owner.ctx, library.ebook);
    expect(await told(id)).toEqual({ bookId: to, scope: {}, sources: [library.ebook] });
  });

  it('is removed with a note about it, but not with one that only begins or ends in it', async () => {
    const { extra, ebook } = library;
    const begins = { editionId: ebook, start: { editionId: extra }, end: { editionId: ebook } };
    const note = await about('Begins in it', begins, [ebook]);
    const gone = await about('About it', { editionId: extra, start: { editionId: ebook } }, []);
    const { body } = await preview(extra);
    expect(body.effects.lost.notes.map((n: { id: string }) => n.id)).toEqual([gone.id]);
    expect((await remove(extra, body.mark)).status).toBe(200);
    const left = { scope: { editionId: ebook, end: { editionId: ebook } }, sources: [ebook] };
    expect(await told(note.id)).toMatchObject(left);
    expect(await stored(note.id)).toEqual(left);
    // What the API says it's about is what the next question names.
    const next = (await preview(ebook)).body.effects.lost.notes;
    expect(next.map((n: { id: string }) => n.id)).toContain(note.id);
  });

  it('a note names only editions of its book, however their ids are written', async () => {
    const { extra, ebook, book } = library;
    const loud = ebook.toUpperCase();
    const at = { editionId: loud, start: { editionId: loud }, end: { editionId: loud } };
    const quiet = { editionId: ebook, start: { editionId: ebook }, end: { editionId: ebook } };
    const { id } = await about('Loud', at, [ebook]);
    expect(await stored(id)).toEqual({ scope: quiet, sources: [ebook] });
    // (One that was saved like that before.)
    await ctx.sql`update derived_items set scope = ${ctx.sql.json(at)} where id = ${id}::uuid`;
    expect(await told(id)).toEqual({ bookId: book, scope: quiet, sources: [ebook] });
    expect((await preview(ebook)).body.effects.lost.notes).toContainEqual({
      id,
      title: 'Loud',
      kind: 'summary',
    });
    await apart();
    for (const elsewhere of [extra, 'nothing'])
      for (const scope of [
        { editionId: elsewhere },
        { start: { editionId: elsewhere } },
        { end: { editionId: elsewhere } },
      ])
        await expect(about('Elsewhere', scope, [])).rejects.toMatchObject({ code: 'bad_source' });
  });

  it('is removed without a note in the old book, also when that still names it', async () => {
    const { id, book } = await leftover();
    expect(await getDerived(owner.ctx, id)).toMatchObject({ sources: [library.ebook], scope: {} });
    const { body } = await preview(library.extra);
    expect(body.effects.book.id).toBe(book);
    expect(body.effects.lost.notes).toEqual([]);
    await addDerivedVersion(owner.ctx, id, {
      format: 'markdown',
      body: 'Better.',
      provenance: { madeBy: 'owner' },
    });
    expect((await remove(library.extra, body.mark)).status).toBe(200);
    expect(await getDerived(owner.ctx, id)).toMatchObject({ body: 'Better.', versions: 2 });
  });

  it('is removed without waiting for anything in the old book', async () => {
    const { id } = await leftover();
    let removing: Promise<unknown> | undefined;
    let how = '';
    await ctx.sql.begin(async (tx) => {
      await tx`select 1 from derived_items where id = ${id}::uuid for update`;
      removing = removeEdition(owner.ctx, library.extra);
      how = await Promise.race([
        removing.then(() => 'went ahead'),
        waiting(1).then(() => 'waited'),
      ]);
    });
    await removing;
    expect(how).toBe('went ahead');
  });
});

describe('the cover an edition had as a book of its own', () => {
  const covers = async () =>
    (
      await ctx.sql`select 1 from editions where book_id = ${library.book}::uuid and was_book->'cover'->>'lg' is not null`
    ).length;

  it('goes with the last of its files', async () => {
    await addTo(asOwner, library.other, 'second.epub', 'Second');
    await mergeBooks(owner.ctx, library.other, library.book);
    const came = await ctx.sql<{ id: string }[]>`
      select id from editions where book_id = ${library.book}::uuid and was_book is not null`;
    expect(came).toHaveLength(2);
    expect(await covers()).toBe(2);
    for (const { id } of came) {
      await removeEdition(owner.ctx, id);
      await settle();
      await filesAreRight();
    }
  });
});

describe('while an edition is being removed', () => {
  /** Something else that begins once the question is worked out: whether it waited for the end, and how it ended. */
  const meanwhile = async (
    work: () => Promise<unknown>,
    remover: () => Promise<unknown> = () => removeEdition(owner.ctx, library.extra),
  ) => {
    let removing: Promise<unknown> | undefined;
    let other: Promise<unknown> | undefined;
    let how = '';
    await ctx.sql.begin(async (tx) => {
      // (What is taken away first.)
      await tx`select 1 from files where edition_id = ${library.extra}::uuid for update`;
      removing = remover();
      await waiting(1);
      other = work().catch((e: unknown) => e);
      how = await Promise.race([other.then(() => 'went ahead'), waiting(2).then(() => 'waited')]);
    });
    await removing;
    expect(await isThere(library.extra)).toBe(false);
    return { how, ended: await other };
  };

  it('its name stays what they were told', async () => {
    const rename = () => patchEdition(owner.ctx, library.extra, { title: 'Another name' });
    expect((await meanwhile(rename)).how).toBe('waited');
  });

  it('and so do the names of the notes that go with it', async () => {
    const { id } = await note(owner, library.extra);
    const rename = () => patchDerived(owner.ctx, id, { title: 'Another name' });
    expect((await meanwhile(rename)).how).toBe('waited');
  });

  it('the token stays as it is', async () => {
    const { mark } = (await preview(library.extra)).body;
    const onlyRead = async () => {
      await ctx.sql`update access_tokens set scope = 'read' where user_id = ${owner.id}::uuid`;
    };
    const removal = async () =>
      expect(await remove(library.extra, mark)).toMatchObject({ status: 200 });
    expect((await meanwhile(onlyRead, removal)).how).toBe('waited');
  });

  it('choosing which one opens waits, and both go through', async () => {
    await patchEdition(owner.ctx, library.extra, { preferred: true });
    const choose = () => patchEdition(owner.ctx, library.audiobook, { preferred: true });
    const { how, ended } = await meanwhile(choose);
    expect(how).toBe('waited');
    expect(ended).toMatchObject({ id: library.audiobook, preferred: true });
  });

  it('it can’t be chosen any more', async () => {
    const choose = () => patchEdition(owner.ctx, library.extra, { preferred: true });
    expect((await meanwhile(choose)).ended).toMatchObject({ code: 'not_found' });
  });

  it('a first place in it is told that it isn’t there', async () => {
    await ctx.sql`delete from progress where edition_id = ${library.extra}::uuid`;
    const { how, ended } = await meanwhile(() =>
      ask(owner.session, 'PUT', `/progress/${library.extra}`, {
        body: place(library.extra, 0.2),
      }),
    );
    expect(how).toBe('waited');
    expect(ended).toMatchObject({ status: 404, body: { error: { code: 'not_found' } } });
  });
});

it.each([
  ['removing it', () => removeEdition(owner.ctx, library.extra)],
  ['choosing it', () => patchEdition(owner.ctx, library.extra, { preferred: true })],
])('%s lets go of a book that the edition just left', async (_what, work) => {
  const [from, to] = [library.book, library.other];
  let late: Promise<unknown> | undefined;
  let next: Promise<unknown> | undefined;
  await ctx.sql.begin(async (tx) => {
    await tx`select 1 from books where id = ${from}::uuid for update`;
    late = work().catch((e: unknown) => e);
    await waiting(1);
    // Someone else who has the book it goes to, and needs the one it leaves.
    next = ctx.sql.begin(async (another) => {
      await another`select 1 from books where id = ${to}::uuid for update`;
      await another`select 1 from books where id = ${from}::uuid for update`;
    });
    next.catch(() => {});
    await waiting(2);
    // (Without the check of the book it goes to, which would wait for them.)
    await tx`set local session_replication_role = replica`;
    await tx`update editions set book_id = ${to}::uuid where id = ${library.extra}::uuid`;
  });
  await next;
  expect(await late).not.toBeInstanceOf(Error);
});
