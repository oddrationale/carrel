import { isDeepStrictEqual } from 'node:util';
import type {
  Card,
  CardSource,
  CreateCardRequest,
  DeckSummary,
  PatchCardRequest,
  ReviewItem,
  ReviewNextResponse,
  ReviewReceipt,
  ReviewResponse,
  StudyCards,
  StudyStats,
  StudySummary,
  UndoRequest,
} from '@carrel/shared';
import { addDays, formatDurationLabel, startOfDay } from '@carrel/shared';
import {
  previewIntervals,
  schedule,
  stateName,
  RATINGS,
  type RatingName,
  type Schedule,
} from '@carrel/shared/schedule';
import type { PersonCtx } from './context.js';
import { publish } from '../lib/events.js';
import {
  holdBook,
  inLibrary,
  onlyMe,
  ownCard,
  ownDeck,
  ownReview,
  ownSchedule,
  seeBook,
  seeCard,
  showsEdition,
  type Condition,
} from './access.js';
import { badRequest, conflict, HttpError, notFound } from '../lib/http.js';
import type { CardSchedule, ReplacedSchedules } from '../db/schema.js';
import { getSettings } from './settings.js';
import { studyDay, type StudyDay } from './study-day.js';

/** A card, and how it goes for the viewer. */
interface CardRow {
  id: string;
  deck_id: string;
  book_id: string;
  question: string;
  answer: string;
  suspended: boolean;
  source: CardSource | null;
  state: number;
  due: Date;
  stability: number;
  difficulty: number;
  scheduled_days: number;
  learning_steps: number;
  reps: number;
  lapses: number;
  last_review: Date | null;
  created_at: Date;
  updated_at: Date;
  book_title?: string;
}

export function cardFromRow(r: CardRow): Card {
  const c: Card = {
    id: r.id,
    deckId: r.deck_id,
    bookId: r.book_id,
    question: r.question,
    answer: r.answer,
    suspended: r.suspended,
    state: stateName(r.state),
    due: r.due.toISOString(),
    createdAt: r.created_at.toISOString(),
    updatedAt: r.updated_at.toISOString(),
  };
  if (r.last_review) c.lastReview = r.last_review.toISOString();
  if (r.source) c.source = r.source;
  return c;
}

function scheduleFromRow(r: CardRow): Schedule {
  return {
    state: r.state,
    due: r.due,
    stability: r.stability,
    difficulty: r.difficulty,
    scheduledDays: r.scheduled_days,
    learningSteps: r.learning_steps,
    reps: r.reps,
    lapses: r.lapses,
    lastReview: r.last_review,
  };
}

function reviewItem(r: CardRow, now: Date): ReviewItem {
  const item: ReviewItem = {
    card: cardFromRow(r),
    intervals: previewIntervals(scheduleFromRow(r), now).labels,
  };
  if (r.book_title) item.bookTitle = r.book_title;
  return item;
}

const UUID = '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$';

/**
 * The viewer's cards, each with its schedule: one they never answered is new to them. Every query on cards starts
 * here. It says nothing about the trash (ask `inLibrary` of the book), and a card doesn't lead to a file that is gone,
 * nor to one of the book that someone has taken back.
 */
const cardsOf = (ctx: PersonCtx): Condition => ctx.sql`
  (select c.id, c.deck_id, c.book_id, c.question, c.answer, c.created_at, c.updated_at,
      case when exists (select 1 from editions ce
          where ce.id = case when c.source->'locator'->>'editionId' ~* ${UUID}
            then (c.source->'locator'->>'editionId')::uuid end
          and (ce.book_id <> c.book_id or ${showsEdition(ctx, 'ce')}))
        then c.source else c.source - 'locator' end as source,
      coalesce(cs.suspended, false) as suspended, coalesce(cs.state, 0) as state, coalesce(cs.due, c.created_at) as due,
      coalesce(cs.stability, 0) as stability, coalesce(cs.difficulty, 0) as difficulty,
      coalesce(cs.scheduled_days, 0) as scheduled_days, coalesce(cs.learning_steps, 0) as learning_steps,
      coalesce(cs.reps, 0) as reps, coalesce(cs.lapses, 0) as lapses, cs.last_review
    from cards c left join card_states cs on cs.card_id = c.id and ${ownSchedule(ctx, 'cs')}
    where ${ownCard(ctx, 'c')})`;

