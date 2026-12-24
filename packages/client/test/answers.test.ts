/** Answers to cards on their way: sent again after an error, changed, and taken back. */
import { API_LEVEL } from '@carrel/shared';
import { beforeEach, describe, expect, it } from 'vite-plus/test';
import {
  ApiError,
  createCardAnswers,
  createServerClock,
  newAnswerId,
  type UnsureAnswer,
} from '../src/index.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const lost = () => new ApiError(0, 'network_error', 'Your server didn’t answer.');

/** The device's time, and what the server's clock shows then. */
let now: number;
let level: number | undefined;
/** What the server got. */
let sent: any[];
/** What goes wrong next: before it arrives, or (`replyLost`) with the answer. */
let failing: (Error | undefined)[];
const replyLost = new ApiError(0, 'network_error', 'The connection was lost.');
/** The ids of the answers that count on the server, and of those that never will. */
let counts: string[];
let undone: string[];
/** What the device keeps. */
let stored: UnsureAnswer | null;
let ids: number;
let answers: ReturnType<typeof createCardAnswers>;
/** The app is opened, by this person. */
let open: (userId?: string) => void;
const AHEAD = 5 * 3_600_000;

beforeEach(() => {
  [now, level, sent, failing, ids] = [1_000_000, API_LEVEL, [], [], 0];
  [counts, undone, stored] = [[], [], null];
  const clock = createServerClock(
    () => now,
    () => now,
  );
  clock.heard(now + AHEAD);
  const reply = async (body: any, act: () => object) => {
    sent.push(body);
    const error = failing.shift();
    if (error && error !== replyLost) throw error;
    const made = act();
    if (error) throw error;
    return made as any;
  };
  const knows = () => level! >= 26;
  open = (userId = 'jo') => {
    answers = createCardAnswers({
      clock,
      newId: () => `id ${++ids}`,
      userId,
      store: {
        get: async () => stored,
        set: async (it) => void (stored = it && JSON.parse(JSON.stringify(it))),
      },
      client: {
        serverLevel: () => level,
        reviewNext: () =>
          reply('next', () => ({ item: null, remaining: 0, counted: counts.length })),
        review: (cardId, body) =>
          reply({ cardId, ...body }, () => {
            const id = body.id!;
            // (An older server counts each time, and goes by no id.)
            if (!knows()) counts.push('unnamed');
            else if (!undone.includes(id) && !counts.includes(id)) counts.push(id);
            const review = { id, answeredAt: body.answeredAt!, undone: undone.includes(id) };
            return { next: null, remaining: 0, ...(knows() ? { review } : {}) };
          }),
        undoReview: (body) =>
          reply({ undo: body.reviewId, cardId: body.cardId }, () => {
            if (knows() && body.reviewId) {
              undone.push(body.reviewId);
              counts = counts.filter((id) => id !== body.reviewId);
            } else counts.splice(knows() ? counts.lastIndexOf('unnamed') : -1, 1);
            return { card: { id: body.cardId } };
          }),
      },
    });
  };
  open();
});
const at = (ms: number) => new Date(ms + AHEAD).toISOString();

