import { chromium, type Browser, type BrowserContextOptions } from 'playwright-core';
import { createServer, type ViteDevServer } from 'vite-plus';
import { afterAll, beforeAll, expect, test } from 'vite-plus/test';

// Made-up data: Jo's shared book, with a file Sam added, one Lee added and Jo hid, and Jo's own notes.
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const sam = { id: id(2), name: 'Sam' };
const lee = { id: id(3), name: 'Lee' };
const added = '2026-01-01T00:00:00.000Z';
const edition = (n: number, over: Record<string, unknown> = {}) => ({
  id: id(n),
  kind: 'ebook',
  format: 'epub',
  title: 'A Made-up Voyage',
  narrators: [],
  sizeBytes: 2_000_000,
  files: [
    { id: id(n + 500), name: `voyage-${n}.epub`, sizeBytes: 2_000_000, mime: 'application/zip' },
  ],
  bookId: id(10),
  ...over,
});
const audio = { kind: 'audiobook', format: 'm4b', narrators: ['Rose Example'] };
const book = {
  id: id(10),
  title: 'A Made-up Voyage',
  sortTitle: 'Made-up Voyage, A',
  authors: [{ id: id(20), name: 'R. Example' }],
  coverColor: '#1f3a4d',
  hasEbook: true,
  hasAudiobook: true,
  addedAt: added,
  needsLook: false,
  shared: true,
  editions: [
    edition(40),
    edition(41, {
      format: 'pdf',
      title: 'Made-up maps',
      extent: 'companion',
    }),
    edition(42, { ...audio, addedBy: sam, shared: true }),
    edition(43, { ...audio, addedBy: lee, hidden: true }),
  ],
  tags: [],
  shelves: [],
  deck: { id: id(50), cardCount: 0, dueCount: 0 },
  jobs: [],
  readAlong: null,
  derived: [
    {
      id: id(60),
      bookId: id(10),
      kind: 'study_guide',
      title: 'Made-up guide',
      scope: {},
      sources: [],
      provenance: { madeBy: 'owner' },
      version: 1,
      versions: 1,
      format: 'markdown',
      sizeBytes: 100,
      contentUrl: '/none',
      createdAt: added,
      updatedAt: added,
    },
  ],
};
const home = {
  continue: [],
  recentlyAdded: [],
  total: 1,
  needsLookCount: 0,
  ownCount: 1,
  sharing: [],
  hasOtherPeople: true,
};
const effects = {
  operation: 'deleteEdition',
  book: { id: id(10), title: 'A Made-up Voyage', authors: ['R. Example'] },
  edition: {
    id: id(44),
    title: 'A Made-up Voyage',
    kind: 'ebook',
    label: 'EPUB',
    sizeBytes: 2_000_000,
    imported: false,
  },
  seenBy: 'you',
  lost: { place: true, transcript: false, readAlongWith: [], notes: [] },
  undo: { how: 'none' },
};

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

type Sent = { method: string; path: string; body: unknown; agreed: string | undefined };

