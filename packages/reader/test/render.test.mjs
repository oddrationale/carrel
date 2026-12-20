// End-to-end check of the standalone reader in headless Chromium.
//
//   pnpm --filter @carrel/reader build && pnpm --filter @carrel/reader test
//
// Downloads (or reuses) Gutenberg's Moby-Dick into <repo>/data/test-books/, serves dist/ and the
// book with a tiny static server, opens reader.html?src=… at 390×844 @2x with a fake
// ReactNativeWebView bridge, and checks: it renders, relocate events carry sensible fractions and
// chapter labels, search finds "Call me Ishmael", a saved CFI reopens with the place mark, the
// server-style search hit (href + phrase) lands, and the dark theme applies.
// Screenshots go to <repo>/data/reader-shots/.
//
// Env: PLAYWRIGHT_CORE (path to playwright-core), CHROMIUM (path to chrome).
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  symlinkSync,
  writeFileSync,
  statSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const pkg = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const repo = resolve(pkg, '../..');
const booksDir = join(repo, 'data/test-books');
const shotsDir = join(repo, 'data/reader-shots');
const bookPath = join(booksDir, 'moby-dick.epub');
const BOOK_URL = 'https://www.gutenberg.org/ebooks/2701.epub3.images';

const require = createRequire(import.meta.url);
const loadPlaywright = () => {
  const candidates = [process.env.PLAYWRIGHT_CORE, 'playwright-core'].filter(Boolean);
  for (const c of candidates) {
    try {
      return require(c);
    } catch {
      /* next */
    }
  }
  throw new Error('playwright-core not found (set PLAYWRIGHT_CORE)');
};
const findChromium = () => {
  if (process.env.CHROMIUM) return process.env.CHROMIUM;
  const base = join(homedir(), '.cache/ms-playwright');
  const dirs = existsSync(base)
    ? readdirSync(base)
        .filter((d) => /^chromium-\d+$/.test(d))
        .sort()
        .reverse()
    : [];
  for (const d of dirs) {
    const p = join(base, d, 'chrome-linux64/chrome');
    if (existsSync(p)) return p;
  }
  return undefined; // let playwright decide
};

const freePort = async () => {
  for (let port = 55600; port < 55700; port++) {
    const ok = await new Promise((res) => {
      const s = createServer()
        .once('error', () => res(false))
        .once('listening', () => s.close(() => res(true)));
      s.listen(port, '127.0.0.1');
    });
    if (ok) return port;
  }
  throw new Error('no free port in 556xx');
};

const ensureBook = async () => {
  mkdirSync(booksDir, { recursive: true });
  if (existsSync(bookPath) && statSync(bookPath).size > 100_000) return;
  console.log('downloading Moby-Dick…');
  const res = await fetch(BOOK_URL, { redirect: 'follow' });
  assert.ok(res.ok, `download failed: ${res.status}`);
  writeFileSync(bookPath, Buffer.from(await res.arrayBuffer()));
};

const step = (name) => console.log(`• ${name}`);

