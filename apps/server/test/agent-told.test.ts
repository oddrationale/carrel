/**
 * What an agent tells the user before something is lost, or seen by others, is what then happens. And a file that
 * they weren't asked about is never there for others by surprise.
 */
import { execFileSync } from 'node:child_process';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vite-plus/test';
import { removeReplacedAudio } from '../src/services/editions.js';
import { runLibraryJob } from '../src/services/library-jobs.js';
import { shareBook, stopSharingBook } from '../src/services/sharing.js';
import {
  agentAgrees,
  agentSays,
  app,
  asOther,
  asOwner,
  codeIn,
  connectAs,
  ctx,
  everyRow,
  library,
  ORIGIN,
  owner,
  reset,
  sendEpub,
  startWorld,
  stopWorld,
  use,
} from './access-world.js';
import { gather, inTurn } from './added-world.js';
import { MARK, sound } from './full-library.js';
import { epub } from './make-epub.js';
import { system } from './people.js';

beforeAll(() => startWorld('agent_told'));
afterAll(stopWorld);
beforeEach(reset);

const NIGHTS = `“${MARK} Nights by ${MARK} Author”`;
const DAYS = `“${MARK} Days by ${MARK} Author”`;

const says = (tool: string, args: Record<string, unknown> = {}) => agentSays(owner, tool, args);
const agreed = (tool: string, args: Record<string, unknown>) => agentAgrees(owner, tool, args);
const asked = async (tool: string, args: Record<string, unknown>): Promise<string> => {
  const { text } = await use(await connectAs(owner.writeToken), tool, args);
  expect(text).toMatch(/^Nothing was changed/);
  return text;
};
const rows = async () => {
  const { access_tokens: _a, sessions: _s, ...all } = await everyRow();
  return all;
};
/** The yes to what was asked before no longer counts, and nothing happens. */
async function counted(tool: string, args: Record<string, unknown>, words: string) {
  const before = await rows();
  const again = await asked(tool, { ...args, code: codeIn(words) });
  expect(again).toMatch(/^Nothing was changed: this code/);
  expect(await rows()).toEqual(before);
  return again;
}
const lastChange = async () => (await asOwner('GET', '/access-tokens/activity')).items[0];
const editionsFor = async (as: typeof asOwner, book: string): Promise<any[]> =>
  (await as('GET', `/books/${book}`)).editions;
const send = async (name: string, bytes: Buffer) =>
  (await asOwner('POST', `/uploads?name=${encodeURIComponent(name)}`, bytes)).id as string;

/** A cover. */
const picture = () =>
  execFileSync('ffmpeg', [
    '-v',
    'error',
    '-f',
    'lavfi',
    '-i',
    'color=red:size=400x600',
    '-frames:v',
    '1',
    '-f',
    'mjpeg',
    '-',
  ]);

