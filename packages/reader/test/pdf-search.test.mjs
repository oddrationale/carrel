// Finding words in a PDF: what matches, where it is marked, the way back, and ending a search.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { deflateSync } from 'node:zlib';
import { findIn, fold } from '../src/pdf/search.ts';
import { findChromium, loadPlaywright, openPage, serve, step } from './harness.mjs';
import { makePdf } from './make-pdf.mjs';

const found = (raw, query) =>
  [...findIn(raw, fold(query).text.trim())].map(({ start, end }) => raw.slice(start, end));

step('capitals, accents, quotes, hyphens, joined letters and the ends of lines don’t matter');
assert.deepEqual(found('The Café, the cafe\u0301 and the CAFE', 'café'), [
  'Café',
  'cafe\u0301',
  'CAFE',
]);
assert.deepEqual(found('“Don’t,” they said', `"don't`), ['“Don’t']);
assert.deepEqual(found('the o\ufb03ce', 'office'), ['o\ufb03ce']);
assert.deepEqual(found('a long  way\nhome', 'way home'), ['way\nhome']);
assert.deepEqual(found('some-\nthing, well-\nknown', 'something'), ['some-\nthing']);
assert.deepEqual(found('well-\nknown, well-known', 'well-known'), ['well-\nknown', 'well-known']);
assert.deepEqual(found('soft\u00adly', 'softly'), ['soft\u00adly']);
assert.deepEqual(found('a+b (c)', '+b (c)'), ['+b (c)']);
assert.deepEqual(found('America the', 'cat'), []);
{
  const [hit] = findIn(
    `${'word '.repeat(40)}this is some-\nthing\nto see ${'x '.repeat(40)}`,
    'some',
  );
  assert.match(hit.pre, /^….*word this is $/);
  assert.equal(hit.match, 'some');
  assert.match(hit.post, /^thing to see x .*…$/);
}

{
  const raw = 'a few words '.repeat(4000);
  const start = performance.now();
  assert.equal([...findIn(raw, 'w')].length, 8000);
  assert.ok(performance.now() - start < 1000, 'many matches on a page take no time');
}

const pages = Array.from({ length: 1000 }, () => ({}));
pages[11] = { lines: ['Above', ...Array(25).fill('Nothing'), 'A light-', 'house keeper'] };
pages[29] = { lines: ['A Lighthouse, a lighthouse'] };
pages[39] = { rotate: 90, lines: ['Turned: a lighthouse'] };
pages[899] = { lines: ['The last lighthouse'] };
pages[949] = { size: [432, 2160], lines: [...Array(100).fill('Tall'), 'A lighthouse'] };
// Every picture is some 280 KB, so looking through the pages is less than fetching the file.
const [width, height] = [300, 320];
const scans = Array.from({ length: 60 }, () => ({
  lines: [],
  image: {
    width,
    height,
    filter: 'FlateDecode',
    data: deflateSync(randomBytes(width * height * 3), { level: 0 }),
  },
}));
const scan = makePdf({ pages: scans });
let scanBytes = 0;

const server = await serve({
  files: {
    '/book.pdf': makePdf({ pages }),
    '/scan.pdf': scan,
  },
  answer: (req, _res, path) => {
    const [, from, to] = /^bytes=(\d+)-(\d+)$/.exec(req.headers.range ?? '') ?? [];
    if (path === '/scan.pdf' && from) scanBytes += to - from + 1;
    return false;
  },
});
const browser = await loadPlaywright().chromium.launch({ executablePath: findChromium() });
const failures = [];

async function open(src) {
  const t = await openPage(browser, failures);
  const query = new URLSearchParams({ format: 'pdf', src, theme: 'light' });
  await t.page.goto(`${server.base}/reader/reader.html?${query}`);
  await t.waitFor(async () => (await t.msgs('ready'))[0], 'ready');
  await t.page.locator('.page[data-page="1"] canvas').waitFor();
  const results = async (query) =>
    (await t.msgs('searchResults')).filter((m) => m.query === query).at(-1);
  const last = async (type) => (await t.msgs(type)).at(-1);
  return {
    ...t,
    results,
    last,
    find: async (query) => {
      await t.send({ type: 'search', query });
      return t.waitFor(
        async () => {
          const now = await results(query);
          return now?.done && now;
        },
        `results for ${query}`,
        60_000,
      );
    },
    /** The marks, once they are drawn on this page, and the letters under them. */
    marksOn: async (page) => {
      await t.page.locator(`.page[data-page="${page}"] .text .end`).waitFor({ state: 'attached' });
      await t.page.locator(`.page[data-page="${page}"] .hit`).waitFor({ state: 'attached' });
      return t.page.evaluate(() =>
        [...document.querySelectorAll('.hit > g:first-child rect')].map((el) => {
          const box = el.getBoundingClientRect();
          const at = (x, y) => document.caretPositionFromPoint(x, y);
          const isTall = box.height > box.width;
          const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
          // (The mark is a little larger than the letters: by two pixels at the sides, and one above and below.)
          const from = isTall ? at(x, box.top + 2) : at(box.left + 3, y);
          const to = isTall ? at(x, box.bottom - 2) : at(box.right - 3, y);
          return {
            page: Number(el.closest('.page').dataset.page),
            // (Nothing is under a mark that isn't on screen.)
            text: from?.offsetNode.data?.slice(from.offset, to?.offset),
            isOnScreen: box.top > 0 && box.bottom < innerHeight && box.left >= 0,
          };
        }),
      );
    },
    close: () => t.page.context().close(),
  };
}

