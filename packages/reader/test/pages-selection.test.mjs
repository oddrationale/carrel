// Text selection and finding the spoken span on screen, page by page and scrolling, in headless Chromium.
//
//   pnpm --filter @carrel/reader build && node packages/reader/test/pages-selection.test.mjs
//
// Checks: a selection is reported with a CFI that finds its sentence, and a tap that dismisses it does
// nothing else; spanOnScreen follows the page.
import assert from 'node:assert/strict';
import { step } from './harness.mjs';
import { main, QUIET_MS } from './pages-setup.mjs';

void main(async ({ page, msgs, waitFor, send, move, settle, segments, info, taps, chapter }) => {
  // Start away from the sentence, so the page has to go to it.
  await move({ type: 'goTo', fraction: 0.4 });

  step('a selection finds its sentence');
  const paras = segments.filter((s) => s.spineHref === chapter(1) && s.text.length > 200);
  const spans = paras.flatMap((s) => {
    const cut = s.text.indexOf('. ') > 0 ? s.text.indexOf('. ') + 1 : s.text.length;
    const both = [{ start: 0, end: cut }];
    if (cut + 1 < s.text.length) both.push({ start: cut + 1, end: s.text.length });
    return both.map((b) => ({ href: s.spineHref, para: s.para, ...b }));
  });
  spans.forEach((s, i) => Object.assign(s, { startMs: i * 1000, endMs: i * 1000 + 1000 }));
  const want = spans.findIndex((s) => s.start > 0);
  /** Highlights that sentence, and waits until it is drawn. */
  const highlight = async () => {
    await send({ type: 'setSpans', spans, granularity: 'phrase' });
    await send({ type: 'highlight', spanIndex: want });
    await waitFor(
      () =>
        page.evaluate(() => {
          const c = document.querySelector('foliate-view').renderer.getContents()[0];
          return !!c?.overlayer?.element.querySelector('[data-carrel-mark="spoken"] rect');
        }),
      'the highlight',
    );
    await settle();
  };
  await page.waitForTimeout(QUIET_MS + 100); // the page only follows the voice after this
  await highlight();
  // Select a word in the middle of that sentence, as a long press does.
  const word = await page.evaluate(() => {
    const c = document.querySelector('foliate-view').renderer.getContents()[0];
    const t = c.overlayer.element.querySelector('[data-carrel-mark="spoken"] rect');
    const x = +t.getAttribute('x') + Math.min(60, +t.getAttribute('width') / 2);
    const y = +t.getAttribute('y') + +t.getAttribute('height') / 2;
    const r = c.doc.caretRangeFromPoint(x, y);
    const sel = c.doc.getSelection();
    sel.setBaseAndExtent(r.startContainer, r.startOffset, r.startContainer, r.startOffset);
    sel.modify('move', 'backward', 'word');
    sel.modify('extend', 'forward', 'word');
    return sel.toString().trim();
  });
  const selection = await waitFor(
    async () => (await msgs('selection')).findLast((m) => m.text),
    'selection message',
  );
  assert.equal(selection.text, word);
  await send({ type: 'spanAt', locator: { cfi: selection.cfi }, id: 'sel' });
  const found = await waitFor(
    async () => (await msgs('spanAt')).find((m) => m.id === 'sel'),
    'spanAt for the selection',
  );
  assert.equal(found.spanIndex, want, 'the selection starts from its own sentence');

  step('dismissing a selection does nothing else');
  const quiet = [await taps(), (await msgs('readAlongSeek')).length, (await info()).page];
  await page.mouse.click(195, 700);
  await waitFor(async () => (await msgs('selection')).at(-1).text === null, 'selection gone');
  await settle(400);
  assert.deepEqual(
    [await taps(), (await msgs('readAlongSeek')).length, (await info()).page],
    quiet,
  );
  await send({ type: 'clearReadAlong' });

  step('spanOnScreen');
  for (const flow of ['paginated', 'scrolled']) {
    await send({ type: 'setFlow', flow });
    await page.waitForTimeout(QUIET_MS + 100);
    await highlight();
    const shown = async (id) => {
      await send({ type: 'spanOnScreen', spanIndex: want, id });
      return (await waitFor(async () => (await msgs('spanOnScreen')).find((m) => m.id === id), id))
        .onScreen;
    };
    assert.equal(await shown(`${flow}-here`), true);
    await page.evaluate(() => window.carrel.reader.scroll(1, 'page'));
    await page.evaluate(() => window.carrel.reader.scroll(1, 'page'));
    await settle();
    assert.equal(await shown(`${flow}-away`), false);
  }
});
