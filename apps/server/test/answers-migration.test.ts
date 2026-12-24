/**
 * Migration 0023, which gives every answer to a card an id: on months of reviews made with the code as it is, whose
 * schedules must stay exactly as they are, and taken back.
 */
import { randomUUID } from 'node:crypto';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import postgres from 'postgres';
import { afterAll, beforeAll, beforeEach, expect, inject, it } from 'vite-plus/test';
import { loadConfig } from '../src/config.js';
import { connect, runMigrations, type Database } from '../src/db/index.js';
import { newSchedule, RATINGS, schedule, type RatingName } from '../src/lib/fsrs.js';
import { forPerson, type Role } from '../src/services/context.js';
import {
  reviewCard,
  reviewNext,
  studyStats,
  undoLastReview,
  undoReview,
} from '../src/services/study.js';
import { allRows, fillOldLibrary, migrateUpTo, OLD } from './old-library.js';
import { IN_A_TEST } from './people.js';

const DB = 'carrel_answers_migration_test';
const config = loadConfig({});
const DAY = 24 * 3_600_000;
const uuid = (i: number) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`;
const card = (i: number) => uuid(1000 + i);
const CARDS = 24;
let admin: postgres.Sql;
let db: Database;
let root: string;
let url: string;
let started: number;
let n = 0;

beforeAll(() => {
  admin = postgres(inject('dbUrl'), { max: 1, onnotice: () => {} });
  root = mkdtempSync(path.join(tmpdir(), 'carrel-answers-'));
  const u = new URL(inject('dbUrl'));
  u.pathname = `/${DB}`;
  url = u.toString();
});
afterAll(async () => {
  await db?.close();
  await admin.unsafe(`drop database if exists ${DB} with (force)`);
  await admin.end();
  rmSync(root, { recursive: true, force: true });
});

/** A review as the version before saved it, and the row that takes it back. */
async function reviewedBefore(id: string, rating: RatingName, at: Date, undone = false) {
  const { sql } = db;
  const [had] =
    await sql`select state, due, stability, difficulty, scheduled_days as "scheduledDays",
      learning_steps as "learningSteps", reps, lapses, last_review as "lastReview"
    from card_states where card_id = ${id}`;
  const prev = { ...had } as ReturnType<typeof newSchedule>;
  const [r] =
    await sql`insert into card_reviews (user_id, card_id, kind, rating, state_before, prev, duration_ms, reviewed_at)
    values (${OLD.first}, ${id}, 'review', ${RATINGS[rating]}, ${prev.state}, ${sql.json(prev as never)}, 4200, ${at})
    returning id`;
  if (undone) {
    await sql`insert into card_reviews (user_id, card_id, kind, voids_id) values (${OLD.first}, ${id}, 'void', ${r!.id})`;
    return;
  }
  const s = schedule(prev, rating, at);
  await sql`update card_states set state = ${s.state}, due = ${s.due}, stability = ${s.stability}, difficulty = ${s.difficulty},
      scheduled_days = ${s.scheduledDays}, learning_steps = ${s.learningSteps}, reps = ${s.reps}, lapses = ${s.lapses},
      last_review = ${s.lastReview} where card_id = ${id}`;
}

/** A server as version 0022 left it, with someone who has studied for months. */
beforeEach(async () => {
  await db?.close();
  await admin.unsafe(`drop database if exists ${DB} with (force)`);
  await admin.unsafe(`create database ${DB}`);
  await to(13);
  db = connect(url, { max: 4 });
  const { sql } = db;
  await fillOldLibrary(sql);
  await to(22);
  started = Date.now();
  const made = new Date(started - 200 * DAY);
  for (let i = 0; i < CARDS; i++) {
    await sql`insert into cards (id, deck_id, book_id, question, answer, created_at)
      values (${card(i)}, ${OLD.deck}, ${OLD.whale}, ${`Q${i}?`}, 'A', ${made})`;
    await sql`insert into card_states (user_id, card_id, due) values (${OLD.first}, ${card(i)}, ${made})`;
    // (Each goes its own way: none to seven reviews, some failed, some taken back.)
    for (let r = 0; r < i % 8; r++) {
      const rating = (['good', 'again', 'easy', 'hard', 'good'] as const)[(i * 3 + r) % 5]!;
      const at = new Date(started - (150 - r * 19 - i / 7) * DAY);
      await reviewedBefore(card(i), rating, at, (i + r) % 6 === 0);
    }
  }
});

const to = (version: number) =>
  migrateUpTo(url, config.migrationsDir, version, path.join(root, String(n++)));
const NEW = (table: string) => (table === 'card_reviews' ? ['answer_id', 'named', 'replaced'] : []);
const applied = async () =>
  (await db.sql`select count(*)::int as n from drizzle.__drizzle_migrations`)[0]!.n as number;
const undoFile = async () => {
  const psql = postgres(url, { max: 1, onnotice: () => {} });
  await psql
    .unsafe(readFileSync(path.join(config.migrationsDir, 'undo/0023.sql'), 'utf8'))
    .finally(() => psql.end());
};
const me = async () => {
  // (Straight from the table: today's code can ask for columns that came later.)
  const [u] = await db.sql<
    { id: string; role: Role }[]
  >`select id, role from users where id = ${OLD.first}`;
  return forPerson({ sql: db.sql, config }, u!, IN_A_TEST);
};
const schedules = () => db.sql`select * from card_states order by user_id, card_id`;

it('gives each answer an id of its own, and changes nothing else', async () => {
  const before = await allRows(db.sql);
  expect(before.card_reviews!.length).toBeGreaterThan(60);
  await to(23);
  expect(await allRows(db.sql, NEW)).toEqual(before);
  const [r] = await db.sql`select count(*)::int as n, count(distinct answer_id)::int as ids,
    count(*) filter (where named)::int as named from card_reviews`;
  expect(r).toEqual({ n: before.card_reviews!.length, ids: before.card_reviews!.length, named: 0 });
});

it('leaves every schedule as it is, and the old reviews count in new ones', async () => {
  const had = [...(await schedules())];
  await runMigrations(url, config.migrationsDir);
  const ctx = await me();
  await reviewNext(ctx);
  await studyStats(ctx);
  expect([...(await schedules())]).toEqual(had);

  // On one card, an answer goes on from its old schedule, and only that card moves.
  const id = card(7);
  const now = { ...had.find((s) => s.card_id === id)! };
  const a = { id: randomUUID(), at: new Date(started) };
  await reviewCard(ctx, id, 'good', 900, undefined, new Date(started), a);
  const others = async () => (await schedules()).filter((s) => s.card_id !== id);
  expect(await others()).toEqual(had.filter((s) => s.card_id !== id));
  // One from between the old ones moves it too. Without both, it is what it was, to the last digit.
  const b = { id: randomUUID(), at: new Date(started - 80 * DAY) };
  await reviewCard(ctx, id, 'again', 900, undefined, new Date(started), b);
  const [both] = await db.sql`select reps, stability from card_states where card_id = ${id}`;
  expect(both!.reps).toBe(now.reps + 2);
  await undoReview(ctx, { reviewId: a.id, cardId: id });
  await undoReview(ctx, { reviewId: b.id, cardId: id });
  expect([...(await schedules())]).toEqual(had);
  // Undo from an older app takes back the last old review, as before.
  const [last] = await db.sql`select r.card_id, r.prev from card_reviews r where kind = 'review'
    and not exists (select 1 from card_reviews v where v.voids_id = r.id) order by reviewed_at desc limit 1`;
  const card1 = await undoLastReview(ctx);
  expect(card1).toMatchObject({ id: last!.card_id, due: last!.prev.due });
});

it('works out the same schedules again from the old reviews', async () => {
  await runMigrations(url, config.migrationsDir);
  const had = [...(await schedules())];
  const ctx = await me();
  // An answer from before all others, taken back again, works out everything after it twice.
  for (let i = 0; i < CARDS; i++) {
    const a = { id: randomUUID(), at: new Date(started - 199 * DAY) };
    await reviewCard(ctx, card(i), 'hard', 900, undefined, new Date(started), a);
    await undoReview(ctx, { reviewId: a.id, cardId: card(i) });
  }
  expect([...(await schedules())]).toEqual(had);
});

it('goes on after an old review that doesn’t say what the schedule was', async () => {
  await runMigrations(url, config.migrationsDir);
  const ctx = await me();
  const id = card(7);
  await db.sql`update card_reviews set prev = '{"state": 2}' where card_id = ${id}`;
  const [had] = await db.sql`select reps from card_states where card_id = ${id}`;
  const at = new Date(started - 199 * DAY);
  await reviewCard(ctx, id, 'good', 900, undefined, new Date(started), { id: randomUUID(), at });
  const [now] = await db.sql`select reps from card_states where card_id = ${id}`;
  expect(now!.reps).toBe(had!.reps + 1);
});

it('changes nothing when it stops at its end, and goes through the next time', async () => {
  const [before, count] = [await allRows(db.sql), await applied()];
  const broken = path.join(root, 'broken');
  cpSync(config.migrationsDir, broken, { recursive: true });
  const file = path.join(broken, '0023_review_identities.sql');
  writeFileSync(file, `${readFileSync(file, 'utf8')}--> statement-breakpoint\nSELECT 1 / 0;`);
  await expect(runMigrations(url, broken)).rejects.toThrow();
  expect(await allRows(db.sql)).toEqual(before);
  expect(await applied()).toBe(count);
  await to(23);
  expect(await applied()).toBe(count + 1);
});

it('can be taken back with the reviews done since, and done again', async () => {
  const count = await applied();
  await to(23);
  const ctx = await me();
  const [a, b, never] = [randomUUID(), randomUUID(), randomUUID()];
  const now = new Date(started);
  await reviewCard(ctx, card(3), 'good', 900, undefined, now, { id: a, at: now });
  await reviewCard(ctx, card(4), 'good', 900, undefined, now, { id: b, at: now });
  await undoReview(ctx, { reviewId: b, cardId: card(4) });
  await undoReview(ctx, { reviewId: never, cardId: card(5) });
  const rows = await allRows(db.sql, NEW);
  await undoFile();
  expect(await applied()).toBe(count);
  // Only what was noted about the answer that never arrived is gone.
  const left = await allRows(db.sql);
  expect(left).toEqual({
    ...rows,
    card_reviews: rows.card_reviews!.filter((r: any) => r.kind !== 'void' || r.voids_id !== null),
  });
  expect(left.card_reviews).toHaveLength(rows.card_reviews!.length - 1);
  await to(23);
  expect(await allRows(db.sql, NEW)).toEqual(left);
});

it('leaves a database that the version before can go on with', async () => {
  await to(23);
  // As that version writes them.
  await db.sql`insert into card_reviews (user_id, card_id, kind, rating, state_before, prev, duration_ms, reviewed_at)
    values (${OLD.first}, ${card(0)}, 'review', 3, 0, '{}', 900, now())`;
  const [r] = await db.sql`select answer_id, named from card_reviews where card_id = ${card(0)}`;
  expect(r).toEqual({ answer_id: expect.any(String), named: false });
});
