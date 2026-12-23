/**
 * Studying a book that everyone sees: a deck two people share, each with a schedule, a history and a daily number
 * of new cards of their own; decks and notes someone keeps to themselves, next to shared ones. (Nothing can be
 * shared in the app yet, so these say so in the database.)
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vite-plus/test';
import { type LiveEvent } from '../src/lib/events.js';
import { audienceOfDeck, audienceOfDerived, mayHear } from '../src/services/access.js';
import {
  agentSays,
  asOther,
  asOwner,
  asThird,
  connectAs,
  ctx,
  everyRow,
  everything,
  ids,
  library,
  other,
  owner,
  reset,
  settle,
  startWorld,
  stopWorld,
  third,
  use,
} from './access-world.js';
import { addNarration, MARK } from './full-library.js';
import { system, type TestPerson } from './people.js';

const NO_DECK = '00000000-0000-0000-0000-000000000000';
type As = typeof asOwner;

beforeAll(() => startWorld('study'));
afterAll(stopWorld);
beforeEach(async () => {
  await reset();
  await ctx.sql`update books set shared_at = now() where id in (${library.book}::uuid, ${library.other}::uuid)`;
  await ctx.sql`update decks set shared_at = now() where id = ${library.deck}::uuid`;
});

/** Everything about cards that someone is told, by the API and as an agent. */
async function studyOf(as: As, p: TestPerson) {
  const urls = [
    '/decks',
    `/decks/${library.deck}`,
    '/study/summary',
    '/study/stats',
    '/review/next',
    `/review/next?deckId=${library.deck}`,
    `/books/${library.book}`,
  ];
  const tools = [
    ['list_decks', {}],
    ['get_deck', { book_id: library.book }],
    ['library_overview', {}],
  ] as const;
  return Object.fromEntries([
    ...(await Promise.all(urls.map(async (u) => [u, await as('GET', u)] as const))),
    ...(await Promise.all(tools.map(async ([t, a]) => [t, await agentSays(p, t, a)] as const))),
  ]);
}
const cardOf = async (as: As, id: string, deck = library.deck) =>
  (await as('GET', `/decks/${deck}`)).cards.find((c: any) => c.id === id);
const review = (as: As, id: string, rating: string, durationMs = 900) =>
  as('POST', `/review/${id}`, { rating, durationMs });
/** The card its owner has reviewed once, before the other person opens the deck. */
const reviewed = async () =>
  (
    await ctx.sql<{ id: string }[]>`
    select id from cards where deck_id = ${library.deck}::uuid and id <> ${library.card}::uuid`
  )[0]!.id;
const refused = async (request: Promise<unknown>, status: number) =>
  expect(request).rejects.toThrow(new RegExp(`^${status} `));

