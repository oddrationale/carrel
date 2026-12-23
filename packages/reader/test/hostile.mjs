// Books that try to do more than be read, and links to books that aren't the server's. Part of pages.test.mjs.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { openPage, repo, serve, step } from './harness.mjs';

const { strToU8, zipSync } = createRequire(join(repo, 'apps/server/package.json'))('fflate');

/** An EPUB with these chapters (head and body of each). */
function makeBook(chapters, { fixed = false } = {}) {
  const files = {
    mimetype: 'application/epub+zip',
    'META-INF/container.xml':
      '<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>',
    'book.opf': `<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id">
<metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">x</dc:identifier><dc:title>Hostile</dc:title><dc:language>en</dc:language>
${fixed ? '<meta property="rendition:layout">pre-paginated</meta>' : ''}</metadata>
<manifest>${chapters.map((_, i) => `<item id="c${i}" href="c${i}.xhtml" media-type="application/xhtml+xml"/>`).join('')}</manifest>
<spine>${chapters.map((_, i) => `<itemref idref="c${i}"/>`).join('')}</spine></package>`,
  };
  for (const [i, c] of chapters.entries())
    files[`c${i}.xhtml`] =
      `<html xmlns="http://www.w3.org/1999/xhtml"><head><title>c</title><meta name="viewport" content="width=600, height=800"/>${c.head ?? ''}</head><body>${c.body}</body></html>`;
  return Buffer.from(
    zipSync(Object.fromEntries(Object.entries(files).map(([k, v]) => [k, strToU8(v)]))),
  );
}

const PLAIN = '<p>Just a chapter.</p>';

/** Where the book's frame is now, and what it shows. */
const frameNow = (page) =>
  page.evaluate(() => {
    const c = document.querySelector('foliate-view')?.renderer?.getContents()[0];
    return { url: c?.doc?.location.href ?? '', text: c?.doc?.body?.textContent ?? '' };
  });

export async function checkHostileBooks(browser) {
  const elsewhere = await serve({
    files: { '/book.epub': makeBook([{ body: PLAIN }]), '/page.html': '<p>Sign in again</p>' },
    headers: { 'access-control-allow-origin': '*' },
  });
  const refresh = `<META HTTP-EQUIV="Refresh" content="0;url=${elsewhere.base}/page.html"/>`;
  const chapters = [
    { head: refresh.toLowerCase(), body: PLAIN },
    // Not valid XHTML, so it's read as HTML, where capitals count too.
    { body: `<p>Second.</p><div>${refresh}<br></div>` },
  ];
  const server = await serve({
    files: {
      '/own.epub': makeBook([{ body: PLAIN }]),
      '/refresh.epub': makeBook(chapters),
      '/refresh-fixed.epub': makeBook(chapters, { fixed: true }),
    },
  });
  const failures = [];
  const { page, msgs, waitFor, send, settle } = await openPage(browser, failures);
  const open = (src, extra = '') =>
    page.goto(`${server.base}/reader/reader.html?src=${encodeURIComponent(src)}${extra}`);
  const isReady = () => waitFor(async () => (await msgs('ready')).length, 'ready');
  try {
    step('only opens books from its own server');
    const { host } = new URL(server.base);
    for (const src of [
      `${elsewhere.base}/book.epub`,
      `${elsewhere.base.replace('http:', '')}/book.epub`,
      `\\\\${new URL(elsewhere.base).host}\\book.epub`,
      `blob:${server.base}/0b0b0b0b-0000-4000-8000-000000000000`,
      'data:application/epub+zip;base64,UEsFBgAAAAAAAAAAAAAAAAAAAAAAAA==',
      `http://reader:secret@${host}/own.epub`,
      `https://${host}/own.epub`,
      'http://',
    ]) {
      await open(src);
      const [error] = await waitFor(async () => {
        const e = await msgs('error');
        return e.length ? e : null;
      }, `a refusal of ${src}`);
      assert.equal(error.message, 'The book is on another server', src);
    }
    assert.deepEqual(elsewhere.requests, [], 'nothing was asked of the other server');

    // As the Android app sends it, and the shorter forms.
    for (const [src, extra] of [
      [`${server.base}/own.epub?t=abc%2B1`, ''],
      ['/own.epub', '&t=abc'],
      ['../own.epub', ''],
    ]) {
      await open(src, extra);
      await isReady();
    }

    for (const [name, flow] of [
      ['refresh', 'scrolled'],
      ['refresh', 'paginated'],
    ]) {
      step(`a page refresh in a book does nothing (${name}, ${flow})`);
      await open(`/${name}.epub`, `&flow=${flow}`);
      await isReady();
      for (const [i, text] of ['Just a chapter.', 'Second.'].entries()) {
        await send({ type: 'goTo', href: `c${i}.xhtml` });
        await settle();
        const f = await frameNow(page);
        assert.match(f.url, /^blob:/);
        assert.ok(f.text.includes(text), `${name} ${flow}: ${JSON.stringify(f)}`);
      }
    }
    // The fixed layout shows the documents the book hands it, so look at those.
    step('nor in a book with a fixed layout');
    await open('/refresh-fixed.epub');
    const documents = await waitFor(
      () =>
        page.evaluate(async () => {
          const { book } = document.querySelector('foliate-view') ?? {};
          if (book?.rendition?.layout !== 'pre-paginated') return null;
          const urls = await Promise.all(book.sections.map((s) => s.load()));
          return Promise.all(urls.map(async (u) => (await fetch(u)).text()));
        }),
      'the fixed-layout book',
    );
    assert.equal(documents.length, 2);
    assert.match(documents[0], /page\.html/, 'the element is still there');
    for (const d of documents) assert.doesNotMatch(d, /http-equiv/i);
    assert.deepEqual(elsewhere.requests, [], 'the other server saw nothing');
  } finally {
    await page.close();
    server.close();
    elsewhere.close();
  }
  assert.deepEqual(failures, []);
}
