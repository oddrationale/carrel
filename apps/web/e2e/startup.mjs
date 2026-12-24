// Run after the production web build: node apps/web/e2e/startup.mjs.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { extname } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { chromium } from 'playwright-core';
import { makePdf } from '../../../packages/reader/test/make-pdf.mjs';

const dist = new URL('../dist/', import.meta.url);
const readerDist = new URL('../../../packages/reader/dist/', import.meta.url);
const requests = [];
const assets = [];
let dropStudyChunk = false;
let keepItMissing = false;
let documents = 0;
let holdMe;
let holdEdition;
let holdPlace;
let editionStatus = 200;
let placeStatus = 200;
/** What the server answers when an EPUB's place is saved, and everything it was sent. */
let saveStatus = 200;
let holdSave;
const sent = [];
const user = (id) => ({ id, name: id, email: `${id}@example.test`, role: 'member' });
const book = (id) => ({
  id,
  title: `Book for ${id}`,
  sortTitle: id,
  authors: [],
  coverColor: '#dedbd6',
  hasEbook: true,
  hasAudiobook: false,
  addedAt: '2026-01-01',
  needsLook: false,
});
const passageBooks = Array.from({ length: 43 }, (_, i) => ({
  ...book(`passage-${i + 1}`),
  title: `Passage book ${i + 1}`,
}));
const { strToU8, zipSync } = createRequire(new URL('../../server/package.json', import.meta.url))(
  'fflate',
);
const chapters = [
  ['a', 'The beginning'],
  ['b', 'Your saved chapter'],
];
const epub = Buffer.from(
  zipSync(
    Object.fromEntries(
      Object.entries({
        mimetype: 'application/epub+zip',
        'META-INF/container.xml':
          '<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>',
        'book.opf': `<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id">
    <metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">x</dc:identifier><dc:title>Test book</dc:title><dc:language>en</dc:language></metadata>
    <manifest>${chapters.map(([id]) => `<item id="${id}" href="${id}.xhtml" media-type="application/xhtml+xml"/>`).join('')}</manifest>
    <spine>${chapters.map(([id]) => `<itemref idref="${id}"/>`).join('')}</spine>
  </package>`,
        ...Object.fromEntries(
          chapters.map(([id, label]) => [
            `${id}.xhtml`,
            `<html xmlns="http://www.w3.org/1999/xhtml"><head><title>${label}</title></head><body>
      <h1>${label}</h1><p>${'Some invented words. '.repeat(300)}</p></body></html>`,
          ]),
        ),
      }).map(([path, contents]) => [path, strToU8(contents)]),
    ),
  ),
);
const edition = {
  id: 'epub',
  kind: 'ebook',
  format: 'epub',
  title: 'Test book',
  bookId: 'first',
  narrators: [],
  sizeBytes: epub.length,
  files: [
    {
      id: 'epub-file',
      name: 'test.epub',
      mime: 'application/epub+zip',
      url: '/api/v1/files/epub-file',
      sizeBytes: epub.length,
    },
  ],
};
const savedPlace = {
  locator: { editionId: 'epub', href: 'b.xhtml' },
  fraction: 0.5,
  label: 'Your saved chapter',
  updatedAt: '2026-01-01',
};
let epubPlace = savedPlace;
const pdf = makePdf({ pages: 40 });
const pdfEdition = {
  ...edition,
  id: 'pdf',
  bookId: 'scanned',
  format: 'pdf',
  sizeBytes: pdf.length,
  files: [
    {
      id: 'pdf-file',
      name: 'test.pdf',
      mime: 'application/pdf',
      url: '/api/v1/files/pdf-file',
      sizeBytes: pdf.length,
    },
  ],
};
let pdfPlace = {
  locator: { editionId: 'pdf', href: '#page=12&y=0.25', fraction: 0.3 },
  fraction: 0.3,
  label: 'Page 12',
  updatedAt: '2026-01-01',
};
const types = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.wasm': 'application/wasm',
  '.css': 'text/css',
  '.woff2': 'font/woff2',
};
const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const path = url.pathname;
  const id = req.headers.cookie?.match(/session=(\w+)/)?.[1];
  requests.push({ path, search: url.search, id, method: req.method });
  const json = (data, code = 200) => {
    res.writeHead(code, {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
      'Carrel-Time': Date.now(),
    });
    res.end(JSON.stringify(data));
  };
  if (path === '/api/v1/status') return json({ setupNeeded: false });
  if (path === '/api/v1/auth/login') {
    res.setHeader('Set-Cookie', 'session=second; Path=/; HttpOnly');
    return json({ user: user('second') });
  }
  if (path === '/api/v1/auth/logout') {
    res.setHeader('Set-Cookie', 'session=; Path=/; Max-Age=0');
    return json({ ok: true });
  }
  if (path.startsWith('/api/v1/')) {
    if (!id) return json({ error: { code: 'unauthorized', message: 'Sign in' } }, 401);
    if (path === '/api/v1/me') {
      if (holdMe) await holdMe;
      return json({ user: user(id) });
    }
    if (path === '/api/v1/library/home')
      return json({ continue: [], recentlyAdded: [book(id)], total: 1, needsLookCount: 0 });
    if (path === '/api/v1/books') return json({ items: [book(id)], total: 1 });
    if (path === '/api/v1/library/search-books') {
      const limit = Number(url.searchParams.get('limit') ?? 60);
      const offset = Number(url.searchParams.get('offset') ?? 0);
      return json({
        items: passageBooks.slice(offset, offset + limit),
        total: passageBooks.length,
      });
    }
    if (path === '/api/v1/search') {
      const bookId = url.searchParams.get('bookId');
      const offset = Number(url.searchParams.get('passageBooksOffset') ?? 0);
      const matches = bookId ? passageBooks.filter((book) => book.id === bookId) : passageBooks;
      return json({
        books: url.searchParams.get('q') === 'fiction' ? passageBooks.slice(0, 20) : [],
        passages: bookId
          ? [
              {
                bookId,
                bookTitle: matches[0].title,
                editionId: 'epub',
                href: 'a.xhtml',
                chapterLabel: 'The shore',
                snippet: 'An invented <mark>shore</mark>.',
                para: 1,
              },
            ]
          : [],
        passageTotalsByBook: matches.map((book) => ({ bookId: book.id, total: 1 })),
        passageBooks: matches.slice(offset, offset + 20),
      });
    }
    if (path === '/api/v1/books/first' || path === '/api/v1/books/scanned')
      return json({
        ...book(id),
        id: path.split('/').at(-1),
        editions: [path.endsWith('/scanned') ? pdfEdition : edition],
        tags: [],
        shelves: [],
        jobs: [],
        readAlong: null,
        deck: { id: 'deck', total: 0, due: 0, new: 0 },
      });
    if (path === '/api/v1/editions/epub') {
      if (holdEdition) await holdEdition;
      return editionStatus === 200
        ? json(edition)
        : json({ error: { message: 'Unavailable' } }, editionStatus);
    }
    if (path === '/api/v1/progress/epub') {
      if (req.method === 'PUT') {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const body = JSON.parse(Buffer.concat(chunks).toString());
        sent.push({ ...body, by: id });
        if (holdSave) await holdSave;
        if (saveStatus !== 200) return json({ error: { message: 'Unavailable' } }, saveStatus);
        if (body.userId !== id) return json({ error: { code: 'other_person', message: '' } }, 409);
        epubPlace = { ...body, updatedAt: body.clientUpdatedAt };
        return json(epubPlace);
      }
      if (placeStatus === null) return json(null);
      return placeStatus === 200
        ? json(epubPlace)
        : json({ error: { message: 'Unavailable' } }, placeStatus);
    }
    if (path === '/api/v1/files/epub-file') {
      res.writeHead(200, {
        'Content-Type': 'application/epub+zip',
        'Cache-Control': 'private, max-age=86400',
      });
      return res.end(epub);
    }
    if (path === '/api/v1/editions/pdf') return json(pdfEdition);
    if (path === '/api/v1/progress/pdf') {
      if (req.method === 'PUT') {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        pdfPlace = { ...JSON.parse(Buffer.concat(chunks).toString()), updatedAt: '2026-01-02' };
        return json(pdfPlace);
      }
      if (holdPlace) await holdPlace;
      return placeStatus === 200
        ? json(pdfPlace)
        : json({ error: { message: 'Unavailable' } }, placeStatus);
    }
    if (path === '/api/v1/files/pdf-file') {
      const [, from, to] = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? '') ?? [];
      const first = from ? Number(from) : to ? pdf.length - Number(to) : 0;
      const last = from && to ? Math.min(Number(to), pdf.length - 1) : pdf.length - 1;
      res.writeHead(req.headers.range ? 206 : 200, {
        'Content-Type': 'application/pdf',
        'Accept-Ranges': 'bytes',
        'Content-Length': last - first + 1,
        ...(req.headers.range && { 'Content-Range': `bytes ${first}-${last}/${pdf.length}` }),
      });
      return res.end(pdf.subarray(first, last + 1));
    }
    if (path === '/api/v1/settings')
      return json({ theme: 'system', newCardsPerDay: 10, timeZone: 'UTC' });
    if (path === '/api/v1/study/summary') return json({ due: 0, fromBooks: [] });
    if (path === '/api/v1/study/stats')
      return json({
        reviewsToday: 0,
        minutesToday: 0,
        reviews30d: 0,
        retention30d: 0,
        studyDays: [],
        forecast: [{ date: '2026-01-01', count: 0 }],
      });
    if (path === '/api/v1/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      return res.write('event: hello\ndata: {"ok":true}\n\n');
    }
    return json({ items: [] });
  }
  let asset = path;
  assets.push(path);
  if (!extname(path)) {
    documents++;
    if (documents === 2 && !keepItMissing) dropStudyChunk = false;
    asset = '/index.html';
  }
  const file = path.startsWith('/reader/')
    ? new URL('.' + path.slice('/reader'.length), readerDist)
    : new URL('.' + asset, dist);
  if ((dropStudyChunk && /^\/assets\/study-[^/]+\.js$/.test(path)) || !existsSync(file)) {
    res.writeHead(404, { 'Cache-Control': 'no-store' });
    return res.end();
  }
  res.writeHead(200, { 'Content-Type': types[extname(asset)] ?? 'application/octet-stream' });
  res.end(readFileSync(file));
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch();
const open = async (session) => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  if (session) await context.addCookies([{ name: 'session', value: session, url: origin }]);
  return context.newPage();
};