describe('an answer', () => {
  it('goes with an id and the server’s time', async () => {
    await answers.answer('a', 'good', 900.4, 'deck');
    await answers.answer('a', 'good', 30 * 3_600_000);
    expect(sent).toEqual([
      {
        cardId: 'a',
        rating: 'good',
        durationMs: 900,
        id: 'id 1',
        answeredAt: at(now),
        deckId: 'deck',
      },
      // (The same card and rating once more is another answer.)
      { cardId: 'a', rating: 'good', durationMs: 24 * 3_600_000, id: 'id 2', answeredAt: at(now) },
    ]);
  });

  it('is the same one when it’s sent again after an error', async () => {
    failing = [lost(), new ApiError(502, 'http_502', 'Bad gateway')];
    const given = now;
    await expect(answers.answer('a', 'good', 900)).rejects.toThrow('didn’t answer');
    now += 60_000;
    await expect(answers.answer('a', 'good', 60_900)).rejects.toThrow('Bad gateway');
    now += 60_000;
    await answers.answer('a', 'good', 120_900);
    expect(sent).toEqual(
      Array(3).fill({
        cardId: 'a',
        rating: 'good',
        durationMs: 900,
        id: 'id 1',
        answeredAt: at(given),
      }),
    );
    await answers.undo();
    expect(sent.at(-1)).toEqual({ undo: 'id 1', cardId: 'a' });
    expect(await answers.undo()).toBeUndefined();
  });

  it('that they change after an error replaces the one that may have arrived', async () => {
    failing = [lost(), lost()];
    await expect(answers.answer('a', 'good', 900)).rejects.toThrow();
    // (Taking that back fails too at first: then nothing else is sent.)
    await expect(answers.answer('a', 'again', 900)).rejects.toThrow();
    await answers.answer('a', 'again', 900);
    expect(sent.map((s) => s.undo ?? [s.id, s.rating])).toEqual([
      ['id 1', 'good'],
      'id 1',
      'id 1',
      ['id 2', 'again'],
    ]);
  });

  it('isn’t taken back on a server that would take back another', async () => {
    level = 25;
    failing = [lost()];
    await expect(answers.answer('a', 'good', 900)).rejects.toThrow();
    await answers.answer('a', 'again', 900);
    expect(sent.map((s) => s.id)).toEqual(['id 1', 'id 2']);
  });

  it('is not the one to another card, which waits until it is sure', async () => {
    failing = [lost(), lost()];
    await expect(answers.answer('a', 'good', 900)).rejects.toThrow();
    await expect(answers.answer('b', 'good', 900)).rejects.toThrow();
    await answers.answer('b', 'good', 900);
    expect(sent.map((s) => [s.cardId, s.id])).toEqual([
      ['a', 'id 1'],
      ['a', 'id 1'],
      ['a', 'id 1'],
      ['b', 'id 2'],
    ]);
  });

  it('counts when they go back to it, though it was being taken back', async () => {
    failing = [replyLost, replyLost, lost()];
    await expect(answers.answer('a', 'good', 900)).rejects.toThrow();
    // It is taken back, but nobody hears of it.
    await expect(answers.answer('a', 'again', 900)).rejects.toThrow();
    expect([counts, undone]).toEqual([[], ['id 1']]);
    // Nothing else is sent before that is sure.
    await expect(answers.answer('a', 'good', 900)).rejects.toThrow();
    expect(sent.at(-1).undo).toBe('id 1');
    await answers.answer('a', 'good', 900);
    expect(counts).toEqual(['id 2']);
    await answers.undo();
    expect(counts).toEqual([]);
  });

  it('counts when another tab has taken it back meanwhile', async () => {
    failing = [lost()];
    await expect(answers.answer('a', 'good', 900)).rejects.toThrow();
    undone = ['id 1'];
    await answers.answer('a', 'good', 900);
    expect(counts).toEqual(['id 2']);
  });

  it('that Carrel refuses isn’t sent again, but one that something in between refused is', async () => {
    failing = [
      new ApiError(404, 'http_404', 'Not Found'),
      new ApiError(404, 'not_found', 'Card not found.'),
    ];
    await expect(answers.answer('a', 'good', 900)).rejects.toThrow('Not Found');
    expect(stored).toMatchObject({ reviewId: 'id 1' });
    await expect(answers.answer('a', 'good', 900)).rejects.toThrow('Card not found.');
    expect(sent.map((s) => s.id)).toEqual(['id 1', 'id 1']);
    expect(stored).toBeNull();
  });
});

describe('after the app was closed', () => {
  it('an answer whose reply got lost counts once, at the time it was given', async () => {
    failing = [replyLost];
    const given = now;
    await expect(answers.answer('a', 'good', 900, 'deck')).rejects.toThrow();
    now += 3_600_000;
    open();
    await answers.next('deck');
    // (The queue once more, now that it is sure.)
    expect(sent.slice(1)).toEqual([
      'next',
      { cardId: 'a', rating: 'good', durationMs: 900, id: 'id 1', answeredAt: at(given) },
      'next',
    ]);
    expect([counts, stored]).toEqual([['id 1'], null]);
    // It isn't of this round, and the next answer is another one.
    expect(await answers.undo()).toBeUndefined();
    await answers.answer('a', 'good', 900);
    await answers.next();
    expect(counts).toEqual(['id 1', 'id 2']);
    expect(sent.at(-1)).toBe('next');
    expect(sent.at(-2)).toMatchObject({ id: 'id 2' });
  });

  it('one that never arrived does so now, and no card is shown before', async () => {
    failing = [lost(), undefined, lost()];
    await expect(answers.answer('a', 'good', 900)).rejects.toThrow();
    open();
    await expect(answers.next()).rejects.toThrow('didn’t answer');
    expect([counts, stored?.reviewId]).toEqual([[], 'id 1']);
    await answers.next();
    expect([counts, stored]).toEqual([['id 1'], null]);
  });

  it('is made sure of once when two ask for a card, and neither gets the answered one', async () => {
    failing = [lost()];
    await expect(answers.answer('a', 'good', 900)).rejects.toThrow();
    open();
    const [one, two] = await Promise.all([answers.next(), answers.next()]);
    expect([one, two].map((r: any) => r.counted)).toEqual([1, 1]);
    expect(sent.filter((s) => s.id)).toHaveLength(2);
    expect(counts).toEqual(['id 1']);
  });

  it('one they were taking back stays taken back', async () => {
    failing = [replyLost, lost()];
    await expect(answers.answer('a', 'good', 900)).rejects.toThrow();
    await expect(answers.answer('a', 'again', 900)).rejects.toThrow();
    expect(counts).toEqual(['id 1']);
    open();
    await answers.next();
    expect([counts, undone, stored]).toEqual([[], ['id 1'], null]);
  });

  it('one that was taken back in another tab isn’t given again', async () => {
    failing = [lost()];
    await expect(answers.answer('a', 'good', 900)).rejects.toThrow();
    undone = ['id 1'];
    open();
    await answers.next();
    expect([counts, stored]).toEqual([[], null]);
  });

  it('one whose card is gone is forgotten', async () => {
    failing = [lost(), undefined, new ApiError(404, 'not_found', 'Card not found.')];
    await expect(answers.answer('a', 'good', 900)).rejects.toThrow();
    open();
    await answers.next();
    expect(stored).toBeNull();
  });

  it('one of someone else is never sent as theirs', async () => {
    failing = [lost()];
    await expect(answers.answer('a', 'good', 900)).rejects.toThrow();
    open('sam');
    await answers.next();
    expect(sent.slice(1)).toEqual(['next']);
    open('jo');
    await answers.next();
    expect(counts).toEqual(['id 1']);
  });

  it('isn’t sent once more to a server that would count it twice', async () => {
    level = 25;
    failing = [replyLost];
    await expect(answers.answer('a', 'good', 900)).rejects.toThrow();
    open();
    await answers.next();
    expect([counts, stored]).toEqual([['unnamed'], null]);
  });
});

