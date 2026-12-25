import { chromium, type Browser } from 'playwright-core';
import { createServer, type ViteDevServer } from 'vite-plus';
import { afterAll, beforeAll, expect, test } from 'vite-plus/test';
import { answer } from './answer';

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
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM || chromium.executablePath(),
  });
}, 30_000);

afterAll(async () => {
  await browser?.close();
  await server?.close();
});

async function openInvitation({
  link = first,
  refusedCode,
}: { link?: string | null; refusedCode?: string } = {}) {
  const page = await browser.newPage();
  const looked: string[] = [];
  const accepted: string[] = [];
  await page.route('**/api/v1/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/auth/invitation')) {
      const { code } = route.request().postDataJSON();
      looked.push(code);
      return code === refusedCode
        ? answer(route, {
            status: 400,
            json: {
              error: {
                code: 'bad_code',
                message: 'This invitation is wrong, used, deleted or expired.',
              },
            },
          })
        : answer(route, { json: details });
    }
    if (path.endsWith('/auth/invitation/accept')) {
      accepted.push(route.request().postDataJSON().code);
      return answer(route, { json: { user: { name: details.name } } });
    }
    return answer(route, { status: 401, json: {} });
  });
  await page.goto(link ? `${url}#${link}` : url);
  await page.waitForURL(url);
  return { page, looked, accepted };
}

test('the invitation is ready after a reload and is used only after confirmation', async () => {
  const { page, looked, accepted } = await openInvitation();
  try {
    const code = page.getByLabel('Invitation code');
    await page.reload();
    const next = page.getByRole('button', { name: 'Continue', exact: true });
    await next.waitFor();
    expect(await code.count()).toBe(0);
    expect(looked).toEqual([]);
    expect(accepted).toEqual([]);
    expect(await page.evaluate((k) => localStorage.getItem(k), key)).toBeNull();

    await next.click();
    await page.getByRole('heading', { name: 'Create your account' }).waitFor();
    expect(looked).toEqual([first]);
    expect(accepted).toEqual([]);
    await page.getByLabel('Password').fill('fictional-password');
    await page.getByRole('button', { name: 'Create account' }).click();
    await page.waitForURL('**/welcome');
    expect(accepted).toEqual([first]);
    expect(await page.evaluate((k) => sessionStorage.getItem(k), key)).toBeNull();
  } finally {
    await page.close();
  }
}, 30_000);

test('a new link replaces the pending code and a refused code is forgotten on reload', async () => {
  const { page, looked } = await openInvitation({ refusedCode: second });
  try {
    await page.evaluate((code) => (location.hash = code), second);
    await page.waitForURL(url);
    await page.reload();
    await page.getByRole('button', { name: 'Continue', exact: true }).click();
    await page
      .getByRole('alert')
      .getByText('This invitation is wrong, used, deleted or expired.')
      .waitFor();
    expect(looked).toEqual([second]);
    const code = page.getByLabel('Invitation code');
    expect(await code.inputValue()).toBe(second);
    expect(await page.evaluate((k) => sessionStorage.getItem(k), key)).toBeNull();
    await page.reload();
    expect(await code.inputValue()).toBe('');
    await page.goBack();
    expect(page.url()).toBe(url);
  } finally {
    await page.close();
  }
}, 30_000);

test('a mistyped code stays in the field so it can be corrected', async () => {
  const typo = 'ABCD-EFGH-JKMM';
  const { page, looked } = await openInvitation({ link: null, refusedCode: typo });
  try {
    const code = page.getByLabel('Invitation code');
    const next = page.getByRole('button', { name: 'Continue', exact: true });
    await code.fill(typo);
    await next.click();
    await page
      .getByRole('alert')
      .getByText('This invitation is wrong, used, deleted or expired.')
      .waitFor();
    expect(await code.inputValue()).toBe(typo);
    expect(await page.evaluate((k) => sessionStorage.getItem(k), key)).toBeNull();

    await code.press('End');
    await code.press('Backspace');
    await code.press('N');
    await next.click();
    await page.getByRole('heading', { name: 'Create your account' }).waitFor();
    expect(looked).toEqual([typo, first]);
  } finally {
    await page.close();
  }
}, 30_000);
