/**
 * Studying and reading through an agent: quizzing, taking cards and notes away, and moving the place in a book.
 * (That each tool is only for its own person's things: access*.test.ts.)
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vite-plus/test';
import {
  agentAgrees,
  agentSays,
  asOther,
  asOwner,
  codeIn,
  connectAs,
  ctx,
  everyRow,
  ids,
  library,
  other,
  owner,
  reset,
  startWorld,
  stopWorld,
  use,
} from './access-world.js';
import { inTurn } from './added-world.js';
import { MARK } from './full-library.js';
import { deleteDerivedVersion } from '../src/services/derived.js';

beforeAll(() => startWorld('agent_study'));
afterAll(stopWorld);
beforeEach(reset);

const says = (tool: string, args: Record<string, unknown> = {}) => agentSays(owner, tool, args);
const agreed = (tool: string, args: Record<string, unknown>) => agentAgrees(owner, tool, args);
const rows = async () => {
  const { access_tokens: _a, sessions: _s, ...all } = await everyRow();
  return all;
};
/** What the agent is told instead. Nothing changes. */
async function refused(tool: string, args: Record<string, unknown>): Promise<string> {
  const before = await rows();
  const a = await use(await connectAs(owner.writeToken), tool, args);
  expect(a.isError, a.text).toBe(true);
  expect(await rows()).toEqual(before);
  return a.text;
}
const changes = async () => (await asOwner('GET', '/access-tokens/activity')).items;
const cards = async () => (await asOwner('GET', `/decks/${library.deck}`)).cards;
const card = async (id: string) => (await cards()).find((c: any) => c.id === id);
const place = (id: string) => asOwner('GET', `/progress/${id}`);
const newCard = async (question: string, bookId = library.book) =>
  (await asOwner('POST', '/cards', { bookId, question, answer: `${question} Yes.` })).id as string;

describe('reviews', () => {
  it('go from card to card, and take one line in Recent changes', async () => {
    const second = await newCard('Second?', library.other);
    expect(await says('review_next')).toMatch(
      new RegExp(`^2 cards left\\..*\\nQ: Where is ${MARK}\\?\\nA: In ${MARK}\\n.*${library.card}`),
    );
    expect(await says('review_next', { book_id: library.other })).toMatch(/^1 card left.*\nQ: Sec/);

    const was = (await changes()).length;
    const next = await says('grade_card', { card_id: library.card, rating: 'good' });
    expect(next).toMatch(/^Recorded: good\.\n\n1 card left\..*\nQ: Second\?/);
    expect((await card(library.card)).lastReview).toBeDefined();
    expect((await changes())[0]).toMatchObject({
      summary: 'Reviewed 1 card',
      bookId: library.book,
    });
    expect(await says('grade_card', { card_id: second, rating: 'again' })).toBe(
      'Recorded: again.\n\nNothing more is due now.',
    );
    const now = await changes();
    expect(now).toHaveLength(was + 1);
    expect(now[0].summary).toBe('Reviewed 2 cards');
    // (Of two books, so it names none.)
    expect(now[0].bookId).toBeUndefined();
    expect(await says('review_next')).toMatch(/^Nothing is due now\. .*Reviewed today: 3 cards\.$/);
  });

  it('are kept apart after something else, another connection or an hour', async () => {
    const [a, b, c] = [await newCard('A?'), await newCard('B?'), await newCard('C?')];
    const grade = (id: string) => says('grade_card', { card_id: id, rating: 'good' });
    await grade(a);
    await says('create_shelf', { name: 'Between' });
    await grade(b);
    expect((await changes()).slice(0, 3).map((x: any) => x.summary)).toEqual([
      'Reviewed 1 card',
      expect.stringContaining('Between'),
      'Reviewed 1 card',
    ]);
    await ctx.sql`update token_activity set created_at = created_at - interval '2 hours'`;
    await grade(c);
    expect((await changes())[0].summary).toBe('Reviewed 1 card');
  });

  it('can be taken back, but only the last one', async () => {
    const before = await card(library.card);
    await says('grade_card', { card_id: library.card, rating: 'easy' });
    const second = await newCard('Second?');
    expect(await refused('undo_last_review', { card_id: second })).toMatch(/was of another card/);
    expect(await says('undo_last_review', { card_id: library.card })).toMatch(/^Took back/);
    const { updatedAt: _u, ...now } = await card(library.card);
    expect(before).toMatchObject(now);
    expect((await changes())[0].summary).toBe(`Took back the last review of “Where is ${MARK}?”`);
  });

  it('show how they go with the decks', async () => {
    expect(await says('list_decks')).toMatch(
      /\nReviews: 1 today, 1 in 30 days\.\nLearned cards due on the next 7 days: \d+(, \d+){6} \(today first\)\.$/,
    );
  });
});

