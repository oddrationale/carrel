// The page turns with the voice, in headless Chromium.
//
//   pnpm --filter @carrel/reader build && node packages/reader/test/pages-voice.test.mjs
//
// Checks: a paragraph that goes on over the page turns it once the voice gets there, never back, and not
// just after the reader turned it.
import assert from 'node:assert/strict';
import { step } from './harness.mjs';
import { main, QUIET_MS } from './pages-setup.mjs';

void main(async ({ page, send, move, settle, segments, info, at, chapter }) => {
  const ch1 = (await info()).section;
  await move({ type: 'setFlow', flow: 'scrolled' });

  step('a span that goes on over the page: the page turns with the voice');
  await move({ type: 'setFlow', flow: 'paginated' });
  await move({ type: 'goTo', href: chapter(1) }, 400);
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
});
