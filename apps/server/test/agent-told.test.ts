/**
 * What an agent tells the user before something is lost, or seen by others, is what then happens. And a file that
 * they weren't asked about is never there for others by surprise.
 */
import { execFileSync } from 'node:child_process';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import { removeReplacedAudio } from '../src/services/editions.js';
import { resumeLibraryJobs, runLibraryJob } from '../src/services/library-jobs.js';
import { hideEdition, shareBook, stopSharingBook } from '../src/services/sharing.js';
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
  short,
} from './access-world.js';
import { gather, inTurn } from './added-world.js';
import { MARK, sound } from './full-library.js';
import { epub } from './make-epub.js';
import { system, withAccess } from './people.js';
import { idIn } from './id-in.js';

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
    expect(said).toContain('The user shares this book, but only they see the new file.');
    expect(said).toContain(`set_sharing with edition_id: ${short(e.id)} and shared: true`);
    const show = { edition_id: e.id, shared: true };
    const words = await asked('set_sharing', show);
    expect(words).toMatch(
      /Everyone who sees the book will be able to read, listen to and download “/,
    );
    expect(words).toContain('You can hide it again at any time.');
    expect(await agreed('set_sharing', show)).toMatch(/^Everyone can see it now\./);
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
    const said = await says('add_book', { files: [{ upload_id: upload }], origin: 'user_file' });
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
      () => says('add_book', { origin: 'made', ...args }),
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
    const words = await asked('set_sharing', share);
    const args = { book_id: library.book, files: await many(), title: 'Aloud' };
    const job_id = jobIn(await says('add_book', { origin: 'made', ...args }));
    await says('set_sharing', { ...share, code: codeIn(words) });
    await runLibraryJob(system(ctx), job_id);
    await isHidden(library.book, 'Aloud', await says('job_status', { job_id }));
  });

  it('is there for everyone when the user agreed to that, also when the worker adds it', async () => {
    await shareBook(owner.ctx, library.book);
    const all = { share_with_everyone: true };
    const args = { book_id: library.book, files: await many(), title: 'Aloud', ...all };
    const job_id = jobIn(await agreed('add_book', { origin: 'made', ...args }));
    await runLibraryJob(system(ctx), job_id);
    expect(await says('job_status', { job_id })).toContain('everyone on this server sees');
    expect((await editionsFor(asOther, library.book)).map((e) => e.title)).toContain('Aloud');
  });

  /** A job as the version before left it, half done: nothing on it says whether anyone was asked. */
  async function oldJob(work: Record<string, unknown>, joins = library.book): Promise<string> {
    const [j] = await ctx.sql<{ id: string }[]>`
      insert into jobs (kind, status, label, payload, user_id, book_id) values ('import', 'running', 'Adding a file',
        ${ctx.sql.json({ work, tries: 1 } as never)}, ${owner.id}::uuid, ${library.book}::uuid) returning id`;
    await shareBook(owner.ctx, joins);
    await resumeLibraryJobs(system(ctx));
    await runLibraryJob(system(ctx), j!.id);
    return j!.id;
  }

  it('is hidden when a job from the version before adds it', async () => {
    const provenance = { madeBy: 'owner' };
    const files = [{ upload: await sendEpub(asOwner, 'New') }];
    const req = { files, provenance, title: 'Early' };
    const job_id = await oldJob({ op: 'add_edition', bookId: library.book, req });
    await isHidden(library.book, 'Early', await says('job_status', { job_id }));
  });

  it('is hidden when such a job adds a book that joins a shared one', async () => {
    const first = await sendEpub(asOwner, 'Workbook');
    const { id } = (await asOwner('POST', '/books', { files: [first] })).book;
    const file = epub('Workbook', 'Pip', ['Another.']);
    const req = {
      files: [await send('again.epub', file)],
      provenance: { madeBy: 'owner' },
      label: 'files you added',
    };
    const job_id = await oldJob({ op: 'add_book', req }, id);
    await ctx.sql`update editions set title = 'Again' where id = ${job_id}::uuid`;
    await isHidden(id, 'Again', await says('job_status', { job_id }));
  });

  it('is hidden with a token of its own too, and in the app unless the person shares it', async () => {
    await shareBook(owner.ctx, library.book);
    const add = async (as: string, title: string, share?: boolean) => {
      const upload = await sendEpub(asOwner, title);
      const res = await app.request(`${ORIGIN}/api/v1/books/${library.book}/editions`, {
        method: 'POST',
        headers: { authorization: `Bearer ${as}`, 'content-type': 'application/json' },
        body: JSON.stringify({ files: [{ upload }], title, share }),
      });
      expect(res.status).toBe(201);
    };
    await add(owner.writeToken, 'By a script');
    // (A token shares nothing this way: an agent asks, with set_sharing or add_book.)
    await add(owner.writeToken, 'Shared by a script', true);
    await add(owner.session, 'Kept by hand');
    await add(owner.session, 'By hand', true);
    const seen = (await editionsFor(asOther, library.book)).map((e) => e.title);
    expect(seen).toContain('By hand');
    for (const kept of ['By a script', 'Shared by a script', 'Kept by hand'])
      expect(seen).not.toContain(kept);
  });
});

