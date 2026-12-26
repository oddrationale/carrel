/**
 * What the Android app says of someone's cards, from its copy and the answers that aren't in it, held against what the
 * server says.
 */
import { randomUUID } from 'node:crypto';
import { newSchedule, RATINGS, schedule, type RatingName } from '@carrel/shared/schedule';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vite-plus/test';
import { createClient, createReview } from '../../../packages/client/dist/index.js';
import { studyHere } from '../../../packages/client/dist/study-here.js';
import { openPhone, type Phone } from '../../mobile/src/offline/phone.js';
import { folderDisk } from '../../web/test/folder-disk.js';
import type { PersonCtx } from '../src/services/context.js';
import { patchSettings } from '../src/services/settings.js';
import { getDeck, listDecks, reviewNext, studyCards, studySummary } from '../src/services/study.js';
import { app, ctx, ids, owner, reset, startWorld, stopWorld } from './access-world.js';

let me: PersonCtx;
beforeAll(async () => {
  await startWorld('phone_study');
  me = {
    ...ctx,
    viewer: { kind: 'person', userId: ids.owner, role: 'owner', by: { kind: 'app', session: '' } },
  };
});
beforeEach(async () => {
  await reset();
  await ctx.sql`delete from books`;
  // (Only the date: the database needs its timers.)
  vi.useFakeTimers({ toFake: ['Date'] });
});
afterAll(async () => {
  vi.useRealTimers();
  await stopWorld();
});

const HOUR = 3_600_000;
const GRADES = Object.keys(RATINGS) as RatingName[];
/** The same "random" numbers in every run. */
let seed = 7;
const random = (below: number) => {
  seed = (seed * 1_664_525 + 1_013_904_223) >>> 0;
  return Math.floor((seed / 2 ** 32) * below);
};

/** Books with cards that were reviewed until now, some of them put aside, and one deck without cards. */
async function fill() {
  const { sql } = ctx;
  const now = Date.now();
  for (const [i, cards] of [12, 7, 25, 1, 0].entries()) {
    const [book] = await sql`
      insert into books (owner_id, title, sort_title, norm_title, folder, cover_color) values
        (${ids.owner}, ${`Book ${i}`}, ${String(9 - i)}, ${String(i)}, ${randomUUID()}, '#334455') returning id`;
    const [deck] = await sql`
      insert into decks (book_id, owner_id) values (${book!.id}, ${ids.owner}) returning id`;
    for (let c = 0; c < cards; c++) {
      // (No two at the same time: which one of those is first is nobody's business.)
      const made = new Date(now - (1 + random(10) ** 3) * HOUR - random(HOUR));
      const [card] = await sql`
        insert into cards (deck_id, book_id, question, answer, created_at)
        values (${deck!.id}, ${book!.id}, ${`Question ${c}`}, 'Answer', ${made}) returning id`;
      let s = newSchedule(made);
      let at = made.getTime();
      for (let n = random(8) - 3; n > 0 && at < now; n--) {
        const rating = GRADES[random(4)]!;
        await sql`insert into card_reviews (user_id, card_id, rating, state_before, reviewed_at, duration_ms)
          values (${ids.owner}, ${card!.id}, ${RATINGS[rating]}, ${s.state}, ${new Date(at)}, 900)`;
        s = schedule(s, rating, new Date(at));
        at = Math.max(at, s.due.getTime()) + random(20) * HOUR;
      }
      if (s.reps || random(3) === 0)
        await sql`insert into card_states (user_id, card_id, state, due, stability, difficulty, scheduled_days,
            learning_steps, reps, lapses, last_review, suspended)
          values (${ids.owner}, ${card!.id}, ${s.state}, ${s.due}, ${s.stability}, ${s.difficulty}, ${s.scheduledDays},
            ${s.learningSteps}, ${s.reps}, ${s.lapses}, ${s.lastReview}, ${random(6) === 0})`;
    }
  }
}

