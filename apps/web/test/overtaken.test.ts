/** What was overtaken by a change before its first answer came is asked for once more, and never again and again. */
import { askOvertakenAgain } from '@carrel/client';
import { QueryClient, QueryObserver } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, test, vi } from 'vite-plus/test';

const queryKey = ['library', 'book'];
let queries: QueryClient;
/** What was asked and has no answer yet. */
let asked: { give: (n: number) => void; fail: () => void }[];
let stop: () => void;
const soon = () => vi.advanceTimersByTimeAsync(1);
const news = () => void queries.invalidateQueries({ queryKey: ['library'] });

beforeEach(() => {
  vi.useFakeTimers();
  queries = new QueryClient({ defaultOptions: { queries: { retry: 1, retryDelay: 10 } } });
  askOvertakenAgain(queries);
  asked = [];
  const queryFn = () =>
    new Promise<number>((give, fail) => asked.push({ give, fail: () => fail(new Error('no')) }));
  stop = new QueryObserver(queries, { queryKey, queryFn }).subscribe(() => {});
});
afterEach(() => {
  stop();
  queries.clear();
  vi.useRealTimers();
});

test('without news it is asked once', async () => {
  asked[0]!.give(1);
  await soon();
  expect(asked).toHaveLength(1);
});

test('news before the first answer means one more, however much news there was', async () => {
  for (let i = 0; i < 50; i++) news();
  expect(asked).toHaveLength(1);
  asked[0]!.give(1);
  await soon();
  expect(queries.getQueryData(queryKey)).toBe(1);
  expect(asked).toHaveLength(2);
  asked[1]!.give(2);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(queries.getQueryData(queryKey)).toBe(2);
  expect(asked).toHaveLength(2);
});

test('news that goes on coming is one question for each at most, and the last one is answered', async () => {
  news();
  asked[0]!.give(1);
  await soon();
  for (let i = 0; i < 10; i++) news();
  await soon();
  expect(asked).toHaveLength(12);
  asked.at(-1)!.give(3);
  await soon();
  expect(queries.getQueryData(queryKey)).toBe(3);
  expect(asked).toHaveLength(12);
});

test('when no answer comes it isn’t asked by itself, and the next one counts', async () => {
  news();
  asked[0]!.fail();
  await vi.advanceTimersByTimeAsync(20);
  asked[1]!.fail();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(queries.getQueryState(queryKey)?.status).toBe('error');
  expect(asked).toHaveLength(2);

  // Asked again, and overtaken again before it has ever been answered.
  news();
  expect(asked).toHaveLength(3);
  news();
  asked[2]!.give(1);
  await soon();
  expect(asked).toHaveLength(4);
  asked[3]!.give(2);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(queries.getQueryData(queryKey)).toBe(2);
  expect(asked).toHaveLength(4);
});

test('what was put there meanwhile doesn’t count as the answer', async () => {
  news();
  queries.setQueryData(queryKey, 5);
  asked[0]!.give(1);
  await soon();
  expect(asked).toHaveLength(2);
  asked[1]!.give(6);
  await soon();
  expect(queries.getQueryData(queryKey)).toBe(6);
});