describe('a deck two people study', () => {
  it('is new to whoever hasn’t studied it, whatever its owner did', async () => {
    const mine = await studyOf(asOwner, owner);
    expect(mine[`/decks/${library.deck}`].deck).toMatchObject({ total: 2, due: 1, new: 1 });
    expect(mine['/study/stats']).toMatchObject({ reviewsToday: 1, reviews30d: 1 });
    expect(mine['/review/next']).toMatchObject({ remaining: 1, done: { total: 1, firstTry: 1 } });

    const theirs = await studyOf(asOther, other);
    const { deck, cards } = theirs[`/decks/${library.deck}`];
    expect(deck).toMatchObject({ total: 2, due: 2, new: 2, suspended: 0 });
    expect(deck.nextDue).toBeUndefined();
    expect(theirs['/decks'].items).toEqual([deck]);
    expect(cards).toHaveLength(2);
    for (const c of cards) {
      expect(c).toMatchObject({ state: 'new', suspended: false });
      expect(c.lastReview).toBeUndefined();
    }
    expect(theirs['/study/summary']).toMatchObject({ due: 2 });
    expect(theirs['/study/stats']).toMatchObject({
      reviewsToday: 0,
      reviews30d: 0,
      minutesToday: 0,
      retentionSamples: 0,
      studyDays: [],
    });
    expect(theirs['/study/stats'].forecast.every((d: any) => d.count === 0)).toBe(true);
    for (const next of ['/review/next', `/review/next?deckId=${library.deck}`])
      expect(theirs[next]).toMatchObject({ remaining: 2, done: { total: 0, firstTry: 0 } });
    expect(theirs.list_decks).toContain('2 cards, 2 due, 2 new');
    expect(theirs.library_overview).toContain('Flashcards due today: 2');
    expect(theirs.get_deck).not.toContain('review');
  });

  it('gives each their own schedule, and nothing one does shows for the other', async () => {
    const card = await reviewed();
    const mine = await studyOf(asOwner, owner);
    const before = await everything(ids.other);
    await review(asOther, card, 'again');
    await review(asOther, library.card, 'easy');
    await asOther('PATCH', `/cards/${library.card}`, { suspended: true });
    expect(await studyOf(asOwner, owner)).toEqual(mine);
    expect(await everything(ids.other)).toEqual(before);
    expect(await cardOf(asOther, card)).toMatchObject({ state: 'learning' });
    expect(await cardOf(asOther, library.card)).toMatchObject({ state: 'review', suspended: true });
    expect(await cardOf(asOwner, card)).toMatchObject({ state: 'review', suspended: false });
    expect(await cardOf(asOwner, library.card)).toMatchObject({ state: 'new', suspended: false });

    // And the other way round.
    const theirs = await studyOf(asOther, other);
    const [was, all] = [await cardOf(asOwner, card), await everything(ids.owner)];
    await review(asOwner, card, 'again');
    await asOwner('PATCH', `/cards/${card}`, { suspended: true });
    await review(asOwner, library.card, 'hard');
    await asOwner('POST', '/review/undo');
    expect(await studyOf(asOther, other)).toEqual(theirs);
    expect(await everything(ids.owner)).toEqual(all);
    expect(await cardOf(asOwner, card)).toMatchObject({ state: 'relearning', suspended: true });
    expect((await cardOf(asOwner, card)).due).not.toBe(was.due);
    expect((await studyOf(asThird, third))[`/decks/${library.deck}`].deck).toMatchObject({
      total: 2,
      new: 2,
      suspended: 0,
    });
  });

  it('schedules each review from that person’s last one', async () => {
    const card = await reviewed();
    await review(asOther, card, 'good');
    await review(asOther, card, 'good');
    const rows = await ctx.sql<{ user_id: string; state_before: number; reps: number }[]>`
      select user_id, state_before, (prev->>'reps')::int as reps from card_reviews
      where card_id = ${card}::uuid order by id`;
    expect(rows).toEqual([
      { user_id: ids.owner, state_before: 0, reps: 0 },
      { user_id: ids.other, state_before: 0, reps: 0 },
      { user_id: ids.other, state_before: 2, reps: 1 },
    ]);
    expect(
      await ctx.sql`select user_id, reps from card_states where card_id = ${card}::uuid order by reps`,
    ).toEqual([
      { user_id: ids.owner, reps: 1 },
      { user_id: ids.other, reps: 2 },
    ]);
  });

  it('counts due cards, and when the next one is, for each', async () => {
    const card = await reviewed();
    await review(asOther, card, 'again');
    const at = (s: string) => ctx.sql`now() + ${s}::interval`;
    await ctx.sql`update card_states set state = 2, due = ${at('-1 day')} where card_id = ${card}::uuid and user_id = ${ids.owner}::uuid`;
    const [mine, theirs] = [await studyOf(asOwner, owner), await studyOf(asOther, other)];
    expect(mine['/study/summary'].due).toBe(2);
    expect(mine['/review/next'].item.card.id).toBe(card);
    expect(mine['/study/stats'].forecast[0].count).toBe(1);
    // Theirs comes back in ten minutes; the other card is new.
    expect(theirs['/study/summary'].due).toBe(1);
    expect(theirs['/review/next'].item.card.id).toBe(library.card);
    expect(theirs[`/decks/${library.deck}`].deck.nextDue).toBe((await cardOf(asOther, card)).due);

    // With nothing left for today: what comes up soon is their own too.
    await asOther('PATCH', `/cards/${library.card}`, { suspended: true });
    expect((await asOther('GET', '/study/summary')).soon).toMatchObject({ count: 1 });
    await ctx.sql`update card_states set due = ${at('5 days')} where user_id = ${ids.owner}::uuid`;
    await asOwner('PATCH', `/cards/${library.card}`, { suspended: true });
    expect(await asOwner('GET', '/study/summary')).toMatchObject({ due: 0 });
    expect((await asOwner('GET', '/study/summary')).soon).toBeUndefined();
    expect((await asOther('GET', '/study/summary')).soon).toMatchObject({ count: 1 });
  });

  it('gives each their own number of new cards a day', async () => {
    for (let i = 0; i < 12; i++)
      await asOwner('POST', '/cards', { bookId: library.book, question: `Q${i}`, answer: 'A' });
    const left = async (as: As) => {
      const all = await as('GET', '/review/next');
      const { deck } = await as('GET', `/decks/${library.deck}`);
      expect((await as('GET', '/study/summary')).due).toBe(all.remaining);
      expect(deck.due).toBe(all.remaining);
      return all.remaining;
    };
    await asOther('PATCH', '/settings', { newCardsPerDay: 10 });
    // Both have 10 a day, and the owner has had one.
    expect([await left(asOwner), await left(asOther)]).toEqual([9, 10]);
    for (let i = 0; i < 3; i++) {
      const { item } = await asOther('GET', '/review/next');
      await review(asOther, item.card.id, 'easy');
    }
    expect([await left(asOwner), await left(asOther)]).toEqual([9, 7]);
    await asOther('PATCH', '/settings', { newCardsPerDay: 20 });
    expect([await left(asOwner), await left(asOther)]).toEqual([9, 11]);
    expect(await left(asThird)).toBe(14);
  });

  it('counts each one’s own reviews in the statistics', async () => {
    const card = await reviewed();
    await ctx.sql`insert into card_reviews (user_id, card_id, kind, rating, state_before, duration_ms, reviewed_at) values
      (${ids.owner}::uuid, ${card}::uuid, 'review', 1, 2, 120000, now() - interval '3 days'),
      (${ids.owner}::uuid, ${card}::uuid, 'review', 3, 2, 120000, now() - interval '4 days')`;
    const mine = await asOwner('GET', '/study/stats');
    expect(mine).toMatchObject({ reviews30d: 3, retention30d: 0.5, retentionSamples: 2 });
    expect(mine.studyDays).toHaveLength(3);
    await review(asOther, card, 'again', 180_000);
    const theirs = await asOther('GET', '/study/stats');
    expect(theirs).toMatchObject({
      reviewsToday: 1,
      reviews30d: 1,
      minutesToday: 3,
      retentionSamples: 0,
    });
    expect(theirs.studyDays).toHaveLength(1);
    expect((await asOther('GET', '/review/next')).done).toEqual({
      total: 1,
      firstTry: 0,
      again: 1,
    });
    expect(await asOwner('GET', '/study/stats')).toEqual(mine);
  });

  it('undoes one’s own last review, not the last there is', async () => {
    const card = await reviewed();
    await refused(asOther('POST', '/review/undo'), 404);
    await review(asOther, card, 'again');
    const theirs = await cardOf(asOther, card);
    // The owner's was before that, and of the same card.
    const undone = await asOwner('POST', '/review/undo');
    expect(undone.card).toMatchObject({ id: card, state: 'new' });
    expect(await cardOf(asOther, card)).toEqual(theirs);
    await refused(asOwner('POST', '/review/undo'), 404);
    expect((await asOther('GET', '/study/stats')).reviewsToday).toBe(1);
    expect((await asOwner('GET', '/study/stats')).reviewsToday).toBe(0);

    expect((await asOther('POST', '/review/undo')).card).toMatchObject({ id: card, state: 'new' });
    expect((await asOther('GET', '/study/stats')).reviewsToday).toBe(0);
    await refused(asOther('POST', '/review/undo'), 404);
    // What takes a review back is its reviewer's, too.
    expect(
      await ctx.sql`select 1 from card_reviews v join card_reviews r on r.id = v.voids_id where v.user_id <> r.user_id`,
    ).toEqual([]);
  });

  it('is only its maker’s to change: others put a card aside for themselves', async () => {
    const all = await everyRow();
    const agent = await connectAs(other.writeToken);
    for (const request of [
      () => asOther('PATCH', `/cards/${library.card}`, { question: 'Mine' }),
      () => asOther('PATCH', `/cards/${library.card}`, { answer: 'Mine', suspended: true }),
      () => asOther('DELETE', `/cards/${library.card}`),
    ])
      await refused(request(), 403);
    const no = await use(agent, 'update_card', { card_id: library.card, answer: 'Mine' });
    expect(no.isError).toBe(true);
    expect(await everyRow()).toEqual(all);

    await use(agent, 'update_card', { card_id: library.card, suspended: true });
    expect((await asOther('GET', '/review/next')).remaining).toBe(1);
    expect((await asOwner('GET', '/review/next')).remaining).toBe(1);
    const mine = await cardOf(asOther, library.card);

    // New words are for everyone, and leave each schedule as it was.
    await review(asOther, await reviewed(), 'good');
    const schedules = await ctx.sql`select * from card_states order by user_id, card_id`;
    await asOwner('PATCH', `/cards/${library.card}`, { question: 'Better?' });
    expect(await cardOf(asOther, library.card)).toEqual({
      ...mine,
      question: 'Better?',
      updatedAt: expect.any(String),
    });
    expect(await ctx.sql`select * from card_states order by user_id, card_id`).toEqual(schedules);
  });

  it('has two first reviews at once count one after the other', async () => {
    await Promise.all([1, 2, 3].map(() => review(asOther, library.card, 'good')));
    const [s] = await ctx.sql`select reps from card_states
      where user_id = ${ids.other}::uuid and card_id = ${library.card}::uuid`;
    expect(s).toEqual({ reps: 3 });
  });
});