/** One card, that the caller has checked. */
async function cardById(ctx: PersonCtx, id: string): Promise<Card> {
  const [row] = await ctx.sql<CardRow[]>`select * from ${cardsOf(ctx)} c where c.id = ${id}::uuid`;
  if (!row) throw notFound('Card not found.');
  return cardFromRow(row);
}

/**
 * Give the viewer a schedule for a card (already checked) if it's new to them, and keep it for this transaction. The
 * card first: whoever deletes it has that before its schedules.
 */
async function lockSchedule(ctx: PersonCtx, cardId: string): Promise<Schedule> {
  const { sql, viewer } = ctx;
  await sql`
    insert into card_states (user_id, card_id, due)
    select ${viewer.userId}::uuid, id, created_at from cards where id = ${cardId}::uuid for key share
    on conflict do nothing`;
  const [row] = await sql<CardRow[]>`
    select * from card_states cs where cs.card_id = ${cardId}::uuid and ${ownSchedule(ctx, 'cs')} for update`;
  if (!row) throw notFound('Card not found.');
  return scheduleFromRow(row);
}

async function saveSchedule(ctx: PersonCtx, cardId: string, s: Schedule): Promise<void> {
  await ctx.sql`
    update card_states cs set state = ${s.state}, due = ${s.due}, stability = ${s.stability},
      difficulty = ${s.difficulty}, scheduled_days = ${s.scheduledDays}, learning_steps = ${s.learningSteps},
      reps = ${s.reps}, lapses = ${s.lapses}, last_review = ${s.lastReview}
    where cs.card_id = ${cardId}::uuid and ${ownSchedule(ctx, 'cs')}`;
}

/** Do this in one transaction, as the same person. */
const inOne = async (ctx: PersonCtx, work: (tx: PersonCtx) => Promise<void>): Promise<void> => {
  await ctx.sql.begin((tx) => work({ ...ctx, sql: tx as unknown as typeof ctx.sql }));
};

/** The viewer's live (not voided) reviews. */
const live = (ctx: PersonCtx): Condition => ctx.sql`
  (select r.* from card_reviews r where r.kind = 'review' and ${ownReview(ctx, 'r')}
     and not exists (select 1 from card_reviews v where v.kind = 'void' and v.voids_id = r.id))`;

/** The viewer's own deck of a book they can see, which the caller has checked. */
export async function ensureDeck(ctx: PersonCtx, bookId: string): Promise<string> {
  const { sql, viewer } = ctx;
  const ins = await sql<{ id: string }[]>`
    insert into decks (book_id, owner_id) values (${bookId}::uuid, ${viewer.userId}::uuid)
    on conflict (book_id, owner_id) do nothing returning id`;
  const id = ins[0]?.id ?? (await ownDeckOf(ctx, bookId));
  if (!id) throw notFound('Book not found.');
  return id;
}

/** The same, when they have one. */
export async function ownDeckOf(ctx: PersonCtx, bookId: string): Promise<string | undefined> {
  const [row] = await ctx.sql<{ id: string }[]>`
    select d.id from decks d where d.book_id = ${bookId}::uuid and ${ownDeck(ctx, 'd')}`;
  return row?.id;
}

/** Tell the viewer's other devices that their cards changed. */
export function cardsChanged(ctx: PersonCtx, c: { bookId: string }) {
  void publish(
    ctx.sql,
    { type: 'library', data: { reason: 'cards_changed', bookId: c.bookId } },
    onlyMe(ctx),
  );
}

/** New cards still allowed today (New cards a day minus new cards first reviewed today). */
export async function newAllowance(ctx: PersonCtx, now = new Date()): Promise<number> {
  const { sql } = ctx;
  const settings = await getSettings(ctx);
  const { start } = await studyDay(ctx, now);
  const [row] = await sql<{ n: number }[]>`
    select count(distinct lr.card_id)::int as n from ${live(ctx)} lr
    where lr.state_before = 0 and lr.reviewed_at >= ${start}`;
  return Math.max(0, settings.newCardsPerDay - (row?.n ?? 0));
}

interface Counts {
  total: number;
  due: number;
  new: number;
  suspended: number;
  nextDue?: Date;
}

