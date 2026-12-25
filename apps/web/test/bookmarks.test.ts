import { chromium, type Browser, type Page, type Route } from 'playwright-core';
import { createServer, type ViteDevServer } from 'vite-plus';
import { readFile } from 'node:fs/promises';
import { afterAll, beforeAll, expect, test, type TestContext } from 'vite-plus/test';
// @ts-expect-error: plain JavaScript, shared with the reader's tests.
import { makePdf } from '../../../packages/reader/test/make-pdf.mjs';
import { answer } from './answer';
import { epub } from './epub';

const book = epub(
  Array.from(
    { length: 60 },
    (_, i) => `<p>Paragraph ${i}. ${'Some made-up words. '.repeat(12)}</p>`,
  ).join(''),
);
const pdf = makePdf({ pages: 12 });
const readerDist = new URL('../../../packages/reader/dist/', import.meta.url);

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

type Saved = Record<string, any>;

/** The book open, with a server that keeps bookmarks. `down` is a server that can't be reached. */
async function open(
  path: '/read/e1' | '/read/p1',
  onTestFinished: TestContext['onTestFinished'],
  viewport = { width: 1100, height: 800 },
) {
  const context = await browser.newContext({ viewport });
  onTestFinished(() => context.close());
  const page = await context.newPage();
  page.setDefaultTimeout(8_000);
  const bookmarks: Saved[] = [];
  const server = { bookmarks, puts: [] as Saved[], down: false };
  await page.route(
    (u) => u.pathname.startsWith('/reader/'),
    async (route) => {
      const name = new URL(route.request().url()).pathname.slice('/reader/'.length);
      await route.fulfill({
        body: await readFile(new URL(name, readerDist)),
        contentType: name.endsWith('js') ? 'text/javascript' : 'application/octet-stream',
      });
    },
  );
  await page.route('**/api/v1/**', async (route: Route) => {
    const request = route.request();
    const { pathname } = new URL(request.url());
    const json = (body: unknown, status = 200) => answer(route, { status, json: body });
    if (pathname.endsWith('/events')) return;
    if (pathname.endsWith('/me'))
      return json({ user: { id: 'u', name: 'Sam', email: 'sam@example.test', role: 'member' } });
    if (pathname.endsWith('/status'))
      return json({ serverName: 'Carrel', version: '9.9.9', setupNeeded: false, apiLevel: 34 });
    const bookmark = /\/bookmarks(?:\/(.+))?$/.exec(pathname);
    if (bookmark) {
      const [, id] = bookmark;
      if (server.down && request.method() !== 'GET') return route.abort();
      if (request.method() === 'GET') return json({ items: bookmarks });
      const at = bookmarks.findIndex((b) => b.id === id);
      if (request.method() === 'DELETE') {
        bookmarks.splice(at, 1);
        return answer(route, { status: 204 });
      }
      const { userId: _, ...body } = request.postDataJSON();
      const saved = { id, ...body };
      server.puts.push(saved);
      bookmarks.splice(at < 0 ? bookmarks.length : at, 1, saved);
      return json(saved);
    }
    const isPdf = pathname.includes('p1');
    if (/\/editions\/(e1|p1)$/.test(pathname))
      return json({
        id: isPdf ? 'p1' : 'e1',
        bookId: 'b1',
        title: 'A Made-up Voyage',
        format: isPdf ? 'pdf' : 'epub',
        files: [
          isPdf
            ? { id: 'p', name: 'x.pdf', mime: 'application/pdf', url: '/api/v1/x.pdf' }
            : { id: 'f', name: 'x.epub', mime: 'application/epub+zip', url: '/api/v1/x.epub' },
        ],
      });
    // (With an audiobook to read along with, a narrow window has no button for the chapters.)
    if (pathname.endsWith('/books/b1'))
      return json({
        id: 'b1',
        title: 'A Made-up Voyage',
        editions: [],
        readAlongs: [{ ebookEditionId: 'e1', audioEditionId: 'a1' }],
      });
    if (pathname.endsWith('/x.epub'))
      return answer(route, { body: book, contentType: 'application/epub+zip' });
    if (pathname.endsWith('/x.pdf'))
      return answer(route, { body: pdf, contentType: 'application/pdf' });
    if (pathname.includes('/progress/')) return json(null);
    return json({ error: { code: 'not_found', message: 'Not found' } }, 404);
  });
  await page.goto(url + path);
  await page.getByTestId('reader-footer').getByText('of book').waitFor();
  return { page, server };
}

const button = (page: Page) => page.getByTestId('bookmark-button');
const label = (page: Page, name: string) =>
  expect.poll(() => button(page).getAttribute('aria-label'), { timeout: 8_000 }).toBe(name);
const focused = (page: Page) =>
  page.evaluate(
    () => document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.textContent,
  );