describe('a deck that isn’t shared, or whose book isn’t', () => {
  const HIDE: [string, () => Promise<unknown>][] = [
    [
      'its deck is private',
      () => ctx.sql`update decks set shared_at = null where id = ${library.deck}::uuid`,
    ],
    [
      'its book is private',
      () => ctx.sql`update books set shared_at = null where id = ${library.book}::uuid`,
    ],
    ['its book is in the trash', () => asOwner('DELETE', `/books/${library.book}`)],
  ];

  it.each(HIDE)('is gone for others when %s, with what they did kept', async (_why, hide) => {
    const card = await reviewed();
    await review(asOther, card, 'good');
    const comesUp = (when: Date) =>
      ctx.sql`update card_states set due = ${when} where user_id = ${ids.other}::uuid`;
    const longAgo = new Date(Date.UTC(2026, 0, 1));
    await comesUp(longAgo);
    const mine = await studyOf(asOther, other);
    expect(mine['/study/summary'].due).toBe(2);
    const stats = await asOther('GET', '/study/stats');
    await hide();
    // Neither as due, nor as what comes up next.
    for (const when of [new Date(Date.now() + 3_600_000), longAgo]) {
      await comesUp(when);
      expect(await asOther('GET', '/study/summary')).toEqual({ due: 0, minutes: 0, fromBooks: [] });
    }
    const all = await everyRow();
    expect((await asOther('GET', '/decks')).items).toEqual([]);
    for (const next of ['/review/next', `/review/next?deckId=${library.deck}`])
      expect(await asOther('GET', next)).toMatchObject({ item: null, remaining: 0 });
    // (What they did today still counts, and gives nothing away.)
    const now = await asOther('GET', '/study/stats');
    expect({ ...now, forecast: [] }).toEqual({ ...stats, forecast: [] });
    expect(now.forecast.every((d: any) => d.count === 0)).toBe(true);
    for (const request of [
      () => asOther('GET', `/decks/${library.deck}`),
      () => asOther('PATCH', `/cards/${card}`, { suspended: true }),
      () => asOther('PATCH', `/cards/${card}`, { question: 'Mine' }),
      () => asOther('PATCH', `/cards/${card}`, {}),
      () => asOther('DELETE', `/cards/${card}`),
      () => review(asOther, card, 'good'),
      () => asOther('POST', '/review/undo'),
    ])
      await refused(request(), 404);
    const agent = await connectAs(other.writeToken);
    for (const [tool, args] of [
      ['get_deck', { book_id: library.book }],
      ['update_card', { card_id: card, suspended: true }],
    ] as const)
      expect((await use(agent, tool, args)).isError, tool).toBe(true);
    expect(await agentSays(other, 'list_decks', {})).toBe('No flashcards yet.');
    expect(await everyRow()).toEqual(all);
    // Its owner can go on with a card they have open, also from the trash.
    await review(asOwner, card, 'good');
    await asOwner('POST', '/review/undo');

    await ctx.sql`update decks set shared_at = now() where id = ${library.deck}::uuid`;
    await ctx.sql`update books set shared_at = now(), deleted_at = null where id = ${library.book}::uuid`;
    expect(await studyOf(asOther, other)).toEqual(mine);
  });
});