export async function deckCounts(
  ctx: PersonCtx,
  deckIds: string[],
  now = new Date(),
): Promise<Map<string, Counts>> {
  const { sql } = ctx;
  const out = new Map<string, Counts>();
  if (!deckIds.length) return out;
  const allowance = await newAllowance(ctx, now);
  const rows = await sql<
    {
      deck_id: string;
      total: number;
      due: number;
      new: number;
      suspended: number;
      next_due: Date | null;
    }[]
  >`
    select c.deck_id, count(*)::int as total,
      count(*) filter (where not c.suspended and c.state > 0 and c.due <= ${now})::int as due,
      count(*) filter (where not c.suspended and c.state = 0)::int as new,
      count(*) filter (where c.suspended)::int as suspended,
      min(c.due) filter (where not c.suspended and c.state > 0) as next_due
    from ${cardsOf(ctx)} c where c.deck_id = any(${deckIds}::uuid[]) group by c.deck_id`;
  for (const r of rows) {
    const c: Counts = {
      total: r.total,
      due: r.due + Math.min(r.new, allowance),
      new: r.new,
      suspended: r.suspended,
    };
    if (r.next_due) c.nextDue = r.next_due;
    out.set(r.deck_id, c);
  }
  return out;
}

/** The viewer's decks of books in the library. */
async function deckSummaries(ctx: PersonCtx, where: Condition): Promise<DeckSummary[]> {
  const { sql } = ctx;
  const decks = await sql<{ id: string; book_id: string; title: string }[]>`
    select d.id, d.book_id, b.title from decks d join books b on b.id = d.book_id
    where ${inLibrary(ctx, 'b')} and ${ownDeck(ctx, 'd')} and ${where}
    order by b.sort_title, b.id`;
  const counts = await deckCounts(
    ctx,
    decks.map((d) => d.id),
  );
  return decks.map((d) => deckSummary({ ...d, bookId: d.book_id }, counts.get(d.id)));
}

const NO_CARDS: Counts = { total: 0, due: 0, new: 0, suspended: 0 };

function deckSummary(d: { id: string; bookId: string; title: string }, c = NO_CARDS): DeckSummary {
  const s: DeckSummary = {
    id: d.id,
    bookId: d.bookId,
    title: `${d.title} flashcards`,
    bookTitle: d.title,
    total: c.total,
    due: c.due,
    new: c.new,
    suspended: c.suspended,
  };
  if (c.nextDue) s.nextDue = c.nextDue.toISOString();
  return s;
}

export const listDecks = (ctx: PersonCtx): Promise<DeckSummary[]> =>
  deckSummaries(ctx, ctx.sql`exists (select 1 from cards c where c.deck_id = d.id)`);

async function cardsOfDeck(ctx: PersonCtx, deckId: string): Promise<Card[]> {
  const rows = await ctx.sql<CardRow[]>`
    select * from ${cardsOf(ctx)} c where c.deck_id = ${deckId}::uuid
    order by suspended, case when state = 0 then 0 else 1 end, due, created_at`;
  return rows.map(cardFromRow);
}

type Deck = { deck: DeckSummary; cards: Card[] };

/** A deck of the viewer's, by its own id or by its book's. */
export async function getDeck(ctx: PersonCtx, id: string): Promise<Deck> {
  const [deck] = await deckSummaries(ctx, ctx.sql`d.id = ${id}::uuid`);
  if (deck) return { deck, cards: await cardsOfDeck(ctx, deck.id) };
  return deckOfBook(ctx, id).catch((e: unknown) => {
    throw e instanceof HttpError && e.status === 404 ? notFound('Deck not found.') : e;
  });
}

/**
 * The viewer's deck of a book. They have one from their first card on; until then this answers an empty one that goes
 * by the book's id, so there is somewhere to make that card.
 */
export async function deckOfBook(ctx: PersonCtx, bookId: string): Promise<Deck> {
  const book = await seeBook(ctx, bookId);
  const [deck] = await deckSummaries(ctx, ctx.sql`d.book_id = ${bookId}::uuid`);
  if (!deck) return { deck: deckSummary({ id: bookId, bookId, title: book.title }), cards: [] };
  return { deck, cards: await cardsOfDeck(ctx, deck.id) };
}

/** Cards `c` of a deck, which can go by its book's id as well (`deckOfBook`). */
const inDeck = ({ sql }: PersonCtx, id: string | undefined): Condition =>
  id ? sql`and ${id}::uuid in (c.deck_id, c.book_id)` : sql``;

export async function createCard(ctx: PersonCtx, req: CreateCardRequest): Promise<Card> {
  let card: Card | undefined;
  await inOne(ctx, async (tx) => {
    card = await addCard(tx, req);
  });
  return card!;
}

