/**
 * Moving and removing editions while something else happens to the same books: all of it is done or nothing, and
 * nobody hears more of it than they can see. (With files that others added: access-added*.test.ts.)
 */
import { rmSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vite-plus/test';
import { removeEdition } from '../src/services/editions.js';
import { announceJob, listJobs, seeJob } from '../src/services/sources.js';
import { moveIntoBook, separateEdition } from '../src/services/move-editions.js';
import { shareBook } from '../src/services/sharing.js';
import {
  agentSays,
  asOther,
  asOwner,
  ctx,
  everyRow,
  hearing,
  ids,
  library,
  other,
  owner,
  resetWithThree,
  startWorld,
  stopWorld,
} from './access-world.js';
import { inTurn } from './added-world.js';

beforeAll(() => startWorld('moves_at_once'));
afterAll(stopWorld);
beforeEach(resetWithThree);

const editionsOf = async (book: string) =>
  (await ctx.sql<{ id: string }[]>`select id from editions where book_id = ${book}::uuid`).map(
    (e) => e.id,
  );
const code = (e: unknown) => (e as { code?: string }).code;
/** A job of someone's that adds a file to a book, and hasn't started. */
const adding = async (person: string, book: string, status = 'queued') => {
  const work = { op: 'add_edition', bookId: book, req: { files: [] } };
  const [job] = await ctx.sql<{ id: string }[]>`
    insert into jobs (kind, status, label, user_id, book_id, payload) values ('import', ${status}, 'Adding a file',
      ${person}::uuid, ${book}::uuid, ${ctx.sql.json({ work })}) returning id`;
  return job!.id;
};
/** Two books that might be the same. */
const alike = async (book: string, candidate: string) => {
  const [n] = await ctx.sql<{ id: string }[]>`
    insert into needs_look (user_id, book_id, candidate_book_id, kind, title, reason, source_label, action)
    values (${ids.owner}::uuid, ${book}::uuid, ${candidate}::uuid, 'uncertain_match', 'Alike', 'Might be the same', 'x', 'merge')
    returning id`;
  return n!.id;
};
const join = (item: string) => asOwner('POST', `/needs-a-look/${item}`, { action: 'merge' });
const noJobs = () => ctx.sql`delete from jobs`;

describe('moving several books', () => {
  beforeEach(async () => {
    await asOwner('POST', `/trash/${library.trashed}/restore`);
  });
  const both = () => [library.trashed, library.book];

  it('moves none when one of them changes just before', async () => {
    const [, late] = await inTurn(
      () => shareBook(owner.ctx, library.book),
      () => moveIntoBook(owner.ctx, library.other, both(), 'full', { keepSharing: true }),
    );
    expect(code(late)).toBe('forbidden');
    expect(await editionsOf(library.trashed)).toHaveLength(1);
    expect(await editionsOf(library.book)).toHaveLength(3);
    expect(await editionsOf(library.other)).toHaveLength(1);
  });

  it('moves none when the files of one are missing', async () => {
    const [b] = await ctx.sql<{ folder: string }[]>`
      select folder from books where id = ${library.book}::uuid`;
    rmSync(path.join(ctx.config.libraryDir, b!.folder), { recursive: true });
    const before = await everyRow();
    await expect(moveIntoBook(owner.ctx, library.other, both(), 'full')).rejects.toThrow();
    expect(await everyRow()).toEqual(before);
  });

  it('moves all of them otherwise, shelves and all', async () => {
    const b = await moveIntoBook(owner.ctx, library.other, both(), 'full');
    expect(b.editions).toHaveLength(5);
    expect(b.shelves.map((s) => s.id)).toEqual([library.shelf]);
    expect((await asOwner('GET', '/books')).items).toHaveLength(1);
  });
});

describe('taking editions out of a book', () => {
  /** Leave it with two editions. */
  const two = async () => {
    await asOwner('DELETE', `/editions/${library.extra}`);
    return [library.ebook, library.audiobook] as const;
  };

  it('leaves one when both go at once', async () => {
    const [a, b] = await two();
    const [first, late] = await inTurn(
      () => removeEdition(owner.ctx, a),
      () => removeEdition(owner.ctx, b),
    );
    expect(first).toBeUndefined();
    expect(code(late)).toBe('last_edition');
    expect(await editionsOf(library.book)).toEqual([b]);
  });

  it('leaves one when the other becomes a book of its own at once', async () => {
    const [a, b] = await two();
    const [, late] = await inTurn(
      () => separateEdition(owner.ctx, a),
      () => removeEdition(owner.ctx, b),
    );
    expect(code(late)).toBe('last_edition');
    expect(await editionsOf(library.book)).toEqual([b]);
  });

  it('waits for one’s own job that started just before', async () => {
    for (const work of [
      () => removeEdition(owner.ctx, library.extra),
      () => separateEdition(owner.ctx, library.extra),
      () => moveIntoBook(owner.ctx, library.other, [library.book], 'full'),
    ]) {
      const [job, late] = await inTurn(() => adding(ids.owner, library.book), work);
      expect(job).toBeTypeOf('string');
      expect(code(late)).toBe('job_in_progress');
      expect(await editionsOf(library.book)).toHaveLength(3);
      await noJobs();
    }
  });
});

describe('two books that might be the same', () => {
  it('aren’t joined while a file is being added to one', async () => {
    const item = await alike(library.other, library.book);
    await noJobs();
    await adding(ids.owner, library.other);
    await expect(join(item)).rejects.toThrow('job_in_progress');
    expect(await editionsOf(library.other)).toHaveLength(1);
    await noJobs();
    await join(item);
    expect(await editionsOf(library.book)).toHaveLength(4);
  });

  it('are named to others only when they see the one that stays', async () => {
    await asOwner('PUT', '/books/sharing', { bookIds: [library.book], shared: true });
    const item = await alike(library.book, library.other);
    const heard = await hearing('owner', (during) => during(() => join(item)));
    expect(heard.other.map((e: any) => e.data.reason)).toEqual(['books_merged']);
    expect(JSON.stringify([heard.other, heard.third])).not.toContain(library.other);
  });

  it('a second copy goes, unless it’s all there is of a book', async () => {
    const about = (edition: string) =>
      ctx.sql`update needs_look set edition_id = ${edition}::uuid where id = ${library.look}::uuid`;
    const [only] = await editionsOf(library.other);
    await about(only!);
    await expect(join(library.look)).rejects.toThrow('last_edition');
    expect(await editionsOf(library.other)).toEqual([only]);
    await about(library.extra);
    await join(library.look);
    expect(await editionsOf(library.book)).not.toContain(library.extra);
  });
});

it('a job names its book only to someone who sees it', async () => {
  await asOwner('PUT', '/books/sharing', { bookIds: [library.book], shared: true });
  const job = await adding(ids.other, library.book, 'cancelled');
  const seen = async () => [
    (await seeJob(other.ctx, job))!.bookId,
    (await listJobs(other.ctx, false)).find((j) => j.id === job)!.bookId,
    (await asOther('GET', '/jobs')).items.find((j: any) => j.id === job).bookId,
  ];
  expect(new Set(await seen())).toEqual(new Set([library.book]));
  await moveIntoBook(owner.ctx, library.other, [library.book], 'full');
  expect(new Set(await seen())).toEqual(new Set([undefined]));
  const heard = await hearing('owner', (during) => during(() => announceJob(ctx, job)));
  expect(heard.other).toHaveLength(1);
  expect(JSON.stringify(heard.other)).not.toContain(library.other);
});

it('looking at a book changes nothing, and the first card makes its deck', async () => {
  await ctx.sql`delete from decks where book_id = ${library.other}::uuid`;
  const before = await everyRow();
  const b = await asOwner('GET', `/books/${library.other}`);
  expect(b.deck).toMatchObject({ id: library.other, total: 0 });
  expect((await asOwner('GET', `/decks/${b.deck.id}`)).cards).toEqual([]);
  await agentSays(owner, 'get_book', { book_id: library.other });
  await agentSays(owner, 'get_deck', { book_id: library.other });
  // (Which app uses the token is remembered.)
  const { access_tokens: _a, sessions: _s, ...now } = await everyRow();
  expect(before).toMatchObject(now);
  await asOwner('POST', '/cards', { bookId: library.other, question: 'First?', answer: 'Yes' });
  expect((await asOwner('GET', `/decks/${b.deck.id}`)).cards).toHaveLength(1);
});
