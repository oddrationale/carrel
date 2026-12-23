// The page changing size while a chapter is still loading, as when the read-along bar takes the footer's
// place in a book that was just opened. Run with `node test/loading.test.mjs`.
//
// The frame then holds a document without a body yet, and laying that out used to throw "Cannot
// destructure property 'style' of 'el' as it is null". It took a busy machine to see it; here the
// chapters have a head of a few megabytes, so that they are always parsed in several goes.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { findChromium, loadPlaywright, openPage, repo, serve, step } from './harness.mjs';

const { strToU8, zipSync } = createRequire(join(repo, 'apps/server/package.json'))('fflate');

const CHAPTERS = 5;
const all = Array.from({ length: CHAPTERS }, (_, i) => i);
const slowHead = `<style>${'/* a long style sheet */\n'.repeat(160_000)}</style>`;
const book = Buffer.from(
  zipSync(
    Object.fromEntries(
      Object.entries({
        mimetype: 'application/epub+zip',
        'META-INF/container.xml':
          '<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>',
        'book.opf': `<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id">
<metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">x</dc:identifier><dc:title>Slow</dc:title><dc:language>en</dc:language></metadata>
<manifest>${all.map((i) => `<item id="c${i}" href="c${i}.xhtml" media-type="application/xhtml+xml"/>`).join('')}</manifest>
<spine>${all.map((i) => `<itemref idref="c${i}"/>`).join('')}</spine></package>`,
        ...Object.fromEntries(
          all.map((i) => [
            `c${i}.xhtml`,
            `<html xmlns="http://www.w3.org/1999/xhtml"><head><title>c</title>${slowHead}</head><body>${`<p>Chapter ${i}. ${'Some words to read. '.repeat(40)}</p>`.repeat(30)}</body></html>`,
          ]),
        ),
      }).map(([k, v]) => [k, strToU8(v)]),
    ),
  ),
);

const server = await serve({ files: { '/slow.epub': book } });
const browser = await loadPlaywright().chromium.launch({ executablePath: findChromium() });
try {
  for (const flow of ['scrolled', 'paginated']) {
    step(`${flow}: the width changes while chapters load`);
    const failures = [];
    const { page, msgs, waitFor, settle } = await openPage(browser, failures);
    await page.goto(`${server.base}/reader/reader.html?src=/slow.epub&flow=${flow}`);
    await waitFor(async () => (await msgs('ready')).length, 'ready');
    await settle(200);

    const seen = await page.evaluate(async (count) => {
      const { renderer } = document.querySelector('foliate-view');
      const width = renderer.getAttribute('max-inline-size');
      let withoutBody = 0;
      const wrong = [];
      renderer.addEventListener('relocate', () => {
        const { doc, index } = renderer.getContents()[0];
        if (!doc?.body?.textContent.startsWith(`Chapter ${index}.`)) wrong.push(index);
      });
      for (let index = 1; index < count; index++) {
        let loading = true;
        const done = renderer.goTo({ index, anchor: 0 }).finally(() => (loading = false));
        for (let n = 0; loading; n++) {
          if (!renderer.getContents()[0]?.doc?.body) withoutBody++;
          renderer.setAttribute('max-inline-size', n % 2 ? '300px' : '310px');
          await new Promise((r) => setTimeout(r, 0));
        }
        await done;
      }
      renderer.setAttribute('max-inline-size', width);
      return { withoutBody, wrong };
    }, CHAPTERS);

    assert.ok(seen.withoutBody > 0, 'the chapters loaded too fast to test anything');
    assert.deepEqual(failures, [], 'no page errors');
    assert.deepEqual(seen.wrong, [], 'no place reported from a chapter that is still loading');

    // And it is laid out with the size it has now.
    await settle(200);
    const last = await page.evaluate(() => {
      const { doc, index } = document.querySelector('foliate-view').renderer.getContents()[0];
      return { index, height: doc.body.getBoundingClientRect().height };
    });
    assert.equal(last.index, CHAPTERS - 1);
    assert.ok(last.height > 300, `the last chapter shows (${last.height}px high)`);
    console.log(`  ${seen.withoutBody} changes hit a chapter without a body`);
    await page.context().close();
  }
} finally {
  await browser.close();
  server.close();
}
console.log('loading: all checks passed');