describe('a file that an agent adds', () => {
  /** Only the owner sees it, the answer says how others can, and that asks. */
  async function isHidden(book: string, title: string, said: string) {
    expect((await editionsFor(asOther, book)).map((e) => e.title)).not.toContain(title);
    const e = (await editionsFor(asOwner, book)).find((x) => x.title === title);
    expect(e).toMatchObject({ hidden: true });
    expect(said).toContain('it’s hidden: only the user sees it');
    expect(said).toContain(`set_edition_sharing with edition_id: ${e.id} and to: show`);
    const show = { edition_id: e.id, to: 'show' };
    const words = await asked('set_edition_sharing', show);
    expect(words).toMatch(/Everyone who sees the book will see “.*”, and can read/);
    expect(words).toContain('You can’t hide it by itself again');
    expect(await agreed('set_edition_sharing', show)).toMatch(/^Everyone here sees it now\./);
    expect((await editionsFor(asOther, book)).map((x) => x.title)).toContain(title);
  }

  it('as a book and joins one that the user shares is hidden until they show it', async () => {
    const first = await sendEpub(asOwner, 'Workbook');
    const { id } = (await asOwner('POST', '/books', { files: [first] })).book;
    await shareBook(owner.ctx, id);
    const seen = await asOther('GET', `/books/${id}`);
    const upload = await send(
      'Workbook.epub',
      epub('Workbook', 'Pip', ['Something private.'], picture()),
    );
    const said = await says('add_book', { upload_ids: [upload] });
    expect(said).toContain('already in the library');
    const [e] = await ctx.sql<{ id: string }[]>`
      update editions set title = 'Second' where book_id = ${id}::uuid and hidden_at is not null returning id`;
    expect(e).toBeDefined();
    // Nothing of it is on the book for others: no file, no words to find, no cover or date.
    const { editions, ...book } = await asOther('GET', `/books/${id}`);
    expect({ editions, ...book }).toEqual(seen);
    expect((await asOther('GET', '/search?q=private')).passages).toEqual([]);
    await isHidden(id, 'Second', said);
  });

  it('is hidden when the user shares the book before it is there', async () => {
    const files = [{ upload_id: await sendEpub(asOwner, 'New') }];
    const args = { book_id: library.book, files, title: 'Early' };
    const [, said] = await inTurn(
      () => shareBook(owner.ctx, library.book),
      () => says('add_edition', args),
    );
    await isHidden(library.book, 'Early', String(said));
  });

  /** So many files that the worker adds them. */
  const many = async () =>
    Promise.all(
      Array.from({ length: 11 }, async (_, i) => ({
        upload_id: await send(`${i}.mp3`, sound(ctx.config.workDir, MARK)),
      })),
    );
  const jobIn = (said: string) => /job_id: (\S+)/.exec(said)![1]!;

  it('is hidden when the worker adds it after the user shared the book', async () => {
    const share = { book_ids: [library.book], shared: true };
    const words = await asked('set_book_sharing', share);
    const args = { book_id: library.book, files: await many(), title: 'Aloud' };
    const job_id = jobIn(await says('add_edition', args));
    await says('set_book_sharing', { ...share, code: codeIn(words) });
    await runLibraryJob(system(ctx), job_id);
    await isHidden(library.book, 'Aloud', await says('job_status', { job_id }));
  });

  it('is there for everyone when the user agreed to that, also when the worker adds it', async () => {
    await shareBook(owner.ctx, library.book);
    const args = { book_id: library.book, files: await many(), title: 'Aloud' };
    const job_id = jobIn(await agreed('add_edition', args));
    await runLibraryJob(system(ctx), job_id);
    expect(await says('job_status', { job_id })).toContain('everyone on this server sees');
    expect((await editionsFor(asOther, library.book)).map((e) => e.title)).toContain('Aloud');
  });

  it('is hidden with a token of its own too, and not when the person adds it in the app', async () => {
    await shareBook(owner.ctx, library.book);
    const add = async (as: string, title: string) => {
      const upload = await sendEpub(asOwner, title);
      const res = await app.request(`${ORIGIN}/api/v1/books/${library.book}/editions`, {
        method: 'POST',
        headers: { authorization: `Bearer ${as}`, 'content-type': 'application/json' },
        body: JSON.stringify({ files: [{ upload }], title }),
      });
      expect(res.status).toBe(201);
    };
    await add(owner.writeToken, 'By a script');
    await add(owner.session, 'By hand');
    const seen = (await editionsFor(asOther, library.book)).map((e) => e.title);
    expect(seen).toContain('By hand');
    expect(seen).not.toContain('By a script');
  });
});

describe('removing an edition', () => {
  const provenance = { madeBy: 'owner' };
  const outline = (body = '{}') =>
    asOwner('POST', `/books/${library.book}/derived`, {
      kind: 'outline',
      title: 'Bones',
      format: 'json',
      body,
      scope: { editionId: library.ebook, chapter: 'One' },
      provenance,
    });
  const args = () => ({ edition_id: library.ebook });

  it('names everything that goes with it, of any format', async () => {
    const { id } = await outline();
    expect(await asked('remove_edition', args())).toContain('“Bones” (Outline)');
    await agreed('remove_edition', args());
    await expect(asOwner('GET', `/derived/${id}`)).rejects.toThrow('404');
  });

  it('asks again when something was made for it since, or got another version', async () => {
    const { id } = await outline();
    let words = await asked('remove_edition', args());
    await asOwner('POST', `/derived/${id}/versions`, { format: 'json', body: '[]', provenance });
    words = await counted('remove_edition', args(), words);
    await asOwner('DELETE', `/derived/${id}`);
    words = await counted('remove_edition', args(), words);
    await outline();
    expect(await counted('remove_edition', args(), words)).toContain('“Bones”');
  });

  it('counts a read-along with a hidden edition too', async () => {
    await ctx.sql`update editions set hidden_at = now() where id = ${library.audiobook}::uuid`;
    for (const tool of ['remove_edition', 'separate_edition'])
      expect(await asked(tool, args())).toMatch(
        new RegExp(`read-along with “${MARK} Nights by ear”`),
      );
  });
});

describe('when others take along what they added', () => {
  const stop = () => ({ book_ids: [library.book], shared: false });
  const ANY =
    'If a file of yours is synced for read-along with one that someone else added, that read-along is deleted for good.';
  const OWN = `That goes for “${MARK} Nights by ear” in ${NIGHTS}.`;

  it('the user hears which of their files loses its read-along', async () => {
    const { pairs } = await gather();
    const words = await asked('set_book_sharing', stop());
    expect(words).toContain(`${ANY} `);
    expect(words).toContain(OWN);
    await agreed('set_book_sharing', stop());
    expect(await ctx.sql`select 1 from derived_items where id = ${pairs.owners}::uuid`).toEqual([]);
  });

  it('they hear it before the book goes into a private one too', async () => {
    await gather();
    const words = await asked('move_into_book', {
      book_id: library.other,
      from_book_ids: [library.book],
    });
    expect(words).toContain(ANY);
    expect(words).toContain(OWN);
  });

  it('one that was made since is asked about', async () => {
    const { copy, pairs } = await gather();
    await asOwner('DELETE', `/derived/${pairs.owners}`);
    const words = await asked('set_book_sharing', stop());
    expect(words).not.toContain(OWN);
    await asOwner('PUT', `/editions/${library.audiobook}/alignment`, {
      ebookEditionId: copy,
      granularity: 'paragraph',
      coverage: 1,
      spans: [{ href: 'c1.xhtml', para: 0, startMs: 0, endMs: 900 }],
      provenance: { madeBy: 'owner' },
    });
    expect(await counted('set_book_sharing', stop(), words)).toContain(OWN);
  });

  it('nothing says what someone has to themselves', async () => {
    await shareBook(owner.ctx, library.book);
    const nobody = await asked('set_book_sharing', stop());
    const { copy, audio } = await gather();
    for (const e of [copy, audio])
      await asOther('PUT', `/editions/${e}/sharing`, { shared: false });
    const words = (s: string) => s.replace(/code: .*/, '');
    expect(words(await asked('set_book_sharing', stop()))).toBe(words(nobody));
  });
});

