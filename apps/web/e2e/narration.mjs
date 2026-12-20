// Narration and read-along screens, against a server that talks to the fake OpenRouter (no charges):
//
//   mise exec -- node apps/web/e2e/fake-openrouter.mjs &
//   OPENROUTER_BASE_URL=http://127.0.0.1:3999 <server env> mise exec -- pnpm --filter @carrel/server dev &
//   BASE=http://localhost:5173 EMAIL=… PASSWORD=… mise exec -- node apps/web/e2e/narration.mjs
//
// It needs a book with an EPUB and an aligned (narrated) audiobook, e.g. a copy of the database from the
// narration end-to-end run. Steps (STEPS=settings,make,job,reader,player; default all) write screenshots to
// OUT (default <repo>/data/web-shots/narration) at phone (390×844) and desktop (1440×900), light and dark.
// The `job` step starts a narration against the fake, pauses it at its ceiling, approves more and stops it.
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_CORE ?? 'playwright-core');
const here = path.dirname(fileURLToPath(import.meta.url));
const BASE = process.env.BASE ?? 'http://localhost:5173';
const FAKE = process.env.FAKE ?? 'http://127.0.0.1:3999';
const EMAIL = process.env.EMAIL ?? 'owner@carrel.local';
const PASSWORD = process.env.PASSWORD ?? 'carrel-dev-password';
const OUT = process.env.OUT ?? path.resolve(here, '../../../data/web-shots/narration');
const STEPS = (process.env.STEPS ?? 'settings,make,job,reader,player').split(',');
const FAKE_KEY = 'sk-or-v1-fake-key-for-screenshots-000000';
mkdirSync(OUT, { recursive: true });

const SIZES = {
  phone: { width: 390, height: 844, deviceScaleFactor: 2 },
  desktop: { width: 1440, height: 900, deviceScaleFactor: 1 },
};
const results = [];
const errors = [];
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM,
  args: ['--autoplay-policy=no-user-gesture-required'],
});

let storageState = null;
async function session() {
  if (storageState) return storageState;
  const ctx = await browser.newContext();
  const res = await ctx.request.post(`${BASE}/api/v1/auth/login`, {
    data: { email: EMAIL, password: PASSWORD, kind: 'web', deviceName: 'e2e' },
  });
  if (!res.ok()) throw new Error(`login failed: ${res.status()} ${await res.text()}`);
  storageState = await ctx.storageState();
  await ctx.close();
  return storageState;
}

