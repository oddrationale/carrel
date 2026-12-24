import { chromium, type Browser, type BrowserContextOptions, type Page } from 'playwright-core';
import { createServer, type ViteDevServer } from 'vite-plus';
import { afterAll, beforeAll, expect, test } from 'vite-plus/test';
import type { BookFormat, SavedView } from '@carrel/shared';
import { answer } from './answer';

// Made-up data: a few books of one's own and two that are shared, in different formats, and no PDF among them.
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const sam = { id: id(2), name: 'Sam' };
const book = (n: number, title: string, formats: BookFormat[], shared = false, from = false) => ({
  id: id(100 + n),
  title,
  sortTitle: title,
  authors: [{ id: id(20), name: 'R. Example' }],
  coverColor: '#1f3a4d',
  hasEbook: formats.includes('ebook'),
  hasAudiobook: formats.includes('audiobook'),
  formats,
  addedAt: '2026-01-01T00:00:00.000Z',
  needsLook: false,
  shared,
  ...(from ? { sharedBy: sam } : {}),
});
const BOOKS = [
  book(1, 'Anchors', ['ebook']),
  book(2, 'Breakers', ['audiobook']),
  book(3, 'Currents', ['ebook', 'audiobook'], true),
  book(4, 'Driftwood', ['audiobook'], true, true),
];
// Two of them are volumes of a series, the second by title being the first volume.
Object.assign(BOOKS[0]!, { series: { name: 'Tides', index: 2 } });
Object.assign(BOOKS[1]!, { series: { name: 'Tides', index: 1 } });
const MINE = id(30);
const GONE = id(31);
const view = (n: number, name: string, filters: SavedView['filters']): SavedView => ({
  id: id(40 + n),
  name,
  filters,
});
const PHONE = { viewport: { width: 360, height: 780 }, hasTouch: true, isMobile: true };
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
  {
    options = DESKTOP,
    saved = [] as SavedView[],
    layout = 'list',
    finished = false,
    hasSeries = true,
  }: {
    options?: BrowserContextOptions;
    saved?: SavedView[];
    layout?: 'list' | 'grid';
    /** Every book that was started is finished, so none is there to continue */
    finished?: boolean;
    hasSeries?: boolean;
  } = {},
) {
  const context = await browser.newContext(options);
  await context.addInitScript(
    ([user, to]) => localStorage.setItem(`carrel.library.layout.${user}`, JSON.stringify(to)),
    [id(1), layout] as const,
  );
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  const views = [...saved];
  /** What the page changed, in order */
  const sent: { how: string; body: any }[] = [];
  /** The lists of books it asked for */
  const asked: URLSearchParams[] = [];
  await page.route('**/api/v1/**', async (route) => {
    const request = route.request();
    const { pathname, searchParams } = new URL(request.url());
    const method = request.method();
    const json = (body: unknown, status = 200) => answer(route, { status, json: body });
    // (The live updates: nothing happens.)
    if (pathname.endsWith('/events')) return;
    const oneView = pathname.match(/\/views\/([^/]+)$/);
    if (oneView) {
      const at = views.findIndex((v) => v.id === oneView[1]);
      if (method === 'PATCH') {
        const body = request.postDataJSON() as { name: string };
        sent.push({ how: 'rename', body });
        views[at] = { ...views[at]!, name: body.name };
        return json(views[at]);
      }
      sent.push({ how: 'delete', body: oneView[1] });
      views.splice(at, 1);
      return json({ ok: true });
    }
    if (pathname.endsWith('/views')) {
      if (method !== 'POST') return json({ items: views });
      const body = request.postDataJSON() as SavedView & { replace?: boolean };
      sent.push({ how: 'save', body });
      const at = views.findIndex((v) => v.name.toLowerCase() === body.name.toLowerCase());
      if (at >= 0 && !body.replace)
        return json(
          { error: { code: 'name_taken', message: 'You already have a view called that.' } },
          409,
        );
      const { replace: _, ...rest } = body;
      const made = { ...rest, id: views[at]?.id ?? id(90 + views.length) };
      views.splice(at < 0 ? views.length : at, at < 0 ? 0 : 1, made);
      return json(made);
    }
    if (pathname.endsWith('/me'))
      return json({ user: { id: id(1), name: 'Jo', email: 'jo@example.test', role: 'member' } });
    if (pathname.endsWith('/settings'))
      return json({ newCardsPerDay: 20, theme: 'system', timeZone: 'UTC' });
    if (pathname.endsWith('/shelves'))
      return json({
        items: [{ id: MINE, name: 'At sea', bookCount: 4, canChange: true }],
        shared: [],
      });
    if (pathname.endsWith('/study/summary')) return json({ due: 0, minutes: 0, fromBooks: [] });
    if (pathname.endsWith('/library/home'))
      return json({
        continue: [],
        recentlyAdded: [],
        total: BOOKS.length,
        needsLookCount: 0,
        ownCount: 3,
        sharing: [{ ...sam, bookCount: 1 }],
        hasOtherPeople: true,
        formats: ['ebook', 'audiobook'],
        hasProgress: finished,
        hasSeries,
      });
    if (pathname.endsWith('/series'))
      return json({ items: hasSeries ? [{ name: 'Tides', bookCount: 2 }] : [] });
    if (pathname.endsWith('/search'))
      return json({
        series: [{ name: 'Tides', bookCount: 2 }],
        books: BOOKS.slice(0, 2),
        passages: [],
        passageTotalsByBook: [],
        passageBooks: [],
      });
    if (pathname.endsWith('/search-books')) return json({ items: BOOKS.slice(0, 2), total: 2 });
    if (pathname.endsWith('/books')) {
      asked.push(searchParams);
      // (The shelf of this id has only the first of them.)
      const shelf = searchParams.get('shelf');
      const has = searchParams.get('has')?.split(',') ?? [];
      const lacks = searchParams.get('lacks')?.split(',') ?? [];
      const series = searchParams.get('series');
      const items = BOOKS.filter(
        (b: (typeof BOOKS)[number] & { series?: { name: string; index: number } }) =>
          (!series || b.series?.name === series) &&
          (shelf !== MINE || !series || b === BOOKS[0]) &&
          has.every((f) => b.formats.includes(f as BookFormat)) &&
          !lacks.some((f) => b.formats.includes(f as BookFormat)),
      );
      // (In the series' order, as the server gives them when no order is asked for.)
      if (series && !searchParams.get('sort'))
        items.sort((a: any, b: any) => a.series.index - b.series.index);
      const read = {
        kind: 'ebook',
        fraction: 1,
        label: 'The end',
        updatedAt: '2026-01-02T00:00:00.000Z',
      };
      return json({
        items: finished ? items.map((b) => ({ ...b, progress: read })) : items,
        total: items.length,
      });
    }
    if (pathname.endsWith('/authors')) return json({ items: [] });
    return answer(route, { status: 404, json: {} });
  });
  await page.goto(url + path);
  return { page, sent, asked, views, close: () => context.close() };
}