try {
  const guest = await open();
  await guest.goto(origin);
  await guest.getByRole('button', { name: 'Sign in', exact: true }).waitFor();
  assert.equal(await guest.getByText('Something went wrong').count(), 0);
  await guest.context().close();

  const page = await open('first');
  await page.addInitScript(() => localStorage.setItem('carrel.library.sort', '"author"'));
  const gate = Promise.withResolvers();
  holdMe = gate.promise;
  const firstCalls = ['/api/v1/me', '/api/v1/library/home', '/api/v1/books'].map((path) =>
    page.waitForRequest((req) => new URL(req.url()).pathname === path, { timeout: 5000 }),
  );
  await page.goto(origin);
  try {
    await Promise.all(firstCalls);
    assert.equal(
      await page.getByText('Book for first').count(),
      0,
      'the guard still holds the library',
    );
  } finally {
    holdMe = undefined;
    gate.resolve();
  }
  await page.getByText('Book for first', { exact: true }).last().waitFor();
  const pages = requests.filter(({ path, id }) => path === '/api/v1/books' && id === 'first');
  assert.equal(pages.length, 1);
  assert.equal(new URLSearchParams(pages[0].search).get('sort'), 'author');
  await page.getByRole('link', { name: 'Settings', exact: true }).click();
  await page.getByRole('button', { name: 'Sign out', exact: true }).click();
  await page.getByLabel('Email', { exact: true }).fill('second@example.test');
  await page.getByLabel('Password', { exact: true }).fill('test password');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await page.getByText('Book for second', { exact: true }).last().waitFor();
  assert.equal(await page.getByText('Book for first').count(), 0);
  await page.context().close();

  for (const persistent of [false, true]) {
    documents = 0;
    keepItMissing = persistent;
    dropStudyChunk = true;
    const oldTab = await open('first');
    await oldTab.goto(origin);
    await oldTab.getByRole('link', { name: 'Study', exact: true }).click();
    if (persistent) {
      await oldTab.getByText('Something went wrong', { exact: true }).waitFor();
      await setTimeout(300);
    } else {
      await oldTab.getByRole('heading', { name: 'Study', exact: true }).waitFor();
      assert.equal(await oldTab.getByText('Something went wrong').count(), 0);
    }
    assert.equal(documents, 2, 'one automatic reload');
    await oldTab.context().close();
  }

  const writes = () =>
    requests.filter(({ method, path }) => method === 'PUT' && path === '/api/v1/progress/epub');
  const chapter = (page, heading) =>
    page.waitForFunction((heading) => {
      const doc = document.querySelector('foliate-view')?.renderer?.getContents()[0]?.doc;
      return doc?.querySelector('h1')?.textContent === heading;
    }, heading);
  for (const cached of [true, false]) {
    requests.length = 0;
    placeStatus = 503;
    const reader = await open('first');
    const editionGate = Promise.withResolvers();
    try {
      if (cached) {
        await reader.goto(origin + '/books/first');
        await reader.getByRole('link', { name: 'Read', exact: true }).click();
      } else {
        holdEdition = editionGate.promise;
        await reader.goto(origin + '/read/epub');
      }
      await reader.getByText('Your saved place couldn’t be loaded.', { exact: true }).waitFor();
      assert.equal(
        requests.some(({ path }) => path === '/api/v1/editions/epub'),
        !cached,
      );
      assert.equal(await reader.locator('foliate-view').count(), 0);
      await reader.evaluate(() => dispatchEvent(new PageTransitionEvent('pagehide')));
      await setTimeout(1600);
      assert.equal(writes().length, 0, 'no write on pagehide or after the usual save delay');
      placeStatus = 200;
      editionGate.resolve();
      await reader.getByRole('button', { name: 'Try again', exact: true }).click();
      await chapter(reader, 'Your saved chapter');
      await reader.context().close();
    } finally {
      holdEdition = undefined;
      editionGate.resolve();
    }
  }

  requests.length = 0;
  placeStatus = 503;
  const explicit = await open('first');
  await explicit.goto(origin + '/read/epub?href=b.xhtml');
  await chapter(explicit, 'Your saved chapter');
  await explicit.evaluate(() => dispatchEvent(new PageTransitionEvent('pagehide')));
  await explicit.context().close();
  assert.equal(writes().length, 0, 'opening a link is a visit');

  for (const noSavedPlace of [null, 404]) {
    placeStatus = noSavedPlace;
    const noPlace = await open('first');
    await noPlace.goto(origin + '/read/epub');
    await chapter(noPlace, 'The beginning');
    await noPlace.context().close();
  }

  placeStatus = 200;
  const openBook = await open('first');
  await openBook.goto(origin + '/read/epub');
  await chapter(openBook, 'Your saved chapter');
  const location = () =>
    openBook.evaluate(async () => {
      const view = document.querySelector('foliate-view');
      await view?.renderer?.getContents()[0]?.doc.fonts.ready;
      return view?.lastLocation?.cfi;
    });
  const before = await location();
  assert.ok(before);
  await openBook.clock.setFixedTime(new Date(Date.now() + 20_000));
  requests.length = 0;
  placeStatus = 503;
  editionStatus = 503;
  const exhausted = openBook.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === '/api/v1/editions/epub' &&
      response.status() === 503 &&
      requests.filter(({ path }) => path === '/api/v1/editions/epub').length === 3,
  );
  await openBook.context().setOffline(true);
  await openBook.waitForFunction(() => !navigator.onLine);
  await openBook.context().setOffline(false);
  await openBook.waitForFunction(() => navigator.onLine);
  await openBook.evaluate(() => window.dispatchEvent(new Event('visibilitychange')));
  await exhausted;
  await setTimeout(200);
  const placeReads = requests.filter(
    ({ path, method }) => path === '/api/v1/progress/epub' && method === 'GET',
  );
  assert.equal(placeReads.length, 0, 'reconnecting does not look up the saved place again');
  assert.equal(await location(), before);
  await chapter(openBook, 'Your saved chapter');
  await openBook.context().close();

  // Opening an EPUB isn't reading, with a saved place or without. The first move is, however soon they leave.
  editionStatus = 200;
  const readEpub = async (page, heading) => {
    await page.goto(origin + '/books/first');
    await page.getByRole('link', { name: 'Read', exact: true }).click();
    await chapter(page, heading);
    // (Laid out, and scrolled to the place.)
    await page.waitForFunction(() => document.querySelector('foliate-view')?.lastLocation);
    await setTimeout(300);
  };
  /** To the end of the chapter, as a finger or a wheel does it: the reader isn't told, it has to notice. */
  const scroll = (page, leave = false, block = 'end') =>
    page.evaluate(
      async ([leave, block]) => {
        await new Promise((r) => requestAnimationFrame(r));
        const { doc } = document.querySelector('foliate-view').renderer.getContents()[0];
        doc.querySelector('p').scrollIntoView({ block });
        if (leave) history.back();
      },
      [leave, block],
    );
  const kept = (page) =>
    page.evaluate(() =>
      Object.keys(localStorage)
        .filter((k) => k.startsWith('carrel.place.'))
        .map((k) => JSON.parse(localStorage.getItem(k))),
    );
  /** Waits for the next place the server is sent. */
  const nextSent = async (what) => {
    for (let i = 0; !sent.length; i++) {
      assert.ok(i < 50, `nothing was sent: ${what}`);
      await setTimeout(100);
    }
    return sent.shift();
  };
  sent.length = 0;
  for (const status of [200, null]) {
    placeStatus = status;
    epubPlace = savedPlace;
    const heading = status ? 'Your saved chapter' : 'The beginning';
    const looking = await open('first');
    await readEpub(looking, heading);
    await setTimeout(1900);
    await looking.getByRole('button', { name: 'Back to the book' }).click();
    await setTimeout(300);
    assert.deepEqual(sent, [], `opening at ${heading} saves nothing`);
    await readEpub(looking, heading);
    const from = Date.now();
    await scroll(looking, true);
    const place = await nextSent('leaving right after a scroll');
    assert.ok(place.locator.cfi && place.fraction > (status ? 0.5 : 0));
    assert.equal(place.userId, 'first');
    const at = Date.parse(place.clientUpdatedAt);
    assert.ok(at > from - 1000 && at <= Date.now(), `${at - from} ms after the start`);
    await looking.context().close();
    assert.deepEqual(sent, [], 'and it is saved once');
  }

  // A place that couldn't be saved is sent again with the time they moved there, also after closing the app.
  placeStatus = 200;
  epubPlace = savedPlace;
  saveStatus = 503;
  const failing = await open('first');
  await readEpub(failing, 'Your saved chapter');
  await scroll(failing);
  const lost = await nextSent('a moment after the scroll');
  assert.equal((await kept(failing)).length, 1);
  await failing.evaluate(() => dispatchEvent(new PageTransitionEvent('pagehide')));
  assert.equal((await nextSent('closing')).clientUpdatedAt, lost.clientUpdatedAt);
  // (Going to another page closes this one, which is one more try.)
  await failing.goto('about:blank');
  await setTimeout(300);
  sent.length = 0;
  saveStatus = 200;
  await failing.goto(origin);
  const again = await nextSent('opening the app again');
  assert.equal(again.clientUpdatedAt, lost.clientUpdatedAt);
  assert.deepEqual(again.locator, lost.locator);
  assert.deepEqual(epubPlace.locator, lost.locator);
  await setTimeout(300);
  assert.deepEqual(await kept(failing), []);

  // It belongs to the person who read there. Nobody else sends it, and signing out forgets it.
  for (const how of ['session', 'sign out']) {
    epubPlace = savedPlace;
    saveStatus = 503;
    await readEpub(failing, 'Your saved chapter');
    await scroll(failing);
    await nextSent('a place that fails');
    assert.equal((await kept(failing)).length, 1);
    if (how === 'session') {
      await failing.goto('about:blank');
      await failing.context().addCookies([{ name: 'session', value: 'second', url: origin }]);
      await setTimeout(300);
      sent.length = 0;
      saveStatus = 200;
      await failing.goto(origin);
      await failing.getByText('Book for second', { exact: true }).last().waitFor();
    } else {
      await failing.goto(origin + '/settings');
      const signOut = failing.getByRole('button', { name: 'Sign out', exact: true });
      await signOut.waitFor();
      await setTimeout(300);
      sent.length = 0;
      saveStatus = 200;
      await signOut.click();
      await failing.getByLabel('Email', { exact: true }).waitFor();
    }
    assert.deepEqual(await kept(failing), [], how);
    await setTimeout(300);
    assert.deepEqual(sent, [], `${how}: the first one's place isn't sent by anyone else`);
    assert.equal(epubPlace, savedPlace);
    await failing.context().addCookies([{ name: 'session', value: 'first', url: origin }]);
  }
  await failing.context().close();

  // Another tab: they sign out there, and someone else signs in. The old one shows and saves nothing more.
  for (const how of ['sign out', 'another tab', 'only the server says so']) {
    epubPlace = savedPlace;
    saveStatus = 503;
    const old = await open('first');
    await readEpub(old, 'Your saved chapter');
    await scroll(old);
    await nextSent('a place that fails');
    if (how === 'sign out') {
      const other = await old.context().newPage();
      await other.goto(origin + '/settings');
      await other.getByRole('button', { name: 'Sign out', exact: true }).click();
      await other.getByLabel('Email', { exact: true }).fill('second@example.test');
      await old.getByLabel('Email', { exact: true }).waitFor();
      assert.deepEqual(await kept(old), []);
      await other.getByLabel('Password', { exact: true }).fill('test password');
      await other.getByRole('button', { name: 'Sign in', exact: true }).click();
      await other.getByText('Book for second', { exact: true }).last().waitFor();
      sent.length = 0;
      saveStatus = 200;
    } else if (how === 'another tab') {
      await old.context().addCookies([{ name: 'session', value: 'second', url: origin }]);
      const again = old.waitForEvent('load', { timeout: 5000 });
      const other = await old.context().newPage();
      await other.goto(origin);
      await other.getByText('Book for second', { exact: true }).last().waitFor();
      await again;
      sent.length = 0;
      saveStatus = 200;
    } else {
      await old.context().addCookies([{ name: 'session', value: 'second', url: origin }]);
      sent.length = 0;
      saveStatus = 200;
      const again = old.waitForEvent('load');
      await scroll(old, false, 'center');
      assert.equal((await nextSent('the last one')).userId, 'first');
      await again;
      await chapter(old, 'Your saved chapter');
    }
    await setTimeout(1700);
    assert.deepEqual(await kept(old), [], how);
    assert.deepEqual(sent, [], how);
    assert.equal(epubPlace, savedPlace);
    await old.context().close();
  }

  /** Signs in as `second`, with the form, beside whoever was there. */
  const signInAsSecond = async (page) => {
    await page.goto(origin + '/login');
    await page.getByLabel('Email', { exact: true }).fill('second@example.test');
    await page.getByLabel('Password', { exact: true }).fill('test password');
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await page.getByText('Book for second', { exact: true }).last().waitFor();
  };

  // An answer from before someone else signed in, about who is signed in, arrives late. What is waiting for
  // them stays, and is sent.
  {
    epubPlace = savedPlace;
    saveStatus = 503;
    const late = await open('first');
    const other = await late.context().newPage();
    const meGate = Promise.withResolvers();
    holdMe = meGate.promise;
    const asked = late.waitForRequest((req) => req.url().endsWith('/api/v1/me'));
    await late.goto(origin);
    await asked;
    await setTimeout(100);
    holdMe = undefined;
    await signInAsSecond(other);
    await readEpub(other, 'Your saved chapter');
    sent.length = 0;
    await scroll(other);
    await nextSent('a place that fails');
    meGate.resolve();
    await late.getByText('Book for second', { exact: true }).last().waitFor();
    assert.equal(await late.getByText('Book for first', { exact: true }).count(), 0);
    assert.deepEqual(
      (await kept(late)).map((place) => place.userId),
      ['second'],
    );
    saveStatus = 200;
    sent.length = 0;
    await other.evaluate(() => dispatchEvent(new Event('online')));
    assert.equal((await nextSent('the new person’s place')).userId, 'second');
    await setTimeout(300);
    assert.equal(epubPlace.userId, 'second');
    assert.deepEqual(await kept(late), []);
    await late.context().close();
  }

  // The old tab doesn't hear at all that someone else is here (a browser can be late with that). Then the
  // server's answer ends it, and nothing of the first person can be found here afterwards.
  for (const how of ['closed before the answer', 'closes the book after it']) {
    epubPlace = savedPlace;
    saveStatus = 200;
    const old = await open('first');
    await old.addInitScript(() => {
      addEventListener('storage', (e) => e.stopImmediatePropagation());
      const { value: read } = Object.getOwnPropertyDescriptor(Storage.prototype, 'getItem');
      const known = {};
      Storage.prototype.getItem = function (key) {
        if (key !== 'carrel.person') return read.call(this, key);
        return known[key] ?? (known[key] = read.call(this, key));
      };
    });
    await readEpub(old, 'Your saved chapter');
    const other = await old.context().newPage();
    await signInAsSecond(other);
    sent.length = 0;
    const saveGate = Promise.withResolvers();
    holdSave = saveGate.promise;
    await scroll(old);
    assert.equal((await nextSent('the old tab')).userId, 'first');
    if (how === 'closed before the answer') {
      await scroll(old, false, 'center');
      await old.close({ runBeforeUnload: true });
      await setTimeout(300);
      holdSave = undefined;
      saveGate.resolve();
    } else {
      // (Loading the tab again takes a moment, and they go on with it. The page does that by itself: while
      // it is being loaded it can't be told to.)
      await old.route('**/*', async (route) => {
        if (route.request().isNavigationRequest()) await setTimeout(1000);
        await route.continue();
      });
      await old.evaluate(() => {
        const real = window.fetch.bind(window);
        window.fetch = async (...given) => {
          const answer = await real(...given);
          if (answer.status === 409)
            window.setTimeout(() => {
              dispatchEvent(new PageTransitionEvent('pagehide'));
              document.querySelector('[aria-label="Back to the book"]').click();
            }, 50);
          return answer;
        };
      });
      await scroll(old, false, 'center');
      const again = old.waitForEvent('load');
      holdSave = undefined;
      saveGate.resolve();
      await again;
      await old.close();
    }
    await setTimeout(500);
    assert.deepEqual(await kept(other), [], how);
    assert.equal(epubPlace, savedPlace);
    await other.context().close();
  }

  // Two windows without the server: the later move stays, also when the earlier one is saved after it.
  epubPlace = savedPlace;
  saveStatus = 503;
  const one = await open('first');
  const two = await one.context().newPage();
  await readEpub(one, 'Your saved chapter');
  await readEpub(two, 'Your saved chapter');
  sent.length = 0;
  await scroll(one);
  await setTimeout(500);
  await scroll(two, true, 'center');
  await setTimeout(300);
  const [later, ...more] = await kept(one);
  assert.deepEqual(more, []);
  await setTimeout(1700);
  assert.deepEqual(await kept(one), [later]);
  await two.close();
  saveStatus = 200;
  await one.evaluate(() => dispatchEvent(new Event('online')));
  await setTimeout(300);
  assert.deepEqual(epubPlace.locator, later.body.locator);
  assert.deepEqual(await kept(one), []);
  await one.context().close();

  // The session ends while one place is on its way and the next one waits for its moment.
  epubPlace = savedPlace;
  sent.length = 0;
  const saveGate = Promise.withResolvers();
  holdSave = saveGate.promise;
  saveStatus = 401;
  const ending = await open('first');
  await readEpub(ending, 'Your saved chapter');
  await scroll(ending);
  const first = await nextSent('the first scroll');
  await scroll(ending, false, 'center');
  await setTimeout(600);
  holdSave = undefined;
  saveGate.resolve();
  await ending.getByLabel('Email', { exact: true }).waitFor();
  const [waiting] = await kept(ending);
  assert.ok(waiting.body.fraction < first.fraction - 0.05, 'the last move is kept');
  assert.deepEqual(sent, []);
  saveStatus = 200;
  await ending.goto(origin);
  assert.deepEqual((await nextSent('signing in again')).locator, waiting.body.locator);
  await ending.context().close();

  // Nothing so far was a PDF, so nothing of the PDF reader was loaded.
  const pdfParts = () => assets.filter((path) => /pdf/i.test(path));
  assert.deepEqual(pdfParts(), []);

  const pdfWrites = () =>
    requests.filter(({ method, path }) => method === 'PUT' && path === '/api/v1/progress/pdf');
  const hide = (page) => page.evaluate(() => dispatchEvent(new PageTransitionEvent('pagehide')));
  const footer = (page, text) =>
    page.getByTestId('reader-footer').filter({ hasText: text }).waitFor();

  /** Waits until so many documents are open: each has a worker of its own. */
  const workers = async (page, count) => {
    for (let i = 0; page.workers().length !== count; i++) {
      assert.ok(i < 50, `${page.workers().length} workers, not ${count}`);
      await setTimeout(100);
    }
  };

  // As for an EPUB: when the saved place can't be looked up, the beginning doesn't replace it.
  requests.length = 0;
  editionStatus = 200;
  for (const fromBook of [true, false]) {
    placeStatus = 503;
    const lookup = Promise.withResolvers();
    holdPlace = lookup.promise;
    const reader = await open('first');
    if (fromBook) {
      // (The edition is known already, so the reader and the lookup start at the same time.)
      await reader.goto(origin + '/books/scanned');
      await reader.getByRole('link', { name: 'Read', exact: true }).click();
    } else await reader.goto(origin + '/read/pdf');
    // The PDF is open before the answer comes, and is closed again.
    await workers(reader, 1);
    holdPlace = undefined;
    lookup.resolve();
    await reader.getByText('Your saved place couldn’t be loaded.', { exact: true }).waitFor();
    await workers(reader, 0);
    await hide(reader);
    await setTimeout(1600);
    assert.equal(pdfWrites().length, 0, 'a failed lookup saves nothing');
    placeStatus = 200;
    await reader.getByRole('button', { name: 'Try again', exact: true }).click();
    await footer(reader, 'Page 12 of 40');
    await hide(reader);
    await setTimeout(1600);
    assert.equal(pdfWrites().length, 0, 'opening at the saved place saves nothing');
    await workers(reader, 1);
    if (fromBook) {
      await reader.getByRole('button', { name: 'Back to the book' }).click();
      await workers(reader, 0);
    }
    await reader.context().close();
  }
  assert.ok(pdfParts().some((path) => path.endsWith('/pdf.worker.mjs')));

  // A link to a page is a visit: the place stays until they read on from there.
  const placeGate = Promise.withResolvers();
  holdPlace = placeGate.promise;
  const visit = await open('first');
  await visit.goto(origin + `/read/pdf?href=${encodeURIComponent('#page=30')}`);
  await footer(visit, 'Page 30 of 40');
  await hide(visit);
  await setTimeout(300);
  assert.equal(pdfWrites().length, 0, 'opening a link is a visit');
  // The way back is offered as soon as the place is known, also when that is later.
  holdPlace = undefined;
  placeGate.resolve();
  await visit.getByRole('button', { name: 'Back to your place · Page 12' }).click();
  await footer(visit, 'Page 12 of 40');
  await visit.context().close();

  // Opening, and looking at it in another size, isn't reading: not the first time, and not when the file was
  // replaced by a shorter one that doesn't have the page.
  const saved = pdfPlace;
  const longer = { href: '#page=75&y=0.5', fraction: 0.75, editionId: 'pdf' };
  for (const { place, page } of [
    { place: null, page: 1 },
    { place: { ...saved, locator: longer, fraction: 0.75, label: 'Page 75' }, page: 31 },
    { place: saved, page: 12 },
  ]) {
    pdfPlace = place;
    requests.length = 0;
    const looking = await open('first');
    await looking.goto(origin + '/read/pdf');
    await footer(looking, `Page ${page} of 40`);
    if (place === saved) {
      for (const name of ['Zoom out', 'Zoom in', 'Zoom in'])
        await looking.getByRole('button', { name }).first().click();
      await looking.getByTestId('view-button').click();
      await looking.getByRole('button', { name: 'Fit page' }).click();
      await looking.keyboard.press('Escape');
    }
    await setTimeout(300);
    await looking.getByRole('button', { name: 'Back to the book' }).click();
    await workers(looking, 0);
    await setTimeout(1600);
    assert.equal(pdfWrites().length, 0, `only looking at page ${page} saves nothing`);
    await looking.context().close();
  }

  // Leaving in the middle of a scroll saves where it was, not where it was a moment before.
  for (const leave of ['Back', 'browser', 'browser, later', 'hide']) {
    pdfPlace = saved;
    const quick = await open('first');
    await quick.goto(origin + '/books/scanned');
    await quick.getByRole('link', { name: 'Read', exact: true }).click();
    await footer(quick, 'Page 12 of 40');
    await quick.evaluate(async (how) => {
      // (In a frame, so that leaving is quicker than the news of the scroll.)
      await new Promise((r) => requestAnimationFrame(r));
      document.querySelector('.carrel-pdf').scrollTop += 2500;
      if (how === 'Back') document.querySelector('[aria-label="Back to the book"]').click();
      else if (how === 'hide') dispatchEvent(new PageTransitionEvent('pagehide'));
      else {
        // (Later, the reader has heard of the scroll by itself. Before that, only leaving can ask it.)
        if (how === 'browser, later')
          await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        history.back();
      }
    }, leave);
    await setTimeout(400);
    assert.match(pdfPlace.locator.href, /^#page=1[45]/, leave);
    assert.match(pdfPlace.label, /^Page 1[45]$/, leave);
    await quick.context().close();
  }
  pdfPlace = saved;

  // Reading on saves the page, in a form that opens there again.
  requests.length = 0;
  const pdfReader = await open('first');
  await pdfReader.goto(origin + '/read/pdf');
  await footer(pdfReader, 'Page 12 of 40');
  await pdfReader.getByRole('button', { name: 'Contents', exact: true }).click();
  await pdfReader.getByLabel('Go to page').fill('21');
  await pdfReader.getByRole('button', { name: 'Go', exact: true }).click();
  await footer(pdfReader, 'Page 21 of 40');
  await hide(pdfReader);
  await setTimeout(300);
  assert.equal(pdfWrites().length, 1, 'saved when the page closes, and once');
  assert.match(pdfPlace.locator.href, /^#page=21(&|$)/);
  assert.equal(pdfPlace.label, 'Page 21');
  assert.ok(pdfPlace.fraction > 0.45 && pdfPlace.fraction < 0.55);
  await pdfReader.reload();
  await footer(pdfReader, 'Page 21 of 40');
  await pdfReader.context().close();

  requests.length = 0;
  const search = await open('first');
  await search.goto(origin + '/?q=shore');
  const bookLink = (number) => search.locator(`a[href="/books/passage-${number}"]`);
  const showMore = search.getByRole('button', { name: 'Show more books' });
  await bookLink(20).waitFor();
  assert.equal(await bookLink(21).count(), 0);
  await showMore.click();
  await bookLink(40).waitFor();
  assert.equal(await bookLink(41).count(), 0);
  await showMore.click();
  await bookLink(43).waitFor();
  assert.equal(await showMore.count(), 0);
  assert.ok(!requests.some(({ path }) => path.startsWith('/api/v1/books/passage-')));
  const urls = () =>
    requests
      .filter(({ path }) => path === '/api/v1/search')
      .map(({ search }) => new URLSearchParams(search));
  assert.deepEqual(
    urls().map((query) => query.get('passageBooksOffset')),
    ['0', '20', '40'],
  );
  assert.ok(urls().every((query) => !query.has('bookId')));
  await bookLink(43).locator('../..').getByRole('button', { name: 'Show passages' }).click();
  await search.getByText('An invented shore.', { exact: false }).waitFor();
  assert.equal(urls().at(-1)?.get('bookId'), 'passage-43');
  await search.context().close();

  const selecting = await open('first');
  await selecting.goto(origin + '/');
  const tick = selecting
    .locator('section[aria-labelledby="all-h"]')
    .getByRole('button', { name: 'Select Book for first' });
  await tick.focus();
  await tick.press('Enter');
  await selecting.getByTestId('selected-count').filter({ hasText: '1 selected' }).waitFor();
  await selecting.getByTestId('library-search').fill('shore');
  await selecting.getByRole('button', { name: 'Select all 43' }).click();
  await selecting.getByTestId('selected-count').filter({ hasText: '44 selected' }).waitFor();
  await selecting.getByRole('button', { name: 'Deselect Passage book 1', exact: true }).click();
  await selecting.getByTestId('selected-count').filter({ hasText: '43 selected' }).waitFor();
  await selecting.getByTestId('library-search').fill('fiction');
  await selecting.getByRole('heading', { name: 'Books · 20 of 43', exact: true }).waitFor();
  await selecting
    .getByText('Select all includes books found in the text or audio.', { exact: true })
    .waitFor();
  await selecting.getByTestId('selected-count').filter({ hasText: '43 selected' }).waitFor();
  await selecting.keyboard.press('Escape');
  await selecting.getByTestId('selection-bar').waitFor({ state: 'hidden' });
  assert.equal(await selecting.getByTestId('library-search').inputValue(), 'fiction');
  await selecting.context().close();
} finally {
  holdMe = undefined;
  holdPlace = undefined;
  await browser.close();
  server.close();
  server.closeAllConnections();
}
console.log('startup: all checks passed');
