// "Continue from the audiobook": the server's answer, opened in the reader, in a book whose files are very
// uneven. The server counts a book by its text, the reader by the size of its files, so a fraction alone
// means another place to each. Run with `node test/jump.test.mjs`.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findChromium, loadPlaywright, openPage, repo, serve, step } from './harness.mjs';

await import('vite-plus/register');
const { parseEpub } = await import(join(repo, 'apps/server/src/worker/epub.ts'));
const { computeJump, paragraphAt, textBefore } = await import(
  join(repo, 'apps/server/src/lib/progress.ts')
);
const { strToU8, zipSync } = createRequire(join(repo, 'apps/server/package.json'))('fflate');

const all = [0, 1, 2, 3];
/** The markup around the same amount of text: chapter 0 has twenty times as much of it as text. */
const markup = [8000, 0, 0, 2000];
/** Chapter 3 has a picture as tall as the screen before its fifth paragraph. */
const picture = `<figure> <img alt="" style="display:block;margin:auto" width="200" height="800" src="data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="400" height="800"/>')}"/> </figure>`;
const chapter = (i) =>
  `<html xmlns="http://www.w3.org/1999/xhtml"><head><title>c</title></head><body><h1>Chapter ${i}</h1>${Array.from(
    { length: 40 },
    (_, n) =>
      `${i === 3 && n === 5 ? picture : ''}<p title="${'x'.repeat(markup[i])}">Chapter ${i}, paragraph ${n}. ${'Some words to read. '.repeat(20)}</p>`,
  ).join('')}</body></html>`;
const epub = Buffer.from(
  zipSync(
    Object.fromEntries(
      Object.entries({
        mimetype: 'application/epub+zip',
        'META-INF/container.xml':
          '<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>',
        'book.opf': `<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id">
<metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">x</dc:identifier><dc:title>Uneven</dc:title><dc:language>en</dc:language></metadata>
<manifest>${all.map((i) => `<item id="c${i}" href="c${i}.xhtml" media-type="application/xhtml+xml"/>`).join('')}</manifest>
<spine>${all.map((i) => `<itemref idref="c${i}"/>`).join('')}</spine></package>`,
        ...Object.fromEntries(all.map((i) => [`c${i}.xhtml`, chapter(i)])),
      }).map(([k, v]) => [k, strToU8(v)]),
    ),
  ),
);
const dir = mkdtempSync(join(tmpdir(), 'carrel-jump-'));
writeFileSync(join(dir, 'book.epub'), epub);
const { spine, segments } = parseEpub(join(dir, 'book.epub'));
rmSync(dir, { recursive: true });

const server = await serve({ files: { '/uneven.epub': epub } });
const browser = await loadPlaywright().chromium.launch({ executablePath: findChromium() });
const failures = [];

/** Opens the book at a place. Returns what the reader says of it, and the first paragraph on the screen. */
async function open(flow, start, words) {
  const { page, msgs, waitFor, settle } = await openPage(browser, failures);
  await page.goto(
    `${server.base}/reader/reader.html?src=/uneven.epub&flow=${flow}&${new URLSearchParams(words ? { href: start.href, q: words } : { start: JSON.stringify(start) })}`,
  );
  await waitFor(async () => (await msgs('ready')).length, 'ready');
  await settle(600);
  const first = await page.evaluate(() => {
    const { doc } = document.querySelector('foliate-view').renderer.getContents()[0];
    const frame = doc.defaultView.frameElement.getBoundingClientRect();
    return [...doc.querySelectorAll('p')]
      .find((p) => {
        const box = p.getClientRects()[0];
        const [x, y] = [frame.left + box.left, frame.top + box.top];
        return x >= 0 && x < innerWidth && y >= 0 && y < innerHeight;
      })
      ?.textContent.split('. ')[0];
  });
  const place = (await msgs('relocate')).at(-1);
  await page.context().close();
  return { place, first };
}

const HOUR = 3_600_000;
/** When a paragraph is read aloud, in an audiobook of an hour. (All paragraphs are about as long.) */
const timeOf = ([i, n]) => ((i + n / 40) / 4) * HOUR;
const lengths = (href) => segments.filter((s) => s.spineHref === href).map((s) => s.text.length);
/** What the server says of the two places. (It gets the same lengths from its database.) */
function answer({ locator, fraction }, audioMs) {
  const updatedAt = new Date();
  const listening = { editionId: 'a', locator: { editionId: 'a', audioMs }, updatedAt };
  return computeJump({
    reading: {
      editionId: 'e',
      locator,
      fraction,
      updatedAt,
      within: textBefore(lengths(locator.href), locator.para),
    },
    listening: { ...listening, fraction: audioMs / HOUR },
    ebook: { id: 'e', spine },
    audiobook: { id: 'a', durationMs: HOUR, chapters: [] },
  });
}

try {
  for (const flow of ['scrolled', 'paginated']) {
    for (const [read, heard] of [
      [
        [1, 2],
        [1, 30],
      ], // the same chapter
      [
        [0, 5],
        [2, 20],
      ], // a later one
    ]) {
      step(`${flow}: from ${read.join()} on to where they listened, ${heard.join()}`);
      // (The heading is a paragraph too. A page can start in the paragraph before.)
      const { place, first } = await open('scrolled', {
        href: `c${read[0]}.xhtml`,
        para: read[1] + 1,
      });
      assert.equal(first, `Chapter ${read[0]}, paragraph ${read[1]}`);
      assert.equal(place.locator.para, read[1] + 1, 'the reader counts as the server does');
      // (A little into the paragraph.)
      const jump = answer(place, timeOf(heard) + HOUR / 320);
      assert.equal(jump?.to, 'ebook');
      const { href, within } = jump.at;
      const there = await open(flow, { href, para: paragraphAt(lengths(href), within) });
      assert.equal(there.first, `Chapter ${heard[0]}, paragraph ${heard[1]}`);
      assert.equal(there.place.moved, false, 'and opening there isn’t reading');
    }
  }

  step('to words below a tall picture');
  const below = await open('scrolled', { href: 'c3.xhtml' }, 'Chapter 3, paragraph 5.');
  assert.equal(below.first, 'Chapter 3, paragraph 5');
  assert.match(below.place.locator.cfi, /!\/4\/16/, 'the words are on top, not the picture');

  step('from the ebook on, to where that is in the audiobook');
  const { place } = await open('scrolled', { href: 'c2.xhtml', para: 26 });
  const jump = answer(place, timeOf([1, 10]));
  assert.equal(jump?.to, 'audiobook');
  assert.ok(Math.abs(jump.locator.audioMs - timeOf([2, 25])) < HOUR / 200, 'at that paragraph');

  assert.deepEqual(failures, [], 'no page errors');
} finally {
  await browser.close();
  server.close();
}
console.log('jump: all checks passed');
