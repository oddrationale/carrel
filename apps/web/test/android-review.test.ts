import {
  ApiError,
  createClient,
  createReview,
  type Card,
  type Rating,
  type ReviewNow,
  type StudyCards,
  type UnsureAnswer,
} from '@carrel/client';
import { newSchedule, schedule, STATE_NAMES } from '@carrel/shared/schedule';
import { afterEach, beforeEach, expect, it, vi } from 'vite-plus/test';
import { openPhone, type Phone } from '../../mobile/src/offline/phone';
import { folderDisk, type FolderDisk, type Trouble } from './folder-disk';
import { noBookmarksOrCards, offline } from './phone-server';

// Reviewing on Android: the answers are kept on the phone, and sent when that can be done. (That the phone says the
// same as the real server after any reviews is in apps/server/test/phone-study.test.ts.)

const MINUTE = 60_000;
const MADE = '2026-12-01T00:00:00.000Z';
interface Answer {
  cardId: string;
  rating: Rating;
  at: string;
}

let disk: FolderDisk;
let phone: Phone;
/** What the server has. */
let cards: string[];
let answers: Map<string, Answer>;
let undone: Set<string>;
/** What reached it, in order. */
let asked: string[];
let trouble: 'offline' | 'reply' | 'old' | 'conflict' | null;
/** Called while it answers. */
let meanwhile: ((what: string) => unknown) | null;
let left: UnsureAnswer | null;
let said: string[];
/** How far the server's clock is ahead of the phone's. */
let ahead: number;
let ids: number;

/** Where the app keeps an answer until it is sure of it. */
const unsure = {
  get: async () => left,
  set: async (answer: UnsureAnswer | null) => void (left = answer),
};

const cardOf = (id: string) => {
  let now = newSchedule(new Date(MADE));
  const given = [...answers].filter(([key, a]) => a.cardId === id && !undone.has(key));
  for (const [, a] of given.sort(([, a], [, b]) => (a.at < b.at ? -1 : 1)))
    now = schedule(now, a.rating, new Date(a.at));
  const { state, due, lastReview, ...memory } = now;
  return {
    id,
    deckId: 'deck',
    bookId: 'moby',
    question: id,
    answer: 'A whale',
    suspended: false,
    createdAt: MADE,
    updatedAt: MADE,
    state: STATE_NAMES[state]!,
    due: due.toISOString(),
    ...(lastReview ? { lastReview: lastReview.toISOString() } : {}),
    memory,
  };
};
const everything = (): StudyCards => ({
  zone: 'UTC',
  dayStart: '2026-12-26T00:00:00.000Z',
  newCardsPerDay: 20,
  today: [...answers].flatMap(([key, a]) => (undone.has(key) ? [] : [{ ...a, first: true }])),
  decks: [{ id: 'deck', bookId: 'moby', bookTitle: 'Moby Dick' }],
  cards: cards.map(cardOf),
});
const reached = async (what: string) => {
  if (trouble === 'offline') throw offline();
  asked.push(what);
  phone.clock.heard(Date.now() + ahead);
};
const reply = async (what: string) => {
  await meanwhile?.(what);
  if (trouble === 'reply') throw offline();
};
const gone = () => new ApiError(404, 'not_found', 'Card not found.');
const client = {
  ...createClient({ baseUrl: 'http://carrel.test', getToken: () => null }),
  ...noBookmarksOrCards,
  libraryCatalog: () => Promise.reject(offline()),
  async studyCards(tag?: string) {
    await reached('cards');
    const body = everything();
    const now = JSON.stringify(body);
    await reply('cards');
    if (trouble === 'old') throw new ApiError(404, 'server_too_old', 'Update your server.');
    return tag === now ? null : { tag: now, body };
  },
  async review(cardId: string, { id, rating, answeredAt }: { [key: string]: unknown }) {
    await reached(`${cardId} ${String(rating)}`);
    if (!cards.includes(cardId)) throw gone();
    if (trouble === 'conflict') throw new ApiError(409, 'other_answer', 'Nothing was changed.');
    const answer = { cardId, rating, at: answeredAt } as Answer;
    if (!answers.has(id as string)) answers.set(id as string, answer);
    await reply('answer');
    return {} as never;
  },
  async undoReview({ reviewId, cardId }: { reviewId: string; cardId: string }) {
    await reached(`undo ${cardId}`);
    if (!cards.includes(cardId)) throw gone();
    undone.add(reviewId);
    await reply('undo');
    return {} as never;
  },
  reviewNext: () => Promise.reject(new Error('asked the server')),
};