describe('chapter audio for an audiobook that others see', () => {
  const chapters = async (n = 1) =>
    Promise.all(
      Array.from({ length: n }, async (_, i) => ({
        upload_id: await send(`more ${i}.mp3`, sound(ctx.config.workDir, 'More')),
      })),
    );
  const args = async (n = 1, edition_id = library.audiobook) => ({
    edition_id,
    chapters: await chapters(n),
  });
  const heard = async (id = library.audiobook) =>
    (await asOther('GET', `/editions/${id}`)).files.length as number;

  it('is asked about once, and not when only the user sees it', async () => {
    expect(await says('add_chapter_audio', await args())).toContain('Added audio for 1 chapter');
    await shareBook(owner.ctx, library.book);
    const before = await heard();
    const first = await args();
    const words = await asked('add_chapter_audio', first);
    expect(words).toContain(
      `Everyone on this server can see “${MARK} Nights by ear” in ${NIGHTS}.`,
    );
    expect(words).toContain('the audio added now, and all chapters added later');
    expect(await heard()).toBe(before);
    const code = codeIn(words);
    await says('add_chapter_audio', { ...first, code });
    await says('add_chapter_audio', { ...(await args()), code });
    expect(await heard()).toBe(before + 2);
  });

  it('is asked about again when the user kept it to themselves meanwhile', async () => {
    await shareBook(owner.ctx, library.book);
    const code = codeIn(await asked('add_chapter_audio', await args()));
    // (A narration can take longer than a day.)
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 3 * 86_400_000 });
    try {
      expect(codeIn(await asked('add_chapter_audio', await args()))).toBe(code);
    } finally {
      vi.useRealTimers();
    }
    await stopSharingBook(owner.ctx, library.book);
    await shareBook(owner.ctx, library.book);
    expect(await asked('add_chapter_audio', { ...(await args()), code })).toContain('this code');
  });

  it('isn’t asked about again after the user agreed to the whole edition', async () => {
    await shareBook(owner.ctx, library.book);
    const files = await chapters();
    const all = { share_with_everyone: true };
    const add = { book_id: library.book, files, title: 'Aloud', chapter_audio: true, ...all };
    const codeOf = (said: string) => /send code ([0-9a-f]{12})/.exec(said)![1]!;
    let said = await agreed('add_book', { origin: 'made', ...add });
    let id = await idIn(ctx.sql, 'edition', said);
    await says('add_chapter_audio', { ...(await args(1, id)), code: codeOf(said) });
    expect(await heard(id)).toBe(2);
    // When the worker adds it, its answer is no yes: by then other people may see it, or another agent asks.
    const many = { ...add, files: await chapters(11), title: 'Aloud too' };
    id = /job_id: (\S+)/.exec(await agreed('add_book', { origin: 'made', ...many }))![1]!;
    await runLibraryJob(system(ctx), id);
    await stopSharingBook(owner.ctx, library.book);
    await shareBook(owner.ctx, library.book);
    said = await says('job_status', { job_id: id });
    expect(said).toContain('Added');
    expect(said).not.toMatch(/code [0-9a-f]{12}/);
    const next = await args(1, id);
    await says('add_chapter_audio', {
      ...next,
      code: codeIn(await asked('add_chapter_audio', next)),
    });
    expect(await heard(id)).toBe(12);
  });

  it('isn’t added when others came to see it meanwhile, and can be sent again', async () => {
    const first = await args(11);
    const job_id = /job_id: (\S+)/.exec(await says('add_chapter_audio', first))![1]!;
    await shareBook(owner.ctx, library.book);
    const before = await heard();
    await runLibraryJob(system(ctx), job_id);
    expect(await use(await connectAs(owner.writeToken), 'job_status', { job_id })).toMatchObject({
      text: expect.stringMatching(/Nothing was added: .* didn’t agree to share this audio\./),
    });
    expect(await heard()).toBe(before);
    const again = /job_id: (\S+)/.exec(await agreed('add_chapter_audio', first))![1]!;
    await runLibraryJob(system(ctx), again);
    expect(await heard()).toBe(before + 11);
  });

  it('isn’t added when a hidden audiobook is shown at that moment', async () => {
    await shareBook(owner.ctx, library.book);
    await ctx.sql`update editions set hidden_at = now() where id = ${library.audiobook}::uuid`;
    const first = await args();
    const client = await connectAs(owner.writeToken);
    const [, a] = await inTurn(
      () => hideEdition(owner.ctx, library.audiobook, false),
      () => use(client, 'add_chapter_audio', first),
    );
    // (Whichever of the two came first: what they saw when they said yes to showing it was there, or nothing was added.)
    const text = String((a as { text: string }).text);
    if (text.includes('Added audio')) expect(await heard()).toBe(2);
    else {
      expect(text).toContain('didn’t agree to share this audio');
      expect(await heard()).toBe(1);
    }
  });

  it('takes a question with a token of its own too, and none in the app', async () => {
    await shareBook(owner.ctx, library.book);
    const before = await heard();
    const add = async (as: string) =>
      app.request(`${ORIGIN}/api/v1/editions/${library.audiobook}/segments`, {
        method: 'POST',
        headers: { authorization: `Bearer ${as}`, 'content-type': 'application/json' },
        body: JSON.stringify({ segments: [{ upload: (await chapters())[0]!.upload_id }] }),
      });
    const refused = await add(owner.writeToken);
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({ error: { code: 'not_agreed' } });
    expect(await heard()).toBe(before);
    expect((await add(owner.session)).status).toBe(200);
    expect(await heard()).toBe(before + 1);
  });
});

