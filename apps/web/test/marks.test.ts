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
/** Two minutes of silence as a WAV file, in two chapters of one minute. */
const wav = (() => {
  const data = 120 * 8000;
  const head = Buffer.alloc(44);
  head.write('RIFF');
  head.writeUInt32LE(36 + data, 4);
  head.write('WAVEfmt ', 8);
  head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20);
  head.writeUInt16LE(1, 22);
  head.writeUInt32LE(8000, 24);
  head.writeUInt32LE(8000, 28);
  head.writeUInt16LE(1, 32);
  head.writeUInt16LE(8, 34);
  head.write('data', 36);
  head.writeUInt32LE(data, 40);
  return Buffer.concat([head, Buffer.alloc(data, 128)]);
})();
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

/**
 * The book open, with a server that keeps bookmarks and highlights. `down` is a server that can't be reached; `lost`:
 * the next change is saved, but its answer doesn't come.
 */
async function open(
  path: '/read/e1' | '/read/p1' | '/listen/a1?at=75000',
  onTestFinished: TestContext['onTestFinished'],
  viewport = { width: 1100, height: 800 },
  hasTouch = false,
) {
  const context = await browser.newContext({ viewport, hasTouch, isMobile: hasTouch });
  onTestFinished(() => context.close());
  const page = await context.newPage();
  page.setDefaultTimeout(8_000);
  const bookmarks: Saved[] = [];
  const highlights: Saved[] = [];
  const server = { bookmarks, highlights, puts: [] as Saved[], down: false, lost: false };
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
    const placing = /\/highlights\/(.+)\/place$/.exec(pathname);
    if (placing) {
      const { place, editionId } = request.postDataJSON();
      const h = highlights.find((h) => h.id === placing[1] && h.editionId === editionId)!;
      if (place) delete Object.assign(h, place).moved;
      else h.moved = 'not_found';
      return json(h);
    }
    const mark = /\/(bookmarks|highlights)(?:\/(.+))?$/.exec(pathname);
    if (mark) {
      const [, kind, id] = mark;
      const list = server[kind as 'bookmarks' | 'highlights'];
      if (server.down && request.method() !== 'GET') return route.abort();
      if (request.method() === 'GET') return json({ items: list });
      const at = list.findIndex((b) => b.id === id);
      if (request.method() === 'DELETE') {
        list.splice(at, 1);
        return answer(route, { status: 204 });
      }
      const { userId: _, ...body } = request.postDataJSON();
      server.puts.push({ id, ...body });
      const { changeId, baseVersion, ...kept } = body;
      const saved = {
        ...list[at],
        id,
        ...kept,
        ...(changeId && { version: (baseVersion ?? 0) + 1 }),
      };
      list.splice(at < 0 ? list.length : at, 1, saved);
      if (server.lost) {
        server.lost = false;
        return route.abort();
      }
      return json(saved);
    }
    if (pathname.endsWith('/editions/a1'))
      return json({
        id: 'a1',
        bookId: 'b1',
        title: 'A Made-up Voyage',
        format: 'audio',
        files: [],
      });
    if (pathname.endsWith('/editions/a1/audio'))
      return json({
        durationMs: 120_000,
        tracks: [{ index: 0, fileId: 't', url: '/api/v1/x.wav', startMs: 0, durationMs: 120_000 }],
        chapters: [
          { index: 0, title: 'The harbour', startMs: 0, endMs: 60_000 },
          { index: 1, title: 'The open sea', startMs: 60_000, endMs: 120_000 },
        ],
      });
    if (pathname.endsWith('/x.wav')) return answer(route, { body: wav, contentType: 'audio/wav' });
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
        authors: [],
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
  if (path.startsWith('/read/'))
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
const openList = async (page: Page, tab = /Bookmarks/) => {
  await page.getByTestId('chapter-button').click();
  await page.getByRole('radio', { name: tab }).click();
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

test('the player bookmarks the moment, and lists it by the chapters as they are now', async ({
  onTestFinished,
}) => {
  const { page, server } = await open('/listen/a1?at=75000', onTestFinished);
  // (Its chapter's audio was replaced since: it was saved in another chapter.)
  server.bookmarks.push({
    id: 'old',
    editionId: 'a1',
    locator: { editionId: 'a1', audioMs: 5_000 },
    fraction: 5 / 120,
    label: 'A chapter that is gone',
    name: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    changedAt: '2026-01-01T00:00:00.000Z',
  });
  await button(page).click();
  await page.getByRole('button', { name: 'Add name' }).waitFor();
  await label(page, 'Add bookmark');
  expect(server.puts[0]).toMatchObject({
    editionId: 'a1',
    locator: { audioMs: 75_000 },
    fraction: 0.625,
    label: 'The open sea',
  });

  await page.getByRole('button', { name: 'Chapters', exact: true }).click();
  const panel = page.getByRole('dialog', { name: 'A Made-up Voyage' });
  await panel.getByRole('radio', { name: /Bookmarks/ }).click();
  expect(await panel.getByRole('listitem').allTextContents()).toEqual([
    'The harbour0:05',
    'The open sea0:15',
  ]);
  // A dialog over the list: Escape closes only that one.
  await panel.getByRole('button', { name: 'Edit bookmark: The open sea' }).click();
  const dialog = page.getByRole('dialog', { name: 'Bookmark', exact: true });
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'detached' });
  await panel.getByRole('button', { name: 'Edit bookmark: The open sea' }).click();
  await dialog.getByLabel('Name').fill('Land is gone');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await panel.getByText('The open sea · 0:15').waitFor();
  await panel.getByRole('button', { name: 'Edit bookmark: Land is gone' }).click();
  await dialog.getByRole('button', { name: 'Delete' }).click();
  await dialog.waitFor({ state: 'detached' });
  await expect.poll(() => focused(page)).toBe('Bookmarks1');

  await panel.getByRole('button', { name: /^The harbour/ }).click();
  await panel.waitFor({ state: 'detached' });
  await expect.poll(() => page.getByTestId('pos').textContent()).toBe('0:05');
}, 60_000);

