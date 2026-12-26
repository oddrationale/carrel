/**
 * Answers to cards with an id of their own: sent twice, from two devices, late, in any order, and taken back by name.
 * An answer counts once, and the schedule is always what all answers that count give in the order they were given.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vite-plus/test';
import {
  newSchedule,
  schedule,
  stateName,
  type RatingName,
  type Schedule,
} from '@carrel/shared/schedule';
import {
  asOther,
  asOwner,
  ctx,
  everyRow,
  ids,
  library,
  reset,
  startWorld,
  stopWorld,
} from './access-world.js';

beforeAll(() => startWorld('answers'));
afterAll(stopWorld);

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** The card is new, and a year old: answers can be from any time since. */
let card: string;
let made: Date;
let started: number;

const newCard = async (as = asOther) => {
  const c = await as('POST', '/cards', { bookId: library.book, question: 'Q?', answer: 'A' });
  await ctx.sql`update cards set created_at = ${made} where id = ${c.id}::uuid`;
  return c.id as string;
};
beforeEach(async () => {
  await reset();
  await ctx.sql`update books set shared_at = now() where id = ${library.book}::uuid`;
  started = Date.now();
  made = new Date(started - 365 * DAY);
  card = await newCard();
});

/** By how long ago it was given. */
const ago = (ms: number) => new Date(started - ms).toISOString();
interface Sent {
  id?: string;
  rating: RatingName;
  answeredAt?: string;
}
const send = (a: Sent, to = card, as = asOther) =>
  as('POST', `/review/${to}`, { durationMs: 900, ...a });
const undo = (reviewId: string, cardId = card, as = asOther) =>
  as('POST', '/review/undo', { reviewId, cardId });
const answer = (rating: RatingName, msAgo: number) => ({
  id: randomUUID(),
  rating,
  answeredAt: ago(msAgo),
});
const refused = (request: Promise<unknown>, why: string | RegExp) =>
  expect(request).rejects.toThrow(why);

const scheduleNow = async (id = card, user = ids.other) => {
  const [row] = await ctx.sql`
    select state, due, stability, difficulty, scheduled_days as "scheduledDays", learning_steps as "learningSteps",
      reps, lapses, last_review as "lastReview"
    from card_states where card_id = ${id}::uuid and user_id = ${user}::uuid`;
  return row && { ...row };
};
/** What these answers give, one after the other. */
const expected = (answers: Sent[]) =>
  [...answers]
    .sort((a, b) => Date.parse(a.answeredAt!) - Date.parse(b.answeredAt!))

    .reduce<Schedule>((s, a) => schedule(s, a.rating, new Date(a.answeredAt!)), {
      ...newSchedule(made),
      lastReview: null,
    });
/** Every answer that counts says what the schedule was before it. */
const chain = async () =>
  (
    await ctx.sql`select rating, state_before, prev->>'reps' as reps from card_reviews r
      where card_id = ${card}::uuid and kind = 'review'
        and not exists (select 1 from card_reviews v where v.voids_id = r.id) order by reviewed_at, id`
  ).map((r) => ({ ...r }));