async function newPage(size = 'desktop', dark = false) {
  const { width, height, deviceScaleFactor } = SIZES[size];
  const ctx = await browser.newContext({
    viewport: { width, height },
    deviceScaleFactor,
    colorScheme: dark ? 'dark' : 'light',
    storageState: await session(),
  });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(`pageerror ${page.url()}: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error' && !/favicon|401|Failed to load resource/.test(m.text()))
      errors.push(`console ${page.url()}: ${m.text().slice(0, 200)}`);
  });
  return page;
}

async function shot(page, name, { full = false, wait = 500 } = {}) {
  await page.waitForTimeout(wait);
  await page.screenshot({ path: path.join(OUT, `${name}.png`), fullPage: full });
  console.log('  shot', name);
}

async function check(name, fn) {
  try {
    const detail = await fn();
    results.push({ name, ok: true });
    console.log(`PASS ${name}${detail ? ` (${detail})` : ''}`);
  } catch (e) {
    results.push({ name, ok: false });
    console.log(`FAIL ${name}: ${e.message}`);
  }
}
const assert = (c, m) => {
  if (!c) throw new Error(m);
};

async function api(method, p, data) {
  const ctx = await browser.newContext({ storageState: await session() });
  const res = await ctx.request.fetch(`${BASE}/api/v1${p}`, { method, data });
  const body = res.headers()['content-type']?.includes('json') ? await res.json() : null;
  await ctx.close();
  if (!res.ok()) throw new Error(`${method} ${p}: ${res.status()} ${JSON.stringify(body)}`);
  return body;
}
async function fake(control) {
  const res = await fetch(`${FAKE}/__control`, { method: 'POST', body: JSON.stringify(control) });
  return res.json();
}

const books = await api('GET', '/books?limit=200');
let book = null;
for (const b of books.items) {
  const d = await api('GET', `/books/${b.id}`);
  if (d.readAlong) {
    book = d;
    break;
  }
}
if (!book) throw new Error('no book with read-along in this library');
const ebook = book.editions.find((e) => e.kind === 'ebook' && e.format === 'epub');
console.log('book:', book.title);

async function both(name, fn) {
  for (const size of ['phone', 'desktop'])
    for (const dark of [false, true]) {
      const page = await newPage(size, dark);
      try {
        await fn(page, `${name}-${size}${dark ? '-dark' : ''}`, { size, dark });
      } finally {
        await page.context().close();
      }
    }
}

// ------------------------------------------------------------------------------------------ settings
if (STEPS.includes('settings')) {
  const settings = await api('GET', '/settings');
  if (settings.openrouterKeySet && !settings.openrouterKeyFromEnv) await api('DELETE', '/ai/key');
  await api('PATCH', '/settings', { aiEnabled: false });
  await both('settings-nokey', async (page, name) => {
    await page.goto(`${BASE}/settings`);
    await page.getByTestId('providers-row').scrollIntoViewIfNeeded();
    await shot(page, name);
  });
  await both('providers-nokey', async (page, name) => {
    await page.goto(`${BASE}/settings/providers`);
    await page.getByTestId('key-input').waitFor();
    await shot(page, name);
  });
  const page = await newPage('desktop');
  await check('a bad key is reported, not saved silently', async () => {
    await page.goto(`${BASE}/settings/providers`);
    await page.getByTestId('key-input').fill('sk-or-v1-bad-key-0000000000000000');
    await page.getByTestId('key-save').click();
    await page.getByTestId('key-test').waitFor();
    const t = await page.getByTestId('key-test').innerText();
    assert(/auth|key/i.test(t), t);
    return t;
  });
  await check('replace the key with one that works', async () => {
    await page.getByRole('button', { name: 'Replace' }).click();
    await page.getByTestId('key-input').fill(FAKE_KEY);
    await page.getByTestId('key-save').click();
    await page.getByText('The key works').waitFor();
    await page.getByRole('button', { name: 'Turn on AI' }).click();
    await page.waitForTimeout(500);
    const s = await api('GET', '/settings');
    assert(s.aiEnabled && s.openrouterKeySet, JSON.stringify(s));
  });
  await page.context().close();
  await both('providers', async (page, name) => {
    await page.goto(`${BASE}/settings/providers`);
    await page.getByTestId('key-hint').waitFor();
    await page.getByTestId('key-test-btn').click();
    await page.getByTestId('key-test').waitFor();
    await shot(page, name, { full: true });
  });
  await both('settings-ai', async (page, name) => {
    await page.goto(`${BASE}/settings`);
    await page.getByTestId('providers-row').scrollIntoViewIfNeeded();
    await shot(page, name);
  });
  const p2 = await newPage('desktop');
  await check('monthly limit saves', async () => {
    await p2.goto(`${BASE}/settings/providers`);
    await p2.getByTestId('limit-input').fill('12');
    await p2.getByTestId('limit-save').click();
    await p2.getByText('of your $12 monthly limit').first().waitFor();
    await p2.getByTestId('limit-input').fill('5');
    await p2.getByTestId('limit-save').click();
    await p2.getByText('of your $5 monthly limit').first().waitFor();
  });
  await p2.context().close();
}

// ------------------------------------------------------------------------------------------ make one
if (STEPS.includes('make')) {
  await fake({ delayMs: 300, costMult: 1 });
  await both('book', async (page, name) => {
    await page.goto(`${BASE}/books/${book.id}`);
    await page.getByTestId('read-along-ready').waitFor();
    await shot(page, name);
  });
  await both('book-menu', async (page, name) => {
    await page.goto(`${BASE}/books/${book.id}`);
    await page.getByRole('button', { name: 'More actions' }).click();
    await page.getByTestId('make-audiobook').waitFor();
    await shot(page, name);
  });
  await both('voices', async (page, name, { size, dark }) => {
    await page.goto(`${BASE}/books/${book.id}`);
    await page.getByRole('button', { name: 'More actions' }).click();
    await page.getByTestId('make-audiobook').click();
    await page.getByTestId('voice-option').first().waitFor();
    await shot(page, name);
    if (!dark) {
      await page.getByTestId('voice-preview').nth(1).click();
      await page.getByRole('button', { name: /Stop the preview/ }).waitFor();
      await shot(page, `${name}-preview`, { wait: 200 });
    }
    await page.getByTestId('voice-option').nth(1).click();
    await page.getByTestId('voice-next').click();
    await page.getByTestId('approve-sheet').waitFor();
    await shot(page, name.replace('voices', 'approve'));
    if (size === 'phone' && !dark) {
      // Microsoft voice: paragraph sync, cheaper
      await page.getByRole('button', { name: 'Back', exact: true }).last().click();
      await page.getByRole('radio', { name: /Harper/ }).click();
      await page.getByTestId('voice-next').click();
      await page.getByTestId('approve-sheet').waitFor();
      await shot(page, `${name.replace('voices', 'approve')}-microsoft`);
    }
  });
  await check('over-limit warning when the ceiling is more than what is left', async () => {
    await api('PATCH', '/settings', { monthlyLimitUsd: 1 });
    const page = await newPage('phone');
    await page.goto(`${BASE}/books/${book.id}`);
    await page.getByRole('button', { name: 'More actions' }).click();
    await page.getByTestId('make-audiobook').click();
    await page.getByTestId('voice-option').first().waitFor();
    await page.getByTestId('voice-next').click();
    await page.getByTestId('over-limit').waitFor();
    await shot(page, 'approve-over-limit-phone');
    const t = await page.getByTestId('over-limit').innerText();
    await page.context().close();
    const p3 = await newPage('phone', true);
    await p3.goto(`${BASE}/books/${book.id}`);
    await p3.getByRole('button', { name: 'More actions' }).click();
    await p3.getByTestId('make-audiobook').click();
    await p3.getByTestId('voice-option').first().waitFor();
    await p3.getByTestId('voice-next').click();
    await p3.getByTestId('over-limit').waitFor();
    await shot(p3, 'approve-over-limit-phone-dark');
    await p3.context().close();
    await api('PATCH', '/settings', { monthlyLimitUsd: 5 });
    assert(/Approving lets this one job spend up to \$\d+/.test(t), t);
    return t;
  });
}

// ------------------------------------------------------------------------------------------ job
if (STEPS.includes('job')) {
  await fake({ delayMs: 1500, costMult: 1 });
  const page = await newPage('phone');
  await check('approve starts the job and the card shows progress and money', async () => {
    await page.goto(`${BASE}/books/${book.id}`);
    await page.getByRole('button', { name: 'More actions' }).click();
    await page.getByTestId('make-audiobook').click();
    await page.getByRole('radio', { name: /Harper/ }).click();
    await page.getByTestId('voice-next').click();
    await page.getByTestId('approve-btn').click();
    await page.getByTestId('job-card').waitFor();
    await page.waitForFunction(
      () =>
        /so far/.test(document.querySelector('[data-testid="job-caption"]')?.textContent ?? '') &&
        /\d+%/.test(document.querySelector('[data-testid="job-caption"]')?.textContent ?? ''),
    );
    await page
      .waitForFunction(
        () => /left/.test(document.querySelector('[data-testid="job-caption"]')?.textContent ?? ''),
        null,
        { timeout: 30_000 },
      )
      .catch(() => {});
    return await page.getByTestId('job-caption').innerText();
  });
  await page.getByTestId('job-card').scrollIntoViewIfNeeded();
  await shot(page, 'job-running-phone');
  await check('live updates move the card without a reload', async () => {
    const a = await page.getByTestId('job-caption').innerText();
    await page.waitForFunction(
      (t) => document.querySelector('[data-testid="job-caption"]')?.textContent !== t,
      a,
      { timeout: 20_000 },
    );
    return `${a} → ${await page.getByTestId('job-caption').innerText()}`;
  });
  await page.getByTestId('job-stop').click();
  await page.getByTestId('stop-text').waitFor();
  await shot(page, 'job-stop-phone');
  await page.getByRole('button', { name: 'Keep going' }).click();
  for (const [size, dark] of [
    ['phone', true],
    ['desktop', false],
    ['desktop', true],
  ]) {
    const p = await newPage(size, dark);
    await p.goto(`${BASE}/books/${book.id}`);
    await p.getByTestId('job-card').scrollIntoViewIfNeeded();
    await shot(p, `job-running-${size}${dark ? '-dark' : ''}`);
    await p.getByTestId('job-stop').click();
    await p.getByTestId('stop-text').waitFor();
    await shot(p, `job-stop-${size}${dark ? '-dark' : ''}`);
    await p.getByRole('button', { name: 'Keep going' }).click();
    await p.context().close();
  }
  await check('the job pauses at its ceiling and asks for more', async () => {
    await fake({ delayMs: 200, costMult: 6 });
    await page.waitForSelector('[data-testid="job-card"][data-status="paused"]', {
      timeout: 120_000,
    });
    await page.getByTestId('approve-ceiling').waitFor();
    return await page.getByTestId('job-caption').innerText();
  });
  await page.getByTestId('job-card').scrollIntoViewIfNeeded();
  await shot(page, 'job-paused-phone');
  for (const [size, dark] of [
    ['phone', true],
    ['desktop', false],
    ['desktop', true],
  ]) {
    const p = await newPage(size, dark);
    await p.goto(`${BASE}/books/${book.id}`);
    await p.getByTestId('job-card').scrollIntoViewIfNeeded();
    await shot(p, `job-paused-${size}${dark ? '-dark' : ''}`);
    await p.context().close();
  }
  await check('approving a new ceiling resumes the job', async () => {
    await fake({ delayMs: 1500, costMult: 1 });
    await page.getByTestId('approve-ceiling').click();
    await page.waitForSelector('[data-testid="job-card"]:not([data-status="paused"])', {
      timeout: 20_000,
    });
    return await page.getByTestId('job-caption').innerText();
  });
  await check('Stop cancels the job and the card goes away', async () => {
    await page.getByTestId('job-stop').click();
    await page.getByTestId('stop-confirm').click();
    await page.getByText(/already spent isn’t refunded/).waitFor();
    await shot(page, 'job-stopped-phone', { wait: 200 });
    await page.waitForSelector('[data-testid="job-card"]', { state: 'detached', timeout: 30_000 });
  });
  await page.context().close();
}

// ------------------------------------------------------------------------------------------ reader
async function openReaderAt(page, href) {
  await page.goto(`${BASE}/read/${ebook.id}?href=${encodeURIComponent(href)}`);
  await page.waitForFunction(() => !!window.__carrelReader);
  await page.evaluate(() => window.__carrelReader.ready);
  await page.getByTestId('along-button').waitFor();
  await page.waitForTimeout(800);
}

/** Watch the highlight for a few seconds: it must match the span the audio is in, and move. */
async function follows(page, spans) {
  const seen = new Set();
  let mismatches = 0;
  for (let i = 0; i < 16; i++) {
    await page.waitForTimeout(500);
    const { cur, ms, playing } = await page.evaluate(() => ({
      cur: window.__carrelReader.readAlong.current,
      ms: window.__carrelAudio.element.currentTime * 1000,
      playing: !window.__carrelAudio.element.paused,
    }));
    assert(playing, 'audio is not playing');
    const want = spans.findIndex((s) => s.startMs <= ms && ms < s.endMs);
    if (
      cur !== want &&
      Math.abs(spans[want]?.startMs - ms) > 400 &&
      Math.abs(spans[cur]?.endMs - ms) > 400
    )
      mismatches++;
    if (cur != null) seen.add(cur);
  }
  assert(mismatches <= 1, `${mismatches} samples where the highlight wasn't the spoken span`);
  const only = spans[[...seen][0]];
  // Paragraph spans can outlast the 8 s window; then the one span must have covered it.
  assert(
    seen.size >= 2 || (only && only.endMs - only.startMs > 8000),
    `highlight didn't move (${[...seen].join(',')})`,
  );
  // Across a boundary: 1.2 s before the next span starts, the highlight must move on by itself.
  const cur = await page.evaluate(() => window.__carrelReader.readAlong.current);
  const next = spans[cur + 1];
  await page.evaluate((ms) => window.__carrelAudio.seek(ms), next.startMs - 1200);
  await page.waitForTimeout(400);
  const beforeB = await page.evaluate(() => window.__carrelReader.readAlong.current);
  await page.waitForTimeout(1800);
  const afterB = await page.evaluate(() => window.__carrelReader.readAlong.current);
  assert(
    beforeB === cur && afterB === cur + 1,
    `boundary: ${beforeB} → ${afterB}, wanted ${cur} → ${cur + 1}`,
  );
  return `${seen.size} span${seen.size === 1 ? '' : 's'} in 8 s, then ${cur} → ${cur + 1} at the boundary`;
}

if (STEPS.includes('reader')) {
  const settings = await api('GET', '/settings');
  if (!settings.aiEnabled && settings.openrouterKeySet)
    await api('PATCH', '/settings', { aiEnabled: true });
  const fresh = await api('GET', `/books/${book.id}`);
  const ra = fresh.readAlong;
  const al = await api(
    'GET',
    `/editions/${ra.audioEditionId}/alignment?ebook=${ra.ebookEditionId}`,
  );
  const tag = al.granularity;
  const href = al.spans[0].href;
  console.log(`read-along: ${tag}, ${al.spans.length} spans in ${href}`);
  const page = await newPage('phone');
  await check(
    `${tag}: read-along starts from the reading place and follows the audio`,
    async () => {
      await openReaderAt(page, href);
      await page.getByTestId('along-button').click();
      await page.getByTestId('read-along-bar').waitFor();
      await page.waitForFunction(() => window.__carrelReader.readAlong.current != null, null, {
        timeout: 15_000,
      });
      return await follows(page, al.spans);
    },
  );
  await shot(page, `reader-along-${tag}-phone`, { wait: 100 });
  await check(`${tag}: tapping a paragraph jumps the audio there`, async () => {
    const before = await page.evaluate(() => window.__carrelReader.readAlong.current);
    // A point a few lines below the spoken text, in page coordinates.
    const xy = await page.evaluate(() => {
      const c = document.querySelector('foliate-view').renderer.getContents()[0];
      const frame = c.doc.defaultView.frameElement.getBoundingClientRect();
      const rects = [
        ...(c.overlayer?.element.querySelectorAll(
          '[data-carrel-mark="spoken"] [data-part="tint"] rect',
        ) ?? []),
      ];
      const first = rects[0];
      const last = rects[rects.length - 1];
      if (!last) return [frame.left + 80, innerHeight / 2];
      // below the spoken text if there's room on screen, else above it (another paragraph either way)
      const below = frame.top + +last.getAttribute('y') + +last.getAttribute('height') + 90;
      const above = frame.top + +first.getAttribute('y') - 60;
      return [frame.left + 80, below < innerHeight - 160 ? below : above];
    });
    await page.mouse.click(xy[0], xy[1]);
    await page.waitForTimeout(900);
    const after = await page.evaluate(() => ({
      cur: window.__carrelReader.readAlong.current,
      ms: window.__carrelAudio.element.currentTime * 1000,
    }));
    assert(after.cur != null && after.cur !== before, `highlight ${before} → ${after.cur}`);
    const sp = al.spans[after.cur];
    assert(
      after.ms >= sp.startMs - 50 && after.ms < sp.endMs,
      `audio at ${Math.round(after.ms)} ms, span ${after.cur} is ${sp.startMs}–${sp.endMs}`,
    );
    return `span ${before} → ${after.cur} (${Math.round(after.ms)} ms)`;
  });
  await page.getByTestId('along-toggle').click();
  await shot(page, `reader-along-${tag}-phone-paused`);
  await page.context().close();
  for (const [size, dark] of [
    ['phone', true],
    ['desktop', false],
    ['desktop', true],
  ]) {
    const p = await newPage(size, dark);
    await openReaderAt(p, href);
    await p.getByTestId('along-button').click();
    await p.waitForFunction(() => window.__carrelReader.readAlong.current != null, null, {
      timeout: 15_000,
    });
    await p.waitForTimeout(2500);
    await shot(p, `reader-along-${tag}-${size}${dark ? '-dark' : ''}`, { wait: 0 });
    await p.context().close();
  }
  const p = await newPage('phone');
  await check(
    'outside the synced part: nothing highlighted, "This part isn’t synced"',
    async () => {
      await openReaderAt(p, 'epub/text/chapter-1.xhtml');
      await p.getByTestId('along-button').click();
      await p.getByTestId('read-along-bar').waitFor();
      await p.waitForFunction(() =>
        /isn’t synced/.test(
          document.querySelector('[data-testid="along-title"]')?.textContent ?? '',
        ),
      );
      const cur = await p.evaluate(() => window.__carrelReader.readAlong.current);
      assert(cur == null, `highlighted ${cur}`);
      return await p.getByTestId('along-caption').innerText();
    },
  );
  await shot(p, 'reader-unsynced-phone');
  await p.context().close();
}

// ------------------------------------------------------------------------------------------ player
if (STEPS.includes('player')) {
  const fresh = await api('GET', `/books/${book.id}`);
  const ra = fresh.readAlong;
  const page = await newPage('phone');
  await check('player: Read along opens the reader following the audio', async () => {
    await page.goto(`${BASE}/listen/${ra.audioEditionId}`);
    await page.getByTestId('player-toggle').waitFor();
    await shot(page, 'player-phone');
    await page.getByTestId('player-toggle').click();
    await page.waitForTimeout(1500);
    await page.getByRole('button', { name: 'Read along in the ebook' }).click();
    await page.getByTestId('read-along-bar').waitFor();
    await page.waitForFunction(() => window.__carrelReader?.readAlong.current != null, null, {
      timeout: 15_000,
    });
    const t = await page.getByTestId('along-title').innerText();
    assert(t === 'Reading along', t);
    return t;
  });
  await shot(page, 'player-to-reader-phone');
  await page.context().close();
}

console.log(`\n${results.filter((r) => r.ok).length}/${results.length} passed`);
if (errors.length) console.log('errors:\n' + errors.join('\n'));
await browser.close();
process.exit(results.every((r) => r.ok) ? 0 : 1);