const bar = (page: Page) => page.getByRole('toolbar', { name: 'Selected text' });
const highlightDialog = (page: Page) =>
  page.getByRole('dialog', { name: 'Highlight', exact: true });
/** What is selected on the page of the book. */
const selection = (page: Page) =>
  Promise.all(
    page.frames().map((f) => f.evaluate(() => getSelection()?.toString()).catch(() => '')),
  ).then((all) => all.join(''));
/** Until the page shows this many highlights. (They are in a closed shadow root.) */
const drawn = (page: Page, n: number) =>
  page.waitForFunction((n) => {
    const view = document.querySelector('foliate-view') as any;
    const [shown] = view.renderer.getContents();
    return shown.overlayer.element.querySelectorAll('[data-highlight]').length === n;
  }, n);

test('select text and pick a colour, then give it a note', async ({ onTestFinished }) => {
  const { page, server } = await open('/read/e1', onTestFinished);
  await page.mouse.dblclick(400, 300);
  const word = (await selection(page)).trim();
  expect(word).toMatch(/^[\w-]+$/);
  // Beside the text, for a mouse.
  const box = (await bar(page).boundingBox())!;
  expect(Math.abs(box.y - 300)).toBeLessThan(100);
  expect(await bar(page).getByRole('button').count()).toBe(6);
  await bar(page).getByRole('button', { name: 'Pink' }).click();
  await bar(page).waitFor({ state: 'detached' });
  expect(await selection(page)).toBe('');
  expect(server.puts).toHaveLength(1);
  expect(server.puts[0]).toMatchObject({ editionId: 'e1', text: word, color: 'pink', note: null });
  expect(server.puts[0]!.locator.cfi).toMatch(/^epubcfi\([^,]+,[^,]+,[^,]+\)$/);

  // A click on it opens it, and Escape leaves it as it was.
  const dialog = highlightDialog(page);
  await drawn(page, 1);
  await page.mouse.click(400, 300);
  await dialog.waitFor();
  expect(await dialog.getByRole('radio', { name: 'Pink' }).getAttribute('aria-checked')).toBe(
    'true',
  );
  await dialog.getByLabel('Note').fill('  Remember this  ');
  await dialog.getByRole('radio', { name: 'Blue' }).click();
  server.lost = true;
  await dialog.getByRole('button', { name: 'Save' }).click();
  await dialog
    .getByText('Can’t save the highlight. Check your connection and try again.')
    .waitFor();
  expect(await dialog.getByLabel('Note').inputValue()).toBe('  Remember this  ');
  // They type on. The change without an answer goes again as it was, and then the new text.
  await dialog.getByLabel('Note').fill('Remember this today');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await dialog.waitFor({ state: 'detached' });
  const [, lost, again, last] = server.puts;
  expect(lost).toMatchObject({ color: 'blue', note: 'Remember this', baseVersion: 1 });
  expect(again).toEqual(lost);
  expect(last).toMatchObject({ note: 'Remember this today', baseVersion: 2 });
  expect(last!.changeId).not.toBe(lost!.changeId);
}, 60_000);

