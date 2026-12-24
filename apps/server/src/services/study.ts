import type {
  Card,
  CardSource,
  CreateCardRequest,
  DeckSummary,
  PatchCardRequest,
  ReviewItem,
  ReviewNextResponse,
  ReviewResponse,
  StudyStats,
  StudySummary,
} from '@carrel/shared';
import { addDays, formatDurationLabel, startOfDay } from '@carrel/shared';
import type { Check, PersonCtx } from './context.js';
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
import {
  previewIntervals,
  schedule,
  stateName,
  RATINGS,
  type RatingName,
  type Schedule,
} from '../lib/fsrs.js';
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

/**
 * The viewer's cards, each with its schedule: one they never answered is new to them. Every query on cards starts
 * here. It says nothing about the trash (ask `inLibrary` of the book), and a card doesn't lead to a file of the book
 * that someone has taken back.
 */
const cardsOf = (ctx: PersonCtx): Condition => ctx.sql`
  (select c.id, c.deck_id, c.book_id, c.question, c.answer, c.created_at, c.updated_at,
      case when exists (select 1 from editions ce where ce.id::text = c.source->'locator'->>'editionId'
          and ce.book_id = c.book_id and not ${showsEdition(ctx, 'ce')})
        then c.source - 'locator' else c.source end as source,
      coalesce(cs.suspended, false) as suspended, coalesce(cs.state, 0) as state, coalesce(cs.due, c.created_at) as due,
      coalesce(cs.stability, 0) as stability, coalesce(cs.difficulty, 0) as difficulty,
      coalesce(cs.scheduled_days, 0) as scheduled_days, coalesce(cs.learning_steps, 0) as learning_steps,
      coalesce(cs.reps, 0) as reps, coalesce(cs.lapses, 0) as lapses, cs.last_review
    from cards c left join card_states cs on cs.card_id = c.id and ${ownSchedule(ctx, 'cs')}
    where ${ownCard(ctx, 'c')})`;

/** Those of these cards that are the viewer's, on books in the library, in the order asked for. */
export async function cardsByIds(ctx: PersonCtx, ids: string[]): Promise<Card[]> {
  const rows = await ctx.sql<CardRow[]>`
    select c.* from ${cardsOf(ctx)} c join books b on b.id = c.book_id and ${inLibrary(ctx, 'b')}
    where c.id = any(${ids}::uuid[])`;
  const map = new Map(rows.map((r) => [r.id, cardFromRow(r)]));
  return ids.flatMap((id) => map.get(id) ?? []);
}

/** One card, that the caller has checked. */
async function cardById(ctx: PersonCtx, id: string): Promise<Card> {
  const [row] = await ctx.sql<CardRow[]>`select * from ${cardsOf(ctx)} c where c.id = ${id}::uuid`;
  if (!row) throw notFound('Card not found.');
  return cardFromRow(row);
}

