// How PDFs are fetched: in parts, again when the connection drops, with a new link when the old one runs
// out. And what is said about files that can't be shown.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';
import { findChromium, loadPlaywright, openPage, serve, step } from './harness.mjs';
import { makePdf } from './make-pdf.mjs';

const MB = 1024 * 1024;
const browser = await loadPlaywright().chromium.launch({ executablePath: findChromium() });
const failures = [];

/** Opens `body` (or what `answer` makes of a request for it) and resolves once it is open or refused. */
async function open(body, { params = {}, answer, ranges, start } = {}) {
  const asked = [];
  const server = await serve({
    files: { '/book.pdf': body },
    ranges,
    answer: (req, res, path) => {
      if (path !== '/book.pdf') return false;
      asked.push({ range: req.headers.range, key: req.headers['x-carrel-link'] });
      return answer?.(req, res, asked.length);
    },
  });
  const t = await openPage(browser, failures);
  const query = new URLSearchParams({ format: 'pdf', src: '/book.pdf', theme: 'light', ...params });
  if (start) query.set('start', JSON.stringify({ href: `#page=${start}` }));
  await t.page.goto(`${server.base}/reader/reader.html?${query}`);
  const outcome = await t.waitFor(
    async () => (await t.msgs('ready'))[0] ?? (await t.msgs('error'))[0],
    'an answer',
    30_000,
  );
  const drawn = (page) =>
    t.page.waitForSelector(`.page[data-page="${page}"] canvas`, { timeout: 30_000 });
  /** Bytes asked for. */
  const bytes = () =>
    asked.reduce((sum, { range }) => {
      const [, from, to] = /^bytes=(\d*)-(\d*)$/.exec(range ?? '') ?? [];
      if (!range) return sum + body.length;
      return sum + (from ? Number(to) - Number(from) + 1 : Number(to));
    }, 0);
  return {
    ...t,
    outcome,
    asked,
    drawn,
    bytes,
    text: () => t.page.locator('#status').innerText(),
    close: async () => {
      await t.page.context().close();
      server.close();
    },
  };
}

/**
 * Two PDFs of one made-up page, made once: one that needs a password to be read, and one that needs it only
 * to be changed.
 */
const locked = (name) => readFileSync(new URL(`${name}.pdf`, import.meta.url));

/**
 * A book of which nothing more arrives between choosing something in the contents (`choose`) and `found`,
 * which resolves when the reader has gone there or has decided not to.
 */
async function openWithOutline() {
  const pages = Array.from({ length: 200 }, () => ({ filler: 70_000 }));
  // (With a place on the page, that page has to be loaded to know where it is.)
  const outline = [150, 120, 90, 60].map((page) => ({ title: `Page ${page}`, page, y: 300 }));
  let arrives = Promise.resolve();
  const t = await open(makePdf({ pages, outline }), {
    answer: async (_req, res) => {
      await arrives;
      return res.destroyed;
    },
  });
  await t.page.evaluate(() => {
    window.pagesOf = () => document.querySelector('.carrel-pdf');
  });
  await t.drawn(1);
  const entries = await t.waitFor(async () => (await t.msgs('toc'))[1]?.items, 'the contents');
  return {
    ...t,
    last: async () => (await t.msgs('relocate')).at(-1).page,
    choose: async () => {
      let arrive;
      arrives = new Promise((done) => (arrive = done));
      await t.page.evaluate((href) => {
        window.found = window.carrel.reader.goTo(href);
      }, entries.shift().href);
      return {
        found: async () => {
          arrive();
          await t.page.evaluate(() => window.found);
        },
      };
    },
  };
}