/** The copy of `heard` says now what the server says now. */
async function agrees(copy: Awaited<ReturnType<typeof studyCards>>, heard: number) {
  const at = new Date().toISOString();
  const here = studyHere(copy, heard, [], Date.now());
  expect(here.summary(), at).toEqual(await studySummary(me));
  expect(here.next(), at).toEqual(await reviewNext(me));
  const decks = await listDecks(me);
  expect(here.decks(), at).toEqual(decks);
  for (const d of decks) {
    expect(here.deck(d.id), at).toEqual(await getDeck(me, d.id));
    expect(here.deck(d.bookId)).toEqual(here.deck(d.id));
    expect(here.next(d.id), at).toEqual(await reviewNext(me, d.id));
  }
}

it.each([
  ['UTC', '2026-12-25T12:00:00Z'],
  ['Asia/Kathmandu', '2026-12-25T18:10:00Z'],
  // The clock goes back, and forward.
  ['America/New_York', '2026-10-31T15:00:00Z'],
  ['Europe/Amsterdam', '2026-03-28T09:00:00Z'],
])('says the same as the server for days: %s', async (timeZone, start) => {
  const heard = Date.parse(start);
  vi.setSystemTime(heard - 30 * 60_000);
  await patchSettings(me, { timeZone, newCardsPerDay: 10 });
  vi.setSystemTime(heard);
  await fill();
  const copy = await studyCards(me);
  expect(copy.cards).toHaveLength(45);
  for (let passed = 0; passed < 60 * HOUR; passed += 47 * 60_000) {
    vi.setSystemTime(heard + passed);
    await agrees(copy, heard);
  }
});

it.each([
  ['Asia/Tokyo', 'America/Los_Angeles'],
  ['America/Los_Angeles', 'Asia/Tokyo'],
])('says the same on the day that they go from %s to %s', async (from, to) => {
  vi.setSystemTime('2026-12-25T10:00:00Z');
  await patchSettings(me, { timeZone: from, newCardsPerDay: 10 });
  await fill();
  vi.setSystemTime('2026-12-25T16:00:00Z');
  await patchSettings(me, { timeZone: to });
  const heard = Date.now();
  const copy = await studyCards(me);
  for (const hours of [0, 5, 15, 17, 40]) {
    vi.setSystemTime(heard + hours * HOUR);
    await agrees(copy, heard);
  }
});

it('says the same about what comes back soon', async () => {
  vi.setSystemTime('2026-12-25T10:00:00Z');
  await fill();
  const heard = Date.now();
  // Nothing is due now. Of those that were, a few come back close together.
  await ctx.sql`delete from cards where id not in
    (select card_id from card_states where user_id = ${ids.owner} and state > 0 and not suspended)`;
  await ctx.sql`update card_states set due = ${new Date(heard + 2 * HOUR)}::timestamptz
    + (extract(epoch from due)::bigint % 40) * interval '1 minute' where due < ${new Date(heard + 3 * HOUR)}`;
  const copy = await studyCards(me);
  expect(studyHere(copy, heard, [], heard).summary()).toMatchObject({ due: 0, soon: {} });
  for (let minutes = 0; minutes < 125; minutes += 5) {
    vi.setSystemTime(heard + minutes * 60_000);
    await agrees(copy, heard);
  }
});

it('knows no deck of a book without cards', async () => {
  const copy = await studyCards(me);
  expect(copy).toMatchObject({ decks: [], cards: [] });
  const here = studyHere(copy, Date.now(), [], Date.now());
  expect(here.summary()).toEqual(await studySummary(me));
  expect(here.deck(randomUUID())).toBeUndefined();
});

/**
 * Someone reviews on the phone, as the app does it: with and without a connection, with replies that get lost, with
 * Undo, while the app is ended, and while another device answers and deletes the same cards.
 */
