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
import { formatDurationLabel } from '@carrel/shared';
import type { Ctx, PersonCtx } from './context.js';
import { publish } from '../lib/events.js';
import {
  checkCanAddTo,
  inLibrary,
  onlyMe,
  ownCard,
  ownReview,
  seeBook,
  showsDeck,
  studiesCard,
  type Condition,
} from './access.js';
import { notFound, badRequest } from '../lib/http.js';
import {
  previewIntervals,
  schedule,
  newSchedule,
  stateName,
  RATINGS,
  type RatingName,
  type Schedule,
} from '../lib/fsrs.js';
import { getSettings } from './settings.js';

const TZ = process.env.TZ || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';

export function startOfDay(now = new Date()): Date {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  return d;
}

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

/** The viewer's live (not voided) reviews. */
const live = (ctx: PersonCtx): Condition => ctx.sql`
  (select r.* from card_reviews r where r.kind = 'review' and ${ownReview(ctx, 'r')}
     and not exists (select 1 from card_reviews v where v.kind = 'void' and v.voids_id = r.id))`;

/** The deck of a book of the viewer's, which the caller has checked; every book has one. */
export async function ensureDeck(ctx: Ctx, bookId: string): Promise<string> {
  const { sql } = ctx;
  const ins = await sql<{ id: string }[]>`
    insert into decks (book_id) values (${bookId}::uuid) on conflict (book_id) do nothing returning id`;
  if (ins[0]) return ins[0].id;
  const [row] = await sql<{ id: string }[]>`select id from decks where book_id = ${bookId}::uuid`;
  if (!row) throw notFound('Book not found.');
  return row.id;
}

/** Tell the viewer's other devices that a deck changed. */
export function cardsChanged(ctx: PersonCtx, bookId: string): void {
  void publish(
    ctx.sql,
    { type: 'library', data: { reason: 'cards_changed', bookId } },
    onlyMe(ctx),
  );
}

/** The deck of a book of the viewer's. (On someone else's, the deck is theirs.) */
export async function deckOfBook(ctx: PersonCtx, bookId: string): Promise<string> {
  const book = await seeBook(ctx, bookId);
  if (!book.own) throw notFound('Deck not found.');
  return ensureDeck(ctx, bookId);
}

/** New cards still allowed today (New cards a day minus new cards first reviewed today). */
export async function newAllowance(ctx: PersonCtx, now = new Date()): Promise<number> {
  const { sql } = ctx;
  const settings = await getSettings(ctx);
  const [row] = await sql<{ n: number }[]>`
    select count(distinct lr.card_id)::int as n from ${live(ctx)} lr
    where lr.state_before = 0 and lr.reviewed_at >= ${startOfDay(now)}`;
  return Math.max(0, settings.newCardsPerDay - (row?.n ?? 0));
}

interface Counts {
  total: number;
  due: number;
  new: number;
  suspended: number;
  nextDue?: Date;
}

export async function deckCountsForBooks(
  ctx: PersonCtx,
  bookIds: string[],
  now = new Date(),
): Promise<Map<string, Counts>> {
  const { sql } = ctx;
  const out = new Map<string, Counts>();
  if (!bookIds.length) return out;
  const allowance = await newAllowance(ctx, now);
  const rows = await sql<
    {
      book_id: string;
      total: number;
      due: number;
      new: number;
      suspended: number;
      next_due: Date | null;
    }[]
  >`
    select c.book_id, count(*)::int as total,
      count(*) filter (where not c.suspended and c.state > 0 and c.due <= ${now})::int as due,
      count(*) filter (where not c.suspended and c.state = 0)::int as new,
      count(*) filter (where c.suspended)::int as suspended,
      min(c.due) filter (where not c.suspended and c.state > 0) as next_due
    from cards c where c.book_id = any(${bookIds}::uuid[]) and ${studiesCard(ctx, 'c')} group by c.book_id`;
  for (const r of rows) {
    const c: Counts = {
      total: r.total,
      due: r.due + Math.min(r.new, allowance),
      new: r.new,
      suspended: r.suspended,
    };
    if (r.next_due) c.nextDue = r.next_due;
    out.set(r.book_id, c);
  }
  return out;
}

async function deckSummaries(ctx: PersonCtx, where: Condition): Promise<DeckSummary[]> {
  const { sql } = ctx;
  const decks = await sql<{ id: string; book_id: string; title: string }[]>`
    select d.id, d.book_id, b.title from decks d join books b on b.id = d.book_id
    where ${inLibrary(ctx, 'b')} and ${showsDeck(ctx, 'd')} and ${where} order by b.sort_title`;
  const counts = await deckCountsForBooks(
    ctx,
    decks.map((d) => d.book_id),
  );
  return decks.map((d) => {
    const c = counts.get(d.book_id) ?? { total: 0, due: 0, new: 0, suspended: 0 };
    const s: DeckSummary = {
      id: d.id,
      bookId: d.book_id,
      title: `${d.title} flashcards`,
      bookTitle: d.title,
      total: c.total,
      due: c.due,
      new: c.new,
      suspended: c.suspended,
    };
    if (c.nextDue) s.nextDue = c.nextDue.toISOString();
    return s;
  });
}

