// The reader page that is part of the Android app, for books on the phone: it gets the bytes from the app and
// can't reach anything else. Run with `node test/phone.test.mjs`.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import {
  booksDir,
  ensureStandardEbook,
  findChromium,
  loadPlaywright,
  openPage,
  pkg,
  repo,
  step,
} from './harness.mjs';
import { makePdf } from './make-pdf.mjs';

const { strToU8, zipSync } = createRequire(join(repo, 'apps/server/package.json'))('fflate');

/** What the app gives the web view as the page's address. Nothing is ever loaded from it. */
const HOME = 'https://reader.carrel.invalid/reader/';
const html = readFileSync(join(pkg, 'dist/phone/reader.html'), 'utf8');
const pdfjs = readFileSync(join(pkg, 'dist/phone/pdfjs.bin'));

/** Plays the app (apps/mobile/src/app/reader): gives the page its text once, and then answers `readFile`. */
async function openOnPhone(browser, failures, book, params = {}, answer) {
  const tools = await openPage(browser, failures);
  const { page } = tools;
  const requests = [];
  const asked = [];
  await page.route('**/*', (route) => {
    const url = route.request().url();
    if (url.startsWith(HOME) && !requests.length)
      return route.fulfill({ contentType: 'text/html; charset=utf-8', body: html });
    requests.push(url);
    return route.abort();
  });
  await page.exposeFunction('askApp', (text) => {
    const { id, file, begin, end } = JSON.parse(text);
    asked.push({ file, begin, end });
    const bytes = { book, pdfjs }[file].subarray(begin, end);
    return answer?.({ id, file, begin, end }) ?? { id, data: bytes.toString('base64') };
  });
  await page.addInitScript(() => {
    const { postMessage } = window.ReactNativeWebView;
    window.ReactNativeWebView.postMessage = (text) => {
      if (JSON.parse(text).type !== 'readFile') return postMessage(text);
      window.askApp(text).then((given) => window.carrelPhone.receive(given));
    };
  });
  const query = new URLSearchParams({ src: 'book', size: String(book.length), ...params });
  await page.goto(`${HOME}?${query}`);
  return { ...tools, requests, asked };
}

/** A book that tries to run something, and asks another server for what it can. */
function curiousBook(out, script) {
  const files = {
    mimetype: 'application/epub+zip',
    'META-INF/container.xml':
      '<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>',
    'book.opf': `<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id">
<metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">x</dc:identifier><dc:title>Curious</dc:title><dc:language>en</dc:language></metadata>
<manifest><item id="c" href="c.xhtml" media-type="application/xhtml+xml"/></manifest>
<spine><itemref idref="c"/></spine></package>`,
    'c.xhtml': `<html xmlns="http://www.w3.org/1999/xhtml"><head><title>c</title>
<link rel="stylesheet" href="${out}/linked.css"/><style>@import url(${out}/imported.css);</style>
<script>top.scriptRan = 1; ${script.replaceAll('&', '&amp;').replaceAll('<', '&lt;')}</script></head>
<body><p>A chapter that looks like any other.</p>
<img alt="" src="${out}/picture.png" onerror="top.scriptRan = 2"/><img alt="" src="file:///etc/hosts"/>
<iframe src="file:///data/data/com.oddrationale.carrel/files/carrel/places.json"></iframe></body></html>`,
  };
  return Buffer.from(
    zipSync(Object.fromEntries(Object.entries(files).map(([k, v]) => [k, strToU8(v)]))),
  );
}