describe('deleting cards and notes', () => {
  it('asks first, and Recent changes keeps what was on the cards', async () => {
    const second = await newCard('Second?');
    const card_ids = [library.card, second];
    const words = await refused('delete_cards', { card_ids });
    expect(words).toMatch(/^Nothing was changed\. Tell the user this first/);
    expect(words).toContain('These 2 flashcards are deleted, with how their reviews went.');
    expect(words).toContain('This can’t be undone.');
    expect(words).toContain('\n“Second?”');

    expect(await agreed('delete_cards', { card_ids })).toMatch(/^Deleted 2 cards\./);
    expect((await cards()).map((c: any) => c.question)).toEqual([`${MARK}?`]);
    expect((await changes())[0]).toMatchObject({
      tool: 'delete_cards',
      summary: `Deleted 2 cards\nQ: Where is ${MARK}? A: In ${MARK}\nQ: Second? A: Second? Yes.`,
      bookId: library.book,
    });
  });

  it('asks again when a card or the notes changed since', async () => {
    const client = await connectAs(owner.writeToken);
    const card_ids = [library.card];
    const cardCode = codeIn(await refused('delete_cards', { card_ids }));
    await asOwner('PATCH', `/cards/${library.card}`, { answer: 'Elsewhere' });
    const all = { item_id: library.notes, version: 'all' };
    const notesCode = codeIn(await refused('delete_notes', all));
    await says('update_notes', { item_id: library.notes, markdown: 'Better.' });
    const before = await rows();
    for (const [tool, args] of [
      ['delete_cards', { card_ids, code: cardCode }],
      ['delete_notes', { ...all, code: notesCode }],
    ] as const)
      expect((await use(client, tool, args)).text).toMatch(/^Nothing was changed: this code/);
    expect(await rows()).toEqual(before);
  });

  it('asks again when the version is another one with the same number', async () => {
    const item_id = library.notes;
    await says('update_notes', { item_id, markdown: 'Better.' });
    const args = { item_id, version: 2 };
    const code = codeIn(await refused('delete_notes', args));
    await asOwner('DELETE', `/derived/${item_id}/versions/2`);
    await says('update_notes', { item_id, markdown: 'Better still.' });
    const client = await connectAs(owner.writeToken);
    const { text } = await use(client, 'delete_notes', { ...args, code });
    expect(text).toMatch(/^Nothing was changed: this code/);
    expect((await asOwner('GET', `/derived/${item_id}`)).version).toBe(2);
  });

  it('leaves one version when both go at once', async () => {
    const item = library.notes;
    await says('update_notes', { item_id: item, markdown: 'Better.' });
    // (Both share the hold on the book, so either may go first.)
    const done = await inTurn(
      () => deleteDerivedVersion(owner.ctx, item, 1),
      () => deleteDerivedVersion(owner.ctx, item, 2),
    );
    expect(done.filter((d: any) => d.code === 'only_version')).toHaveLength(1);
    expect(done.filter((d: any) => d.id === item)).toHaveLength(1);
    expect((await asOwner('GET', `/derived/${item}`)).versions).toBe(1);
  });

  it('adds the same cards once when they are sent twice at once', async () => {
    const add = () =>
      says('add_cards', {
        book_id: library.book,
        cards: ['One?', 'Two?', 'one? '].map((question) => ({ question, answer: 'Yes.' })),
      });
    // (Either may go first: “Added 0” sorts before “Added 2”.)
    const said = ((await inTurn(add, add)) as string[]).sort().reverse();
    expect(said[0]).toMatch(/^Added 2 cards to .* Skipped 1 already in the deck\./);
    expect(said[1]).toMatch(/^Added 0 cards to .* Skipped 3 already in the deck\./);
    expect((await cards()).filter((c: any) => /^(One|Two)\?/.test(c.question))).toHaveLength(2);
  });

  it('deletes all of the cards or none', async () => {
    const card_ids = [library.card, ids.other];
    expect(await refused('delete_cards', { card_ids })).toMatch(/^Not all of/);
  });

  it('takes one version of notes, or all of it', async () => {
    const item_id = library.notes;
    expect(await refused('delete_notes', { item_id, version: 1 })).toMatch(/only version/);
    await says('update_notes', { item_id, markdown: 'Better.' });
    expect(await refused('delete_notes', { item_id, version: 2 })).toMatch(
      /Version 2 of .*in short” of “.* by .*” is deleted\.\nIts text is gone for good: .*This can’t be undone\.\nThe app then opens version 1\./,
    );
    expect(await refused('delete_notes', { item_id, version: 1 })).toMatch(/still opens version 2/);
    await agreed('delete_notes', { item_id, version: 2 });
    expect((await asOwner('GET', `/derived/${item_id}`)).body).toBe(`All about ${MARK}.`);

    expect(await refused('delete_notes', { item_id, version: 'all' })).toMatch(
      /in short” of “.* is deleted\.\nIts text is gone for good: .*This can’t be undone\./,
    );
    await agreed('delete_notes', { item_id, version: 'all' });
    const kinds = (await asOwner('GET', `/books/${library.book}`)).derived.map((d: any) => d.kind);
    expect(kinds).not.toContain('summary');
    expect((await changes())[0].summary).toMatch(/^Deleted .*in short” of “.*”$/);
  });

  it('leaves transcripts and read-along to their edition', async () => {
    const all = (await asOwner('GET', `/books/${library.book}/derived`)).items;
    for (const kind of ['transcript', 'read_along']) {
      const item_id = all.find((d: any) => d.kind === kind).id;
      expect(await refused('delete_notes', { item_id, version: 'all' })).toMatch(
        /isn’t a summary or notes/,
      );
    }
  });

  it('can only rename notes too', async () => {
    const item_id = library.notes;
    expect(await refused('update_notes', { item_id })).toMatch(/^Give the new text/);
    expect(await says('update_notes', { item_id, title: 'Short' })).toMatch(/^It’s called “Short”/);
    expect(await asOwner('GET', `/derived/${item_id}`)).toMatchObject({
      title: 'Short',
      version: 1,
    });
    expect((await changes())[0].summary).toBe(`Renamed “${MARK} in short” to “Short”`);
  });
});