async function open(
  path: string,
  {
    alone = false,
    shown = book,
    needs = [],
    settled = false,
    ...options
  }: BrowserContextOptions & {
    alone?: boolean;
    shown?: Record<string, unknown>;
    needs?: Record<string, unknown>[];
    /** The server says someone else dealt with it first. */
    settled?: boolean;
  } = {},
) {
  const context = await browser.newContext({
    viewport: { width: 1280, height: 900 },
    ...options,
  });
  const page = await context.newPage();
  page.setDefaultTimeout(8_000);
  const sent: Sent[] = [];
  await page.route('**/api/v1/**', async (route) => {
    const request = route.request();
    const { pathname } = new URL(request.url());
    const json = (body: unknown, status = 200) => route.fulfill({ status, json: body });
    if (request.method() !== 'GET') {
      sent.push({
        method: request.method(),
        path: pathname,
        body: request.postDataJSON(),
        agreed: request.headers()['carrel-agreed'],
      });
    }
    if (pathname.endsWith('/me'))
      return json({ user: { id: id(1), name: 'Jo', email: 'jo@example.test', role: 'member' } });
    if (pathname.endsWith('/settings'))
      return json({ newCardsPerDay: 20, theme: 'system', timeZone: 'UTC' });
    if (pathname.endsWith('/shelves')) return json({ items: [], shared: [] });
    if (pathname.endsWith('/study/summary')) return json({ due: 0, minutes: 0, fromBooks: [] });
    if (pathname.endsWith('/library/home'))
      return json(alone ? { ...home, hasOtherPeople: false } : home);
    if (pathname.endsWith(`/books/${id(10)}`)) return json(shown);
    if (pathname.endsWith(`/books/${id(11)}`))
      return json({ ...shown, id: id(11), shared: false, editions: [edition(70, { ...audio })] });
    if (pathname.endsWith('/needs-a-look')) return json({ items: needs });
    if (pathname.includes('/needs-a-look/'))
      return settled
        ? json({ error: { code: 'settled', message: 'This was settled already.' } }, 409)
        : json({ ok: true });
    if (pathname.endsWith('/preview')) return json({ ask: true, mark: 'mark-1', effects });
    if (pathname.includes('/editions/')) return json({ ok: true });
    if (pathname.endsWith('/jobs')) return json({ items: [] });
    return json({}, 404);
  });
  await page.goto(url + path);
  return { page, sent, close: () => context.close() };
}

test('each file and study item says who sees it, and is listed once', async () => {
  const { page, close } = await open(`/books/${id(10)}`);
  try {
    const study = page.getByRole('region', { name: 'Study' });
    const files = page.getByRole('region', { name: 'Files' });
    await files.getByTestId('seen-by').first().waitFor();
    const seen = async (row: ReturnType<typeof page.getByTestId>) =>
      (await row.getByTestId('seen-by').innerText()).replace('Seen by:', '').trim();

    const rows = files.getByTestId('edition-row');
    expect(await rows.count()).toBe(3);
    expect(await seen(rows.filter({ hasText: 'voyage-40.epub' }))).toBe('Everyone');
    expect(await seen(rows.filter({ hasText: 'Added by Sam' }))).toBe('Everyone');
    expect(await seen(rows.filter({ hasText: 'Added by Lee' }))).toBe('You and Lee');
    // The companion is under Study and not among the files as well.
    expect(await page.getByText('Made-up maps').count()).toBe(1);
    expect(await seen(study.getByTestId('edition-row'))).toBe('Everyone');
    // Notes are the maker's alone, also on a shared book.
    expect(await seen(study.getByRole('link', { name: /Made-up guide/ }))).toBe('Only you');
  } finally {
    await close();
  }
}, 30_000);

test('on a private book everything is one’s own, and with nobody else nothing says so', async () => {
  const mine = { ...book, shared: false, editions: [edition(40)], derived: [] };
  const { page, close } = await open(`/books/${id(10)}`, { shown: mine });
  try {
    await page.getByTestId('book-sharing').getByText('Only you see this book').waitFor();
    const row = page.getByRole('region', { name: 'Files' }).getByTestId('edition-row');
    expect(await row.getByTestId('seen-by').innerText()).toContain('Only you');
  } finally {
    await close();
  }
  const by = await open(`/books/${id(10)}`, { shown: mine, alone: true });
  try {
    await by.page.getByRole('region', { name: 'Files' }).getByTestId('edition-row').waitFor();
    await by.page.waitForLoadState('networkidle');
    expect(await by.page.getByTestId('seen-by').count()).toBe(0);
    expect(await by.page.getByTestId('book-sharing').count()).toBe(0);
  } finally {
    await by.close();
  }
}, 30_000);