const where = (page: Page) => new URL(page.url()).searchParams;
/** (A cover without a picture has letters of its own.) */
const titles = (page: Page) => page.locator('[data-testid="book-row"] .text-body').allInnerTexts();
/** (The first time a page opens, it's still being built, which takes more than the usual second under load.) */
const rows = (page: Page, count: number) =>
  expect.poll(() => page.getByTestId('book-row').count(), { timeout: 8_000 }).toBe(count);
const wish = (page: Page, format: string, to: string) =>
  page
    .getByRole('dialog', { name: 'Filter books' })
    .getByRole('radiogroup', { name: format })
    .getByRole('radio', { name: to, exact: true })
    .click();

test('the list shows what each book has, and only what says something here', async () => {
  const { page, close } = await open('/?whose=mine');
  try {
    await rows(page, 4);
    const headings = page.getByTestId('book-columns').locator('> div').first();
    expect((await headings.innerText()).replace(/\s+/g, ' ')).toBe(
      'Title Author Ebook Audio Who sees it',
    );
    const currents = page.getByTestId('book-row').filter({ hasText: 'Currents' });
    expect(await currents.innerText()).toContain('Everyone');
    expect(await currents.locator('[data-format="ebook"]').innerText()).toBe('Ebook');
    // Nothing of filtering shows until someone filters.
    expect(await page.getByRole('group', { name: 'Filters' }).count()).toBe(0);
    expect(await page.getByRole('button', { name: 'Save view' }).count()).toBe(0);
    await page.getByRole('button', { name: 'Filter' }).click();
    const dialog = page.getByRole('dialog', { name: 'Filter books' });
    await dialog.getByRole('radiogroup', { name: 'Ebook' }).waitFor();
    expect(await dialog.getByRole('radiogroup', { name: 'PDF' }).count()).toBe(0);
    await page.keyboard.press('Escape');
    expect(await dialog.count()).toBe(0);
  } finally {
    await close();
  }
}, 30_000);