/** The same inside a transaction. */
export async function addCard(ctx: PersonCtx, req: CreateCardRequest): Promise<Card> {
  const { sql } = ctx;
  await holdBook(ctx, req.bookId);
  const deckId = await ensureDeck(ctx, req.bookId);
  // (This clock, not the transaction's: new cards come up in the order they were made.)
  const [row] = await sql<{ id: string }[]>`
    insert into cards (deck_id, book_id, question, answer, source, created_at)
    values (${deckId}::uuid, ${req.bookId}::uuid, ${req.question}, ${req.answer},
      ${req.source ? sql.json(req.source as never) : null}, ${new Date()})
    returning id`;
  return cardById(ctx, row!.id);
}

export async function patchCard(ctx: PersonCtx, id: string, req: PatchCardRequest): Promise<Card> {
  const reworded = req.question !== undefined || req.answer !== undefined;
  await seeCard(ctx, id);
  await inOne(ctx, async (tx) => {
    if (reworded)
      await tx.sql`update cards set question = coalesce(${req.question ?? null}, question),
        answer = coalesce(${req.answer ?? null}, answer), updated_at = now() where id = ${id}::uuid`;
    if (req.suspended === undefined) return;
    await lockSchedule(tx, id);
    await tx.sql`update card_states cs set suspended = ${req.suspended}
      where cs.card_id = ${id}::uuid and ${ownSchedule(ctx, 'cs')}`;
  });
  return cardById(ctx, id);
}

export async function deleteCard(ctx: PersonCtx, id: string): Promise<void> {
  await seeCard(ctx, id);
  let gone: Omit<DeletedCard, 'by'> | undefined;
  await inOne(ctx, async ({ sql }) => {
    // (The card first, as in `lockSchedule`: then no answer to it can come in between.)
    await sql`select 1 from cards where id = ${id}::uuid for update`;
    [gone] = await sql<Omit<DeletedCard, 'by'>[]>`
      select c.book_id, to_jsonb(c)::text as card,
        (select jsonb_agg(s)::text from card_states s where s.card_id = c.id) as states,
        (select jsonb_agg(r)::text from card_reviews r where r.card_id = c.id) as reviews
      from cards c where c.id = ${id}::uuid`;
    await sql`delete from cards where id = ${id}::uuid`;
  });
  if (!gone) return;
  const kept = { ...gone, by: ctx.viewer.userId };
  deleted.set(id, kept);
  setTimeout(() => deleted.get(id) === kept && deleted.delete(id), 3_600_000).unref();
}

interface DeletedCard {
  /** Whoever deleted it: it is their card */
  by: string;
  book_id: string;
  card: string;
  states: string | null;
  reviews: string | null;
}
/**
 * Deleted cards with their schedule and reviews, for Undo. Only for an hour, and until the server restarts: after that
 * the apps make a new card with the same text.
 */
const deleted = new Map<string, DeletedCard>();

/** Undo for a deleted card: the same one is back, as if nothing happened. Twice does no harm. */
export async function restoreCard(ctx: PersonCtx, id: string): Promise<Card> {
  const kept = deleted.get(id);
  if (kept?.by === ctx.viewer.userId) {
    await inOne(ctx, async (tx) => {
      const { sql } = tx;
      await holdBook(tx, kept.book_id);
      const deck = await ensureDeck(tx, kept.book_id);
      // (Asked twice at the same moment, the second waits here for the first.)
      const [back] = await sql`insert into cards select * from
        jsonb_populate_record(null::cards, ${kept.card}::text::jsonb || jsonb_build_object('deck_id', ${deck}::text))
        on conflict (id) do nothing returning id`;
      if (!back) return;
      await sql`insert into card_states select * from
        jsonb_populate_recordset(null::card_states, ${kept.states ?? '[]'}::text::jsonb)`;
      await sql`insert into card_reviews select * from
        jsonb_populate_recordset(null::card_reviews, ${kept.reviews ?? '[]'}::text::jsonb)`;
    });
  }
  await seeCard(ctx, id);
  return cardById(ctx, id);
}