test('the list has them in book order; one goes and comes back', async ({ onTestFinished }) => {
  const { page, server } = await open('/read/e1', onTestFinished);
  await page.mouse.dblclick(400, 300);
  await bar(page).getByRole('button', { name: 'Note' }).click();
  const dialog = highlightDialog(page);
  expect(await dialog.getByRole('button', { name: 'Delete' }).count()).toBe(0);
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await dialog.waitFor({ state: 'detached' });
  expect(server.puts).toEqual([]);

  await farAway(page);
  await page.waitForTimeout(800); // until the scrolling ends: what is selected has to stay in view
  await page.mouse.dblclick(400, 300);
  await bar(page).getByRole('button', { name: 'Orange' }).click();
  await bar(page).waitFor({ state: 'detached' });
  for (let i = 0; i < 6; i++) await page.keyboard.press('PageUp');
  await page.waitForTimeout(800);
  await page.mouse.dblclick(400, 300);
  await bar(page).getByRole('button', { name: 'Note' }).click();
  await dialog.getByLabel('Note').fill('The first one');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await dialog.waitFor({ state: 'detached' });

  const panel = await openList(page, /Highlights/);
  await expect.poll(() => panel.getByRole('listitem').count()).toBe(2);
  const first = panel.getByRole('listitem').first();
  expect(await first.textContent()).toMatch(/The first one.*One · \d+%$/);
  await first.getByRole('button', { name: /^Edit highlight:/ }).click();
  await dialog.getByRole('button', { name: 'Delete' }).click();
  await dialog.waitFor({ state: 'detached' });
  await expect.poll(() => panel.getByRole('listitem').count()).toBe(1);
  await expect.poll(() => focused(page)).toBe('Highlights1');
  await page.getByText('Highlight deleted.').waitFor();
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect.poll(() => panel.getByRole('listitem').count()).toBe(2);
  const [, before, again] = server.puts;
  expect(again).toMatchObject({ note: 'The first one', color: 'yellow', baseVersion: null });
  expect(again!.id).not.toBe(before!.id);
  expect(again!.createdAt).toBe(before!.createdAt);

  // The last one is far from here.
  const place = () => page.getByTestId('reader-footer').textContent();
  const here = await place();
  await panel.getByRole('listitem').last().getByRole('button').first().click();
  await panel.waitFor({ state: 'detached' });
  await expect.poll(place).not.toBe(here);
}, 60_000);

test('on a touch screen the bar is at the bottom', async ({ onTestFinished }) => {
  const { page, server } = await open(
    '/read/e1',
    onTestFinished,
    { width: 390, height: 800 },
    true,
  );
  const frame = page.frames().at(-1)!;
  await frame.evaluate(() => {
    const p = document.querySelector('p')!.firstChild!;
    getSelection()!.setBaseAndExtent(p, 0, p, 9);
  });
  await bar(page).waitFor();
  const box = (await bar(page).boundingBox())!;
  expect(box.y).toBeGreaterThan(600);
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(390);
  // (With read-along there are headphones too.)
  await bar(page).getByRole('button', { name: 'Listen from here' }).waitFor();
  server.lost = true;
  await bar(page).getByRole('button', { name: 'Blue' }).tap();
  const message = page.getByText('Can’t save the highlight. Check your connection and try again.');
  // Above the bar, not over it.
  await expect.poll(async () => (await message.boundingBox())!.y).toBeLessThan(box.y - 30);
  await bar(page).getByRole('button', { name: 'Yellow' }).tap();
  await bar(page).waitFor({ state: 'detached' });
  // One highlight, though it was tapped twice.
  expect(server.puts.map((p) => p.color)).toEqual(['blue', 'blue', 'yellow']);
  expect(server.highlights).toHaveLength(1);
  expect(server.highlights[0]).toMatchObject({ text: 'Paragraph', color: 'yellow' });
}, 60_000);

