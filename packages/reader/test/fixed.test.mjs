// Books with a fixed layout (picture books, comics), in headless Chromium. Run with
//
//   pnpm --filter @carrel/reader build && node packages/reader/test/fixed.test.mjs
//
// The books are made here. Checks: one page at a time on a phone, fitted to the screen, turned by taps, keys,
// swipes and the wheel; progress, and coming back to the same page; two pages side by side on a wide screen
// when the book allows it; right-to-left books; search hits, selections and read-along on a page; the pages'
// own colours in every theme; odd page sizes. Screenshots: data/reader-shots/fx-*.png.
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { findChromium, loadPlaywright, openPage, repo, serve, shotsDir, step } from './harness.mjs';

const { strToU8, zipSync } = createRequire(join(repo, 'apps/server/package.json'))('fflate');

const PHONE = { width: 390, height: 844 };
const WIDE = { width: 1500, height: 900 };
const VIEWPORT = '<meta name="viewport" content="width=600, height=800"/>';

/**
 * A book of `count` pages of 600 by 800. `sides[i]` is a page's place in a spread, `pages[i]` replaces its
 * head, makes it a bare SVG or leaves its file out.
 */
function makeBook({ count = 8, spread, dir, sides = {}, pages = {} } = {}) {
  const name = (i) => (pages[i]?.svg ? `p${i}.svg` : `p${i}.xhtml`);
  const all = Array.from({ length: count }, (_, i) => i);
  const files = {
    mimetype: 'application/epub+zip',
    'META-INF/container.xml':
      '<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>',
    'book.opf': `<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id">
<metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">x</dc:identifier><dc:title>Shapes</dc:title><dc:language>en</dc:language>
<meta property="rendition:layout">pre-paginated</meta>${spread ? `<meta property="rendition:spread">${spread}</meta>` : ''}</metadata>
<manifest><item id="nav" href="nav.xhtml" properties="nav" media-type="application/xhtml+xml"/><item id="css" href="page.css" media-type="text/css"/>
${all.map((i) => `<item id="p${i}" href="${name(i)}" media-type="${pages[i]?.svg ? 'image/svg+xml' : 'application/xhtml+xml'}"/>`).join('')}</manifest>
<spine${dir ? ` page-progression-direction="${dir}"` : ''}>${all
      .map(
        (i) =>
          `<itemref idref="p${i}"${sides[i] ? ` properties="${sides[i] === 'center' ? 'rendition:' : ''}page-spread-${sides[i]}"` : ''}/>`,
      )
      .join('')}</spine></package>`,
    'nav.xhtml': `<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>c</title></head><body><nav epub:type="toc"><ol>
<li><a href="${name(0)}">Circles</a></li><li><a href="${name(Math.floor(count / 2))}">Squares</a></li></ol></nav></body></html>`,
    // No background: a page counts on white paper.
    'page.css':
      'body { margin: 0; width: 600px; height: 800px } p { margin: 300px 60px 0; font: 40px/50px serif; border-left: 7px solid #c33 }',
  };
  for (const i of all.filter((i) => !pages[i]?.missing))
    files[name(i)] = pages[i]?.svg
      ? `<svg xmlns="http://www.w3.org/2000/svg" ${pages[i].svg}><rect width="600" height="800" fill="#cde"/></svg>`
      : `<html xmlns="http://www.w3.org/1999/xhtml"><head><title>c</title>${pages[i]?.head ?? VIEWPORT}<link rel="stylesheet" href="page.css"/></head><body><p>This is page number ${i} of shapes.</p></body></html>`;
  return Buffer.from(
    zipSync(Object.fromEntries(Object.entries(files).map(([k, v]) => [k, strToU8(v)]))),
  );
}