async function queue(ctx: PersonCtx, deckId: string | undefined, now: Date) {
  const { sql } = ctx;
  const deckFilter = inDeck(ctx, deckId);
  const allowance = await newAllowance(ctx, now);
  const due = await sql<CardRow[]>`
    select c.*, b.title as book_title from ${cardsOf(ctx)} c join books b on b.id = c.book_id and ${inLibrary(ctx, 'b')}
    where not c.suspended and c.state > 0 and c.due <= ${now} ${deckFilter}
    order by c.due, c.id`;
  const fresh =
    allowance > 0
      ? await sql<CardRow[]>`
        select c.*, b.title as book_title from ${cardsOf(ctx)} c join books b on b.id = c.book_id and ${inLibrary(ctx, 'b')}
        where not c.suspended and c.state = 0 ${deckFilter}
        order by c.created_at, c.id limit ${allowance}`
      : [];
  return { due, fresh };
}

async function doneToday(ctx: PersonCtx, deckId: string | undefined, now: Date) {
  const { sql } = ctx;
  const deckFilter = inDeck(ctx, deckId);
  const { start } = await studyDay(ctx, now);
  const [row] = await sql<{ total: number; first_try: number; again: number }[]>`
    with today as (
      select lr.card_id, lr.rating, lr.id,
        row_number() over (partition by lr.card_id order by lr.reviewed_at, lr.id) as first_rank,
        row_number() over (partition by lr.card_id order by lr.reviewed_at desc, lr.id desc) as last_rank
      from ${live(ctx)} lr join cards c on c.id = lr.card_id
      where lr.reviewed_at >= ${start} ${deckFilter}
    )
    select count(distinct card_id)::int as total,
      count(*) filter (where first_rank = 1 and rating > 1)::int as first_try,
      count(*) filter (where last_rank = 1 and rating = 1)::int as again
    from today`;
  return { total: row?.total ?? 0, firstTry: row?.first_try ?? 0, again: row?.again ?? 0 };
}

export async function reviewNext(
  ctx: PersonCtx,
  deckId?: string,
  now = new Date(),
): Promise<ReviewNextResponse> {
  const { due, fresh } = await queue(ctx, deckId, now);
  const nextRow = due[0] ?? fresh[0];
  return {
    item: nextRow ? reviewItem(nextRow, now) : null,
    remaining: due.length + fresh.length,
    done: await doneToday(ctx, deckId, now),
  };
}

// ---------------------------------------------------------------------------- answers
//
// An answer goes by an id made on the device, so it can be sent again. Everything here holds the schedule of the card
// first (`lockSchedule`): whatever happens to one card at the same moment happens one after the other.

/** One of the viewer's answers to a card (or a void with the id of one that never arrived: see the table). */
interface Answer {
  id: number;
  answer_id: string;
  card_id: string;
  kind: 'review' | 'void';
  rating: number;
  prev: Partial<CardSchedule> | null;
  replaced: ReplacedSchedules | null;
  reviewed_at: Date;
  undone: boolean;
}

async function answerOf(ctx: PersonCtx, answerId: string): Promise<Answer | undefined> {
  const [row] = await ctx.sql<Answer[]>`
    select r.id, r.answer_id, r.card_id, r.kind, r.rating, r.prev, r.replaced, r.reviewed_at, r.kind = 'void' or exists (
        select 1 from card_reviews v where v.kind = 'void' and v.voids_id = r.id) as undone
    from card_reviews r where r.answer_id = ${answerId}::uuid and ${ownReview(ctx, 'r')}`;
  return row;
}

/** The answers to a card that count and come after this moment, or after this answer to it. */
const answersAfter = (ctx: PersonCtx, cardId: string, after: Date | Answer) => ctx.sql<Answer[]>`
  select lr.id, lr.answer_id, lr.rating, lr.prev, lr.reviewed_at from ${live(ctx)} lr
  where lr.card_id = ${cardId}::uuid and ${
    after instanceof Date
      ? ctx.sql`lr.reviewed_at > ${after}`
      : ctx.sql`(lr.reviewed_at, lr.id) > (select r.reviewed_at, r.id from card_reviews r where r.id = ${after.id})`
  }
  order by lr.reviewed_at, lr.id`;

const sent = (s: Schedule): CardSchedule => ({
  ...s,
  due: s.due.toISOString(),
  lastReview: s.lastReview ? s.lastReview.toISOString() : null,
});

/** The schedule before an answer. Undefined if it wasn't kept whole. */
function before(answer: Pick<Answer, 'prev'> | undefined): Schedule | undefined {
  const p = answer?.prev;
  if (!p?.due || p.stability === undefined || p.reps === undefined) return undefined;
  const { due, lastReview } = p;
  return {
    ...(p as CardSchedule),
    due: new Date(due),
    lastReview: lastReview ? new Date(lastReview) : null,
  };
}

