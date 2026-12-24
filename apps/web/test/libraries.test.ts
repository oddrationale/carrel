import { chromium, type Browser, type BrowserContextOptions } from 'playwright-core';
import { createServer, type ViteDevServer } from 'vite-plus';
import { afterAll, beforeAll, expect, test } from 'vite-plus/test';

// Made-up data: two people, each library with its own shelves.
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const sam = { id: id(2), name: 'Sam' };
const book = {
  id: id(10),
  title: 'A Made-up Voyage',
  sortTitle: 'Made-up Voyage, A',
  authors: [{ id: id(20), name: 'R. Example' }],
  coverColor: '#1f3a4d',
  hasEbook: true,
  hasAudiobook: false,
  addedAt: '2026-01-01T00:00:00.000Z',
  needsLook: false,
};
const shelves = {
  items: [
    { id: id(30), name: 'At sea', bookCount: 1, canChange: true },
    { id: id(31), name: 'For later', bookCount: 0, canChange: true },
  ],
  shared: [{ id: id(32), name: 'Family reads', bookCount: 1, shared: true, madeBy: sam }],
};
const home = {
  continue: [],
  recentlyAdded: [],
  total: 1,
  needsLookCount: 0,
  ownCount: 1,
  sharing: [{ ...sam, bookCount: 1 }],
  hasOtherPeople: true,
};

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

async function open(
  path: string,
  { alone = false, ...options }: BrowserContextOptions & { alone?: boolean } = {},
) {
  const context = await browser.newContext(options);
  const page = await context.newPage();
  await page.route('**/api/v1/**', async (route) => {
    const { pathname } = new URL(route.request().url());
    const json = (body: unknown) => route.fulfill({ json: body });
    if (pathname.endsWith('/me'))
      return json({ user: { id: id(1), name: 'Jo', email: 'jo@example.test', role: 'member' } });
    if (pathname.endsWith('/settings'))
      return json({ newCardsPerDay: 20, theme: 'system', timeZone: 'UTC' });
    if (pathname.endsWith('/shelves'))
      return json(alone ? { items: shelves.items, shared: [] } : shelves);
    if (pathname.endsWith('/study/summary')) return json({ due: 0, minutes: 0, fromBooks: [] });
    if (pathname.endsWith('/library/home'))
      return json(alone ? { ...home, sharing: [], hasOtherPeople: false } : home);
    if (pathname.endsWith('/books')) return json({ items: [book], total: 1 });
    if (pathname.endsWith('/authors')) return json({ items: [] });
    return route.fulfill({ status: 404, json: {} });
  });
  await page.goto(url + path);
  return { page, close: () => context.close() };
}

test('each library has its own shelves, and what is folded stays folded', async () => {
  const { page, close } = await open('/', { viewport: { width: 1280, height: 800 } });
  try {
    const nav = page.getByRole('navigation', { name: 'Libraries and shelves' });
    const mine = nav.getByRole('button', { name: 'My library' });
    const shared = nav.getByRole('button', { name: 'Shared library' });
    await shared.waitFor();
    await nav.getByRole('link', { name: /At sea/ }).waitFor();
    expect(await nav.getByRole('link', { name: /Family reads/ }).count()).toBe(1);

    await mine.click();
    expect(await mine.getAttribute('aria-expanded')).toBe('false');
    expect(await nav.getByRole('link', { name: /At sea/ }).count()).toBe(0);
    await page.reload();
    await shared.waitFor();
    expect(await mine.getAttribute('aria-expanded')).toBe('false');
    expect(await shared.getAttribute('aria-expanded')).toBe('true');
    expect(await nav.getByRole('link', { name: /At sea/ }).count()).toBe(0);
  } finally {
    await close();
  }
}, 30_000);

test('a shelf says which library it is in and who sees it', async () => {
  const { page, close } = await open(`/?shelf=${id(30)}`, {
    viewport: { width: 1280, height: 800 },
  });
  try {
    const main = page.getByRole('main');
    const crumb = main.getByRole('navigation', { name: 'Breadcrumb' });
    await crumb.getByRole('link', { name: 'My library' }).waitFor();
    expect(await main.getByTestId('shelf-sharing').innerText()).toBe('Only you see it');
    await main.getByRole('button', { name: 'Add to shelf' }).waitFor();

    await main.getByRole('button', { name: 'Select', exact: true }).click();
    await main.getByRole('button', { name: 'Done', exact: true }).waitFor();
    expect(await page.getByRole('checkbox').count()).toBeGreaterThan(0);

    await page.goto(`${url}/?shelf=${id(32)}`);
    await crumb.getByRole('link', { name: 'Shared library' }).waitFor();
    expect(await main.getByTestId('shelf-sharing').innerText()).toBe(
      'Everyone here sees it · Made by Sam',
    );
  } finally {
    await close();
  }
}, 30_000);

test('a phone picks the library from the top of the page', async () => {
  const { page, close } = await open('/?whose=mine', {
    viewport: { width: 360, height: 740 },
    hasTouch: true,
  });
  try {
    await page
      .getByRole('heading', { level: 1 })
      .getByRole('button', { name: 'My library' })
      .click();
    const sheet = page.getByRole('dialog', { name: 'Libraries' });
    await sheet.getByRole('link', { name: 'All books I can open' }).waitFor();
    await sheet.getByRole('link', { name: /Family reads/ }).click();
    await sheet.waitFor({ state: 'detached' });
    await page
      .getByRole('heading', { level: 1 })
      .getByRole('button', { name: 'Shared library' })
      .waitFor();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      360,
    );
  } finally {
    await close();
  }
}, 30_000);

test('with nobody else there is one library, and nothing to tell apart', async () => {
  const { page, close } = await open(`/?shelf=${id(30)}`, {
    alone: true,
    viewport: { width: 1280, height: 800 },
  });
  try {
    const nav = page.getByRole('navigation', { name: 'Libraries and shelves' });
    await nav.getByRole('button', { name: 'Shelves' }).waitFor();
    await page.getByRole('main').getByRole('button', { name: 'Add to shelf' }).waitFor();
    expect(await page.getByText('My library').count()).toBe(0);
    expect(await page.getByTestId('shelf-sharing').count()).toBe(0);
  } finally {
    await close();
  }
}, 30_000);
