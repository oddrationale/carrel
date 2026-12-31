// The reader's first move in a chapter is noticed, however the chapter was opened, and opening alone
// reports only where it opened. Run with `node test/scroll.test.mjs`.
//
// A chapter opened at its top doesn't have to be scrolled there. The paginator used to wait for that
// scroll all the same, and took the reader's first one for it: leave then, and the start of the chapter
// was saved as the place.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { findChromium, loadPlaywright, openPage, repo, serve, step } from './harness.mjs';

const { strToU8, zipSync } = createRequire(join(repo, 'apps/server/package.json'))('fflate');

const CHAPTERS = 4;
const all = Array.from({ length: CHAPTERS }, (_, i) => i);
const paragraph = (i, n) =>
  `<p>Chapter ${i}, paragraph ${n}. ${'Some words to read. '.repeat(20)}</p>`;
const chapter = (i) =>
  `<html xmlns="http://www.w3.org/1999/xhtml"><head><title>c</title></head><body><h1>Chapter ${i}</h1>${
    i + 1 < CHAPTERS ? `<p><a id="on" href="c${i + 1}.xhtml">On to the next chapter</a></p>` : ''
  }${Array.from({ length: 30 }, (_, n) => paragraph(i, n)).join('')}</body></html>`;
const book = Buffer.from(
  zipSync(
    Object.fromEntries(
      Object.entries({
        mimetype: 'application/epub+zip',
        'META-INF/container.xml':
          '<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>',
        'book.opf': `<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id">
<metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">x</dc:identifier><dc:title>Scroll</dc:title><dc:language>en</dc:language></metadata>
<manifest>${all.map((i) => `<item id="c${i}" href="c${i}.xhtml" media-type="application/xhtml+xml"/>`).join('')}</manifest>
<spine>${all.map((i) => `<itemref idref="c${i}"/>`).join('')}</spine></package>`,
        ...Object.fromEntries(all.map((i) => [`c${i}.xhtml`, chapter(i)])),
      }).map(([k, v]) => [k, strToU8(v)]),
    ),
  ),
);

const server = await serve({ files: { '/scroll.epub': book } });
const browser = await loadPlaywright().chromium.launch({ executablePath: findChromium() });
const failures = [];

/** Opens the book and waits for it, and for anything opening might still report. */
async function open(flow, start, hit = {}) {
  const opened = await openPage(browser, failures);
  const { page, msgs, waitFor, settle } = opened;
  const from = start ? `&start=${encodeURIComponent(JSON.stringify(start))}` : '';
  await page.goto(
    `${server.base}/reader/reader.html?src=/scroll.epub&flow=${flow}${from}&${new URLSearchParams(hit)}`,
  );
  await waitFor(async () => (await msgs('ready')).length, 'ready');
  // (Longer than the paginator waits for a scroll to end.)
  await settle(600);
  const count = async () => (await msgs('relocate')).length;
  const last = async () => (await msgs('relocate')).at(-1);
  /**
   * The reader's own move, forwards or back: the wheel over scrolling text, a tap near the edge of a page.
   * Returns the place reported for it.
   */
  const read = async (dir, what, pages = flow === 'paginated') => {
    const before = await last();
    if (pages) await page.mouse.click(dir > 0 ? 370 : 20, 420);
    else {
      await page.mouse.move(195, 420);
      await page.mouse.wheel(0, dir * 300);
    }
    const after = await waitFor(
      async () => {
        const r = await last();
        return r.locator.cfi !== before.locator.cfi ? r : null;
      },
      `the new place after ${what}`,
      5000,
    );
    await settle(600);
    assert.equal(after.moved, true, `${what}: reading is a move`);
    return after;
  };
  /** Runs `go`, and checks that all it reports is one place, at the start of chapter `index`. */
  const arrive = async (go, index, what) => {
    const n = await count();
    await go();
    await waitFor(async () => (await count()) > n, `arrival ${what}`);
    await settle(600);
    const places = (await msgs('relocate')).slice(n);
    assert.deepEqual(
      [...new Set(places.map((r) => `${r.sectionIndex} ${r.locator.cfi}`))],
      [`${index} ${places[0].locator.cfi}`],
      `${what} reports only the chapter it opens`,
    );
    assert.ok(
      places.some((r) => r.moved),
      `${what} is a move`,
    );
    return places[0];
  };
  return { ...opened, count, last, read, arrive };
}

