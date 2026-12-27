// Highlights in an EPUB: what a selection says of itself, drawing them, and taps on them, in Pages and Scroll.
// Run with `node test/highlights.test.mjs`.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { highlightColors } from '../../ui-tokens/dist/index.js';
import { HighlightLocator } from '../../shared/dist/index.js';
import { palettes } from '../dist/lib/theme.js';
import { findChromium, loadPlaywright, openPage, repo, serve, shotsDir, step } from './harness.mjs';

const { strToU8, zipSync } = createRequire(join(repo, 'apps/server/package.json'))('fflate');

const words = (n) => 'Some words to read, and a few more of them. '.repeat(n);
const chapter = (name, body) =>
  `<html xmlns="http://www.w3.org/1999/xhtml"><head><title>${name}</title></head><body><h1>${name}</h1>${body}</body></html>`;
const book = Buffer.from(
  zipSync(
    Object.fromEntries(
      Object.entries({
        mimetype: 'application/epub+zip',
        'META-INF/container.xml':
          '<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>',
        'book.opf':
          '<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">x</dc:identifier><dc:title>Highlights</dc:title><dc:language>en</dc:language></metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="a" href="a.xhtml" media-type="application/xhtml+xml"/><item id="b" href="b.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="a"/><itemref idref="b"/></spine></package>',
        'nav.xhtml':
          '<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>x</title></head><body><nav epub:type="toc"><ol><li><a href="a.xhtml">The harbour</a></li><li><a href="b.xhtml">The open sea</a></li></ol></nav></body></html>',
        'a.xhtml': chapter('The harbour', `<p>${words(4)}</p>`),
        'b.xhtml': chapter(
          'The open sea',
          `<p id="one">${words(2)}</p>
<p id="odd,[1](2)^;=">A <i id="in,ner]">wonderful</i> made-up   voyage begins.</p>
<p>It ends
 well.</p><p id="after">${words(40)}</p>`,
        ),
      }).map(([k, v]) => [k, strToU8(v)]),
    ),
  ),
);

const server = await serve({ files: { '/book.epub': book } });
const browser = await loadPlaywright().chromium.launch({ executablePath: findChromium() });
const failures = [];

async function open(query) {
  const t = await openPage(browser, failures);
  const { page, msgs, waitFor } = t;
  await page.goto(
    `${server.base}/reader/reader.html?${new URLSearchParams({ src: '/book.epub', start: '{"href":"b.xhtml"}', ...query })}`,
  );
  await waitFor(async () => (await msgs('ready')).length, 'ready');
  await t.settle(600);
  /** Selects from one text to another, `from` and `to` being [selector, child nodes…, offset]. */
  const select = async (from, to) => {
    const before = (await msgs('selection')).length;
    await page.evaluate(
      ([a, b]) => {
        const { doc } = document.querySelector('foliate-view').renderer.getContents()[0];
        const point = ([selector, ...path]) => {
          const offset = path.pop();
          return [path.reduce((n, i) => n.childNodes[i], doc.querySelector(selector)), offset];
        };
        doc.getSelection().setBaseAndExtent(...point(a), ...point(b));
      },
      [from, to],
    );
    return waitFor(async () => (await msgs('selection')).slice(before).at(-1), 'the selection');
  };
  /** What is drawn: per highlight its lines and its sign, in the window. */
  const drawn = () =>
    page.evaluate(() => {
      const { overlayer } = document.querySelector('foliate-view').renderer.getContents()[0];
      const box = (e) => {
        const { left, top, right, bottom } = e.getBoundingClientRect();
        return { left, top, right, bottom };
      };
      return [...overlayer.element.querySelectorAll('[data-highlight]')].map((g) => ({
        id: g.dataset.highlight,
        fill: g.firstChild.getAttribute('fill'),
        lines: [...g.firstChild.children].map(box),
        sign: g.querySelector('[data-part="note"] path') && box(g.querySelector('path')),
      }));
    });
  return { ...t, select, drawn, close: () => page.context().close() };
}

const P = 'body > p:nth-of-type(2)';
const P3 = 'body > p:nth-of-type(3)';

