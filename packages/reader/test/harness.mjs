// Shared bits for the reader's browser tests: playwright-core + Chromium, a static server for
// dist/ and the test books, and the bridge helpers. Each test file is a process of its own and they run
// at the same time, in several worktrees too, so nothing here may assume it is alone.
import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { dirname, extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

export const pkg = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const repo = resolve(pkg, '../..');
// Shared by all worktrees, so each book is downloaded once per machine.
export const booksDir = join(
  process.env.XDG_CACHE_HOME || join(homedir(), '.cache'),
  'carrel/test-books',
);
export const shotsDir = join(repo, 'data/reader-shots');

const require = createRequire(import.meta.url);
export const loadPlaywright = () => {
  for (const c of [process.env.PLAYWRIGHT_CORE, 'playwright-core'].filter(Boolean)) {
    try {
      return require(c);
    } catch {
      /* next */
    }
  }
  throw new Error('playwright-core not found (set PLAYWRIGHT_CORE)');
};

export const findChromium = () => {
  if (process.env.CHROMIUM) return process.env.CHROMIUM;
  // The version this playwright-core was made for (`mise run setup:browser`), else the newest there is.
  const pinned = loadPlaywright().chromium.executablePath();
  if (existsSync(pinned)) return pinned;
  const base = join(homedir(), '.cache/ms-playwright');
  const dirs = existsSync(base)
    ? readdirSync(base)
        .filter((d) => /^chromium-\d+$/.test(d))
        .sort()
        .reverse()
    : [];
  for (const d of dirs) {
    const p = join(base, d, 'chrome-linux64/chrome');
    if (existsSync(p)) return p;
  }
  return undefined; // let playwright decide
};

const UA = 'carrel-reader-test/0.1';

/** Puts `file` in booksDir: reused from this checkout's data/ when it is there, else from `download`. */
async function ensureBook(file, download) {
  const out = join(booksDir, file);
  const ok = (p) => existsSync(p) && statSync(p).size > 100_000;
  if (ok(out)) return file;
  const local = ['data/test-books', 'data/sources/ebooks', 'data/narration-e2e/sources/ebooks']
    .map((dir) => join(repo, dir, file))
    .find(ok);
  const buf = local ? readFileSync(local) : await download();
  assert.equal(buf.subarray(0, 2).toString(), 'PK', `${file} is not an EPUB`);
  // Written whole or not at all: another test may be looking for the same book right now.
  mkdirSync(booksDir, { recursive: true });
  writeFileSync(`${out}.${process.pid}`, buf);
  renameSync(`${out}.${process.pid}`, out);
  return file;
}

const get = async (url) => {
  const res = await fetch(url, { headers: { 'user-agent': UA } });
  assert.ok(res.ok, `${url}: HTTP ${res.status}`);
  return res;
};

/** Gutenberg's Moby-Dick. */
export const ensureMobyDick = () =>
  ensureBook('moby-dick.epub', async () => {
    console.log('downloading Moby-Dick…');
    const res = await get('https://www.gutenberg.org/ebooks/2701.epub3.images');
    return Buffer.from(await res.arrayBuffer());
  });

/**
 * A Standard Ebooks EPUB: reused from data/sources/ebooks (scripts/fetch-samples.sh) when it is there,
 * else downloaded the way that script does (the download page's meta refresh).
 */
export const ensureStandardEbook = (path) => {
  const file = `${path.replaceAll('/', '_')}.epub`;
  return ensureBook(file, async () => {
    console.log(`downloading ${file} from Standard Ebooks…`);
    const page = await get(`https://standardebooks.org/ebooks/${path}/downloads/${file}`);
    const m = /http-equiv="refresh" content="\d+; *url=([^"]+)"/.exec(await page.text());
    assert.ok(m, 'no download link on the Standard Ebooks page');
    const res = await get(new URL(m[1], 'https://standardebooks.org'));
    return Buffer.from(await res.arrayBuffer());
  });
};

/** The paragraphs of a book as the server counts them. */
export async function readSegments(file) {
  // (The server's sources import each other as .js, which plain Node doesn't find.)
  await import('vite-plus/register');
  const { parseEpub } = await import(join(repo, 'apps/server/src/worker/epub.ts'));
  return parseEpub(file).segments;
}

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.map': 'application/json',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.epub': 'application/epub+zip',
  '.pdf': 'application/pdf',
  '.mjs': 'text/javascript; charset=utf-8',
  '.wasm': 'application/wasm',
};

const { cspFor } = await import(join(repo, 'apps/server/src/api/csp.ts'));

