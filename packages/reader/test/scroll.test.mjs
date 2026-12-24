// The reader's first move in a chapter is noticed, however the chapter was opened, and opening alone
// reports only where it opened. Run with `node test/scroll.test.mjs`.
//
// A chapter opened at its top doesn't have to be scrolled there. The paginator used to wait for that
// scroll all the same, and took the reader's first one for it: leave then, and the start of the chapter
// was saved as the place.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { findChromium, loadPlaywright, openPage, repo, serve, step } from './harness.mjs';

const { strToU8, zipSync } = createRequire(join(repo, 'apps/server/package.json'))('fflate');

const CHAPTERS = 4;
const all = Array.from({ length: CHAPTERS }, (_, i) => i);
const paragraph = (i, n) =>
  `<p>Chapter ${i}, paragraph ${n}. ${'Some words to read. '.repeat(20)}</p>`;
const chapter = (i) =>
  `<html xmlns="http://www.w3.org/1999/xhtml"><head><title>c</title></head><body><h1>Chapter ${i}</h1>${
    i + 1 < CHAPTERS ? `<p><a id="on" href="c${i + 1}.xhtml">On to the next chapter</a></p>` : ''
  }${Array.from({ length: 30 }, (_, n) => paragraph(i, n)).join('')}</body></html>`;
const book = Buffer.from(
  zipSync(
    Object.fromEntries(
      Object.entries({
        mimetype: 'application/epub+zip',
        'META-INF/container.xml':
          '<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>',
        'book.opf': `<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id">
<metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">x</dc:identifier><dc:title>Scroll</dc:title><dc:language>en</dc:language></metadata>
<manifest>${all.map((i) => `<item id="c${i}" href="c${i}.xhtml" media-type="application/xhtml+xml"/>`).join('')}</manifest>
<spine>${all.map((i) => `<itemref idref="c${i}"/>`).join('')}</spine></package>`,
        ...Object.fromEntries(all.map((i) => [`c${i}.xhtml`, chapter(i)])),
      }).map(([k, v]) => [k, strToU8(v)]),
    ),
  ),
);

const server = await serve({ files: { '/scroll.epub': book } });
const browser = await loadPlaywright().chromium.launch({ executablePath: findChromium() });
const failures = [];

/** Opens the book and waits for it, and for anything opening might still report. */
async function open(flow, start) {
  const opened = await openPage(browser, failures);
  const { page, msgs, waitFor, settle } = opened;
  const from = start ? `&start=${encodeURIComponent(JSON.stringify(start))}` : '';
  await page.goto(`${server.base}/reader/reader.html?src=/scroll.epub&flow=${flow}${from}`);
  await waitFor(async () => (await msgs('ready')).length, 'ready');
  // (Longer than the paginator waits for a scroll to end.)
  await settle(600);
  const count = async () => (await msgs('relocate')).length;
  const last = async () => (await msgs('relocate')).at(-1);
  /**
   * The reader's own move, forwards or back: the wheel over scrolling text, a tap near the edge of a page.
   * Returns the place reported for it.
   */
  const read = async (dir, what, pages = flow === 'paginated') => {
    const before = await last();
    if (pages) await page.mouse.click(dir > 0 ? 370 : 20, 420);
    else {
      await page.mouse.move(195, 420);
      await page.mouse.wheel(0, dir * 300);
    }
    const after = await waitFor(
      async () => {
        const r = await last();
        return r.locator.cfi !== before.locator.cfi ? r : null;
      },
      `the new place after ${what}`,
      5000,
    );
    await settle(600);
    return after;
  };
  /** Runs `go`, and checks that all it reports is one place, at the start of chapter `index`. */
  const arrive = async (go, index, what) => {
    const n = await count();
    await go();
    await waitFor(async () => (await count()) > n, `arrival ${what}`);
    await settle(600);
    const places = (await msgs('relocate')).slice(n);
    assert.deepEqual(
      [...new Set(places.map((r) => `${r.sectionIndex} ${r.locator.cfi}`))],
      [`${index} ${places[0].locator.cfi}`],
      `${what} reports only the chapter it opens`,
    );
    return places[0];
  };
  return { ...opened, count, last, read, arrive };
}

