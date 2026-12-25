import { chromium, type Browser, type BrowserContextOptions } from 'playwright-core';
import { createServer, type ViteDevServer } from 'vite-plus';
import { afterAll, beforeAll, expect, test } from 'vite-plus/test';
import { answer } from './answer';

// Made-up people: Jo runs the server, Sam keeps two files to themselves in books that stay, Lee none.
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const person = (n: number, name: string, over: Record<string, unknown> = {}) => ({
  id: id(n),
  name,
  email: `${name.toLowerCase()}@example.test`,
  role: 'member',
  emailConfirmed: true,
  sizeBytes: 5_000_000,
  ...over,
});
const people = [
  person(1, 'Jo', { role: 'owner' }),
  person(2, 'Sam', { onlyTheirs: { files: 2, sizeBytes: 3 * 1024 * 1024 } }),
  person(3, 'Lee'),
];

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

async function open(options: BrowserContextOptions = {}) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, ...options });
  const page = await context.newPage();
  page.setDefaultTimeout(8_000);
  await page.route('**/api/v1/**', async (route) => {
    const { pathname } = new URL(route.request().url());
    const json = (body: unknown, status = 200) => answer(route, { status, json: body });
    // (The live updates: nothing happens.)
    if (pathname.endsWith('/events')) return;
    if (pathname.endsWith('/me'))
      return json({ user: { id: id(1), name: 'Jo', email: 'jo@example.test', role: 'owner' } });
    if (pathname.endsWith('/settings'))
      return json({ newCardsPerDay: 20, theme: 'system', timeZone: 'UTC' });
    if (pathname.endsWith('/people')) return json({ people, invitations: [], canSend: false });
    if (pathname.endsWith('/jobs')) return json({ items: [] });
    return json({}, 404);
  });
  await page.goto(`${url}/settings/people`);
  return { page, close: () => context.close() };
}

test('removing someone says how much goes that only they can open, and never which', async () => {
  const { page, close } = await open();
  try {
    for (const [name, line] of [
      [
        'Sam',
        'Sam also has 2 files (3 MB) that only they can open, in books that stay. Those are deleted for good too.',
      ],
      ['Lee', null],
    ] as const) {
      await page.getByRole('button', { name: `Options for ${name}` }).click();
      await page.getByRole('menuitem', { name: /Remove/ }).click();
      const dialog = page.getByRole('dialog', { name: `Remove ${name}?` });
      await dialog.getByText('After that, their account').waitFor();
      if (line) expect(await dialog.getByTestId('only-theirs').innerText()).toBe(line);
      else expect(await dialog.getByTestId('only-theirs').count()).toBe(0);
      await dialog.getByRole('button', { name: 'Keep them' }).click();
      await dialog.waitFor({ state: 'detached' });
    }
  } finally {
    await close();
  }
}, 30_000);
