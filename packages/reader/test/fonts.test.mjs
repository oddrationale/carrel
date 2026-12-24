// Text outside the Latin subset loads its own font in the standalone Android reader bundle.
// An open book still turns pages when the network goes away.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { findChromium, loadPlaywright, openPage, repo, serve } from './harness.mjs';

const { strToU8, zipSync } = createRequire(join(repo, 'apps/server/package.json'))('fflate');
const chapter = (heading, sentence) =>
  `<html xmlns="http://www.w3.org/1999/xhtml"><head><title>${heading}</title></head>
  <body><h1>${heading}</h1>${`<p>${sentence.repeat(16)}</p>`.repeat(12)}</body></html>`;
const book = Buffer.from(
  zipSync(
    Object.fromEntries(
      Object.entries({
        mimetype: 'application/epub+zip',
        'META-INF/container.xml':
          '<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>',
        'book.opf': `<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id">
          <metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">x</dc:identifier><dc:title>Two alphabets</dc:title><dc:language>en</dc:language></metadata>
          <manifest><item id="a" href="a.xhtml" media-type="application/xhtml+xml"/><item id="b" href="b.xhtml" media-type="application/xhtml+xml"/></manifest>
          <spine><itemref idref="a"/><itemref idref="b"/></spine></package>`,
        'a.xhtml': chapter('The shore', 'A quiet morning — <em>the sun rose.</em> '),
        'b.xhtml': chapter('Μια νέα ημέρα', 'Μια νέα ημέρα. <em>Ο ήλιος ανέτειλε.</em> '),
      }).map(([name, source]) => [name, strToU8(source)]),
    ),
  ),
);

const server = await serve({ files: { '/fonts.epub': book } });
const browser = await loadPlaywright().chromium.launch({ executablePath: findChromium() });
try {
  const errors = [];
  const { page, waitFor, msgs } = await openPage(browser, errors);
  await page.goto(`${server.base}/reader/reader.html?src=/fonts.epub&flow=paginated`);
  await waitFor(async () => (await msgs('ready')).length, 'reader ready');
  const section = (index) =>
    page.evaluate(async (index) => {
      const view = document.querySelector('foliate-view');
      if (index !== 0) await view.goTo(index);
      const { doc } = view.renderer.getContents()[0];
      await doc.fonts.ready;
      return [...doc.fonts]
        .filter((font) => font.status === 'loaded')
        .map((font) => font.style)
        .sort((a, b) => a.localeCompare(b));
    }, index);
  assert.deepEqual(await section(0), ['italic', 'normal']);
  assert.equal(server.requests.filter((url) => /Literata-Latin.*\.woff2$/.test(url)).length, 2);
  assert.ok(!server.requests.some((url) => /Literata-Extended/.test(url)));
  assert.ok((await section(1)).includes('italic'));
  assert.equal(server.requests.filter((url) => /Literata-Extended.*\.woff2$/.test(url)).length, 2);
  await page.context().setOffline(true);
  const turn = await page.evaluate(async () => {
    const view = document.querySelector('foliate-view');
    const before = view.lastLocation.fraction;
    await view.next();
    return {
      before,
      after: view.lastLocation.fraction,
      index: view.renderer.getContents()[0].index,
    };
  });
  assert.equal(turn.index, 1);
  assert.ok(turn.after > turn.before, `page advances after fonts load: ${JSON.stringify(turn)}`);
  assert.deepEqual(errors, []);
  await page.context().close();
} finally {
  await browser.close();
  server.close();
}
console.log('fonts: all checks passed');