test('filters are combined, shown, kept through a change of layout and taken off', async () => {
  const { page, asked, close } = await open('/?whose=mine');
  try {
    await page.getByRole('button', { name: 'Filter' }).click();
    await wish(page, 'Audiobook', 'Has');
    await wish(page, 'Ebook', 'Hasn’t');
    await page.getByRole('button', { name: 'Done' }).click();
    await rows(page, 2);
    expect(await titles(page)).toEqual(['Breakers', 'Driftwood']);
    expect(asked.at(-1)!.get('has')).toBe('audiobook');
    expect(asked.at(-1)!.get('lacks')).toBe('ebook');
    expect(asked.at(-1)!.get('whose')).toBe('mine');

    await page.getByRole('radio', { name: 'Grid' }).click();
    await page.getByTestId('book-columns').waitFor({ state: 'detached' });
    expect(where(page).get('has')).toBe('audiobook');
    expect(where(page).get('lacks')).toBe('ebook');

    await page.getByRole('button', { name: 'Remove filter: No ebook' }).click();
    await expect.poll(() => where(page).get('lacks')).toBeNull();
    await page.getByRole('button', { name: 'Remove filter: Audiobook' }).click();
    await page.getByRole('group', { name: 'Filters' }).waitFor({ state: 'detached' });
    expect(where(page).get('has')).toBeNull();
    expect(where(page).get('whose')).toBe('mine');
  } finally {
    await close();
  }
}, 30_000);

test('filters that leave nothing say so, and can be cleared', async () => {
  const { page, close } = await open('/?whose=mine&has=pdf');
  try {
    await page.getByText('No books match these filters').waitFor();
    await page.getByRole('button', { name: 'Clear filters' }).click();
    await rows(page, 4);
    expect(where(page).get('has')).toBeNull();
  } finally {
    await close();
  }
}, 30_000);

test('a view is saved, a taken name asks first, and it can be renamed and deleted', async () => {
  const old = view(0, 'To listen to', { has: 'ebook' });
  const { page, sent, close } = await open('/?has=audiobook', { saved: [old] });
  try {
    await page.getByRole('button', { name: 'Save view' }).click();
    const dialog = page.getByRole('dialog', { name: 'Save view' });
    await dialog.getByRole('textbox', { name: 'Name' }).fill('to listen to');
    await dialog.getByRole('button', { name: 'Save', exact: true }).click();
    await dialog.getByText('You already have a view called that.').waitFor();
    await dialog.getByRole('button', { name: 'Replace it' }).click();
    await page.getByRole('heading', { name: 'View: to listen to' }).waitFor();
    expect(sent.map((s) => s.body)).toEqual([
      { name: 'to listen to', filters: { has: 'audiobook' }, sort: 'title' },
      { name: 'to listen to', filters: { has: 'audiobook' }, sort: 'title', replace: true },
    ]);
    expect(where(page).get('saved')).toBe(old.id);
    // As saved, there is nothing to save.
    await page.getByRole('button', { name: 'Save view' }).waitFor({ state: 'detached' });

    await page.getByRole('button', { name: 'More for this view' }).click();
    await page.getByRole('menuitem', { name: 'Rename' }).click();
    const rename = page.getByRole('dialog', { name: 'Rename view' });
    await rename.getByRole('textbox', { name: 'Name' }).fill('Listening');
    await rename.getByRole('button', { name: 'Rename' }).click();
    const nav = page.getByRole('navigation', { name: 'Libraries and shelves' });
    await nav.getByRole('link', { name: 'Listening' }).waitFor();

    await page.getByRole('button', { name: 'More for this view' }).click();
    await page.getByRole('menuitem', { name: 'Delete view' }).click();
    await page
      .getByRole('dialog', { name: 'Delete this view?' })
      .getByRole('button', { name: 'Delete', exact: true })
      .click();
    await page.getByText('Deleted the view “Listening”.').waitFor();
    expect(sent.at(-1)).toEqual({ how: 'delete', body: old.id });
    expect(where(page).get('saved')).toBeNull();
    expect(await nav.getByRole('link', { name: 'Listening' }).count()).toBe(0);
  } finally {
    await close();
  }
}, 30_000);

