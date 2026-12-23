// Shared bits for the reader's browser tests: playwright-core + Chromium, a static server for
// dist/ and the test books, and the bridge helpers. (render.test.mjs predates this file.)
import assert from 'node:assert/strict';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { createServer as createHttpServer } from 'node:http';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { homedir } from 'node:os';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const pkg = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const repo = resolve(pkg, '../..');
export const booksDir = join(repo, 'data/test-books');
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

const freePort = async () => {
  for (let port = 55700; port < 55800; port++) {
    const ok = await new Promise((res) => {
      const s = createServer()
        .once('error', () => res(false))
        .once('listening', () => s.close(() => res(true)));
      s.listen(port, '127.0.0.1');
    });
    if (ok) return port;
  }
  throw new Error('no free port in 557xx');
};

const UA = 'carrel-reader-test/0.1';

/**
 * A Standard Ebooks EPUB in data/test-books/: reused from data/sources/ebooks (scripts/fetch-samples.sh)
 * when it is there, else downloaded the way that script does (the download page's meta refresh).
 */
export async function ensureStandardEbook(path) {
  const file = `${path.replaceAll('/', '_')}.epub`;
  const out = join(booksDir, file);
  mkdirSync(booksDir, { recursive: true });
  if (existsSync(out) && statSync(out).size > 100_000) return file;
  for (const dir of ['data/sources/ebooks', 'data/narration-e2e/sources/ebooks']) {
    const p = join(repo, dir, file);
    if (existsSync(p) && statSync(p).size > 100_000) {
      copyFileSync(p, out);
      return file;
    }
  }
  console.log(`downloading ${file} from Standard Ebooks…`);
  const page = await fetch(`https://standardebooks.org/ebooks/${path}/downloads/${file}`, {
    headers: { 'user-agent': UA },
  });
  assert.ok(page.ok, `download page: HTTP ${page.status}`);
  const m = /http-equiv="refresh" content="\d+; *url=([^"]+)"/.exec(await page.text());
  assert.ok(m, 'no download link on the Standard Ebooks page');
  const res = await fetch(new URL(m[1], 'https://standardebooks.org'), {
    headers: { 'user-agent': UA },
  });
  assert.ok(res.ok, `download: HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  assert.equal(buf.subarray(0, 2).toString(), 'PK', 'not an EPUB');
  writeFileSync(out, buf);
  return file;
}

/** The paragraphs of a book as the server counts them. */
export async function readSegments(file) {
  // (The server's sources import each other as .js, which plain Node doesn't find.)
  await import('vite-plus/register');
  const { parseEpub } = await import(join(repo, 'apps/server/src/worker/epub.ts'));
  return parseEpub(file).segments;
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.woff2': 'font/woff2',
};

const { CSP } = await import(join(repo, 'apps/server/src/api/csp.ts'));

/**
 * Serve dist/ at /reader/, data/test-books at /books/, and `files` (path to body) made by a test, with
 * the server's own content policy (null for none). `requests` lists the path of every request.
 */
export async function serve({ files = {}, headers = {}, policy = CSP } = {}) {
  assert.ok(
    existsSync(join(pkg, 'dist/reader.html')),
    'dist/reader.html missing: run `pnpm build` first',
  );
  const requests = [];
  const server = createHttpServer((req, res) => {
    const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    requests.push(path);
    const [, top, ...rest] = path.split('/');
    const dir = { reader: join(pkg, 'dist'), books: booksDir }[top];
    const file = dir && resolve(dir, rest.join('/'));
    let body = files[path];
    if (body === undefined && file?.startsWith(dir) && existsSync(file) && statSync(file).isFile())
      body = readFileSync(file);
    res.writeHead(body === undefined ? 404 : 200, {
      'content-type': MIME[extname(path)] ?? 'application/octet-stream',
      ...(policy ? { 'content-security-policy': policy } : {}),
      ...headers,
    });
    res.end(body);
  });
  const port = await freePort();
  await new Promise((done) => server.listen(port, '127.0.0.1', done));
  return {
    base: `http://127.0.0.1:${port}`,
    requests,
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}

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
  const settle = async (ms = 700) => {
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(ms);
  };
  return { page, msgs, waitFor, send, settle };
}

export const step = (name) => console.log(`• ${name}`);