describe('a hidden file', () => {
  const hide = (id: string) =>
    ctx.sql`update editions set hidden_at = now() where id = ${id}::uuid`;

  it('of a book that isn’t shared by now is only seen when it is again', async () => {
    await hide(library.extra);
    const show = { edition_id: library.extra, shared: true };
    const words = await asked('set_sharing', show);
    expect(words).toContain(
      `Only you see ${NIGHTS} now. When you share it, everyone will also be able`,
    );
    expect(words).not.toContain('Everyone who sees the book will');
    const said = await agreed('set_sharing', show);
    expect(said).toContain('Others will see it when the user shares the book');
    expect(said).not.toContain('Everyone can see it now');
    expect((await lastChange()).summary).toMatch(
      /^Stopped hiding .*: others see it when the book is shared$/,
    );
    await expect(asOther('GET', `/books/${library.book}`)).rejects.toThrow('404');
    await shareBook(owner.ctx, library.book);
    const seen = (await editionsFor(asOther, library.book)).map((e) => e.id);
    expect(seen).toContain(library.extra);
  });

  it('stays hidden in a shared book, and nobody is told otherwise', async () => {
    const own = (await asOwner('POST', '/books', { files: [await sendEpub(asOwner, 'Own')] })).book
      .id as string;
    await ctx.sql`update editions set hidden_at = now() where book_id = ${own}::uuid`;
    await shareBook(owner.ctx, library.other);
    const move = {
      book_id: library.other,
      from_book_ids: [own],
      as: 'companion',
      share_with_everyone: true,
    };
    const words = await asked('move_files', move);
    expect(words).toContain('“Own” in “Own by Pip” stays hidden from others until you show it.');
    expect(words).not.toMatch(/they will see|can read, listen to and download/);
    await agreed('move_files', move);
    const seen = (await editionsFor(asOther, library.other)).map((e) => e.title);
    expect(seen).not.toContain('Own');
  });

  it('is told apart from the others of its book', async () => {
    const extra = (await editionsFor(asOwner, library.book)).find((e) => e.id === library.extra);
    await hide(library.extra);
    await shareBook(owner.ctx, library.other);
    const move = {
      book_id: library.other,
      from_book_ids: [library.book],
      as: 'companion',
      share_with_everyone: true,
    };
    const words = await asked('move_files', move);
    const [will] = new RegExp(`In ${NIGHTS}, they will see only .*`).exec(words)!;
    expect(will).toContain(`“${MARK} Nights by ear”`);
    expect(will).not.toContain(`“${extra.title}”`);
    expect(words).toContain(`“${extra.title}” in ${NIGHTS} stays hidden from others`);
    await agreed('move_files', move);
    const seen = (await editionsFor(asOther, library.other)).map((e) => e.id);
    expect(seen).toContain(library.audiobook);
    expect(seen).not.toContain(library.extra);
  });

  it('is named when its book is shared', async () => {
    await hide(library.extra);
    const share = { book_ids: [library.book], shared: true };
    expect(await asked('set_sharing', share)).toMatch(/in .* stays hidden from others until/);
    await shareBook(owner.ctx, library.book);
    await asOwner('DELETE', `/books/${library.book}`);
    const back = { book_ids: [library.book] };
    expect(await asked('move_to_trash', { restore: true, ...back })).toMatch(
      /stays hidden from others until/,
    );
  });

  it('gives its cover only when the user was told', async () => {
    const cover = await send('Own.epub', epub('Own', 'Pip', ['One.'], picture()));
    const own = (await asOwner('POST', '/books', { files: [cover] })).book.id as string;
    await ctx.sql`update editions set hidden_at = now() where book_id = ${own}::uuid`;
    await ctx.sql`update books set cover_path = null, cover_sm_path = null where id = ${library.other}::uuid`;
    await shareBook(owner.ctx, library.other);
    const move = {
      book_id: library.other,
      from_book_ids: [own],
      as: 'companion',
      share_with_everyone: true,
    };
    expect(await asked('move_files', move)).toContain(
      `${DAYS} has no cover, so it gets the cover of “Own by Pip”. Everyone will see it.`,
    );
    await ctx.sql`update books set cover_path = 'cover.jpg', cover_from = 'pdf_page' where id = ${library.other}::uuid`;
    expect(await asked('move_files', move)).toContain(
      `${DAYS} uses its PDF’s first page as its cover, so it gets the cover of “Own by Pip”. Everyone will see it.`,
    );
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
    expect(await asked('delete_for_good', { what: 'edition', ...args() })).toContain(
      '“Bones” (Outline)',
    );
    await agreed('delete_for_good', { what: 'edition', ...args() });
    await expect(asOwner('GET', `/derived/${id}`)).rejects.toThrow('404');
  });

  it('asks again when something was made for it since, or got another version', async () => {
    const { id } = await outline();
    let words = await asked('delete_for_good', { what: 'edition', ...args() });
    await asOwner('POST', `/derived/${id}/versions`, { format: 'json', body: '[]', provenance });
    words = await counted('delete_for_good', { what: 'edition', ...args() }, words);
    await asOwner('DELETE', `/derived/${id}`);
    words = await counted('delete_for_good', { what: 'edition', ...args() }, words);
    await outline();
    expect(await counted('delete_for_good', { what: 'edition', ...args() }, words)).toContain(
      '“Bones”',
    );
  });

  it('counts a read-along with a hidden edition too', async () => {
    await ctx.sql`update editions set hidden_at = now() where id = ${library.audiobook}::uuid`;
    for (const [tool, how] of [
      ['delete_for_good', { what: 'edition' }],
      ['move_files', {}],
    ] as const)
      expect(await asked(tool, { ...how, ...args() })).toMatch(
        new RegExp(`read-along with “${MARK} Nights by ear”`),
      );
  });
});

