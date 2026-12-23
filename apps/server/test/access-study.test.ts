/**
 * Studying a book that everyone sees: each person's cards are their own, and nobody else's to see. Notes someone
 * keeps to themselves, next to shared ones. (Nothing can be shared in the app yet, so these say so in the database.)
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vite-plus/test';
import { type LiveEvent } from '../src/lib/events.js';
import { audienceOfDerived, mayHear } from '../src/services/access.js';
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

const NOBODY = '00000000-0000-0000-0000-000000000000';
type As = typeof asOwner;

beforeAll(() => startWorld('study'));
afterAll(stopWorld);
beforeEach(async () => {
  await reset();
  await ctx.sql`update books set shared_at = now() where id in (${library.book}::uuid, ${library.other}::uuid)`;
});

/** Everything about cards that someone is told, by the API and as an agent. */
async function studyOf(as: As, p: TestPerson) {
  const urls = [
    '/decks',
    `/decks/${library.book}`,
    '/study/summary',
    '/study/stats',
    '/review/next',
    `/review/next?deckId=${library.book}`,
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
/** The card the owner has reviewed once. */
const reviewed = async () =>
  (
    await ctx.sql<{ id: string }[]>`
    select id from cards where deck_id = ${library.deck}::uuid and id <> ${library.card}::uuid`
  )[0]!.id;
const refused = async (request: Promise<unknown>, status: number) =>
  expect(request).rejects.toThrow(new RegExp(`^${status} `));

/** A card the other person makes on the owner's shared book. */
const make = (as: As, question: string, bookId = library.book, more: object = {}) =>
  as('POST', '/cards', { bookId, question, answer: 'A', ...more });

describe('a first card on a book someone shared', () => {
  /** What either app asks to make one: the book, the deck it names, and what comes up in it. */
  const open = async (as: As, bookId: string) => {
    const { deck } = await as('GET', `/books/${bookId}`);
    return {
      id: deck.id as string,
      counts: deck,
      deck: await as('GET', `/decks/${deck.id}`),
      next: await as('GET', `/review/next?deckId=${deck.id}`),
    };
  };

  it('can be made from the deck the book leads to, which is empty until then', async () => {
    const all = await everyRow();
    for (const [book, title] of [
      [library.book, `${MARK} Nights`],
      [library.other, `${MARK} Days`],
    ] as const) {
      const before = await open(asOther, book);
      expect(before.counts).toEqual({ id: book, total: 0, due: 0, new: 0 });
      expect(before.deck).toEqual({
        deck: {
          id: book,
          bookId: book,
          title: `${title} flashcards`,
          bookTitle: title,
          total: 0,
          due: 0,
          new: 0,
          suspended: 0,
        },
        cards: [],
      });
      expect(before.next).toMatchObject({ item: null, remaining: 0, done: { total: 0 } });
      expect(await agentSays(other, 'get_deck', { book_id: book })).toContain('0 cards');
      expect(JSON.stringify(before)).not.toContain(library.deck);
    }
    expect((await asOther('GET', '/decks')).items).toEqual([]);
    // Looking makes nothing.
    expect(await everyRow()).toEqual(all);

    const card = await make(asOther, 'Pip’s first?');
    expect([library.deck, library.book]).not.toContain(card.deckId);
    // The app has the page open by the book's id, and goes on with that.
    const { deck, cards } = await asOther('GET', `/decks/${library.book}`);
    expect(deck).toMatchObject({ id: card.deckId, bookId: library.book, total: 1, new: 1 });
    expect(cards.map((c: any) => c.question)).toEqual(['Pip’s first?']);
    const next = await asOther('GET', `/review/next?deckId=${library.book}`);
    expect(next).toMatchObject({ item: { card: { id: card.id } }, remaining: 1 });
    await make(asOther, 'Pip’s second?');
    const after = await asOther('POST', `/review/${card.id}`, {
      rating: 'easy',
      durationMs: 9,
      deckId: library.book,
    });
    expect(after).toMatchObject({ next: { card: { question: 'Pip’s second?' } }, remaining: 1 });
    expect((await asOther('GET', `/review/next?deckId=${library.book}`)).done.total).toBe(1);
    // From then on the book leads to the deck itself.
    expect(await open(asOther, library.book)).toMatchObject({
      id: card.deckId,
      counts: { total: 2 },
      deck: { deck: { total: 2 } },
      next: { remaining: 1 },
    });
  });

  it('leads nowhere for a book one doesn’t see', async () => {
    await ctx.sql`update books set shared_at = null where id = ${library.book}::uuid`;
    for (const id of [library.book, library.deck, NOBODY]) {
      await expect(asOther('GET', `/decks/${id}`)).rejects.toThrow(/^404 .*Deck not found/);
      expect(await asOther('GET', `/review/next?deckId=${id}`)).toMatchObject({ remaining: 0 });
    }
    const agent = await connectAs(other.writeToken);
    expect((await use(agent, 'get_deck', { book_id: library.book })).isError).toBe(true);
    await refused(make(asOther, 'Mine?'), 404);
  });

  it('is there from the start on one’s own book, in the same deck each time', async () => {
    await ctx.sql`delete from decks where book_id = ${library.other}::uuid`;
    const mine = await open(asOwner, library.other);
    expect(mine.counts).toMatchObject({ total: 0 });
    expect(mine.id).not.toBe(library.other);
    expect((await open(asOwner, library.other)).id).toBe(mine.id);
    await ctx.sql`delete from decks where book_id = ${library.other}::uuid`;
    expect((await asOwner('GET', `/decks/${library.other}`)).deck.id).not.toBe(library.other);
  });
});

describe('cards on a book that several people read', () => {
  it('are each one’s own, and nobody else’s to see or change', async () => {
    const mine = await studyOf(asOwner, owner);
    const thirds = await studyOf(asThird, third);
    const before = await everything(ids.other);
    const card = await make(asOther, 'Pip’s own?');
    await agentSays(other, 'add_cards', {
      book_id: library.book,
      cards: [
        { question: 'Pip’s agent’s?', answer: 'Yes' },
        { question: 'Pip’s own?', answer: 'Again' },
      ],
    });
    const theirs = await studyOf(asOther, other);
    expect(theirs['/decks'].items.map((d: any) => [d.id, d.total])).toEqual([[card.deckId, 2]]);
    expect(theirs[`/books/${library.book}`].deck).toMatchObject({ id: card.deckId, total: 2 });
    expect(theirs[`/decks/${library.book}`].cards).toHaveLength(2);
    expect(theirs['/review/next'].remaining).toBe(2);
    expect(theirs.get_deck).toContain('Pip’s own?');
    expect(theirs.list_decks).toContain('2 cards, 2 due, 2 new');
    const said = JSON.stringify({ ...theirs, [`/books/${library.book}`]: null });
    for (const what of [`Where is ${MARK}`, library.deck, library.card])
      expect(said).not.toContain(what);

    await review(asOther, card.id, 'good');
    expect(await studyOf(asOwner, owner)).toEqual(mine);
    expect(await studyOf(asThird, third)).toEqual(thirds);
    expect(JSON.stringify(thirds) + JSON.stringify(mine)).not.toContain('Pip');
    expect(await everything(ids.other)).toEqual(before);
    const all = await everyRow();
    // (The third has no cards. The book's owner has, and sees no more of someone else's than they do.)
    for (const [as, p, c, deck] of [
      [asOwner, owner, card.id, card.deckId],
      [asThird, third, card.id, card.deckId],
      [asOther, other, library.card, library.deck],
      [asThird, third, library.card, library.deck],
    ] as const) {
      for (const request of [
        () => as('GET', `/decks/${deck}`),
        () => review(as, c, 'good'),
        () => as('PATCH', `/cards/${c}`, { suspended: true }),
        () => as('PATCH', `/cards/${c}`, { question: 'Mine' }),
        () => as('PATCH', `/cards/${c}`, {}),
        () => as('DELETE', `/cards/${c}`),
      ])
        await refused(request(), 404);
      const agent = await connectAs(p.writeToken);
      expect((await use(agent, 'update_card', { card_id: c, answer: 'Mine' })).isError).toBe(true);
      expect((await as('GET', `/review/next?deckId=${deck}`)).remaining).toBe(0);
    }
    expect(await everyRow()).toEqual(all);
    await asOther('DELETE', `/cards/${card.id}`);
    expect((await asOther('GET', '/decks')).items[0].total).toBe(1);
  });

  it('stay so if a deck was ever marked as shared', async () => {
    // (The column is left from an earlier plan. Nothing may read it.)
    await ctx.sql`update decks set shared_at = now()`;
    const theirs = JSON.stringify({ ...(await studyOf(asOther, other)) });
    expect(theirs).not.toContain(library.deck);
    expect(theirs).not.toContain(library.card);
    await refused(asOther('GET', `/decks/${library.deck}`), 404);
  });

  it('come up, and count, for each by their own answers and settings', async () => {
    for (let i = 0; i < 12; i++) await make(asOther, `Q${i}`);
    const left = async (as: As) => {
      const all = await as('GET', '/review/next');
      const { deck } = await as('GET', `/decks/${library.book}`);
      expect((await as('GET', '/study/summary')).due).toBe(all.remaining);
      expect(deck.due).toBe(all.remaining);
      return all.remaining;
    };
    await asOther('PATCH', '/settings', { newCardsPerDay: 10 });
    // The owner has one new card, and had one of their ten for today.
    expect([await left(asOwner), await left(asOther)]).toEqual([1, 10]);
    const mine = await studyOf(asOwner, owner);
    for (let i = 0; i < 3; i++) {
      const { item } = await asOther('GET', '/review/next');
      await review(asOther, item.card.id, 'easy', 60_000);
    }
    expect([await left(asOwner), await left(asOther)]).toEqual([1, 7]);
    const stats = await asOther('GET', '/study/stats');
    expect(stats).toMatchObject({ reviewsToday: 3, reviews30d: 3, minutesToday: 3 });
    expect((await asOther('GET', '/review/next')).done).toMatchObject({ total: 3, firstTry: 3 });
    expect(await studyOf(asOwner, owner)).toEqual(mine);
    await asOther('PATCH', '/settings', { newCardsPerDay: 20 });
    expect([await left(asOwner), await left(asOther)]).toEqual([1, 9]);
    expect(await left(asThird)).toBe(0);
  });

  it('are taken back one’s own last review first, not the last there is', async () => {
    const card = await reviewed();
    await refused(asOther('POST', '/review/undo'), 404);
    const pips = await make(asOther, 'Pip’s?');
    await review(asOther, pips.id, 'again');
    const undone = await asOwner('POST', '/review/undo');
    expect(undone.card).toMatchObject({ id: card, state: 'new' });
    await refused(asOwner('POST', '/review/undo'), 404);
    expect((await asOther('GET', '/study/stats')).reviewsToday).toBe(1);
    expect((await asOther('POST', '/review/undo')).card).toMatchObject({ id: pips.id });
    await refused(asOther('POST', '/review/undo'), 404);
    // What takes a review back is its reviewer's, too.
    expect(
      await ctx.sql`select 1 from card_reviews v join card_reviews r on r.id = v.voids_id where v.user_id <> r.user_id`,
    ).toEqual([]);
  });

  it('count one after the other when two first reviews come at once', async () => {
    const card = await make(asOther, 'Pip’s?');
    await Promise.all([1, 2, 3].map(() => review(asOther, card.id, 'good')));
    expect(
      await ctx.sql`select user_id, reps from card_states where card_id = ${card.id}::uuid`,
    ).toEqual([{ user_id: ids.other, reps: 3 }]);
  });

  it('move along when its owner joins the book with another, each into their maker’s deck', async () => {
    const [a, b] = [
      await make(asOther, 'Pip, days?', library.other),
      await make(asOther, 'Pip, nights?'),
    ];
    await make(asOwner, 'Private?', library.other);
    await review(asOther, a.id, 'good');
    const was = await cardOf(asOther, a.id, a.deckId);
    await asOwner('POST', `/books/${library.book}/merge`, { bookIds: [library.other] });
    const deck = await asOther('GET', `/decks/${b.deckId}`);
    expect(deck.cards.map((c: any) => c.question).sort()).toEqual(['Pip, days?', 'Pip, nights?']);
    expect(await cardOf(asOther, a.id, b.deckId)).toEqual({
      ...was,
      deckId: b.deckId,
      bookId: library.book,
    });
    expect((await asOwner('GET', `/decks/${library.deck}`)).cards).toHaveLength(3);
    await refused(asOwner('GET', `/decks/${b.deckId}`), 404);
  });

  it('send live updates to nobody else', async () => {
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
    expect(await hears(update(owner, { answer: 'New' }))).toEqual(['owner']);
    expect(await hears(update(owner, { suspended: true }))).toEqual(['owner']);
    expect(await hears(add(owner, 'One more?'))).toEqual(['owner']);
    expect(await hears(add(other, 'Pip’s?'))).toEqual(['other']);
    for (const stop of stops) stop();
  });
});

describe('cards on a book that one can’t see any more', () => {
  const HIDE: [string, () => Promise<unknown>][] = [
    [
      'it is private',
      () => ctx.sql`update books set shared_at = null where id = ${library.book}::uuid`,
    ],
    ['it is in the trash', () => asOwner('DELETE', `/books/${library.book}`)],
  ];

  it.each(HIDE)('are gone while %s, with what was done kept', async (_why, hide) => {
    const [card, elsewhere] = [
      await make(asOther, 'Pip, nights?'),
      await make(asOther, 'Pip, days?', library.other),
    ];
    await make(asOther, 'Never answered?');
    for (const c of [elsewhere, card]) await review(asOther, c.id, 'good');
    const comesUp = (when: Date) =>
      ctx.sql`update card_states set due = ${when} where user_id = ${ids.other}::uuid`;
    const longAgo = new Date(Date.UTC(2026, 0, 1));
    const soon = new Date(Date.now() + 3_600_000);
    await comesUp(longAgo);
    const mine = await studyOf(asOther, other);
    expect(mine['/study/summary'].due).toBe(3);
    const stats = await asOther('GET', '/study/stats');
    await hide();
    // Neither as due, nor as what comes up next.
    await comesUp(soon);
    expect((await asOther('GET', '/study/summary')).soon).toMatchObject({ count: 1 });
    await comesUp(longAgo);
    expect(await asOther('GET', '/study/summary')).toMatchObject({
      due: 1,
      fromBooks: [`${MARK} Days`],
    });
    const all = await everyRow();
    expect((await asOther('GET', '/decks')).items.map((d: any) => d.id)).toEqual([
      elsewhere.deckId,
    ]);
    for (const deck of [card.deckId, library.book])
      expect(await asOther('GET', `/review/next?deckId=${deck}`)).toMatchObject({
        item: null,
        remaining: 0,
      });
    // (What they did today still counts, and gives nothing away.)
    const now = await asOther('GET', '/study/stats');
    expect({ ...now, forecast: [] }).toEqual({ ...stats, forecast: [] });
    expect(now.forecast[0].count).toBe(1);
    for (const request of [
      () => asOther('GET', `/decks/${card.deckId}`),
      () => asOther('PATCH', `/cards/${card.id}`, { suspended: true }),
      () => asOther('PATCH', `/cards/${card.id}`, { question: 'Mine' }),
      () => asOther('PATCH', `/cards/${card.id}`, {}),
      () => asOther('DELETE', `/cards/${card.id}`),
      () => review(asOther, card.id, 'good'),
      // (The last thing they reviewed.)
      () => asOther('POST', '/review/undo'),
    ])
      await refused(request(), 404);
    const agent = await connectAs(other.writeToken);
    for (const [tool, args] of [
      ['get_deck', { book_id: library.book }],
      ['update_card', { card_id: card.id, suspended: true }],
    ] as const)
      expect((await use(agent, tool, args)).isError, tool).toBe(true);
    expect(await everyRow()).toEqual(all);
    // Its owner can go on with a card they have open, also from the trash.
    await review(asOwner, library.card, 'good');
    await asOwner('POST', '/review/undo');

    await ctx.sql`update books set shared_at = now(), deleted_at = null where id = ${library.book}::uuid`;
    expect(await studyOf(asOther, other)).toEqual(mine);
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
    await ctx.sql`update derived_items set shared_at = now() where id = ${id}::uuid`;
    const theirs = await asOther('GET', `/derived/${id}`);
    expect(theirs.sources).toEqual([library.ebook, added.edition]);
    expect(theirs.scope).toMatchObject({ chapter: 'One', start: at(0) });
    for (const as of [asOwner, asThird]) {
      const seen = [
        await as('GET', `/derived/${id}`),
        await as('GET', `/books/${library.book}`),
        await as('GET', `/books/${library.book}/derived`),
      ];
      expect(JSON.stringify(seen)).not.toContain(added.edition);
      expect(seen[0]).toMatchObject({ sources: [library.ebook], scope: { chapter: 'One' } });
    }
    // Once they can see it, it's named.
    await ctx.sql`update editions set shared_at = now() where id = ${added.edition}::uuid`;
    expect((await asThird('GET', `/derived/${id}`)).sources).toHaveLength(2);
    // What they made of it themselves goes on naming it, but a card doesn't lead there any more.
    const thirds = await save(asThird, 'Also heard', { sources: [added.edition] });
    const card = await make(asThird, 'Heard where?', library.book, {
      source: { label: 'One', locator: at(5) },
    });
    const inBook = await make(asThird, 'Read where?', library.book, {
      source: { label: 'Two', locator: { editionId: library.ebook, fraction: 0.1 } },
    });
    expect(card.source.locator).toEqual(at(5));
    await ctx.sql`update editions set shared_at = null where id = ${added.edition}::uuid`;
    expect((await asThird('GET', `/derived/${thirds}`)).sources).toEqual([added.edition]);
    const seen = [
      (await cardOf(asThird, card.id, card.deckId)).source,
      (await asThird('PATCH', `/cards/${card.id}`, { suspended: false })).source,
    ];
    expect(seen).toEqual([{ label: 'One' }, { label: 'One' }]);
    expect((await cardOf(asThird, inBook.id, card.deckId)).source).toEqual(inBook.source);
    // Where a file was that is gone, or in another book, it says still.
    await asOther('DELETE', `/editions/${added.edition}`);
    expect((await cardOf(asThird, card.id, card.deckId)).source).toEqual(card.source);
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
