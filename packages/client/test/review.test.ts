/** One round of reviewing, as both apps show it. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import {
  ApiError,
  createReview,
  createServerClock,
  reviewWords,
  undeleteCard,
  type Rating,
  type UnsureAnswer,
} from '../src/index.js';

const HOUR = 3_600_000;
const lost = () => new ApiError(0, 'network_error', 'Can’t reach the server.');
/** The cards that are due, and the answers that count, by their id. */
let due: string[];
let given: Map<string, { cardId: string; rating: Rating; durationMs: number }>;
/** What goes wrong next. */
let failing: Error[];
/** An answer waits for this. */
let hold: Promise<void> | undefined;
let stored: UnsureAnswer | null;
let said: string[];
let left: number;
let review: ReturnType<typeof createReview>;

const item = (id: string) =>
  ({ card: { id, bookId: 'book', question: `${id}?` }, bookTitle: 'A Voyage' }) as any;
const open = () => {
  let ids = 0;
  const clock = createServerClock(Date.now, Date.now);
  clock.heard(Date.now());
  const waiting = () => due.filter((id) => ![...given.values()].some((g) => g.cardId === id));
  const check = () => {
    const error = failing.shift();
    if (error) throw error;
  };
  review = createReview({
    clock,
    newId: () => `id ${++ids}`,
    userId: 'jo',
    store: { get: () => stored, set: (it) => void (stored = it) },
    say: (message) => said.push(message),
    onLeft: () => {
      left++;
    },
    client: {
      reviewNext: async () => {
        check();
        const [first] = waiting();
        const again = [...given.values()].filter((g) => g.rating === 'again').length;
        return {
          item: first ? item(first) : null,
          remaining: waiting().length,
          done: { total: given.size, firstTry: given.size - again, again },
        };
      },
      review: async (cardId, body) => {
        await hold;
        check();
        given.set(body.id!, { cardId, rating: body.rating, durationMs: body.durationMs });
        const [first] = waiting();
        return { next: first ? item(first) : null, remaining: waiting().length } as any;
      },
      undoReview: async ({ reviewId, cardId }) => {
        check();
        given.delete(reviewId);
        return { card: { id: cardId } } as any;
      },
    },
  });
  return review.load();
};
/** What is on screen. */
const shown = () => [reviewWords(review.now).title, review.now.item?.card.id];

beforeEach(() => {
  vi.useFakeTimers();
  [due, given, failing, stored, said, left] = [['a', 'b', 'c'], new Map(), [], null, [], 0];
  hold = undefined;
});
afterEach(() => void vi.useRealTimers());

describe('a round of reviewing', () => {
  it('shows one card after the other, and how it went', async () => {
    await open();
    expect(shown()).toEqual(['Review · 1 of 3', 'a']);
    review.reveal();
    expect(review.now.revealed).toBe(true);
    await review.grade('good');
    expect(shown()).toEqual(['Review · 2 of 3', 'b']);
    expect(review.now.revealed).toBe(false);
    await review.grade('again');
    await review.grade('good');
    expect(review.now).toMatchObject({ phase: 'done', book: { id: 'book', title: 'A Voyage' } });
    expect(reviewWords(review.now)).toEqual({
      title: 'Review',
      progress: 1,
      done: 'Review complete',
      remembered: 'You remembered 2 of 3 on the first try.',
      again: '1 card to try again in 10 minutes.',
    });
  });

  it('says so when no card is due', async () => {
    due = [];
    await open();
    expect(reviewWords(review.now)).toMatchObject({
      done: 'No cards due',
      remembered: '',
      again: '',
    });
  });

  it('counts at most an hour for a card that was left open', async () => {
    await open();
    vi.advanceTimersByTime(7_000);
    await review.grade('good');
    vi.advanceTimersByTime(9 * HOUR);
    await review.grade('good');
    expect([...given.values()].map((g) => g.durationMs)).toEqual([7_000, HOUR]);
  });

  it('takes one grade at a time', async () => {
    await open();
    await Promise.all([review.grade('good'), review.grade('good'), review.undo()]);
    expect([...given.values()].map((g) => g.cardId)).toEqual(['a']);
    expect(review.now).toMatchObject({ busy: false, reviewed: 1 });
  });

  it('shows no card to answer when the next one can’t be loaded', async () => {
    due = ['a'];
    await open();
    failing = [undefined!, lost()];
    await review.grade('good');
    expect(review.now).toMatchObject({
      phase: 'error',
      item: null,
      problem: 'Can’t reach the server.',
    });
    await review.grade('good');
    await review.retry();
    expect([review.now.phase, given.size]).toEqual(['done', 1]);
  });

  it('shows a changed card, and the next one when it was suspended', async () => {
    await open();
    review.edited({ ...review.now.item!.card, question: 'New?' });
    expect(review.now.item!.card.question).toBe('New?');
    due = ['b', 'c'];
    review.edited({ ...review.now.item!.card, suspended: true });
    await vi.waitFor(() => expect(shown()).toEqual(['Review · 1 of 2', 'b']));
  });

  it('has the decks looked at again once, when the last answer has arrived', async () => {
    await open();
    await review.grade('good');
    let arrive!: () => void;
    hold = new Promise((resolve) => (arrive = resolve));
    void review.grade('good');
    review.leave();
    await vi.advanceTimersByTimeAsync(100);
    expect([given.size, left]).toEqual([1, 0]);
    arrive();
    await vi.advanceTimersByTimeAsync(0);
    expect([given.size, left]).toEqual([2, 1]);
  });
});