function start(userId = 'ishmael') {
  phone = openPhone({ disk, userId, unsure });
}
const connect = () => phone.connect({ client, url: 'http://carrel.test', remote: {} as never });
const sync = () => phone.study.sync();
/** The app is ended, and starts again. */
const restart = () => {
  phone.close();
  start();
};
/** The screen with a review. */
async function open(userId = 'ishmael') {
  const round = phone.study.begin();
  const review = createReview({
    client: phone.study.over(client),
    clock: phone.clock,
    newId: () => `id-${++ids}`,
    userId,
    store: unsure,
    say: (message) => said.push(message),
    onLeft: () => round.end(),
  });
  await round.ready;
  await review.load();
  return review;
}
type Review = Awaited<ReturnType<typeof open>>;
const close = async (review: Review) => {
  review.leave();
  await vi.advanceTimersByTimeAsync(0);
};
const asks = ({ now }: { now: ReviewNow }) => now.item?.card.question ?? now.phase;
/** What counts on the server: which card, and how it was answered. */
const there = () =>
  [...answers].flatMap(([key, a]) => (undone.has(key) ? [] : [`${a.cardId} ${a.rating}`]));
/** The cards that the phone says were answered. */
const here = async () => {
  const { cards: all } = await phone.study.over(client).deck('deck');
  return all.flatMap((c) => (c.lastReview ? [c.id] : [])).sort();
};
const sentSince = (n: number) => asked.slice(n).filter((what) => what !== 'cards');

beforeEach(async () => {
  vi.useFakeTimers({ now: Date.parse('2026-12-26T10:00:00Z') });
  disk = folderDisk();
  cards = ['a', 'b', 'c'];
  answers = new Map();
  undone = new Set();
  asked = [];
  trouble = null;
  meanwhile = null;
  left = null;
  said = [];
  ids = 0;
  ahead = 0;
  start();
  connect();
  await sync();
  asked = [];
});
afterEach(() => {
  phone.close();
  vi.useRealTimers();
  disk.end();
});

it('keeps answers and Undo without a connection, also over a restart, and sends each once', async () => {
  trouble = 'offline';
  const review = await open();
  for (const rating of ['good', 'again', 'easy'] as const) await review.grade(rating);
  expect([asks(review), review.now.done]).toEqual(['done', { total: 3, firstTry: 2, again: 1 }]);
  await review.undo();
  expect([asks(review), review.now.reviewed]).toEqual(['c', 2]);
  restart();
  expect([await here(), phone.study.unsent, said]).toEqual([['a', 'b'], 3, []]);
  expect(await phone.study.over(client).studySummary()).toMatchObject({ due: 1 });
  trouble = null;
  connect();
  await sync();
  expect(asked).toEqual(['cards', 'a good', 'b again', 'undo c', 'cards']);
  expect([there(), phone.study.unsent, await here()]).toEqual([
    ['a good', 'b again'],
    0,
    ['a', 'b'],
  ]);
  await sync();
  restart();
  connect();
  await sync();
  expect([sentSince(5), await here()]).toEqual([[], ['a', 'b']]);
  // Ten minutes after "Again".
  vi.advanceTimersByTime(11 * MINUTE);
  expect(asks(await open())).toBe('b');
});