const RATING_NAMES = Object.fromEntries(
  Object.entries(RATINGS).map(([name, n]) => [n, name]),
) as Record<number, RatingName>;

/**
 * Work the card's schedule out again: from what it was, with these answers in their order. What was there before each
 * of them is kept with it, for the next time. Answers from before `from` aren't touched, nor worked out again.
 */
async function replay(
  ctx: PersonCtx,
  cardId: string,
  from: Schedule,
  answers: Pick<Answer, 'id' | 'rating' | 'reviewed_at'>[],
): Promise<void> {
  let now = from;
  for (const a of answers) {
    await ctx.sql`update card_reviews r set state_before = ${now.state}, prev = ${ctx.sql.json(sent(now) as never)}
      where r.id = ${a.id} and ${ownReview(ctx, 'r')}`;
    now = schedule(now, RATING_NAMES[a.rating]!, a.reviewed_at);
  }
  await saveSchedule(ctx, cardId, now);
}

/** What the device says about an answer. If it says nothing, it was given just now, and has no id. */
export interface Given {
  id?: string;
  /** By the server's clock, as well as the device knows it */
  at?: Date;
}

const otherAnswer = () =>
  conflict('Another answer has this id already. Nothing was changed.', 'other_answer');

/**
 * When an answer was given. A device's clock can be wrong, so it's never later than now, nor from before the card was
 * made. From then on that is its place among the others for good.
 */
async function whenGiven(ctx: PersonCtx, cardId: string, at: Date | undefined, now: Date) {
  if (!at) return now;
  const [card] = await ctx.sql<{ created_at: Date }[]>`
    select created_at from cards where id = ${cardId}::uuid`;
  const ms = Math.min(now.getTime(), Math.max(card!.created_at.getTime(), at.getTime()));
  return new Date(ms);
}

async function addAnswer(
  tx: PersonCtx,
  cardId: string,
  rating: RatingName,
  durationMs: number,
  given: Given,
  now: Date,
): Promise<ReviewReceipt> {
  const current = await lockSchedule(tx, cardId);
  const had = given.id && (await answerOf(tx, given.id));
  if (had) {
    if (had.card_id !== cardId || (had.kind === 'review' && had.rating !== RATINGS[rating]))
      throw otherAnswer();
    return receipt(had);
  }
  let at = await whenGiven(tx, cardId, given.at, now);
  const later = [...(await answersAfter(tx, cardId, at))];
  // (It can only go before an answer that says what the schedule was then. All of Carrel's own do.)
  while (later.length && !before(later[0])) at = later.shift()!.reviewed_at;
  const from = before(later[0]) ?? current;
  const replaced: ReplacedSchedules | null = later.length
    ? {
        from: sent(from),
        answers: later.map((a) => ({ id: a.answer_id, prev: a.prev as CardSchedule })),
        now: sent(current),
      }
    : null;
  const [added] = await tx.sql<Answer[]>`
    insert into card_reviews (user_id, card_id, kind, rating, duration_ms, reviewed_at, named, answer_id, replaced)
    values (${tx.viewer.userId}::uuid, ${cardId}::uuid, 'review', ${RATINGS[rating]}, ${Math.round(durationMs)}, ${at},
      ${!!given.id}, ${given.id ?? tx.sql`gen_random_uuid()`}, ${replaced && tx.sql.json(replaced as never)})
    on conflict (user_id, answer_id) do nothing returning *, false as undone`;
  // (Sent for another card at the same moment.)
  if (!added) throw otherAnswer();
  // The last answer to a card always has the highest number too. The version before level 26 goes by that: its Undo
  // puts back what the schedule was before the highest one.
  for (const a of later) {
    const [moved] = await tx.sql<{ id: number }[]>`
      update card_reviews r set id = nextval(pg_get_serial_sequence('card_reviews', 'id'))
      where r.id = ${a.id} and ${ownReview(tx, 'r')} returning r.id`;
    a.id = moved!.id;
  }
  await replay(tx, cardId, from, [added, ...later]);
  return receipt(added);
}

const receipt = (a: Answer): ReviewReceipt => ({
  id: a.answer_id,
  answeredAt: a.reviewed_at.toISOString(),
  undone: a.undone,
});