async function main() {
  assert.ok(
    existsSync(join(pkg, 'dist/reader.html')),
    'dist/reader.html missing: run `pnpm build` first',
  );
  await ensureBook();
  mkdirSync(shotsDir, { recursive: true });

  // Serve dist/ at /reader/ and the books at /books/.
  const root = mkdtempSync(join(tmpdir(), 'carrel-reader-'));
  symlinkSync(join(pkg, 'dist'), join(root, 'reader'));
  symlinkSync(booksDir, join(root, 'books'));
  const port = await freePort();
  const server = spawn(
    'python3',
    ['-m', 'http.server', String(port), '--bind', '127.0.0.1', '--directory', root],
    {
      stdio: 'ignore',
    },
  );
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 50; i++) {
    try {
      if ((await fetch(`${base}/reader/reader.html`)).ok) break;
    } catch {
      /* not yet */
    }
    await new Promise((r) => setTimeout(r, 100));
  }

  const { chromium } = loadPlaywright();
  const browser = await chromium.launch({ executablePath: findChromium(), headless: true });
  const failures = [];
  try {
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      deviceScaleFactor: 2,
      hasTouch: true,
    });
    await context.addInitScript(() => {
      window.__msgs = [];
      window.ReactNativeWebView = { postMessage: (s) => window.__msgs.push(JSON.parse(s)) };
    });
    const page = await context.newPage();
    page.on('pageerror', (e) => failures.push(`pageerror: ${e.message}`));
    page.on('console', (m) => {
      if (m.type() === 'error') console.log('  [console]', m.text());
    });

    const msgs = (type) => page.evaluate((t) => window.__msgs.filter((m) => m.type === t), type);
    const lastRelocate = async () => (await msgs('relocate')).at(-1);
    const waitFor = async (pred, what, timeout = 20000) => {
      const t0 = Date.now();
      for (;;) {
        const v = await pred();
        if (v) return v;
        if (Date.now() - t0 > timeout) throw new Error(`timed out waiting for ${what}`);
        await page.waitForTimeout(100);
      }
    };
    const settle = async () => {
      await page.evaluate(() => document.fonts.ready);
      await page.waitForTimeout(700);
    };
    const send = (cmd) => page.evaluate((c) => window.carrel.handle(c), cmd);
    const relocatesAfter = async (n) =>
      waitFor(async () => {
        const r = await msgs('relocate');
        return r.length > n ? r.at(-1) : null;
      }, 'relocate');

    const src = encodeURIComponent('../books/moby-dick.epub');
    const url = (extra = '') =>
      `${base}/reader/reader.html?src=${src}&edition=test-edition&theme=light${extra}`;

    // 1. Open, TOC, chapter 1.
    step('open + toc');
    await page.goto(url());
    await waitFor(async () => (await msgs('ready')).length, 'ready');
    const [{ items: toc }] = await msgs('toc');
    assert.ok(toc.length > 100, `toc has ${toc.length} items`);
    const ch1 = toc.find((i) => /Loomings/.test(i.label));
    assert.ok(ch1, 'chapter 1 in toc');
    assert.equal(ch1.label, 'Chapter 1 · Loomings');

    step('go to chapter 1');
    let n = (await msgs('relocate')).length;
    await send({ type: 'goTo', href: ch1.href });
    let rel = await relocatesAfter(n);
    await settle();
    rel = await lastRelocate();
    console.log(
      '  relocate:',
      JSON.stringify({
        ...rel,
        locator: { ...rel.locator, cfi: rel.locator.cfi.slice(0, 40) + '…' },
      }),
    );
    assert.equal(rel.chapterLabel, 'Chapter 1 · Loomings');
    assert.equal(rel.locator.editionId, 'test-edition');
    assert.ok(rel.fraction > 0 && rel.fraction < 0.05, `chapter 1 fraction ${rel.fraction}`);
    assert.ok(
      rel.minutesLeftInChapter >= 5 && rel.minutesLeftInChapter <= 15,
      `minutes left ${rel.minutesLeftInChapter}`,
    );
    await page.screenshot({ path: join(shotsDir, '01-chapter-1.png') });

    // 2. Scroll a little, take the saved place, reopen there (place mark).
    step('scroll, save place, reopen');
    n = (await msgs('relocate')).length;
    await page.evaluate(() => window.carrel.reader.scroll(1, 'page'));
    await page.evaluate(() => window.carrel.reader.scroll(1, 'page'));
    await relocatesAfter(n);
    await settle();
    const saved = await lastRelocate();
    assert.ok(saved.fraction > rel.fraction, 'fraction grows as you read');
    assert.ok(
      saved.minutesLeftInChapter < rel.minutesLeftInChapter,
      'minutes left shrink as you read',
    );
    await page.goto(url(`&start=${encodeURIComponent(JSON.stringify(saved.locator))}`));
    await waitFor(async () => (await msgs('ready')).length, 'ready (saved place)');
    await settle();
    const reopened = await lastRelocate();
    assert.equal(reopened.chapterLabel, 'Chapter 1 · Loomings');
    assert.equal(reopened.locator.cfi, saved.locator.cfi, 'reopens exactly at the saved CFI');
    assert.ok(
      Math.abs(reopened.fraction - saved.fraction) < 0.002,
      `reopened at ${reopened.fraction} vs ${saved.fraction}`,
    );
    await page.screenshot({ path: join(shotsDir, '02-saved-place.png') });

    // 3. Search the book.
    step('search "Call me Ishmael"');
    await send({ type: 'search', query: 'Call me Ishmael' });
    const [results] = await waitFor(
      async () => {
        const r = await msgs('searchResults');
        return r.length ? r : null;
      },
      'searchResults',
      60000,
    );
    console.log(
      `  ${results.total} hit(s):`,
      results.hits.map((h) => `${h.chapterLabel}: ${h.excerpt.slice(0, 60)}`),
    );
    assert.ok(results.total >= 1, 'found Call me Ishmael');
    const hit = results.hits.find((h) => /Loomings/.test(h.chapterLabel));
    assert.ok(hit, 'hit is in chapter 1');
    await send({ type: 'goTo', cfi: hit.cfi, highlight: true });
    await settle();
    await page.screenshot({ path: join(shotsDir, '03-search-hit.png') });

    // 3b. A server search hit: section href + phrase (with <mark>, as the API returns it).
    step('goToFirstMatch (server hit)');
    await page.goto(
      url(
        `&href=${encodeURIComponent(hit.href.split('/').pop())}&q=${encodeURIComponent('Whenever I find myself <mark>growing grim</mark> about the mouth')}`,
      ),
    );
    await waitFor(async () => (await msgs('matchResult')).length, 'matchResult');
    const [match] = await msgs('matchResult');
    assert.equal(match.found, true, 'server phrase found');
    await settle();
    await page.screenshot({ path: join(shotsDir, '03b-server-hit.png') });

    // 4. Dark theme.
    step('dark theme');
    await send({ type: 'setTheme', theme: 'dark' });
    await settle();
    await page.screenshot({ path: join(shotsDir, '04-dark.png') });
    const bg = await page.evaluate(
      () => getComputedStyle(document.documentElement).backgroundColor,
    );
    assert.equal(bg, 'rgb(17, 17, 19)');

    // 5. Late in the book: fraction near the end.
    step('epilogue fraction');
    const epi = toc.find((i) => /epilogue/i.test(i.label));
    assert.ok(epi, 'epilogue in toc');
    n = (await msgs('relocate')).length;
    await send({ type: 'goTo', href: epi.href });
    const late = await relocatesAfter(n);
    console.log('  epilogue:', late.chapterLabel, late.fraction.toFixed(3));
    assert.ok(late.fraction > 0.95, `epilogue fraction ${late.fraction}`);

    // 6. Sepia + bigger type, for the record.
    step('sepia 21px');
    await send({ type: 'setTheme', theme: 'sepia' });
    await send({ type: 'setFontSize', size: 21 });
    await send({ type: 'goTo', href: ch1.href });
    await settle();
    await page.screenshot({ path: join(shotsDir, '05-sepia-21.png') });

    // 6b. Section edges: scrolling up at the top of a section lands at the end of the previous
    // one (with the "Continue reading" control); scrolling down at its end continues.
    step('section edges');
    await send({ type: 'setTheme', theme: 'light' });
    await send({ type: 'setFontSize', size: 18 });
    const scrollAndWait = async (dir) => {
      const k = (await msgs('relocate')).length;
      await page.evaluate((d) => window.carrel.reader.scroll(d, 'page'), dir);
      await relocatesAfter(k);
      await settle();
      return lastRelocate();
    };
    await send({ type: 'goTo', href: toc.find((i) => /The Pulpit/.test(i.label)).href });
    const pulpit = await waitFor(async () => {
      const r = await lastRelocate();
      return /Pulpit/.test(r.chapterLabel) ? r : null;
    }, 'relocate to The Pulpit');
    await settle();
    n = (await msgs('relocate')).length;
    await send({ type: 'nextSection' });
    const nextTop = await relocatesAfter(n);
    assert.equal(nextTop.sectionIndex, pulpit.sectionIndex + 1);
    const prevEnd = await scrollAndWait(-1);
    console.log(
      '  up from top of section',
      nextTop.sectionIndex,
      '→',
      prevEnd.sectionIndex,
      prevEnd.chapterLabel,
    );
    assert.equal(
      prevEnd.sectionIndex,
      pulpit.sectionIndex,
      'scrolling up at the top goes to the previous section',
    );
    await page.screenshot({ path: join(shotsDir, '06-section-end.png') });
    const cont = await scrollAndWait(1);
    assert.equal(cont.sectionIndex, pulpit.sectionIndex + 1, 'scrolling down at the end continues');

    // 7. Tap → bridge message.
    step('tap');
    await page.mouse.click(195, 420);
    await waitFor(async () => (await msgs('tap')).length, 'tap');

    const errors = await msgs('error');
    assert.equal(errors.length, 0, `bridge errors: ${JSON.stringify(errors)}`);
  } finally {
    await browser.close();
    server.kill();
  }
  if (failures.length) throw new Error(failures.join('\n'));
  console.log(`ok — screenshots in ${shotsDir}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