/**
 * Serve dist/ at /reader/, the test books at /books/, and `files` (path to body) made by a test, on a
 * port the system picks and with the server's own content policy (null for none). `requests` lists the
 * path of every request. `answer(req, res, path)` may answer one itself, by returning true. `ranges: false`
 * makes it a server that always sends the whole file.
 */
export async function serve({ files = {}, headers = {}, policy, ranges = true, answer } = {}) {
  const dist = join(pkg, 'dist');
  assert.ok(
    existsSync(join(dist, 'reader.html')),
    'dist/reader.html missing: run `pnpm build` first',
  );
  const requests = [];
  const server = createServer(async (req, res) => {
    const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    requests.push(path);
    if (await answer?.(req, res, path)) return;
    const [, root, ...rest] = path.split('/');
    const dir = { reader: dist, books: booksDir }[root];
    const file = dir && join(dir, ...rest);
    let body = files[path];
    if (
      body === undefined &&
      file?.startsWith(dir + sep) &&
      statSync(file, { throwIfNoEntry: false })?.isFile()
    )
      body = readFileSync(file);
    const csp = policy === undefined ? cspFor(path) : policy;
    const all = {
      'content-type': TYPES[extname(path)] ?? 'application/octet-stream',
      ...(csp ? { 'content-security-policy': csp } : {}),
      ...headers,
    };
    const range =
      ranges && body !== undefined && /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? '');
    if (range) {
      const size = body.length;
      const from = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
      const to = range[1] && range[2] ? Math.min(size - 1, Number(range[2])) : size - 1;
      if (from >= size) {
        res.writeHead(416, { ...all, 'content-range': `bytes */${size}` });
        res.end();
        return;
      }
      res.writeHead(206, { ...all, 'content-range': `bytes ${from}-${to}/${size}` });
      res.end(body.subarray(from, to + 1));
      return;
    }
    res.writeHead(body === undefined ? 404 : 200, all);
    res.end(body);
  });
  await new Promise((done, fail) => {
    server.once('error', fail).listen(0, '127.0.0.1', done);
  });
  return {
    base: `http://127.0.0.1:${server.address().port}`,
    requests,
    close: () => {
      server.close();
      server.closeAllConnections();
    },
  };
}

/**
 * Waits for the fonts, then `ms`, then until the book has stopped moving: on a busy machine a page turn or
 * a scroll takes longer than any fixed wait. It counts frames, not time, so a stalled page isn't "still".
 */
export const settler =
  (page) =>
  async (ms = 700) => {
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(ms);
    await page.evaluate(async () => {
      const position = () => {
        const r = document.querySelector('foliate-view')?.renderer;
        const c = r?.getContents()[0];
        const box = c?.doc.defaultView?.frameElement?.getBoundingClientRect();
        return JSON.stringify([c?.index, r?.start, box?.left, box?.top, box?.width, box?.height]);
      };
      const deadline = performance.now() + 10_000;
      let before = position();
      for (let same = 0; same < 5 && performance.now() < deadline;) {
        await new Promise((r) => requestAnimationFrame(r));
        const now = position();
        same = now === before ? same + 1 : 0;
        before = now;
      }
    });
  };

/** A 390×844 @2x touch page with a fake ReactNativeWebView bridge collecting messages. */
export async function openPage(browser, failures) {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    hasTouch: true,
  });
  await context.addInitScript(() => {
    window.__msgs = [];
    window.ReactNativeWebView = { postMessage: (s) => window.__msgs.push(JSON.parse(s)) };
  });
  const page = await context.newPage();
  page.on('pageerror', (e) => failures.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    const expected = /its sandboxing|Content Security Policy/;
    if ((m.type() === 'error' || m.type() === 'warning') && !expected.test(m.text()))
      console.log(`  [console.${m.type()}]`, m.text());
  });
  const msgs = (type) => page.evaluate((t) => window.__msgs.filter((m) => m.type === t), type);
  const waitFor = async (pred, what, timeout = 20000) => {
    const t0 = Date.now();
    for (;;) {
      const v = await pred();
      if (v) return v;
      if (Date.now() - t0 > timeout) throw new Error(`timed out waiting for ${what}`);
      await page.waitForTimeout(100);
    }
  };
  const send = (cmd) => page.evaluate((c) => window.carrel.handle(c), cmd);
  const settle = settler(page);
  /** Sends a command that moves the reader, and waits until it says it has moved (slow on a busy machine). */
  const move = async (cmd, ms) => {
    const before = (await msgs('relocate')).length;
    await send(cmd);
    await waitFor(
      async () => (await msgs('relocate')).length > before,
      `relocate after ${JSON.stringify(cmd)}`,
    );
    await settle(ms);
  };
  return { page, msgs, waitFor, send, settle, move };
}

export const step = (name) => console.log(`• ${name}`);
