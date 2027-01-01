// The PDF reader in the standalone page: pages, places, contents, links, zoom, colours.
import assert from 'node:assert/strict';
import { findChromium, loadPlaywright, openPage, serve, step } from './harness.mjs';
import { makePdf, stripes } from './make-pdf.mjs';

const pages = Array.from({ length: 60 }, () => ({}));
pages[1] = {
  lines: ['See page 30, the web', 'or the notes'],
  links: [
    { rect: [48, 575, 110, 595], page: 30, y: 324 },
    { rect: [112, 575, 200, 595], url: 'https://example.org/a' },
    { rect: [48, 556, 120, 574], name: 'notes' },
    { rect: [300, 556, 320, 574], url: 'javascript:alert(1)' },
    {
      rect: [330, 556, 350, 574],
      action: '<< /S /JavaScript /JS (window.hacked = 1; app.alert\\(1\\)) >>',
    },
    { rect: [360, 556, 380, 574], url: 'file:///etc/passwd' },
  ],
  image: { ...stripes(90, 60), at: [66, 60, 300, 200] },
};
pages[4] = { size: [648, 432] };
pages[6] = { rotate: 90 };
const book = makePdf({
  title: 'Made up',
  pages,
  names: { notes: 50 },
  outline: [
    { title: 'One', page: 1 },
    { title: 'Part two', items: [{ title: 'Two  and\na half', page: 20 }, { title: 'Nowhere' }] },
    { title: 'Notes', name: 'notes' },
  ],
  // What the file wants to run when it is opened.
  catalog: '/OpenAction << /S /JavaScript /JS (window.hacked = 1) >>',
});

// One line of a picture is cheap to make, and PDF.js goes by what the file says its size is.
const huge = makePdf({
  pages: [
    {
      lines: ['Words above a picture'],
      image: { ...stripes(8, 1), width: 6400, height: 6400, at: [66, 60, 300, 300] },
    },
    {},
  ],
});

const server = await serve({ files: { '/book.pdf': book, '/huge.pdf': huge } });
const browser = await loadPlaywright().chromium.launch({ executablePath: findChromium() });
const failures = [];

async function open(params = {}, before = async () => {}) {
  const t = await openPage(browser, failures);
  await before(t);
  const query = new URLSearchParams({ format: 'pdf', src: '/book.pdf', theme: 'light', ...params });
  await t.page.goto(`${server.base}/reader/reader.html?${query}`);
  await t.waitFor(async () => (await t.msgs('ready'))[0], 'ready');
  const last = async () => (await t.msgs('relocate')).at(-1);
  /** Until the pages on screen are drawn and have their text. */
  const drawn = () =>
    t.page.waitForFunction(() => {
      const shown = [...document.querySelectorAll('.page')].filter((p) => {
        const { top, bottom } = p.getBoundingClientRect();
        return bottom > 0 && top < innerHeight;
      });
      return (
        shown.length && shown.every((p) => p.querySelector('canvas') && p.querySelector('.text'))
      );
    });
  const at = (page, what = `page ${page}`) =>
    t.waitFor(async () => (await last())?.page === page, what);
  const scrollTop = () => t.page.evaluate(() => document.querySelector('.carrel-pdf').scrollTop);
  const colour = (page, x, y) =>
    t.page.evaluate(
      ([page, x, y]) => {
        const c = document.querySelector(`.page[data-page="${page}"] canvas`);
        const [r, g, b] = c.getContext('2d').getImageData(x * c.width, y * c.height, 1, 1).data;
        return [r, g, b];
      },
      [page, x, y],
    );
  return { ...t, last, drawn, at, scrollTop, colour, close: () => t.page.context().close() };
}

