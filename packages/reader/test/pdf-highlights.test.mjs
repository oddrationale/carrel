// Highlights in the PDF reader: what it says of selected text, and where it draws them.
import assert from 'node:assert/strict';
import { findChromium, loadPlaywright, openPage, serve, step } from './harness.mjs';
import { makePdf, stripes } from './make-pdf.mjs';

const pages = Array.from({ length: 60 }, () => ({}));
pages[4] = { size: [648, 432] };
pages[6] = { rotate: 90 };
// A scanned page with its words under the picture, as most scans have them.
const scan = makePdf({
  pages: [{ image: { ...stripes(9, 9, [[250, 250, 245]]), at: [0, 0, 432, 648] } }],
});

const server = await serve({ files: { '/book.pdf': makePdf({ pages }), '/scan.pdf': scan } });
const browser = await loadPlaywright().chromium.launch({ executablePath: findChromium() });
const failures = [];

async function open(params = {}) {
  const t = await openPage(browser, failures);
  const query = new URLSearchParams({ format: 'pdf', src: '/book.pdf', theme: 'light', ...params });
  await t.page.goto(`${server.base}/reader/reader.html?${query}`);
  await t.waitFor(async () => (await t.msgs('ready'))[0], 'ready');
  const goTo = async (page, y = 0, reading = page) => {
    await t.send({ type: 'goTo', href: `#page=${page}&y=${y}` });
    await t.waitFor(
      async () => (await t.msgs('relocate')).at(-1)?.page === reading,
      `page ${reading}`,
    );
    for (const n of new Set([page, reading]))
      await t.page.locator(`.page[data-page="${n}"] .text .end`).waitFor({ state: 'attached' });
  };
  return { ...t, goTo, close: () => t.page.context().close() };
}

