import { chromium, type Browser, type BrowserContextOptions, type Page } from 'playwright-core';
import { createServer, type ViteDevServer } from 'vite-plus';
import { afterAll, beforeAll, expect, test } from 'vite-plus/test';
import { answer } from './answer';
import { hold, WAYS } from './press';

// Made-up data: a shelf of one's own with one book on it, and an empty shared shelf.
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const sam = { id: id(2), name: 'Sam' };
const book = (n: number, title: string, shared: boolean) => ({
  id: id(100 + n),
  title,
  sortTitle: title,
  authors: [{ id: id(20), name: 'R. Example' }],
  coverColor: '#1f3a4d',
  hasEbook: true,
  hasAudiobook: false,
  addedAt: '2026-01-01T00:00:00.000Z',
  needsLook: false,
  shared,
});
const BOOKS = [
  book(1, 'Anchors', false),
  book(2, 'Breakers', false),
  book(3, 'Currents', false),
  book(4, 'Driftwood', true),
  book(5, 'Estuary', true),
];
const [anchors, breakers, currents, driftwood] = BOOKS;
const MINE = id(30);
const OURS = id(32);
const home = {
  continue: [driftwood],
  recentlyAdded: [],
  total: BOOKS.length,
  needsLookCount: 0,
  ownCount: 5,
  sharing: [{ ...sam, bookCount: 1 }],
  hasOtherPeople: true,
};
const PHONE = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true };
const DESKTOP = { viewport: { width: 1280, height: 800 } };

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

async function open(
  path: string,
  options: BrowserContextOptions = DESKTOP,
  books = BOOKS,
  /** Books with one passage each in what any search finds */
  hits: typeof BOOKS = [],
  /** What the server says others would see of a book, where it isn't just its EPUB */
  seen: (id: string) => Record<string, unknown> = () => ({}),
) {
  const context = await browser.newContext(options);
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  const onShelf = new Map([
    [MINE, [anchors!.id]],
    [OURS, [] as string[]],
  ]);
  /** What the page changed, in order */
  const sent: { to: string; body: any }[] = [];
  /** The marks that came with what was shared */
  const agreed: (string | undefined)[] = [];
  /** What it searched */
  const searched: URL[] = [];
  await page.route('**/api/v1/**', async (route) => {
    const request = route.request();
    const at = new URL(request.url());
    const { pathname, searchParams } = at;
    const json = (body: unknown) => answer(route, { json: body });
    // (The live updates: nothing happens.)
    if (pathname.endsWith('/events')) return;
    const toShelf = pathname.match(/\/shelves\/([^/]+)\/books$/);
    if (toShelf && request.method() === 'POST') {
      const body = request.postDataJSON() as { bookIds: string[] };
      sent.push({ to: toShelf[1]!, body });
      onShelf.get(toShelf[1]!)!.push(...body.bookIds);
      return json({ ok: true });
    }
    if (pathname.endsWith('/books/sharing')) {
      sent.push({ to: 'sharing', body: request.postDataJSON() });
      agreed.push(request.headers()['carrel-agreed']);
      return json({ failed: [] });
    }
    if (pathname.endsWith('/preview')) {
      const { bookIds } = (request.postDataJSON() as { input: { bookIds: string[] } }).input;
      return json({
        ask: true,
        mark: 'mark-1',
        effects: {
          operation: 'setBookSharing',
          shared: true,
          undo: { how: 'opposite' },
          books: bookIds.map((bookId) => {
            const { title } = books.find((b) => b.id === bookId)!;
            return {
              id: bookId,
              title,
              authors: [],
              already: false,
              hidden: [],
              readAlongs: [],
              files: [{ id: bookId, title, label: 'EPUB', kind: 'ebook', opens: true }],
              ...seen(bookId),
            };
          }),
        },
      });
    }
    if (pathname.endsWith('/me'))
      return json({ user: { id: id(1), name: 'Jo', email: 'jo@example.test', role: 'member' } });
    if (pathname.endsWith('/settings'))
      return json({ newCardsPerDay: 20, theme: 'system', timeZone: 'UTC' });
    if (pathname.endsWith('/shelves'))
      return json({
        items: [{ id: MINE, name: 'At sea', bookCount: 1, canChange: true }],
        shared: [{ id: OURS, name: 'Family reads', bookCount: 0, shared: true, madeBy: sam }],
      });
    if (pathname.endsWith('/study/summary')) return json({ due: 0, minutes: 0, fromBooks: [] });
    if (pathname.endsWith('/library/home')) return json(home);
    if (pathname.endsWith('/search')) {
      searched.push(at);
      const from = Number(searchParams.get('passageBooksOffset') ?? 0);
      return json({
        series: [{ name: 'Tides', bookCount: 2 }],
        // (A series that is found has its books among those found.)
        books: searchParams.get('q') === 'tides' ? books.slice(0, 2) : [],
        passages: hits.map((b) => ({
          bookId: b.id,
          bookTitle: b.title,
          editionId: id(5),
          href: 'one.xhtml',
          para: 0,
          snippet: 'the <mark>tide</mark> came in',
          chapterLabel: 'One',
        })),
        passageTotalsByBook: hits.map((b) => ({ bookId: b.id, total: 1 })),
        passageBooks: hits.slice(from, from + 20),
      });
    }
    if (pathname.endsWith('/series')) return json({ items: [{ name: 'Tides', bookCount: 2 }] });
    if (pathname.endsWith('/books')) {
      const shelf = searchParams.get('shelf');
      const items = shelf ? books.filter((b) => onShelf.get(shelf)?.includes(b.id)) : books;
      const from = Number(searchParams.get('offset') ?? 0);
      const some = items.slice(from, from + Number(searchParams.get('limit') ?? 500));
      return json({ items: some, total: items.length });
    }
    if (pathname.endsWith('/authors')) return json({ items: [] });
    return answer(route, { status: 404, json: {} });
  });
  await page.goto(url + path);
  return { page, sent, agreed, searched, close: () => context.close() };
}