describe('what comes up next, and decks without cards', () => {
  it('leaves out cards of a book one can’t see any more', async () => {
    const make = { bookId: library.other, question: 'Pip’s?', answer: 'Yes' };
    await review(asOther, (await asOther('POST', '/cards', make)).id, 'good');
    await review(asOther, await reviewed(), 'good');
    await asOther('PATCH', `/cards/${library.card}`, { suspended: true });
    await ctx.sql`update card_states set due = now() + interval '1 hour' where user_id = ${ids.other}::uuid`;
    expect((await asOther('GET', '/study/summary')).soon).toMatchObject({ count: 2 });
    await ctx.sql`update books set shared_at = null where id = ${library.book}::uuid`;
    expect((await asOther('GET', '/study/summary')).soon).toMatchObject({ count: 1 });
  });

  it('gives one’s own book a deck to make a first card in, the same one each time', async () => {
    await ctx.sql`delete from decks where book_id = ${library.other}::uuid`;
    const { deck } = await asOwner('GET', `/books/${library.other}`);
    expect(deck).toMatchObject({ total: 0 });
    expect(deck.id).not.toBe(NO_DECK);
    expect((await asOwner('GET', `/decks/${deck.id}`)).cards).toEqual([]);
    expect((await asOwner('GET', `/books/${library.other}`)).deck.id).toBe(deck.id);
  });

  it('says nothing of someone’s shared deck until it has cards', async () => {
    await asOwner('GET', `/books/${library.other}`);
    await ctx.sql`update decks set shared_at = now() where book_id = ${library.other}::uuid`;
    expect((await asOther('GET', '/decks')).items.map((d: any) => d.id)).toEqual([library.deck]);
    const agent = await connectAs(other.readToken);
    expect((await use(agent, 'get_deck', { book_id: library.other })).isError).toBe(true);
  });
});