test('a view opens from under the libraries, and one of a shelf that is gone says so', async () => {
  const here = view(0, 'Not yet heard', { lacks: 'audiobook' });
  const gone = view(1, 'Old shelf', { shelf: GONE });
  const { page, sent, close } = await open('/', { saved: [here, gone] });
  try {
    const nav = page.getByRole('navigation', { name: 'Libraries and shelves' });
    await nav.getByRole('link', { name: 'Not yet heard' }).click();
    await rows(page, 1);
    expect(await titles(page)).toEqual(['Anchors']);
    await page.getByRole('button', { name: 'Remove filter: No audiobook' }).waitFor();

    await nav.getByRole('link', { name: 'Old shelf' }).click();
    await page.getByText('The shelf this view looks at has been deleted.').waitFor();
    // Once is enough.
    expect(await page.getByText('This shelf isn’t here').count()).toBe(0);
    expect(where(page).get('saved')).toBe(gone.id);
    await page.getByRole('button', { name: 'Delete view', exact: true }).click();
    await page
      .getByRole('dialog', { name: 'Delete this view?' })
      .getByRole('button', { name: 'Delete', exact: true })
      .click();
    await page.getByText('Deleted the view “Old shelf”.').waitFor();
    expect(sent).toEqual([{ how: 'delete', body: gone.id }]);
  } finally {
    await close();
  }
}, 30_000);

test('on a narrow phone each book has a line under it, and nothing sticks out', async () => {
  const saved = view(0, 'A view with a rather long name that has to fit on a phone', {
    has: 'audiobook',
    lacks: 'ebook',
  });
  const { page, close } = await open(`/?has=audiobook&lacks=ebook&saved=${saved.id}`, {
    options: PHONE,
    saved: [saved],
  });
  try {
    await rows(page, 2);
    expect(await page.getByTestId('book-columns').count()).toBe(0);
    expect(await page.getByTestId('book-row').first().innerText()).toContain(
      'Audiobook · Only you',
    );
    const tooWide = () =>
      page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(await tooWide()).toBe(0);
    await page.goto(`${url}/?shelf=${MINE}&has=audiobook`);
    await rows(page, 3);
    expect(await tooWide()).toBe(0);
  } finally {
    await close();
  }
}, 30_000);

test('the first filter leaves its dialog open, and so does clearing the last one', async () => {
  const { page, close } = await open('/', { options: PHONE });
  try {
    await rows(page, 4);
    await page.getByRole('button', { name: 'Filter' }).click();
    await wish(page, 'Audiobook', 'Has');
    await rows(page, 3);
    await wish(page, 'Ebook', 'Hasn’t');
    await rows(page, 2);
    await wish(page, 'Ebook', 'Any');
    await wish(page, 'Audiobook', 'Any');
    await rows(page, 4);
    expect(where(page).get('has')).toBeNull();
    await wish(page, 'Audiobook', 'Has');
    await page.getByRole('button', { name: 'Done' }).click();
    await rows(page, 3);
  } finally {
    await close();
  }
}, 30_000);

