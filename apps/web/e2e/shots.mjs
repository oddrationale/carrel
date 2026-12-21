// Carrel web: screenshots of every route + functional checks.
//
//   BASE=http://localhost:5173 node apps/web/e2e/shots.mjs          (Vite dev, proxying to :3000)
//   BASE=http://localhost:3000 node apps/web/e2e/shots.mjs          (built app served by the server)
//
// Env: EMAIL, PASSWORD, OUT (default <repo>/data/web-shots), PLAYWRIGHT_CORE, CHROMIUM, ONLY=<substring>.
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_CORE ?? 'playwright-core');
const here = path.dirname(fileURLToPath(import.meta.url));
const BASE = process.env.BASE ?? 'http://localhost:5173';
const EMAIL = process.env.EMAIL ?? 'owner@carrel.local';
const PASSWORD = process.env.PASSWORD ?? 'carrel-dev-password';
const OUT = process.env.OUT ?? path.resolve(here, '../../../data/web-shots');
const ONLY = process.env.ONLY;
// Uses the Chromium from `mise run setup:browser` unless CHROMIUM points at another one.
const CHROME = process.env.CHROMIUM;

mkdirSync(OUT, { recursive: true });
const results = [];
const consoleErrors = [];

const browser = await chromium.launch({
  executablePath: CHROME,
  args: ['--autoplay-policy=no-user-gesture-required'],
});

// Sign in once (login is rate-limited to 5/min) and reuse the session cookie in every context.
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