const tick = (page: Page, title: string) =>
  page
    .getByRole('main')
    .getByRole('checkbox', { name: new RegExp(title) })
    .click();
const where = (page: Page) => new URL(page.url()).searchParams;
const chooseFor = async (page: Page, name: string) => {
  await page.getByRole('link', { name: 'Choose from library' }).click();
  await page.getByRole('heading', { name: `Choose books for ${name}` }).waitFor();
};

test('books are chosen from the library, saved in one request, and one is back on the shelf', async () => {
  const { page, sent, close } = await open(`/?shelf=${MINE}`);
  try {
    await chooseFor(page, 'At sea');
    const there = page.getByRole('main').getByRole('checkbox', { name: /Anchors/ });
    await page.getByText('On this shelf').waitFor();
    expect(await there.getAttribute('aria-disabled')).toBe('true');
    await there.click({ force: true });
    expect(await page.getByTestId('selected-count').textContent()).toBe('0 selected');

    // A run: the first, then Shift and the last. The one on the shelf already isn't taken along.
    await tick(page, 'Breakers');
    await page
      .getByRole('main')
      .getByRole('checkbox', { name: /Driftwood/ })
      .click({ modifiers: ['Shift'] });
    expect(await page.getByTestId('selected-count').textContent()).toBe('3 selected');

    // The titles can be looked over, and one left out.
    await page.getByRole('button', { name: '3 selected' }).click();
    const list = page.getByRole('dialog', { name: '3 books selected' });
    await list.getByRole('button', { name: 'Leave out Currents' }).click();
    await page
      .getByRole('dialog', { name: '2 books selected' })
      .getByRole('button', { name: 'Close' })
      .last()
      .click();

    await page.getByRole('button', { name: 'Add to At sea' }).click();
    await page.getByText('Added 2 books to At sea.').waitFor();
    await page.getByRole('heading', { name: /^At sea/ }).waitFor();
    expect(sent).toEqual([{ to: MINE, body: { bookIds: [breakers!.id, driftwood!.id] } }]);
    expect(where(page).get('shelf')).toBe(MINE);
    expect(where(page).get('add')).toBeNull();
  } finally {
    await close();
  }
}, 30_000);

test('choosing goes along to other views, and Cancel goes back to the shelf', async () => {
  const { page, sent, close } = await open(`/?shelf=${MINE}`);
  try {
    await chooseFor(page, 'At sea');
    await tick(page, 'Breakers');
    const nav = page.getByRole('navigation', { name: 'Libraries and shelves' });
    await nav.getByRole('link', { name: /All books in Shared library/ }).click();
    await page.getByRole('heading', { name: 'Choose books for At sea' }).waitFor();
    expect(where(page).get('whose')).toBe('shared');
    expect(await page.getByTestId('selected-count').textContent()).toBe('1 selected');

    await page.getByRole('button', { name: 'Cancel', exact: true }).click();
    await page.getByRole('heading', { name: /^At sea/ }).waitFor();
    expect(where(page).get('add')).toBeNull();
    expect(await page.getByTestId('selection-bar').count()).toBe(0);
    expect(sent).toEqual([]);
  } finally {
    await close();
  }
}, 30_000);