/** Give the viewer a schedule for a card (already checked) if it's new to them, and keep it for this transaction. */
async function lockSchedule(ctx: PersonCtx, cardId: string): Promise<Schedule> {
  const { sql, viewer } = ctx;
  await sql`
    insert into card_states (user_id, card_id, due)
    select ${viewer.userId}::uuid, id, created_at from cards where id = ${cardId}::uuid on conflict do nothing`;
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

const sameQuestion = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim();

/**
 * Several at once, all of them or none, without those whose question is in the deck already: also when the same cards
 * are sent twice at once. Answers with the deck they are in then.
 */
export async function addNewCards(
  ctx: PersonCtx,
  bookId: string,
  cards: Omit<CreateCardRequest, 'bookId'>[],
): Promise<{ ids: string[]; deck: DeckSummary }> {
  const ids: string[] = [];
  let deck: DeckSummary | undefined;
  await inOne(ctx, async (tx) => {
    await holdBook(tx, bookId);
    const deckId = await ensureDeck(tx, bookId);
    await tx.sql`select 1 from decks where id = ${deckId}::uuid for no key update`;
    const have = new Set((await cardsOfDeck(tx, deckId)).map((c) => sameQuestion(c.question)));
    for (const c of cards) {
      const question = sameQuestion(c.question);
      if (have.has(question)) continue;
      have.add(question);
      ids.push((await addCard(tx, { ...c, bookId })).id);
    }
    deck = (await deckOfBook(tx, bookId)).deck;
  });
  return { ids, deck: deck! };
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
  await deleteCards(ctx, [id]);
}

/** Several at once: all of them, or none when one isn't there. */
export async function deleteCards(ctx: PersonCtx, ids: string[], check?: Check): Promise<void> {
  await inOne(ctx, async (tx) => {
    // (In the order of `lockBooks` in library.ts, and the schedule before the card, as a review has them.)
    await tx.sql`select 1 from books where id in (select book_id from cards where id = any(${ids}::uuid[]))
      order by id for key share`;
    await tx.sql`select 1 from card_states where card_id = any(${ids}::uuid[]) order by card_id for update`;
    await tx.sql`select 1 from cards where id = any(${ids}::uuid[]) order by id for update`;
    for (const id of ids) await seeCard(tx, id);
    await check?.(tx);
    await tx.sql`delete from cards where id = any(${ids}::uuid[])`;
  });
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
        row_number() over (partition by lr.card_id order by lr.id) as first_rank,
        row_number() over (partition by lr.card_id order by lr.id desc) as last_rank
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

export async function reviewCard(
  ctx: PersonCtx,
  cardId: string,
  rating: RatingName,
  durationMs: number,
  deckId?: string,
  now = new Date(),
): Promise<ReviewResponse> {
  if (!(rating in RATINGS)) throw badRequest('Unknown rating.');
  await seeCard(ctx, cardId);
  await inOne(ctx, async (tx) => {
    const prev = await lockSchedule(tx, cardId);
    const prevJson = {
      ...prev,
      due: prev.due.toISOString(),
      lastReview: prev.lastReview ? prev.lastReview.toISOString() : null,
    };
    await tx.sql`
      insert into card_reviews (user_id, card_id, kind, rating, state_before, prev, duration_ms, reviewed_at)
      values (${ctx.viewer.userId}::uuid, ${cardId}::uuid, 'review', ${RATINGS[rating]}, ${prev.state},
        ${tx.sql.json(prevJson as never)}, ${Math.round(durationMs)}, ${now})`;
    await saveSchedule(tx, cardId, schedule(prev, rating, now));
  });
  const n = await reviewNext(ctx, deckId, now);
  return { next: n.item, remaining: n.remaining };
}

/**
 * Take back the viewer's last review, of whichever card, or only when it's of the card named. (Of one they can't see
 * any more, not until they can.)
 */
export async function undoLastReview(ctx: PersonCtx, onlyOf?: string): Promise<Card> {
  let cardId = '';
  await inOne(ctx, async (tx) => {
    const [last] = await tx.sql<
      {
        id: number;
        card_id: string;
        prev:
          | (Omit<Schedule, 'due' | 'lastReview'> & { due: string; lastReview: string | null })
          | null;
      }[]
    >`
      select lr.id, lr.card_id, lr.prev from ${live(ctx)} lr order by lr.id desc limit 1`;
    if (!last || !last.prev) throw notFound('Nothing to undo.');
    if (onlyOf && last.card_id !== onlyOf)
      throw conflict('The last review was of another card, so nothing was changed.');
    cardId = last.card_id;
    await seeCard(tx, cardId);
    await tx.sql`insert into card_reviews (user_id, card_id, kind, voids_id)
      values (${ctx.viewer.userId}::uuid, ${cardId}::uuid, 'void', ${last.id})`;
    const { due, lastReview } = last.prev;
    await saveSchedule(tx, cardId, {
      ...last.prev,
      due: new Date(due),
      lastReview: lastReview ? new Date(lastReview) : null,
    });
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