test('making a file its own book asks first, and says what others lose', async () => {
  const { page, sent, close } = await open(`/books/${id(10)}`, {
    viewport: { width: 360, height: 740 },
    hasTouch: true,
  });
  try {
    await page.getByRole('button', { name: 'More for Made-up maps' }).click();
    await page.getByRole('menuitem', { name: 'Make it its own book…' }).click();
    const dialog = page.getByRole('dialog', { name: 'Make “Made-up maps” its own book?' });
    await dialog.getByText(/loses it with their place in it/).waitFor();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      360,
    );
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await dialog.waitFor({ state: 'detached' });
    expect(sent).toEqual([]);
  } finally {
    await close();
  }
}, 30_000);

const look = (over: Record<string, unknown>) => ({
  id: id(80),
  bookId: id(10),
  title: 'A Made-up Voyage',
  sourceLabel: 'A made-up folder',
  action: 'merge',
  createdAt: added,
  ...over,
});

test('merging shows both books and waits for a yes', async () => {
  const { page, sent, close } = await open('/settings/sources', {
    needs: [
      look({
        kind: 'uncertain_match',
        reason: 'Might be the same book',
        bookId: id(11),
        candidateBookId: id(10),
      }),
    ],
  });
  try {
    await page.getByRole('button', { name: 'Merge…' }).click();
    const dialog = page.getByRole('dialog', { name: 'Merge these two books?' });
    await dialog.getByRole('region', { name: 'Stays: A Made-up Voyage' }).waitFor();
    await dialog.getByRole('region', { name: 'Goes into it: A Made-up Voyage' }).waitFor();
    // Two books of one title are told apart, and no undo is promised.
    expect(await dialog.getByTestId('merge-sharing').innerText()).toContain('the other one');
    await dialog.getByText(/There is no undo/).waitFor();
    expect(sent).toEqual([]);
    await dialog.getByRole('button', { name: 'Merge', exact: true }).click();
    await dialog.waitFor({ state: 'detached' });
    expect(sent.map((s) => s.body)).toEqual([{ action: 'merge' }]);
  } finally {
    await close();
  }
}, 30_000);

const second = {
  ...book,
  editions: [edition(40), edition(44)],
  derived: [],
};
const duplicate = look({ kind: 'duplicate', reason: 'Looks like a second copy' });

test('a second copy is removed by name, not merged', async () => {
  const { page, sent, close } = await open('/settings/sources', {
    shown: second,
    needs: [{ ...duplicate, editionId: id(44) }],
    settled: true,
  });
  try {
    expect(await page.getByRole('button', { name: 'Merge…' }).count()).toBe(0);
    await page.getByRole('button', { name: 'Remove this copy…' }).click();
    const dialog = page.getByRole('dialog', { name: 'Remove this copy?' });
    await dialog.getByText('The other copy stays: voyage-40.epub').waitFor();
    await dialog.getByText('This can’t be undone.').waitFor();
    await dialog.getByRole('button', { name: 'Remove this copy' }).click();
    // Someone else got there first.
    await page.getByText('That was dealt with already.').waitFor();
    await dialog.waitFor({ state: 'detached' });
  } finally {
    await close();
  }
  expect(sent.map((s) => s.path.split('/api/v1')[1])).toEqual([
    '/preview',
    `/needs-a-look/${id(80)}`,
  ]);
}, 30_000);

test('when the server doesn’t say which copy, the book is opened instead', async () => {
  const { page, close } = await open('/settings/sources', {
    shown: second,
    needs: [duplicate],
    viewport: { width: 360, height: 740 },
    hasTouch: true,
  });
  try {
    await page.getByRole('link', { name: 'Open the book' }).waitFor();
    expect(await page.getByRole('button', { name: /Remove this copy|Merge/ }).count()).toBe(0);
    // The explanation stands above the buttons.
    const reason = await page.getByText('Looks like a second copy').boundingBox();
    const dismiss = await page.getByRole('button', { name: 'Dismiss' }).boundingBox();
    expect(reason!.y + reason!.height).toBeLessThanOrEqual(dismiss!.y);
    expect(dismiss!.x + dismiss!.width).toBeLessThanOrEqual(360);
  } finally {
    await close();
  }
}, 30_000);