it('counts an answer once when its reply was lost', async () => {
  trouble = 'reply';
  const review = await open();
  await review.grade('good');
  await sync();
  expect([there(), phone.study.unsent]).toEqual([['a good'], 1]);
  trouble = null;
  await close(review);
  await sync();
  expect(asked.filter((what) => what === 'a good').length).toBeGreaterThan(1);
  expect([there(), phone.study.unsent, await here()]).toEqual([['a good'], 0, ['a']]);
});

it('takes back an answer that is on its way, and the copy never has it', async () => {
  const review = await open();
  let arrive = () => {};
  meanwhile = () => new Promise<void>((done) => (arrive = done));
  await review.grade('good');
  await vi.waitFor(() => expect(asked).toEqual(['cards', 'a good']));
  // They take it back and leave at once.
  await review.undo();
  await close(review);
  meanwhile = null;
  arrive();
  await sync();
  expect(asked.filter((what) => what !== 'cards')).toEqual(['a good', 'undo a']);
  expect(asked.indexOf('undo a')).toBeLessThan(asked.lastIndexOf('cards'));
  expect([there(), phone.study.unsent, await here()]).toEqual([[], 0, []]);
});

it('gets no copy during a review, but right after it', async () => {
  const review = await open();
  asked = [];
  cards = ['b', 'c', 'd'];
  await review.grade('good');
  await sync();
  await review.undo();
  expect([asks(review), asked]).toEqual(['a', ['a good', 'undo a']]);
  await close(review);
  await vi.waitFor(() =>
    expect(phone.study.over(client).deck('deck')).resolves.toMatchObject({
      cards: [{ id: 'b' }, { id: 'c' }, { id: 'd' }],
    }),
  );
});

it('goes on when the server refuses an answer', async () => {
  trouble = 'offline';
  const review = await open();
  for (const rating of ['good', 'good', 'good'] as const) await review.grade(rating);
  await review.undo();
  await close(review);
  // Deleted on another device: of the one the answer is refused, of the other its Undo.
  cards = ['b'];
  trouble = null;
  await sync();
  expect(asked).toEqual(['a good', 'b good', 'undo c', 'cards']);
  expect([there(), phone.study.unsent, await here()]).toEqual([['b good'], 0, ['b']]);
  // Nothing changed on the server. So it doesn't count here either.
  vi.advanceTimersByTime(60 * 24 * 60 * MINUTE);
  const other = await open();
  trouble = 'conflict';
  await other.grade('good');
  const [before] = (await phone.study.over(client).deck('deck')).cards;
  await close(other);
  await sync();
  const [after] = (await phone.study.over(client).deck('deck')).cards;
  expect([after!.lastReview === before!.lastReview, phone.study.unsent]).toEqual([false, 0]);
});

it('waits two seconds at most for news, and not at all without a connection', async () => {
  cards = ['b'];
  expect(asks(await open())).toBe('b');
  restart();
  connect();
  let answer = () => {};
  meanwhile = () => new Promise<void>((done) => (answer = done));
  cards = ['c'];
  const ready = vi.fn();
  const opened = open().then((review) => (ready(), review));
  await vi.advanceTimersByTimeAsync(1_900);
  expect(ready).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(200);
  expect(ready).toHaveBeenCalledOnce();
  // It is too late then: no card changes under their hands.
  answer();
  await vi.advanceTimersByTimeAsync(0);
  const review = await opened;
  await review.load();
  expect(asks(review)).toBe('b');
  await close(review);
  restart();
  trouble = 'offline';
  connect();
  phone.catalog.refreshNow();
  await vi.waitFor(() => expect(phone.catalog.reachable).toBe(false));
  // (Nor when the first request would take for ever.)
  [trouble, meanwhile] = [null, () => new Promise(() => {})];
  const at = Date.now();
  await open();
  expect(Date.now()).toBe(at);
});