const tests = {
  async 'a large book opens in the middle without being downloaded'() {
    for (const tree of ['flat', 'deep']) {
      const pages = Array.from({ length: 400 }, () => ({ filler: 60_000 }));
      const body = makePdf({ pages, tree, outline: [{ title: 'End', page: 400 }] });
      assert.ok(body.length > 20 * MB);
      const t = await open(body, { start: 300 });
      await t.drawn(300);
      assert.equal(t.outcome.type, 'ready');
      await t.page.waitForTimeout(500);
      assert.ok(
        t.asked.every(({ range }) => range),
        'only ranges',
      );
      assert.ok(t.bytes() < 2.5 * MB, `${tree}: ${(t.bytes() / MB).toFixed(1)} MB`);
      await t.close();
    }
  },

  async 'a server that doesn’t do ranges works too'() {
    const t = await open(makePdf({ pages: 5 }), { ranges: false });
    await t.drawn(1);
    assert.equal(t.outcome.type, 'ready');
    await t.close();
  },

  async 'but not with a large file, which would have to fit in the memory'() {
    const pages = Array.from({ length: 34 }, () => ({ filler: MB }));
    for (const says of [true, false]) {
      const body = makePdf({ pages });
      const t = await open(body, {
        answer: (_req, res) => {
          res.writeHead(200, says ? { 'content-length': body.length } : {});
          res.end(body);
          return true;
        },
      });
      assert.equal(t.outcome.problem, 'too-large', JSON.stringify(t.outcome));
      await t.close();
    }
  },

  async 'a very long book: every page can be reached, or it says that it can’t be shown'() {
    const long = (length) => makePdf({ pages: Array.from({ length }, () => ({ lines: ['x'] })) });
    const t = await open(long(19_000));
    // As wide as a page gets on a computer. Without a limit they would be higher than a browser can show.
    await t.page.setViewportSize({ width: 1200, height: 800 });
    await t.send({ type: 'setFit', fit: 'width' });
    for (const page of [18_500, 9000]) {
      await t.send({ type: 'goToPage', page });
      await t.drawn(page);
      const { top, height } = await t.page
        .locator(`.page[data-page="${page}"]`)
        .evaluate((p) => ({ top: p.getBoundingClientRect().top, height: p.offsetHeight }));
      assert.ok(Math.abs(top - 12) < 2, `page ${page} is at ${top}`);
      assert.ok(height > 500, `page ${page} is ${height} high`);
      const said = await t.waitFor(
        async () => (await t.msgs('relocate')).findLast((m) => m.page === page),
        'the place',
      );
      assert.equal(said.locator.href, `#page=${page}`);
    }
    await t.close();
    const longer = await open(long(20_001));
    assert.equal(longer.outcome.problem, 'too-large');
    await longer.close();
  },

  async 'a contents list without end isn’t read to the end'() {
    let deep = { title: 'Deepest', page: 1 };
    for (let i = 0; i < 40; i++) deep = { title: `Level ${40 - i}`, page: 1, items: [deep] };
    const many = Array.from({ length: 7000 }, (_, i) => ({ title: `Part ${i}`, page: 1 }));
    const t = await open(makePdf({ pages: 2, outline: [deep, ...many] }));
    const toc = await t.waitFor(async () => (await t.msgs('toc'))[0]?.items, 'the contents');
    assert.ok(toc.length > 4000 && toc.length <= 5001, `${toc.length} entries`);
    assert.equal(Math.max(...toc.map(({ level }) => level)), 11);
    await t.close();
  },

  async 'files that can’t be shown'() {
    const good = makePdf({ pages: 3 });
    const cases = {
      password: locked('locked'),
      damaged: Buffer.from('%PDF-1.7\n' + 'not really '.repeat(2000)),
      'damaged (no PDF at all)': Buffer.from('<html>hello</html>'),
      'damaged (empty)': Buffer.alloc(0),
      'damaged (no pages)': makePdf({ pages: 0 }),
    };
    for (const [name, body] of Object.entries(cases)) {
      const t = await open(body);
      assert.equal(t.outcome.type, 'error', name);
      assert.equal(t.outcome.problem, name.split(' ')[0], name);
      assert.equal(await t.text(), t.outcome.message);
      assert.equal(await t.page.locator('.page').count(), 0);
      await t.close();
    }
    // Without its end, but with its pages: PDF.js can put it together again.
    const t = await open(good.subarray(0, good.lastIndexOf('xref')));
    await t.drawn(1);
    assert.equal(t.outcome.type, 'ready');
    await t.close();
  },

  async 'a password only against changes doesn’t matter'() {
    const t = await open(locked('locked-changes'));
    await t.drawn(1);
    await t.page.waitForSelector('.text');
    assert.match(await t.page.locator('.text').first().innerText(), /Page 1/);
    await t.close();
  },

  async 'a page that is broken says so, and the others are fine'() {
    const pages = [{}, {}, {}];
    const body = makePdf({ pages });
    // The second page's own object is no longer there.
    const at = body.indexOf('/Type /Page /Parent', body.indexOf('/Type /Page /Parent') + 5);
    const broken = Buffer.from(body);
    broken.write('/Type /Nope <<[[', at, 'latin1');
    const t = await open(broken);
    await t.drawn(1);
    assert.equal(t.outcome.type, 'ready');
    await t.send({ type: 'goToPage', page: 3 });
    await t.drawn(3);
    await t.close();
  },

  async 'a file that lies about its pages doesn’t freeze the reader'() {
    const body = makePdf({ pages: 2 }).toString('latin1');
    assert.ok(body.includes('/Count 2'));
    const lies = Buffer.from(body.replace('/Count 2', '/Count 1000000000'), 'latin1');
    const t = await open(lies);
    // PDF.js may count them itself. Then the two are shown.
    if (t.outcome.type === 'error') assert.equal(t.outcome.problem, 'damaged');
    else assert.equal(t.outcome.pageCount, 2);
    await t.close();
    for (const size of [
      [1e9, 1],
      [1, 1e9],
      [0, 0],
    ]) {
      const odd = await open(makePdf({ pages: [{ size, lines: ['x'] }, {}] }));
      const what = `a page of ${size.join(' by ')}`;
      assert.equal(odd.outcome.type, 'ready', what);
      // (The flat one is there, but too low to be seen.)
      await odd.page.waitForSelector('.page[data-page="1"] canvas', { state: 'attached' });
      // The tall one is drawn coarsely as a whole, and what is on the screen once more, sharply.
      if (size[1] > size[0])
        await odd.page.waitForSelector('.page[data-page="1"] canvas + canvas', { timeout: 30_000 });
      const canvases = () =>
        odd.page.evaluate(() =>
          [...document.querySelectorAll('canvas')].map((c) => [c.width, c.height]),
        );
      const before = await canvases();
      await odd.send({ type: 'goToPage', page: 2 });
      await odd.drawn(2);
      for (const [width, height] of [...before, ...(await canvases())]) {
        assert.ok(width * height <= 8_200_000, `${what}: ${width} × ${height}`);
        assert.ok(Math.max(width, height) <= 16_384, `${what}: ${width} × ${height}`);
      }
      await odd.close();
    }
  },

  async 'missing, and signed out'() {
    for (const [status, problem] of [
      [404, 'missing'],
      [401, 'signed-out'],
    ]) {
      const t = await open(Buffer.alloc(10), {
        answer: (_req, res) => {
          res.writeHead(status).end();
          return true;
        },
      });
      assert.equal(t.outcome.problem, problem);
      await t.close();
    }
  },

  async 'the connection drops: it says so, waits, and goes on'() {
    const pages = Array.from({ length: 60 }, () => ({ filler: 70_000 }));
    let down = false;
    const t = await open(makePdf({ pages }), {
      answer: (_req, res) => {
        if (down) res.destroy();
        return down;
      },
    });
    await t.drawn(1);
    down = true;
    await t.send({ type: 'goTo', target: { fraction: 0.5 } });
    await t.waitFor(() => t.page.getByText('Waiting for the connection…').isVisible(), 'the note');
    down = false;
    await t.page.waitForFunction(() =>
      [...document.querySelectorAll('.page')].some((p) => {
        const { top } = p.getBoundingClientRect();
        return +p.dataset.page > 25 && top < 400 && p.querySelector('canvas');
      }),
    );
    await t.waitFor(
      async () => !(await t.page.getByText('Waiting for the connection…').isVisible()),
      'the note to go',
    );
    await t.close();
  },

  async 'a long book of scans is opened again on the way, one at a time'() {
    const [width, height] = [900, 1200];
    const pages = Array.from({ length: 24 }, () => {
      const data = deflateSync(randomBytes(width * height * 3), { level: 1 });
      return { image: { width, height, filter: 'FlateDecode', data } };
    });
    const body = makePdf({ pages });
    assert.ok(body.length > 70 * MB);
    let down = false;
    let openings = 0;
    const t = await open(body, {
      answer: (req, res) => {
        if (req.headers.range?.startsWith('bytes=0-')) {
          openings++;
          // The connection is lost just as it is opened again.
          if (openings === 2) down = true;
        }
        if (down) res.destroy();
        return down;
      },
    });
    let most = 0;
    t.page.on('worker', () => (most = Math.max(most, t.page.workers().length)));
    for (let page = 1; page <= 24; page++) {
      await t.send({ type: 'goToPage', page });
      if (down) {
        await t.waitFor(
          () => t.page.getByText('Waiting for the connection…').isVisible(),
          'the note',
        );
        down = false;
      }
      await t.drawn(page);
    }
    assert.ok(openings >= 3, `${openings} openings`);
    assert.ok(most <= 2, `${most} workers`);
    await t.waitFor(() => t.page.workers().length === 1, 'the old ones to go');
    assert.equal(await t.page.getByText('Can’t show page').count(), 0);
    assert.equal(await t.page.getByText('Waiting for the connection…').isVisible(), false);
    assert.equal((await t.msgs('error')).length, 0);
    await t.close();
  },

  async 'what they do last counts, however long an earlier jump takes'() {
    const t = await openWithOutline();
    const later = {
      'another jump': () => t.send({ type: 'goToPage', page: 2 }),
      'a scroll': () => t.page.evaluate(() => void (window.pagesOf().scrollTop += 100)),
      'a scroll the browser hasn’t told yet': () =>
        t.page.evaluate(() => {
          addEventListener('scroll', (e) => e.stopImmediatePropagation(), { capture: true });
          window.pagesOf().scrollTop += 100;
        }),
    };
    for (const [what, act] of Object.entries(later)) {
      const jump = await t.choose();
      await act();
      await jump.found();
      assert.ok((await t.last()) <= 3, `${what}: page ${await t.last()}`);
      // A scroll without a wheel, finger or key soon after another one counts as the rest of that.
      await t.page.waitForTimeout(400);
    }
    await t.close();
  },

  async 'a scroll that was going on doesn’t stop a jump, but new input does'() {
    const t = await openWithOutline();
    await t.page.mouse.move(195, 420);
    /** Page Down scrolls for a while: until it has begun, but hasn't ended. */
    const scrolling = async () => {
      const before = await t.page.evaluate(() => window.pagesOf().scrollTop);
      await t.page.keyboard.press('PageDown');
      await t.page.waitForFunction((top) => window.pagesOf().scrollTop !== top, before);
    };
    const input = {
      'Page Down': () => t.page.keyboard.press('PageDown'),
      'the wheel': () => t.page.mouse.wheel(0, 100),
      'a finger': () =>
        t.page.evaluate(() => {
          const target = document.querySelector('.page');
          const at = (clientY) => [new Touch({ identifier: 1, target, clientX: 200, clientY })];
          for (const [type, y] of [
            ['touchstart', 500],
            ['touchmove', 470],
          ])
            target.dispatchEvent(
              new TouchEvent(type, { touches: at(y), changedTouches: at(y), bubbles: true }),
            );
        }),
    };
    for (const [what, act] of Object.entries(input)) {
      await scrolling();
      const jump = await t.choose();
      await act();
      await jump.found();
      assert.ok((await t.last()) < 10, `${what}: page ${await t.last()}`);
    }
    await scrolling();
    const jump = await t.choose();
    await jump.found();
    await t.waitFor(async () => (await t.last()) >= 60, 'the last jump');
    await t.close();
  },

  async 'it is open before anything they do is told, whatever else has yet to come'() {
    const body = makePdf({ pages: 40, title: 'Late', apart: 300_000 });
    const info = body.indexOf('/Title (Late)');
    const t = await open(body, {
      answer: ({ headers }) => {
        const [, from, to] = /^bytes=(\d+)-(\d+)$/.exec(headers.range ?? '') ?? [];
        // (Never answered.)
        return !!from && Number(from) <= info && info <= Number(to) && Number(from) > 0;
      },
    });
    assert.equal(t.outcome.type, 'ready');
    await t.drawn(1);
    await t.page.evaluate(() => (document.querySelector('.carrel-pdf').scrollTop += 900));
    await t.waitFor(async () => (await t.msgs('relocate')).at(-1).moved, 'the move');
    const told = await t.page.evaluate(() => window.__msgs.map(({ type }) => type));
    assert.ok(told.indexOf('ready') < told.indexOf('relocate'), told.join());
    assert.ok(told.indexOf('ready') < told.indexOf('move'), told.join());
    await t.close();
  },

  async 'a part that is missing before there is a page to see: it can’t be opened'() {
    const pages = Array.from({ length: 60 }, () => ({ filler: 70_000 }));
    const body = makePdf({ pages });
    // The page itself, and then only what is on it.
    const at = (text) => body.indexOf(text, body.length / 2);
    const page = body.indexOf('/Type /Page /Parent', body.length / 2);
    assert.ok(at('/Type /Page /Parent') === page && page > 0);
    const wanted = body.subarray(0, page).toString('latin1').split('/Type /Page /Parent').length;
    const start = body.lastIndexOf('/Filter /FlateDecode', page);
    for (const [what, lost] of [
      ['the page', page],
      ['what is on it', start],
    ]) {
      const t = await open(body, {
        start: wanted,
        answer: ({ headers }, res) => {
          const [, from, to] = /^bytes=(\d+)-(\d+)$/.exec(headers.range ?? '') ?? [];
          if (!Number(from) || Number(from) > lost || Number(to) < lost) return false;
          res.writeHead(404).end();
          return true;
        },
      });
      const error = await t.waitFor(async () => (await t.msgs('error'))[0], `${what}: the error`);
      assert.equal(error.problem, 'missing', what);
      assert.equal(await t.text(), error.message);
      assert.equal(await t.page.locator('.page').count(), 0);
      await t.close();
    }
  },

  async 'losing the end, which is fetched ahead, doesn’t matter'() {
    const body = makePdf({ pages: Array.from({ length: 60 }, () => ({ filler: 70_000 })) });
    let lost = 0;
    const t = await open(body, {
      answer: (req, res) => {
        if (!req.headers.range?.startsWith('bytes=-')) return false;
        // The answer begins, and then the connection is gone.
        lost++;
        res.writeHead(206, {
          'content-type': 'application/pdf',
          'content-length': 131_072,
          'content-range': `bytes ${body.length - 131_072}-${body.length - 1}/${body.length}`,
        });
        res.write(body.subarray(-131_072, -100_000), () => res.destroy());
        return true;
      },
    });
    assert.equal(t.outcome.type, 'ready', JSON.stringify(t.outcome));
    await t.drawn(1);
    assert.equal(lost, 1);
    await t.close();
  },

  async 'a link that ran out is renewed by the app'() {
    const pages = Array.from({ length: 60 }, () => ({ filler: 70_000 }));
    let good = 'first';
    let refused = 0;
    const t = await open(makePdf({ pages }), {
      params: { src: '/book.pdf?k=first' },
      answer: (req, res) => {
        if (req.headers['x-carrel-link'] === good) return false;
        // One of the refusals comes late, when there is a new link already.
        const late = good === 'second' && !refused++;
        setTimeout(() => res.writeHead(401).end(), late ? 1200 : 0);
        return true;
      },
    });
    await t.drawn(1);
    good = 'second';
    await t.send({ type: 'goToPage', page: 40 });
    await t.waitFor(async () => (await t.msgs('renewLink')).length, 'being asked');
    // Somebody else's address isn't taken.
    await t.send({ type: 'setSrc', src: 'https://example.org/book.pdf?k=second' });
    await t.send({ type: 'setSrc', src: '/book.pdf?k=second' });
    await t.drawn(40);
    assert.equal((await t.msgs('renewLink')).length, 1);
    // Soon after, it runs out again, and this time the app is slow. The first wait doesn't end this one.
    await t.page.waitForTimeout(4000);
    good = 'third';
    await t.send({ type: 'goToPage', page: 20 });
    await t.waitFor(async () => (await t.msgs('renewLink')).length === 2, 'being asked again');
    await t.page.waitForTimeout(5000);
    await t.send({ type: 'setSrc', src: '/book.pdf?k=third' });
    await t.drawn(20);
    assert.equal((await t.msgs('renewLink')).length, 2);
    assert.equal((await t.msgs('error')).length, 0);
    await t.close();
  },
};

try {
  await Promise.all(
    Object.entries(tests).map(async ([name, run]) => {
      try {
        await run();
      } catch (error) {
        throw new Error(name, { cause: error });
      }
      step(name);
    }),
  );
  assert.deepEqual(failures, []);
  console.log('pdf-loading: ok');
} finally {
  await browser.close();
}