const openList = async (page: Page) => {
  await page.getByTestId('chapter-button').click();
  await page.getByRole('radio', { name: /Bookmarks/ }).click();
  return page.getByRole('dialog', { name: 'A Made-up Voyage' });
};
/** To the end of the chapter, far from where the book opens. */
const farAway = async (page: Page) => {
  for (let i = 0; i < 6; i++) await page.keyboard.press('PageDown');
  await label(page, 'Add bookmark');
};

test('add one, name it, go there and delete it', async ({ onTestFinished }) => {
  const { page, server } = await open('/read/e1', onTestFinished);
  await label(page, 'Add bookmark');
  await button(page).click();
  await label(page, 'Edit bookmark');
  await page.getByRole('button', { name: 'Add name' }).click();
  const dialog = page.getByRole('dialog', { name: 'Bookmark' });
  await dialog.getByLabel('Name').fill('  The start  ');
  await dialog.getByLabel('Name').press('Enter');
  await dialog.waitFor({ state: 'detached' });
  expect(await focused(page)).toBe('Edit bookmark');
  const [first, named] = server.puts;
  expect(first).toMatchObject({ editionId: 'e1', name: null });
  expect(first!.locator.cfi).toMatch(/^epubcfi\(/);
  expect(named).toMatchObject({ id: first!.id, name: 'The start', locator: first!.locator });
  expect(named!.changedAt > first!.changedAt).toBe(true);

  await farAway(page);
  const panel = await openList(page);
  expect(await panel.getByRole('radio', { name: /Bookmarks/ }).textContent()).toBe('Bookmarks1');
  await panel.getByRole('button', { name: /^The start/ }).click();
  await label(page, 'Edit bookmark');

  // At another text size the page still has it.
  await page.getByTestId('aa-button').click();
  await page.getByRole('button', { name: 'Larger text' }).click();
  await page.getByRole('button', { name: 'Larger text' }).click();
  await page.keyboard.press('Escape');
  await page.waitForTimeout(800); // until it is laid out again
  await label(page, 'Edit bookmark');

  const again = await openList(page);
  await again.getByRole('button', { name: 'Edit bookmark: The start' }).click();
  await dialog.getByRole('button', { name: 'Delete' }).click();
  await dialog.waitFor({ state: 'detached' });
  await again.getByText('No bookmarks.').waitFor();
  await label(page, 'Add bookmark');
  await expect.poll(() => focused(page)).toBe('Bookmarks');
  expect(server.bookmarks).toEqual([]);
}, 60_000);

test('says so when the server can’t be reached', async ({ onTestFinished }) => {
  const { page, server } = await open('/read/e1', onTestFinished);
  server.down = true;
  await button(page).click();
  await page.getByText('Can’t save the bookmark. Check your connection and try again.').waitFor();
  await label(page, 'Add bookmark');
  server.down = false;
  await button(page).click();
  await label(page, 'Edit bookmark');
  server.down = true;
  await button(page).click();
  const dialog = page.getByRole('dialog', { name: 'Bookmark' });
  await dialog.getByRole('button', { name: 'Delete' }).click();
  await dialog
    .getByText('Can’t delete the bookmark. Check your connection and try again.')
    .waitFor();
  await dialog.getByRole('button', { name: 'Save' }).click();
  await dialog.getByText('Can’t save the bookmark. Check your connection and try again.').waitFor();
}, 60_000);

test('a narrow window with read-along has the list at the title', async ({ onTestFinished }) => {
  const { page } = await open('/read/e1', onTestFinished, { width: 390, height: 800 });
  await page.getByTestId('along-button').waitFor();
  expect(await page.getByRole('button', { name: 'Chapters', exact: true }).isVisible()).toBe(false);
  await button(page).click();
  await label(page, 'Edit bookmark');
  const panel = await openList(page);
  await panel.getByRole('button', { name: /^Edit bookmark:/ }).waitFor();
  await panel.getByRole('button', { name: 'Close' }).click();
  await panel.waitFor({ state: 'detached' });
  expect(await page.evaluate(() => document.activeElement?.getAttribute('data-testid'))).toBe(
    'chapter-button',
  );
}, 60_000);

test('a PDF bookmarks the page being read', async ({ onTestFinished }) => {
  const { page, server } = await open('/read/p1', onTestFinished);
  for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowRight');
  await page.getByTestId('reader-footer').getByText('Page 4 of').waitFor();
  await button(page).click();
  await label(page, 'Edit bookmark');
  expect(server.puts[0]).toMatchObject({ label: 'Page 4' });
  expect(server.puts[0]!.locator.href).toMatch(/^#page=4(&|$)/);
  await page.keyboard.press('ArrowRight');
  await label(page, 'Add bookmark');
  const panel = await openList(page);
  await panel.getByRole('button', { name: 'Page 4', exact: true }).click();
  await label(page, 'Edit bookmark');
}, 60_000);