it('follows a card that they change, delete or bring back during a review', async () => {
  const review = await open();
  const card = review.now.item!.card;
  const changed: Card = { ...card, question: 'A better one?' };
  phone.study.edited('a', changed);
  review.edited(changed);
  expect(asks(review)).toBe('A better one?');
  await review.load();
  expect(asks(review)).toBe('A better one?');
  phone.study.edited('a', null);
  review.edited(null);
  await vi.waitFor(() => expect(asks(review)).toBe('b'));
  phone.study.edited('a', undefined);
  await review.load();
  expect(asks(review)).toBe('a');
  phone.study.edited('a', { ...card, suspended: true });
  await review.load();
  expect(asks(review)).toBe('b');
  // The next copy knows.
  await close(review);
  cards = ['a', 'c'];
  await sync();
  expect(asks(await open())).toBe('a');
});

it('says when the phone is full, and leaves the card for when there is room', async () => {
  trouble = 'offline';
  const review = await open();
  await review.grade('good');
  disk.full = true;
  await review.grade('good');
  expect([asks(review), said, phone.study.unsent]).toEqual([
    'b',
    ['Can’t save on this phone. Free up some space.'],
    1,
  ]);
  await review.undo();
  expect([review.now.reviewed, said.length]).toEqual([1, 2]);
  disk.heal();
  await review.grade('easy');
  trouble = null;
  await close(review);
  await sync();
  expect([there(), phone.study.unsent]).toEqual([['a good', 'b easy'], 0]);
});

it('counts an answer once when the phone is too full for the copy that has it', async () => {
  const review = await open();
  await review.grade('hard');
  await sync();
  meanwhile = () => (disk.full = true);
  await close(review);
  await sync();
  const next = async () => (await phone.study.over(client).reviewNext()).item;
  vi.advanceTimersByTime(60 * 24 * 60 * MINUTE);
  const shown = await next();
  expect(shown).toMatchObject({ card: { id: 'a', lastReview: '2026-12-26T10:00:00.000Z' } });
  disk.heal();
  restart();
  expect(await next()).toEqual(shown);
  meanwhile = null;
  connect();
  await sync();
  expect(await next()).toEqual(shown);
});

it('still sends what waits when the server went back to an older version', async () => {
  trouble = 'offline';
  const review = await open();
  await review.grade('good');
  await close(review);
  trouble = 'old';
  await sync();
  expect([there(), phone.study.unsent]).toEqual([['a good'], 0]);
  await expect(phone.study.over(client).reviewNext()).rejects.toThrow('asked the server');
});

it('takes over the answer that an older app left, for whoever gave it', async () => {
  const given = phone.clock.now();
  phone.close();
  left = { userId: 'ishmael', reviewId: 'old', cardId: 'b', rating: 'hard', durationMs: 1, given };
  start('ahab');
  await vi.advanceTimersByTimeAsync(0);
  expect([phone.study.unsent, left.reviewId]).toEqual([0, 'old']);
  phone.close();
  start();
  await vi.advanceTimersByTimeAsync(0);
  // (So a sign-out counts it too.)
  expect([phone.study.unsent, left, await here()]).toEqual([1, null, ['b']]);
  connect();
  await sync();
  expect([...answers.keys()]).toEqual(['old']);
});

it('counts an answer once when the app ended before it was sure of it', async () => {
  trouble = 'offline';
  const given = phone.clock.now();
  await (await open()).grade('hard');
  phone.close();
  left = { userId: 'ishmael', reviewId: 'id-1', cardId: 'a', rating: 'hard', durationMs: 0, given };
  trouble = null;
  start();
  connect();
  const review = await open();
  expect([answers.size, left, asks(review)]).toEqual([1, null, 'b']);
  vi.advanceTimersByTime(60 * 24 * 60 * MINUTE);
  await review.load();
  const shown = review.now.item;
  expect(shown!.card.id).toBe('a');
  await close(review);
  await sync();
  expect((await phone.study.over(client).reviewNext()).item).toEqual(shown);
});