describe('when others take along what they added', () => {
  const stop = () => ({ book_ids: [library.book], shared: false });
  const ANY = 'Read-alongs between your files and files that others added are permanently deleted.';
  const OWN = `“${MARK} Nights by ear” in ${NIGHTS}.`;

  it('the user hears which of their files loses its read-along', async () => {
    const { pairs } = await gather();
    const words = await asked('set_sharing', stop());
    expect(words).toContain(`${ANY} `);
    expect(words).toContain(OWN);
    await agreed('set_sharing', stop());
    expect(await ctx.sql`select 1 from derived_items where id = ${pairs.owners}::uuid`).toEqual([]);
  });

  it('they hear it before the book goes into a private one too', async () => {
    await gather();
    const words = await asked('move_files', {
      as: 'companion',
      book_id: library.other,
      from_book_ids: [library.book],
    });
    expect(words).toContain('files that others added are permanently deleted.');
    expect(words).toContain(OWN);
  });

  it('one that was made since is asked about', async () => {
    const { copy, pairs } = await gather();
    await asOwner('DELETE', `/derived/${pairs.owners}`);
    const words = await asked('set_sharing', stop());
    expect(words).not.toContain(OWN);
    await asOwner('PUT', `/editions/${library.audiobook}/alignment`, {
      ebookEditionId: copy,
      granularity: 'paragraph',
      coverage: 1,
      spans: [{ href: 'c1.xhtml', para: 0, startMs: 0, endMs: 900 }],
      provenance: { madeBy: 'owner' },
    });
    expect(await counted('set_sharing', stop(), words)).toContain(OWN);
  });

  it('nothing says what someone has to themselves', async () => {
    await shareBook(owner.ctx, library.book);
    const nobody = await asked('set_sharing', stop());
    const { copy, audio } = await gather();
    for (const e of [copy, audio])
      await asOther('PUT', `/editions/${e}/sharing`, { shared: false });
    const words = (s: string) => s.replace(/code: .*/, '');
    expect(words(await asked('set_sharing', stop()))).toBe(words(nobody));
  });
});

