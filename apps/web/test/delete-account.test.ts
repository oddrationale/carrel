import { chromium, type Browser } from 'playwright-core';
import { createServer, type ViteDevServer } from 'vite-plus';
import { afterAll, beforeAll, expect, test } from 'vite-plus/test';
import { answer } from './answer';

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

async function open(role: 'owner' | 'member') {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  page.setDefaultTimeout(8_000);
  const server = { lately: false, gone: false };
  await page.route('**/api/v1/**', async (route) => {
    const { pathname } = new URL(route.request().url());
    const json = (body: unknown, status = 200) => answer(route, { status, json: body });
    const no = (code: string, message: string, status: number) =>
      json({ error: { code, message } }, status);
    // (The live updates: nothing happens.)
    if (pathname.endsWith('/events')) return;
    if (pathname.endsWith('/status')) return json({ setupNeeded: false, serverName: 'Carrel' });
    if (server.gone) return no('unauthorized', 'Sign in.', 401);
    if (pathname.endsWith('/me') && route.request().method() === 'DELETE') {
      if (!server.lately) return no('sign_in_again', 'Sign out, then sign back in.', 403);
      server.gone = true;
      return json({ ok: true });
    }
    if (pathname.endsWith('/me'))
      return json({
        user: {
          id: '00000000-0000-4000-8000-000000000001',
          name: 'Jo',
          email: 'jo@example.test',
          role,
        },
      });
    if (pathname.endsWith('/auth/devices')) return json({ items: [] });
    return json({}, 404);
  });
  await page.goto(`${url}/settings/devices`);
  await page.getByRole('heading', { name: 'Devices and password' }).waitFor();
  return { page, server, close: () => context.close() };
}

test('a member can delete their account, and is asked first', async () => {
  const { page, server, close } = await open('member');
  try {
    const row = page.getByTestId('delete-account');
    const dialog = page.getByRole('dialog', { name: 'Permanently delete your account?' });
    await row.click();
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await dialog.waitFor({ state: 'detached' });

    await row.click();
    await dialog.getByRole('button', { name: 'Delete account' }).click();
    await page.getByText('Sign out, then sign back in.').waitFor();
    expect(new URL(page.url()).pathname).toBe('/settings/devices');

    server.lately = true;
    await row.click();
    await dialog.getByRole('button', { name: 'Delete account' }).click();
    await page.waitForURL('**/login*');
  } finally {
    await close();
  }
}, 30_000);

test('the admin isn’t offered it', async () => {
  const { page, close } = await open('owner');
  try {
    await page.getByTestId('change-password').waitFor();
    expect(await page.getByTestId('delete-account').count()).toBe(0);
  } finally {
    await close();
  }
}, 30_000);