it('keeps its cards during a review, also when an older server answers late', async () => {
  let answer = () => {};
  meanwhile = () => new Promise<void>((done) => (answer = done));
  const opened = open();
  await vi.advanceTimersByTimeAsync(2_100);
  const review = await opened;
  trouble = 'old';
  answer();
  meanwhile = null;
  await vi.advanceTimersByTimeAsync(0);
  await review.grade('good');
  expect([asks(review), said]).toEqual(['b', []]);
  await close(review);
  await sync();
  await expect(phone.study.over(client).reviewNext()).rejects.toThrow('asked the server');
});

it('hears what time it is before it sends an answer from a phone with a wrong clock', async () => {
  phone.close();
  const now = Date.now();
  // Two hours slow.
  ahead = 120 * MINUTE;
  vi.setSystemTime(now - ahead);
  start();
  const review = await open();
  await review.grade('good');
  await close(review);
  vi.advanceTimersByTime(5 * MINUTE);
  // The answer is the first thing to go, and at first even that fails.
  trouble = 'offline';
  connect();
  await sync();
  trouble = null;
  await sync();
  expect(asked).toEqual(['cards', 'a good', 'cards']);
  expect([...answers.values()][0]!.at).toBe(new Date(now).toISOString());
});

it('hears it from a server that went back to an older version too', async () => {
  trouble = 'offline';
  await (await open()).grade('good');
  restart();
  trouble = 'old';
  connect();
  await sync();
  expect([there(), phone.study.unsent]).toEqual([['a good'], 0]);
});

it('counts what would be lost with a sign-out, and leaves nothing for the next person', async () => {
  trouble = 'offline';
  const review = await open();
  await review.grade('again');
  await review.grade('good');
  vi.advanceTimersByTime(11 * MINUTE);
  await review.grade('good');
  await review.grade('good');
  await close(review);
  // (Four answers, to three cards.)
  expect(phone.study.unsent).toBe(3);
  phone.close();
  start('ahab');
  expect(phone.study.unsent).toBe(0);
  trouble = null;
  connect();
  await sync();
  expect(there()).toEqual([]);
  phone.close();
  start();
  disk.troubleAt('fails', 1);
  expect([phone.study.unsent, phone.study.unsent]).toEqual([null, 3]);
  expect(phone.signOut()).toBe(true);
  expect(disk.list('own')).toEqual(['ahab.db']);
});

it('sends nothing more for someone who has left', async () => {
  trouble = 'offline';
  const review = await open();
  await review.grade('good');
  await review.grade('good');
  trouble = null;
  meanwhile = () => phone.close();
  await sync();
  expect(asked).toEqual(['a good']);
  meanwhile = null;
  start();
  expect(phone.study.unsent).toBe(2);
});

it('a full phone, or an app that ends, loses no answer and brings none back', async () => {
  const kinds: Trouble[] = ['fails', 'ends', 'full'];
  for (const kind of kinds)
    for (let n = 1; ; n++) {
      phone.close();
      disk.end();
      disk = folderDisk();
      [answers, undone, left, trouble] = [new Map(), new Set(), null, null];
      start();
      connect();
      await sync();
      trouble = 'offline';
      const before = await open();
      await before.grade('good');
      await before.grade('good');
      trouble = null;
      disk.troubleAt(kind, n);
      await before.undo();
      const undid = before.now.reviewed === 1;
      if (undid) await before.grade('hard');
      const graded = undid && before.now.reviewed === 2;
      await close(before);
      await sync();
      const { hit } = disk;
      const at = `${kind} at ${n} (${hit})`;
      phone.close();
      disk.restart();
      disk.heal();
      start();
      const shown = await here();
      expect(shown, at).toContain('a');
      connect();
      // (What they were told that couldn't be kept is settled when the next review starts.)
      await close(await open());
      await sync();
      await sync();
      const second = !undid ? ['b good', ''] : graded ? ['b hard'] : ['', 'b hard'];
      expect(there()[0], at).toBe('a good');
      expect(second, at).toContain(there()[1] ?? '');
      expect([await here(), phone.study.unsent], at).toEqual([there().map((what) => what[0]), 0]);
      if (!hit) break;
    }
});