describe('cards of one’s own on a book someone shared', () => {
  it('go into a deck of one’s own, that nobody else sees', async () => {
    const mine = await studyOf(asOwner, owner);
    const thirds = await studyOf(asThird, third);
    const before = await everything(ids.other);
    // Opening the book makes no deck; the first card does.
    const book = (as: As) => as('GET', `/books/${library.book}`);
    expect((await book(asOther)).deck).toEqual({ id: NO_DECK, total: 0, due: 0, new: 0 });
    const card = await asOther('POST', '/cards', {
      bookId: library.book,
      question: 'Pip’s own?',
      answer: 'Yes',
    });
    await agentSays(other, 'add_cards', {
      book_id: library.book,
      cards: [
        { question: 'Pip’s agent’s?', answer: 'Yes' },
        { question: 'Pip’s own?', answer: 'Again' },
      ],
    });
    expect(card.deckId).not.toBe(library.deck);
    expect((await book(asOther)).deck).toEqual({ id: card.deckId, total: 2, due: 2, new: 2 });
    expect((await asOther('GET', `/decks/${card.deckId}`)).cards).toHaveLength(2);
    expect((await asOther('GET', '/decks')).items.map((d: any) => [d.id, d.total])).toEqual([
      [card.deckId, 2],
      [library.deck, 2],
    ]);
    // Both decks come up, and each can be studied by itself.
    expect((await asOther('GET', '/review/next')).remaining).toBe(4);
    expect((await asOther('GET', `/review/next?deckId=${card.deckId}`)).remaining).toBe(2);
    const agents = await agentSays(other, 'get_deck', { book_id: library.book });
    expect(agents).toContain('Pip’s own?');
    expect(agents).toMatch(new RegExp(`Where is ${MARK}[^]*someone else’s`));
    await review(asOther, card.id, 'good');

    expect(await studyOf(asOwner, owner)).toEqual(mine);
    expect(await studyOf(asThird, third)).toEqual(thirds);
    expect(JSON.stringify(thirds) + JSON.stringify(mine)).not.toContain('Pip');
    expect(await everything(ids.other)).toEqual(before);
    for (const as of [asOwner, asThird]) {
      await refused(as('GET', `/decks/${card.deckId}`), 404);
      await refused(review(as, card.id, 'good'), 404);
      await refused(as('PATCH', `/cards/${card.id}`, { suspended: true }), 404);
      await refused(as('DELETE', `/cards/${card.id}`), 404);
      expect((await as('GET', `/review/next?deckId=${card.deckId}`)).remaining).toBe(0);
    }
    // Shared, everyone finds it, the book's owner too, and only its maker can change it.
    await ctx.sql`update decks set shared_at = now() where id = ${card.deckId}::uuid`;
    for (const as of [asOwner, asThird]) {
      expect((await as('GET', `/decks/${card.deckId}`)).cards).toHaveLength(2);
      expect((await as('GET', '/decks')).items).toHaveLength(2);
      await refused(as('DELETE', `/cards/${card.id}`), 403);
    }
    // The deck the book names is still each one's own.
    expect((await book(asOwner)).deck.id).toBe(library.deck);
    await asOther('DELETE', `/cards/${card.id}`);
  });

  it('move along when its owner joins the book with another, as private as they were', async () => {
    const make = (as: As, bookId: string, question: string) =>
      as('POST', '/cards', { bookId, question, answer: 'A' });
    const [a, b] = [
      await make(asOther, library.other, 'Pip, days?'),
      await make(asOther, library.book, 'Pip, nights?'),
    ];
    await make(asOwner, library.other, 'Private?');
    await review(asOther, a.id, 'good');
    const was = await cardOf(asOther, a.id, a.deckId);
    // Pip shares one of the two decks. The owner's shared one takes in a private one.
    await ctx.sql`update decks set shared_at = now() where id = ${a.deckId}::uuid`;
    await asOwner('POST', `/books/${library.book}/merge`, { bookIds: [library.other] });

    const deck = await asOther('GET', `/decks/${b.deckId}`);
    expect(deck.cards.map((c: any) => c.question).sort()).toEqual(['Pip, days?', 'Pip, nights?']);
    expect(await cardOf(asOther, a.id, b.deckId)).toEqual({
      ...was,
      deckId: b.deckId,
      bookId: library.book,
    });
    expect((await asOwner('GET', `/decks/${library.deck}`)).cards).toHaveLength(3);
    expect(await ctx.sql`select id from decks where shared_at is not null`).toEqual([]);
    await refused(asThird('GET', `/decks/${library.deck}`), 404);
    await refused(asOwner('GET', `/decks/${b.deckId}`), 404);
  });

  it('stay shared when the deck they join is empty, and take in an empty one without a change', async () => {
    const [empty] = await ctx.sql<{ id: string }[]>`
      insert into decks (book_id, owner_id) values (${library.other}::uuid, ${ids.owner}::uuid) returning id`;
    await asOwner('POST', `/books/${library.other}/merge`, { bookIds: [library.book] });
    expect((await asThird('GET', `/decks/${empty!.id}`)).cards).toHaveLength(2);
    await reset();
    await ctx.sql`update books set shared_at = now() where owner_id = ${ids.owner}::uuid`;
    await ctx.sql`update decks set shared_at = now() where id = ${library.deck}::uuid`;
    await asOwner('GET', `/books/${library.other}`);
    await asOwner('POST', `/books/${library.book}/merge`, { bookIds: [library.other] });
    expect((await asThird('GET', `/decks/${library.deck}`)).cards).toHaveLength(2);
  });
});