export async function reviewCard(
  ctx: PersonCtx,
  cardId: string,
  rating: RatingName,
  durationMs: number,
  deckId?: string,
  now = new Date(),
  given: Given = {},
): Promise<ReviewResponse> {
  if (!(rating in RATINGS)) throw badRequest('Unknown rating.');
  await seeCard(ctx, cardId);
  let review: ReviewReceipt | undefined;
  await inOne(ctx, async (tx) => {
    review = await addAnswer(tx, cardId, rating, durationMs, given, now);
  });
  const n = await reviewNext(ctx, deckId, now);
  return { next: n.item, remaining: n.remaining, review };
}

/** Take back an answer that counts, with its card's schedule held. The later ones still count. */
async function takeBack(tx: PersonCtx, answer: Answer): Promise<void> {
  const from = before(answer);
  if (!from) throw notFound('Nothing to undo.');
  const later = await answersAfter(tx, answer.card_id, answer);
  await tx.sql`insert into card_reviews (user_id, card_id, kind, voids_id)
    values (${tx.viewer.userId}::uuid, ${answer.card_id}::uuid, 'void', ${answer.id})`;
  const had = answer.replaced;
  // If nothing before them changed since, the answers after it get back exactly what they said before it came. (Worked
  // out again, one from an older version of Carrel can give something else.) What was given since goes on from there.
  if (
    had &&
    isDeepStrictEqual(had.from, answer.prev) &&
    had.answers.every((a, i) => a.id === later[i]?.answer_id)
  ) {
    for (const [i, { prev }] of had.answers.entries())
      await tx.sql`update card_reviews r set state_before = ${prev.state}, prev = ${tx.sql.json(prev as never)}
        where r.id = ${later[i]!.id} and ${ownReview(tx, 'r')}`;
    await replay(tx, answer.card_id, before({ prev: had.now })!, later.slice(had.answers.length));
  } else await replay(tx, answer.card_id, from, later);
}

/**
 * Take back this answer of the viewer's, wherever it was given. Afterwards it doesn't count: also when that was so
 * already, and when it only arrives later.
 */
export async function undoReview(ctx: PersonCtx, { reviewId, cardId }: UndoRequest): Promise<Card> {
  await seeCard(ctx, cardId);
  await inOne(ctx, async (tx) => {
    await lockSchedule(tx, cardId);
    const answer = await answerOf(tx, reviewId);
    if (answer) {
      if (answer.card_id !== cardId) throw otherAnswer();
      if (!answer.undone) await takeBack(tx, answer);
      return;
    }
    const taken = await tx.sql`
      insert into card_reviews (user_id, card_id, kind, named, answer_id)
      values (${tx.viewer.userId}::uuid, ${cardId}::uuid, 'void', true, ${reviewId}::uuid)
      on conflict (user_id, answer_id) do nothing returning id`;
    if (!taken.length) throw otherAnswer();
  });
  return cardById(ctx, cardId);
}

export async function studySummary(ctx: PersonCtx, now = new Date()): Promise<StudySummary> {
  const { sql } = ctx;
  const { due, fresh } = await queue(ctx, undefined, now);
  const all = [...due, ...fresh];
  const titles: string[] = [];
  for (const r of all)
    if (r.book_title && !titles.includes(r.book_title)) titles.push(r.book_title);
  const out: StudySummary = {
    due: all.length,
    minutes: all.length ? Math.max(1, Math.round(all.length / 2)) : 0,
    fromBooks: titles,
  };
  if (!all.length) {
    const [next] = await sql<{ due: Date; book_title: string }[]>`
      select c.due, b.title as book_title from ${cardsOf(ctx)} c join books b on b.id = c.book_id and ${inLibrary(ctx, 'b')}
      where not c.suspended and c.state > 0 and c.due > ${now} order by c.due limit 1`;
    if (next && next.due.getTime() - now.getTime() <= 24 * 3600 * 1000) {
      const windowEnd = new Date(next.due.getTime() + 15 * 60 * 1000);
      const [cnt] = await sql<{ n: number }[]>`
        select count(*)::int as n from ${cardsOf(ctx)} c join books b on b.id = c.book_id and ${inLibrary(ctx, 'b')}
        where not c.suspended and c.state > 0 and c.due > ${now} and c.due <= ${windowEnd}`;
      out.soon = {
        count: cnt?.n ?? 1,
        bookTitle: next.book_title,
        inLabel: formatDurationLabel(next.due.getTime() - now.getTime()),
      };
    }
  }
  return out;
}