describe('moving books into another', () => {
  const add = async (title: string) =>
    (await asOwner('POST', '/books', { files: [await sendEpub(asOwner, title)] })).book
      .id as string;

  it('names every book, and who will see each', async () => {
    const [open, own] = [await add('Open'), await add('Own')];
    for (const b of [open, library.book]) await shareBook(owner.ctx, b);
    const words = await asked('move_into_book', {
      book_id: library.book,
      from_book_ids: [open, own],
    });
    expect(words).toContain(`2 books become part of ${NIGHTS}, and stop being books of their own:`);
    expect(words).toContain('\n“Open by Pip” · everyone here sees it already\n');
    expect(words).toContain('\n“Own by Pip” · everyone here will see it\n');
    expect(words).toContain(`so they will see “Own” too.`);
    const back = await asked('move_into_book', {
      book_id: library.other,
      from_book_ids: [open, own],
    });
    expect(back).toContain('\n“Open by Pip” · only you will see it\n');
    expect(back).toContain('\n“Own by Pip” · only you see it\n');
  });

  it('says what comes back out with a file, and that is so', async () => {
    const own = await add('Own');
    await says('save_notes', {
      book_id: own,
      kind: 'summary',
      title: 'All of it',
      markdown: 'Short.',
    });
    await says('add_cards', { book_id: own, cards: [{ question: 'Who?', answer: 'Pip' }] });
    const said = await says('move_into_book', { book_id: library.book, from_book_ids: [own] });
    expect(said).toContain(
      `The notes made only from that file go with it. Other notes and the flashcards stay with “${MARK} Nights”, and the book is on no shelf then.`,
    );
    const e = (await editionsFor(asOwner, library.book)).find((x) => x.title === 'Own');
    const out = /book_id: (\S+)/.exec(await says('separate_edition', { edition_id: e.id }))![1]!;
    const book = await asOwner('GET', `/books/${out}`);
    expect(book.derived.map((d: any) => d.title)).toEqual(['All of it']);
    expect(book.deck.total).toBe(0);
    expect(book.shelves).toEqual([]);
  });

  it('says which shelves they leave, and Recent changes keeps that', async () => {
    const from = { book_id: library.other, from_book_ids: [library.book] };
    const shared = await asOwner('POST', '/shelves', { name: 'For all', shared: true });
    await shareBook(owner.ctx, library.book);
    await asOwner('POST', `/shelves/${shared.id}/books`, { bookId: library.book });
    const own = `the shelf “${MARK} shelf”`;
    expect(await asked('move_into_book', from)).toContain(
      `${NIGHTS} leaves ${own}, the shared shelf “For all”.`,
    );
    const same = { ...from, as: 'same_book' };
    const words = await asked('move_into_book', same);
    expect(words).toContain(`${DAYS} takes the place of ${NIGHTS} on ${own}.`);
    expect(words).toContain(`${NIGHTS} leaves the shared shelf “For all”.`);
    // Without a question it's in the answer.
    await stopSharingBook(owner.ctx, library.book);
    expect(await says('move_into_book', from)).toContain(`${NIGHTS} leaves ${own}.`);
    expect((await lastChange()).summary).toContain(`${NIGHTS} leaves ${own}.`);
    expect((await asOwner('GET', `/books/${library.other}`)).shelves).toEqual([]);
  });
});

it('doesn’t say that removing older audio failed once it’s done', async () => {
  await ctx.sql`
    insert into files (edition_id, name, rel_path, size_bytes, mime, sha256, replaced_at)
    values (${library.audiobook}::uuid, 'one.mp3', 'one.mp3', 5, 'audio/mpeg', 'one', now())`;
  // After its transaction nothing can be looked up any more.
  const sql = new Proxy(owner.ctx.sql, {
    apply: () => {
      throw new Error('The database is gone.');
    },
  });
  const e = await removeReplacedAudio({ ...owner.ctx, sql }, library.audiobook);
  expect(e.id).toBe(library.audiobook);
  expect(e.replacedFiles ?? []).toEqual([]);
});
