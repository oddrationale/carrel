import { chromium, type Browser } from 'playwright-core';
import { createServer, type ViteDevServer } from 'vite-plus';
import { afterAll, beforeAll, expect, test } from 'vite-plus/test';

const first = 'ABCD-EFGH-JKMN';
const second = 'PQRS-TUVW-XYZ2';
const key = 'carrel.invitation';
const details = {
  serverName: 'Carrel',
  name: 'Robin Example',
  email: 'robin@example.test',
  emailNeedsNoCode: true,
  password: true,
  canSend: false,
};

let browser: Browser;
let server: ViteDevServer;
let url: string;

beforeAll(async () => {
  server = await createServer({ server: { host: '127.0.0.1', port: 0, ws: false } });
  await server.listen();
  const address = server.httpServer!.address();
  if (!address || typeof address === 'string') throw new Error('The test server did not start');
  url = `http://127.0.0.1:${address.port}/invite`;
  browser = await chromium.launch({ args: ['--no-sandbox'] });
}, 30_000);

afterAll(async () => {
  await browser?.close();
  await server?.close();
});

async function openInvitation(refused = false) {
  const page = await browser.newPage();
  const looked: string[] = [];
  const accepted: string[] = [];
  await page.route('**/api/v1/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/auth/invitation')) {
      looked.push(route.request().postDataJSON().code);
      return refused
        ? route.fulfill({
            status: 400,
            json: { error: { code: 'bad_code', message: 'That invitation doesn’t work.' } },
          })
        : route.fulfill({ json: details });
    }
    if (path.endsWith('/auth/invitation/accept')) {
      accepted.push(route.request().postDataJSON().code);
      return route.fulfill({ json: { user: { name: details.name } } });
    }
    return route.fulfill({ status: 401, json: {} });
  });
  await page.goto(`${url}#${first}`);
  await page.waitForURL(url);
  return { page, looked, accepted };
}

test('the invitation is ready after a reload and is used only after confirmation', async () => {
  const { page, looked, accepted } = await openInvitation();
  try {
    const code = page.getByLabel('Code from your invitation');
    await page.reload();
    const next = page.getByRole('button', { name: 'Continue', exact: true });
    await next.waitFor();
    expect(await code.count()).toBe(0);
    expect(looked).toEqual([]);
    expect(accepted).toEqual([]);
    expect(await page.evaluate((k) => localStorage.getItem(k), key)).toBeNull();

    await next.click();
    await page.getByRole('heading', { name: 'Make your library' }).waitFor();
    expect(looked).toEqual([first]);
    expect(accepted).toEqual([]);
    await page.getByLabel('Choose a password').fill('fictional-password');
    await page.getByRole('button', { name: 'Make my library' }).click();
    await page.waitForURL('**/welcome');
    expect(accepted).toEqual([first]);
    expect(await page.evaluate((k) => sessionStorage.getItem(k), key)).toBeNull();
  } finally {
    await page.close();
  }
}, 30_000);

test('a new link replaces the pending code and a refused code is cleared', async () => {
  const { page, looked } = await openInvitation(true);
  try {
    await page.evaluate((code) => (location.hash = code), second);
    await page.waitForURL(url);
    await page.reload();
    await page.getByRole('button', { name: 'Continue', exact: true }).click();
    await page.getByRole('alert').getByText('That invitation doesn’t work.').waitFor();
    expect(looked).toEqual([second]);
    expect(await page.getByLabel('Code from your invitation').inputValue()).toBe('');
    expect(await page.evaluate((k) => sessionStorage.getItem(k), key)).toBeNull();
    await page.goBack();
    expect(page.url()).toBe(url);
  } finally {
    await page.close();
  }
}, 30_000);
