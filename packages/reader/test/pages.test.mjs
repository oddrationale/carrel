// Page-by-page layout, text selection and picking a read-along up where it stopped, in headless Chromium.
//
//   pnpm --filter @carrel/reader build && node packages/reader/test/pages.test.mjs
//
// Checks: opening with ?flow=paginated; taps at the edges, keys, swipes and the wheel turn exactly one
// page and a tap in the middle is a tap; every page holds whole lines inside its margins; pages run on
// into the next chapter and back to the end of the one before; switching to scrolling and back keeps the
// place; a selection is reported with a CFI that finds its sentence, and a tap that dismisses it does
// nothing else; spanOnScreen follows the page. Screenshots: data/reader-shots/pg-*.png.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import {
  booksDir,
  ensureStandardEbook,
  findChromium,
  loadPlaywright,
  openPage,
  readSegments,
  serve,
  shotsDir,
  step,
} from './harness.mjs';
import { checkCuriousBooks, checkHostileBooks } from './hostile.mjs';

const QUIET_MS = 4000;

/** The page on screen: which one, and the text lines on it (viewport coordinates). */
function pageInfo() {
  const r = document.querySelector('foliate-view').renderer;
  const c = r.getContents()[0];
  const frame = c.doc.defaultView.frameElement.getBoundingClientRect();
  const lines = [];
  const walker = c.doc.createTreeWalker(c.doc.body, NodeFilter.SHOW_TEXT);
  const range = c.doc.createRange();
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (!n.data.trim() || n.parentElement.closest('[data-carrel-ui]')) continue;
    range.selectNodeContents(n);
    for (const b of range.getClientRects()) {
      const x = frame.left + b.left;
      if (b.width > 1 && x > -1 && x < innerWidth)
        lines.push({
          left: x,
          right: x + b.width,
          top: frame.top + b.top,
          bottom: frame.top + b.bottom,
        });
    }
  }
  return { section: c.index, page: r.page, pages: r.pages - 2, scrolled: r.scrolled, lines };
}

