// Quick look: node e2e/look.mjs <path> [width] [height] [out] [dark]
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_CORE ?? 'playwright-core');
const [path = '/', w = '1440', h = '900', out = '/tmp/look.png', dark] = process.argv.slice(2);
const BASE = process.env.BASE ?? 'http://localhost:5173';
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM,
  args: ['--autoplay-policy=no-user-gesture-required'],
});
const ctx = await browser.newContext({
  viewport: { width: +w, height: +h },
  colorScheme: dark ? 'dark' : 'light',
});
const page = await ctx.newPage();
page.on('console', (m) => {
  if (m.type() === 'error' || m.type() === 'warning')
    console.log('console:', m.type(), m.text().slice(0, 300));
});
page.on('pageerror', (e) => console.log('pageerror:', e.message));
await page.goto(BASE + '/login');
await page.fill('#email', 'owner@carrel.local');
await page.fill('#password', 'carrel-dev-password');
await page.click('button[type=submit]');
await page.waitForURL((u) => !u.pathname.startsWith('/login'));
await page.goto(BASE + path);
await page.waitForTimeout(+(process.env.WAIT ?? 1500));
await page.screenshot({ path: out, fullPage: !!process.env.FULL });
await browser.close();
