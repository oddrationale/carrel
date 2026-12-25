import { chromium, type Browser, type Page } from 'playwright-core';
import { createServer, type ViteDevServer } from 'vite-plus';
import { afterAll, beforeAll, expect, test } from 'vite-plus/test';
import { answer } from './answer';

// Made-up cards on a server that keeps count of the answers, and whose replies can get lost.
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const card = (n: number) => ({
  card: {
    id: id(n),
    deckId: id(50),
    bookId: id(10),
    question: `Question ${n}?`,
    answer: 'A made-up answer',
    state: 'new',
    suspended: false,
    due: '2026-01-01T00:00:00.000Z',
    createdAt: '2026-01-01T00:00:00.000Z',
  },
  intervals: { again: '10 min', hard: '1 day', good: '3 days', easy: '8 days' },
  bookTitle: 'A Made-up Voyage',
});

let browser: Browser;
let server: ViteDevServer;
let url: string;

beforeAll(async () => {
  server = await createServer({ server: { host: '127.0.0.1', port: 0, ws: false } });
  await server.listen();
  const address = server.httpServer!.address();
  if (!address || typeof address === 'string') throw new Error('The test server did not start');
  url = `http://127.0.0.1:${address.port}`;
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM || chromium.executablePath(),
  });
}, 30_000);

afterAll(async () => {
  await browser?.close();
  await server?.close();
});

/** Opens Review with these cards due. */
async function review(due: number[], onTestFinished: (fn: () => Promise<void>) => void) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  onTestFinished(() => context.close());
  const page = await context.newPage();
  page.setDefaultTimeout(8_000);
  const state = {
    page,
    /** Every answer that arrived, by its id: the card it is to. */
    given: new Map<string, string>(),
    /** What fails next: asking for a card, or the reply to an answer. */
    failing: [] as ('next' | 'answer' | 'reply')[],
    asked: 0,
    /** What was done to the cards themselves. */
    cards: [] as string[],
  };
  await page.route('**/api/v1/**', async (route) => {
    const request = route.request();
    const { pathname } = new URL(request.url());
    const json = (body: unknown, status = 200) => answer(route, { status, json: body });
    // (The live updates: nothing happens.)
    if (pathname.endsWith('/events')) return;
    const left = () => due.filter((n) => ![...state.given.values()].includes(id(n)));
    const fails = (what: 'next' | 'answer' | 'reply') =>
      state.failing[0] === what && state.failing.shift();
    if (pathname.endsWith('/me'))
      return json({ user: { id: id(1), name: 'Jo', email: 'jo@example.test', role: 'member' } });
    if (pathname.endsWith('/settings'))
      return json({ newCardsPerDay: 20, theme: 'system', timeZone: 'UTC' });
    if (pathname.endsWith('/study/summary')) return json({ due: 0, minutes: 0, fromBooks: [] });
    if (pathname.endsWith('/review/next')) {
      state.asked++;
      if (fails('next')) return route.abort();
      const [n] = left();
      const done = { total: state.given.size, firstTry: state.given.size, again: 0 };
      return json({ item: n ? card(n) : null, remaining: left().length, done });
    }
    if (pathname.includes('/cards/')) {
      const [cardId, restore] = pathname.split('/cards/')[1]!.split('/');
      state.cards.push(`${request.method()} ${restore ?? ''}`);
      if (restore) due.unshift(Number(cardId!.slice(-12)));
      else due.splice(due.indexOf(Number(cardId!.slice(-12))), 1);
      return json(restore ? card(due[0]!).card : { ok: true });
    }
    if (pathname.endsWith('/review/undo')) {
      const { reviewId, cardId } = request.postDataJSON();
      state.given.delete(reviewId);
      return json({ card: { ...card(1).card, id: cardId } });
    }
    if (pathname.includes('/review/')) {
      const body = request.postDataJSON();
      if (fails('answer')) return route.abort();
      state.given.set(body.id, pathname.split('/').at(-1)!);
      if (fails('reply')) return route.abort();
      const [n] = left();
      return json({
        next: n ? card(n) : null,
        remaining: left().length,
        review: { id: body.id, answeredAt: body.answeredAt, undone: false },
      });
    }
    return json({}, 404);
  });
  await page.goto(`${url}/study/review`);
  return state;
}
const good = async (page: Page) => {
  await page.getByTestId('show-answer').click();
  await page.getByTestId('grade-good').click();
};