export async function listDecks(ctx: PersonCtx): Promise<DeckSummary[]> {
  return deckSummaries(ctx, ctx.sql`exists (select 1 from cards c where c.deck_id = d.id)`);
}

export async function getDeck(
  ctx: PersonCtx,
  deckId: string,
): Promise<{ deck: DeckSummary; cards: Card[] }> {
  const { sql } = ctx;
  const [deck] = await deckSummaries(ctx, sql`d.id = ${deckId}::uuid`);
  if (!deck) throw notFound('Deck not found.');
  const rows = await sql<CardRow[]>`
    select * from cards where deck_id = ${deckId}::uuid
    order by suspended, case when state = 0 then 0 else 1 end, due, created_at`;
  return { deck, cards: rows.map(cardFromRow) };
}

export async function createCard(ctx: PersonCtx, req: CreateCardRequest): Promise<Card> {
  const { sql } = ctx;
  checkCanAddTo(await seeBook(ctx, req.bookId));
  const deckId = await ensureDeck(ctx, req.bookId);
  const s = newSchedule();
  const [row] = await sql<CardRow[]>`
    insert into cards (deck_id, book_id, question, answer, source, state, due, stability, difficulty,
      scheduled_days, learning_steps, reps, lapses)
    values (${deckId}::uuid, ${req.bookId}::uuid, ${req.question}, ${req.answer},
      ${req.source ? sql.json(req.source as never) : null}, ${s.state}, ${s.due}, ${s.stability}, ${s.difficulty},
      ${s.scheduledDays}, ${s.learningSteps}, ${s.reps}, ${s.lapses})
    returning *`;
  return cardFromRow(row!);
}

export async function patchCard(ctx: PersonCtx, id: string, req: PatchCardRequest): Promise<Card> {
  const { sql } = ctx;
  const [row] = await sql<CardRow[]>`
    update cards c set
      question = coalesce(${req.question ?? null}, question),
      answer = coalesce(${req.answer ?? null}, answer),
      suspended = coalesce(${req.suspended ?? null}::boolean, suspended),
      updated_at = now()
    where c.id = ${id}::uuid and ${ownCard(ctx, 'c')} returning *`;
  if (!row) throw notFound('Card not found.');
  return cardFromRow(row);
}

export async function deleteCard(ctx: PersonCtx, id: string): Promise<void> {
  const res = await ctx.sql`delete from cards c where c.id = ${id}::uuid and ${ownCard(ctx, 'c')}`;
  if (res.count === 0) throw notFound('Card not found.');
}

async function queue(ctx: PersonCtx, deckId: string | undefined, now: Date) {
  const { sql } = ctx;
  const deckFilter = deckId ? sql`and c.deck_id = ${deckId}::uuid` : sql``;
  const allowance = await newAllowance(ctx, now);
  const due = await sql<CardRow[]>`
    select c.*, b.title as book_title from cards c join books b on b.id = c.book_id and ${inLibrary(ctx, 'b')}
    where ${studiesCard(ctx, 'c')} and not c.suspended and c.state > 0 and c.due <= ${now} ${deckFilter}
    order by c.due, c.id`;
  const fresh =
    allowance > 0
      ? await sql<CardRow[]>`
        select c.*, b.title as book_title from cards c join books b on b.id = c.book_id and ${inLibrary(ctx, 'b')}
        where ${studiesCard(ctx, 'c')} and not c.suspended and c.state = 0 ${deckFilter}
        order by c.created_at, c.id limit ${allowance}`
      : [];
  return { due, fresh };
}