test('choosing goes on through a series found by searching, and through the lists', async () => {
  const { page, close } = await open(`/?shelf=${MINE}`);
  try {
    await chooseFor(page, 'At sea');
    await tick(page, 'Breakers');
    await page.getByTestId('library-search').fill('tides');
    await page.getByRole('link', { name: 'Tides 2 books' }).click();
    await page.getByRole('heading', { name: /^Tides/ }).waitFor();
    await page.getByRole('heading', { name: 'Choose books for At sea' }).waitFor();
    expect(where(page).get('add')).toBe(MINE);
    expect(await page.getByTestId('selected-count').textContent()).toBe('1 selected');
    for (const name of ['Series', 'Authors', 'Shelves']) {
      await page.getByRole('main').getByRole('link', { name, exact: true }).first().click();
      await expect.poll(() => where(page).get('view')).toBe(name.toLowerCase());
      expect(where(page).get('add')).toBe(MINE);
      expect(await page.getByTestId('selected-count').textContent()).toBe('1 selected');
    }
  } finally {
    await close();
  }
}, 30_000);

test('a shared shelf gets only the shared ones, unless one’s own are ticked to be shared', async () => {
  const { page, sent, agreed, close } = await open(`/?shelf=${OURS}`, PHONE);
  try {
    await chooseFor(page, 'Family reads');
    await tick(page, 'Anchors');
    await tick(page, 'Currents');
    await tick(page, 'Driftwood');
    await page.getByRole('button', { name: 'Add to Family reads' }).click();
    const ask = page.getByRole('dialog', { name: 'Add to Family reads?' });
    await ask.getByText('2 of these books are only yours').waitFor();
    await ask.getByRole('button', { name: 'Add the 1 shared' }).waitFor();
    expect(sent).toEqual([]);

    await ask.getByRole('button', { name: 'Review what to share…' }).click();
    const review = page.getByRole('dialog', { name: 'Share and add to the shelf?' });
    // Nothing is ticked to begin with, and nothing can happen.
    expect(await review.getByRole('checkbox', { checked: true }).count()).toBe(0);
    expect(await review.getByRole('button', { name: 'Share and add' }).isDisabled()).toBe(true);
    // Under each book, what everyone will see of it.
    await review.getByRole('list', { name: 'Files of Currents' }).getByText('EPUB').waitFor();
    await review.getByRole('checkbox', { name: 'Currents' }).check();
    await review.getByRole('button', { name: 'Share 1 and add 2' }).click();
    await page.getByText('Added 2 books to Family reads. Everyone here sees 1 more.').waitFor();
    expect(sent).toEqual([
      { to: 'sharing', body: { bookIds: [currents!.id], shared: true } },
      { to: OURS, body: { bookIds: [driftwood!.id, currents!.id] } },
    ]);
    expect(agreed).toEqual(['mark-1']);
  } finally {
    await close();
  }
}, 30_000);

test('one that can’t be shared says why, and can’t be ticked', async () => {
  const { page, close } = await open(`/?add=${OURS}`, DESKTOP, BOOKS, [], (bookId) =>
    bookId === currents!.id ? { files: [], cannot: 'no_files' } : {},
  );
  try {
    await tick(page, 'Anchors');
    await tick(page, 'Currents');
    await page.getByRole('button', { name: 'Add to Family reads' }).click();
    await page.getByRole('button', { name: 'Review what to share…' }).click();
    const review = page.getByRole('dialog', { name: 'Share and add to the shelf?' });
    await review.getByText('Can’t be shared. There are no files in this book').waitFor();
    expect(await review.getByRole('checkbox', { name: 'Currents' }).isDisabled()).toBe(true);
    await review.getByRole('button', { name: 'Tick all 1' }).click();
    await review.getByRole('button', { name: 'Share 1 and add 1' }).waitFor();
  } finally {
    await close();
  }
}, 30_000);

