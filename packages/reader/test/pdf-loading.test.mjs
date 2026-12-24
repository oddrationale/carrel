// How PDFs are fetched: in parts, again when the connection drops, with a new link when the old one runs
// out. And what is said about files that can't be shown.
import assert from 'node:assert/strict';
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

  async 'files that can’t be shown'() {
    const good = makePdf({ pages: 3 });
    const cases = {
      password: makePdf({ password: 'secret' }),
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
    const t = await open(makePdf({ password: '' }));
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
      assert.equal(odd.outcome.type, 'ready', `a page of ${size.join(' by ')}`);
      await odd.send({ type: 'goToPage', page: 2 });
      await odd.drawn(2);
      const pixels = await odd.page.evaluate(() =>
        [...document.querySelectorAll('canvas')].map((c) => c.width * c.height),
      );
      assert.ok(
        Math.max(...pixels) <= 4_100_000,
        `a page of ${size.join(' by ')}: ${pixels.join()}`,
      );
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

  async 'a link that ran out is renewed by the app'() {
    const pages = Array.from({ length: 60 }, () => ({ filler: 70_000 }));
    let good = 'first';
    const t = await open(makePdf({ pages }), {
      params: { src: '/book.pdf?k=first' },
      answer: (req, res) => {
        if (req.headers['x-carrel-link'] === good) return false;
        res.writeHead(401).end();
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