try {
  for (const flow of ['scrolled', 'paginated']) {
    step(`${flow}: the first move in a book just opened`);
    const { page, msgs, send, last, read, arrive } = await open(flow);
    const opening = await msgs('relocate');
    assert.equal(new Set(opening.map((r) => r.locator.cfi)).size, 1, 'opening reports one place');
    assert.deepEqual(
      opening.filter((r) => r.moved),
      [],
      'opening isn’t reading',
    );
    const top = await last();
    const first = await read(1, 'opening the book');
    assert.ok(first.fraction > top.fraction, 'and it is further on');

    step(`${flow}: the first move in a chapter from the contents list`);
    const listed = await arrive(() => send({ type: 'goTo', href: 'c1.xhtml' }), 1, 'the contents');
    const moved = await read(1, 'a chapter from the contents list');
    assert.equal(moved.sectionIndex, 1);
    assert.ok(moved.fraction > listed.fraction);
    // Back at the very start is a move like any other.
    const back = await read(-1, 'going back');
    assert.ok(back.fraction < moved.fraction, 'back at the start of the chapter');

    step(`${flow}: the first move in a chapter opened by a link`);
    await arrive(
      () =>
        page.evaluate(() => {
          const [{ doc }] = document.querySelector('foliate-view').renderer.getContents();
          doc.getElementById('on').click();
        }),
      2,
      'a link in the text',
    );
    assert.equal((await read(1, 'a chapter opened by a link')).sectionIndex, 2);

    // Above, the chapter before was scrolled down, which moved the view on the way. From its top, nothing moves.
    step(`${flow}: the same from the contents list, at the top of another chapter`);
    await read(-1, 'going back');
    await arrive(() => send({ type: 'goTo', href: 'c3.xhtml' }), 3, 'the contents, from the top');
    assert.equal((await read(1, 'a chapter from the top of another')).sectionIndex, 3);
    const saved = await last();
    await page.context().close();

    step(`${flow}: the first move after opening at a saved place`);
    for (const place of [saved, listed]) {
      const again = await open(flow, place.locator);
      const cfis = (await again.msgs('relocate')).map((r) => r.locator.cfi);
      assert.deepEqual([...new Set(cfis)], [place.locator.cfi], 'opening reports the saved place');
      assert.equal((await again.last()).moved, false, 'and that isn’t reading');
      await again.read(1, 'opening at a saved place');
      await again.page.context().close();
    }
  }

  for (const flow of ['scrolled', 'paginated']) {
    step(
      `${flow}: quick steps, as of the volume buttons, all count, on over a chapter's end and back`,
    );
    const near = { href: 'c0.xhtml', para: 29 };
    const scroller = (page) =>
      page.evaluate(() => {
        const { start, size } = document.querySelector('foliate-view').renderer;
        return { start, size };
      });
    const walk = async (quick) => {
      const opened = await open(flow, near);
      const { page, send, settle, last } = opened;
      const places = [];
      for (const dir of [1, -1]) {
        for (let i = 0; i < 5; i++) {
          const before = { ...(await scroller(page)), section: (await last()).sectionIndex };
          await send({ type: 'step', dir });
          if (quick) {
            await settle(20);
            continue;
          }
          await settle(900);
          const after = { ...(await scroller(page)), section: (await last()).sectionIndex };
          // Within a chapter the screens overlap, so no line is passed over.
          if (flow === 'scrolled' && after.section === before.section)
            assert.ok(Math.abs(after.start - before.start) < before.size - 30, 'no line skipped');
        }
        if (quick) await settle(3000);
        places.push({ section: (await last()).sectionIndex, ...(await scroller(page)) });
      }
      await page.context().close();
      return places;
    };
    const slow = await walk(false);
    assert.equal(slow[0].section, 1, 'on into the next chapter');
    assert.equal(slow[1].section, 0, 'and back into the one before');
    assert.deepEqual(await walk(true), slow);
  }

  step('a search hit is there to look at; reading on from it is a move');
  {
    const { page, msgs, waitFor, settle, last, read } = await open('scrolled', null, {
      href: 'c2.xhtml',
      q: 'paragraph 20',
    });
    await waitFor(async () => (await msgs('matchResult')).length, 'the hit');
    await settle(600);
    assert.equal((await last()).sectionIndex, 2);
    assert.ok(!(await msgs('relocate')).some((r) => r.moved), 'opening at a hit isn’t reading');
    await read(1, 'reading on from the hit');
    await page.context().close();
  }

  step('a scroll that goes on is reported before it ends, for someone who leaves meanwhile');
  {
    const { page, msgs, count } = await open('scrolled');
    const n = await count();
    await page.mouse.move(195, 420);
    const until = Date.now() + 900;
    while (Date.now() < until) {
      await page.mouse.wheel(0, 30);
      await page.waitForTimeout(40);
    }
    const meanwhile = (await msgs('relocate')).slice(n);
    assert.ok(meanwhile.length >= 1 && meanwhile.length <= 4, `${meanwhile.length} reports`);
    assert.ok(meanwhile.every((r) => r.moved));
    await page.context().close();
  }

  step(
    'a scroll is told at once when the app asks before it leaves, and nothing when there was none',
  );
  {
    const { page, count, send, settle } = await open('scrolled');
    const n = await count();
    await send({ type: 'flush' });
    await settle(50);
    assert.equal(await count(), n, 'nothing was scrolled');
    // Asked at the first scroll event, long before the paginator would tell by itself.
    const told = page.evaluate(
      () =>
        new Promise((done) => {
          const { renderer } = document.querySelector('foliate-view');
          const asked = () => {
            const before = window.__msgs.length;
            window.carrel.handle({ type: 'flush' });
            done(window.__msgs.slice(before));
          };
          renderer.addEventListener('scroll', asked, { once: true });
        }),
    );
    await page.mouse.move(195, 420);
    await page.mouse.wheel(0, 300);
    assert.deepEqual(
      (await told).map((m) => [m.type, m.moved]),
      [['relocate', true]],
    );
    await page.context().close();
  }

  step('from pages to scrolling, larger text and a turned phone: no moves, and then the first one');
  const { page, msgs, count, send, settle, read } = await open('paginated');
  const n = await count();
  await send({ type: 'setFontSize', size: 24 });
  await page.setViewportSize({ width: 840, height: 390 });
  await settle(400);
  await page.setViewportSize({ width: 390, height: 840 });
  await settle(400);
  await send({ type: 'setFlow', flow: 'scrolled' });
  await settle(600);
  const laidOut = (await msgs('relocate')).slice(n);
  assert.ok(laidOut.length > 0, 'the new layouts are reported');
  assert.ok(!laidOut.some((r) => r.moved), 'but not as moves');
  await read(1, 'changing the layout', false);
  await page.context().close();

  assert.deepEqual(failures, [], 'no page errors');
} finally {
  await browser.close();
  server.close();
}
console.log('scroll: all checks passed');