const { chromium } = loadPlaywright();
const browser = await chromium.launch({ executablePath: findChromium() });
const failures = [];
try {
  const alice = await ensureStandardEbook(
    'lewis-carroll_alices-adventures-in-wonderland_john-tenniel',
  );
  const epub = readFileSync(join(booksDir, alice));

  step(
    'an EPUB opens from the bytes the app gives, with its fonts, and nothing is asked of a server',
  );
  {
    const { page, msgs, waitFor, send, settle, requests, asked } = await openOnPhone(
      browser,
      failures,
      epub,
      { edition: 'e1', start: JSON.stringify({ fraction: 0.5 }) },
    );
    await waitFor(async () => (await msgs('ready')).length, 'ready');
    await settle();
    const [first] = await msgs('relocate');
    assert.equal(first.locator.editionId, 'e1');
    assert.ok(Math.abs(first.fraction - 0.5) < 0.05, `opened at ${first.fraction}`);
    const [{ items }] = await msgs('toc');
    await send({ type: 'goTo', href: items.at(-1).href });
    await settle();
    assert.ok((await msgs('relocate')).at(-1).fraction > 0.8);
    const fonts = await page.evaluate(() =>
      [...document.querySelector('foliate-view').renderer.getContents()[0].doc.fonts]
        .filter((f) => f.status === 'loaded')
        .map((f) => f.family.replaceAll('"', '')),
    );
    assert.ok(fonts.includes('Carrel Literata'), String(fonts));
    assert.deepEqual(requests, []);
    assert.equal(
      asked.reduce((n, { begin, end }) => n + end - begin, 0),
      epub.length,
      'every byte once',
    );
    await page.close();
  }

  step('a PDF opens in pieces, with PDF.js from the app, and goes to a page');
  {
    // (Large enough that it isn't asked for as a whole.)
    const pdf = makePdf({ pages: 40, apart: 200_000 });
    const { page, msgs, waitFor, send, requests, asked } = await openOnPhone(
      browser,
      failures,
      pdf,
      { edition: 'e2', format: 'pdf', start: JSON.stringify({ href: 'page:3' }) },
    );
    await waitFor(async () => (await msgs('ready')).length, 'ready');
    await send({ type: 'goToPage', page: 30 });
    await waitFor(async () => (await msgs('relocate')).at(-1)?.page === 30, 'page 30');
    await page.waitForSelector('.page[data-page="30"] canvas', { state: 'attached' });
    assert.deepEqual(requests, []);
    assert.ok(asked.some(({ file }) => file === 'pdfjs'));
    const read = asked.filter(({ file }) => file === 'book');
    assert.ok(read.every(({ begin, end }) => begin >= 0 && begin < end && end <= pdf.length));
    const total = read.reduce((n, { begin, end }) => n + end - begin, 0);
    assert.ok(total < pdf.length, `${total} of ${pdf.length} bytes`);
    await page.close();
  }

  step('a long scan gives its memory back while the phone has no connection');
  {
    // (Pictures that can't be made smaller: 3 MB a page.)
    const width = 1000;
    const height = 1000;
    const pages = Array.from({ length: 12 }, () => ({
      lines: [],
      image: {
        width,
        height,
        filter: 'FlateDecode',
        data: deflateSync(randomBytes(width * height * 3), { level: 1 }),
      },
    }));
    const { page, msgs, waitFor, send, asked } = await openOnPhone(
      browser,
      failures,
      makePdf({ pages }),
      { edition: 'e5', format: 'pdf' },
    );
    await waitFor(async () => (await msgs('ready')).length, 'ready');
    await page.context().setOffline(true);
    assert.equal(await page.evaluate(() => navigator.onLine), false);
    // It reads the start of the file each time it opens it.
    const opened = () => asked.filter(({ file, begin }) => file === 'book' && begin === 0).length;
    const before = opened();
    for (let n = 2; n <= pages.length; n++) {
      await send({ type: 'goToPage', page: n });
      await page.waitForSelector(`.page[data-page="${n}"] canvas`, { state: 'attached' });
    }
    await waitFor(() => opened() > before, 'the file to be opened again');
    await send({ type: 'goToPage', page: 1 });
    await waitFor(async () => (await msgs('relocate')).at(-1)?.page === 1, 'page 1');
    await page.close();
  }

  step('a book can’t run anything, ask the app for a file, or reach another server');
  {
    const OUT = 'https://elsewhere.example';
    const ask = `window.top.askApp?.('{"id":1,"file":"book","begin":0,"end":9}')`;
    const { page, msgs, waitFor, settle, requests, asked } = await openOnPhone(
      browser,
      failures,
      curiousBook(OUT, ask),
      { edition: 'e3' },
    );
    await waitFor(async () => (await msgs('ready')).length, 'ready');
    await settle();
    const [text, ran] = await page.evaluate(() => {
      const { doc } = document.querySelector('foliate-view').renderer.getContents()[0];
      return [doc.body.textContent, window.scriptRan];
    });
    assert.match(text, /looks like any other/);
    assert.equal(ran, undefined);
    assert.deepEqual(requests, []);
    assert.ok(asked.every(({ file }) => file === 'book'));
    // Not even the page itself can.
    const outside = await page.evaluate(async (url) => {
      const tried = await Promise.allSettled([
        fetch(`${url}/a`),
        fetch('file:///data/data/com.oddrationale.carrel/files/carrel/places.json'),
        new Promise((done, fail) => {
          const x = new XMLHttpRequest();
          x.onload = done;
          x.onerror = fail;
          x.open('GET', 'file:///etc/hosts');
          x.send();
        }),
      ]);
      return tried.map((t) => t.status);
    }, OUT);
    assert.deepEqual(outside, ['rejected', 'rejected', 'rejected']);
    assert.deepEqual(requests, []);
    // (What the policy says about it is expected here.)
    failures.length = 0;
    await page.close();
  }

  step('it says so when the app can’t read the file, or gives less than was asked for');
  for (const { what, answer } of [
    { what: 'failed', answer: ({ id }) => ({ id, failed: true }) },
    {
      what: 'short',
      answer: ({ id }) => ({ id, data: Buffer.from('PK').toString('base64') }),
    },
  ]) {
    for (const { format, book } of [
      { format: 'epub', book: epub },
      { format: 'pdf', book: makePdf() },
    ]) {
      const { page, msgs, waitFor } = await openOnPhone(
        browser,
        failures,
        book,
        { edition: 'e4', format },
        (asked) => (asked.file === 'book' ? answer(asked) : undefined),
      );
      await waitFor(async () => (await msgs('error')).length, `an error (${what}, ${format})`);
      assert.equal((await msgs('ready')).length, 0);
      assert.ok((await msgs('error'))[0].message);
      failures.length = 0;
      await page.close();
    }
  }
} finally {
  await browser.close();
}
assert.deepEqual(failures, []);
