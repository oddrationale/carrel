/**
 * Migration 0015, which gives cards, reviews and notes their owners and each person a schedule per card: on a
 * library as it was before, stopped halfway, and taken back.
 */
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import postgres from 'postgres';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vite-plus/test';
import { loadConfig } from '../src/config.js';
import { connect, runMigrations, type Database } from '../src/db/index.js';
import { newSchedule, schedule } from '../src/lib/fsrs.js';
import { forPerson, type Role } from '../src/services/context.js';
import {
  getDeck,
  listDecks,
  patchCard,
  reviewNext,
  studyStats,
  undoLastReview,
} from '../src/services/study.js';
import { allRows, fillOldLibrary, migrateUpTo, OLD } from './old-library.js';
import { IN_A_TEST } from './people.js';

const DB = 'carrel_cards_test';
const config = loadConfig({});
let admin: postgres.Sql;
let db: Database;
let root: string;
let url: string;
let n = 0;
const uuid = (i: number) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`;
/** A book of the later account's, with a deck, a card, a review and a note */
const LATER = { book: uuid(4), deck: uuid(24), card: uuid(66), note: uuid(74) };

beforeAll(() => {
  admin = postgres(inject('dbUrl'), { max: 1, onnotice: () => {} });
  root = mkdtempSync(path.join(tmpdir(), 'carrel-cards-'));
  const u = new URL(inject('dbUrl'));
  u.pathname = `/${DB}`;
  url = u.toString();
});

/** A server as version 0014 left it: with the old library, and something of a second person's. */
beforeEach(async () => {
  await db?.close();
  await admin.unsafe(`drop database if exists ${DB} with (force)`);
  await admin.unsafe(`create database ${DB}`);
  await migrateUpTo(url, config.migrationsDir, 13, path.join(root, String(n++)));
  db = connect(url, { max: 2 });
  await fillOldLibrary(db.sql);
  await migrateUpTo(url, config.migrationsDir, 14, path.join(root, String(n++)));
  await db.sql`insert into books (id, title, sort_title, norm_title, folder, cover_color, owner_id)
    values (${LATER.book}, 'Hers', 'Hers', 'hers', 'Hers', '#333', ${OLD.later})`;
  await db.sql`insert into decks (id, book_id) values (${LATER.deck}, ${LATER.book})`;
  await db.sql`insert into cards (id, deck_id, book_id, question, answer, state, reps, learning_steps, stability)
    values (${LATER.card}, ${LATER.deck}, ${LATER.book}, 'Q', 'A', 1, 1, 1, 0.123456789012345)`;
  await db.sql`insert into card_reviews (card_id, kind, rating, state_before, prev)
    values (${LATER.card}, 'review', 3, 0, ${db.sql.json({ state: 0, due: '2026-10-09T20:15:00.000Z', stability: 0, difficulty: 0, scheduledDays: 0, learningSteps: 0, reps: 0, lapses: 0, lastReview: null })})`;
  await db.sql`insert into derived_items (id, book_id, kind, title, sources)
    values (${LATER.note}, ${LATER.book}, 'summary', 'Hers', '{}')`;
});

afterAll(async () => {
  await db?.close();
  await admin.unsafe(`drop database if exists ${DB} with (force)`);
  await admin.end();
  rmSync(root, { recursive: true, force: true });
});

/** The columns the migration adds. */
const NEW: Record<string, string[]> = {
  decks: ['owner_id', 'shared_at'],
  card_reviews: ['user_id'],
  derived_items: ['owner_id', 'shared_at'],
};
/** Up to this migration, whatever came after it. */
const toThis = () => migrateUpTo(url, config.migrationsDir, 15, path.join(root, String(n++)));
const migrations = async () =>
  (await db.sql`select count(*)::int as n from drizzle.__drizzle_migrations`)[0]!.n as number;
const personOf = async (id: string) => {
  // (Straight from the table as it was then: today's code asks for columns that came later.)
  const [u] = await db.sql<
    { id: string; role: Role }[]
  >`select id, role from users where id = ${id}`;
  return forPerson({ sql: db.sql, config }, u!, IN_A_TEST);
};

/** A first review by the first person, as the version with this migration saved it. */
const reviewedThen = async (card: string) => {
  const { sql } = db;
  const [had] = await sql`select due from card_states where card_id = ${card}`;
  const prev = { ...newSchedule(had!.due), lastReview: null };
  const s = schedule(prev, 'good', new Date());
  await sql`insert into card_reviews (user_id, card_id, kind, rating, state_before, prev, duration_ms)
    values (${OLD.first}, ${card}, 'review', 3, 0, ${sql.json(prev as never)}, 900)`;
  await sql`update card_states set state = ${s.state}, due = ${s.due}, stability = ${s.stability}, difficulty = ${s.difficulty},
      scheduled_days = ${s.scheduledDays}, learning_steps = ${s.learningSteps}, reps = ${s.reps}, last_review = ${s.lastReview}
    where card_id = ${card}`;
};

describe('migration 0015', () => {
  it('gives everything to whoever has the book, copies every schedule, and changes nothing else', async () => {
    const { sql } = db;
    const before = await allRows(sql);
    expect(before.cards).toHaveLength(6);
    expect(before.card_reviews).toHaveLength(5);
    await toThis();

    const { card_states: states, ...rest } = await allRows(sql, (t) => NEW[t] ?? []);
    expect(rest).toEqual(before);
    const of = (c: any) => ({
      user_id: c.id === LATER.card ? OLD.later : OLD.first,
      card_id: c.id,
      ...Object.fromEntries(
        [
          'suspended',
          'state',
          'due',
          'stability',
          'difficulty',
          'scheduled_days',
          'learning_steps',
          'reps',
          'lapses',
          'last_review',
        ].map((k) => [k, c[k]]),
      ),
    });
    const byCard = (a: any, b: any) => (a.card_id < b.card_id ? -1 : 1);
    expect([...states!].sort(byCard)).toEqual((before.cards as any[]).map(of).sort(byCard));

    for (const [table, column, hers] of [
      ['decks', 'owner_id', sql`t.id = ${LATER.deck}`],
      ['card_reviews', 'user_id', sql`t.card_id = ${LATER.card}`],
      ['derived_items', 'owner_id', sql`t.id = ${LATER.note}`],
    ] as const)
      expect(
        await sql`select distinct ${sql(column)} as whose, ${hers} as hers from ${sql(table)} t order by hers`,
        table,
      ).toEqual([
        { whose: OLD.first, hers: false },
        { whose: OLD.later, hers: true },
      ]);
    for (const table of ['decks', 'derived_items'])
      expect(await sql`select 1 from ${sql(table)} where shared_at is not null`).toEqual([]);
  });

  it('leaves each with the cards, reviews and undo they had', async () => {
    await toThis();
    // (Today's code needs the later ones too.)
    await runMigrations(url, config.migrationsDir);
    const [first, later] = [await personOf(OLD.first), await personOf(OLD.later)];
    const now = new Date(Date.UTC(2026, 9, 14, 12));

    const { deck, cards } = await getDeck(first, OLD.deck);
    expect(deck).toMatchObject({ total: 5, new: 1, suspended: 1 });
    expect(cards.map((c) => [c.id, c.state, c.suspended])).toEqual([
      [uuid(60), 'new', false],
      [uuid(61), 'learning', false],
      [uuid(62), 'review', false],
      [uuid(63), 'relearning', false],
      [uuid(64), 'review', true],
    ]);
    expect(deck.bookId).toBe(OLD.whale);
    // (The deck in the trash has no cards, and the empty one isn't listed.)
    expect((await listDecks(first)).map((d) => d.id)).toEqual([OLD.deck]);
    expect((await studyStats(first, now)).reviews30d).toBe(2);
    expect((await reviewNext(first, undefined, now)).item?.card.id).toBe(uuid(61));

    expect((await listDecks(later)).map((d) => [d.id, d.total])).toEqual([[LATER.deck, 1]]);
    await expect(getDeck(later, OLD.deck)).rejects.toThrow('not found');
    // The last review that wasn't taken back, from before the update.
    expect((await undoLastReview(later)).id).toBe(LATER.card);
    await expect(undoLastReview(later)).rejects.toThrow('Nothing to undo');
    expect((await studyStats(first, now)).reviews30d).toBe(2);
  });

  it.each([
    ['once everything has been given and copied', '-- 5. ', 'SELECT 1 / 0;'],
    ['at its very end', undefined, 'SELECT 1 / 0;'],
    [
      'because a schedule wasn’t copied exactly',
      '-- 4. ',
      'UPDATE "card_states" SET "stability" = "stability" + 0.000000000001 WHERE "reps" = 6;',
    ],
    ['because a card has no schedule', '-- 4. ', 'DELETE FROM "card_states" WHERE "reps" = 6;'],
  ])(
    'changes nothing when it stops %s, and goes through the next time',
    async (_when, at, sabotage) => {
      const { sql } = db;
      const before = await allRows(sql);
      const columns = () =>
        sql`select table_name, column_name, is_nullable from information_schema.columns where table_schema = 'public' order by 1, 2`;
      const [had, applied] = [await columns(), await migrations()];
      const broken = path.join(root, `broken ${n++}`);
      cpSync(config.migrationsDir, broken, { recursive: true });
      const file = path.join(broken, '0015_cards_per_person.sql');
      const text = readFileSync(file, 'utf8');
      const cut = at ? text.indexOf(at) : text.length;
      expect(cut).toBeGreaterThan(0);
      const stop = '--> statement-breakpoint\n';
      writeFileSync(
        file,
        at
          ? `${text.slice(0, cut)}${sabotage}${stop}${text.slice(cut)}`
          : `${text}${stop}${sabotage}`,
      );
      await expect(runMigrations(url, broken)).rejects.toThrow(
        at === '-- 4. ' ? /Not every flashcard's schedule could be copied/ : /./,
      );

      expect(await allRows(sql)).toEqual(before);
      expect(await columns()).toEqual(had);
      expect(await migrations()).toBe(applied);

      await toThis();
      expect(await migrations()).toBe(applied + 1);
      expect(await sql`select count(*)::int as n from card_states`).toEqual([{ n: 6 }]);
    },
  );

  it('can be taken back with the reviews done since, and done again', async () => {
    const undo = async () => {
      const psql = postgres(url, { max: 1, onnotice: () => {} });
      const text = readFileSync(path.join(config.migrationsDir, 'undo/0015.sql'), 'utf8');
      await psql.unsafe(text).finally(() => psql.end());
    };
    const { sql } = db;
    const before = await allRows(sql);
    const applied = await migrations();
    await toThis();
    const first = await personOf(OLD.first);
    await reviewedThen(uuid(60));
    await patchCard(first, uuid(60), { suspended: true });
    const after = (await sql`select * from card_states where card_id = ${uuid(60)}`)[0]!;
    expect(after.suspended).toBe(true);
    // Not while the older version would mix up two people's: a schedule, a review, notes or a deck on the other's book.
    const hers = (
      table: string,
    ) => sql`${sql(table)} where ${sql(table === 'decks' || table === 'derived_items' ? 'owner_id' : 'user_id')} = ${OLD.later}
      and ${table === 'decks' || table === 'derived_items' ? sql`book_id = ${OLD.whale}` : sql`card_id = ${uuid(61)}`}`;
    for (const [table, mix] of [
      ['card_states', sql`(user_id, card_id, due) values (${OLD.later}, ${uuid(61)}, now())`],
      [
        'card_reviews',
        sql`(user_id, card_id, kind, rating) values (${OLD.later}, ${uuid(61)}, 'review', 3)`,
      ],
      [
        'derived_items',
        sql`(book_id, owner_id, kind, title, sources) values (${OLD.whale}, ${OLD.later}, 'summary', 'Hers', '{}')`,
      ],
      ['decks', sql`(book_id, owner_id) values (${OLD.whale}, ${OLD.later})`],
    ] as const) {
      await sql`insert into ${sql(table)} ${mix}`;
      const all = await allRows(sql);
      await expect(undo(), table).rejects.toThrow('would mix them up');
      expect(await allRows(sql), table).toEqual(all);
      await sql`delete from ${hers(table)}`;
    }

    await undo();
    const now = await allRows(sql);
    const { user_id: _u, card_id: _c, ...schedule } = after;
    expect((await sql`select * from cards where id = ${uuid(60)}`)[0]).toMatchObject(schedule);
    const but = (rows: unknown[], id: string) => rows.filter((r: any) => r.id !== id);
    expect(but(now.cards!, uuid(60))).toEqual(but(before.cards!, uuid(60)));
    expect(now.card_reviews).toHaveLength(6);
    expect(now.card_reviews).toEqual(expect.arrayContaining(before.card_reviews!));
    const { cards: _a, card_reviews: _b, ...others } = now;
    const { cards: _d, card_reviews: _e, ...had } = before;
    expect(others).toEqual(had);
    // As the older version left it, down to one deck a book.
    expect(await migrations()).toBe(applied);
    await sql`insert into decks (book_id) values (${OLD.whale}) on conflict (book_id) do nothing`;

    await toThis();
    expect((await sql`select * from card_states where card_id = ${uuid(60)}`)[0]).toEqual(after);
  });

  it('works on a new server', async () => {
    await db.close();
    await admin.unsafe(`drop database if exists ${DB} with (force)`);
    await admin.unsafe(`create database ${DB}`);
    db = connect(url, { max: 2 });
    await toThis();
    expect(await db.sql`select * from card_states`).toEqual([]);
  });
});