try {
  step('selected text says where it is on the page');
  {
    const t = await open();
    const selected = async () => (await t.msgs('selection')).at(-1);
    const line = (page, n) =>
      t.page.locator(`.page[data-page="${page}"] .text span`).filter({ hasText: `Line ${n} of` });
    /** From a letter of one line to a letter of another; `b` can be the end of it. */
    const select = async (from, a, to, b) =>
      from.evaluate(
        (el, [a, to, b]) =>
          getSelection().setBaseAndExtent(
            el.firstChild,
            a,
            to.firstChild,
            b ?? to.textContent.length,
          ),
        [a, await to.elementHandle(), b],
      );
    const seen = async (what) => {
      const { highlight, text } = await t.waitFor(async () => {
        const now = await selected();
        return now?.text && what(now) && now;
      }, 'a selection');
      return { ...highlight, text };
    };
    /**
     * Where these are on their page, in pixels. Found and measured at one moment: the pages still move while others
     * load, and a highlight is drawn again with its page.
     */
    const placesOf = (css, text = '') =>
      t.page.evaluate(
        ([css, text]) =>
          [...document.querySelectorAll(css)]
            .filter((el) => el.textContent.startsWith(text))
            .map((el) => {
              const page = el.closest('.page').getBoundingClientRect();
              const { x, y, width, height } = el.getBoundingClientRect();
              return { x: x - page.x, y: y - page.y, width, height };
            }),
        [css, text],
      );
    const marks = (id) => placesOf(`[data-highlight="${id}"] > g:first-child rect`);
    const lineAt = async (page, n) =>
      (await placesOf(`.page[data-page="${page}"] .text span`, `Line ${n} of`))[0];
    const near = (a, b, by = 3) =>
      assert.ok(
        ['x', 'y', 'width', 'height'].every((k) => Math.abs(a[k] - b[k]) <= by),
        `${JSON.stringify(a)} is not ${JSON.stringify(b)}`,
      );

    await t.goTo(5);
    const [first, second] = [line(5, 1), line(5, 2)];
    await select(first, 5, second, 6);
    const kept = await seen((s) => s.text.endsWith('Line 2'));
    assert.equal(kept.text, '1 of page 5, a sentence to be read. Line 2');
    assert.equal(kept.before, 'Page 5 Line ');
    assert.equal(kept.after, ' of page 5, a sentence to be read. Line 3 of page ');
    assert.equal(kept.label, 'Page 5');
    assert.ok(kept.fraction > 4 / 60 && kept.fraction < 4.3 / 60);
    assert.equal(kept.locator.page, 5);
    assert.equal(kept.locator.areas.length, 2);
    const [one, two] = kept.locator.areas;
    assert.ok(Math.abs(two.x - 48 / 648) < 0.005 && Math.abs(two.y - one.y - 19 / 432) < 0.005);
    const at = (await selected()).at;
    assert.ok(at.top > 0 && at.top < at.bottom && at.bottom < 1 && at.right > 0 && at.right < 1);

    step('a highlight is drawn over it at every zoom, and a tap on it is told');
    const highlight = { id: 'h', color: 'pink', note: true, ...kept.locator };
    await t.send({ type: 'setHighlights', highlights: [highlight, { id: 'epub', cfi: 'x' }] });
    const over = async () => {
      const [a, b] = await marks('h');
      const box = await lineAt(5, 2);
      assert.ok(
        Math.abs(b.x - box.x) < 1 && Math.abs(b.y + b.height / 2 - box.y - box.height / 2) < 3,
      );
      assert.ok(
        b.height < box.height * 1.3 && a.x + a.width > b.x + b.width && a.y + a.height <= b.y,
      );
    };
    await over();
    await t.send({ type: 'clearSelection' });
    await t.waitFor(async () => (await selected()).text === null, 'nothing selected');
    const before = (await t.msgs('tap')).length;
    const tap = () => second.click({ position: { x: 10, y: 5 } });
    await tap();
    await t.waitFor(async () => (await t.msgs('highlightTap')).length === 1, 'the highlight');
    assert.equal((await t.msgs('highlightTap'))[0].id, 'h');
    assert.equal((await t.msgs('tap')).length, before);
    assert.equal(await t.page.locator('[data-highlight="h"] [data-part="note"]').count(), 1);

    await t.send({ type: 'zoomBy', factor: 1.5 });
    await t.waitFor(async () => (await t.msgs('zoom')).at(-1).zoom === 1.5, 'zoomed');
    await over();
    await t.send({ type: 'setTheme', theme: 'dark' });
    await t.waitFor(
      () =>
        t.page.evaluate(
          () => document.querySelector('[data-highlight="h"] > g').style.mixBlendMode === 'screen',
        ),
      'dark',
    );
    await over();

    step('a click that puts a selection away opens nothing');
    await select(first, 0, first, 4);
    await seen((s) => s.text === 'Line');
    await tap();
    await t.waitFor(async () => (await selected()).text === null, 'put away');
    assert.equal((await t.msgs('highlightTap')).length, 1);

    step('on a turned page, where the lines go down');
    await t.goTo(7);
    const [upright, next] = [line(7, 1), line(7, 2)];
    await select(upright, 0, upright);
    const turned = await seen((s) => s.highlight.locator.page === 7);
    assert.equal(turned.locator.areas.length, 1);
    await select(upright, 0, next);
    const both = await seen((s) => s.text.includes('Line 2'));
    assert.equal(both.locator.areas.length, 2);
    const mark = { id: 't', color: 'blue', note: false, ...both.locator };
    await t.send({ type: 'setHighlights', highlights: [mark] });
    const drawnAt = await marks('t');
    near(drawnAt[0], await lineAt(7, 1), 8);
    near(drawnAt[1], await lineAt(7, 2), 8);

    step('highlights from another file of the book are found by their text');
    const line2 = { before: 'a sentence to be read.', after: 'Line 3 of page' };
    await t.send({
      type: 'findHighlights',
      passages: [
        { id: 'near', text: '“1 of page 5, a sentence to be read. Line 2”', fraction: 0 },
        { id: 'far', text: 'Line 2 of page 55, a sen\u00adtence', ...line2, fraction: 0 },
        { id: 'turned', text: both.text, fraction: 0 },
        { id: 'across', text: 'a sentence to be read. Page 9', fraction: 0 },
        { id: 'gone', text: 'Nobody wrote this sentence.', fraction: 0 },
      ],
    });
    const [{ found }] = await t.waitFor(async () => {
      const all = await t.msgs('highlightsFound');
      return all.length && all;
    }, 'the places');
    const [near5, far, turned7, across, none] = found.map((f) => f.place);
    const close = (a, b) => {
      assert.equal(a.locator.page, b.locator.page);
      a.locator.areas.forEach((area, i) => near(area, b.locator.areas[i], 0.003));
      assert.ok(Math.abs(a.fraction - b.fraction) < 0.001);
      assert.equal(a.label, b.label);
    };
    close(near5, kept);
    close(turned7, both);
    assert.deepEqual([far.locator.page, far.label], [55, 'Page 55']);
    assert.deepEqual([across, none], [null, null]);
    assert.equal(await t.page.locator('.page[style*="hidden"]').count(), 0, 'nothing is left');

    step('over two pages: what is on the first');
    await t.goTo(8, 0.6, 9);
    await select(line(8, 28), 8, line(9, 1), 4);
    const part = await seen((s) => s.highlight.locator.page === 8);
    assert.equal(part.text, 'of page 8, a sentence to be read.');
    assert.equal(part.after, '');
    await t.close();
  }

  step('in the dark a scan keeps its light paper, and gets the light colours');
  {
    const t = await open({ src: '/scan.pdf', theme: 'dark' });
    const areas = [{ x: 0.1, y: 0.1, width: 0.5, height: 0.02 }];
    const highlights = [{ id: 's', color: 'yellow', note: false, page: 1, areas }];
    await t.send({ type: 'setHighlights', highlights });
    const blend = () =>
      t.page.evaluate(() => document.querySelector('[data-highlight] > g')?.style.mixBlendMode);
    await t.waitFor(async () => (await blend()) === 'multiply', 'light');
    await t.send({ type: 'setPictures', pictures: 'invert' });
    await t.waitFor(async () => (await blend()) === 'screen', 'dark');
    await t.close();
  }
  assert.deepEqual(failures, []);
  console.log('pdf-highlights: ok');
} finally {
  await browser.close();
  server.close();
}