try {
  step('opens at the first page, and says so');
  {
    const t = await open({ edition: 'e1' });
    await t.drawn();
    const [ready] = await t.msgs('ready');
    assert.deepEqual([ready.pageCount, ready.layout], [60, 'pdf']);
    assert.deepEqual((await t.last()).locator, { editionId: 'e1', href: '#page=1', fraction: 0 });
    assert.match(
      await t.page.locator('.page[data-page="1"] .text').innerText(),
      /Line 1 of page 1,/,
    );

    step('the contents list has pages, also for named places and for a heading over others');
    const toc = await t.waitFor(
      async () => (await t.msgs('toc'))[1]?.items,
      'pages in the contents',
    );
    assert.deepEqual(
      toc.map(({ label, level, page }) => [label, level, page]),
      [
        ['One', 0, 1],
        ['Part two', 0, 20],
        ['Two and a half', 1, 20],
        ['Nowhere', 1, undefined],
        ['Notes', 0, 50],
      ],
    );
    await t.send({ type: 'goTo', href: toc[2].href });
    await t.at(20);
    assert.equal((await t.last()).chapterTitle, 'Two and a half');

    step('only the pages near the screen exist');
    const kept = await t.page.locator('.page').count();
    assert.ok(kept <= 6, `${kept} pages`);
    assert.equal(await t.page.locator('.page[data-page="1"]').count(), 0);

    step('goes to a page, but not past the end');
    await t.send({ type: 'goToPage', page: 45 });
    await t.at(45);
    await t.send({ type: 'goToPage', page: 999 });
    await t.at(60);

    step('at the very end the book is finished');
    await t.page.evaluate(() => (document.querySelector('.carrel-pdf').scrollTop = 1e9));
    await t.waitFor(async () => (await t.last()).fraction === 1, 'the end');

    step('text can be selected, and fits the page');
    await t.send({ type: 'goToPage', page: 5 });
    await t.at(5);
    await t.drawn();
    const fits = await t.page.evaluate(() => {
      const page = document.querySelector('.page[data-page="5"]').getBoundingClientRect();
      const line = [...document.querySelectorAll('.page[data-page="5"] .text span')].find((s) =>
        s.textContent.startsWith('Line 1 '),
      );
      const box = line.getBoundingClientRect();
      const scale = page.width / 648;
      getSelection().selectAllChildren(line);
      return {
        left: (box.left - page.left) / scale,
        top: (box.top - page.top) / scale,
        wide: page.width > page.height,
        text: getSelection().toString(),
      };
    });
    assert.ok(Math.abs(fits.left - 48) < 2, `left ${fits.left}`);
    assert.ok(Math.abs(fits.top - 69) < 5, `top ${fits.top}`);
    assert.ok(fits.wide);
    assert.match(fits.text, /^Line 1 of page 5/);
    await t.close();
  }

  step('opens at a saved place and reports exactly that, whatever the screen');
  {
    const start = JSON.stringify({ href: '#page=33&y=0.4321', fraction: 0.54 });
    const t = await open({ start });
    await t.drawn();
    assert.equal((await t.last()).locator.href, '#page=33&y=0.4321');
    for (const size of [
      { width: 844, height: 390 },
      { width: 390, height: 844 },
    ]) {
      await t.page.setViewportSize(size);
      await t.page.waitForTimeout(300);
    }
    const told = await t.msgs('relocate');
    assert.deepEqual([...new Set(told.map((m) => m.locator.href))], ['#page=33&y=0.4321']);
    const y = await t.page.evaluate(() => {
      const { top, height } = document
        .querySelector('.page[data-page="33"]')
        .getBoundingClientRect();
      return -top / height;
    });
    assert.ok(Math.abs(y - 0.4321) < 0.005, `at ${y}`);
    await t.close();
  }

  step('opening, zooming and turning the phone isn’t reading; scrolling is');
  {
    const href = '#page=24&y=0.37';
    const t = await open({ start: JSON.stringify({ href, fraction: 0.4 }) });
    await t.drawn();
    const page = () => t.page.evaluate(() => document.querySelector('.carrel-pdf').scrollTop);
    const before = await page();
    for (const command of [
      { type: 'zoomBy', factor: 0.4 },
      { type: 'zoomBy', factor: 6 },
      { type: 'setFit', fit: 'page' },
      { type: 'zoomBy', factor: 0.4 },
      { type: 'setFit', fit: 'width' },
    ]) {
      await t.send(command);
      await t.page.waitForTimeout(250);
    }
    assert.ok(Math.abs((await page()) - before) < 2, 'back where they were');
    const told = await t.msgs('relocate');
    assert.ok(told.every((m) => !m.moved && m.locator.href === href));
    assert.equal((await t.msgs('move')).length, 0);

    // The app may close the page right after a scroll, so it hears of each one at once.
    const now = await t.page.evaluate(async () => {
      document.querySelector('.carrel-pdf').scrollTop += 900;
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      return window.__msgs.filter((m) => m.type === 'move').at(-1);
    });
    assert.ok(now.moved && now.page >= 25, JSON.stringify(now));
    await t.waitFor(async () => (await t.last()).moved, 'it was told');
    assert.equal((await t.last()).locator.href, now.locator.href);
    await t.close();
  }

  step('a place without a page, or past the end, opens by its part of the book');
  for (const [start, page] of [
    [{ fraction: 0.5 }, 31],
    [{ href: '#page=400', fraction: 0.5 }, 31],
    [{ href: 'OEBPS/one.xhtml', cfi: 'epubcfi(/6/2)', fraction: 0.25 }, 16],
    [{ href: 'nonsense' }, 1],
  ]) {
    const t = await open({ start: JSON.stringify(start) });
    assert.equal((await t.last()).page, page, JSON.stringify(start));
    await t.close();
  }

  step('links go to their place and offer the way back; only web and mail links lead outside');
  {
    const t = await open({ start: JSON.stringify({ href: '#page=2' }) });
    await t.drawn();
    const links = await t.page.$$eval('.page[data-page="2"] .link', (all) =>
      all.map((l) => [l.localName, l.getAttribute('aria-label'), l.getAttribute('href')]),
    );
    assert.deepEqual(links, [
      ['button', 'See page 30,', null],
      ['a', 'the web', 'https://example.org/a'],
      ['button', 'or the notes', null],
    ]);
    const web = await t.page.$eval('a.link', (a) => [a.target, a.rel]);
    assert.deepEqual(web, ['_blank', 'noopener noreferrer']);
    await t.page.getByRole('button', { name: 'or the notes' }).click();
    await t.at(50);
    const back = (await t.msgs('follow')).at(-1);
    assert.deepEqual([back.page, back.href], [2, '#page=2']);
    await t.send({ type: 'goTo', href: back.href });
    await t.at(2);
    assert.equal(await t.page.evaluate(() => window.hacked), undefined);
    await t.close();
  }

  step('fit, zoom and double tap keep what is looked at');
  {
    const t = await open({ start: JSON.stringify({ href: '#page=10' }) });
    await t.drawn();
    const width = () =>
      t.page.$eval('.page[data-page="10"]', (p) => Math.round(p.getBoundingClientRect().width));
    assert.equal(await width(), 390);
    // 200 from the left, 300 down
    const under = () =>
      t.page.evaluate(() => {
        const p = document.elementsFromPoint(200, 300).find((e) => e.classList.contains('page'));
        const box = p.getBoundingClientRect();
        return [+p.dataset.page, (200 - box.left) / box.width, (300 - box.top) / box.height];
      });
    const before = await under();
    await t.page.touchscreen.tap(200, 300);
    await t.page.waitForTimeout(80);
    await t.page.touchscreen.tap(200, 300);
    await t.waitFor(async () => (await width()) > 900, 'zoomed in');
    const after = await under();
    assert.equal(after[0], before[0]);
    assert.ok(Math.abs(after[1] - before[1]) < 0.01 && Math.abs(after[2] - before[2]) < 0.01);
    assert.equal((await t.msgs('tap')).length, 0, 'a double tap is not a tap');

    step('the part on screen is drawn sharp when the page is large');
    await t.send({ type: 'zoomBy', factor: 3 });
    const sharp = await t.waitFor(
      () =>
        t.page.evaluate(() => {
          const all = [...document.querySelectorAll('.page[data-page="10"] canvas')];
          if (all.length < 2) return null;
          const box = all[1].getBoundingClientRect();
          const density = all[1].width / box.width;
          // (Until the new one is there, the one from before the zoom is stretched.)
          return density > 1.5 && { density, pixels: all.map((c) => c.width * c.height) };
        }),
      'the sharp part',
    );
    // (This is a phone: the same limit for both, and no finer than two pixels for one.)
    assert.ok(Math.max(...sharp.pixels) <= 4.1e6, `${sharp.pixels}`);
    assert.ok(sharp.density <= 2.05, `${sharp.density}`);

    step('a sharp part that can’t be drawn isn’t tried over and over');
    await t.page.evaluate(() => {
      const { prototype } = HTMLCanvasElement;
      const real = Object.getOwnPropertyDescriptor(prototype, 'getContext');
      window.__tries = 0;
      window.__mend = () => Object.defineProperty(prototype, 'getContext', real);
      prototype.getContext = function () {
        window.__tries++;
        throw new Error('no memory');
      };
      document.querySelector('.carrel-pdf').scrollTop += 900;
    });
    const tries = () => t.page.evaluate(() => window.__tries);
    await t.waitFor(async () => (await tries()) > 0, 'a try');
    await t.page.waitForTimeout(800);
    assert.ok((await tries()) <= 3, `${await tries()} tries`);
    assert.equal(await t.page.locator('.page[data-page="10"] canvas').count(), 1);
    await t.page.evaluate(() => {
      window.__mend();
      document.querySelector('.carrel-pdf').scrollTop -= 900;
    });
    await t.page.waitForSelector('.page[data-page="10"] canvas + canvas');

    step('and it is let go when its page leaves the screen');
    await t.page.evaluate(() => {
      const view = document.querySelector('.carrel-pdf');
      const { bottom } = view.querySelector('.page[data-page="10"]').getBoundingClientRect();
      view.scrollTop += bottom + 40;
    });
    await t.page.waitForSelector('.page[data-page="11"] canvas + canvas');
    assert.ok((await t.page.locator('.page[data-page="10"] canvas').count()) <= 1);
    await t.send({ type: 'goToPage', page: 10 });

    await t.send({ type: 'setFit', fit: 'page' });
    await t.waitFor(async () => (await width()) <= 390, 'fitted');
    const whole = await t.page.$eval('.page[data-page="10"]', (p) => {
      const { top, bottom, left, right } = p.getBoundingClientRect();
      return top >= 0 && bottom <= innerHeight && left >= 0 && right <= innerWidth;
    });
    assert.ok(whole);
    const zoom = (await t.msgs('zoom')).at(-1);
    assert.deepEqual([zoom.fit, zoom.zoom], ['page', 1]);

    step('a pinch zooms around the fingers');
    const cdp = await t.page.context().newCDPSession(t.page);
    const touch = (type, points) =>
      cdp.send('Input.dispatchTouchEvent', {
        type,
        touchPoints: points.map(([x, y], id) => ({ x, y, id })),
      });
    await t.send({ type: 'setFit', fit: 'width' });
    await t.page.waitForTimeout(200);
    const start = await under();
    await touch('touchStart', [[180, 300]]);
    await touch('touchStart', [
      [180, 300],
      [220, 300],
    ]);
    for (let i = 1; i <= 5; i++)
      await touch('touchMove', [
        [180 - i * 8, 300],
        [220 + i * 8, 300],
      ]);
    await touch('touchEnd', []);
    await t.waitFor(async () => (await width()) > 1000, 'pinched');
    const end = await under();
    assert.equal(end[0], start[0]);
    assert.ok(Math.abs(end[1] - start[1]) < 0.02 && Math.abs(end[2] - start[2]) < 0.02);

    step('a tap is told once it isn’t the first of two');
    await t.page.touchscreen.tap(200, 500);
    await t.waitFor(async () => (await t.msgs('tap')).length === 1, 'a tap');
    await t.close();
  }

  step('keys');
  {
    const t = await open();
    await t.drawn();
    await t.page.keyboard.press('ArrowRight');
    await t.at(2);
    await t.page.keyboard.press('End');
    await t.at(60);
    await t.page.keyboard.press('Home');
    await t.at(1);
    const before = await t.scrollTop();
    await t.page.keyboard.press('PageDown');
    await t.waitFor(async () => (await t.scrollTop()) > before + 600, 'a screen further');
    await t.page.keyboard.press('+');
    await t.waitFor(async () => (await t.msgs('zoom')).at(-1).zoom === 1.25, 'zoomed');
    await t.close();
  }

  step('steps in quick succession, as of the volume buttons, all count');
  {
    const t = await open();
    await t.drawn();
    for (let i = 0; i < 3; i++) await t.send({ type: 'step', dir: 1 });
    const screen = await t.page.evaluate(() => innerHeight);
    await t.waitFor(async () => (await t.scrollTop()) > screen * 2.5, 'three screens on');
    await t.send({ type: 'step', dir: -1 });
    await t.settle(800);
    assert.ok((await t.scrollTop()) < screen * 2, 'and one back');
    // A step right after a jump goes on from where the jump went.
    await t.send({ type: 'goToPage', page: 30 });
    await t.at(30);
    const jumped = await t.scrollTop();
    await t.send({ type: 'step', dir: 1 });
    await t.send({ type: 'goToPage', page: 30 });
    // Until a frame shows the jump. A step in the same frame as the jump, which only a script can manage, is
    // stopped by the browser together with the scroll that the jump cancelled.
    await t.page.evaluate(
      () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
    );
    await t.send({ type: 'step', dir: 1 });
    await t.waitFor(async () => (await t.scrollTop()) - jumped > screen * 0.5, 'a screen on');
    await t.settle(800);
    const on = (await t.scrollTop()) - jumped;
    assert.ok(on > screen * 0.5 && on < screen * 1.2, `${on} past the page`);
    await t.close();
  }

  step('dark: light text on dark paper, pictures keep their colours unless asked');
  {
    const t = await open({ theme: 'dark', start: JSON.stringify({ href: '#page=2' }) });
    await t.drawn();
    const [red, white] = [await t.colour(2, 0.25, 0.75), await t.colour(2, 0.9, 0.3)];
    assert.ok(Math.max(...white) < 40, `paper ${white}`);
    assert.ok(red[0] > 120 && red[1] < 60 && red[2] < 60, `picture ${red}`);
    await t.send({ type: 'setPictures', pictures: 'invert' });
    await t.waitFor(async () => {
      const now = await t.colour(2, 0.25, 0.75);
      return now.join() !== red.join();
    }, 'the picture turned');
    await t.send({ type: 'setTheme', theme: 'light' });
    await t.waitFor(
      async () => (await t.colour(2, 0.9, 0.3)).join() === '255,255,255',
      'light again',
    );
    await t.close();
  }

  step('a picture too large for this device: the page says so, and offers the download');
  {
    const t = await open({ src: '/huge.pdf' });
    await t.drawn();
    const note = t.page.locator('.page[data-page="1"] .left-out');
    await note.waitFor();
    assert.match(await note.innerText(), /This picture is too large to show/);
    assert.deepEqual(await t.colour(1, 0.5, 0.7), [222, 222, 222]);
    assert.deepEqual(await t.colour(1, 0.05, 0.7), [255, 255, 255]);
    const { bottom } = await note
      .locator('p')
      .evaluate((p) => ({ bottom: p.getBoundingClientRect().bottom - innerHeight }));
    assert.ok(bottom <= 0, `on the screen, not ${bottom} below it`);
    await note.getByRole('button', { name: 'Download the book' }).tap();
    await t.waitFor(async () => (await t.msgs('download'))[0], 'asked for the file');
    assert.equal(await t.page.locator('.page[data-page="2"] .left-out').count(), 0);
    if (process.env.SHOTS) await t.page.screenshot({ path: `${process.env.SHOTS}/left-out.png` });
    await t.close();
  }

  step('nothing came from elsewhere, and EPUBs don’t load any of it');
  assert.ok(server.requests.every((p) => /^\/(reader|(book|huge)\.pdf)/.test(p)));
  {
    const t = await openPage(browser, failures);
    const from = server.requests.length;
    await t.page.goto(`${server.base}/reader/reader.html?src=/none.epub`);
    await t.waitFor(async () => (await t.msgs('error'))[0], 'an answer');
    const loaded = server.requests.slice(from);
    assert.deepEqual(
      loaded.filter((p) => /pdf/.test(p)),
      [],
    );
    await t.close?.();
  }
  assert.deepEqual(failures, []);
  console.log('pdf: ok');
} finally {
  await browser.close();
  server.close();
}