async function newPage({ width = 1440, height = 900, dark = false, login = true } = {}) {
  const ctx = await browser.newContext({
    viewport: { width, height },
    colorScheme: dark ? 'dark' : 'light',
    deviceScaleFactor: 1,
    storageState: login ? await session() : undefined,
  });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => consoleErrors.push(`pageerror ${page.url()}: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error' && !/favicon|401|Failed to load resource/.test(m.text()))
      consoleErrors.push(`console ${page.url()}: ${m.text().slice(0, 200)}`);
  });
  return page;
}

async function shot(page, name, { full = false, wait = 600 } = {}) {
  if (ONLY && !name.includes(ONLY)) return;
  await page.waitForTimeout(wait);
  await page.screenshot({ path: path.join(OUT, `${name}.png`), fullPage: full });
  console.log('  shot', name);
}

async function check(name, fn) {
  if (ONLY && !name.includes(ONLY)) return;
  try {
    const detail = await fn();
    results.push({ name, ok: true, detail });
    console.log(`PASS ${name}${detail ? ` (${detail})` : ''}`);
  } catch (e) {
    results.push({ name, ok: false, detail: e.message });
    console.log(`FAIL ${name}: ${e.message}`);
  }
}

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

async function api(page, method, p, data) {
  const res = await page.request.fetch(`${BASE}/api/v1${p}`, { method, data });
  if (!res.ok()) throw new Error(`${method} ${p} → ${res.status()} ${await res.text()}`);
  const t = await res.text();
  return t ? JSON.parse(t) : null;
}

async function readerReady(page) {
  await page.waitForFunction(() => !!window.__carrelReader, null, { timeout: 20000 });
  await page.evaluate(() => window.__carrelReader.ready);
  await page.waitForFunction(() => !!window.__carrelReader?.location, null, { timeout: 20000 });
}

// ------------------------------------------------------------------------------------- data
const seed = await newPage();
const books = (await api(seed, 'GET', '/books?sort=title&limit=100')).items;
const alice = books.find((b) => /alice/i.test(b.title)) ?? books[0];
const other = books.find((b) => b.id !== alice.id && b.hasEbook) ?? alice;
const aliceDetail = await api(seed, 'GET', `/books/${alice.id}`);
const ebook = aliceDetail.editions.find((e) => e.kind === 'ebook');
const audiobook = aliceDetail.editions.find((e) => e.kind === 'audiobook');
const otherDetail = await api(seed, 'GET', `/books/${other.id}`);
console.log(
  `Using "${alice.title}" (ebook ${!!ebook}, audiobook ${!!audiobook}) and "${other.title}" for cards.`,
);
await seed.context().close();

// ------------------------------------------------------------------------------------- logged out
{
  const page = await newPage({ login: false });
  await page.goto(`${BASE}/`);
  await page.waitForURL(/\/login/);
  await shot(page, '01-login');
  await check('login form shows an error for a wrong password', async () => {
    await page.fill('#email', EMAIL);
    await page.fill('#password', 'wrong-password-123');
    await page.click('button[type=submit]');
    await page.getByRole('alert').waitFor({ timeout: 5000 });
    await shot(page, '01b-login-error');
    return await page.getByRole('alert').innerText();
  });
  await check('signing in lands on the library', async () => {
    await page.fill('#password', PASSWORD);
    await page.click('button[type=submit]');
    await page.waitForURL((u) => u.pathname === '/', { timeout: 10000 });
  });
  await page.context().close();

  // First run (setup) rendered against a mocked status.
  const setup = await newPage({ login: false });
  await setup.route('**/api/v1/status', (r) =>
    r.fulfill({ json: { setupNeeded: true, version: '0.1.0', serverName: 'Carrel' } }),
  );
  await setup.goto(`${BASE}/setup`);
  await setup.getByRole('heading', { name: 'Set up Carrel' }).waitFor();
  await shot(setup, '02-setup');
  await setup.click('button[type=submit]');
  await shot(setup, '02b-setup-errors');
  await setup.context().close();
}

// ------------------------------------------------------------------------------------- desktop tour
const page = await newPage();
await page.goto(`${BASE}/`);
await page.getByRole('heading', { name: 'Recently added' }).waitFor();
await shot(page, '10-library');
await shot(page, '10b-library-full', { full: true });

await check('search "rabbit" shows in-text hits', async () => {
  await page.fill('[data-testid="library-search"]', 'rabbit');
  await page.waitForSelector('[data-testid="passage"]', { timeout: 10000 });
  const n = await page.locator('[data-testid="passage"]').count();
  const head = await page.locator('#text-h').innerText();
  assert(n > 0, 'no passages');
  return `${head}, ${n} shown`;
});
await shot(page, '11-library-search');
await check('opening an in-text hit lands on the phrase', async () => {
  const first = page.locator('[data-testid="passage"]').first();
  const snippet = await first.innerText();
  await first.click();
  await page.waitForURL(/\/read\//);
  await readerReady(page);
  await page.waitForFunction(() => window.__carrelLastMatch !== undefined, null, {
    timeout: 15000,
  });
  const found = await page.evaluate(() => window.__carrelLastMatch);
  assert(found === true, 'phrase not found in the section');
  await shot(page, '12-reader-search-hit', { wait: 1200 });
  return snippet.split('\n')[0].slice(0, 60);
});
await page.goto(`${BASE}/`);
await page.getByRole('heading', { name: 'Recently added' }).waitFor();

await page.fill('[data-testid="library-search"]', 'zzqxv');
await page.getByText('Nothing matches').waitFor();
await shot(page, '11b-library-search-none');
await page.fill('[data-testid="library-search"]', '');

await page.goto(`${BASE}/?view=authors`);
await page.getByRole('heading', { name: /Authors/ }).waitFor();
await shot(page, '13-authors');
await page.goto(`${BASE}/?view=shelves`);
await page
  .getByRole('heading', { name: /Shelves/ })
  .first()
  .waitFor();
await shot(page, '13b-shelves');
await page.evaluate(() => localStorage.setItem('carrel.library.layout', '"list"'));
await page.goto(`${BASE}/`);
await page.getByRole('heading', { name: /All books/ }).waitFor();
await page.locator('#all-h').scrollIntoViewIfNeeded();
await shot(page, '13c-library-list');
await page.evaluate(() => localStorage.setItem('carrel.library.layout', '"grid"'));

// Book page
await page.goto(`${BASE}/books/${alice.id}`);
await page.locator('#book-title').waitFor();
await shot(page, '20-book');
await shot(page, '20b-book-full', { full: true });
await page.getByRole('button', { name: 'More actions' }).click();
await shot(page, '21-book-menu', { wait: 200 });
await page.getByRole('menuitem', { name: 'Edit details' }).click();
await shot(page, '22-edit-details', { wait: 300 });
await page.keyboard.press('Escape');
await page.getByRole('button', { name: 'More actions' }).click();
await page.getByRole('menuitem', { name: 'Move to trash' }).click();
await shot(page, '22b-delete-confirm', { wait: 300 });
await page.getByRole('button', { name: 'Keep it' }).click();

// Reader: place saved and restored
if (ebook) {
  await check('reading place is saved and restored after reload', async () => {
    await page.goto(`${BASE}/read/${ebook.id}`);
    await readerReady(page);
    const toc = await page.evaluate(() => window.__carrelReader.toc.map((t) => t.href));
    const target = toc[Math.min(3, toc.length - 1)];
    await page.evaluate((h) => window.__carrelReader.goTo(h), target);
    await page.waitForTimeout(800);
    await page.evaluate(() => window.__carrelReader.scroll(1, 'page'));
    await page.waitForTimeout(800);
    await page.evaluate(() => window.__carrelReader.scroll(1, 'page'));
    await page.waitForTimeout(2600); // debounced save
    const before = await page.evaluate(() => window.__carrelReader.location);
    await shot(page, '30-reader');
    await page.reload();
    await readerReady(page);
    await page.waitForTimeout(800);
    const after = await page.evaluate(() => window.__carrelReader.location);
    assert(
      before.chapterLabel === after.chapterLabel,
      `chapter differs: ${before.chapterLabel} vs ${after.chapterLabel}`,
    );
    assert(
      Math.abs(before.fraction - after.fraction) < 0.004,
      `fraction differs: ${before.fraction} vs ${after.fraction}`,
    );
    const footer = await page.locator('[data-testid="reader-footer"]').innerText();
    return `${after.chapterLabel} · ${footer}`;
  });
  await page.getByTestId('chapter-button').click();
  await shot(page, '31-reader-chapters', { wait: 400 });
  await page.keyboard.press('Escape');
  await page.getByTestId('aa-button').click();
  await shot(page, '32-reader-aa', { wait: 300 });
  await page.getByRole('radio', { name: /Sepia/ }).click();
  await page.waitForTimeout(500);
  await page.keyboard.press('Escape');
  await page.mouse.click(700, 500);
  await shot(page, '32b-reader-sepia', { wait: 500 });
  await page.evaluate(() => localStorage.removeItem('carrel.reader.theme'));
  await page.getByRole('button', { name: 'Search in book' }).click();
  await page.getByPlaceholder('Find words in this book').fill('Cheshire');
  await page.waitForTimeout(3000);
  await page
    .locator('aside ol button')
    .first()
    .click()
    .catch(() => {});
  await shot(page, '33-reader-search', { wait: 1200 });
}

// Audio: plays, mini player, place restored
if (audiobook) {
  await check('audio plays (currentTime advances)', async () => {
    await page.goto(`${BASE}/books/${alice.id}`);
    await page.getByTestId('listen-btn').click();
    await page.waitForFunction(
      () => window.__carrelAudio?.element.currentTime > 0 && !window.__carrelAudio.element.paused,
      null,
      { timeout: 15000 },
    );
    const t1 = await page.evaluate(() => window.__carrelAudio.element.currentTime);
    await page.waitForTimeout(2000);
    const t2 = await page.evaluate(() => window.__carrelAudio.element.currentTime);
    assert(t2 > t1 + 1, `currentTime did not advance (${t1} → ${t2})`);
    const label = await page.getByTestId('listen-btn').innerText();
    assert(/Pause/.test(label), `Listen button should read Pause, got ${label}`);
    return `${t1.toFixed(1)}s → ${t2.toFixed(1)}s`;
  });
  await shot(page, '23-book-playing');
  await page.goto(`${BASE}/listen/${audiobook.id}`);
  await page.getByTestId('player-chapter').waitFor();
  await shot(page, '40-player', { wait: 1200 });
  await page.getByRole('button', { name: 'Chapters' }).click();
  await shot(page, '41-player-chapters', { wait: 400 });
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: /Playback speed/ }).click();
  await shot(page, '42-player-speed', { wait: 300 });
  await page.keyboard.press('Escape');
  await page.goto(`${BASE}/study`);
  await page.getByTestId('mini-player').waitFor();
  await shot(page, '43-mini-player-study');

  await check('listening place restores after reload', async () => {
    await page.evaluate(() =>
      window.__carrelAudio.seek(window.__carrelAudio.getSnapshot().positionMs + 95_000),
    );
    await page.waitForTimeout(1500);
    await page.evaluate(() => window.__carrelAudio.pause());
    await page.waitForTimeout(1500);
    const before = await page.evaluate(() => window.__carrelAudio.getSnapshot().positionMs);
    await page.reload();
    await page.getByTestId('mini-player').waitFor({ timeout: 15000 });
    await page.waitForFunction(() => window.__carrelAudio.getSnapshot().tracks.length > 0);
    const after = await page.evaluate(() => window.__carrelAudio.getSnapshot().positionMs);
    assert(Math.abs(after - before) < 2500, `position ${before} vs ${after}`);
    return `${(before / 1000).toFixed(1)}s → ${(after / 1000).toFixed(1)}s`;
  });
}

// Study, deck, cards, review
await page.goto(`${BASE}/study`);
await page.getByRole('heading', { name: 'Study', exact: true }).waitFor();
await shot(page, '50-study');

const deckId = otherDetail.deck.id;
let createdCard = null;
await check('create a card (inline errors, then saved)', async () => {
  await page.goto(`${BASE}/study/decks/${deckId}`);
  await page.getByTestId('add-card').click();
  await page.getByTestId('card-save').click();
  await page.getByText('Add a question.').waitFor();
  await shot(page, '52-card-editor-errors', { wait: 200 });
  await page.getByTestId('card-question').fill('Who is the creature’s maker? (e2e)');
  await page
    .getByTestId('card-answer')
    .fill('Victor Frankenstein, a young student of natural philosophy.');
  await shot(page, '52b-card-editor', { wait: 100 });
  await page.getByTestId('card-save').click();
  await page.getByText('Card added to the deck.').waitFor();
  const deck = await api(page, 'GET', `/decks/${deckId}`);
  createdCard = deck.cards.find((c) => c.question.includes('(e2e)'));
  assert(createdCard, 'card not found on the server');
  await shot(page, '51-deck', { wait: 400 });
});

await check('review Again → due in 10 min; Undo restores', async () => {
  await page.goto(`${BASE}/study/review?deckId=${deckId}`);
  await page.getByTestId('review-question').waitFor();
  await shot(page, '60-review-front');
  await page.keyboard.press('Space');
  await page.getByTestId('grade-again').waitFor();
  const againLabel = await page.getByTestId('grade-again').innerText();
  assert(/10 min/.test(againLabel), `Again button says "${againLabel}"`);
  await shot(page, '61-review-back');
  await page.keyboard.press('1');
  await page.getByTestId('review-done').waitFor();
  const again = await page.getByTestId('again-line').innerText();
  assert(/try again in 10 minutes/.test(again), again);
  await shot(page, '62-review-done');
  const card = (await api(page, 'GET', `/decks/${deckId}`)).cards.find(
    (c) => c.id === createdCard.id,
  );
  const mins = (new Date(card.due).getTime() - Date.now()) / 60000;
  assert(mins > 8 && mins <= 10.5, `card due in ${mins.toFixed(1)} min`);
  await page.keyboard.press('u');
  await page.getByTestId('review-question').waitFor({ timeout: 5000 });
  const restored = (await api(page, 'GET', `/decks/${deckId}`)).cards.find(
    (c) => c.id === createdCard.id,
  );
  assert(restored.state === 'new', `after undo state=${restored.state}`);
  await shot(page, '63-review-after-undo');
  return `${again}; undo → ${restored.state}`;
});

await check('deck shows "In 10 minutes" after Again', async () => {
  await page.goto(`${BASE}/study/review?deckId=${deckId}`);
  await page.getByTestId('show-answer').click();
  await page.getByTestId('grade-again').click();
  await page.getByTestId('review-done').waitFor();
  await page.goto(`${BASE}/study/decks/${deckId}`);
  await page.getByText(/Later · 1/).waitFor();
  const trail = await page.locator('[data-testid="card-trail"]').first().innerText();
  assert(/In (9|10) minutes/.test(trail), trail);
  await shot(page, '51b-deck-after-review');
  return trail;
});
if (createdCard) await api(page, 'DELETE', `/cards/${createdCard.id}`).catch(() => {});

// Settings + sources
await page.goto(`${BASE}/settings`);
await page.getByRole('heading', { name: 'Settings' }).waitFor();
await shot(page, '70-settings');
await shot(page, '70b-settings-full', { full: true });
await check('librarian rename persists', async () => {
  await page.getByTestId('librarian-row').click();
  await page.getByTestId('librarian-input').fill('Marian');
  await shot(page, '71-settings-rename', { wait: 100 });
  await page.getByTestId('librarian-save').click();
  await page.getByText('Your librarian is now called Marian.').waitFor();
  await page.reload();
  await page.getByTestId('librarian-name').waitFor();
  const name = await page.getByTestId('librarian-name').innerText();
  assert(name === 'Marian', `name is ${name}`);
  const s = await api(page, 'GET', '/settings');
  assert(s.librarianName === 'Marian', `server has ${s.librarianName}`);
  await page.getByTestId('librarian-row').click();
  await page.getByRole('button', { name: 'Use “Carrel”' }).click();
  await page.waitForTimeout(600);
  const s2 = await api(page, 'GET', '/settings');
  assert(s2.librarianName === 'Carrel', 'reset failed');
  return 'Marian, then back to Carrel';
});
await page.goto(`${BASE}/settings/sources`);
await page.getByRole('heading', { name: 'Sources' }).waitFor();
await shot(page, '80-sources');
await check('scan now shows live job status and a result', async () => {
  await page.getByTestId('scan-now').click();
  await page.waitForSelector('[data-testid="job-status"], .snack', { timeout: 10000 });
  await shot(page, '81-sources-scanning', { wait: 100 });
  await page.locator('.snack').waitFor({ timeout: 60000 });
  return await page.locator('.snack span').innerText();
});
await page.getByTestId('add-source').click();
await shot(page, '82-add-source', { wait: 800 });
await page.keyboard.press('Escape');
await page.goto(`${BASE}/settings/trash`);
await page.getByRole('heading', { name: 'Trash', level: 1 }).waitFor();
await shot(page, '83-trash');
await page.goto(`${BASE}/settings/backups`);
await page.getByRole('heading', { name: 'Backups', level: 1 }).waitFor();
await shot(page, '84-backups');
await page.context().close();

// ------------------------------------------------------------------------------------- phone 390
{
  const m = await newPage({ width: 390, height: 844 });
  for (const [name, url, wait] of [
    ['90-m-library', '/', 'Recently added'],
    ['91-m-book', `/books/${alice.id}`, null],
    ['93-m-study', '/study', null],
    ['95-m-settings', '/settings', null],
    ['96-m-sources', '/settings/sources', null],
  ]) {
    await m.goto(`${BASE}${url}`);
    if (wait) await m.getByRole('heading', { name: wait }).waitFor();
    await shot(m, name, { wait: 1200 });
  }
  await m.goto(`${BASE}/?q=rabbit`);
  await m.waitForSelector('[data-testid="passage"]');
  await shot(m, '90b-m-search');
  if (ebook) {
    await m.goto(`${BASE}/read/${ebook.id}`);
    await readerReady(m);
    await shot(m, '92-m-reader', { wait: 1000 });
  }
  if (audiobook) {
    await m.goto(`${BASE}/listen/${audiobook.id}`);
    await m.getByTestId('player-chapter').waitFor();
    await shot(m, '94-m-player', { wait: 800 });
  }
  await m.goto(`${BASE}/study/decks/${aliceDetail.deck.id}`);
  await shot(m, '93b-m-deck', { wait: 1000 });
  await m.context().close();
}

// ------------------------------------------------------------------------------------- dark
{
  const d = await newPage({ dark: true });
  await d.goto(`${BASE}/`);
  await d.getByRole('heading', { name: 'Recently added' }).waitFor();
  await shot(d, 'a0-dark-library', { wait: 1000 });
  await d.goto(`${BASE}/books/${alice.id}`);
  await shot(d, 'a1-dark-book', { wait: 1000 });
  if (ebook) {
    await d.goto(`${BASE}/read/${ebook.id}`);
    await readerReady(d);
    await shot(d, 'a2-dark-reader', { wait: 1000 });
  }
  if (audiobook) {
    await d.goto(`${BASE}/listen/${audiobook.id}`);
    await d.getByTestId('player-chapter').waitFor();
    await shot(d, 'a3-dark-player', { wait: 800 });
  }
  await d.goto(`${BASE}/study`);
  await shot(d, 'a4-dark-study', { wait: 1000 });
  await d.goto(`${BASE}/settings`);
  await shot(d, 'a5-dark-settings', { wait: 800 });
  await d.goto(`${BASE}/study/decks/${aliceDetail.deck.id}`);
  await d.getByTestId('add-card').click();
  await shot(d, 'a6-dark-card-editor', { wait: 400 });
  await d.context().close();
  const dm = await newPage({ dark: true, width: 390, height: 844 });
  await dm.goto(`${BASE}/`);
  await dm.getByRole('heading', { name: 'Recently added' }).waitFor();
  await shot(dm, 'a7-dark-m-library', { wait: 1000 });
  await dm.context().close();
}

// The test leaves the audiobook paused where it was.
await browser.close();

console.log(
  '\n' +
    results
      .map((r) => `${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.detail ? ` — ${r.detail}` : ''}`)
      .join('\n'),
);
if (consoleErrors.length)
  console.log(
    `\nConsole errors (${consoleErrors.length}):\n` +
      [...new Set(consoleErrors)].slice(0, 30).join('\n'),
  );
console.log(`\nScreenshots in ${OUT}`);
process.exit(results.some((r) => !r.ok) ? 1 : 0);
