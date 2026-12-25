import { chromium, type Browser } from 'playwright-core';
import { createServer, type ViteDevServer } from 'vite-plus';
import { afterAll, beforeAll, expect, test } from 'vite-plus/test';
import { answer } from './answer';
import { epub } from './epub';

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

test('holds the screen on while the book is open and someone is there', async ({
  onTestFinished,
}) => {
  const context = await browser.newContext();
  onTestFinished(() => context.close());
  const page = await context.newPage();
  page.setDefaultTimeout(8_000);
  await page.clock.install();
  // A stand-in for the browser's wake lock that remembers the locks asked for.
  await page.addInitScript(() => {
    const locks: { released: boolean; release(): Promise<void> }[] = [];
    Object.assign(window, { locks });
    Object.defineProperty(navigator, 'wakeLock', {
      value: {
        request: async () => {
          const lock = {
            released: false,
            release: async () => void (lock.released = true),
          };
          locks.push(lock);
          return lock;
        },
      },
    });
  });
  await page.route('**/api/v1/**', async (route) => {
    const { pathname } = new URL(route.request().url());
    const json = (body: unknown, status = 200) => answer(route, { status, json: body });
    if (pathname.endsWith('/events')) return;
    if (pathname.endsWith('/me'))
      return json({ user: { id: 'u', name: 'Sam', email: 'sam@example.test', role: 'member' } });
    if (pathname.endsWith('/status'))
      return json({ serverName: 'Carrel', version: '9.9.9', setupNeeded: false, apiLevel: 30 });
    if (pathname.endsWith('/editions/e1'))
      return json({
        id: 'e1',
        bookId: 'b1',
        title: 'A Made-up Voyage',
        format: 'epub',
        files: [{ id: 'f', name: 'x.epub', mime: 'application/epub+zip', url: '/api/v1/x.epub' }],
      });
    if (pathname.endsWith('/x.epub'))
      return answer(route, { body: epub(), contentType: 'application/epub+zip' });
    if (pathname.endsWith('/progress/e1')) return json(null);
    return json({ error: { code: 'not_found', message: 'Not found' } }, 404);
  });

  const held = (n: number) =>
    expect
      .poll(
        () =>
          page.evaluate(() => {
            const { locks } = window as unknown as { locks: { released: boolean }[] };
            return locks.filter((l) => !l.released).length;
          }),
        { timeout: 8_000 },
      )
      .toBe(n);
  const visibility = (state: 'hidden' | 'visible') =>
    page.evaluate((s) => {
      Object.defineProperty(document, 'visibilityState', { value: s, configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
    }, state);
  await page.goto(`${url}/read/e1`);
  await page.getByTestId('reader-footer').getByText('of book').waitFor();
  await held(1);

  await page.clock.fastForward('09:00');
  await held(1);
  await page.clock.fastForward('02:00');
  await held(0);
  // A touch in the book, which is in a frame: the page around it doesn't hear of it.
  const box = (await page.getByTestId('reader-host').boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + 40);
  await held(1);

  await visibility('hidden');
  await held(0);
  await visibility('visible');
  await held(1);

  // The browser let go by itself: the next key asks again.
  await page.evaluate(() =>
    (window as unknown as { locks: { release(): void }[] }).locks.at(-1)!.release(),
  );
  await page.keyboard.press('ArrowDown');
  await held(1);

  await page.getByRole('button', { name: 'Back to book' }).click();
  await held(0);
}, 60_000);