describe('an answer sent twice', () => {
  it('counts once and gets the same answer back', async () => {
    const a = answer('good', 2 * HOUR);
    const first = await send(a);
    expect(first.review).toEqual({ id: a.id, answeredAt: a.answeredAt, undone: false });
    const all = await everyRow();
    expect(await send(a)).toEqual(first);
    // (In capitals, with another time and another duration: still that one. The first counts.)
    expect(
      await send({ ...a, id: a.id.toUpperCase(), answeredAt: ago(0), durationMs: 5 } as Sent),
    ).toEqual(first);
    expect(await everyRow()).toEqual(all);
    expect(await scheduleNow()).toEqual(expected([a]));
    expect((await asOther('GET', '/study/stats')).reviewsToday).toBeLessThanOrEqual(1);
  });

  it('counts once also when both arrive at the same moment', async () => {
    const a = answer('again', HOUR);
    const replies = await Promise.all(Array.from({ length: 8 }, () => send(a)));
    for (const r of replies) expect(r.review).toEqual(replies[0].review);
    expect(await scheduleNow()).toEqual(expected([a]));
    expect(await chain()).toHaveLength(1);
  });

  it('isn’t taken for another: of another card, or with another rating', async () => {
    const a = answer('good', HOUR);
    await send(a);
    const next = await newCard();
    const all = await everyRow();
    await refused(send({ ...a, rating: 'easy' }), /^409 .*other_answer/);
    await refused(send(a, next), /^409 .*other_answer/);
    await refused(undo(a.id, next), /^409 .*other_answer/);
    expect((await everyRow()).card_reviews).toEqual(all.card_reviews);
    expect(await scheduleNow()).toEqual(expected([a]));
    // At the same moment, too.
    const b = answer('good', HOUR);
    const both = await Promise.allSettled([send(b), send(b, next)]);
    expect(both.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(String((both.find((r) => r.status === 'rejected') as any).reason)).toMatch(
      /^Error: 409/,
    );
  });

  it('says nothing about an id that someone else has used', async () => {
    const a = answer('good', HOUR);
    await send(a);
    const mine = await newCard(asOwner);
    const reply = await send({ ...a, rating: 'hard' }, mine, asOwner);
    expect(reply.review).toMatchObject({ id: a.id, undone: false });
    await undo(a.id, mine, asOwner);
    // Nor can they take it back, or touch the card it is of.
    await refused(undo(a.id, card, asOwner), /^404 /);
    await refused(send(a, card, asOwner), /^404 /);
    expect(await scheduleNow()).toEqual(expected([a]));
    expect(await scheduleNow(card, ids.owner)).toBeUndefined();
  });
});

/** What each answer that counts says about the schedule before it. */
const noted = async () =>
  (
    await ctx.sql`select answer_id, state_before, prev from card_reviews r
      where card_id = ${card}::uuid and kind = 'review'
        and not exists (select 1 from card_reviews v where v.voids_id = r.id) order by reviewed_at, id`
  ).map((r) => ({ ...r }));

describe('answers from two devices', () => {
  it('both count, in the order they were given, whichever arrives first', async () => {
    const phone = answer('good', 20 * DAY);
    const laptop = answer('again', 12 * DAY);
    const later = answer('easy', 2 * DAY);
    for (const order of [
      [phone, laptop, later],
      [later, laptop, phone],
      [laptop, later, phone],
    ]) {
      card = await newCard();
      const mine = order.map((a) => ({ ...a, id: randomUUID() }));
      for (const a of mine) await send(a);
      expect(await scheduleNow()).toEqual(expected(mine));
      expect(await chain()).toEqual([
        { rating: 3, state_before: 0, reps: '0' },
        { rating: 1, state_before: 2, reps: '1' },
        { rating: 4, state_before: 3, reps: '2' },
      ]);
    }
  });

  it('both count when they arrive at the same moment, also if given at the same moment', async () => {
    const sent = [
      answer('good', 9 * DAY),
      answer('hard', 6 * DAY),
      answer('again', 3 * DAY),
      answer('good', 1 * DAY),
    ];
    await Promise.all(sent.map((a) => send(a)));
    expect(await scheduleNow()).toEqual(expected(sent));

    card = await newCard();
    await Promise.all([1, 2].map(() => send(answer('good', DAY))));
    expect(await scheduleNow()).toMatchObject({ reps: 2 });
    expect(await chain()).toHaveLength(2);
  });

  it('make one new card of the day, on the day it was first answered', async () => {
    const news = async () =>
      (
        await ctx.sql`select count(*)::int as n from card_reviews
          where card_id = ${card}::uuid and state_before = 0`
      )[0]!.n;
    await send(answer('good', 0));
    expect(await news()).toBe(1);
    const before = (await asOther('GET', '/review/next')).done;
    expect(before).toEqual({ total: 1, firstTry: 1, again: 0 });
    await send(answer('again', 3 * DAY));
    expect(await news()).toBe(1);
    expect((await asOther('GET', '/review/next')).done).toEqual(before);
    expect((await asOther('GET', '/study/stats')).reviews30d).toBe(2);
  });

  it('leave each other’s cards, and other people’s, as they are', async () => {
    const next = await newCard();
    const mine = await newCard(asOwner);
    await send(answer('good', DAY), next);
    await send(answer('hard', DAY), mine, asOwner);
    const had = [await scheduleNow(next), await scheduleNow(mine, ids.owner)];
    const [late, last] = [answer('again', 5 * DAY), answer('good', HOUR)];
    await send(last);
    await send(late);
    await undo(last.id);
    expect([await scheduleNow(next), await scheduleNow(mine, ids.owner)]).toEqual(had);
    expect(await scheduleNow()).toEqual(expected([late]));
  });

  it('keep whether the card is put aside', async () => {
    await send(answer('good', DAY));
    await asOther('PATCH', `/cards/${card}`, { suspended: true });
    const late = answer('good', 5 * DAY);
    await send(late);
    await undo(late.id);
    expect(await ctx.sql`select suspended from card_states where card_id = ${card}::uuid`).toEqual([
      { suspended: true },
    ]);
  });
});

describe('a device whose clock is wrong', () => {
  it('can’t give an answer later than now, or from before the card', async () => {
    const early = answer('good', 5000 * DAY);
    const late = answer('good', -5000 * DAY);
    const a = (await send(late)).review;
    expect(Date.parse(a.answeredAt)).toBeGreaterThanOrEqual(started);
    expect(Date.parse(a.answeredAt)).toBeLessThanOrEqual(Date.now());
    expect((await send(early)).review.answeredAt).toBe(made.toISOString());
    // Both count, and from then on their order stays.
    expect(await scheduleNow()).toEqual(
      expected([
        { ...early, answeredAt: made.toISOString() },
        { ...late, answeredAt: a.answeredAt },
      ]),
    );
  });

  it.each(['yesterday', '2026-13-01T00:00:00Z', '', 5])('can’t send %s for a time', async (at) => {
    await refused(send({ id: randomUUID(), rating: 'good', answeredAt: at as string }), /^400 /);
    expect(await chain()).toEqual([]);
  });
});

describe('undo', () => {
  it('takes back the answer it names, and works the rest out again', async () => {
    const all = [answer('good', 20 * DAY), answer('again', 9 * DAY), answer('good', 2 * DAY)];
    for (const a of all) await send(a);
    // An older one, from between two others.
    const reply = await undo(all[1]!.id);
    const now = expected([all[0]!, all[2]!]);
    expect(await scheduleNow()).toEqual(now);
    expect(reply.card).toMatchObject({
      id: card,
      state: stateName(now.state),
      due: now.due.toISOString(),
    });
    // Twice does no harm, and neither does sending it once more.
    const rows = await everyRow();
    expect(await undo(all[1]!.id)).toEqual(reply);
    expect((await send(all[1]!)).review).toMatchObject({ id: all[1]!.id, undone: true });
    expect(await everyRow()).toEqual(rows);
    // The first, and then the only one left: the card is new again.
    await undo(all[0]!.id);
    expect(await scheduleNow()).toEqual(expected([all[2]!]));
    await undo(all[2]!.id);
    expect(await scheduleNow()).toEqual({ ...newSchedule(made), lastReview: null });
    expect((await asOther('GET', '/study/stats')).reviews30d).toBe(0);
  });

  it('counts once when it is asked for twice at the same moment, beside a new answer', async () => {
    const [a, b, c] = [answer('good', 9 * DAY), answer('hard', 5 * DAY), answer('good', DAY)];
    await send(a);
    await send(b);
    await Promise.all([undo(a.id), undo(a.id), send(c), undo(a.id)]);
    expect(await scheduleNow()).toEqual(expected([b, c]));
    expect(await ctx.sql`select 1 from card_reviews where kind = 'void'`).toHaveLength(1);
  });

  it('tells answers of the same moment apart, also finer than a device can', async () => {
    const [a, b] = [answer('good', DAY), answer('again', DAY)];
    await send(a);
    await send(b);
    await ctx.sql`update card_reviews set reviewed_at = reviewed_at + interval '0.4 milliseconds'
      where card_id = ${card}::uuid`;
    await undo(a.id);
    expect(await scheduleNow()).toEqual(expected([b]));
    await undo(b.id);
    expect(await scheduleNow()).toMatchObject({ state: 0, reps: 0 });
  });

  it('puts back exactly what a late answer replaced, also if today’s sums would differ', async () => {
    const [a, b] = [answer('good', 20 * DAY), answer('good', 10 * DAY)];
    await send(a);
    await send(b);
    // As an older version of Carrel could have left it.
    await ctx.sql`update card_states set stability = 42.5, scheduled_days = 42, due = ${ago(-32 * DAY)}
      where card_id = ${card}::uuid`;
    await ctx.sql`update card_reviews set prev = jsonb_set(prev, '{difficulty}', '4.5')
      where answer_id = ${b.id}::uuid`;
    const [had, before] = [await scheduleNow(), await noted()];
    const late = answer('again', 15 * DAY);
    const later = answer('hard', 17 * DAY);
    await send(late);
    await send(later);
    expect((await scheduleNow())!.scheduledDays).toBeLessThan(42);
    await undo(later.id);
    await undo(late.id);
    expect(await scheduleNow()).toEqual(had);
    expect(await noted()).toEqual(before);

    // An answer given since goes on from there, as if the late one had never come.
    const again = answer('again', 15 * DAY);
    const since = answer('good', DAY);
    await send(again);
    await send(since);
    await undo(again.id);
    expect(await scheduleNow()).toEqual(schedule(had as any, 'good', new Date(since.answeredAt)));
  });

  it('works the rest out when something else changed since a late answer', async () => {
    const [a, b, c] = [answer('good', 20 * DAY), answer('easy', 10 * DAY), answer('good', DAY)];
    for (const x of [a, b, c]) await send(x);
    const [late, later] = [answer('again', 15 * DAY), answer('hard', 17 * DAY)];
    await send(late);
    await undo(b.id);
    await undo(late.id);
    expect(await scheduleNow()).toEqual(expected([a, c]));
    await send(later);
    await undo(a.id);
    await undo(later.id);
    expect(await scheduleNow()).toEqual(expected([c]));
  });

  it('that arrives before its answer still takes it back', async () => {
    const [a, b] = [answer('again', DAY), answer('good', 2 * DAY)];
    await send(b);
    const { card: before } = await undo(a.id);
    expect(before.state).toBe('review');
    await undo(a.id);
    expect((await send(a)).review).toMatchObject({ id: a.id, undone: true });
    expect(await scheduleNow()).toEqual(expected([b]));
    expect(await chain()).toHaveLength(1);
    expect((await asOther('GET', '/study/stats')).reviews30d).toBe(1);
  });

  it('works for an answer that came without an id, by the one it got', async () => {
    const { review } = await send({ rating: 'again' });
    await undo(review.id);
    expect(await scheduleNow()).toMatchObject({ state: 0, reps: 0 });
  });

  it('is of a card one can see, and says which answer', async () => {
    const a = answer('good', DAY);
    await send(a);
    await refused(undo(a.id, randomUUID()), /^404 /);
    for (const body of [{ reviewId: a.id }, { cardId: card }, { reviewId: 'x', cardId: card }])
      await refused(asOther('POST', '/review/undo', body), /^400 /);
    expect(await scheduleNow()).toEqual(expected([a]));
    await ctx.sql`update books set shared_at = null where id = ${library.book}::uuid`;
    await refused(undo(a.id), /^404 /);
    await refused(send(a), /^404 /);
    await ctx.sql`update books set shared_at = now() where id = ${library.book}::uuid`;
    expect((await undo(a.id)).card.state).toBe('new');
  });
});

it('without an id each counts, and Undo has to say which answer', async () => {
  for (const rating of ['good', 'good', 'again'] as const) await send({ rating });
  expect(await scheduleNow()).toMatchObject({ reps: 3 });
  const all = await everyRow();
  await refused(asOther('POST', '/review/undo', {}), /^400 /);
  await refused(asOther('POST', '/review/undo'), /^400 /);
  expect(await everyRow()).toEqual(all);
});

describe('a deleted card that is brought back', () => {
  const remove = (as = asOther) => as('DELETE', `/cards/${card}`);
  const restore = (as = asOther) => as('POST', `/cards/${card}/restore`);

  it('has its schedule and all its reviews, as if nothing had happened', async () => {
    const [first, second, late] = [
      answer('good', 20 * DAY),
      answer('hard', 9 * DAY),
      answer('good', 14 * DAY),
    ];
    for (const a of [first, second, late]) await send(a);
    await undo(second.id);
    const before = await asOther('PATCH', `/cards/${card}`, { suspended: true, answer: 'New' });
    const [all, stats] = [await everyRow(), await asOther('GET', '/study/stats')];
    await remove();
    await refused(send(answer('good', 0)), /^404/);
    expect(await ctx.sql`select 1 from card_reviews where card_id = ${card}::uuid`).toEqual([]);
    expect(await restore()).toEqual(before);
    expect(await everyRow()).toEqual(all);
    expect(await asOther('GET', '/study/stats')).toEqual(stats);
    // Once more (the reply got lost) changes nothing, and its reviews can go on from there.
    expect(await restore()).toEqual(before);
    expect(await everyRow()).toEqual(all);
    await undo(late.id);
    expect(await scheduleNow()).toEqual(expected([first]));
    // It can be deleted again, and also come back when it is new.
    await remove();
    await restore();
    expect(await scheduleNow()).toEqual(expected([first]));
    card = await newCard();
    const fresh = await everyRow();
    await remove();
    await restore();
    expect(await everyRow()).toEqual(fresh);
  });

  it('is only for whoever it belongs to', async () => {
    await send(answer('good', DAY));
    const all = await everyRow();
    await remove();
    await refused(restore(asOwner), /^404/);
    expect(await ctx.sql`select 1 from cards where id = ${card}::uuid`).toEqual([]);
    await restore();
    expect(await everyRow()).toEqual(all);
    await refused(restore(asOwner), /^404/);
    expect(await everyRow()).toEqual(all);
  });

  it('comes back once when they ask twice at the same moment', async () => {
    await send(answer('good', DAY));
    const all = await everyRow();
    await remove();
    const [one, other] = await Promise.all([restore(), restore()]);
    expect(one.id).toBe(card);
    expect(other).toEqual(one);
    expect(await everyRow()).toEqual(all);
  });

  it('is not for them while they can’t see its book, deleted or not', async () => {
    const share = (at: Date | null) =>
      ctx.sql`update books set shared_at = ${at} where id = ${library.book}::uuid`;
    await share(null);
    await refused(restore(), /^404/);
    await share(new Date());
    await remove();
    await share(null);
    await refused(restore(), /^404/);
    await share(new Date());
    expect((await restore()).id).toBe(card);
  });
});

it('the version before can go on with the database, and its Undo leaves the right schedule', async () => {
  /** As that version does it: the row with the highest number, and what the schedule was before it. */
  const undoThere = async () => {
    const [last] = await ctx.sql`select r.id, r.card_id, r.prev from card_reviews r
      where r.kind = 'review' and r.user_id = ${ids.other}::uuid
        and not exists (select 1 from card_reviews v where v.kind = 'void' and v.voids_id = r.id)
      order by r.id desc limit 1`;
    await ctx.sql`insert into card_reviews (user_id, card_id, kind, voids_id)
      values (${ids.other}::uuid, ${last!.card_id}::uuid, 'void', ${last!.id})`;
    const p = last!.prev;
    await ctx.sql`update card_states set state = ${p.state}, due = ${p.due}, stability = ${p.stability},
        difficulty = ${p.difficulty}, scheduled_days = ${p.scheduledDays}, learning_steps = ${p.learningSteps},
        reps = ${p.reps}, lapses = ${p.lapses}, last_review = ${p.lastReview}
      where card_id = ${last!.card_id}::uuid and user_id = ${ids.other}::uuid`;
  };
  const all = [2, 9, 5, 14].map((days) => answer('good', days * DAY));
  for (const a of all) await send(a);
  await undo(all[2]!.id);
  const [last, middle, , first] = all;
  expect(await scheduleNow()).toEqual(expected([first!, middle!, last!]));
  await undoThere();
  expect(await scheduleNow()).toEqual(expected([first!, middle!]));
  await undoThere();
  expect(await scheduleNow()).toEqual(expected([first!]));
  await undoThere();
  expect(await scheduleNow()).toMatchObject({ state: 0, reps: 0 });
});

it('any order of answers and undos, sent again and again, ends in the same schedule', async () => {
  // (Made up from a number, so that a failure comes back.)
  let seed = 7;
  const random = (n: number) => (seed = (seed * 48_271) % 2_147_483_647) % n;
  const shuffled = <T>(list: T[]) =>
    list
      .map((x) => [random(1_000_000), x] as const)
      .sort((a, b) => a[0] - b[0])
      .map((x) => x[1]);
  for (let round = 0; round < 12; round++) {
    card = await newCard();
    const all = Array.from({ length: 7 }, (_, i) =>
      answer((['again', 'hard', 'good', 'easy'] as const)[random(4)]!, i * 11 * DAY + random(DAY)),
    );
    const gone = all.filter(() => random(3) === 0);
    const acts = shuffled([
      ...all.map((a) => () => send(a)),
      ...all.filter(() => random(2)).map((a) => () => send(a)),
      ...gone.map((a) => () => undo(a.id)),
      ...gone.map((a) => () => undo(a.id)),
    ]);
    // Two at a time.
    for (let i = 0; i < acts.length; i += 2)
      await Promise.all(acts.slice(i, i + 2).map((act) => act()));
    const left = all.filter((a) => !gone.includes(a));
    expect(await scheduleNow(), `round ${round}`).toEqual(expected(left));
    expect(await chain()).toHaveLength(left.length);
  }
});
