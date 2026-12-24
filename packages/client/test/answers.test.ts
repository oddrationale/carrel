/** Answers to cards on their way: sent again after an error, changed, and taken back. */
import { API_LEVEL } from '@carrel/shared';
import { beforeEach, describe, expect, it } from 'vite-plus/test';
import { ApiError, createCardAnswers, createServerClock, newAnswerId } from '../src/index.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const lost = () => new ApiError(0, 'network_error', 'Your server didn’t answer.');

/** The device's time, and what the server's clock shows then. */
let now: number;
let level: number | undefined;
/** What the server got. */
let sent: any[];
/** What goes wrong next: before it arrives, or with the answer. */
let failing: Error[];
let ids: number;
let answers: ReturnType<typeof createCardAnswers>;
const AHEAD = 5 * 3_600_000;

beforeEach(() => {
  [now, level, sent, failing, ids] = [1_000_000, API_LEVEL, [], [], 0];
  const clock = createServerClock(
    () => now,
    () => now,
  );
  clock.heard(now + AHEAD);
  const reply = async (body: any) => {
    sent.push(body);
    const error = failing.shift();
    if (error) throw error;
    return { next: null, remaining: 0, card: { id: body.cardId } } as any;
  };
  answers = createCardAnswers({
    clock,
    newId: () => `id ${++ids}`,
    client: {
      serverLevel: () => level,
      review: (cardId, body) => reply({ cardId, ...body }),
      undoReview: (body) => reply({ undo: body.reviewId, cardId: body.cardId }),
    },
  });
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

  it('is not the one to another card', async () => {
    failing = [lost()];
    await expect(answers.answer('a', 'good', 900)).rejects.toThrow();
    await answers.answer('b', 'good', 900);
    expect(sent.map((s) => [s.cardId, s.id])).toEqual([
      ['a', 'id 1'],
      ['b', 'id 2'],
    ]);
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