test('the list isn’t read again by itself, and a tick for what has changed since is taken off', async () => {
  // Another recording under the same name: only the book's fingerprint says so.
  let take = 'one';
  const { page, sent, close } = await open(`/?add=${OURS}`, PHONE, BOOKS, [], (bookId) => ({
    fingerprint: bookId === anchors!.id ? take : 'same',
    ...(bookId === anchors!.id && take === 'two' ? { title: 'Anchors aweigh' } : {}),
  }));
  try {
    let looks = 0;
    page.on('request', (r) => {
      if (r.url().endsWith('/preview')) looks++;
    });
    await tick(page, 'Anchors');
    await tick(page, 'Currents');
    await page.getByRole('button', { name: 'Add to Family reads' }).click();
    await page.getByRole('button', { name: 'Review what to share…' }).click();
    const review = page.getByRole('dialog', { name: 'Share and add to the shelf?' });
    await review.getByRole('button', { name: 'Tick all 2' }).click();
    expect(looks).toBe(1);
    take = 'two';
    // Back to the tab a while later.
    await page.evaluate(() => {
      const then = Date.now;
      Date.now = () => then() + 60_000;
      window.dispatchEvent(new Event('visibilitychange'));
      window.dispatchEvent(new Event('online'));
    });
    await page.waitForTimeout(500);
    expect(looks).toBe(1);
    // It's found out on the way to sharing: nothing is shared, and the tick for what changed is off.
    await review.getByRole('button', { name: 'Share 2 and add 2' }).click();
    await review.getByRole('alert').getByText('have changed since').waitFor();
    const changed = review.getByRole('checkbox', { name: 'Anchors aweigh' });
    expect(await changed.isChecked()).toBe(false);
    expect(await review.getByRole('checkbox', { name: 'Currents' }).isChecked()).toBe(true);
    expect(sent).toEqual([]);
    await changed.check();
    expect(await review.getByRole('alert').count()).toBe(0);
    await review.getByRole('button', { name: 'Share 2 and add 2' }).click();
    await review.waitFor({ state: 'detached' });
    expect(sent.map((s) => s.to)).toEqual(['sharing', OURS]);
  } finally {
    await close();
  }
}, 30_000);

test('a tick that came off stays off, also when the book is changed back', async () => {
  let renamed = false;
  const { page, sent, close } = await open(`/?add=${OURS}`, DESKTOP, BOOKS, [], (bookId) =>
    renamed && bookId === anchors!.id ? { title: 'Anchors aweigh' } : {},
  );
  try {
    await tick(page, 'Anchors');
    await tick(page, 'Currents');
    await page.getByRole('button', { name: 'Add to Family reads' }).click();
    await page.getByRole('button', { name: 'Review what to share…' }).click();
    const review = page.getByRole('dialog', { name: 'Share and add to the shelf?' });
    await review.getByRole('button', { name: 'Tick all 2' }).click();
    renamed = true;
    await review.getByRole('button', { name: 'Share 2 and add 2' }).click();
    await review.getByRole('alert').getByText('have changed since').waitFor();
    await review.getByRole('button', { name: 'Back' }).click();
    renamed = false;
    // Looked at again a while later.
    await page.evaluate(() => {
      const then = Date.now;
      Date.now = () => then() + 60_000;
    });
    await page.getByRole('button', { name: 'Review what to share…' }).click();
    await review.getByRole('button', { name: 'Share 1 and add 1' }).waitFor();
    const box = review.getByRole('checkbox', { name: 'Anchors' });
    await box.waitFor();
    expect(await box.isChecked()).toBe(false);
    expect(sent).toEqual([]);
  } finally {
    await close();
  }
}, 30_000);

test('a press that began on the list as it was ticks nothing on the new one', async () => {
  let take = 'one';
  const { page, sent, close } = await open(`/?add=${OURS}`, PHONE, BOOKS, [], (bookId) => ({
    fingerprint: bookId === anchors!.id ? take : 'same',
    ...(bookId === anchors!.id && take !== 'one' ? { title: `Anchors ${take}` } : {}),
  }));
  try {
    let looks = 0;
    let answerIt = () => {};
    // (Sharing looks by itself first. When it has changed, the list is read again.)
    await page.route('**/api/v1/preview', async (r) => {
      if (++looks % 2 && looks > 1) await new Promise<void>((done) => (answerIt = done));
      return r.fallback();
    });
    await tick(page, 'Anchors');
    await tick(page, 'Currents');
    await page.getByRole('button', { name: 'Add to Family reads' }).click();
    await page.getByRole('button', { name: 'Review what to share…' }).click();
    const review = page.getByRole('dialog', { name: 'Share and add to the shelf?' });
    await review.getByRole('button', { name: 'Tick all 2' }).click();
    /** Held from before the new list is there until after it. */
    const holdOver = async (what: () => ReturnType<typeof review.getByRole>, next: string) => {
      take = next;
      const before = looks;
      await review.getByRole('button', { name: 'Share 2 and add 2' }).click();
      await expect.poll(() => looks).toBe(before + 2);
      const lift = await hold(page, what());
      answerIt();
      const box = review.getByRole('checkbox', { name: `Anchors ${next}` });
      await box.waitFor();
      await expect.poll(() => box.isEnabled()).toBe(true);
      // (Another key meanwhile has nothing to do with it.)
      await page.keyboard.press('a');
      await lift();
      await page.waitForTimeout(100);
      expect(await box.isChecked()).toBe(false);
      await review.getByRole('alert').getByText('have changed since').waitFor();
      return box;
    };
    const box = await holdOver(() => review.getByRole('button', { name: 'Untick all' }), 'two');
    expect(await review.getByRole('checkbox', { name: 'Currents' }).isChecked()).toBe(true);
    // A press from start to end on the new one counts.
    await box.check();
    await holdOver(() => review.getByRole('checkbox', { name: /Anchors/ }), 'three');
    expect(sent).toEqual([]);
  } finally {
    await close();
  }
}, 30_000);

