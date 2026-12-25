import { chromium, type Browser, type BrowserContextOptions, type Locator } from 'playwright-core';
import { createServer, type ViteDevServer } from 'vite-plus';
import { afterAll, beforeAll, expect, test, vi } from 'vite-plus/test';
import { answer } from './answer';
import { hold, WAYS } from './press';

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
    {
      id: id(n + 500),
      name: `voyage-${n}.epub`,
      sizeBytes: 2_000_000,
      mime: 'application/zip',
      url: '/none',
    },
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
    deletes = [],
    lastOne = false,
    ...options
  }: BrowserContextOptions & {
    /** The server refuses to take the file away: it is the only one others can open in the shared book */
    lastOne?: boolean;
    alone?: boolean;
    shown?: Record<string, unknown>;
    needs?: Record<string, unknown>[];
    /** What the server answers to each removal in turn; after those, that it's done. */
    deletes?: ('changed' | 'gone')[];
  } = {},
) {
  const context = await browser.newContext({
    viewport: { width: 1280, height: 900 },
    ...options,
  });
  const page = await context.newPage();
  page.setDefaultTimeout(8_000);
  const sent: Sent[] = [];
  const answers = [...deletes];
  await page.route('**/api/v1/**', async (route) => {
    const request = route.request();
    const { pathname } = new URL(request.url());
    const json = (body: unknown, status = 200) => answer(route, { status, json: body });
    // (The live updates: nothing happens.)
    if (pathname.endsWith('/events')) return;
    // (A file is sent as it is, not as JSON.)
    if (pathname.endsWith('/uploads')) return json({ id: id(90), name: 'a.epub', sizeBytes: 4 });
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
    if (pathname.includes('/needs-a-look/')) return json({ ok: true });
    if (request.method() === 'DELETE') {
      const answer = answers.shift();
      if (answer === 'changed')
        return json({ error: { code: 'changed', message: 'Words for an agent.' } }, 409);
      if (answer === 'gone') return json({ error: { code: 'not_found', message: 'Gone.' } }, 404);
      return json({ ok: true });
    }
    if (lastOne && (pathname.endsWith('/preview') || pathname.endsWith('/hiding')))
      return json(
        { error: { code: 'last_shared', message: 'This is the only file others can open.' } },
        409,
      );
    if (pathname.endsWith('/preview')) return json({ ask: true, mark: 'mark-1', effects });
    if (pathname.endsWith(`/books/${id(10)}/editions`)) return json(edition(91));
    if (/\/editions\/[^/]+\/(sharing|hiding)$/.test(pathname))
      return json({ id: pathname.split('/').at(-2), ...request.postDataJSON() });
    if (pathname.includes('/editions/')) return json({ ok: true });
    if (pathname.endsWith('/merge')) return json(shown);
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

test('removing a file on the book page sends the mark too', async () => {
  const { page, sent, close } = await open(`/books/${id(10)}`);
  try {
    await page.getByRole('button', { name: 'More for Made-up maps' }).click();
    await page.getByRole('menuitem', { name: 'Remove…' }).click();
    const dialog = page.getByRole('dialog', { name: 'Remove this edition?' });
    await dialog.getByRole('button', { name: 'Remove', exact: true }).click();
    await dialog.waitFor({ state: 'detached' });
    expect(sent.map((s) => [s.method, s.agreed])).toEqual([
      ['POST', undefined],
      ['DELETE', 'mark-1'],
    ]);
  } finally {
    await close();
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
  const shown = { ...book };
  const { page, sent, close } = await open('/settings/sources', {
    shown: shown,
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
    await page.getByRole('button', { name: 'Merge…' }).waitFor();
    await page.waitForLoadState('networkidle');
    // Shared since the row was drawn: the question is about the book as it is now.
    shown.title = 'A Renamed Voyage';
    await page.getByRole('button', { name: 'Merge…' }).click();
    const dialog = page.getByRole('dialog', { name: 'Merge these two books?' });
    await dialog.getByRole('region', { name: 'Stays: A Renamed Voyage' }).waitFor();
    await dialog.getByRole('region', { name: 'Goes into it: A Renamed Voyage' }).waitFor();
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
  editions: [
    edition(40, { addedAt: '2026-01-02T10:00:00.000Z' }),
    edition(44, { addedAt: '2026-03-04T10:00:00.000Z' }),
  ],
  derived: [],
};
const duplicate = look({ kind: 'duplicate', reason: 'Looks like a second copy' });
const copies = { ...duplicate, editionId: id(44) };
const paths = (sent: Sent[]) => sent.map((s) => `${s.method} ${s.path.split('/api/v1')[1]}`);

test('a second copy is removed by name, with the mark of what was agreed to', async () => {
  const { page, sent, close } = await open('/settings/sources', {
    shown: second,
    needs: [copies],
    deletes: ['changed'],
  });
  try {
    expect(await page.getByRole('button', { name: 'Merge…' }).count()).toBe(0);
    await page.getByRole('button', { name: 'Remove this copy…' }).click();
    const dialog = page.getByRole('dialog', { name: 'Remove this copy?' });
    // The same is said of the one that goes and the one that stays.
    await dialog.getByText(/This copy: voyage-44\.epub \(1\.9 MB\), added .*March.*2026/).waitFor();
    await dialog
      .getByText(/The other copy stays: voyage-40\.epub \(1\.9 MB\), added .*January.*2026/)
      .waitFor();
    const remove = dialog.getByRole('button', { name: 'Remove this copy' });
    await remove.click();
    // It changed since: nothing went, and the question is asked again.
    await page.getByText(/nothing was removed/).waitFor();
    await remove.click();
    await page.getByText('Removed the second copy.').waitFor();
    await dialog.waitFor({ state: 'detached' });
  } finally {
    await close();
  }
  expect(paths(sent)).toEqual([
    'POST /preview',
    `DELETE /editions/${id(44)}`,
    'POST /preview',
    `DELETE /editions/${id(44)}`,
  ]);
  expect(sent.filter((s) => s.method === 'DELETE').map((s) => s.agreed)).toEqual([
    'mark-1',
    'mark-1',
  ]);
}, 30_000);

test('a copy that someone else removed first is said calmly', async () => {
  const { page, close } = await open('/settings/sources', {
    shown: second,
    needs: [copies],
    deletes: ['gone'],
  });
  try {
    await page.getByRole('button', { name: 'Remove this copy…' }).click();
    const dialog = page.getByRole('dialog', { name: 'Remove this copy?' });
    await dialog.getByRole('button', { name: 'Remove this copy' }).click();
    await page.getByText('That was dealt with already.').waitFor();
    await dialog.waitFor({ state: 'detached' });
  } finally {
    await close();
  }
}, 30_000);

test('nothing is offered when the other copy has gone since the row was drawn', async () => {
  const shown = { ...second };
  const { page, sent, close } = await open('/settings/sources', { shown, needs: [copies] });
  try {
    await page.getByRole('button', { name: 'Remove this copy…' }).waitFor();
    await page.waitForLoadState('networkidle');
    shown.editions = second.editions.slice(1);
    await page.getByRole('button', { name: 'Remove this copy…' }).click();
    const dialog = page.getByRole('dialog', { name: 'Remove this copy?' });
    await dialog.getByText(/there is no second copy to remove/).waitFor();
    expect(await dialog.getByRole('button', { name: 'Remove this copy' }).count()).toBe(0);
  } finally {
    await close();
  }
  expect(paths(sent)).toEqual(['POST /preview']);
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

test('a file added to one’s shared book is private unless it is said to be shared', async () => {
  const { page, sent, close } = await open(`/books/${id(10)}`);
  try {
    for (const share of [false, true]) {
      await page.getByRole('button', { name: 'Add a file' }).click();
      const dialog = page.getByRole('dialog', { name: 'Add a file' });
      const box = dialog.getByRole('checkbox', { name: /Share it with everyone here/ });
      expect(await box.isChecked()).toBe(false);
      if (share) await box.check();
      await dialog.getByTestId('edition-files').setInputFiles({
        name: 'a.epub',
        mimeType: 'application/zip',
        buffer: Buffer.from('made'),
      });
      await dialog.getByTestId('add-file-yes').click();
      await dialog.waitFor({ state: 'detached' });
    }
    expect(sent.map((s) => s.body)).toEqual([
      { files: [{ upload: id(90) }] },
      { files: [{ upload: id(90) }], share: true },
    ]);
  } finally {
    await close();
  }
}, 30_000);

test('merging into a shared book asks whether to share what moves into it', async () => {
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
    await dialog.getByText(/Only you will see what comes from/).waitFor();
    await dialog.getByRole('checkbox', { name: 'Share it with everyone here' }).check();
    await dialog.getByText(/so they will see/).waitFor();
    await dialog.getByRole('button', { name: 'Merge', exact: true }).click();
    await dialog.waitFor({ state: 'detached' });
    expect(sent.map((s) => s.body)).toEqual([{ action: 'merge', share: true }]);
  } finally {
    await close();
  }
}, 30_000);

test('the choice to share is for the books it was made for, and no others', async () => {
  const { page, sent, close } = await open(`/books/${id(10)}`);
  try {
    await page.route('**/api/v1/books?*', (route) =>
      answer(route, {
        json: {
          items: ['Alpha', 'Beta'].map((title, i) => ({
            ...book,
            id: id(11 + i),
            title,
            shared: false,
          })),
          total: 2,
        },
      }),
    );
    await page.getByTestId('add-to-study').click();
    const picker = page.getByTestId('book-picker');
    const box = page.getByRole('checkbox', { name: /Share (it|them) with everyone here/ });
    await picker.getByText('Alpha').click();
    await box.check();
    // Another book picked with it: the tick was for Alpha alone.
    await picker.getByText('Beta').click();
    expect(await box.isChecked()).toBe(false);
    await box.check();
    await picker.getByText('Alpha').click();
    await picker.getByText('Beta').click();
    await box.waitFor({ state: 'detached' });
    await picker.getByText('Beta').click();
    expect(await box.isChecked()).toBe(false);
    await page.getByRole('button', { name: 'Add 1 book' }).click();
    await page.getByRole('dialog', { name: 'Add to Study' }).waitFor({ state: 'detached' });
    expect(sent.map((s) => s.body)).toEqual([{ bookIds: [id(12)] }]);
  } finally {
    await close();
  }
}, 30_000);

test('a file is removed by a press that began when what goes with it was on screen', async () => {
  // (On a phone: there the button stays where it is when the answer comes.)
  const { page, sent, close } = await open(`/books/${id(10)}`, {
    viewport: { width: 390, height: 844 },
    hasTouch: true,
  });
  try {
    let answerIt = () => {};
    const looked = new Promise<void>((done) => (answerIt = done));
    await page.route('**/api/v1/preview', async (r) => (await looked, r.fallback()));
    const gone = () => sent.filter((s) => s.method === 'DELETE');
    await page.getByRole('button', { name: 'More for Made-up maps' }).click();
    await page.getByRole('menuitem', { name: 'Remove…' }).click();
    const dialog = page.getByRole('dialog', { name: 'Remove this edition?' });
    const remove = dialog.getByRole('button', { name: 'Remove', exact: true });
    const lift = await hold(page, remove);
    answerIt();
    await expect.poll(() => remove.isEnabled()).toBe(true);
    await lift();
    await page.waitForTimeout(100);
    expect(gone()).toEqual([]);
    await WAYS.touch!(page, remove);
    await dialog.waitFor({ state: 'detached' });
    expect(gone().map((s) => s.agreed)).toEqual(['mark-1']);
  } finally {
    await close();
  }
}, 30_000);

test('taking the last file others can open out of a shared book offers to stop sharing', async () => {
  const { page, sent, close } = await open(`/books/${id(10)}`, { lastOne: true });
  try {
    const stop = page.getByRole('dialog', { name: 'Stop sharing “A Made-up Voyage”?' });
    const more = page.getByRole('button', { name: 'More for Made-up maps' });
    await more.click();
    await page.getByRole('menuitem', { name: 'Hide from everyone else' }).click();
    await stop.getByText(/can’t be hidden by itself/).waitFor();
    await stop.getByRole('button', { name: 'Cancel' }).click();
    await stop.waitFor({ state: 'detached' });

    await more.click();
    await page.getByRole('menuitem', { name: 'Remove…' }).click();
    const removing = page.getByRole('dialog', { name: 'Remove this edition?' });
    await removing.getByRole('button', { name: 'Stop sharing the book…' }).click();
    await stop.getByText(/then you can remove it/).waitFor();
    // Only an offer: nothing has changed until they say so.
    expect(sent.filter((s) => s.path.endsWith('/sharing'))).toEqual([]);
  } finally {
    await close();
  }
}, 30_000);

test('the choice to share doesn’t follow the dialog to the page one goes back to', async () => {
  const { page, sent, close } = await open(`/books/${id(10)}`, {
    shown: { ...book, shared: false, editions: book.editions.slice(0, 2) },
  });
  try {
    const made = {
      ...book,
      id: id(11),
      title: 'Private maps',
      shared: false,
      editions: [edition(41)],
    };
    const target = { ...book, id: id(12), title: 'Shared atlas', shared: true };
    await page.route('**/api/v1/books?*', (r) =>
      answer(r, { json: { items: [target], total: 1 } }),
    );
    await page.route(`**/api/v1/books/${id(11)}`, (r) => answer(r, { json: made }));
    await page.route(`**/api/v1/books/${id(12)}`, (r) => answer(r, { json: target }));
    await page.route('**/api/v1/editions/*/separate', (r) => answer(r, { json: made }));
    await page.getByRole('button', { name: 'More for Made-up maps' }).click();
    await page.getByRole('menuitem', { name: 'Make it its own book…' }).click();
    await page.getByRole('button', { name: 'Make it its own book', exact: true }).click();
    await page.getByRole('button', { name: 'Open', exact: true }).click();
    await page.getByRole('heading', { name: 'Private maps', exact: true }).waitFor();
    await page.getByRole('button', { name: 'More actions' }).click();
    await page.getByRole('menuitem', { name: /Move into another book/ }).click();
    await page.getByTestId('book-picker').getByText('Shared atlas').click();
    const box = page.getByRole('checkbox', { name: /Share it with everyone/ });
    await box.check();
    // The dialog is still open, now about the book one came from: nothing was ticked for that one.
    await page.goBack();
    await page.getByRole('dialog').getByText(`What is “${book.title}” to it?`).waitFor();
    expect(await box.isChecked()).toBe(false);
    await page.getByRole('button', { name: 'Move', exact: true }).click();
    await page.getByRole('dialog').waitFor({ state: 'detached' });
    expect(sent.at(-1)!.body).toEqual({ bookIds: [id(10)], as: 'companion' });
  } finally {
    await close();
  }
}, 30_000);

test('the choice to share is dropped when other files are chosen', async () => {
  const { page, sent, close } = await open(`/books/${id(10)}`);
  try {
    await page.getByRole('button', { name: 'Add a file' }).click();
    const dialog = page.getByRole('dialog', { name: 'Add a file' });
    const choose = (name: string) =>
      dialog
        .getByTestId('edition-files')
        .setInputFiles({ name, mimeType: 'application/zip', buffer: Buffer.from('made') });
    await choose('a.epub');
    const box = dialog.getByRole('checkbox');
    await box.check();
    await choose('b.epub');
    expect(await box.isChecked()).toBe(false);
    await dialog.getByTestId('add-file-yes').click();
    await dialog.waitFor({ state: 'detached' });
    expect(sent.at(-1)!.body).toEqual({ files: [{ upload: id(90) }] });
  } finally {
    await close();
  }
}, 30_000);

/** What `POST /preview` says of sharing the made-up book, with these files for everyone to see. */
const sharingOf = (...labels: string[]) => ({
  ask: true,
  mark: `mark-${labels.join('-')}`,
  effects: {
    operation: 'setBookSharing',
    shared: true,
    undo: { how: 'opposite' },
    books: [
      {
        id: id(10),
        title: book.title,
        authors: ['R. Example'],
        already: false,
        hidden: [],
        readAlongs: [],
        files: labels.map((label, i) => ({
          id: id(40 + i),
          title: book.title,
          label,
          kind: 'ebook',
          opens: true,
        })),
      },
    ],
  },
});

test('before a book is shared, what everyone will see is listed, and only that is shared', async () => {
  const { page, sent, close } = await open(`/books/${id(10)}`, {
    shown: { ...book, shared: false, editions: book.editions.slice(0, 2) },
  });
  try {
    // By the time it is said yes to, another file is there.
    const answers = [sharingOf('EPUB'), sharingOf('EPUB', 'PDF')];
    await page.route('**/api/v1/preview', (r) =>
      answer(r, { json: answers.length > 1 ? answers.shift()! : answers[0] }),
    );
    await page.route('**/api/v1/books/sharing', (r) => {
      sent.push({
        method: 'PUT',
        path: 'sharing',
        body: r.request().postDataJSON(),
        agreed: r.request().headers()['carrel-agreed'],
      });
      return answer(r, { json: { failed: [] } });
    });
    await page.getByRole('button', { name: 'More actions' }).click();
    await page.getByRole('menuitem', { name: 'Share with everyone here…' }).click();
    const dialog = page.getByRole('dialog', { name: `Share “${book.title}”?` });
    const seen = dialog.getByRole('list', { name: `Files of ${book.title}` });
    await seen.getByText('EPUB').waitFor();
    await dialog.getByTestId('sharing-yes').click();
    await dialog.getByRole('alert').getByText('It changed while you were looking').waitFor();
    await seen.getByText('PDF').waitFor();
    expect(sent).toEqual([]);
    await dialog.getByTestId('sharing-yes').click();
    await dialog.waitFor({ state: 'detached' });
    expect(sent.map((s) => [s.body, s.agreed])).toEqual([
      [{ bookIds: [id(10)], shared: true }, 'mark-EPUB-PDF'],
    ]);
  } finally {
    await close();
  }
}, 30_000);

test('a press on Share that began before the new list was there shares nothing', async () => {
  const { page, sent, close } = await open(`/books/${id(10)}`, {
    shown: { ...book, shared: false, editions: book.editions.slice(0, 2) },
  });
  try {
    let looks = 0;
    let answerIt = () => {};
    await page.route('**/api/v1/preview', async (r) => {
      if (++looks === 3) await new Promise<void>((done) => (answerIt = done));
      return answer(r, { json: looks === 1 ? sharingOf('EPUB') : sharingOf('EPUB', 'PDF') });
    });
    await page.route('**/api/v1/books/sharing', (r) => {
      sent.push({
        method: 'PUT',
        path: 'sharing',
        body: r.request().postDataJSON(),
        agreed: r.request().headers()['carrel-agreed'],
      });
      return answer(r, { json: { failed: [] } });
    });
    await page.getByRole('button', { name: 'More actions' }).click();
    await page.getByRole('menuitem', { name: 'Share with everyone here…' }).click();
    const dialog = page.getByRole('dialog', { name: `Share “${book.title}”?` });
    await dialog.getByTestId('sharing-yes').click();
    await expect.poll(() => looks).toBe(3);
    await dialog.getByRole('alert').getByText('It changed while you were looking').waitFor();
    const lift = await hold(page, dialog.getByTestId('sharing-yes'));
    answerIt();
    await dialog.getByText('PDF').first().waitFor();
    await page.waitForTimeout(100);
    expect(await dialog.getByTestId('sharing-yes').isEnabled()).toBe(true);
    // (Another press or key meanwhile has nothing to do with it.)
    await page.keyboard.press('a');
    await lift();
    await page.waitForTimeout(200);
    expect(sent).toEqual([]);
    await dialog.getByTestId('sharing-yes').click();
    await dialog.waitFor({ state: 'detached' });
    expect(sent).toHaveLength(1);
  } finally {
    await close();
  }
}, 30_000);

test.each(Object.keys(WAYS))(
  'sharing takes one press: %s',
  async (way) => {
    const press = WAYS[way]!;
    const { page, sent, close } = await open(`/books/${id(10)}`, {
      shown: { ...book, shared: false, editions: book.editions.slice(0, 2) },
      hasTouch: true,
    });
    try {
      await page.route('**/api/v1/preview', (r) => answer(r, { json: sharingOf('EPUB') }));
      await page.route('**/api/v1/books/sharing', (r) => {
        sent.push({ method: 'PUT', path: 'sharing', body: undefined, agreed: undefined });
        return answer(r, { json: { failed: [] } });
      });
      await page.getByRole('button', { name: 'More actions' }).click();
      await page.getByRole('menuitem', { name: 'Share with everyone here…' }).click();
      const dialog = page.getByRole('dialog', { name: `Share “${book.title}”?` });
      await dialog.getByText('EPUB').first().waitFor();
      await press(page, dialog.getByTestId('sharing-yes'));
      await dialog.waitFor({ state: 'detached' });
      expect(sent).toHaveLength(1);
    } finally {
      await close();
    }
  },
  30_000,
);

test('after a rename, the question names the book by its title now', async () => {
  const { page, close } = await open(`/books/${id(10)}`, {
    shown: { ...book, shared: false, editions: [edition(40)] },
  });
  try {
    const renamed = sharingOf('EPUB');
    renamed.mark = 'mark-renamed';
    renamed.effects.books[0]!.title = 'A Second Voyage';
    renamed.effects.books[0]!.files[0]!.title = 'A Second Voyage';
    const answers = [sharingOf('EPUB'), renamed];
    await page.route('**/api/v1/preview', (r) =>
      answer(r, { json: answers.length > 1 ? answers.shift()! : answers[0] }),
    );
    await page.getByRole('button', { name: 'More actions' }).click();
    await page.getByRole('menuitem', { name: 'Share with everyone here…' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByTestId('sharing-yes').click();
    await dialog.getByRole('alert').getByText('It changed while you were looking').waitFor();
    await page.getByRole('dialog', { name: 'Share “A Second Voyage”?' }).waitFor();
    await dialog.getByRole('list', { name: 'Files of A Second Voyage' }).waitFor();
    expect(await dialog.innerText()).not.toContain(book.title);
  } finally {
    await close();
  }
}, 30_000);

/** What `POST /preview` says of showing a file of the made-up book again. */
const showingOf = (seenBy: 'everyone' | 'you') => ({
  ask: true,
  mark: `mark-${seenBy}`,
  effects: {
    operation: 'setEditionHidden',
    book: { id: id(10), title: book.title, authors: ['R. Example'] },
    edition: { id: id(41), title: book.title },
    hidden: false,
    already: false,
    seenBy,
    undo: { how: 'opposite' },
  },
});

test.each([
  ['nobody else sees it, and it’s done without a question', 'you'],
  ['the book has been shared since the page was read, and it asks', 'everyone'],
] as const)(
  'showing a hidden file of a private book: %s',
  async (_, seenBy) => {
    const { page, sent, close } = await open(`/books/${id(10)}`, {
      shown: {
        ...book,
        shared: false,
        editions: [edition(40), edition(41, { hidden: true, format: 'pdf' })],
      },
    });
    try {
      await page.route('**/api/v1/preview', (r) => answer(r, { json: showingOf(seenBy) }));
      await page
        .getByRole('button', { name: /^More for/ })
        .last()
        .click();
      await page.getByRole('menuitem', { name: 'Show to everyone here' }).click();
      if (seenBy === 'everyone') {
        const dialog = page.getByRole('dialog', { name: 'Show this file?' });
        await dialog.getByText('Everyone who sees the book will see').waitFor();
        expect(sent).toEqual([]);
      } else {
        await page.getByText('Others see it once you share the book.').waitFor();
        // The mark goes along all the same.
        expect(sent.map((s) => [s.path.endsWith('/hiding'), s.agreed])).toEqual([
          [true, 'mark-you'],
        ]);
      }
    } finally {
      await close();
    }
  },
  30_000,
);

test('sharing a file that the book’s owner has hidden meanwhile doesn’t say that everyone sees it', async () => {
  const { page, close } = await open(`/books/${id(10)}`, {
    shown: {
      ...book,
      sharedBy: sam,
      editions: [edition(40), edition(41, { yours: true, format: 'pdf' })],
    },
  });
  try {
    await page.route('**/api/v1/preview', (r) =>
      answer(r, {
        json: {
          ask: true,
          mark: 'mark-back',
          effects: {
            operation: 'setEditionSharing',
            book: { id: id(10), title: book.title, authors: ['R. Example'] },
            edition: { id: id(41), title: book.title },
            shared: true,
            already: false,
            undo: { how: 'opposite' },
          },
        },
      }),
    );
    // Shared from another device since, and hidden there: the server has nothing left to do.
    await page.route('**/api/v1/editions/*/sharing', (r) =>
      answer(r, {
        json: edition(41, { yours: true, format: 'pdf', shared: true, hiddenByOwner: true }),
      }),
    );
    await page
      .getByRole('button', { name: /^More for/ })
      .last()
      .click();
    await page.getByRole('menuitem', { name: 'Share with everyone here' }).click();
    const dialog = page.getByRole('dialog', { name: 'Share this file?' });
    await dialog.getByRole('button', { name: 'Share with everyone here' }).click();
    await page.getByText('“Sam” sees it now. Nobody else does until they show it.').waitFor();
  } finally {
    await close();
  }
}, 30_000);

test('showing a file to everyone asks first, and says what with', async () => {
  // (On a phone: there the button stays where it is when the answer comes.)
  const { page, sent, close } = await open(`/books/${id(10)}`, {
    viewport: { width: 390, height: 844 },
    hasTouch: true,
  });
  try {
    let looks = 0;
    let answerIt = () => {};
    const looked = new Promise<void>((done) => (answerIt = done));
    await page.route('**/api/v1/preview', async (r) => {
      // (The first is whether to ask at all.)
      if (++looks > 1) await looked;
      return answer(r, {
        json: {
          ask: true,
          mark: 'mark-show',
          effects: {
            operation: 'setEditionHidden',
            book: { id: id(10), title: book.title, authors: ['R. Example'] },
            edition: { id: id(43), title: book.title },
            hidden: false,
            already: false,
            seenBy: 'everyone',
            undo: { how: 'opposite' },
          },
        },
      });
    });
    await page
      .getByRole('button', { name: /^More for/ })
      .last()
      .click();
    await page.getByRole('menuitem', { name: 'Show to everyone here' }).click();
    // A press that began before that was on screen isn't a yes to it.
    const checking = page.getByRole('dialog').filter({ hasText: 'Checking who will see it' });
    const lift = await hold(page, checking.getByRole('button', { name: 'Show to everyone here' }));
    answerIt();
    const dialog = page.getByRole('dialog', { name: 'Show this file?' });
    await dialog.getByText('Everyone who sees the book will see').waitFor();
    await lift();
    await page.waitForTimeout(100);
    expect(sent).toEqual([]);
    await dialog.getByRole('button', { name: 'Show to everyone here' }).click();
    await dialog.waitFor({ state: 'detached' });
    expect(sent.map((s) => [s.method, s.path.endsWith('/hiding'), s.body, s.agreed])).toEqual([
      ['PUT', true, { hidden: false }, 'mark-show'],
    ]);
  } finally {
    await close();
  }
}, 30_000);

/** A study guide of the made-up book, as `GET /derived/:id` gives it. */
const guide = (more: Record<string, unknown> = {}) => ({
  ...book.derived[0]!,
  shown: 1,
  body: 'What the guide says',
  history: [
    {
      version: 1,
      createdAt: added,
      provenance: { madeBy: 'owner' },
      format: 'markdown',
      sizeBytes: 100,
    },
  ],
  ...more,
});

test('what others shared is listed under Study with whose it is', async () => {
  const theirs = { ...book.derived[0]!, id: id(61), title: 'Sam’s guide', by: sam };
  const { page, close } = await open(`/books/${id(10)}`, {
    shown: {
      ...book,
      derived: [{ ...book.derived[0]!, shared: true }],
      sharedDerived: [theirs],
    },
  });
  try {
    const rows = page.getByTestId('derived-row');
    await rows.nth(1).waitFor();
    expect(await rows.nth(0).innerText()).toContain('Everyone');
    expect(await rows.nth(1).innerText()).toContain('Shared by Sam');
  } finally {
    await close();
  }
}, 30_000);

test('a study guide is shared from its page after the question, and removing it says who loses it', async () => {
  const { page, close } = await open(`/books/${id(10)}/notes/${id(60)}`);
  try {
    let shared = false;
    const puts: unknown[] = [];
    await page.route('**/api/v1/derived/**', (r) => {
      if (r.request().method() === 'PUT') {
        shared = true;
        puts.push([r.request().postDataJSON(), r.request().headers()['carrel-agreed']]);
      }
      return answer(r, { json: guide(shared ? { shared: true } : {}) });
    });
    await page.route('**/api/v1/preview', (r) =>
      answer(r, {
        json: {
          ask: true,
          mark: 'mark-guide',
          effects: {
            operation: 'setDerivedSharing',
            book: { id: id(10), title: book.title, authors: ['R. Example'] },
            item: { id: id(60), title: 'Made-up guide', kind: 'study_guide' },
            shared: true,
            already: false,
            undo: { how: 'opposite' },
          },
        },
      }),
    );
    await page.getByRole('button', { name: 'More actions' }).click();
    await page.getByRole('menuitem', { name: 'Share with everyone here' }).click();
    const dialog = page.getByRole('dialog', { name: 'Share this with everyone here?' });
    await dialog.getByText('the study guide “Made-up guide”').waitFor();
    expect(puts).toEqual([]);
    await dialog.getByRole('button', { name: 'Share with everyone here' }).click();
    await dialog.waitFor({ state: 'detached' });
    expect(puts).toEqual([[{ shared: true }, 'mark-guide']]);
    await page.getByRole('button', { name: 'More actions' }).click();
    await page.getByRole('menuitem', { name: 'Stop sharing' }).waitFor();
    await page.getByRole('menuitem', { name: 'Remove' }).click();
    await page
      .getByRole('dialog')
      .getByText('Others here who can read it now lose it too.')
      .waitFor();
  } finally {
    await close();
  }
}, 30_000);

test('sharing a guide that the book’s owner hides is headed by their name, not by everyone', async () => {
  const { page, close } = await open(`/books/${id(10)}/notes/${id(60)}`, {
    shown: { ...book, sharedBy: sam },
  });
  try {
    await page.route('**/api/v1/derived/**', (r) =>
      answer(r, { json: guide({ hiddenByOwner: true }) }),
    );
    await page.route('**/api/v1/preview', (r) =>
      answer(r, {
        json: {
          ask: true,
          mark: 'mark-hidden',
          effects: {
            operation: 'setDerivedSharing',
            book: { id: id(10), title: book.title, authors: ['R. Example'] },
            item: { id: id(60), title: 'Made-up guide', kind: 'study_guide' },
            shared: true,
            hiddenBy: 'Sam',
            already: false,
            undo: { how: 'opposite' },
          },
        },
      }),
    );
    await page.getByRole('button', { name: 'More actions' }).click();
    await page.getByRole('menuitem', { name: 'Share with everyone here' }).click();
    const dialog = page.getByRole('dialog', { name: 'Share this with “Sam”?' });
    await dialog.getByRole('button', { name: 'Share', exact: true }).waitFor();
    expect(await dialog.getByRole('button').allInnerTexts()).not.toContain(
      'Share with everyone here',
    );
  } finally {
    await close();
  }
}, 30_000);

test.each([
  ['the book’s owner can hide it', undefined, ['Hide from everyone else']],
  ['nobody else can do anything with it', lee, []],
] as const)(
  'of a guide that someone else shared, %s',
  async (_, sharedBy, actions) => {
    const { page, close } = await open(`/books/${id(10)}/notes/${id(60)}`, {
      shown: { ...book, ...(sharedBy ? { sharedBy } : {}) },
    });
    try {
      await page.route('**/api/v1/derived/**', (r) => answer(r, { json: guide({ by: sam }) }));
      await page.getByText('Shared by Sam').waitFor();
      await page.getByText('What the guide says').waitFor();
      // Sam added it, so nothing says that the reader did.
      expect(await page.getByText('Added by you').count()).toBe(0);
      const more = page.getByRole('button', { name: 'More actions' });
      expect(await more.count()).toBe(actions.length);
      if (actions.length) {
        await more.click();
        expect(await page.getByRole('menuitem').allInnerTexts()).toEqual([...actions]);
      }
    } finally {
      await close();
    }
  },
  30_000,
);

test('a shared guide whose newest version is a PDF keeps its row, and opens or downloads from its page', async () => {
  const pdf = { ...book.derived[0]!, format: 'pdf' };
  const theirs = { ...pdf, id: id(61), title: 'Sam’s guide', by: sam };
  const { page, close } = await open(`/books/${id(10)}`, {
    shown: { ...book, derived: [{ ...pdf, shared: true }], sharedDerived: [theirs] },
  });
  try {
    const rows = page.getByTestId('derived-row');
    await rows.nth(1).waitFor();
    expect(await rows.nth(0).innerText()).toContain('PDF');
    expect(await rows.nth(0).innerText()).toContain('Everyone');
    expect(await rows.nth(1).innerText()).toContain('Shared by Sam');
    await page.route('**/api/v1/derived/**', (r) =>
      answer(r, { json: guide({ format: 'pdf', body: undefined, shared: true }) }),
    );
    await rows.nth(0).click();
    await page.getByRole('link', { name: 'Open it' }).waitFor();
    expect(await page.getByRole('link', { name: 'Download' }).getAttribute('href')).toBe(
      '/none?version=1',
    );
  } finally {
    await close();
  }
}, 30_000);

test('an old link to a guide that has moved goes by the book it is in now', async () => {
  // The link names one book, the guide is in another.
  const { page, close } = await open(`/books/${id(11)}/notes/${id(60)}`);
  try {
    await page.route('**/api/v1/derived/**', (r) => answer(r, { json: guide() }));
    await page.getByText(`Study guide · ${book.title}`).waitFor();
    await page.getByRole('button', { name: 'More actions' }).click();
    // Of the book it is in, which is shared: so it can be.
    await page.getByRole('menuitem', { name: 'Share with everyone here' }).waitFor();
  } finally {
    await close();
  }
}, 30_000);

/** Where it says that, and nothing more. */
const saying = (seen: Locator, who: string) =>
  seen.filter({ hasText: new RegExp(`^\\s*Seen by:\\s*${who}\\s*$`) });
/** One's own shared book with two files, one of them hidden. */
const oneHidden = (hidden = true) => ({
  ...book,
  editions: [edition(40), edition(41, { format: 'pdf', title: 'Made-up maps', hidden })],
  derived: [],
});
/** Answers when told to. */
const later = () => {
  let go!: () => void;
  const told = new Promise<void>((done) => (go = done));
  return { told, go };
};

test('after a change whose answer got lost, nothing says who sees the book until the server does', async () => {
  const shown: Record<string, unknown> = oneHidden();
  const { page, close } = await open(`/books/${id(10)}`, { shown });
  try {
    const row = page.getByTestId('edition-row').last();
    const seen = row.getByTestId('seen-by');
    await saying(seen, 'Only you').waitFor();
    const reached = later();
    // It is shown to everyone, and the connection goes before the answer is here.
    await page.route('**/api/v1/preview', (r) => answer(r, { json: showingOf('everyone') }));
    await page.route('**/api/v1/editions/*/hiding', (r) => {
      Object.assign(shown, oneHidden(false));
      return r.abort();
    });
    await page.route(`**/api/v1/books/${id(10)}`, async (r) => {
      await reached.told;
      return answer(r, { json: shown });
    });
    const more = row.getByRole('button', { name: /^More for/ });
    const change = page.getByTestId('change-who-sees');
    await more.click();
    await change.click();
    await page.getByRole('dialog').getByRole('button', { name: 'Show to everyone here' }).click();
    await page.getByText(/it isn’t known whether this was done/).waitFor();
    await saying(seen, 'Not known until your server answers').waitFor();
    await page.getByText('Who sees this isn’t known until your server answers').waitFor();
    const text = await page.getByRole('region', { name: 'Files' }).innerText();
    expect(text).not.toMatch(/Only you|Everyone/);
    // What nobody else can ever see is still said.
    await saying(page.getByTestId('flashcards-row').getByTestId('seen-by'), 'Only you').waitFor();
    // There is nothing to change while it isn't known how it is.
    await more.click();
    expect(await change.isDisabled()).toBe(true);
    await page.keyboard.press('Escape');
    reached.go();
    await saying(seen, 'Everyone').waitFor();
    await page.getByText('You share this with everyone here').waitFor();
    await more.click();
    expect(await change.isEnabled()).toBe(true);
  } finally {
    await close();
  }
}, 30_000);

test('without a connection it says that it is from when it was last checked', async () => {
  const { page, close } = await open(`/books/${id(10)}`, { shown: oneHidden() });
  try {
    const seen = page.getByTestId('edition-row').last().getByTestId('seen-by');
    await saying(seen, 'Only you').waitFor();
    await page.context().setOffline(true);
    await saying(seen, 'Only you, when last checked').waitFor();
    await page.getByText('Shared with everyone here, when last checked').waitFor();
    await page.context().setOffline(false);
    await saying(seen, 'Only you').waitFor();
  } finally {
    await close();
  }
}, 30_000);

test('what is changed elsewhere, or can have been, is asked again, and until then it is from before', async () => {
  const shown: Record<string, unknown> = oneHidden();
  const { page, close } = await open(`/books/${id(10)}`, { shown });
  try {
    await page.addInitScript(() => {
      class Stream extends EventTarget {
        onopen?: () => void;
        onerror?: () => void;
        constructor() {
          super();
          Object.assign(window, { stream: this });
        }
        close() {}
      }
      Object.assign(window, { EventSource: Stream });
    });
    await page.reload();
    const seen = page.getByTestId('edition-row').last().getByTestId('seen-by');
    await saying(seen, 'Only you').waitFor();
    let reached = later();
    await page.route(`**/api/v1/books/${id(10)}`, async (r) => {
      await reached.told;
      return answer(r, { json: shown });
    });

    // On another device it is shown to everyone.
    Object.assign(shown, oneHidden(false));
    await page.evaluate((bookId) => {
      const data = JSON.stringify({ reason: 'edition_changed', bookId });
      (window as any).stream.dispatchEvent(new MessageEvent('library', { data }));
    }, id(10));
    await saying(seen, 'Only you, when last checked').waitFor();
    reached.go();
    await saying(seen, 'Everyone').waitFor();

    // It is hidden again, and nothing is heard of that.
    reached = later();
    Object.assign(shown, oneHidden());
    await page.evaluate(() => {
      const { stream } = window as any;
      stream.onerror();
      Object.assign(window, { stream: null });
    });
    await saying(seen, 'Everyone, when last checked').waitFor();
    await page.waitForFunction(() => (window as any).stream);
    await page.evaluate(() => (window as any).stream.onopen());
    reached.go();
    await saying(seen, 'Only you').waitFor();
  } finally {
    await close();
  }
}, 30_000);

test('what is changed elsewhere while the page is first loaded is asked for once more', async () => {
  const shown: Record<string, unknown> = oneHidden();
  const { page, close } = await open('/', { shown });
  try {
    await page.addInitScript(() => {
      class Stream extends EventTarget {
        constructor() {
          super();
          Object.assign(window, { stream: this });
        }
        close() {}
      }
      Object.assign(window, { EventSource: Stream });
    });
    const answers = [later(), later()];
    let asked = 0;
    await page.route(`**/api/v1/books/${id(10)}`, async (r) => {
      const before = { ...shown };
      await answers[asked++]?.told;
      return answer(r, { json: before });
    });
    await page.goto(`${url}/books/${id(10)}`);
    await page.waitForFunction(() => (window as any).stream);
    await vi.waitFor(() => expect(asked).toBe(1));
    // It is shown to everyone, and there is more news about it, before there was any answer.
    Object.assign(shown, oneHidden(false));
    await page.evaluate((bookId) => {
      for (const reason of ['edition_changed', 'derived_changed', 'imported']) {
        const data = JSON.stringify({ reason, bookId });
        (window as any).stream.dispatchEvent(new MessageEvent('library', { data }));
      }
    }, id(10));
    expect(asked).toBe(1);
    answers[0]!.go();
    const seen = page.getByTestId('edition-row').last().getByTestId('seen-by');
    await saying(seen, 'Only you, when last checked').waitFor();
    await vi.waitFor(() => expect(asked).toBe(2));
    answers[1]!.go();
    await saying(seen, 'Everyone').waitFor();
    await page.getByTestId('edition-row').last().getByRole('button', { name: /^More/ }).click();
    expect(await page.getByTestId('change-who-sees').isEnabled()).toBe(true);
    await page.waitForLoadState('networkidle');
    expect(asked).toBe(2);
  } finally {
    await close();
  }
}, 30_000);

test('while who sees one file is being changed, no other file can be asked about', async () => {
  const { page, close } = await open(`/books/${id(10)}`, { shown: oneHidden() });
  try {
    const answered = later();
    await page.route('**/api/v1/editions/*/hiding', async (r) => {
      await answered.told;
      return answer(r, { status: 409, json: { error: { code: 'last_shared', message: 'No.' } } });
    });
    const change = page.getByTestId('change-who-sees');
    const more = page.getByTestId('edition-row').getByRole('button', { name: /^More for/ });
    // While the question about one is on its way, the other can't be changed either.
    const looked = later();
    await page.route('**/api/v1/preview', async (r) => {
      await looked.told;
      return answer(r, { json: showingOf('everyone') });
    });
    await more.last().click();
    await change.click();
    await more.first().click();
    expect(await change.isDisabled()).toBe(true);
    await page.keyboard.press('Escape');
    looked.go();
    await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click();

    await more.first().click();
    await change.click();
    await more.last().click();
    await page.getByRole('menuitem', { name: 'Show to everyone here' }).waitFor();
    expect(await change.isDisabled()).toBe(true);
    // (The arrows go past it.)
    await page.getByRole('menuitem', { name: 'Download' }).focus();
    await page.keyboard.press('ArrowDown');
    expect(await page.evaluate(() => document.activeElement?.textContent)).toContain(
      'Move to Study',
    );
    await page.keyboard.press('Escape');
    answered.go();
    await page.getByRole('dialog', { name: 'Stop sharing “A Made-up Voyage”?' }).waitFor();
  } finally {
    await close();
  }
}, 30_000);

test('stopping to share a book is only done when Carrel says so', async () => {
  const { page, close } = await open(`/books/${id(10)}`);
  try {
    // Something between the browser and Carrel answers instead, even with the same words.
    let carrels = false;
    await page.route('**/api/v1/books/sharing', (r) =>
      carrels ? answer(r, { json: { failed: [] } }) : r.fulfill({ json: { failed: [] } }),
    );
    await page.getByRole('button', { name: 'More actions' }).click();
    await page.getByTestId('share-book').click();
    const dialog = page.getByRole('dialog', { name: 'Stop sharing “A Made-up Voyage”?' });
    await dialog.getByTestId('sharing-yes').click();
    await dialog.getByText(/it isn’t known whether this was done/).waitFor();
    carrels = true;
    await dialog.getByTestId('sharing-yes').click();
    await dialog.waitFor({ state: 'detached' });
  } finally {
    await close();
  }
}, 30_000);