try {
  const t = await open('/book.pdf');
  assert.equal((await t.msgs('ready'))[0].search, true);
  await t.move({ type: 'goToPage', page: 5 });
  const told = (await t.msgs('relocate')).length;

  step('finds them in a long book, tells what it has found on the way, and doesn’t move');
  const all = await t.find('LIGHTHOUSE');
  assert.equal(all.total, 6);
  assert.deepEqual(
    all.hits.map((h) => [h.chapterLabel, h.match]),
    [
      ['Page 12', 'lighthouse'],
      ['Page 30', 'Lighthouse'],
      ['Page 30', 'lighthouse'],
      ['Page 40', 'lighthouse'],
      ['Page 900', 'lighthouse'],
      ['Page 950', 'lighthouse'],
    ],
  );
  assert.equal(all.noText, undefined);
  const early = (await t.msgs('searchResults')).filter((m) => !m.done);
  assert.ok(early.length && early[0].total < 6, 'some came before the end');
  assert.equal((await t.msgs('relocate')).length, told);

  step('goes there, marks every line of it, and doesn’t take it for reading');
  const show = (n) => t.send({ type: 'goTo', href: all.hits[n].href, highlight: true });
  await show(0);
  const split = await t.marksOn(12);
  assert.deepEqual(
    split.map((m) => m.text),
    ['light-', 'house'],
  );
  assert.ok(split.every((m) => m.isOnScreen));
  const there = await t.last('relocate');
  assert.deepEqual([there.page, there.moved], [12, false]);
  const { page, href, hit } = await t.last('follow');
  assert.deepEqual([page, href, hit], [5, '#page=5', 12]);

  step('the way back leads to where they were before the first');
  await show(2);
  assert.deepEqual(await t.marksOn(30), [{ page: 30, text: 'lighthouse', isOnScreen: true }]);
  await show(3);
  assert.deepEqual(await t.marksOn(40), [{ page: 40, text: 'lighthouse', isOnScreen: true }]);
  // (A page that is much taller than the others.)
  await show(5);
  assert.deepEqual(await t.marksOn(950), [{ page: 950, text: 'lighthouse', isOnScreen: true }]);
  assert.equal((await t.last('follow')).page, 5);
  assert.ok((await t.msgs('relocate')).slice(told).every((r) => !r.moved));
  // (Unless they have gone on reading from somewhere else.)
  await t.move({ type: 'goToPage', page: 50 });
  assert.equal(await t.page.locator('.hit').count(), 0, 'the mark is gone');
  await show(1);
  await t.marksOn(30);
  assert.equal((await t.last('follow')).page, 50);

  step('the mark stays on the word at another zoom, beside a highlight, and is on screen');
  const areas = [{ x: 0.1, y: 0.07, width: 0.5, height: 0.03 }];
  const highlight = { id: 'h', color: 'pink', note: false, page: 30, areas };
  await t.send({ type: 'setHighlights', highlights: [highlight] });
  await t.send({ type: 'zoomBy', factor: 4 });
  await t.waitFor(async () => (await t.last('zoom')).zoom > 2, 'zoomed');
  await show(2);
  await t.waitFor(async () => (await t.marksOn(30))[0].isOnScreen, 'on screen');
  assert.equal((await t.marksOn(30))[0].text, 'lighthouse');
  assert.equal(await t.page.locator('[data-highlight="h"]').count(), 1);
  await t.send({ type: 'clearSearch' });
  assert.equal(await t.page.locator('.hit').count(), 0);

  step('a new search ends the one before, and so does closing');
  await t.send({ type: 'search', query: 'sentence' });
  const second = await t.find('submarine');
  assert.deepEqual([second.total, second.noText], [0, undefined]);
  await t.send({ type: 'search', query: 'to be read' });
  await t.send({ type: 'clearSearch' });
  await t.find('zebra');
  for (const query of ['sentence', 'to be read'])
    assert.ok(!(await t.results(query))?.done, `“${query}” went on`);
  await t.close();

  step('a scan says that it has no text, without its pictures being fetched for that');
  const s = await open('/scan.pdf');
  const none = await s.find('words');
  assert.deepEqual([none.total, none.noText], [0, true]);
  assert.ok(scanBytes < scan.length * 0.6, `${scanBytes} of ${scan.length}`);
  // And they are still there to look at.
  await s.move({ type: 'goToPage', page: 50 });
  const canvas = s.page.locator('.page[data-page="50"] canvas');
  await canvas.waitFor();
  const colours = await canvas.evaluate((c) => {
    const { data } = c.getContext('2d').getImageData(0, c.height >> 1, c.width, 1);
    return new Set(data).size;
  });
  assert.ok(colours > 50, `${colours} colours`);
  await s.close();

  assert.deepEqual(failures, []);
  console.log('pdf-search: ok');
} finally {
  await browser.close();
  server.close();
}
