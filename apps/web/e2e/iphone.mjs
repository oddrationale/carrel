// Carrel web on an iPhone, as far as Playwright's WebKit can tell: every screen at an iPhone's size, with
// a stand-in for the notch and the home indicator, checked for things under them, sideways scrolling and
// text fields that make iOS zoom in.
//
//   BASE=http://localhost:3000 node apps/web/e2e/iphone.mjs
//
// It needs Playwright's WebKit (`playwright-core install webkit`), which `mise run setup` leaves out: it is
// large and wants system libraries that only Ubuntu has. This is not Safari: it can't show the real safe areas,
// the lock screen, sound in the background, the keyboard or iOS's own gestures. Those need a real iPhone.
//
// Env: EMAIL, PASSWORD, OUT (default <repo>/data/iphone-shots), PLAYWRIGHT_CORE, WEBKIT (another WebKit to
// run), ONLY=<substring>.
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { webkit, devices } = require(process.env.PLAYWRIGHT_CORE ?? 'playwright-core');
const here = path.dirname(fileURLToPath(import.meta.url));
const BASE = process.env.BASE ?? 'http://localhost:3000';
const OUT = process.env.OUT ?? path.resolve(here, '../../../data/iphone-shots');
const ONLY = process.env.ONLY;
mkdirSync(OUT, { recursive: true });

const browser = await webkit.launch({ executablePath: process.env.WEBKIT });
const phone = devices['iPhone 15'];
const login = await browser.newContext();
const res = await login.request.post(`${BASE}/api/v1/auth/login`, {
  data: {
    email: process.env.EMAIL ?? 'owner@carrel.local',
    password: process.env.PASSWORD ?? 'carrel-dev-password',
    kind: 'web',
    deviceName: 'e2e',
  },
});
if (!res.ok()) throw new Error(`login failed: ${res.status()}`);
const storageState = await login.storageState();
const books = (await (await login.request.get(`${BASE}/api/v1/books?limit=50`)).json()).items;
// WebKit doesn't send Secure cookies to http://localhost.
for (const c of storageState.cookies) c.secure = false;
const editions = [];
for (const b of books) {
  const book = await (await login.request.get(`${BASE}/api/v1/books/${b.id}`)).json();
  for (const e of book.editions ?? []) editions.push({ ...e, bookId: b.id });
}
const ebook = editions.find((e) => e.kind === 'ebook');
const audio = editions.find((e) => e.kind === 'audiobook');

const TALL = { w: 393, h: 852, top: 59, right: 0, bottom: 34, left: 0 };
const WIDE = { w: 852, h: 393, top: 0, right: 59, bottom: 21, left: 59 };
const problems = [];

async function open(size, dark, signedIn = true) {
  const context = await browser.newContext({
    ...phone,
    viewport: { width: size.w, height: size.h },
    screen: { width: size.w, height: size.h },
    colorScheme: dark ? 'dark' : 'light',
    storageState: signedIn ? storageState : undefined,
  });
  await context.addInitScript((s) => {
    if (window.top !== window) return;
    const setInsets = () => {
      if (!document.documentElement) return false;
      for (const side of ['top', 'right', 'bottom', 'left'])
        document.documentElement.style.setProperty(`--safe-${side}`, `${s[side]}px`);
      return true;
    };
    // (WebKit runs this before there is an <html>.)
    if (!setInsets())
      new MutationObserver((_, o) => setInsets() && o.disconnect()).observe(document, {
        childList: true,
      });
    addEventListener('DOMContentLoaded', () => {
      const tall = s.top > 0;
      for (const css of [
        tall
          ? 'top:11px;left:calc(50% - 63px);width:126px;height:37px'
          : 'left:11px;top:calc(50% - 63px);width:37px;height:126px',
        `bottom:8px;left:calc(50% - ${tall ? 70 : 115}px);width:${tall ? 140 : 230}px;height:5px`,
      ]) {
        const d = document.createElement('div');
        d.setAttribute('aria-hidden', 'true');
        d.style.cssText = `position:fixed;z-index:999;border-radius:20px;background:#888;pointer-events:none;${css}`;
        document.body.append(d);
      }
    });
  }, size);
  const page = await context.newPage();
  page.on('pageerror', (e) => problems.push(`script error: ${e.message}`));
  return page;
}