/** To where one's own are ticked to be shared. */
async function toReview(page: Page, ...titles: string[]) {
  for (const title of titles) await tick(page, title);
  await page.getByRole('button', { name: 'Add to Family reads' }).click();
  await page.getByRole('button', { name: 'Review what to share…' }).click();
  return page.getByRole('dialog', { name: 'Share and add to the shelf?' });
}

test.each(Object.keys(WAYS))(
  'ticking and sharing take one press each: %s',
  async (way) => {
    const press = WAYS[way]!;
    const { page, sent, close } = await open(`/?add=${OURS}`, { ...DESKTOP, hasTouch: true });
    try {
      const review = await toReview(page, 'Anchors', 'Currents');
      const box = review.getByRole('checkbox', { name: 'Anchors' });
      const ticked = () => review.getByRole('checkbox', { checked: true }).count();
      await press(page, review.getByRole('button', { name: 'Tick all 2' }));
      await expect.poll(ticked).toBe(2);
      await press(page, review.getByRole('button', { name: 'Untick all' }));
      await expect.poll(ticked).toBe(0);
      await press(page, box);
      await expect.poll(() => box.isChecked()).toBe(true);
      await press(page, box);
      await expect.poll(() => box.isChecked()).toBe(false);
      await press(page, box);
      await press(page, review.getByRole('button', { name: 'Share 1 and add 1' }));
      await review.waitFor({ state: 'detached' });
      expect(sent.map((s) => [s.to, s.body.bookIds])).toEqual([
        ['sharing', [anchors!.id]],
        [OURS, [anchors!.id]],
      ]);
    } finally {
      await close();
    }
  },
  30_000,
);

test('a key held on “Untick all” doesn’t tick them again', async () => {
  const { page, close } = await open(`/?add=${OURS}`);
  try {
    const review = await toReview(page, 'Anchors', 'Currents');
    await review.getByRole('button', { name: 'Tick all 2' }).click();
    await review.getByRole('button', { name: 'Untick all' }).focus();
    for (let i = 0; i < 4; i++) await page.keyboard.down('Enter');
    await page.keyboard.up('Enter');
    await review.getByRole('button', { name: 'Tick all 2' }).waitFor();
    expect(await review.getByRole('checkbox', { checked: true }).count()).toBe(0);
  } finally {
    await close();
  }
}, 30_000);

test('a press that began while “Share and add” was off shares nothing, and a click alone still does', async () => {
  const { page, sent, close } = await open(`/?add=${OURS}`, { ...DESKTOP, hasTouch: true });
  try {
    const review = await toReview(page, 'Anchors', 'Currents');
    const box = review.getByRole('checkbox', { name: 'Anchors' });
    await box.waitFor();
    const lift = await hold(page, review.getByRole('button', { name: 'Share and add' }));
    await box.press('Space');
    const yes = review.getByRole('button', { name: 'Share 1 and add 1' });
    await yes.waitFor();
    await lift();
    await page.waitForTimeout(100);
    expect(sent).toEqual([]);
    // Nothing of an earlier press is left: one that began on it and ended elsewhere.
    await yes.hover();
    await page.mouse.down();
    await page.mouse.move(5, 5);
    await page.mouse.up();
    await WAYS['a click alone']!(page, yes);
    await review.waitFor({ state: 'detached' });
    expect(sent.map((s) => s.to)).toEqual(['sharing', OURS]);
  } finally {
    await close();
  }
}, 30_000);

test('one that the server says is shared already isn’t called one’s own, nor shared by you', async () => {
  // Shared elsewhere, and the lists here don't know yet.
  let already: (string | undefined)[] = [anchors!.id];
  const { page, sent, close } = await open(`/?add=${OURS}`, DESKTOP, BOOKS, [], (bookId) => ({
    already: already.includes(bookId),
  }));
  try {
    const review = await toReview(page, 'Anchors', 'Breakers', 'Currents');
    await review.getByText('One of them is shared already.').waitFor();
    expect(await review.getByRole('checkbox').count()).toBe(2);
    await review.getByRole('button', { name: 'Back' }).click();
    const ask = page.getByRole('dialog', { name: 'Add to Family reads?' });
    await ask.getByText('2 of these books').waitFor();
    await ask.getByRole('button', { name: 'Add the 1 shared' }).waitFor();
    await ask.getByRole('button', { name: 'Review what to share…' }).click();
    await review.getByRole('button', { name: 'Tick all 2' }).click();
    // Another one is, while this is on screen.
    already = [anchors!.id, breakers!.id];
    await review.getByRole('button', { name: 'Share 2 and add 3' }).click();
    await page.getByText('Added 3 books to Family reads. Everyone here sees 1 more.').waitFor();
    expect(sent.at(-1)!.to).toBe(OURS);
  } finally {
    await close();
  }
}, 30_000);