async function doneToday(ctx: PersonCtx, deckId: string | undefined, now: Date) {
  const { sql } = ctx;
  const deckFilter = deckId ? sql`and c.deck_id = ${deckId}::uuid` : sql``;
  const [row] = await sql<{ total: number; first_try: number; again: number }[]>`
    with today as (
      select lr.card_id, lr.rating, lr.id,
        row_number() over (partition by lr.card_id order by lr.id) as first_rank,
        row_number() over (partition by lr.card_id order by lr.id desc) as last_rank
      from ${live(ctx)} lr join cards c on c.id = lr.card_id
      where lr.reviewed_at >= ${startOfDay(now)} ${deckFilter}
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
  await ctx.sql.begin(async (tx) => {
    const [row] = await tx<CardRow[]>`
      select * from cards c where c.id = ${cardId}::uuid and ${studiesCard(ctx, 'c')} for update`;
    if (!row) throw notFound('Card not found.');
    const prev = scheduleFromRow(row);
    const next = schedule(prev, rating, now);
    const prevJson = {
      ...prev,
      due: prev.due.toISOString(),
      lastReview: prev.lastReview ? prev.lastReview.toISOString() : null,
    };
    await tx`
      insert into card_reviews (card_id, kind, rating, state_before, prev, duration_ms, reviewed_at)
      values (${cardId}::uuid, 'review', ${RATINGS[rating]}, ${prev.state}, ${tx.json(prevJson as never)},
        ${Math.round(durationMs)}, ${now})`;
    await tx`
      update cards set state = ${next.state}, due = ${next.due}, stability = ${next.stability},
        difficulty = ${next.difficulty}, scheduled_days = ${next.scheduledDays}, learning_steps = ${next.learningSteps},
        reps = ${next.reps}, lapses = ${next.lapses}, last_review = ${next.lastReview}
      where id = ${cardId}::uuid`;
  });
  const n = await reviewNext(ctx, deckId, now);
  return { next: n.item, remaining: n.remaining };
}

export async function undoLastReview(ctx: PersonCtx): Promise<Card> {
  let restored: CardRow | undefined;
  await ctx.sql.begin(async (tx) => {
    const [last] = await tx<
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
    await tx`insert into card_reviews (card_id, kind, voids_id) values (${last.card_id}::uuid, 'void', ${last.id})`;
    const p = last.prev;
    const [row] = await tx<CardRow[]>`
      update cards set state = ${p.state}, due = ${new Date(p.due)}, stability = ${p.stability},
        difficulty = ${p.difficulty}, scheduled_days = ${p.scheduledDays}, learning_steps = ${p.learningSteps},
        reps = ${p.reps}, lapses = ${p.lapses}, last_review = ${p.lastReview ? new Date(p.lastReview) : null}
      where id = ${last.card_id}::uuid returning *`;
    restored = row;
  });
  if (!restored) throw notFound('Card not found.');
  return cardFromRow(restored);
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
      select c.due, b.title as book_title from cards c join books b on b.id = c.book_id and ${inLibrary(ctx, 'b')}
      where ${studiesCard(ctx, 'c')} and not c.suspended and c.state > 0 and c.due > ${now} order by c.due limit 1`;
    if (next && next.due.getTime() - now.getTime() <= 24 * 3600 * 1000) {
      const windowEnd = new Date(next.due.getTime() + 15 * 60 * 1000);
      const [cnt] = await sql<{ n: number }[]>`
        select count(*)::int as n from cards c join books b on b.id = c.book_id and ${inLibrary(ctx, 'b')}
        where ${studiesCard(ctx, 'c')} and not c.suspended and c.state > 0 and c.due > ${now} and c.due <= ${windowEnd}`;
      out.soon = {
        count: cnt?.n ?? 1,
        bookTitle: next.book_title,
        inLabel: formatDurationLabel(next.due.getTime() - now.getTime()),
      };
    }
  }
  return out;
}

function localDate(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export async function studyStats(ctx: PersonCtx, now = new Date()): Promise<StudyStats> {
  const { sql } = ctx;
  const today = startOfDay(now);
  const d30 = new Date(today.getTime() - 29 * 86400_000);
  const d120 = new Date(today.getTime() - 119 * 86400_000);
  const [agg] = await sql<
    { today: number; d30: number; ms_today: number; ret_n: number; ret_ok: number }[]
  >`
    select
      count(*) filter (where reviewed_at >= ${today})::int as today,
      count(*) filter (where reviewed_at >= ${d30})::int as d30,
      coalesce(sum(duration_ms) filter (where reviewed_at >= ${today}), 0)::float8 as ms_today,
      count(*) filter (where reviewed_at >= ${d30} and state_before = 2)::int as ret_n,
      count(*) filter (where reviewed_at >= ${d30} and state_before = 2 and rating > 1)::int as ret_ok
    from ${live(ctx)} lr`;
  const days = await sql<{ d: string }[]>`
    select distinct to_char((reviewed_at at time zone ${TZ})::date, 'YYYY-MM-DD') as d
    from ${live(ctx)} lr where reviewed_at >= ${d120} order by d`;
  const dueRows = await sql<{ due: Date }[]>`
    select c.due from cards c join books b on b.id = c.book_id and ${inLibrary(ctx, 'b')}
    where ${studiesCard(ctx, 'c')} and not c.suspended and c.state > 0 and c.due < ${new Date(today.getTime() + 14 * 86400_000)}`;
  const forecast: { date: string; count: number }[] = [];
  const index = new Map<string, number>();
  for (let i = 0; i < 14; i++) {
    const d = new Date(today);
    d.setDate(d.getDate() + i);
    const key = localDate(d);
    index.set(key, i);
    forecast.push({ date: key, count: 0 });
  }
  for (const r of dueRows) {
    const key = r.due < today ? localDate(today) : localDate(r.due);
    const i = index.get(key);
    if (i !== undefined) forecast[i]!.count++;
  }
  const retN = agg?.ret_n ?? 0;
  return {
    reviewsToday: agg?.today ?? 0,
    reviews30d: agg?.d30 ?? 0,
    retention30d: retN ? (agg?.ret_ok ?? 0) / retN : 0,
    retentionSamples: retN,
    minutesToday: Math.round((agg?.ms_today ?? 0) / 60000),
    studyDays: days.map((r) => r.d),
    forecast,
  };
}