describe('live updates about cards', () => {
  it('go to whoever sees what changed', async () => {
    const heard: Record<string, LiveEvent[]> = { owner: [], other: [], third: [] };
    const people = { owner, other, third };
    const stops = Object.entries(people).map(([name, p]) =>
      ctx.hub!.subscribe(mayHear(p.ctx), (e) => {
        if ((e.data as any).reason === 'cards_changed') heard[name]!.push(e);
      }),
    );
    const hears = async (work: () => Promise<unknown>) => {
      for (const n of Object.keys(heard)) heard[n] = [];
      await work();
      await settle();
      return Object.keys(heard).filter((n) => heard[n]!.length);
    };
    const add = (p: TestPerson, q: string) => () =>
      agentSays(p, 'add_cards', { book_id: library.book, cards: [{ question: q, answer: 'A' }] });
    const update = (p: TestPerson, args: object) => () =>
      agentSays(p, 'update_card', { card_id: library.card, ...args });
    expect(await hears(update(owner, { answer: 'New' }))).toEqual(['owner', 'other', 'third']);
    expect(await hears(update(owner, { suspended: true }))).toEqual(['owner']);
    expect(await hears(update(other, { suspended: true }))).toEqual(['other']);
    expect(await hears(add(owner, 'One more?'))).toEqual(['owner', 'other', 'third']);
    expect(await hears(add(other, 'Pip’s?'))).toEqual(['other']);
    await ctx.sql`update decks set shared_at = null where id = ${library.deck}::uuid`;
    expect(await hears(update(owner, { answer: 'Newer' }))).toEqual(['owner']);
    for (const stop of stops) stop();
    await ctx.sql`update decks set shared_at = now() where id = ${library.deck}::uuid`;
    await ctx.sql`update books set shared_at = null where id = ${library.book}::uuid`;
    expect(await audienceOfDeck(system(ctx), library.deck)).toEqual({ people: [ids.owner] });
  });
});