test('when all of them turn out to be shared, they can just be added', async () => {
  const { page, sent, close } = await open(`/?add=${OURS}`, DESKTOP, BOOKS, [], () => ({
    already: true,
  }));
  try {
    await toReview(page, 'Anchors', 'Currents');
    const dialog = page.getByRole('dialog', { name: 'Add to Family reads?' });
    await dialog.getByText('2 of them are shared already.').waitFor();
    await dialog.getByRole('button', { name: 'Add 2 books' }).click();
    await page.getByText('Added 2 books to Family reads.', { exact: true }).waitFor();
    expect(sent.map((s) => s.to)).toEqual([OURS]);
  } finally {
    await close();
  }
}, 30_000);

test('one that goes to the trash between the sharing and the shelf isn’t said to be shared', async () => {
  const books = [...BOOKS];
  const { page, sent, close } = await open(`/?add=${OURS}`, DESKTOP, books);
  try {
    let tries = 0;
    await page.route('**/shelves/*/books', (r) => {
      if (r.request().method() !== 'POST' || tries++) return r.fallback();
      books.splice(0, 1);
      return answer(r, { status: 404, json: { error: { code: 'not_found', message: 'Gone.' } } });
    });
    await tick(page, 'Anchors');
    await tick(page, 'Currents');
    await page.getByRole('button', { name: 'Add to Family reads' }).click();
    await page.getByRole('button', { name: 'Review what to share…' }).click();
    await page.getByRole('button', { name: 'Tick all 2' }).click();
    await page.getByRole('button', { name: 'Share 2 and add 2' }).click();
    const dialog = page.getByRole('dialog', { name: 'Add to Family reads?' });
    await dialog.getByText('One book isn’t in your library any more').waitFor();
    await dialog.getByText('You shared 1 book.').waitFor();
    await dialog.getByRole('button', { name: 'Try the shelf again' }).click();
    await page.getByText('Added 1 book to Family reads.').waitFor();
    expect(sent.map((s) => [s.to, s.body.bookIds])).toEqual([
      ['sharing', [anchors!.id, currents!.id]],
      [OURS, [currents!.id]],
    ]);
  } finally {
    await close();
  }
}, 30_000);

test('when the shelf fails after sharing, it says what was shared and the shelf is tried again', async () => {
  const { page, sent, close } = await open(`/?add=${OURS}`, PHONE);
  try {
    let tries = 0;
    await page.route('**/shelves/*/books', (r) =>
      r.request().method() === 'POST' && !tries++
        ? answer(r, { status: 503, json: { error: { code: 'busy', message: 'Try later.' } } })
        : r.fallback(),
    );
    await tick(page, 'Anchors');
    await tick(page, 'Currents');
    await page.getByRole('button', { name: 'Add to Family reads' }).click();
    await page.getByRole('button', { name: 'Review what to share…' }).click();
    await page.getByRole('button', { name: 'Tick all 2' }).click();
    await page.getByRole('button', { name: 'Share 2 and add 2' }).click();
    const dialog = page.getByRole('dialog', { name: 'Add to Family reads?' });
    await dialog.getByText('You shared 2 books.').waitFor();
    await dialog.getByRole('alert').getByText('Try later.').waitFor();
    expect(await dialog.getByText('Checking what everyone').count()).toBe(0);
    await dialog.getByRole('button', { name: 'Try the shelf again' }).click();
    await dialog.waitFor({ state: 'detached' });
    expect(sent.map((s) => s.to)).toEqual(['sharing', OURS]);
  } finally {
    await close();
  }
}, 30_000);