describe('the place in a book', () => {
  // Two chapters in one document, and one in the next: 40 of 200 characters, then 60, then 100.
  const chapters = async () => {
    await ctx.sql`delete from text_segments where edition_id = ${library.ebook}::uuid`;
    for (const [spine, para, label, length] of [
      [0, 0, 'One', 40],
      [0, 1, 'Two', 20],
      [0, 2, 'Two', 40],
      [1, 0, 'Three', 50],
      [1, 1, 'Three', 50],
    ] as const)
      await ctx.sql`insert into text_segments (edition_id, spine_index, spine_href, para, chapter_label, text)
        values (${library.ebook}::uuid, ${spine}, ${`c${spine}.xhtml`}, ${para}, ${label}, ${'x'.repeat(length)})`;
  };

  it('moves to a chapter or paragraph of an ebook, and says where it was', async () => {
    await chapters();
    const edition_id = library.ebook;
    const said = await says('set_place', { edition_id, chapter: 3 });
    expect(said).toBe(
      `“${MARK} Nights” opens at Three, 50% now; it was at ${MARK} 1, 40%.\n` +
        'To put it back near there: set_place with percent: 40',
    );
    const at = await place(edition_id);
    expect(at).toMatchObject({ fraction: 0.5, label: 'Three' });
    // The document and the paragraph say where: the reader counts fractions in another way.
    expect(at.locator).toEqual({
      editionId: edition_id,
      fraction: 0.5,
      href: 'c1.xhtml',
      para: 0,
    });
    expect((await changes())[0]).toMatchObject({
      summary: `Moved your place in “${MARK} Nights” to Three, 50%; it was at ${MARK} 1, 40%`,
      bookId: library.book,
    });

    await says('set_place', { edition_id, chapter: 2 });
    expect((await place(edition_id)).locator).toEqual({
      editionId: edition_id,
      fraction: 0.2,
      href: 'c0.xhtml',
      para: 1,
    });
    await says('set_place', { edition_id, chapter: 3, paragraph: 2 });
    expect((await place(edition_id)).locator).toMatchObject({ href: 'c1.xhtml', para: 1 });
    await says('set_place', { edition_id, percent: 25 });
    expect(await place(edition_id)).toMatchObject({ fraction: 0.25, label: 'Two' });
    await says('set_place', { edition_id, percent: 41.7 });
    await says('set_place', { edition_id, percent: 0 });
    expect((await changes())[0].summary).toMatch(/it was at Two, 41\.7%$/);
  });

  it('moves to a time in an audiobook, exactly', async () => {
    const edition_id = library.audiobook;
    const said = await says('set_place', { edition_id, time: '0:45' });
    expect(said).toMatch(/now; it was at .*40%\.\nTo put it back: set_place with time: 0:24$/);
    // (To the second here too: without the agent, this line is all there is to go back by.)
    expect((await changes())[0].summary).toMatch(/, 0:45, 75%; it was at .*, 0:24, 40%$/);
    expect(await place(edition_id)).toMatchObject({
      fraction: 0.75,
      label: `${MARK} 1`,
      locator: { editionId: edition_id, audioMs: 45_000 },
    });
    await says('set_place', { edition_id, percent: 100 });
    expect((await place(edition_id)).fraction).toBe(1);
    await says('set_place', { edition_id, chapter: 1 });
    expect((await place(edition_id)).locator.audioMs).toBe(0);
    expect(await refused('set_place', { edition_id, time: '1:01' })).toBe(
      'This audiobook is 1:00 long.',
    );
  });

  it('goes by an audiobook’s own chapters without a transcript', async () => {
    await ctx.sql`delete from text_segments where edition_id = ${library.audiobook}::uuid`;
    const edition_id = library.audiobook;
    await says('set_place', { edition_id, chapter: 1 });
    expect((await place(edition_id)).locator.audioMs).toBe(0);
    expect(await refused('set_place', { edition_id, chapter: 2 })).toMatch(/has 1 chapter\./);
    expect(await refused('set_place', { edition_id, chapter: 1, paragraph: 2 })).toMatch(
      /no transcript/,
    );
  });

  it('needs one place, and leaves a newer one alone', async () => {
    const edition_id = library.ebook;
    for (const a of [
      {},
      { chapter: 1, percent: 2 },
      { percent: 2, paragraph: 1 },
      { time: '1:00' },
    ])
      await refused('set_place', { edition_id, ...a });
    await ctx.sql`update progress set updated_at = now() + interval '1 minute'
      where edition_id = ${edition_id}::uuid`;
    expect(await refused('set_place', { edition_id, percent: 2 })).toMatch(/newer place/);
  });

  it('is each person’s own in a shared book', async () => {
    await asOwner('PUT', '/books/sharing', { bookIds: [library.book], shared: true });
    await agentSays(other, 'set_place', { edition_id: library.ebook, percent: 90 });
    expect((await place(library.ebook)).fraction).toBe(0.4);
    expect((await asOther('GET', `/progress/${library.ebook}`)).fraction).toBe(0.9);
  });
});