const BOOKS = {
  '/plain.epub': makeBook({ spread: 'landscape' }),
  '/rtl.epub': makeBook({ spread: 'landscape', dir: 'rtl' }),
  '/single.epub': makeBook({ spread: 'none' }),
  '/both.epub': makeBook({ spread: 'both' }),
  '/slides.epub': makeBook({
    pages: Object.fromEntries(
      Array.from({ length: 8 }, (_, i) => [
        i,
        { head: '<meta name="viewport" content="width=800,height=450"/>' },
      ]),
    ),
  }),
  '/centred.epub': makeBook({ sides: { 0: 'center', 1: 'center', 2: 'left', 3: 'right' } }),
  '/long.epub': makeBook({ count: 60, spread: 'landscape' }),
  '/gap.epub': makeBook({ spread: 'none', pages: { 2: { missing: true } } }),
  '/odd.epub': makeBook({
    pages: {
      0: { head: '' },
      1: { head: '<meta name="viewport" content="width=device-width, initial-scale=1"/>' },
      2: { svg: 'viewBox="0,0,600,800"' },
      3: { svg: 'width="600" height="800"' },
    },
  }),
};

/** The pages on screen, from left to right, with their boxes in the window. */
function pagesNow() {
  const r = document.querySelector('foliate-view')?.renderer;
  return (r?.getContents() ?? [])
    .map(({ doc, index }) => {
      const b = doc.defaultView.frameElement.getBoundingClientRect();
      const p = doc.querySelector('p');
      return {
        index,
        left: Math.round(b.left),
        right: Math.round(b.right),
        top: Math.round(b.top),
        bottom: Math.round(b.bottom),
        styled: !p || doc.defaultView.getComputedStyle(p).borderLeftWidth === '7px',
      };
    })
    .filter((p) => p.right > p.left)
    .sort((a, b) => a.left - b.left);
}

