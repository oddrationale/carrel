/**
 * What an agent does only once its person agreed, by the API: the facts of a preview, the mark that goes with them, and
 * the line in Recent changes, which is saved with the change or not at all. (The same through the agent tools:
 * agent-books.test.ts and agent-told.test.ts.)
 */
import { API_LEVEL, API_LEVEL_HEADER, effectWords } from '@carrel/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vite-plus/test';
import { forPerson } from '../src/services/context.js';
import { createDerived, patchDerived } from '../src/services/derived.js';
import { patchEdition, removeEdition } from '../src/services/editions.js';
import { shareBook } from '../src/services/sharing.js';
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
import { addTo, inTurn, place, waiting } from './added-world.js';
import { MARK } from './full-library.js';
import type { TestPerson } from './people.js';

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
const preview = (id: string, bearer = owner.writeToken) =>
  ask(bearer, 'POST', '/preview', { body: { operation: 'deleteEdition', input: { id } } });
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
    // The app gets the same.
    expect((await preview(library.ebook, owner.session)).body).toEqual(body);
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

describe('while an edition is being removed', () => {
  /** Something else that begins once the question is worked out: whether it waited for the end, and how it ended. */
  const meanwhile = async (work: () => Promise<unknown>) => {
    let removing: Promise<unknown> | undefined;
    let other: Promise<unknown> | undefined;
    let how = '';
    await ctx.sql.begin(async (tx) => {
      // (What is taken away first.)
      await tx`select 1 from files where edition_id = ${library.extra}::uuid for update`;
      removing = removeEdition(owner.ctx, library.extra);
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
