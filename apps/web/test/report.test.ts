import { REPORT_PAGES, reportPage } from '@carrel/shared';
import { chromium, type Browser } from 'playwright-core';
import { createServer, type ViteDevServer } from 'vite-plus';
import { afterAll, beforeAll, expect, test } from 'vite-plus/test';
import { answer } from './answer';

test('only the kind of page goes along with a report, never its address', () => {
  const id = '00000000-0000-4000-8000-000000000001';
  for (const [path, kind] of [
    ['/', 'Library'],
    [`/books/${id}`, 'Book'],
    ['/books', 'Library'],
    [`/book/${id}`, 'Book'],
    [`/books/${id}/notes/${id}`, 'Notes'],
    [`/read/${id}`, 'Reader'],
    [`/reader/${id}`, 'Reader'],
    [`/listen/${id}`, 'Player'],
    ['/study', 'Study'],
    [`/study/decks/${id}`, 'Study'],
    ['/study/review', 'Review'],
    ['/settings/sources', 'Upload books'],
    ['/settings/attention', 'Upload books'],
    ['/trash', 'Trash'],
    [`/anything/${id}`, 'Other'],
  ] as const) {
    expect(reportPage(path), path).toBe(kind);
    expect(REPORT_PAGES).toContain(reportPage(path));
  }
  // On the way to the form: the page before these counts.
  for (const path of ['/settings', '/settings/report', '/settings/reports', '/report'])
    expect(reportPage(path), path).toBeUndefined();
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

test('sends what the screen shows, and keeps the text when it can’t', async () => {
  const page = await browser.newPage();
  page.setDefaultTimeout(8_000);
  const sent: unknown[] = [];
  let reachable = false;
  try {
    await page.route('**/api/v1/**', async (route) => {
      const { pathname } = new URL(route.request().url());
      const json = (body: unknown, status = 200) => answer(route, { status, json: body });
      if (pathname.endsWith('/events')) return;
      if (pathname.endsWith('/me'))
        return json({ user: { id: 'u', name: 'Sam', email: 'sam@example.test', role: 'member' } });
      if (pathname.endsWith('/status'))
        return json({ serverName: 'Carrel', version: '9.9.9', setupNeeded: false, apiLevel: 30 });
      if (pathname.endsWith('/settings'))
        return json({ newCardsPerDay: 20, theme: 'system', timeZone: 'UTC' });
      if (pathname.endsWith('/uploads'))
        return json({ id: '00000000-0000-4000-8000-000000000009', name: 'x.png', sizeBytes: 8 });
      if (pathname.endsWith('/reports')) {
        if (!reachable) return route.abort('internetdisconnected');
        sent.push(route.request().postDataJSON());
        return json({ ok: true });
      }
      return json({}, 404);
    });
    await page.goto(`${url}/settings/report`);
    const field = page.getByLabel('What went wrong?');
    await field.fill('The page is blank.');
    await page.getByTestId('report-file').setInputFiles({
      name: 'x.png',
      mimeType: 'image/png',
      buffer: Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==',
        'base64',
      ),
    });
    await page.getByRole('button', { name: 'Remove screenshot' }).waitFor();
    await page.getByTestId('also-sent').getByText('9.9.9').waitFor();

    await page.getByRole('button', { name: 'Send' }).click();
    await page.getByRole('alert').getByText('Can’t reach the server.').waitFor();
    expect(await field.inputValue()).toBe('The page is blank.');

    reachable = true;
    await page.getByRole('button', { name: 'Send' }).click();
    await page.getByText('Report sent.').waitFor();
    expect(sent).toEqual([
      {
        text: 'The page is blank.',
        page: 'Settings',
        system: expect.stringContaining(' on '),
        appVersion: expect.stringMatching(/^\d+\.\d+\.\d+/),
        screenshot: '00000000-0000-4000-8000-000000000009',
      },
    ]);
  } finally {
    await page.close();
  }
}, 30_000);