describe('moving books into another', () => {
  const add = async (title: string) =>
    (await asOwner('POST', '/books', { files: [await sendEpub(asOwner, title)] })).book
      .id as string;

  it('names every book, and who will see each', async () => {
    const [open, own] = [await add('Open'), await add('Own')];
    for (const b of [open, library.book]) await shareBook(owner.ctx, b);
    const words = await asked('move_files', {
      as: 'companion',
      book_id: library.book,
      from_book_ids: [open, own],
      share_with_everyone: true,
    });
    expect(words).toContain(`2 books become part of ${NIGHTS}, and are no longer separate books:`);
    expect(words).toContain('\n“Open by Pip” · everyone can see it already\n');
    expect(words).toContain('\n“Own by Pip” · everyone will see it\n');
    expect(words).toContain(`so everyone will see “Own” too.`);
    const back = await asked('move_files', {
      as: 'companion',
      book_id: library.other,
      from_book_ids: [open, own],
    });
    expect(back).toContain('\n“Open by Pip” · only you will see it\n');
    expect(back).toContain('\n“Own by Pip” · only you can see it\n');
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
    const said = await says('move_files', {
      as: 'companion',
      book_id: library.book,
      from_book_ids: [own],
    });
    expect(said).toContain(
      'To undo it: move_files with the edition_id. Flashcards, notes about more than that file, and shelves don’t go back with it.',
    );
    const e = (await editionsFor(asOwner, library.book)).find((x) => x.title === 'Own');
    const out = await idIn(ctx.sql, 'book', await says('move_files', { edition_id: e.id }));
    const book = await asOwner('GET', `/books/${out}`);
    expect(book.derived.map((d: any) => d.title)).toEqual(['All of it']);
    expect(book.deck.total).toBe(0);
    expect(book.shelves).toEqual([]);
  });

  it('says which shelves they leave, and Recent changes keeps that', async () => {
    const from = { book_id: library.other, from_book_ids: [library.book], as: 'companion' };
    const shared = await asOwner('POST', '/shelves', { name: 'For all', shared: true });
    await shareBook(owner.ctx, library.book);
    await asOwner('POST', `/shelves/${shared.id}/books`, { bookId: library.book });
    const own = `the shelf “${MARK} shelf”`;
    expect(await asked('move_files', from)).toContain(
      `${NIGHTS} is removed from ${own}, the shared shelf “For all”.`,
    );
    const same = { ...from, as: 'same_book' };
    const words = await asked('move_files', same);
    expect(words).toContain(`${DAYS} replaces ${NIGHTS} on ${own}.`);
    expect(words).toContain(`${NIGHTS} is removed from the shared shelf “For all”.`);
    // Without a question it's in the answer.
    await stopSharingBook(owner.ctx, library.book);
    expect(await says('move_files', from)).toContain(`${NIGHTS} is removed from ${own}.`);
    expect((await lastChange()).summary).toContain(`${NIGHTS} is removed from ${own}.`);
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
  const { edition: e } = await removeReplacedAudio({ ...owner.ctx, sql }, library.audiobook);
  expect(e.id).toBe(library.audiobook);
  expect(e.replacedFiles ?? []).toEqual([]);
});

it.each([
  ['delete_for_good', () => ({ what: 'edition', edition_id: library.extra })],
  ['set_sharing', () => ({ book_ids: [library.book], shared: true })],
])('a yes given to one agent is none for another: %s', async (tool, args) => {
  const another = await withAccess(ctx, owner.id);
  const { text } = await use(await connectAs(another.writeToken), tool, args());
  await counted(tool, args(), text);
  expect(
    (await use(await connectAs(another.writeToken), tool, { ...args(), code: codeIn(text) }))
      .isError,
  ).toBeFalsy();
});