try {
  step('a selection says exactly where it is, in a form the server takes');
  const t = await open({ flow: 'scrolled' });
  const within = await t.select([P, 1, 0, 2], [P, 1, 0, 6]);
  const across = await t.select([P, 1, 0, 0], [P3, 0, 7]);
  // (As three clicks on a paragraph do: the selection ends in the next one, before its first letter.)
  const whole = await t.select([P, 0, 0], [P3, 0]);
  assert.equal(within.text, 'nder');
  assert.equal(across.text, 'wonderful made-up voyage begins. It ends');
  assert.equal(whole.text, 'A wonderful made-up voyage begins.');
  assert.equal(across.highlight.before.slice(-16), 'more of them. A ');
  assert.equal(within.highlight.before.slice(-4), 'A wo');
  assert.equal(whole.highlight.after.slice(0, 14), ' It ends well.');
  for (const { highlight, href } of [within, across, whole]) {
    assert.ok(HighlightLocator.safeParse(highlight.locator).success, highlight.locator.cfi);
    assert.ok(highlight.before.length <= 50 && highlight.after.length <= 50);
    assert.equal(highlight.label, 'The open sea');
    assert.ok(highlight.fraction > 0.1 && highlight.fraction < 0.5, `${highlight.fraction}`);
    assert.equal(href, 'b.xhtml');
  }
  assert.ok(whole.highlight.fraction < across.highlight.fraction, 'in the order of the text');
  const { at } = whole;
  assert.ok(at.top > 0 && at.top < at.bottom && at.bottom < 1 && at.right > 0 && at.right <= 1);
  const long = await t.select(['#after', 0, 0], ['#after', 0, 9]);
  assert.equal(long.text, 'Some word');
  await t.send({ type: 'clearSelection' });
  await t.close();

  const highlights = [
    { id: 'plain', cfi: across.highlight.locator.cfi, color: 'pink', note: false },
    { id: 'noted', cfi: long.highlight.locator.cfi, color: 'yellow', note: true },
    { id: 'elsewhere', cfi: 'epubcfi(/6/2!/4/4,/1:0,/1:9)', color: 'blue', note: false },
    { id: 'nowhere', cfi: 'epubcfi(nonsense', color: 'blue', note: false },
  ];
  for (const flow of ['scrolled', 'paginated']) {
    step(`${flow}: they are drawn over their own words, and a tap opens the one on top`);
    const s = await open({ flow });
    const { page, msgs } = s;
    assert.deepEqual(await s.drawn(), [], 'none for an app that gives none');
    await s.send({ type: 'setHighlights', highlights });
    const [plain, noted, ...others] = await s.drawn();
    assert.deepEqual([plain.id, noted.id, others], ['plain', 'noted', []]);
    assert.equal(plain.lines.length, 2, 'one box a line, with nothing around the paragraphs');
    assert.equal(plain.sign, null);
    const margin = noted.sign;
    assert.ok(margin.left >= 366 && margin.right <= 390, `in the margin: ${margin.left}`);
    assert.ok(margin.top >= noted.lines[0].top - 4 && margin.bottom <= noted.lines[0].bottom + 4);

    const tap = async (l, dx = 0) => {
      const n = [await msgs('highlightTap'), await msgs('tap')].map((m) => m.length);
      await page.touchscreen.tap((l.left + l.right) / 2 + dx, (l.top + l.bottom) / 2);
      await page.waitForTimeout(500);
      return {
        opened: (await msgs('highlightTap')).slice(n[0]).map((m) => m.id),
        taps: (await msgs('tap')).length - n[1],
      };
    };
    const middle = { ...plain.lines[0], left: 180, right: 200 };
    assert.deepEqual(await tap(middle), { opened: ['plain'], taps: 0 });
    assert.deepEqual(await tap({ ...middle, top: 760, bottom: 780 }), { opened: [], taps: 1 });
    // Over it, one made later.
    await s.send({
      type: 'setHighlights',
      highlights: [...highlights, { ...highlights[0], id: 'newer', color: 'blue' }],
    });
    assert.deepEqual(await tap(middle), { opened: ['newer'], taps: 0 });

    step(`${flow}: what a tap does today goes first`);
    await s.send({
      type: 'setSpans',
      spans: [{ href: 'b.xhtml', para: 2, startMs: 0, endMs: 1000 }],
      granularity: 'paragraph',
    });
    assert.deepEqual(await tap(middle), { opened: [], taps: 0 });
    assert.equal((await msgs('readAlongSeek')).length, 1, 'reading along, it chooses the sentence');
    await s.send({ type: 'clearReadAlong' });
    if (flow === 'paginated') {
      const before = (await msgs('relocate')).at(-1).locator.cfi;
      assert.deepEqual(await tap({ ...plain.lines[0], left: 370, right: 372 }), {
        opened: [],
        taps: 0,
      });
      assert.notEqual(
        (await msgs('relocate')).at(-1).locator.cfi,
        before,
        'the edge turns the page',
      );
      await s.move({ type: 'goTo', cfi: highlights[0].cfi });
    } else
      assert.deepEqual(await tap(noted.sign), { opened: ['noted'], taps: 0 }, 'the sign opens it');

    step(`${flow}: another size, theme and chapter`);
    await s.send({ type: 'setHighlights', highlights });
    await s.send({ type: 'setFontSize', size: 26 });
    await s.settle();
    const larger = (await s.drawn())[0];
    assert.ok(larger.lines[0].bottom - larger.lines[0].top > 30, 'they grow with the text');
    await s.send({ type: 'setFontSize', size: 18 });
    for (const theme of ['light', 'sepia', 'dark']) {
      await s.send({ type: 'setTheme', theme });
      await s.settle(300);
      await page.screenshot({ path: join(shotsDir, `hl-${flow}-${theme}.png`) });
    }
    assert.notEqual((await s.drawn())[0].fill, plain.fill);
    await s.move({ type: 'goTo', href: 'a.xhtml' });
    assert.deepEqual(
      (await s.drawn()).map((h) => h.id),
      ['elsewhere'],
    );
    // To one: the place is where it starts, not all of it.
    await s.move({ type: 'goTo', cfi: highlights[0].cfi });
    assert.ok(!(await msgs('relocate')).at(-1).locator.cfi.includes(',/'));
    assert.equal((await s.drawn()).length, 2);
    await s.send({ type: 'setHighlights', highlights: [] });
    assert.deepEqual(await s.drawn(), []);
    await s.close();
  }

  step('highlights from another file of the book are found by their text');
  {
    const s = await open({ flow: 'paginated' });
    const find = async (passages) => {
      const before = (await s.msgs('highlightsFound')).length;
      await s.send({ type: 'findHighlights', passages });
      return s.waitFor(
        async () => (await s.msgs('highlightsFound')).slice(before)[0]?.found,
        'the places',
      );
    };
    const often = { text: 'words to read, and', before: 'Some ', after: ' a few more' };
    const { text, highlight } = across;
    const found = await find([
      { id: 'same', text, ...highlight },
      // (With quotes, other spaces and a word cut in two, as in a PDF.)
      {
        id: 'pdf',
        text: '“Wonder-\nful” made-up\nvoyage\nbegins',
        before: 'few more of them.A',
        after: '.It ends',
        fraction: 0.9,
      },
      { id: 'first', ...often, fraction: 0 },
      { id: 'later', ...often, fraction: 0.6 },
      { id: 'stop', text: 'It ends well.', before: '', after: '', fraction: 0 },
      { id: 'elsewhere', text: 'It ends', before: 'and so', after: 'badly for them', fraction: 0 },
      { id: 'gone', text: 'Nobody wrote this.', before: '', after: '', fraction: 0.2 },
      { id: 'empty', text: null, fraction: 0.2 },
    ]);
    const places = Object.fromEntries(found.map((f) => [f.id, f.place]));
    const { locator, fraction, label } = highlight;
    assert.deepEqual(places.same, { locator, fraction, label });
    assert.equal(places.first.label, 'The harbour');
    assert.equal(places.later.label, 'The open sea');
    assert.ok(Math.abs(places.later.fraction - 0.6) < 0.05, `${places.later.fraction}`);
    for (const id of ['elsewhere', 'gone', 'empty']) assert.equal(places[id], null, id);
    await s.move({ type: 'goTo', cfi: locator.cfi });
    const words = (cfi) =>
      s.page.evaluate((cfi) => {
        const view = document.querySelector('foliate-view');
        const { index, anchor } = view.resolveCFI(cfi);
        const c = view.renderer.getContents().find((c) => c.index === index);
        return anchor(c.doc).toString().replace(/\s+/g, ' ');
      }, cfi);
    assert.equal(await words(places.pdf.locator.cfi), 'wonderful made-up voyage begins');
    assert.equal(await words(places.stop.locator.cfi), 'It ends well.');
    await s.close();
  }

  step('the text is readable on every colour');
  const light = (hex) => {
    const [r, g, b] = [1, 3, 5].map((i) => {
      const c = parseInt(hex.slice(i, i + 2), 16) / 255;
      return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  for (const [name, color] of Object.entries(highlightColors))
    for (const [theme, { ink }] of Object.entries(palettes)) {
      const [lo, hi] = [light(ink), light(color[theme])].sort((a, b) => a - b);
      const contrast = (hi + 0.05) / (lo + 0.05);
      assert.ok(contrast >= 4.5, `${name} on ${theme}: ${contrast.toFixed(1)}`);
    }
  assert.deepEqual(failures, [], 'no page errors');
} finally {
  await browser.close();
  server.close();
}