it('has the same as the server after any reviews', async () => {
  // (Time goes on only between the answers. Then the phone's clock is right to the millisecond.)
  vi.useFakeTimers({ toFake: ['Date', 'performance'] });
  const pass = (ms: number) => vi.advanceTimersByTime(ms);
  await patchSettings(me, { timeZone: 'UTC', newCardsPerDay: 30 });
  await fill();
  const disk = folderDisk();
  let [offline, loses] = [false, false];
  let phone!: Phone;
  const client = createClient({
    baseUrl: 'http://localhost',
    getToken: () => owner.session,
    onServerTime: (time) => phone.clock.heard(time),
    fetch: async (url, init) => {
      if (offline) throw new TypeError('no connection');
      const reply = await app.request(url as string, init);
      if (loses && random(3) === 0) throw new TypeError('the reply was lost');
      return reply;
    },
  });
  const start = () => {
    phone = openPhone({ disk, userId: ids.owner });
    phone.connect({ client, url: 'http://localhost', remote: {} as never });
  };
  const settle = async () => {
    do await phone.study.sync();
    while (phone.study.unsent);
  };
  const shown = async () => {
    const here = phone.study.over(client);
    const { items } = await here.decks();
    const each = items.map(async ({ id }) => [await here.deck(id), await here.reviewNext(id)]);
    return [items, await here.studySummary(), await here.reviewNext(), await Promise.all(each)];
  };
  const onServer = async () => {
    const items = await listDecks(me);
    const each = items.map(async ({ id }) => [await getDeck(me, id), await reviewNext(me, id)]);
    return [items, await studySummary(me), await reviewNext(me), await Promise.all(each)];
  };
  const DAY = "interval '1 day'";
  const did = { answers: 0, undos: 0, others: 0 };
  start();
  await settle();
  for (let round = 0; round < 40; round++) {
    [offline, loses] = [random(5) < 3, random(2) === 0];
    const mine: string[] = [];
    for (let part = 0; part < 2; part++) {
      const round = phone.study.begin();
      await round.ready;
      const review = createReview({
        client: phone.study.over(client),
        clock: phone.clock,
        newId: randomUUID,
        userId: ids.owner,
        store: { get: () => null, set: () => {} },
        say: (message) => expect.fail(message),
        onLeft: () => round.end(),
      });
      await review.load();
      for (let n = random(8); n > 0 && review.now.item; n--) {
        if (random(3) === 0 && review.now.reviewed) {
          did.undos++;
          await review.undo();
          continue;
        }
        did.answers++;
        mine.push(review.now.item.card.id);
        pass(1 + random(60_000));
        await review.grade(GRADES[random(4)]!);
      }
      // The app is ended there, or they close the review.
      if (random(3) === 0) {
        phone.close();
        start();
      } else {
        review.leave();
        await vi.waitFor(() => expect(review.now.busy).toBe(false));
      }
    }
    const forecast = await shown();
    [offline, loses] = [false, false];
    const other = mine.length > 0 && random(3) === 0;
    if (other) {
      did.others++;
      const cardId = mine[0]!;
      const answeredAt = new Date(Date.now() - random(300_000)).toISOString();
      if (random(2)) await client.deleteCard(cardId);
      else
        await client.review(cardId, {
          rating: 'good',
          durationMs: 1,
          id: randomUUID(),
          answeredAt,
        });
    }
    await settle();
    const now = await onServer();
    expect(await shown(), `round ${round}`).toEqual(now);
    // Unless another device had a say too, the phone knew already.
    if (!other) expect(forecast, `forecast of round ${round}`).toEqual(now);
    if (round % 5 === 4) {
      // Some days go by.
      const days = ctx.sql.unsafe(`${1 + random(4)} * ${DAY}`);
      await ctx.sql`update card_states set due = due - ${days}, last_review = last_review - ${days}`;
      await ctx.sql`update card_reviews set reviewed_at = reviewed_at - ${days}`;
      await ctx.sql`update cards set created_at = created_at - ${days}`;
      await settle();
    }
  }
  expect(did.answers, JSON.stringify(did)).toBeGreaterThan(100);
  expect(Math.min(did.undos, did.others), JSON.stringify(did)).toBeGreaterThan(2);
  phone.close();
  disk.end();
});
