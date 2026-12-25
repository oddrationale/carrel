// Which bookmarks are on the page: an EPUB compares CFIs with what is on screen, at any text size, and a
// PDF compares page numbers. Run with `node test/bookmarks.test.mjs`.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { findChromium, loadPlaywright, openPage, repo, serve, step } from './harness.mjs';
import { makePdf } from './make-pdf.mjs';

const { strToU8, zipSync } = createRequire(join(repo, 'apps/server/package.json'))('fflate');

const paragraph = (n) => `<p>Paragraph ${n}. ${'Some words to read. '.repeat(12)}</p>`;
const book = Buffer.from(
  zipSync(
    Object.fromEntries(
      Object.entries({
        mimetype: 'application/epub+zip',
        'META-INF/container.xml':
          '<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>',
        'book.opf':
          '<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">x</dc:identifier><dc:title>Marks</dc:title><dc:language>en</dc:language></metadata><manifest><item id="c" href="c.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="c"/></spine></package>',
        'c.xhtml': `<html xmlns="http://www.w3.org/1999/xhtml"><head><title>c</title></head><body>${Array.from({ length: 24 }, (_, n) => paragraph(n)).join('')}</body></html>`,
      }).map(([k, v]) => [k, strToU8(v)]),
    ),
  ),
);

const server = await serve({ files: { '/book.epub': book, '/book.pdf': makePdf({ pages: 8 }) } });
const browser = await loadPlaywright().chromium.launch({ executablePath: findChromium() });
const failures = [];

async function open(query) {
  const t = await openPage(browser, failures);
  await t.page.goto(`${server.base}/reader/reader.html?${new URLSearchParams(query)}`);
  await t.waitFor(async () => (await t.msgs('ready')).length, 'ready');
  await t.settle(600);
  const here = async () => (await t.msgs('bookmarks')).at(-1)?.here;
  const onPage = (ids, what) =>
    t.waitFor(async () => JSON.stringify(await here()) === JSON.stringify(ids), what, 5000);
  const cfi = async () => (await t.msgs('relocate')).at(-1).locator.cfi;
  return { ...t, here, onPage, cfi, close: () => t.page.context().close() };
}

try {
  step('an EPUB says which bookmarks are on the page');
  {
    const t = await open({ src: '/book.epub', flow: 'paginated' });
    assert.equal((await t.msgs('bookmarks')).length, 0, 'nothing is told to an app that gave none');
    const start = await t.cfi();
    for (let i = 0; i < 3; i++) await t.move({ type: 'goTo', fraction: 0.2 * (i + 1) });
    const later = await t.cfi();
    assert.notEqual(later, start);
    const bookmarks = [
      { id: 'start', cfi: start },
      { id: 'later', cfi: later },
      { id: 'no place' },
      { id: 'not a place', cfi: 'epubcfi(nonsense' },
    ];
    await t.send({ type: 'setBookmarks', bookmarks });
    await t.onPage(['later'], 'the one on this page');
    await t.move({ type: 'goTo', cfi: start });
    await t.onPage(['start'], 'the one gone back to');

    step('at another text size a bookmark is on one page, wherever on it');
    await t.send({ type: 'setFontSize', size: 26 });
    await t.settle();
    await t.move({ type: 'goTo', fraction: 0 });
    const pages = [];
    for (let i = 0; i < 60 && (await t.msgs('relocate')).at(-1).fraction < 0.9; i++) {
      pages.push({ cfi: await t.cfi(), here: await t.here() });
      const before = await t.cfi();
      await t.page.mouse.click(370, 420);
      await t.waitFor(async () => (await t.cfi()) !== before, 'the next page', 5000);
      await t.settle(300);
    }
    for (const id of ['start', 'later']) {
      const on = pages.filter((p) => p.here.includes(id));
      assert.equal(on.length, 1, `${id} is on one of ${pages.length} pages`);
    }
    assert.ok(
      pages.some((p) => p.here.includes('later') && p.cfi !== later),
      'not only where the page starts with it',
    );
    await t.close();
  }

  step('a PDF goes by the page number');
  {
    const t = await open({ src: '/book.pdf', format: 'pdf' });
    await t.send({
      type: 'setBookmarks',
      bookmarks: [
        { id: 'a', href: '#page=3' },
        { id: 'b', href: '#page=3&y=0.5' },
        { id: 'c', href: '#page=5' },
      ],
    });
    await t.onPage([], 'none on the first page');
    await t.move({ type: 'goToPage', page: 3 });
    await t.onPage(['a', 'b'], 'both on page 3');
    await t.move({ type: 'goToPage', page: 5 });
    await t.onPage(['c'], 'the one on page 5');
    await t.send({ type: 'setBookmarks', bookmarks: [] });
    await t.onPage([], 'none once it is deleted');
    await t.close();
  }
  assert.deepEqual(failures, [], 'no page errors');
} finally {
  await browser.close();
  server.close();
}
