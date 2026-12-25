/**
 * Each person's study day turns at midnight where they are: new cards a day, today's reviews, study days and the days
 * ahead. The clock is given to the services, so every moment here is made up; dates are in UTC unless they say.
 */
import {
  addDays,
  calendarWeeks,
  dayIn,
  firstTimeZone,
  knownTimeZone,
  otherTimeZone,
  sameDays,
  startOfDay,
  timeZoneLabel,
} from '@carrel/shared';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vite-plus/test';
import type { PersonCtx } from '../src/services/context.js';
import { getSettings } from '../src/services/settings.js';
import { setTimeZone, studyDay } from '../src/services/study-day.js';
import {
  createCard,
  newAllowance,
  reviewCard,
  reviewNext,
  studyStats,
  undoReview,
} from '../src/services/study.js';
import {
  agentSays,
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

const at = (iso: string) => new Date(`${iso}Z`);
const starts = (zone: string, day: string) => startOfDay(zone, day).toISOString().slice(0, 16);
const hours = (zone: string, day: string) =>
  (+startOfDay(zone, addDays(day, 1)) - +startOfDay(zone, day)) / 3_600_000;

describe('days in a time zone', () => {
  it('start at midnight there', () => {
    expect(starts('UTC', '2026-06-10')).toBe('2026-06-10T00:00');
    expect(starts('America/Los_Angeles', '2026-06-10')).toBe('2026-06-10T07:00');
    expect(starts('Asia/Kolkata', '2026-06-10')).toBe('2026-06-09T18:30');
    expect(starts('Asia/Kathmandu', '2026-06-10')).toBe('2026-06-09T18:15');
    expect(starts('Australia/Lord_Howe', '2026-06-10')).toBe('2026-06-09T13:30');
    // On both sides of the date line, a day and an hour apart.
    expect(starts('Pacific/Kiritimati', '2026-06-10')).toBe('2026-06-09T10:00');
    expect(starts('Pacific/Pago_Pago', '2026-06-10')).toBe('2026-06-10T11:00');
    expect(dayIn('Pacific/Kiritimati', at('2026-06-10T10:30:00'))).toBe('2026-06-11');
    expect(dayIn('Pacific/Pago_Pago', at('2026-06-10T10:30:00'))).toBe('2026-06-09');
  });

  it('are 23 and 25 hours long when the clock changes, or half an hour off', () => {
    expect(hours('Europe/Paris', '2026-03-29')).toBe(23);
    expect(hours('Europe/Paris', '2026-10-25')).toBe(25);
    expect(hours('America/New_York', '2026-03-08')).toBe(23);
    expect(hours('America/New_York', '2026-11-01')).toBe(25);
    expect(hours('Australia/Lord_Howe', '2026-04-05')).toBe(24.5);
    expect(hours('Australia/Lord_Howe', '2026-10-04')).toBe(23.5);
  });

  it('start at the first moment of the day where midnight is skipped or comes twice', () => {
    // Santiago goes from 24:00 to 01:00, Havana from 01:00 back to 00:00, Scoresbysund from 23:00 to 24:00.
    expect(starts('America/Santiago', '2026-09-06')).toBe('2026-09-06T04:00');
    expect(starts('America/Havana', '2026-11-01')).toBe('2026-11-01T04:00');
    expect(hours('America/Havana', '2026-11-01')).toBe(25);
    expect(starts('America/Scoresbysund', '2026-03-29')).toBe('2026-03-29T01:00');
  });

  it('start in every zone at the first moment of that date, all year', () => {
    for (const zone of Intl.supportedValuesOf('timeZone'))
      for (let day = '2026-01-01'; day < '2027-01-01'; day = addDays(day, 1)) {
        const start = startOfDay(zone, day);
        if (dayIn(zone, start) !== day || dayIn(zone, new Date(+start - 1)) !== addDays(day, -1))
          throw new Error(`${zone} ${day}: ${start.toISOString()}`);
      }
  });

  it('only take names of zones that exist', () => {
    expect(knownTimeZone('Europe/Paris')).toBe('Europe/Paris');
    expect(knownTimeZone('europe/paris')).toBe('Europe/Paris');
    for (const no of ['Mars/Olympus', '+02:00', '', ' ', 'Etc/Unknown', undefined, null, 2])
      expect(knownTimeZone(no)).toBeUndefined();
  });

  it('tell whether two zones have the same days', () => {
    const now = +at('2026-12-23T12:00:00');
    expect(sameDays('Asia/Calcutta', 'Asia/Kolkata', now)).toBe(true);
    expect(sameDays('Europe/Paris', 'Europe/Berlin', now)).toBe(true);
    // The same now, but not in summer; and only different for a few weeks in spring.
    expect(sameDays('America/New_York', 'America/Panama', now)).toBe(false);
    expect(sameDays('Europe/London', 'Africa/Abidjan', now)).toBe(false);
    expect(sameDays('Africa/Cairo', 'Europe/Athens', now)).toBe(false);
  });

  it('offer a device’s zone only where days would start at another time', () => {
    expect(otherTimeZone('Europe/Paris', 'Asia/Tokyo')).toBe('Asia/Tokyo');
    expect(otherTimeZone('Europe/Paris', 'Europe/Berlin')).toBeUndefined();
    // One this device has never heard of.
    expect(otherTimeZone('Mars/Olympus', 'Asia/Tokyo')).toBe('Asia/Tokyo');
  });

  it('are reported by a device only for someone who has no zone yet', () => {
    expect(firstTimeZone({}, 'Asia/Tokyo')).toBe('Asia/Tokyo');
    expect(firstTimeZone({ timeZone: 'Europe/Paris' }, 'Asia/Tokyo')).toBeUndefined();
    // Before the settings have loaded.
    expect(firstTimeZone(undefined, 'Asia/Tokyo')).toBeUndefined();
  });

  it('have names people know', () => {
    expect(timeZoneLabel('America/Argentina/Buenos_Aires')).toBe('Buenos Aires');
    expect(timeZoneLabel('Asia/Calcutta')).toBe('Kolkata');
    expect(timeZoneLabel('UTC')).toBe('UTC');
    // As the server writes them, whatever the device called the place.
    for (const [zone, label] of [
      ['Europe/Kyiv', 'Kyiv'],
      ['America/Nuuk', 'Nuuk'],
      ['Asia/Ho_Chi_Minh', 'Ho Chi Minh City'],
      ['Pacific/Chuuk', 'Chuuk'],
      ['Pacific/Kanton', 'Kanton'],
      ['America/Atikokan', 'Atikokan'],
      ['America/Port-au-Prince', 'Port-au-Prince'],
    ])
      expect(timeZoneLabel(knownTimeZone(zone)!)).toBe(label);
  });

  it('make a calendar from Monday to Sunday that ends with this week', () => {
    // A Wednesday, just after the clocks changed.
    const weeks = calendarWeeks('2026-11-04', 12);
    const days = weeks.flat().map((d) => d.day);
    expect([weeks.length, days[0], days.at(-1)]).toEqual([12, '2026-08-17', '2026-11-08']);
    expect(days).toEqual(days.map((_, i) => addDays('2026-08-17', i)));
    expect(weeks.at(-1)!.map((d) => d.future)).toEqual([
      false,
      false,
      false,
      true,
      true,
      true,
      true,
    ]);
    expect(calendarWeeks('2026-11-08', 1)[0]!.some((d) => d.future)).toBe(false);
    expect(calendarWeeks('2026-11-09', 1)[0]![0]!.day).toBe('2026-11-09');
  });
});

describe('a person’s study day', () => {
  const serverZone = process.env.TZ;
  const server = (zone: string | undefined) => {
    if (zone === undefined) delete process.env.TZ;
    else process.env.TZ = zone;
  };
  let me: PersonCtx;

  beforeAll(() => startWorld('study_day'));
  afterAll(stopWorld);
  beforeEach(async () => {
    server('UTC');
    await reset();
    await ctx.sql`delete from cards`;
    await ctx.sql`delete from user_settings`;
    await ctx.sql`update books set shared_at = now() where id = ${library.book}::uuid`;
    me = owner.ctx;
  });
  afterEach(() => server(serverZone));

  /** `n` new cards of someone's, made and answered at that moment. */
  async function learn(who: PersonCtx, n: number, when: Date) {
    const ids: string[] = [];
    for (let i = 0; i < n; i++) {
      const card = await createCard(who, { bookId: library.book, question: `Q${i}`, answer: 'A' });
      await reviewCard(who, card.id, 'good', 60_000, undefined, when);
      ids.push(card.id);
    }
    return ids;
  }
  const left = (when: string, who = me) => newAllowance(who, at(when));
  const today = async (when: string, who = me) => {
    const stats = await studyStats(who, at(when));
    const { done } = await reviewNext(who, undefined, at(when));
    // What counts today's reviews agrees: each card here is answered once a day, in a minute.
    expect([done.total, stats.minutesToday]).toEqual([stats.reviewsToday, stats.reviewsToday]);
    return stats.reviewsToday;
  };

  it('is the server’s until one of their devices says where it is', async () => {
    server('America/New_York');
    expect(await getSettings(me)).not.toHaveProperty('timeZone');
    await learn(me, 3, at('2026-06-10T03:00:00'));
    // 03:59 and 04:00 UTC are 23:59 and 00:00 there.
    expect(await left('2026-06-10T03:59:59')).toBe(17);
    expect(await left('2026-06-10T04:00:00')).toBe(20);
    const stats = await studyStats(me, at('2026-06-10T04:00:00'));
    expect(stats).toMatchObject({ reviewsToday: 0, minutesToday: 0, reviews30d: 3 });
    expect(stats.studyDays).toEqual(['2026-06-09']);
    expect(stats.forecast[0]!.date).toBe('2026-06-10');
  });

  it.each([
    // zone, the last second of a day there, its date
    ['America/Los_Angeles', '2026-06-10T06:59:59', '2026-06-09'],
    ['Asia/Kolkata', '2026-06-10T18:29:59', '2026-06-10'],
    ['Asia/Kathmandu', '2026-06-10T18:14:59', '2026-06-10'],
    ['Pacific/Kiritimati', '2026-06-10T09:59:59', '2026-06-10'],
    ['Pacific/Pago_Pago', '2026-06-10T10:59:59', '2026-06-09'],
    ['Europe/Paris', '2026-03-29T21:59:59', '2026-03-29'],
    ['Europe/Paris', '2026-10-25T22:59:59', '2026-10-25'],
    ['America/New_York', '2026-03-09T03:59:59', '2026-03-08'],
    ['America/New_York', '2026-11-02T04:59:59', '2026-11-01'],
  ])('turns at midnight in %s (%s)', async (zone, last, date) => {
    await setTimeZone(me, zone, { now: at('2026-01-05T12:00:00') });
    const midnight = new Date(+at(last) + 1000).toISOString().slice(0, 19);
    // At the very start of the day and at its end.
    await learn(me, 1, startOfDay(zone, date));
    await learn(me, 1, new Date(+startOfDay(zone, date) - 1));
    await learn(me, 2, at(last));
    expect([await left(last), await today(last)]).toEqual([17, 3]);
    expect([await left(midnight), await today(midnight)]).toEqual([20, 0]);
    const stats = await studyStats(me, at(midnight));
    expect(stats.studyDays).toEqual([addDays(date, -1), date]);
    expect(stats.forecast.map((f) => f.date)).toEqual(
      Array.from({ length: 14 }, (_, i) => addDays(date, i + 1)),
    );
  });

  it('puts what is coming up on the days there, around a clock change too', async () => {
    const zone = 'America/New_York';
    await setTimeZone(me, zone, { now: at('2026-01-05T12:00:00') });
    const now = at('2026-10-30T16:00:00');
    const ids = await learn(me, 8, at('2026-10-20T16:00:00'));
    const due = [
      at('2026-10-25T00:00:00'), // was due: today
      new Date(+startOfDay(zone, '2026-10-31') - 1), // today
      startOfDay(zone, '2026-10-31'), // tomorrow
      startOfDay(zone, '2026-11-01'), // the day of 25 hours, its start and its end
      new Date(+startOfDay(zone, '2026-11-02') - 1),
      startOfDay(zone, '2026-11-02'),
      new Date(+startOfDay(zone, '2026-11-13') - 1), // the last day shown
      startOfDay(zone, '2026-11-13'), // after it
    ];
    for (const [i, d] of due.entries())
      await ctx.sql`update card_states set due = ${d} where card_id = ${ids[i]!}::uuid`;
    // One put aside and one that's new don't come up.
    const [aside] = await learn(me, 1, at('2026-10-20T16:00:00'));
    await ctx.sql`update card_states set suspended = true, due = ${now} where card_id = ${aside!}::uuid`;
    await createCard(me, { bookId: library.book, question: 'New', answer: 'A' });
    await ctx.sql`update cards set created_at = ${now} where question = 'New'`;
    const counts = (await studyStats(me, now)).forecast.map((f) => f.count);
    expect(counts).toEqual([2, 1, 2, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1]);
  });

  it('counts 30 days and shows 120, by the days there', async () => {
    const zone = 'Asia/Tokyo';
    await setTimeZone(me, zone, { now: at('2026-01-05T12:00:00') });
    const day = (n: number) => startOfDay(zone, addDays('2026-06-30', n));
    await learn(me, 1, day(-29));
    await learn(me, 1, new Date(+day(-29) - 1));
    await learn(me, 1, day(-119));
    await learn(me, 1, new Date(+day(-119) - 1));
    // As if they had been in review by then, and forgotten before those 30 days.
    await ctx.sql`update card_reviews set state_before = 2`;
    await ctx.sql`update card_reviews set rating = 1 where reviewed_at < ${day(-29)}`;
    const stats = await studyStats(me, at('2026-06-30T03:00:00'));
    expect(stats).toMatchObject({ reviews30d: 1, retentionSamples: 1, retention30d: 1 });
    expect(stats.studyDays).toEqual(['2026-03-03', '2026-05-31', '2026-06-01']);
  });

  it('is each person’s own on the same book', async () => {
    await setTimeZone(me, 'Pacific/Auckland', { now: at('2026-01-05T12:00:00') });
    await setTimeZone(other.ctx, 'America/Los_Angeles', { now: at('2026-01-05T12:00:00') });
    await learn(me, 2, at('2026-06-10T11:00:00'));
    await learn(other.ctx, 5, at('2026-06-10T11:00:00'));
    // Midnight in Auckland, 05:00 in Los Angeles.
    expect([await left('2026-06-10T12:00:00'), await today('2026-06-10T12:00:00')]).toEqual([
      20, 0,
    ]);
    expect(await left('2026-06-10T12:00:00', other.ctx)).toBe(15);
    expect(await today('2026-06-10T12:00:00', other.ctx)).toBe(5);
    // Midnight in Los Angeles.
    expect(await left('2026-06-11T07:00:00', other.ctx)).toBe(20);
  });

  it('counts what was done today in one deck for that deck', async () => {
    const now = at('2026-06-10T12:00:00');
    await learn(me, 2, now);
    expect((await reviewNext(me, library.book, now)).done.total).toBe(2);
    expect((await reviewNext(me, library.other, now)).done.total).toBe(0);
  });

  describe('when the zone changes', () => {
    const LA = 'America/Los_Angeles';
    const set = (zone: string, now: string) => setTimeZone(me, zone, { now: at(now) });

    it('goes on until the next midnight there: going east', async () => {
      await set(LA, '2026-06-01T12:00:00');
      await learn(me, 20, at('2026-06-10T14:00:00'));
      // 11:00 in Los Angeles is 03:00 the next day in Tokyo, whose midnight has passed.
      await set('Asia/Tokyo', '2026-06-10T18:00:00');
      expect([await left('2026-06-10T18:00:01'), await today('2026-06-10T18:00:01')]).toEqual([
        0, 20,
      ]);
      expect(await left('2026-06-11T14:59:59')).toBe(0);
      expect([await left('2026-06-11T15:00:00'), await today('2026-06-11T15:00:00')]).toEqual([
        20, 0,
      ]);
    });

    it('goes on until the next midnight there: going west', async () => {
      await set('Asia/Tokyo', '2026-06-01T12:00:00');
      // One day's cards, and then some of the next's, both on June 10 in Los Angeles.
      await learn(me, 20, at('2026-06-10T14:00:00'));
      await learn(me, 5, at('2026-06-10T15:30:00'));
      await set(LA, '2026-06-10T18:00:00');
      expect([await left('2026-06-10T18:00:01'), await today('2026-06-10T18:00:01')]).toEqual([
        15, 5,
      ]);
      expect(await left('2026-06-11T06:59:59')).toBe(15);
      expect(await left('2026-06-11T07:00:00')).toBe(20);
    });

    it('does not start again however often it changes', async () => {
      await set(LA, '2026-06-01T12:00:00');
      await learn(me, 20, at('2026-06-10T14:00:00'));
      for (const [i, zone] of [
        'Asia/Tokyo',
        LA,
        LA,
        'Pacific/Kiritimati',
        'Asia/Tokyo',
        LA,
      ].entries()) {
        await set(zone, `2026-06-10T18:0${i}:00`);
        expect(await left(`2026-06-10T18:0${i}:30`)).toBe(0);
      }
      // As if it had never changed.
      expect((await studyDay(me, at('2026-06-11T06:59:59'))).start).toEqual(
        at('2026-06-10T07:00:00'),
      );
      expect((await studyDay(me, at('2026-06-11T07:00:00'))).start).toEqual(
        at('2026-06-11T07:00:00'),
      );
    });

    it('counts on from the server’s day the first time', async () => {
      await learn(me, 4, at('2026-06-10T01:00:00'));
      await setTimeZone(me, LA, { first: true, now: at('2026-06-10T12:00:00') });
      expect(await left('2026-06-10T12:00:00')).toBe(16);
      expect(await left('2026-06-11T06:59:59')).toBe(16);
      expect(await left('2026-06-11T07:00:00')).toBe(20);
    });

    it('starts a day at once when it changes at that very midnight', async () => {
      await set(LA, '2026-06-01T12:00:00');
      await learn(me, 4, at('2026-06-10T14:00:00'));
      await set('Asia/Tokyo', '2026-06-10T15:00:00');
      expect(await left('2026-06-10T15:00:00')).toBe(20);
    });
  });

  it('gives back a new card undone after midnight to yesterday, not to today', async () => {
    await setTimeZone(me, 'Asia/Kolkata', { now: at('2026-01-05T12:00:00') });
    const [cardId] = await learn(me, 3, at('2026-06-10T18:29:00'));
    expect(await left('2026-06-10T18:29:30')).toBe(17);
    expect(await left('2026-06-10T18:31:00')).toBe(20);
    const [r] = await ctx.sql`select answer_id from card_reviews where card_id = ${cardId!}`;
    const card = await undoReview(me, { reviewId: r!.answer_id, cardId: cardId! });
    expect(card.state).toBe('new');
    expect(await left('2026-06-10T18:29:30')).toBe(18);
    expect([await left('2026-06-10T18:31:00'), await today('2026-06-10T18:31:00')]).toEqual([
      20, 0,
    ]);
    await reviewCard(me, card.id, 'good', 60_000, undefined, at('2026-06-10T18:32:00'));
    expect([await left('2026-06-10T18:33:00'), await today('2026-06-10T18:33:00')]).toEqual([
      19, 1,
    ]);
  });

  describe('in the settings', () => {
    it('comes from the first device, and then only changes when they change it', async () => {
      const before = await asOwner('GET', '/settings');
      expect(before).not.toHaveProperty('timeZone');
      const first = await asOwner('PATCH', '/settings', { deviceTimeZone: 'Asia/Tokyo' });
      expect(first).toEqual({ ...before, timeZone: 'Asia/Tokyo' });
      expect(await asOwner('PATCH', '/settings', { deviceTimeZone: 'Europe/Paris' })).toEqual(
        first,
      );
      expect(await asOwner('GET', '/settings')).toEqual(first);
      expect(await asOther('GET', '/settings')).not.toHaveProperty('timeZone');
      expect((await asOwner('PATCH', '/settings', { timeZone: 'europe/paris' })).timeZone).toBe(
        'Europe/Paris',
      );
      // Other settings leave it.
      expect((await asOwner('PATCH', '/settings', { newCardsPerDay: 10 })).timeZone).toBe(
        'Europe/Paris',
      );
    });

    it('is one of the two when two devices ask at once', async () => {
      // (Not Asia/Kolkata: Node knows it as Asia/Calcutta.)
      const zones = ['Asia/Tokyo', 'Europe/Paris', 'America/Lima', 'Australia/Sydney'];
      await Promise.all(zones.map((z) => asOwner('PATCH', '/settings', { deviceTimeZone: z })));
      const { timeZone } = await asOwner('GET', '/settings');
      expect(zones).toContain(timeZone);
      await Promise.all(zones.map((z) => asOwner('PATCH', '/settings', { deviceTimeZone: z })));
      expect((await asOwner('GET', '/settings')).timeZone).toBe(timeZone);
    });

    it('refuses what isn’t a time zone, and changes nothing', async () => {
      const before = await asOwner('PATCH', '/settings', { timeZone: 'Asia/Tokyo' });
      for (const wrong of ['Mars/Olympus', '+02:00', '', 'x'.repeat(65), 5])
        for (const key of ['timeZone', 'deviceTimeZone'])
          await expect(
            asOwner('PATCH', '/settings', { [key]: wrong, newCardsPerDay: 30 }),
          ).rejects.toThrow(/^400 /);
      expect(await asOwner('GET', '/settings')).toEqual(before);
    });

    it('is the server’s again when the server doesn’t know the zone', async () => {
      await setTimeZone(me, 'Asia/Tokyo', { now: at('2026-06-01T12:00:00') });
      await ctx.sql`update user_settings set value = jsonb_set(value, '{zone}', '"Mars/Olympus"') where key = 'timeZone'`;
      expect(await getSettings(me)).not.toHaveProperty('timeZone');
      expect(await studyDay(me, at('2026-06-10T18:00:00'))).toMatchObject({
        zone: 'UTC',
        today: '2026-06-10',
      });
    });

    it('is the server’s again when what is kept isn’t a setting at all', async () => {
      await setTimeZone(me, 'Asia/Tokyo', { now: at('2026-06-01T12:00:00') });
      for (const broken of ['null', '"Asia/Tokyo"', '{}', '{"zone": 5}', '[]']) {
        await ctx.sql`update user_settings set value = ${broken}::jsonb where key = 'timeZone'`;
        expect(await getSettings(me)).not.toHaveProperty('timeZone');
        expect((await studyDay(me, at('2026-06-10T18:00:00'))).zone).toBe('UTC');
        expect(await newAllowance(me, at('2026-06-10T18:00:00'))).toBe(20);
      }
    });

    it('is UTC when the server’s own TZ makes no sense', async () => {
      server('Mars/Olympus');
      expect((await studyStats(me, at('2026-06-10T18:00:00'))).forecast[0]!.date).toBe(
        '2026-06-10',
      );
    });

    it('is what agents go by', async () => {
      // A zone in which it's now between 01:00 and 02:00, and the server's day began earlier.
      const hour = new Date().getUTCHours();
      const ahead = hour >= 13 ? 25 - hour : 1 - hour;
      const zone = ahead === 0 ? 'UTC' : `Etc/GMT${ahead > 0 ? '-' : '+'}${Math.abs(ahead)}`;
      await setTimeZone(me, zone, { now: at('2026-01-05T12:00:00') });
      const midnight = +(await studyDay(me, new Date())).start;
      await learn(me, 20, new Date(midnight - 60_000));
      await createCard(me, { bookId: library.book, question: 'New', answer: 'A' });
      expect(await agentSays(owner, 'library_overview', {})).toContain('Flashcards due today: 1');
      await learn(me, 20, new Date(midnight));
      expect(await agentSays(owner, 'library_overview', {})).toContain('Flashcards due today: 0');
    });
  });
});