test('a saved view keeps its order however it is opened', async () => {
  const byAuthor = { ...view(0, 'By author', { has: 'ebook' }), sort: 'author' as const };
  const byAdded = { ...view(1, 'Newest', { has: 'audiobook' }), sort: 'added' as const };
  const { page, asked, close } = await open(`/?has=ebook&saved=${byAuthor.id}`, {
    saved: [byAuthor, byAdded],
  });
  try {
    const sort = page.getByRole('combobox', { name: 'Sort by' });
    await expect.poll(() => sort.inputValue()).toBe('author');
    await rows(page, 2);
    await expect.poll(() => asked.at(-1)!.get('sort')).toBe('author');
    // As saved: nothing to save.
    expect(await page.getByRole('button', { name: 'Save view' }).count()).toBe(0);

    const nav = page.getByRole('navigation', { name: 'Libraries and shelves' });
    await nav.getByRole('link', { name: 'Newest' }).click();
    await expect.poll(() => sort.inputValue()).toBe('added');
    await page.goBack();
    await expect.poll(() => sort.inputValue()).toBe('author');

    // Another order is a change to the view, and holds when one comes back.
    await sort.selectOption('opened');
    await page.getByRole('button', { name: 'Save view' }).waitFor();
    await nav.getByRole('link', { name: 'Newest' }).click();
    await expect.poll(() => sort.inputValue()).toBe('added');
    await page.goBack();
    await expect.poll(() => sort.inputValue()).toBe('opened');
    // Elsewhere, the order one had chosen there.
    await nav
      .getByRole('link', { name: /All books/ })
      .first()
      .click();
    await expect.poll(() => sort.inputValue()).toBe('title');
  } finally {
    await close();
  }
}, 30_000);

test('a series is listed, opens in its own order and can be selected as a whole', async () => {
  const { page, asked, close } = await open('/');
  try {
    await page.getByRole('link', { name: 'Series', exact: true }).click();
    await page.getByRole('link', { name: 'Tides 2 books' }).click();
    await rows(page, 2);
    expect(await titles(page)).toEqual(['Breakers', 'Anchors']);
    expect(where(page).get('series')).toBe('Tides');
    expect(asked.at(-1)!.get('sort')).toBeNull();
    expect(await page.getByRole('combobox', { name: 'Sort by' }).count()).toBe(0);
    expect(await page.getByTestId('book-row').first().innerText()).toContain('Book 1 · R. Example');

    // Filters narrow it like any list.
    await page.getByRole('button', { name: 'Filter' }).click();
    await wish(page, 'Ebook', 'Has');
    await page.getByRole('button', { name: 'Done' }).click();
    await rows(page, 1);
    await page.getByRole('button', { name: 'Remove filter: Ebook' }).click();
    await rows(page, 2);

    await page.getByRole('button', { name: 'Select', exact: true }).click();
    await page.getByRole('button', { name: 'Select all 2' }).click();
    expect(await page.getByTestId('selected-count').textContent()).toBe('2 selected');
  } finally {
    await close();
  }
}, 30_000);

test('a saved view that narrows in several ways shows, counts and selects only those books', async () => {
  // (The app doesn't make such a view itself, but the API takes one.)
  const filters = { series: 'Tides', shelf: MINE, author: id(20), whose: 'mine' as const };
  const whole = await open(
    `/?series=Tides&shelf=${MINE}&author=${id(20)}&whose=mine&saved=${id(41)}`,
    { saved: [view(1, 'Tides at sea', filters)] },
  );
  try {
    await rows(whole.page, 1);
    const last = whole.asked.at(-1)!;
    expect(
      Object.fromEntries(['series', 'shelf', 'author', 'whose'].map((k) => [k, last.get(k)])),
    ).toEqual(filters);
    await whole.page.getByRole('heading', { name: 'Tides · 1' }).waitFor();
    await whole.page.getByRole('button', { name: 'Select', exact: true }).click();
    await whole.page.getByRole('button', { name: 'Select all 1' }).click();
    expect(await whole.page.getByTestId('selected-count').textContent()).toBe('1 selected');
  } finally {
    await whole.close();
  }
}, 30_000);