/** Whether the start of a paragraph is on the screen. */
const onScreen = (page, words) =>
  page.evaluate((words) => {
    const c = document.querySelector('foliate-view').renderer.getContents()[0];
    const p = [...c.doc.querySelectorAll('p')].find((x) => x.textContent.startsWith(words));
    if (!p) return false;
    const frame = c.doc.defaultView.frameElement.getBoundingClientRect();
    const first = p.getClientRects()[0];
    const [x, y] = [frame.left + first.left, frame.top + first.top];
    return x >= 0 && x < innerWidth && y >= 0 && y < innerHeight;
  }, words);

try {
  for (const flow of ['scrolled', 'paginated']) {
    step(`${flow}: opens at a paragraph the server counted`);
    {
      // (The heading and the link come first. The fraction is another chapter's: only the paragraph counts.)
      const at = { href: 'c2.xhtml', para: 12, fraction: 0.01 };
      const { page, send, last, arrive } = await open(flow, at);
      assert.equal((await last()).sectionIndex, 2);
      assert.ok(await onScreen(page, 'Chapter 2, paragraph 10.'), 'at the paragraph');
      await arrive(() => send({ type: 'goTo', target: { href: 'c1.xhtml', para: 22 } }), 1, 'goTo');
      assert.ok(await onScreen(page, 'Chapter 1, paragraph 20.'), 'goes to one too');
      // One that isn't there: the top of its chapter.
      await arrive(
        () => send({ type: 'goTo', target: { href: 'c2.xhtml', para: 999 } }),
        2,
        'none',
      );
      assert.ok(await onScreen(page, 'On to the next chapter'), 'else at the top');
      await page.close();
    }

    step(`${flow}: the first move in a book just opened`);
    const { page, msgs, send, last, read, arrive } = await open(flow);
    const opening = await msgs('relocate');
    assert.equal(new Set(opening.map((r) => r.locator.cfi)).size, 1, 'opening reports one place');
    const top = await last();
    const first = await read(1, 'opening the book');
    assert.ok(first.fraction > top.fraction, 'and it is further on');

    step(`${flow}: the first move in a chapter from the contents list`);
    const listed = await arrive(() => send({ type: 'goTo', href: 'c1.xhtml' }), 1, 'the contents');
    const moved = await read(1, 'a chapter from the contents list');
    assert.equal(moved.sectionIndex, 1);
    assert.ok(moved.fraction > listed.fraction);
    // Back at the very start is a move like any other.
    const back = await read(-1, 'going back');
    assert.ok(back.fraction < moved.fraction, 'back at the start of the chapter');

    step(`${flow}: the first move in a chapter opened by a link`);
    await arrive(
      () =>
        page.evaluate(() => {
          const [{ doc }] = document.querySelector('foliate-view').renderer.getContents();
          doc.getElementById('on').click();
        }),
      2,
      'a link in the text',
    );
    assert.equal((await read(1, 'a chapter opened by a link')).sectionIndex, 2);

    // Above, the chapter before was scrolled down, which moved the view on the way. From its top, nothing moves.
    step(`${flow}: the same from the contents list, at the top of another chapter`);
    await read(-1, 'going back');
    await arrive(() => send({ type: 'goTo', href: 'c3.xhtml' }), 3, 'the contents, from the top');
    assert.equal((await read(1, 'a chapter from the top of another')).sectionIndex, 3);
    const saved = await last();
    await page.context().close();

    step(`${flow}: the first move after opening at a saved place`);
    for (const place of [saved, listed]) {
      const again = await open(flow, place.locator);
      const cfis = (await again.msgs('relocate')).map((r) => r.locator.cfi);
      assert.deepEqual([...new Set(cfis)], [place.locator.cfi], 'opening reports the saved place');
      await again.read(1, 'opening at a saved place');
      await again.page.context().close();
    }
  }

  step('from pages to scrolling: the first move');
  const { page, send, settle, read } = await open('paginated');
  await send({ type: 'setFlow', flow: 'scrolled' });
  await settle(600);
  await read(1, 'changing the layout', false);
  await page.context().close();

  assert.deepEqual(failures, [], 'no page errors');
} finally {
  await browser.close();
  server.close();
}
console.log('scroll: all checks passed');
