/** The answer the Android app keeps a copy of: all of someone's cards, and what says which ones come up. */
import { randomUUID } from 'node:crypto';
import { Card, StudyCards, type DeckSummary } from '@carrel/shared';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vite-plus/test';
import {
  app,
  asOther,
  asOwner,
  ctx,
  library,
  other,
  owner,
  reset,
  startWorld,
  stopWorld,
} from './access-world.js';

beforeAll(() => startWorld('study_cards'));
beforeEach(reset);
afterAll(stopWorld);

type As = typeof asOwner;
const copyOf = async (as: As) => StudyCards.parse(await as('GET', '/study/cards'));
const add = (as: As, question: string, bookId = library.book): Promise<Card> =>
  as('POST', '/cards', { bookId, question, answer: 'A' });
const answer = async (as: As, card: string, rating: string) => {
  const id = randomUUID();
  await as('POST', `/review/${card}`, { rating, durationMs: 900, id });
  return id;
};
const share = (shared: boolean) =>
  asOwner('PUT', '/books/sharing', { bookIds: [library.book], shared });
const byId = <T extends { id: string }>(list: T[]) =>
  [...list].sort((a, b) => a.id.localeCompare(b.id));

/** The copy has the cards that the deck pages show, no more and no less. */
async function agrees(as: As) {
  const copy = await copyOf(as);
  const { items }: { items: DeckSummary[] } = await as('GET', '/decks');
  const pages = await Promise.all(items.map((d) => as('GET', `/decks/${d.id}`)));
  const plain = copy.cards.map((c) => Card.parse(c));
  expect(byId(plain)).toEqual(byId(pages.flatMap((p) => p.cards)));
  const withCards = copy.decks.filter((d) => plain.some((c) => c.deckId === d.id));
  expect(withCards).toEqual(items.map(({ id, bookId, bookTitle }) => ({ id, bookId, bookTitle })));
  return copy;
}

it('has every card with its schedule, and the answers of today that count', async () => {
  const [good, twice, back, aside, fresh] = [
    await add(asOwner, 'Good?'),
    await add(asOwner, 'Twice?'),
    await add(asOwner, 'Taken back?'),
    await add(asOwner, 'Put aside?'),
    await add(asOwner, 'New?'),
  ];
  const before = (await agrees(asOwner)).today;
  await answer(asOwner, good.id, 'good');
  await answer(asOwner, twice.id, 'again');
  await answer(asOwner, twice.id, 'hard');
  const reviewId = await answer(asOwner, back.id, 'easy');
  await asOwner('POST', '/review/undo', { reviewId, cardId: back.id });
  await asOwner('PATCH', `/cards/${aside.id}`, { suspended: true });

  const copy = await agrees(asOwner);
  expect(copy.today.slice(before.length)).toEqual([
    { cardId: good.id, rating: 'good', at: expect.any(String), first: true },
    { cardId: twice.id, rating: 'again', at: expect.any(String), first: true },
    { cardId: twice.id, rating: 'hard', at: expect.any(String), first: false },
  ]);
  const of = (c: Card) => copy.cards.find((x) => x.id === c.id)!;
  expect(of(aside).suspended).toBe(true);
  const none = {
    stability: 0,
    difficulty: 0,
    scheduledDays: 0,
    learningSteps: 0,
    reps: 0,
    lapses: 0,
  };
  for (const c of [fresh, back]) expect(of(c)).toMatchObject({ state: 'new', memory: none });
  const [row] = await ctx.sql`
    select stability, difficulty, scheduled_days as "scheduledDays", learning_steps as "learningSteps", reps, lapses
    from card_states where card_id = ${twice.id}::uuid and user_id = ${owner.id}::uuid`;
  expect(of(twice).memory).toEqual({ ...row });
  expect(of(twice).memory.reps).toBe(2);
  // New ones come up in the order they were made.
  const made = [good, twice, back, aside, fresh].map((c) => c.id);
  expect(copy.cards.map((c) => c.id).filter((id) => made.includes(id))).toEqual(made);
});

it('has only one’s own cards, in books that are in the library', async () => {
  await share(true);
  const theirs = await add(asOther, 'Theirs?');
  await answer(asOther, theirs.id, 'good');
  const mine = (await agrees(asOwner)).cards.map((c) => c.id);
  expect(mine).toContain(library.card);
  expect(mine).not.toContain(theirs.id);
  expect((await agrees(asOther)).cards.map((c) => c.id)).toEqual([theirs.id]);
  expect((await agrees(asOwner)).today.map((a) => a.cardId)).not.toContain(theirs.id);

  // The trash takes it from everyone, and gives it back.
  const tagged = await copyOf(asOther);
  await ctx.sql`update books set deleted_at = now() where id = ${library.book}::uuid`;
  expect((await agrees(asOwner)).cards.map((c) => c.id)).not.toContain(library.card);
  expect(await agrees(asOther)).toMatchObject({ decks: [], cards: [] });
  // (They have still learned one new card today.)
  expect((await copyOf(asOther)).today).toEqual(tagged.today);
  await ctx.sql`update books set deleted_at = null where id = ${library.book}::uuid`;
  expect(await agrees(asOther)).toEqual(tagged);

  // Not shared any more: their card goes on in a book of their own.
  await share(false);
  const { decks, cards } = await agrees(asOther);
  expect(cards.map((c) => c.id)).toEqual([theirs.id]);
  expect(decks[0]!.bookId).not.toBe(library.book);
  expect(cards[0]!.bookId).toBe(decks[0]!.bookId);

  // Without a book of their own, even what the database still says is theirs doesn't show.
  await ctx.sql`update cards set book_id = ${library.book}::uuid where id = ${theirs.id}::uuid`;
  await ctx.sql`update decks set book_id = ${library.book}::uuid where id = ${decks[0]!.id}::uuid`;
  expect(await copyOf(asOther)).toMatchObject({ decks: [], cards: [] });
});

it('says whose midnight starts the day, and how many new cards it has', async () => {
  await asOwner('PATCH', '/settings', { timeZone: 'Asia/Tokyo', newCardsPerDay: 30 });
  const first = await copyOf(asOwner);
  expect(first).toMatchObject({ zone: 'Asia/Tokyo', newCardsPerDay: 30 });
  // The day goes on when the zone changes.
  await asOwner('PATCH', '/settings', { timeZone: 'America/Los_Angeles' });
  expect(await copyOf(asOwner)).toEqual({ ...first, zone: 'America/Los_Angeles' });
});

it('is only sent again when something in it changed', async () => {
  const get = (p: typeof owner, tag?: string) =>
    app.request('/api/v1/study/cards', {
      headers: {
        authorization: `Bearer ${p.session}`,
        ...(tag ? { 'if-none-match': tag } : {}),
      },
    });
  const res = await get(owner);
  expect(res.headers.get('cache-control')).toBe('private, no-cache');
  const tag = res.headers.get('etag')!;
  const same = await get(owner, tag);
  expect([same.status, await same.text()]).toEqual([304, '']);
  expect((await get(other, tag)).status).toBe(200);

  const reviewId = await answer(asOwner, library.card, 'good');
  expect((await get(owner, tag)).status).toBe(200);
  // Everything is as it was.
  await asOwner('POST', '/review/undo', { reviewId, cardId: library.card });
  expect((await get(owner, tag)).status).toBe(304);
  await asOwner('PATCH', `/cards/${library.card}`, { question: 'Changed?' });
  expect((await get(owner, tag)).status).toBe(200);
});