test('finished books still show how far one got', async () => {
  const { page, close } = await open('/?whose=mine', { finished: true });
  try {
    await rows(page, 4);
    await expect.poll(() => page.getByTestId('book-columns').innerText()).toContain('Read');
    expect(await page.getByTestId('book-row').first().innerText()).toContain('100%');
  } finally {
    await close();
  }
}, 30_000);

test('a search names the series it finds, and there is no way to series when there are none', async () => {
  const first = await open('/?q=tides');
  try {
    // A book found by its series says so.
    await first.page.getByTestId('book-row').filter({ hasText: 'Tides · Book 2' }).waitFor();
    await first.page.getByRole('link', { name: 'Tides 2 books' }).click();
    await rows(first.page, 2);
    expect(where(first.page).get('q')).toBeNull();
    expect(where(first.page).get('series')).toBe('Tides');
  } finally {
    await first.close();
  }
  const { page, close } = await open('/?whose=mine', { hasSeries: false });
  try {
    await rows(page, 4);
    expect(await page.getByRole('link', { name: 'Series', exact: true }).count()).toBe(0);
  } finally {
    await close();
  }
}, 30_000);

test('a shared book with files that only its owner sees says so in the list', async () => {
  Object.assign(BOOKS[2]!, { onlyYou: 1 });
  try {
    for (const options of [DESKTOP, PHONE]) {
      const { page, close } = await open('/?whose=mine', { options });
      try {
        await rows(page, 4);
        const currents = page.getByTestId('book-row').filter({ hasText: 'Currents' });
        expect(await currents.innerText()).toContain('1 file: only you see it');
        expect(await page.getByText('only you see').count()).toBe(1);
        expect(
          await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
        ).toBe(0);
      } finally {
        await close();
      }
    }
  } finally {
    delete (BOOKS[2] as { onlyYou?: number }).onlyYou;
  }
}, 30_000);

test('after books are shared, the list says nothing of who sees them until the server does', async () => {
  const { page, close } = await open('/?whose=mine');
  try {
    const row = (title: string) => page.getByTestId('book-row').filter({ hasText: title });
    await row('Anchors').getByText('Only you').waitFor();
    await page.route('**/api/v1/preview', (r) =>
      answer(r, {
        json: {
          ask: true,
          mark: 'mark-1',
          effects: {
            operation: 'setBookSharing',
            shared: true,
            undo: { how: 'opposite' },
            books: [
              {
                id: BOOKS[0]!.id,
                title: 'Anchors',
                authors: [],
                already: false,
                hidden: [],
                readAlongs: [],
                files: [{ id: id(5), title: 'Anchors', label: 'EPUB', kind: 'ebook', opens: true }],
              },
            ],
          },
        },
      }),
    );
    await page.route('**/api/v1/books/sharing', (r) => answer(r, { json: { failed: [] } }));
    let reached!: () => void;
    const again = new Promise<void>((done) => (reached = done));
    await page.route('**/api/v1/books?**', async (r) => {
      await again;
      return answer(r, {
        json: { items: [{ ...BOOKS[0], shared: true }, ...BOOKS.slice(1)], total: BOOKS.length },
      });
    });
    await page.getByRole('button', { name: 'Select', exact: true }).click();
    await row('Anchors').click();
    await page.getByRole('button', { name: 'Share with everyone here…' }).click();
    await page.getByTestId('sharing-yes').click();
    await page.getByRole('dialog').waitFor({ state: 'detached' });
    await expect.poll(() => row('Anchors').innerText()).not.toMatch(/Only you|Everyone/);
    // Nothing was changed about the others.
    expect(await row('Breakers').innerText()).toContain('Only you');
    reached();
    await row('Anchors').getByText('Everyone').waitFor();
  } finally {
    await close();
  }
}, 30_000);