describe('notes on a book someone shared', () => {
  const note = (title: string, more: object = {}) => ({
    kind: 'summary',
    title,
    format: 'markdown',
    body: `${title}, all of it.`,
    provenance: { madeBy: 'owner' },
    ...more,
  });
  const save = async (as: As, title: string, more?: object) =>
    (await as('POST', `/books/${library.book}/derived`, note(title, more))).id as string;

  /** Who finds a note, wherever it could turn up, and hears when it changes. */
  async function whoSees(id: string, title: string) {
    const out: string[] = [];
    for (const [name, as, p] of [
      ['owner', asOwner, owner],
      ['other', asOther, other],
      ['third', asThird, third],
    ] as const) {
      const status = (url: string) =>
        as('GET', url).then(
          () => 200,
          // (A note's content isn't JSON.)
          (e: Error) => (e instanceof SyntaxError ? 200 : Number(e.message.slice(0, 3))),
        );
      const found = await status(`/derived/${id}`);
      const sees = found === 200;
      if (!sees) expect(found, name).toBe(404);
      expect(await status(`/derived/${id}?version=1`), name).toBe(found);
      expect(await status(`/derived/${id}/content`), name).toBe(found);
      for (const url of [`/books/${library.book}`, `/books/${library.book}/derived`])
        expect(JSON.stringify(await as('GET', url)).includes(title), `${name} ${url}`).toBe(sees);
      const book = await agentSays(p, 'get_book', { book_id: library.book });
      expect(book.includes(title), `${name}: ${book}`).toBe(sees);
      const read = await use(await connectAs(p.readToken), 'get_notes', { item_id: id });
      expect(read.isError, name).toBe(!sees);
      expect(read.text.includes(title), name).toBe(sees);
      expect(mayHear(p.ctx)(await audienceOfDerived(system(ctx), id)), name).toBe(sees);
      if (sees) out.push(name);
    }
    return out;
  }

  it('are their maker’s, private until shared, and nobody else’s to change', async () => {
    const before = await everything(ids.other);
    const pips = await save(asOther, 'Pip’s view');
    const saved = await agentSays(other, 'save_notes', {
      book_id: library.book,
      kind: 'chapter_notes',
      title: 'Pip’s agent’s view',
      markdown: 'Short.',
      from_chapter: 1,
    });
    const agents = /item_id: ([0-9a-f-]+)/.exec(saved)![1]!;
    expect(await everything(ids.other)).toEqual(before);
    expect(await whoSees(pips, 'Pip’s view')).toEqual(['other']);
    expect(await whoSees(agents, 'Pip’s agent’s view')).toEqual(['other']);
    expect(await whoSees(library.notes, `${MARK} in short`)).toEqual(['owner']);

    const changes: [string, string, unknown?][] = [
      [
        'POST',
        `/derived/${pips}/versions`,
        { format: 'markdown', body: 'No', provenance: { madeBy: 'owner' } },
      ],
      ['PATCH', `/derived/${pips}`, { title: 'No' }],
      ['DELETE', `/derived/${pips}/versions/1`],
      ['DELETE', `/derived/${pips}`],
    ];
    const all = await everyRow();
    for (const [method, url, body] of changes)
      for (const as of [asOwner, asThird]) await refused(as(method, url, body), 404);
    await ctx.sql`update derived_items set shared_at = now() where id = ${pips}::uuid`;
    expect(await whoSees(pips, 'Pip’s view')).toEqual(['owner', 'other', 'third']);
    expect(await whoSees(agents, 'Pip’s agent’s view')).toEqual(['other']);
    for (const [method, url, body] of changes)
      for (const as of [asOwner, asThird]) await refused(as(method, url, body), 403);
    const agent = await connectAs(owner.writeToken);
    expect((await use(agent, 'update_notes', { item_id: pips, markdown: 'No' })).isError).toBe(
      true,
    );
    await ctx.sql`update derived_items set shared_at = null where id = ${pips}::uuid`;
    expect(await everyRow()).toEqual(all);

    // A shared note goes with the book when that isn't shared any more.
    await ctx.sql`update derived_items set shared_at = now() where id = ${library.notes}::uuid`;
    expect(await whoSees(library.notes, `${MARK} in short`)).toEqual(['owner', 'other', 'third']);
    await ctx.sql`update books set shared_at = null where id = ${library.book}::uuid`;
    await refused(asOther('GET', `/derived/${library.notes}`), 404);
    await refused(asOther('GET', `/derived/${library.notes}/content`), 404);
  });

  it('don’t name a file the reader can’t see', async () => {
    const added = await addNarration(other.ctx, library, 'Fedallah');
    const at = (audioMs: number) => ({ editionId: added.edition, audioMs });
    const id = await save(asOther, 'Heard', {
      sources: [library.ebook, added.edition],
      scope: { editionId: added.edition, chapter: 'One', start: at(0), end: at(9) },
    });
    const card = await asOther('POST', '/cards', {
      bookId: library.book,
      question: 'Heard where?',
      answer: 'Here',
      source: { label: 'One', locator: at(5) },
    });
    await ctx.sql`update derived_items set shared_at = now() where id = ${id}::uuid`;
    await ctx.sql`update decks set shared_at = now() where id = ${card.deckId}::uuid`;
    const theirs = await asOther('GET', `/derived/${id}`);
    expect(theirs.sources).toEqual([library.ebook, added.edition]);
    expect(theirs.scope).toMatchObject({ chapter: 'One', start: at(0) });
    expect((await cardOf(asOther, card.id, card.deckId)).source.locator).toEqual(at(5));
    for (const as of [asOwner, asThird]) {
      const seen = [
        await as('GET', `/derived/${id}`),
        await as('GET', `/books/${library.book}`),
        await as('GET', `/decks/${card.deckId}`),
        await as('GET', `/review/next?deckId=${card.deckId}`),
        await as('PATCH', `/cards/${card.id}`, { suspended: false }),
        await review(as, card.id, 'good'),
        await as('POST', '/review/undo'),
      ];
      expect(JSON.stringify(seen)).not.toContain(added.edition);
      expect(seen[0]).toMatchObject({ sources: [library.ebook], scope: { chapter: 'One' } });
      expect(seen[2].cards[0].source).toEqual({ label: 'One' });
    }
    // Once they can see it, it's named.
    await ctx.sql`update editions set shared_at = now() where id = ${added.edition}::uuid`;
    expect((await asThird('GET', `/derived/${id}`)).sources).toHaveLength(2);
    expect((await cardOf(asThird, card.id, card.deckId)).source.locator).toEqual(at(5));
    // What they made of it themselves goes on naming it.
    const thirds = await save(asThird, 'Also heard', { sources: [added.edition] });
    await ctx.sql`update editions set shared_at = null where id = ${added.edition}::uuid`;
    expect((await asThird('GET', `/derived/${thirds}`)).sources).toEqual([added.edition]);
  });

  it('stay when the book’s owner removes the edition they are about', async () => {
    const at = { editionId: library.extra, fraction: 0.1 };
    const scope = { editionId: library.extra, chapter: 'One', start: at, end: at };
    const [pips, mine] = [
      await save(asOther, 'Pip’s', { sources: [library.extra], scope }),
      await save(asOwner, 'Mine', { sources: [library.extra], scope }),
    ];
    await asOwner('DELETE', `/editions/${library.extra}`);
    const left = await asOther('GET', `/derived/${pips}`);
    expect(left).toMatchObject({ title: 'Pip’s', sources: [], body: 'Pip’s, all of it.' });
    expect(left.scope).toEqual({ chapter: 'One' });
    await refused(asOwner('GET', `/derived/${mine}`), 404);
  });
});