async function main() {
  const file = await ensureStandardEbook(
    'lewis-carroll/alices-adventures-in-wonderland/john-tenniel',
  );
  const segments = await readSegments(join(booksDir, file));
  const server = await serve();
  const { chromium } = loadPlaywright();
  const browser = await chromium.launch({ executablePath: findChromium(), headless: true });
  const failures = [];
  try {
    const { page, msgs, waitFor, send, settle } = await openPage(browser, failures);
    const info = () => page.evaluate(pageInfo);
    const last = async () => (await msgs('relocate')).at(-1);
    const at = async (section, n, what) =>
      waitFor(async () => {
        const i = await info();
        return i.section === section && i.page === n ? i : null;
      }, what);
    const chapter = (n) =>
      segments.find((s) => s.spineHref.endsWith(`chapter-${n}.xhtml`)).spineHref;
    await page.goto(
      `${server.base}/reader/reader.html?src=${encodeURIComponent(`../books/${file}`)}&edition=e1&theme=light&flow=paginated`,
    );
    await waitFor(async () => (await msgs('ready')).length, 'ready');
    await send({ type: 'goTo', href: chapter(1) });
    await settle();

    step('opens in pages');
    let p = await info();
    const ch1 = p.section;
    assert.equal(p.scrolled, false);
    assert.equal(p.page, 1);
    assert.ok(p.pages > 3, `chapter 1 has ${p.pages} pages`);
    await page.screenshot({ path: join(shotsDir, 'pg-01-first.png') });

    step('edges turn, the middle is a tap');
    const taps = async () => (await msgs('tap')).length;
    const before = await taps();
    await page.mouse.click(370, 420);
    await at(ch1, 2, 'page 2 after a tap on the right');
    await settle(400);
    await page.mouse.click(20, 420);
    await at(ch1, 1, 'page 1 after a tap on the left');
    await settle(400);
    assert.equal(await taps(), before, 'page turns are not taps');
    await page.mouse.click(195, 420);
    await waitFor(async () => (await taps()) === before + 1, 'tap in the middle');
    assert.equal((await info()).page, 1);

    step('two quick taps turn two pages');
    await page.mouse.click(370, 420);
    await page.mouse.click(370, 420);
    await at(ch1, 3, 'page 3');
    await settle(500);
    assert.equal((await info()).page, 3);

    step('whole lines inside the margins, on every page');
    for (let n = 3; n <= p.pages; n++) {
      const i = await at(ch1, n, `page ${n}`);
      assert.ok(i.lines.length, `page ${n} has text`);
      for (const l of i.lines)
        assert.ok(
          l.left >= 20 && l.right <= 372 && l.top >= 14 && l.bottom <= 844 - 14,
          `page ${n}: a line is cut off ${JSON.stringify(l)}`,
        );
      if (n === 4) await page.screenshot({ path: join(shotsDir, 'pg-02-text.png') });
      if (n < p.pages) {
        await page.keyboard.press('ArrowRight');
        await settle(450);
      }
    }

    step('runs on into the next chapter and back');
    await page.mouse.click(370, 420);
    const next = await waitFor(async () => {
      const i = await info();
      // The chapter is there a moment before its first page is in place (page 0 until then).
      return i.section !== ch1 && i.page > 0 ? i : null;
    }, 'chapter 2');
    assert.equal(next.page, 1);
    await settle(400);
    await page.mouse.click(20, 420);
    await at(ch1, p.pages, 'the last page of chapter 1');
    await settle(400);

    step('swipe and wheel');
    const cdp = await page.context().newCDPSession(page);
    const swipe = async (from, to) => {
      const touch = (type, x) =>
        cdp.send('Input.dispatchTouchEvent', {
          type,
          touchPoints: type === 'touchEnd' ? [] : [{ x, y: 400 }],
        });
      await touch('touchStart', from);
      for (let k = 1; k <= 6; k++) {
        await touch('touchMove', from + ((to - from) * k) / 6);
        await page.waitForTimeout(16);
      }
      await touch('touchEnd');
    };
    await swipe(80, 320);
    await at(ch1, p.pages - 1, 'a swipe right goes back a page');
    await settle(500);
    await page.mouse.move(195, 420);
    for (let k = 0; k < 5; k++) await page.mouse.wheel(0, 40);
    await at(ch1, p.pages, 'one flick of the wheel turns one page');
    await settle(700);
    assert.equal((await info()).page, p.pages);

    step('a finger: a tap in the middle moves nothing, one at the edge turns one page');
    const still = [await taps(), (await msgs('relocate')).length];
    await page.touchscreen.tap(195, 420);
    await waitFor(async () => (await taps()) === still[0] + 1, 'touch tap in the middle');
    await settle(700);
    assert.equal((await msgs('relocate')).length, still[1], 'a tap in the middle reports no move');
    await page.touchscreen.tap(20, 420);
    await at(ch1, p.pages - 1, 'a touch tap on the left');
    await settle(700);
    assert.equal((await info()).page, p.pages - 1);
    await page.touchscreen.tap(370, 420);
    await at(ch1, p.pages, 'a touch tap on the right');
    await settle(700);
    assert.equal((await info()).page, p.pages);

    step('scrolling and back keeps the place');
    await send({ type: 'goTo', fraction: 0.4 });
    await settle();
    const there = await last();
    await send({ type: 'setFlow', flow: 'scrolled' });
    await settle();
    assert.equal((await info()).scrolled, true);
    assert.ok(Math.abs((await last()).fraction - there.fraction) < 0.02, 'same place, scrolling');
    await send({ type: 'setFlow', flow: 'paginated' });
    await settle();
    assert.equal((await info()).scrolled, false);
    assert.ok(Math.abs((await last()).fraction - there.fraction) < 0.02, 'same place, in pages');

    step('a selection finds its sentence');
    const paras = segments.filter((s) => s.spineHref === chapter(1) && s.text.length > 200);
    const spans = paras.flatMap((s) => {
      const cut = s.text.indexOf('. ') > 0 ? s.text.indexOf('. ') + 1 : s.text.length;
      const both = [{ start: 0, end: cut }];
      if (cut + 1 < s.text.length) both.push({ start: cut + 1, end: s.text.length });
      return both.map((b) => ({ href: s.spineHref, para: s.para, ...b }));
    });
    spans.forEach((s, i) => Object.assign(s, { startMs: i * 1000, endMs: i * 1000 + 1000 }));
    const want = spans.findIndex((s) => s.start > 0);
    await page.waitForTimeout(QUIET_MS + 100); // the page only follows the voice after this
    await send({ type: 'setSpans', spans, granularity: 'phrase' });
    await send({ type: 'highlight', spanIndex: want });
    await settle();
    // Select a word in the middle of that sentence, as a long press does.
    const word = await page.evaluate(() => {
      const c = document.querySelector('foliate-view').renderer.getContents()[0];
      const t = c.overlayer.element.querySelector('[data-carrel-mark="spoken"] rect');
      const x = +t.getAttribute('x') + Math.min(60, +t.getAttribute('width') / 2);
      const y = +t.getAttribute('y') + +t.getAttribute('height') / 2;
      const r = c.doc.caretRangeFromPoint(x, y);
      const sel = c.doc.getSelection();
      sel.setBaseAndExtent(r.startContainer, r.startOffset, r.startContainer, r.startOffset);
      sel.modify('move', 'backward', 'word');
      sel.modify('extend', 'forward', 'word');
      return sel.toString().trim();
    });
    const selection = await waitFor(
      async () => (await msgs('selection')).findLast((m) => m.text),
      'selection message',
    );
    assert.equal(selection.text, word);
    await send({ type: 'spanAt', locator: { cfi: selection.cfi }, id: 'sel' });
    const found = await waitFor(
      async () => (await msgs('spanAt')).find((m) => m.id === 'sel'),
      'spanAt for the selection',
    );
    assert.equal(found.spanIndex, want, 'the selection starts from its own sentence');

    step('dismissing a selection does nothing else');
    const quiet = [await taps(), (await msgs('readAlongSeek')).length, (await info()).page];
    await page.mouse.click(195, 700);
    await waitFor(async () => (await msgs('selection')).at(-1).text === null, 'selection gone');
    await settle(400);
    assert.deepEqual(
      [await taps(), (await msgs('readAlongSeek')).length, (await info()).page],
      quiet,
    );
    await send({ type: 'clearReadAlong' });

    step('spanOnScreen');
    for (const flow of ['paginated', 'scrolled']) {
      await send({ type: 'setFlow', flow });
      await page.waitForTimeout(QUIET_MS + 100);
      await send({ type: 'setSpans', spans, granularity: 'phrase' });
      await send({ type: 'highlight', spanIndex: want });
      await settle();
      const shown = async (id) => {
        await send({ type: 'spanOnScreen', spanIndex: want, id });
        return (
          await waitFor(async () => (await msgs('spanOnScreen')).find((m) => m.id === id), id)
        ).onScreen;
      };
      assert.equal(await shown(`${flow}-here`), true);
      await page.evaluate(() => window.carrel.reader.scroll(1, 'page'));
      await page.evaluate(() => window.carrel.reader.scroll(1, 'page'));
      await settle();
      assert.equal(await shown(`${flow}-away`), false);
    }

    step('a span that goes on over the page: the page turns with the voice');
    await send({ type: 'setFlow', flow: 'paginated' });
    await send({ type: 'goTo', href: chapter(1) });
    await settle(400);
    // A paragraph of chapter 1 with lines on two pages, and the share of its text on the first of them.
    const over = await page.evaluate(() => {
      const r = document.querySelector('foliate-view').renderer;
      const doc = r.getContents()[0].doc;
      for (const el of doc.querySelectorAll('p')) {
        const range = doc.createRange();
        range.selectNodeContents(el);
        const pages = [...range.getClientRects()]
          .filter((b) => b.width > 1)
          .map((b) => Math.floor(b.left / r.size) + 1);
        const first = pages[0];
        const share = pages.filter((n) => n === first).length / pages.length;
        if (pages.at(-1) === first + 1 && share > 0.25 && share < 0.75)
          return { page: first, share, text: el.textContent.replace(/\s+/g, ' ').trim() };
      }
      return null;
    });
    assert.ok(over, 'a paragraph over two pages');
    const para = segments.find(
      (s) => s.spineHref === chapter(1) && s.text.slice(0, 60) === over.text.slice(0, 60),
    );
    const long = { href: chapter(1), para: para.para, startMs: 1000, endMs: 21_000 };
    const voice = (share) => send({ type: 'spokenAt', ms: 1000 + 20_000 * share });
    await page.waitForTimeout(QUIET_MS + 100);
    await send({ type: 'setSpans', spans: [long], granularity: 'paragraph' });
    await send({ type: 'highlight', spanIndex: 0 });
    await at(ch1, over.page, 'the page it starts on');
    await settle(400);
    await voice(Math.max(0, over.share - 0.2));
    await settle(400);
    assert.equal((await info()).page, over.page, 'stays while the voice is on this page');
    await voice(Math.min(0.99, over.share + 0.15));
    await at(ch1, over.page + 1, 'the next page, before the span ends');
    await settle(400);
    await voice(0.02);
    await settle(400);
    assert.equal((await info()).page, over.page + 1, 'never turns back');
    await page.evaluate(() => window.carrel.reader.scroll(-1, 'page'));
    await at(ch1, over.page, 'back, by the reader');
    await voice(0.95);
    await settle(400);
    assert.equal((await info()).page, over.page, 'the reader just turned the page: leave it');
    await page.waitForTimeout(QUIET_MS);
    await voice(0.95);
    await at(ch1, over.page + 1, 'follows again');
    await send({ type: 'clearReadAlong' });

    step('two pages side by side on a wide screen');
    await page.setViewportSize({ width: 1500, height: 900 });
    await send({ type: 'setFlow', flow: 'paginated' });
    await send({ type: 'goTo', href: chapter(3) });
    await settle();
    const wide = await info();
    const mid = 750;
    assert.ok(wide.lines.some((l) => l.right < mid) && wide.lines.some((l) => l.left > mid));
    await page.screenshot({ path: join(shotsDir, 'pg-03-spread.png') });

    const errors = await msgs('error');
    assert.equal(errors.length, 0, `bridge errors: ${JSON.stringify(errors)}`);

    await checkHostileBooks(browser);
    await checkCuriousBooks(browser);
    console.log(`ok — screenshots in ${shotsDir}`);
  } finally {
    await browser.close();
    server.close();
  }
  if (failures.length) throw new Error(failures.join('\n'));
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
