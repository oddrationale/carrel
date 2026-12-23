// The start all the page-by-page tests share: Alice open in the paginated layout, at chapter 1.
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
} from './harness.mjs';

/** How long the page leaves the reader alone after they move it, before it follows the voice again. */
export const QUIET_MS = 4000;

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

/** Opens the book and runs `test` with the helpers. */
async function run(test) {
  const file = await ensureStandardEbook(
    'lewis-carroll/alices-adventures-in-wonderland/john-tenniel',
  );
  const segments = await readSegments(join(booksDir, file));
  const server = await serve();
  const { chromium } = loadPlaywright();
  const browser = await chromium.launch({ executablePath: findChromium(), headless: true });
  const failures = [];
  try {
    const opened = await openPage(browser, failures);
    const { page, msgs, waitFor, move } = opened;
    const info = () => page.evaluate(pageInfo);
    const last = async () => (await msgs('relocate')).at(-1);
    const at = async (section, n, what) =>
      waitFor(async () => {
        const i = await info();
        return i.section === section && i.page === n ? i : null;
      }, what);
    const taps = async () => (await msgs('tap')).length;
    const chapter = (n) =>
      segments.find((s) => s.spineHref.endsWith(`chapter-${n}.xhtml`)).spineHref;
    await page.goto(
      `${server.base}/reader/reader.html?src=${encodeURIComponent(`../books/${file}`)}&edition=e1&theme=light&flow=paginated`,
    );
    await waitFor(async () => (await msgs('ready')).length, 'ready');
    await move({ type: 'goTo', href: chapter(1) });

    await test({ ...opened, segments, info, last, at, taps, chapter });

    const errors = await msgs('error');
    assert.equal(errors.length, 0, `bridge errors: ${JSON.stringify(errors)}`);
    console.log(`ok — screenshots in ${shotsDir}`);
  } finally {
    await browser.close();
    server.close();
  }
  if (failures.length) throw new Error(failures.join('\n'));
}

/** Runs a test file; the process exits with 1 if it fails. */
export const main = (test) =>
  run(test).catch((e) => {
    console.error(e);
    process.exit(1);
  });
