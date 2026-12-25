// Page-by-page layout, in headless Chromium.
//
//   pnpm --filter @carrel/reader build && node packages/reader/test/pages.test.mjs
//
// Checks: opening with ?flow=paginated; taps at the edges, keys, swipes and the wheel turn exactly one
// page and a tap in the middle is a tap; every page holds whole lines inside its margins; pages run on
// into the next chapter and back to the end of the one before; a jump during a turn arrives; switching to scrolling and back keeps the
// place; two pages side by side on a wide screen. Screenshots: data/reader-shots/pg-*.png.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { shotsDir, step } from './harness.mjs';
import { main } from './pages-setup.mjs';

void main(async ({ page, msgs, waitFor, send, move, settle, info, last, at, taps, chapter }) => {
  step('opens in pages');
  let p = await info();
  const ch1 = p.section;
  assert.equal(p.scrolled, false);
  assert.equal(p.page, 1);
  assert.ok(p.pages > 3, `chapter 1 has ${p.pages} pages`);
  await page.screenshot({ path: join(shotsDir, 'pg-01-first.png') });

  step('edges turn, the middle is a tap');
  const before = await taps();
  await page.mouse.click(370, 420);
  await at(ch1, 2, 'page 2 after a tap on the right');
  await settle(400);
  await page.mouse.click(20, 420);
  await at(ch1, 1, 'page 1 after a tap on the left');
  await settle(400);
  assert.equal(await taps(), before, 'page turns are not taps');
  await page.mouse.click(195, 420);
  await waitFor(async () => (await taps()) === before + 1, 'tap in the middle');
  assert.equal((await info()).page, 1);

  step('two quick taps turn two pages');
  await page.mouse.click(370, 420);
  await page.mouse.click(370, 420);
  await at(ch1, 3, 'page 3');
  await settle(500);
  assert.equal((await info()).page, 3);

  step('whole lines inside the margins, on every page');
  for (let n = 3; n <= p.pages; n++) {
    const i = await at(ch1, n, `page ${n}`);
    assert.ok(i.lines.length, `page ${n} has text`);
    for (const l of i.lines)
      assert.ok(
        l.left >= 20 && l.right <= 372 && l.top >= 14 && l.bottom <= 844 - 14,
        `page ${n}: a line is cut off ${JSON.stringify(l)}`,
      );
    if (n === 4) await page.screenshot({ path: join(shotsDir, 'pg-02-text.png') });
    if (n < p.pages) {
      await page.keyboard.press('ArrowRight');
      await settle(450);
    }
  }

  step('runs on into the next chapter and back');
  await page.mouse.click(370, 420);
  const next = await waitFor(async () => {
    const i = await info();
    // The chapter is there a moment before its first page is in place (page 0 until then).
    return i.section !== ch1 && i.page > 0 ? i : null;
  }, 'chapter 2');
  assert.equal(next.page, 1);
  await settle(400);
  await page.mouse.click(20, 420);
  await at(ch1, p.pages, 'the last page of chapter 1');
  await settle(400);

  step('swipe and wheel');
  const cdp = await page.context().newCDPSession(page);
  const swipe = async (from, to, [up, down] = [400, 400]) => {
    const touch = (type, x, y = up) =>
      cdp.send('Input.dispatchTouchEvent', {
        type,
        touchPoints: type === 'touchEnd' ? [] : [{ x, y }],
      });
    await touch('touchStart', from);
    for (let k = 1; k <= 6; k++) {
      await touch('touchMove', from + ((to - from) * k) / 6, up + ((down - up) * k) / 6);
      await page.waitForTimeout(16);
    }
    await touch('touchEnd');
  };
  await swipe(80, 320);
  await at(ch1, p.pages - 1, 'a swipe right goes back a page');
  await settle(500);
  await page.mouse.move(195, 420);
  for (let k = 0; k < 5; k++) await page.mouse.wheel(0, 40);
  await at(ch1, p.pages, 'one flick of the wheel turns one page');
  await settle(700);
  assert.equal((await info()).page, p.pages);

  step('a finger: a tap in the middle moves nothing, one at the edge turns one page');
  const still = [await taps(), (await msgs('relocate')).length];
  await page.touchscreen.tap(195, 420);
  await waitFor(async () => (await taps()) === still[0] + 1, 'touch tap in the middle');
  await settle(700);
  assert.equal((await msgs('relocate')).length, still[1], 'a tap in the middle reports no move');
  await page.touchscreen.tap(20, 420);
  await at(ch1, p.pages - 1, 'a touch tap on the left');
  await settle(700);
  assert.equal((await info()).page, p.pages - 1);
  await page.touchscreen.tap(370, 420);
  await at(ch1, p.pages, 'a touch tap on the right');
  await settle(700);
  assert.equal((await info()).page, p.pages);

  step('a swipe up or down, or one that is taken back, is no move');
  const told = (await msgs('relocate')).length;
  for (const [from, to, y] of [
    [195, 195, [600, 250]],
    [195, 200, [250, 600]],
    [200, 170, [400, 400]],
  ]) {
    await swipe(from, to, y);
    await settle(700);
    assert.equal((await info()).page, p.pages);
  }
  const since = (await msgs('relocate')).slice(told);
  assert.deepEqual(
    since.filter((m) => m.moved),
    [],
  );
  await swipe(80, 320);
  await at(ch1, p.pages - 1, 'a swipe right');
  await settle(500);
  assert.equal((await last()).moved, true);

  step('a jump while a page still turns lands where it goes');
  await move({ type: 'goTo', fraction: 0.4 });
  const target = (await last()).locator.cfi;
  const there = await info();
  assert.ok(there.section !== ch1 && there.page > 1, 'inside another chapter');
  const right = () => page.mouse.click(370, 420);
  const turns = {
    'a tap': right,
    'two taps': () => right().then(right),
    'a swipe': () => swipe(320, 80),
  };
  for (const [what, turn] of Object.entries(turns)) {
    await move({ type: 'goTo', href: chapter(1) });
    await turn();
    await send({ type: 'goTo', cfi: target });
    await at(there.section, there.page, `the jump after ${what}`);
    await settle(700);
    const now = await info();
    assert.deepEqual(
      [now.section, now.page],
      [there.section, there.page],
      `${what} doesn’t follow`,
    );
    assert.equal((await last()).locator.cfi, target);
  }

  step('scrolling and back keeps the place');
  const place = await last();
  await move({ type: 'setFlow', flow: 'scrolled' });
  assert.equal((await info()).scrolled, true);
  assert.ok(Math.abs((await last()).fraction - place.fraction) < 0.02, 'same place, scrolling');
  await move({ type: 'setFlow', flow: 'paginated' });
  assert.equal((await info()).scrolled, false);
  assert.ok(Math.abs((await last()).fraction - place.fraction) < 0.02, 'same place, in pages');

  step('two pages side by side on a wide screen');
  await page.setViewportSize({ width: 1500, height: 900 });
  await move({ type: 'goTo', href: chapter(3) });
  const wide = await info();
  const mid = 750;
  assert.ok(wide.lines.some((l) => l.right < mid) && wide.lines.some((l) => l.left > mid));
  await page.screenshot({ path: join(shotsDir, 'pg-03-spread.png') });
});