async function main() {
  mkdirSync(shotsDir, { recursive: true });
  const server = await serve({ files: BOOKS });
  const { chromium } = loadPlaywright();
  const browser = await chromium.launch({ executablePath: findChromium(), headless: true });
  const failures = [];

  /** Opens a book on a page of its own and gives `test` the helpers. */
  const withBook = async (file, size, params, test) => {
    const opened = await openPage(browser, failures);
    const { page, msgs, waitFor, settle } = opened;
    await page.setViewportSize(size);
    // Counts the files of the book that are held in memory.
    await page.addInitScript(() => {
      const live = (window.liveUrls = new Set());
      const create = URL.createObjectURL.bind(URL);
      const revoke = URL.revokeObjectURL.bind(URL);
      URL.createObjectURL = (b) => {
        const url = create(b);
        live.add(url);
        return url;
      };
      URL.revokeObjectURL = (url) => {
        live.delete(url);
        revoke(url);
      };
    });
    const query = new URLSearchParams({ src: file, edition: 'e1', theme: 'light', ...params });
    await page.goto(`${server.base}/reader/reader.html?${query}`);
    await waitFor(async () => (await msgs('ready')).length, `${file} to open`);
    const pages = () => page.evaluate(pagesNow);
    const last = async () => (await msgs('relocate')).at(-1);
    /** Waits until exactly these pages are on screen, whole and styled, and the reader has said so. */
    const on = async (indexes, what) => {
      let seen;
      try {
        await waitFor(
          async () => {
            seen = await pages();
            const at = (await last())?.sectionIndex;
            return (
              JSON.stringify(seen.map((p) => p.index)) === JSON.stringify(indexes) &&
              indexes.includes(at)
            );
          },
          what,
          10_000,
        );
      } catch (e) {
        throw new Error(`${file}: ${e.message}, on screen: ${JSON.stringify(seen)}`);
      }
      const { width, height } = page.viewportSize();
      for (const p of seen) {
        assert.ok(p.styled, `page ${p.index} has its stylesheet`);
        assert.ok(
          p.left >= -1 && p.top >= -1 && p.right <= width + 1 && p.bottom <= height + 1,
          `page ${p.index} is whole ${JSON.stringify(p)}`,
        );
      }
      return seen;
    };
    const tap = (x) => page.touchscreen.tap(x * page.viewportSize().width, 420);
    await test({ ...opened, pages, last, on, tap });
    await settle(0);
    assert.deepEqual(await msgs('error'), [], `${file}: bridge errors`);
    await page.context().close();
  };

  const tests = {
    async 'a phone: one page at a time'() {
      let place;
      await withBook('/plain.epub', PHONE, {}, async (t) => {
        const { page, msgs, waitFor, settle, send, on, last, tap } = t;
        step('opens at the cover, fitted to the screen');
        assert.equal((await msgs('ready'))[0].layout, 'fixed');
        const [cover] = await on([0], 'the cover');
        assert.ok(Math.abs(cover.right - cover.left - 390) <= 1, 'as wide as the screen');
        assert.ok(Math.abs(cover.top - (844 - cover.bottom)) <= 1, 'in the middle');
        await page.screenshot({ path: join(shotsDir, 'fx-01-phone.png') });

        step('taps, keys, a swipe and the wheel turn one page each');
        await tap(0.95);
        await on([1], 'page 1 after a tap on the right');
        await tap(0.05);
        await on([0], 'the cover after a tap on the left');
        await tap(0.95);
        await tap(0.95);
        await on([2], 'page 2 after two quick taps');
        await page.keyboard.press('ArrowRight');
        await on([3], 'page 3 after an arrow key');
        await page.keyboard.press(' ');
        await on([4], 'page 4 after a space');
        await page.keyboard.press('ArrowLeft');
        await on([3], 'page 3 after the other arrow key');
        const cdp = await page.context().newCDPSession(page);
        const swipe = async (from, to, y) => {
          const touch = (type, x) =>
            cdp.send('Input.dispatchTouchEvent', {
              type,
              touchPoints: type === 'touchEnd' ? [] : [{ x, y }],
            });
          await touch('touchStart', from);
          for (let k = 1; k <= 6; k++) await touch('touchMove', from + ((to - from) * k) / 6);
          await touch('touchEnd');
        };
        await swipe(80, 320, 400);
        await on([2], 'page 2 after a swipe on the page');
        await swipe(320, 80, 400);
        await on([3], 'page 3 after a swipe the other way');
        await swipe(320, 80, 40);
        await on([4], 'page 4 after a swipe beside the page');
        await swipe(80, 320, 40);
        await on([3], 'page 3 after one back');
        await settle(300);
        await page.mouse.move(195, 420);
        for (let k = 0; k < 5; k++) await page.mouse.wheel(0, 40);
        await on([4], 'page 4 after a flick of the wheel');
        await settle(500);
        await on([4], 'still page 4');

        step('a tap in the middle is a tap, where the finger was');
        const taps = (await msgs('tap')).length;
        await page.touchscreen.tap(195, 520);
        await waitFor(async () => (await msgs('tap')).length === taps + 1, 'a tap');
        const at = (await msgs('tap')).at(-1);
        assert.ok(Math.abs(at.x - 0.5) < 0.01 && Math.abs(at.y - 520 / 844) < 0.01);
        await on([4], 'the same page');

        step('progress by pages, and the chapter');
        place = await last();
        assert.equal(place.fraction, 5 / 8);
        assert.equal(place.chapterLabel, 'Squares');
        assert.equal(place.locator.href, 'p4.xhtml');
        assert.equal(place.minutesLeftInChapter, null, 'not left out: older apps would say NaN');
        await send({ type: 'goTo', fraction: 1 });
        await on([7], 'the last page');
        assert.equal((await last()).fraction, 1);
        await tap(0.95);
        await settle(300);
        await on([7], 'nothing after the last page');
        for (const p of [0, 3, 4, 6]) {
          await send({ type: 'goTo', fraction: (p + 1) / 8 });
          await on([p], `the page a fraction stands for (${p})`);
        }
      });

      step('comes back to the same page');
      const { editionId: _, ...locator } = place.locator;
      for (const start of [
        locator,
        { href: locator.href },
        { fraction: locator.fraction },
        { ...locator, cfi: 'epubcfi(/6/400)' },
      ])
        await withBook('/plain.epub', PHONE, { start: JSON.stringify(start) }, async (t) => {
          await t.on([4], `the saved page, from ${JSON.stringify(start)}`);
          assert.deepEqual((await t.last()).locator, place.locator);
        });

      step('one page on a phone, even when the book always wants two');
      await withBook('/both.epub', PHONE, {}, async ({ send, on }) => {
        await send({ type: 'goTo', href: 'p3.xhtml' });
        await on([3], 'page 3 alone');
      });
    },

    async 'a wide screen: spreads'() {
      await withBook('/plain.epub', WIDE, {}, async (t) => {
        const { page, send, on, last, tap } = t;
        step('the cover alone, then two pages side by side');
        await on([0], 'the cover');
        await page.keyboard.press('ArrowRight');
        const [a, b] = await on([1, 2], 'the first spread');
        assert.ok(Math.abs(a.right - b.left) <= 1, 'the pages touch');
        assert.equal((await last()).fraction, 3 / 8, 'read up to the second page');
        assert.equal((await last()).locator.href, 'p1.xhtml', 'the place is the first page');
        await page.screenshot({ path: join(shotsDir, 'fx-02-spread.png') });
        await tap(0.95);
        await on([3, 4], 'the next spread');
        await tap(0.05);
        await on([1, 2], 'back');
        assert.equal((await last()).locator.href, 'p1.xhtml', 'still the first page of the two');

        step('turning the screen keeps the page');
        await page.setViewportSize(PHONE);
        await on([1], 'the first of the two');
        await page.setViewportSize(WIDE);
        await on([1, 2], 'both again');
        await send({ type: 'goTo', href: 'p2.xhtml' });
        await t.waitFor(
          async () => (await last()).locator.href === 'p2.xhtml',
          'page 2 as the place',
        );
        await page.setViewportSize(PHONE);
        await on([2], 'the one asked for');
        await page.setViewportSize({ width: 390, height: 780 });
        await t.settle(200);
        await on([2], 'also when the screen changes a little');
      });

      step('one page where the book says so, or where its pages are wide');
      for (const file of ['/single.epub', '/slides.epub'])
        await withBook(file, WIDE, {}, async ({ page, on }) => {
          await page.keyboard.press('ArrowRight');
          await on([1], 'page 1 alone');
        });

      step('centred pages stand alone, and none is left out');
      await withBook('/centred.epub', WIDE, {}, async ({ page, on }) => {
        for (const p of [[0], [1], [2, 3], [4, 5]]) {
          await on(p, `pages ${p.join(', ')}`);
          await page.keyboard.press('ArrowRight');
        }
      });
    },

    async 'many pages'() {
      step('a page whose file is missing is still a place in the book');
      await withBook('/gap.epub', PHONE, {}, async ({ page, on, last, waitFor }) => {
        await page.keyboard.press('ArrowRight');
        await on([1], 'page 1');
        await page.keyboard.press('ArrowRight');
        await waitFor(async () => (await last()).sectionIndex === 2, 'the missing page');
        assert.equal((await last()).fraction, 3 / 8);
        await page.keyboard.press('ArrowRight');
        await on([3], 'the page after it');
      });
      await withBook('/long.epub', PHONE, {}, async ({ page, send, on, settle }) => {
        step('turning quickly while the screen changes keeps up');
        for (let k = 0; k < 40; k++) {
          await page.keyboard.press(k % 5 === 4 ? 'ArrowLeft' : 'ArrowRight');
          if (k % 7 === 0) await page.setViewportSize(k % 2 ? WIDE : PHONE);
          if (k % 3 === 0) await settle(40);
        }
        for (const [href, there] of [
          ['p50.xhtml', [50]],
          ['p20.xhtml', [20]],
          ['p31.xhtml', [31]],
        ]) {
          await page.setViewportSize(PHONE);
          await send({ type: 'goTo', href: 'p9.xhtml' });
          await send({ type: 'goTo', href });
          await on(there, href);
        }

        step('a turn that is still waiting isn’t made after a jump');
        await page.evaluate(() => {
          const { reader } = window.carrel;
          void reader.turn('right');
          void reader.turn('left'); // waits for the first
          window.jumped = reader.goTo('p40.xhtml');
        });
        await page.evaluate(() => window.jumped);
        await settle(500);
        await on([40], 'the page of the jump');

        step('and holds on to a few pages only');
        const held = await page.evaluate(() => window.liveUrls.size);
        assert.ok(held <= 8, `${held} files held: five pages, their stylesheet and little else`);
        assert.equal(
          (await page.evaluate(() => {
            window.carrel.reader.destroy();
            return new Promise((r) => setTimeout(() => r(window.liveUrls.size), 200));
          })) <= 2,
          true,
          'and lets go of them when the book is closed',
        );
      });
    },

    async 'right to left'() {
      step('right to left: the next page is on the left');
      await withBook('/rtl.epub', PHONE, {}, async ({ page, on, tap }) => {
        await tap(0.05);
        await on([1], 'page 1 after a tap on the left');
        await page.keyboard.press('ArrowLeft');
        await on([2], 'page 2 after the left arrow');
        await page.keyboard.press('ArrowRight');
        await on([1], 'page 1 after the right arrow');
        await tap(0.95);
        await on([0], 'the cover after a tap on the right');
      });
      await withBook('/rtl.epub', WIDE, {}, async ({ page, on, last }) => {
        await page.keyboard.press('ArrowLeft');
        await on([2, 1], 'a spread that starts on the right');
        assert.equal((await last()).locator.href, 'p1.xhtml');
        await page.keyboard.press('ArrowLeft');
        await on([4, 3], 'the next one');
        await page.keyboard.press('ArrowRight');
        await on([2, 1], 'and back');
        assert.equal((await last()).locator.href, 'p1.xhtml');
        await page.screenshot({ path: join(shotsDir, 'fx-03-right-to-left.png') });
      });
    },

    async 'what else happens on a page'() {
      await withBook('/plain.epub', WIDE, { theme: 'dark' }, async (t) => {
        const { page, msgs, waitFor, send, on, settle } = t;
        const colours = () =>
          page.evaluate(() => {
            const { doc } = document.querySelector('foliate-view').renderer.getContents()[0];
            return {
              around: getComputedStyle(document.querySelector('.carrel-reader')).backgroundColor,
              paper: getComputedStyle(doc.defaultView.frameElement).backgroundColor,
              ink: doc.defaultView.getComputedStyle(doc.querySelector('p')).color,
            };
          });
        step('the theme colours what is around the pages, not the pages');
        const page0 = { paper: 'rgb(255, 255, 255)', ink: 'rgb(0, 0, 0)' };
        assert.deepEqual(await colours(), { around: 'rgb(17, 17, 19)', ...page0 });
        await page.screenshot({ path: join(shotsDir, 'fx-04-dark.png') });
        await send({ type: 'setTheme', theme: 'sepia' });
        assert.deepEqual(await colours(), { around: 'rgb(244, 236, 216)', ...page0 });

        step('settings for text do nothing');
        await send({ type: 'setFontSize', size: 28 });
        await send({ type: 'setFlow', flow: 'paginated' });
        await send({ type: 'setFlow', flow: 'scrolled' });
        await settle(200);
        await on([0], 'the cover');

        step('a search hit is marked on its page, on either side');
        await send({ type: 'search', query: 'page number 4' });
        const [found] = await waitFor(async () => {
          const r = (await msgs('searchResults')).filter((m) => m.done);
          return r.length ? r : null;
        }, 'search results');
        assert.equal(found.total, 1);
        await send({ type: 'goTo', cfi: found.hits[0].cfi, highlight: true });
        await on([3, 4], 'the page with the hit');
        /** Which pages have a mark, and whether it lies on the page's text. */
        const marks = () =>
          page.evaluate(() =>
            document
              .querySelector('foliate-view')
              .renderer.getContents()
              .flatMap(({ doc, index, overlayer }) => {
                if (!overlayer.element.childElementCount) return [];
                const m = overlayer.element.getBoundingClientRect();
                const frame = doc.defaultView.frameElement.getBoundingClientRect();
                const drawn = overlayer.element.firstElementChild.getBoundingClientRect();
                const scale = frame.width / 600;
                const p = doc.querySelector('p').getBoundingClientRect();
                const y = (drawn.top + drawn.bottom) / 2 - frame.top;
                const onText = y > p.top * scale && y < p.bottom * scale;
                return [{ index, onText, fits: Math.abs(m.width - frame.width) < 1 }];
              }),
          );
        const marked = await waitFor(async () => {
          const m = await marks();
          return m.length ? m : null;
        }, 'the mark');
        assert.deepEqual(marked, [{ index: 4, onText: true, fits: true }]);
        await page.screenshot({ path: join(shotsDir, 'fx-05-hit.png') });
        await send({ type: 'clearSearch' });
        assert.deepEqual(await marks(), []);
        await send({ type: 'goToFirstMatch', href: 'p6.xhtml', phrase: 'number 6' });
        await on([5, 6], 'a hit from the server');
        assert.equal(
          (await waitFor(async () => (await msgs('matchResult'))[0], 'a match')).found,
          true,
        );
        await send({ type: 'clearSearch' });

        step('text on either page can be selected');
        await page.evaluate(() => {
          const r = document.querySelector('foliate-view').renderer;
          const { doc } = r.getContents().find((c) => c.index === 6);
          doc.getSelection().selectAllChildren(doc.querySelector('p'));
        });
        const sel = await waitFor(async () => (await msgs('selection')).at(-1), 'the selection');
        assert.equal(sel.text, 'This is page number 6 of shapes.');
        assert.equal(sel.href, 'p6.xhtml');
        await send({ type: 'clearSelection' });
        await waitFor(async () => (await msgs('selection')).at(-1).text === null, 'no selection');

        step('read-along goes to the page and marks the text');
        await settle(4100); // it leaves the reader alone for 4 seconds after they moved
        const spans = [1, 2, 7].map((n, i) => ({
          href: `p${n}.xhtml`,
          para: 0,
          startMs: i * 1000,
          endMs: i * 1000 + 1000,
        }));
        await send({ type: 'setSpans', spans, granularity: 'paragraph' });
        for (const [i, there] of [[1, 2], [1, 2], [7]].entries()) {
          await send({ type: 'highlight', spanIndex: i });
          await on(there, `the page of span ${i}`);
          const [m] = await waitFor(async () => {
            const all = await marks();
            return all[0]?.index === [1, 2, 7][i] ? all : null;
          }, `the mark of span ${i}`);
          assert.ok(m.onText);
          await send({ type: 'spokenAt', ms: i * 1000 + 900 });
        }
        await send({ type: 'spanOnScreen', spanIndex: 2, id: 1 });
        assert.equal((await msgs('spanOnScreen')).at(-1).onScreen, true);
        const [p7] = await t.pages();
        await page.mouse.click(
          (p7.left + p7.right) / 2,
          p7.top + (325 * (p7.bottom - p7.top)) / 800,
        );
        const seek = await waitFor(async () => (await msgs('readAlongSeek')).at(-1), 'a seek');
        assert.equal(seek.spanIndex, 2);
        await send({ type: 'clearReadAlong' });
        assert.deepEqual(await marks(), []);
      });

      step('pages that don’t say how big they are, or say it oddly');
      await withBook('/odd.epub', PHONE, {}, async ({ page, on }) => {
        for (let p = 0; p < 5; p++) {
          const [box] = await on([p], `page ${p}`);
          assert.ok(box.right - box.left > 300, `page ${p} has a size`);
          await page.keyboard.press('ArrowRight');
        }
      });
    },
  };

  // At the same time: each has a page of its own.
  try {
    const results = await Promise.allSettled(Object.values(tests).map((t) => t()));
    for (const [i, r] of results.entries())
      if (r.status === 'rejected')
        failures.push(`${Object.keys(tests)[i]}: ${r.reason?.stack ?? r.reason}`);
  } finally {
    await browser.close();
    server.close();
  }
  if (failures.length) throw new Error(failures.join('\n'));
  console.log(`ok — screenshots in ${shotsDir}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