test('an answer that counts can’t be given again when the next card doesn’t load', async ({
  onTestFinished,
}) => {
  const state = await review([1], onTestFinished);
  const { page, given } = state;
  await page.getByText('Question 1?').waitFor();
  // (React in development asks twice at first.)
  await expect.poll(() => state.asked).toBe(2);
  state.failing = ['next', 'next'];
  await good(page);
  const retry = page.getByRole('button', { name: 'Try again' });
  await retry.waitFor();
  expect(await page.getByText('Question 1?').count()).toBe(0);
  await page.keyboard.press('3');
  // Only the next card is asked for again, until it comes.
  await retry.click();
  await expect.poll(() => state.asked).toBe(4);
  await retry.click();
  await page.getByTestId('review-done').waitFor();
  expect([...given.values()]).toEqual([id(1)]);
}, 30_000);

test('an answer whose reply got lost counts once, also after the page is loaded again', async ({
  onTestFinished,
}) => {
  const state = await review([1, 2], onTestFinished);
  const { page, given } = state;
  await page.getByText('Question 1?').waitFor();
  state.failing = ['reply'];
  await good(page);
  await expect.poll(() => given.size).toBe(1);
  await page.getByTestId('grade-good').and(page.locator(':enabled')).waitFor();
  expect(await page.getByText('Question 1?').count()).toBe(1);
  // It is still on the page. The same answer once more is the same one, whether pressed or after a reload.
  await page.reload();
  await page.getByText('Question 2?').waitFor();
  state.failing = ['reply'];
  await good(page);
  await expect.poll(() => given.size).toBe(2);
  await page.getByTestId('grade-good').and(page.locator(':enabled')).click();
  await page.getByTestId('review-done').waitFor();
  expect([...given.values()]).toEqual([id(1), id(2)]);
  expect(await page.evaluate(() => localStorage.getItem('carrel.unsureAnswer'))).toBeNull();
}, 30_000);

test('Undo takes back one answer after the other, also with one that couldn’t be sent', async ({
  onTestFinished,
}) => {
  const state = await review([1, 2, 3], onTestFinished);
  const { page, given } = state;
  const title = page.getByTestId('review-title');
  const undo = page.getByTestId('undo');
  await page.getByText('Question 1?').waitFor();
  expect(await undo.count()).toBe(0);
  await good(page);
  await page.getByText('Question 2?').waitFor();
  await good(page);
  await page.getByText('Question 3?').waitFor();
  state.failing = ['answer'];
  await good(page);
  await page.getByText('Can’t reach the server.').waitFor();
  expect(await title.textContent()).toBe('Review · 3 of 3');
  // The third never counted, so it's the second that is taken back, and then the first.
  await undo.click();
  await page.getByText('Question 2?').waitFor();
  expect(await title.textContent()).toBe('Review · 2 of 3');
  await page.keyboard.press('u');
  await page.getByText('Question 1?').waitFor();
  expect(await title.textContent()).toBe('Review · 1 of 3');
  expect(await undo.count()).toBe(0);
  expect(given.size).toBe(0);
  for (const n of [1, 2, 3]) {
    await page.getByText(`Question ${n}?`).waitFor();
    await good(page);
  }
  await page.getByText('Review complete').waitFor();
  expect([...given.values()]).toEqual([id(1), id(2), id(3)]);
}, 30_000);

test('Undo brings back a card that was deleted, the same one', async ({ onTestFinished }) => {
  const { page, cards } = await review([1, 2], onTestFinished);
  await page.getByText('Question 1?').waitFor();
  await page.getByRole('button', { name: 'Edit card' }).click();
  await page.getByRole('button', { name: 'Delete' }).click();
  await page.getByText('Question 2?').waitFor();
  await page.getByRole('status').getByRole('button', { name: 'Undo' }).click();
  await page.getByText('Question 1?').waitFor();
  expect(cards).toEqual(['DELETE ', 'POST restore']);
}, 30_000);