/** Days from `from` to `to`, counted from today, and when each starts. */
function daysAround(day: StudyDay, from: number, to: number) {
  const days = Array.from({ length: to - from + 1 }, (_, i) => addDays(day.today, from + i));
  return { days, starts: days.map((d) => startOfDay(day.zone, d).toISOString()) };
}

export async function studyStats(ctx: PersonCtx, now = new Date()): Promise<StudyStats> {
  const { sql } = ctx;
  const day = await studyDay(ctx, now);
  const past = daysAround(day, -119, 0);
  const ahead = daysAround(day, 0, 14);
  const d30 = past.starts.at(-30)!;
  const [agg] = await sql<
    { today: number; d30: number; ms_today: number; ret_n: number; ret_ok: number }[]
  >`
    select
      count(*) filter (where reviewed_at >= ${day.start})::int as today,
      count(*) filter (where reviewed_at >= ${d30})::int as d30,
      coalesce(sum(duration_ms) filter (where reviewed_at >= ${day.start}), 0)::float8 as ms_today,
      count(*) filter (where reviewed_at >= ${d30} and state_before = 2)::int as ret_n,
      count(*) filter (where reviewed_at >= ${d30} and state_before = 2 and rating > 1)::int as ret_ok
    from ${live(ctx)} lr`;
  // width_bucket: how many of these days had started by then.
  const studied = await sql<{ n: number }[]>`
    select distinct width_bucket(reviewed_at, ${past.starts}::timestamptz[]) as n
    from ${live(ctx)} lr where reviewed_at >= ${past.starts[0]!} order by n`;
  // Today's count has what was due earlier too.
  const due = await sql<{ n: number; count: number }[]>`
    select width_bucket(c.due, ${ahead.starts.slice(1)}::timestamptz[]) as n, count(*)::int as count
    from ${cardsOf(ctx)} c join books b on b.id = c.book_id and ${inLibrary(ctx, 'b')}
    where not c.suspended and c.state > 0 and c.due < ${ahead.starts[14]!} group by n`;
  const counts = new Map(due.map((r) => [r.n, r.count]));
  const retN = agg?.ret_n ?? 0;
  return {
    reviewsToday: agg?.today ?? 0,
    reviews30d: agg?.d30 ?? 0,
    retention30d: retN ? (agg?.ret_ok ?? 0) / retN : 0,
    retentionSamples: retN,
    minutesToday: Math.round((agg?.ms_today ?? 0) / 60000),
    studyDays: studied.map((r) => past.days[r.n - 1]!),
    forecast: ahead.days.slice(0, 14).map((date, i) => ({ date, count: counts.get(i) ?? 0 })),
  };
}

/**
 * All the viewer's cards with their schedules, as of one moment, and what else says which ones come up: the same as
 * `queue` and `doneToday` go by.
 */
export async function studyCards(viewer: PersonCtx): Promise<StudyCards> {
  let all: StudyCards | undefined;
  await viewer.sql.begin('isolation level repeatable read read only', async (tx) => {
    const ctx: PersonCtx = { ...viewer, sql: tx as unknown as typeof viewer.sql };
    const { zone, start } = await studyDay(ctx, new Date());
    const { newCardsPerDay } = await getSettings(ctx);
    const today = await tx<{ cardId: string; rating: number; at: Date; first: boolean }[]>`
      select lr.card_id as "cardId", lr.rating, lr.reviewed_at as at, lr.state_before = 0 as first
      from ${live(ctx)} lr where lr.reviewed_at >= ${start} order by lr.reviewed_at, lr.id`;
    const decks = await tx<StudyCards['decks']>`
      select d.id, d.book_id as "bookId", b.title as "bookTitle" from decks d join books b on b.id = d.book_id
      where ${inLibrary(ctx, 'b')} and ${ownDeck(ctx, 'd')} order by b.sort_title, b.id`;
    const cards = await tx<CardRow[]>`
      select c.* from ${cardsOf(ctx)} c join books b on b.id = c.book_id and ${inLibrary(ctx, 'b')}
      order by c.created_at, c.id`;
    all = {
      zone,
      dayStart: start.toISOString(),
      newCardsPerDay,
      today: today.map((a) => ({ ...a, rating: RATING_NAMES[a.rating]!, at: a.at.toISOString() })),
      decks: [...decks],
      cards: cards.map((r) => {
        const { state: _, due: _due, lastReview: _last, ...memory } = scheduleFromRow(r);
        return { ...cardFromRow(r), memory };
      }),
    };
  });
  return all!;
}
