import { chromium, type Browser, type BrowserContextOptions } from 'playwright-core';
import { createServer, type ViteDevServer } from 'vite-plus';
import { afterAll, beforeAll, expect, test } from 'vite-plus/test';
import { answer } from './answer';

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
  {
    alone = false,
    mine = shelves.items,
    ...options
  }: BrowserContextOptions & { alone?: boolean; mine?: typeof shelves.items } = {},
) {
  const context = await browser.newContext(options);
  const page = await context.newPage();
  await page.route('**/api/v1/**', async (route) => {
    const { pathname } = new URL(route.request().url());
    const json = (body: unknown) => answer(route, { json: body });
    // (The live updates: nothing happens.)
    if (pathname.endsWith('/events')) return;
    if (pathname.endsWith('/me'))
      return json({ user: { id: id(1), name: 'Jo', email: 'jo@example.test', role: 'member' } });
    if (pathname.endsWith('/settings'))
      return json({ newCardsPerDay: 20, theme: 'system', timeZone: 'UTC' });
    if (pathname.endsWith('/shelves'))
      return json({ items: mine, shared: alone ? [] : shelves.shared });
    if (pathname.endsWith('/study/summary')) return json({ due: 0, minutes: 0, fromBooks: [] });
    if (pathname.endsWith('/library/home'))
      return json(alone ? { ...home, sharing: [], hasOtherPeople: false } : home);
    if (pathname.endsWith('/books')) return json({ items: [book], total: 1 });
    if (pathname.endsWith('/authors')) return json({ items: [] });
    return answer(route, { status: 404, json: {} });
  });
  await page.goto(url + path);
  return { page, close: () => context.close() };
}

test('each library has its own shelves, and what is folded stays folded', async () => {
  const { page, close } = await open('/', { viewport: { width: 1280, height: 800 } });
  try {
    const nav = page.getByRole('navigation', { name: 'Libraries and shelves' });
    const mine = nav.getByRole('button', { name: 'Shelves in My library' });
    const shared = nav.getByRole('button', { name: 'Shelves in Shared library' });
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

    // The name opens the library, and leaves its shelves as they are.
    const name = nav.getByRole('link', { name: /^My library/ });
    await name.click();
    await page.getByRole('heading', { level: 1, name: /^My library/ }).waitFor();
    expect(new URL(page.url()).searchParams.get('whose')).toBe('mine');
    expect(await name.getAttribute('aria-current')).toBe('page');
    expect(await mine.getAttribute('aria-expanded')).toBe('false');
  } finally {
    await close();
  }
}, 30_000);

const numbered = (count: number) =>
  Array.from({ length: count }, (_, n) => ({
    id: id(100 + n),
    name: `Shelf ${n + 1}`,
    bookCount: 0,
    canChange: true,
  }));

test('many shelves leave the other library in sight, and open when asked', async () => {
  // Past the sixth, the shelf one is on still shows.
  const { page, close } = await open(`/?shelf=${id(108)}`, {
    viewport: { width: 1440, height: 900 },
    mine: numbered(15),
  });
  try {
    const nav = page.getByRole('navigation', { name: 'Libraries and shelves' });
    const names = () => nav.getByRole('link', { name: /^Shelf/ }).allInnerTexts();
    const more = nav.getByRole('button', { name: 'Show all 15' });
    await more.waitFor();
    expect((await names()).map((t) => t.split('\n')[0])).toEqual(
      [1, 2, 3, 4, 5, 6, 9].map((n) => `Shelf ${n}`),
    );
    const shared = await nav.getByRole('button', { name: 'Shared library' }).boundingBox();
    expect(shared!.y + shared!.height).toBeLessThan(900 - 150);

    await more.click();
    expect(await names()).toHaveLength(15);
    await page.reload();
    const fewer = nav.getByRole('button', { name: 'Show fewer' });
    await fewer.waitFor();
    expect(await names()).toHaveLength(15);
    await fewer.click();
    expect(await names()).toHaveLength(7);
  } finally {
    await close();
  }
}, 30_000);

test('seven shelves all show, rather than a row that hides one', async () => {
  const { page, close } = await open('/', {
    viewport: { width: 1280, height: 800 },
    mine: numbered(7),
  });
  try {
    const nav = page.getByRole('navigation', { name: 'Libraries and shelves' });
    await nav.getByRole('link', { name: /Shelf 7/ }).waitFor();
    expect(await nav.getByRole('button', { name: /Show/ }).count()).toBe(0);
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
    expect(await main.getByTestId('shelf-sharing').innerText()).toBe('Only you');
    await main.getByRole('link', { name: 'Add books' }).waitFor();

    await main.getByRole('button', { name: 'Select', exact: true }).click();
    await main.getByRole('button', { name: 'Done', exact: true }).waitFor();
    expect(await page.getByRole('checkbox').count()).toBeGreaterThan(0);

    await page.goto(`${url}/?shelf=${id(32)}`);
    await crumb.getByRole('link', { name: 'Shared library' }).waitFor();
    expect(await main.getByTestId('shelf-sharing').innerText()).toBe('Shared · Created by Sam');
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
    await sheet.getByRole('link', { name: 'All books' }).waitFor();
    await sheet.getByRole('link', { name: /Family reads/ }).click();
    await sheet.waitFor({ state: 'detached' });
    await page
      .getByRole('heading', { level: 1 })
      .getByRole('button', { name: 'Shared library' })
      .waitFor();
    // The top of the page names the library, so the line above the shelf's name is left out.
    await page.getByTestId('shelf-sharing').waitFor();
    expect(await page.getByRole('navigation', { name: 'Breadcrumb' }).count()).toBe(0);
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
    await page.getByRole('main').getByRole('link', { name: 'Add books' }).waitFor();
    expect(await page.getByText('My library').count()).toBe(0);
    expect(await page.getByTestId('shelf-sharing').count()).toBe(0);
  } finally {
    await close();
  }
}, 30_000);