describe('undo', () => {
  it('takes back this round’s answers, the last one first', async () => {
    await answers.answer('a', 'good', 900);
    await answers.answer('b', 'good', 900);
    expect(await answers.undo()).toEqual({ id: 'b' });
    expect(await answers.undo()).toEqual({ id: 'a' });
    expect(await answers.undo()).toBeUndefined();
    expect(sent.slice(2).map((s) => s.undo)).toEqual(['id 2', 'id 1']);
  });

  it('is about the same answer after an error, and about the one before if its card is gone', async () => {
    await answers.answer('a', 'good', 900);
    await answers.answer('b', 'good', 900);
    failing = [lost(), new ApiError(404, 'not_found', 'Card not found.')];
    await expect(answers.undo()).rejects.toThrow('didn’t answer');
    await expect(answers.undo()).rejects.toThrow('Card not found.');
    expect(await answers.undo()).toEqual({ id: 'a' });
    expect(sent.slice(2).map((s) => s.undo)).toEqual(['id 2', 'id 2', 'id 1']);
  });

  it('and answers wait for each other', async () => {
    const all = [
      answers.answer('a', 'good', 900),
      answers.answer('b', 'good', 900),
      answers.undo(),
      answers.undo(),
      answers.undo(),
      answers.answer('c', 'good', 900),
    ];
    expect((await Promise.all(all.slice(2, 5))).map((c: any) => c?.id)).toEqual([
      'b',
      'a',
      undefined,
    ]);
    await Promise.all(all);
    expect([counts, undone, stored]).toEqual([['id 3'], ['id 2', 'id 1'], null]);
    // One that fails doesn't hold up the next.
    failing = [lost()];
    const [failed, next] = await Promise.allSettled([
      answers.answer('d', 'good', 900),
      answers.answer('d', 'good', 900),
    ]);
    expect([failed!.status, next!.status]).toEqual(['rejected', 'fulfilled']);
    expect(counts).toEqual(['id 3', 'id 4']);
  });

  it('goes only by an id that the server has confirmed', async () => {
    // A server from before ids got the first answer, and was updated then.
    level = 25;
    await answers.answer('a', 'good', 900);
    level = API_LEVEL;
    await answers.answer('b', 'good', 900);
    expect(counts).toEqual(['unnamed', 'id 2']);
    await answers.undo();
    expect(counts).toEqual(['unnamed']);
    await answers.undo();
    expect(counts).toEqual([]);
    expect(sent.at(-1)).toEqual({ undo: undefined, cardId: undefined });
  });

  it('also takes back one that may have arrived, and goes on when its card is gone', async () => {
    await answers.answer('a', 'good', 900);
    failing = [lost(), new ApiError(404, 'not_found', 'Card not found.')];
    await expect(answers.answer('b', 'good', 900)).rejects.toThrow();
    expect(await answers.undo()).toEqual({ id: 'a' });
    expect(sent.slice(2).map((s) => s.undo)).toEqual(['id 2', 'id 1']);
  });
});

it('makes ids that look like any other, without https', () => {
  const made = Array.from({ length: 200 }, newAnswerId);
  for (const id of made) expect(id).toMatch(UUID);
  expect(new Set(made).size).toBe(200);
});