test('a book that is gone by the time it’s shared is left out of the shelf, and that is said', async () => {
  const { page, sent, close } = await open(`/?add=${OURS}`);
  try {
    await tick(page, 'Anchors');
    await tick(page, 'Breakers');
    await page.getByRole('button', { name: 'Add to Family reads' }).click();
    await page.getByRole('button', { name: 'Review what to share…' }).click();
    await page.getByRole('button', { name: 'Tick all 2' }).click();
    await page.route('**/api/v1/preview', (r) =>
      (r.request().postDataJSON() as { input: { bookIds: string[] } }).input.bookIds.includes(
        breakers!.id,
      )
        ? answer(r, { status: 404, json: { error: { code: 'not_found', message: 'Gone.' } } })
        : r.fallback(),
    );
    await page.getByRole('button', { name: 'Share 2 and add 2' }).click();
    await page.getByText('One book isn’t in your library any more.').first().waitFor();
    await page.getByText('Added 1 book to Family reads.').waitFor();
    expect(sent.map((s) => [s.to, s.body.bookIds])).toEqual([
      ['sharing', [anchors!.id]],
      [OURS, [anchors!.id]],
    ]);
  } finally {
    await close();
  }
}, 30_000);

test('adding only the shared ones shares nothing', async () => {
  const { page, sent, close } = await open(`/?add=${OURS}`);
  try {
    await tick(page, 'Anchors');
    await tick(page, 'Driftwood');
    await page.getByRole('button', { name: 'Add to Family reads' }).click();
    await page.getByRole('button', { name: 'Add the 1 shared' }).click();
    await page.getByText('Added 1 book to Family reads.').waitFor();
    expect(sent).toEqual([{ to: OURS, body: { bookIds: [driftwood!.id] } }]);
  } finally {
    await close();
  }
}, 30_000);

test('on a touch screen, holding another book takes the run up to it', async () => {
  const { page, close } = await open(`/?add=${MINE}`, PHONE);
  try {
    await page.getByText('On this shelf').waitFor();
    await tick(page, 'Breakers');
    const last = page.getByRole('main').getByRole('checkbox', { name: /Estuary/ });
    await last.dispatchEvent('pointerdown', { pointerType: 'touch', clientX: 5, clientY: 5 });
    await page.getByRole('button', { name: '4 selected' }).waitFor();
  } finally {
    await close();
  }
}, 30_000);

test('a search stays where one is, and says so, until it is widened', async () => {
  const { page, searched, close } = await open(`/?shelf=${MINE}`);
  const asked = () => Object.fromEntries(searched.at(-1)!.searchParams);
  try {
    await page.getByRole('heading', { name: /^At sea/ }).waitFor();
    await page.getByRole('searchbox', { name: 'Search books, authors and text' }).fill('tide');
    await page.getByText('Nothing matches “tide” on this shelf').waitFor();
    expect(asked()).toMatchObject({ q: 'tide', shelf: MINE });
    const reach = page.getByRole('radiogroup', { name: 'Search in' });
    expect(await reach.getByRole('radio').allTextContents()).toEqual([
      'This shelf',
      'My library',
      'Everywhere',
    ]);

    await reach.getByRole('radio', { name: 'My library' }).click();
    await page.getByText('Nothing matches “tide” in My library').waitFor();
    expect(asked()).toMatchObject({ whose: 'mine' });
    expect(asked()).not.toHaveProperty('shelf');

    await page.getByRole('button', { name: 'Search everywhere' }).click();
    await page.getByText('Nothing matches “tide”', { exact: true }).waitFor();
    expect(asked()).not.toHaveProperty('whose');
    expect(asked()).not.toHaveProperty('shelf');

    // In the shared library it starts there, not with one's own books too.
    await page.goto(`${url}/?whose=shared&q=tide`);
    await page.getByText('Nothing matches “tide” in Shared library').waitFor();
    expect(asked()).toMatchObject({ whose: 'shared' });
  } finally {
    await close();
  }
}, 30_000);

test('Carrel opens where one left it, with Continue still a tap away', async () => {
  const { page, close } = await open('/');
  try {
    await page.getByRole('heading', { name: 'Continue' }).waitFor();
    const nav = page.getByRole('navigation', { name: 'Libraries and shelves' });
    await nav.getByRole('link', { name: /At sea/ }).click();
    await page.getByRole('heading', { name: /^At sea/ }).waitFor();
    await page.getByRole('radio', { name: 'List' }).click();

    await page.goto(`${url}/`);
    await page.getByRole('heading', { name: /^At sea/ }).waitFor();
    expect(where(page).get('shelf')).toBe(MINE);
    expect(await page.getByRole('radio', { name: 'List' }).getAttribute('aria-checked')).toBe(
      'true',
    );
    const line = page.getByRole('complementary', { name: 'Continue' });
    await line.getByRole('link', { name: /Driftwood/ }).waitFor();

    // All books is still a tap away, and is then where Carrel opens.
    await page.getByRole('link', { name: 'All books I can open' }).click();
    await page.getByRole('heading', { name: 'Continue' }).waitFor();
    expect(await line.count()).toBe(0);
    await page.goto(`${url}/`);
    await page.getByRole('heading', { name: 'Continue' }).waitFor();
    expect(page.url()).toBe(`${url}/`);
  } finally {
    await close();
  }
}, 30_000);