describe('Undo', () => {
  it('takes back one answer after the other, also from the end', async () => {
    await open();
    for (const rating of ['good', 'hard', 'good'] as const) await review.grade(rating);
    expect(review.now.phase).toBe('done');
    const seen = [];
    for (let i = 0; i < 4; i++) {
      await review.undo();
      seen.push(shown());
    }
    expect(seen).toEqual([
      ['Review · 3 of 3', 'c'],
      ['Review · 2 of 3', 'b'],
      ['Review · 1 of 3', 'a'],
      // (Nothing is left to take back.)
      ['Review · 1 of 3', 'a'],
    ]);
    expect([given.size, said]).toEqual([0, []]);
  });

  it('takes back the one before an answer that couldn’t be sent, which then never counts', async () => {
    await open();
    await review.grade('good');
    failing = [lost()];
    await review.grade('good');
    expect([said, shown()]).toEqual([['Can’t reach the server.'], ['Review · 2 of 3', 'b']]);
    // Without a connection nothing changes.
    failing = [lost()];
    await review.undo();
    expect([said.length, shown(), given.size]).toEqual([2, ['Review · 2 of 3', 'b'], 1]);
    await review.undo();
    expect([shown(), given.size, stored]).toEqual([['Review · 1 of 3', 'a'], 0, null]);
  });

  it('goes on to the answer before when a card is gone', async () => {
    await open();
    await review.grade('good');
    await review.grade('good');
    failing = [new ApiError(404, 'not_found', 'Card not found.')];
    await review.undo();
    expect([said, review.now.reviewed]).toEqual([['Card not found.'], 1]);
    await review.undo();
    expect(review.now.reviewed).toBe(0);
  });
});

describe('Undo for a deleted card', () => {
  const card = { ...item('a').card, answer: 'A', suspended: true };
  const server = (restoring?: Error) => {
    const asked: unknown[] = [];
    const client = {
      restoreCard: async (id: string) => {
        asked.push(['restore', id]);
        if (restoring) throw restoring;
        return card;
      },
      createCard: async (body: object) => (asked.push(['create', body]), { ...card, id: 'new' }),
      updateCard: async (id: string, body: object) => (asked.push([id, body]), card),
    };
    return { asked, undelete: () => undeleteCard(client, card) };
  };

  it('brings back the same one', async () => {
    const { asked, undelete } = server();
    await undelete();
    expect(asked).toEqual([['restore', 'a']]);
  });

  it('makes a new one on a server that can’t', async () => {
    const { asked, undelete } = server(new ApiError(404, 'server_too_old', 'Update your server.'));
    await undelete();
    expect(asked).toEqual([
      ['restore', 'a'],
      ['create', { bookId: 'book', question: 'a?', answer: 'A', source: undefined }],
      ['new', { suspended: true }],
    ]);
  });

  it('makes no second one when nobody knows whether it is back', async () => {
    const { asked, undelete } = server(lost());
    await expect(undelete()).rejects.toThrow('Can’t reach the server.');
    expect(asked).toHaveLength(1);
  });
});