test('a PDF has highlights too', async ({ onTestFinished }) => {
  const { page, server } = await open('/read/p1', onTestFinished);
  await page.keyboard.press('ArrowRight');
  await page.getByTestId('reader-footer').getByText('Page 2 of').waitFor();
  const word = page.locator('.page[data-page="2"] .text span').filter({ hasText: 'Line 3 of' });
  const { x, y, height } = (await word.boundingBox())!;
  const at = [x + 8, y + height / 2] as const;
  await page.mouse.dblclick(...at);
  await bar(page).waitFor();
  // Beside the text, and there is nothing to listen to.
  expect(Math.abs((await bar(page).boundingBox())!.y - y)).toBeLessThan(100);
  expect(await bar(page).getByRole('button').count()).toBe(5);
  server.lost = true;
  await bar(page).getByRole('button', { name: 'Blue' }).click();
  await page.getByText('Can’t save the highlight.', { exact: false }).waitFor();
  // Pressing the bar left the text selected, so they can try again.
  await bar(page).getByRole('button', { name: 'Blue' }).click();
  await bar(page).waitFor({ state: 'detached' });
  expect(await selection(page)).toBe('');
  expect(server.highlights).toHaveLength(1);
  expect(server.highlights[0]).toMatchObject({
    editionId: 'p1',
    text: 'Line',
    color: 'blue',
    label: 'Page 2',
    after: expect.stringMatching(/^ 3 of page 2, /),
    locator: { page: 2, areas: [{ x: expect.any(Number) }] },
  });

  await page.locator('[data-highlight]').waitFor({ state: 'attached' });
  await page.mouse.click(...at);
  const dialog = highlightDialog(page);
  await dialog.getByText('Page 2', { exact: true }).waitFor();
  await dialog.getByLabel('Note').fill('Look this up');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await dialog.waitFor({ state: 'detached' });
  await page.locator('[data-highlight] [data-part="note"]').waitFor({ state: 'attached' });

  await page.keyboard.press('End');
  await page.getByTestId('reader-footer').getByText('Page 12 of').waitFor();
  const panel = await openList(page, /Highlights/);
  await panel.getByRole('button', { name: /^Line.*Look this up.*Page 2$/ }).click();
  await page.getByTestId('reader-footer').getByText('Page 2 of').waitFor();
}, 60_000);

/** As the server has it when the ebook it was made in was deleted. */
const moved = (id: string, editionId: string, text: string, locator: object) => ({
  id,
  editionId,
  text,
  locator,
  before: null,
  after: null,
  fraction: 0.9,
  label: 'Somewhere',
  color: 'pink',
  note: `Note ${id}`,
  createdAt: '2025-01-01T00:00:00.000Z',
  changedAt: '2025-01-01T00:00:00.000Z',
  version: 1,
  moved: 'unchecked',
});

test('highlights from a deleted ebook get their place in this one', async ({ onTestFinished }) => {
  const { page, server } = await open('/read/e1', onTestFinished);
  const areas = [{ x: 0, y: 0, width: 1, height: 1 }];
  server.highlights.push(
    moved('a', 'e1', '“Paragraph 1. Some made-up words.”', { page: 7, areas }),
    moved('b', 'e1', 'Nobody wrote this.', { cfi: 'epubcfi(/6/2!/4/2,/1:0,/1:9)' }),
  );
  await page.reload();
  await page.getByTestId('reader-footer').getByText('of book').waitFor();
  await drawn(page, 1);
  expect(server.highlights).toMatchObject([
    { id: 'a', locator: { cfi: expect.stringMatching(/^epubcfi\(/) }, label: 'One' },
    { id: 'b', moved: 'not_found', fraction: 0.9 },
  ]);
  const panel = await openList(page, /Highlights/);
  await panel.getByText(/^One · \d%$/).waitFor();
  await panel.getByRole('button', { name: /^Nobody.*Note b.*Can’t find this text in/ }).click();
  await expect
    .poll(() => page.getByTestId('reader-footer').textContent())
    .toMatch(/(8\d|9\d|100)% of book/);
  expect(server.puts).toEqual([]);
}, 60_000);

test('also in a PDF', async ({ onTestFinished }) => {
  const { page, server } = await open('/read/p1', onTestFinished);
  const cfi = 'epubcfi(/6/2!/4/2,/1:0,/1:9)';
  server.highlights.push(
    moved('a', 'p1', 'Line 3 of page 2, a sentence', { cfi }),
    moved('b', 'p1', 'Nobody wrote this.', { cfi }),
  );
  await page.reload();
  const panel = await openList(page, /Highlights/);
  await panel.getByRole('button', { name: /^Nobody.*Can’t find this text in/ }).click();
  await page
    .getByTestId('reader-footer')
    .getByText(/Page 1[12] of/)
    .waitFor();
  expect(server.highlights[0]).toMatchObject({ locator: { page: 2 }, label: 'Page 2' });
  expect(server.highlights[0]).not.toHaveProperty('moved');
}, 60_000);