test('on a phone the Library tab goes back to the view one left, and a second tap to all books', async () => {
  const { page, close } = await open(`/?shelf=${MINE}`, PHONE);
  try {
    await page.getByRole('heading', { name: /^At sea/ }).waitFor();
    const tabs = page.getByRole('navigation', { name: 'Main' }).last();
    await tabs.getByRole('link', { name: 'Study' }).click();
    await page.getByRole('heading', { name: 'Study', level: 1 }).waitFor();
    await tabs.getByRole('link', { name: 'Library' }).click();
    await page.getByRole('heading', { name: /^At sea/ }).waitFor();
    expect(where(page).get('shelf')).toBe(MINE);
    await tabs.getByRole('link', { name: 'Library' }).click();
    await page.getByRole('heading', { name: 'Continue' }).waitFor();
    expect(where(page).get('shelf')).toBeNull();
  } finally {
    await close();
  }
}, 30_000);

test('the scroll place comes back too, also past the first page of books', async () => {
  const many = Array.from({ length: 200 }, (_, i) =>
    book(10 + i, `Volume ${String(i).padStart(3, '0')}`, false),
  );
  const { page, close } = await open('/?whose=mine', DESKTOP, many);
  try {
    await page.getByRole('button', { name: 'Show more' }).click();
    await page.getByText('Volume 100', { exact: true }).first().scrollIntoViewIfNeeded();
    const y = await page.evaluate(() => window.scrollY);
    expect(y).toBeGreaterThan(2000);
    await page.waitForFunction(
      (y) =>
        Object.entries(localStorage).some(
          ([key, value]) => key.startsWith('carrel.left.') && JSON.parse(value).y === Math.round(y),
        ),
      y,
    );

    await page.goto(`${url}/`);
    await page.waitForFunction((y) => Math.abs(window.scrollY - y) < 2, y);
    expect(where(page).get('whose')).toBe('mine');
  } finally {
    await close();
  }
}, 30_000);

test('in search too, past the first books that have the words in them', async () => {
  const many = Array.from({ length: 50 }, (_, i) =>
    book(10 + i, `Volume ${String(i).padStart(3, '0')}`, false),
  );
  const { page, close } = await open('/?q=tide', DESKTOP, many, many);
  try {
    await page.getByRole('button', { name: 'Show more books' }).click();
    // On the second page of them
    await page.getByText('Volume 035', { exact: true }).scrollIntoViewIfNeeded();
    const y = await page.evaluate(() => window.scrollY);
    expect(y).toBeGreaterThan(2000);
    await page.waitForFunction(
      (y) =>
        Object.entries(localStorage).some(
          ([key, value]) => key.startsWith('carrel.left.') && JSON.parse(value).y === Math.round(y),
        ),
      y,
    );

    await page.goto(`${url}/`);
    await page.waitForFunction((y) => Math.abs(window.scrollY - y) < 2, y);
    expect(where(page).get('q')).toBe('tide');
  } finally {
    await close();
  }
}, 30_000);

test('a shelf that was deleted meanwhile isn’t where Carrel opens', async () => {
  const { page, close } = await open(`/?shelf=${MINE}`);
  try {
    await page.getByRole('heading', { name: /^At sea/ }).waitFor();
    await page.evaluate(() => {
      const key = Object.keys(localStorage).find((k) => k.startsWith('carrel.left.'))!;
      localStorage.setItem(
        key,
        JSON.stringify({ search: { shelf: '00000000-0000-4000-8000-000000000099' }, y: 0 }),
      );
    });
    await page.goto(`${url}/`);
    await page.getByRole('heading', { name: 'Continue' }).waitFor();
    expect(page.url()).toBe(`${url}/`);
  } finally {
    await close();
  }
}, 30_000);

test('Escape in the search box clears it without giving up the choice', async () => {
  const { page, close } = await open(`/?shelf=${MINE}`);
  try {
    await chooseFor(page, 'At sea');
    await tick(page, 'Breakers');
    const search = page.getByRole('searchbox', { name: 'Search books, authors and text' });
    await search.fill('tide');
    await search.press('Escape');
    expect(await search.inputValue()).toBe('');
    await tick(page, 'Currents');
    expect(await page.getByTestId('selected-count').textContent()).toBe('2 selected');
    await page.keyboard.press('Escape');
    await page.getByRole('heading', { name: /^At sea/ }).waitFor();
    await page.waitForFunction(() => document.activeElement?.hasAttribute('data-choose'));
  } finally {
    await close();
  }
}, 30_000);