async function check(page, name, size) {
  const found = await page.evaluate((s) => {
    const out = [];
    const wide = document.documentElement.scrollWidth - innerWidth;
    if (wide > 0) out.push(`scrolls sideways by ${wide}px`);
    for (const el of document.querySelectorAll('button, a[href], input, select, textarea')) {
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height || el.disabled || el.matches('.sr-only-focusable')) continue;
      const mid = { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      if (mid.x < 0 || mid.x > innerWidth || mid.y < 0 || mid.y > innerHeight) continue;
      const hit = document.elementFromPoint(mid.x, mid.y);
      if (!hit || !(el.contains(hit) || hit.contains(el))) continue;
      const what = (el.getAttribute('aria-label') || el.textContent || el.tagName)
        .trim()
        .slice(0, 40);
      // Things that scroll may pass under the home indicator; things that stay put may not.
      let fixed = false;
      for (let p = el; p; p = p.parentElement)
        if (/fixed|sticky/.test(getComputedStyle(p).position)) fixed = true;
      if (r.top < s.top - 1 && (fixed || scrollY === 0)) out.push(`under the notch: ${what}`);
      if (fixed && mid.y > innerHeight - s.bottom) out.push(`under the home indicator: ${what}`);
      if (r.left < s.left - 1 || r.right > innerWidth - s.right + 1)
        if (fixed || !el.closest('.scroller')) out.push(`under the side: ${what}`);
      if (
        el.matches('select, textarea, input:not([type=range], [type=checkbox], [type=radio])') &&
        parseFloat(getComputedStyle(el).fontSize) < 16
      )
        out.push(`iOS zooms in on: ${what}`);
    }
    return [...new Set(out)];
  }, size);
  for (const f of found) problems.push(`${name}: ${f}`);
  await page.screenshot({ path: path.join(OUT, `${name}.png`) });
}

const reading = (p) =>
  p
    .frameLocator('iframe')
    .first()
    .locator('body')
    .waitFor({ timeout: 15_000 })
    .catch(() => {});
const SCREENS = [
  ['library', '/'],
  ['library-search', '/?q=alice'],
  ['hint', '/', (p) => p.getByRole('button', { name: 'Show how' }).click()],
  ['book', `/books/${audio?.bookId}`],
  ['study', '/study'],
  ['settings', '/settings'],
  ['connections', '/settings/connections'],
  ['player', `/listen/${audio?.id}`],
  [
    'player-speed',
    `/listen/${audio?.id}`,
    (p) => p.getByRole('button', { name: /speed/i }).first().click(),
  ],
  ['reader', `/read/${ebook?.id}`, reading],
  [
    'reader-text',
    `/read/${ebook?.id}`,
    async (p) => (await reading(p), await p.getByTestId('aa-button').click()),
  ],
  [
    'reader-search',
    `/read/${ebook?.id}`,
    async (p) => (await reading(p), await p.getByLabel('Search in book').click()),
  ],
];
const jobs = [];
for (const [name, url, then] of SCREENS)
  for (const [suffix, size, dark] of [
    ['', TALL, false],
    ['-dark', TALL, true],
    ['-wide', WIDE, false],
  ])
    jobs.push([name + suffix, url, size, dark, then, true]);
jobs.push(['sign-in', '/login', TALL, false, undefined, false]);
jobs.push(['sign-in-wide', '/login', WIDE, false, undefined, false]);

const todo = jobs.filter(([n]) => !ONLY || n.includes(ONLY));
const total = todo.length;
await Promise.all(
  Array.from({ length: 6 }, async () => {
    for (let job = todo.shift(); job; job = todo.shift()) {
      const [name, url, size, dark, then, signedIn] = job;
      const page = await open(size, dark, signedIn);
      try {
        await page.goto(BASE + url, { waitUntil: 'load' });
        await page.waitForTimeout(900);
        await then?.(page);
        await page.waitForTimeout(500);
        await check(page, name, size);
      } catch (e) {
        problems.push(`${name}: ${String(e.message).split('\n')[0]}`);
      }
      await page.context().close();
    }
  }),
);
await browser.close();
console.log(`${total} screens, pictures in ${OUT}`);
for (const p of problems) console.log(`FAIL ${p}`);
if (!problems.length) console.log('No problems found.');
process.exitCode = problems.length ? 1 : 0;
