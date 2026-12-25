import { createServer, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { chromium, type Browser } from 'playwright-core';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vite-plus/test';
import { startGuard, type Guard } from '../src/live/guard.js';
import { inTab, Problems } from '../src/live/walk.js';

const ID = '11111111-2222-3333-4444-555555555555';
const PAGE = `<!doctype html><title>t</title><script src="/theme.js"></script>
<script type="module" src="/assets/index-abc.js"></script>`;
const APP = `new EventSource('/api/v1/events');
fetch('/api/v1/books/${ID}?k=secret');
fetch('/api/v1/progress/${ID}?t=secret', { method: 'PUT', body: '{}' });
fetch('/api/v1/home?q=secret').then(() => fetch('/api/v1/me?t=secret'));`;

let upstream: Server;
let guard: Guard;
let browser: Browser;
/** What the server doesn't answer. */
let silent: string;
let seen: string[];

beforeAll(async () => {
  upstream = createServer((req, res: ServerResponse) => {
    seen.push(req.method!);
    const path = req.url!.split('?')[0]!;
    if (path === silent) return;
    const type = path.endsWith('.js') ? 'text/javascript' : 'text/html';
    if (path === '/api/v1/events')
      return void res.writeHead(200, { 'content-type': 'text/event-stream' }).write(': hello\n\n');
    res.writeHead(path.startsWith('/api/v1/books/') ? 502 : 200, { 'content-type': type });
    res.end(path === '/' ? PAGE : path.startsWith('/assets/') ? APP : '');
  });
  await new Promise<void>((done) => upstream.listen(0, '127.0.0.1', done));
});
beforeEach(async () => {
  seen = [];
  guard = await startGuard(`http://localhost:${(upstream.address() as AddressInfo).port}`);
  browser = await chromium.launch({
    ...guard.browserOptions,
    executablePath: process.env.CHROMIUM || chromium.executablePath(),
  });
});
afterEach(async () => {
  await browser.close();
  await guard.close();
});
afterAll(async () => {
  upstream.closeAllConnections();
  await new Promise((done) => upstream.close(done));
});

/** Waits for something that never shows. */
const look = () =>
  inTab(
    { browser, base: guard.url, shot: async () => {} },
    new Problems(),
    'page',
    async (page) => {
      await page.goto(guard.url, { waitUntil: 'commit', timeout: 1500 });
      await page
        .locator('#never')
        .waitFor({ timeout: 1500 })
        .catch(() => {
          throw new Error('It didn’t open.');
        });
      return '';
    },
  );

it('says which requests were open or failed, without ids and queries', async () => {
  silent = '/api/v1/me';
  const { ok, detail } = await look();
  expect(ok).toBe(false);
  expect(detail).toMatch(
    /^It didn’t open\. The app’s script had loaded\. Still open: GET \/api\/v1\/me \(\d\.\d s\)\. Failed: GET \/api\/v1\/books\/:id \(502\)\.$/,
  );
  // It only listens: the guard still lets nothing through that saves.
  expect(new Set(seen)).toEqual(new Set(['GET']));
  expect(guard.refused.get('PUT /api/v1/progress/:id')).toBe(1);
});

it('says when the app’s own script is what was missing', async () => {
  silent = '/assets/index-abc.js';
  expect((await look()).detail).toMatch(
    /The app’s script hadn’t loaded\. Still open: GET \/assets\/index-abc\.js \(\d\.\d s\)\. Failed: nothing\.$/,
  );
});

it('says when not even the page came', async () => {
  silent = '/';
  const { detail } = await look();
  expect(detail).toMatch(/The app’s script wasn’t asked for\. Still open: GET \/ \(/);
});
