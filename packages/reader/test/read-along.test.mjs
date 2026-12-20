// Read-along in the standalone reader, in headless Chromium.
//
//   pnpm --filter @carrel/reader build && node packages/reader/test/read-along.test.mjs
//
// Uses Standard Ebooks' Alice's Adventures in Wonderland (from data/sources via
// scripts/fetch-samples.sh, or downloaded into data/test-books/). Checks:
// - paragraph indexing: for every paragraph the server extracts (apps/server/src/worker/epub.ts,
//   imported directly), the reader finds the same text at the same (href, para);
// - a phrase span gets the spoken tint over exactly its text (hit-tested back into the DOM) and the
//   3px accent rule in the left margin beside its lines, and is scrolled into view;
// - highlighting a span in another section goes there; not within 4 s of the reader scrolling;
// - spanAt (bridge) for a section start, a CFI inside a phrase, and the current place;
// - a tap on a paragraph sends readAlongSeek with the span under the finger, not tap;
// - dark and sepia tints, paginated layout, clearReadAlong.
// Screenshots: data/reader-shots/ra-*.png.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  booksDir,
  ensureStandardEbook,
  findChromium,
  loadPlaywright,
  openPage,
  repo,
  serve,
  shotsDir,
  step,
} from './harness.mjs';

const QUIET_MS = 4000;
const strip = (s) => s.replace(/\s+/g, '');

/** What the reader draws for the spoken span right now (iframe coordinates), plus the text under it. */
function spokenInfo() {
  const view = document.querySelector('foliate-view');
  const r = view.renderer;
  const c = r.getContents()[0];
  if (!c) return null;
  const frame = c.doc.defaultView.frameElement.getBoundingClientRect();
  const base = {
    section: c.index,
    start: r.start,
    end: r.end,
    size: r.size,
    scrolled: r.scrolled,
    frame: { left: frame.left, top: frame.top },
    vh: innerHeight,
  };
  const g = c.overlayer?.element.querySelector('[data-carrel-mark="spoken"]');
  if (!g) return { ...base, none: true };
  const box = (e) => ({
    x: +e.getAttribute('x'),
    y: +e.getAttribute('y'),
    w: +e.getAttribute('width'),
    h: +e.getAttribute('height'),
  });
  const tintG = g.querySelector('[data-part="tint"]');
  const ruleG = g.querySelector('[data-part="rule"]');
  const tints = [...tintG.querySelectorAll('rect')].map(box);
  const rules = [...ruleG.querySelectorAll('rect')].map(box);
  const doc = c.doc;
  // Hit-test each tinted line back into the text: from just inside its left edge to just inside its right.
  let text = '';
  for (const t of tints) {
    const a = doc.caretRangeFromPoint(t.x + 3, t.y + t.h / 2);
    const b = doc.caretRangeFromPoint(t.x + t.w - 3, t.y + t.h / 2);
    if (!a || !b) continue;
    const rg = doc.createRange();
    rg.setStart(a.startContainer, a.startOffset);
    rg.setEnd(b.startContainer, b.startOffset);
    text += rg.toString() + ' ';
  }
  const cs = doc.defaultView.getComputedStyle(doc.body);
  return {
    ...base,
    tints,
    rules,
    text,
    fill: tintG.getAttribute('fill'),
    blend: tintG.style.mixBlendMode,
    ruleFill: ruleG.getAttribute('fill'),
    textLeft: doc.body.getBoundingClientRect().left + parseFloat(cs.paddingLeft),
    lineHeight: parseFloat(cs.lineHeight),
  };
}

async function main() {
  const file = await ensureStandardEbook(
    'lewis-carroll/alices-adventures-in-wonderland/john-tenniel',
  );
  const { parseEpub } = await import(join(repo, 'apps/server/src/worker/epub.ts'));
  const { segments } = parseEpub(new Uint8Array(readFileSync(join(booksDir, file))));
  const seg = (re, para) => segments.find((s) => re.test(s.spineHref) && s.para === para);

  const server = await serve();
  const { chromium } = loadPlaywright();
  const browser = await chromium.launch({ executablePath: findChromium(), headless: true });
  const failures = [];
  try {
    const { page, msgs, waitFor, send, settle } = await openPage(browser, failures);
    const info = () => page.evaluate(spokenInfo);
    const lastRelocate = async () => (await msgs('relocate')).at(-1);
    await page.goto(
      `${server.base}/reader/reader.html?src=${encodeURIComponent(`../books/${file}`)}&edition=e1&theme=light`,
    );
    await waitFor(async () => (await msgs('ready')).length, 'ready');
    await settle();

    // 1. Paragraph indexing matches the server, for the whole book.
    step(`paragraph indexing vs the server (${segments.length} paragraphs)`);
    const mismatches = await page.evaluate(
      async (segs) => {
        const ra = window.carrel.reader.readAlong;
        ra.setSpans(
          segs.map((s) => ({ href: s.spineHref, para: s.para, startMs: 0, endMs: 0 })),
          'paragraph',
        );
        const bad = [];
        for (let i = 0; i < segs.length; i++) {
          const t = await ra.textOf(i);
          if (t?.slice(0, 20000) !== segs[i].text)
            bad.push({
              href: segs[i].spineHref,
              para: segs[i].para,
              server: segs[i].text.slice(0, 80),
              reader: t?.slice(0, 80) ?? null,
            });
        }
        ra.clear();
        return bad;
      },
      segments.map((s) => ({ spineHref: s.spineHref, para: s.para, text: s.text })),
    );
    assert.deepEqual(
      mismatches.slice(0, 5),
      [],
      `${mismatches.length} paragraph(s) differ from the server`,
    );

    // 2. Spans: chapter 1 ¶2 whole, ¶3 as phrases (split at commas/semicolons, like ElevenLabs
    // phrases), ¶4 and ¶5 whole; chapter 2 ¶2 whole and a phrase of ¶3.
    const ch1 = /chapter-1\.xhtml$/;
    const ch2 = /chapter-2\.xhtml$/;
    const p3 = seg(ch1, 3);
    const phrases = [];
    {
      const cuts = [...p3.text.matchAll(/[,;] /g)].map((m) => m.index + 1);
      assert.ok(cuts.length >= 2, 'chapter 1 ¶3 has two commas');
      const pick = cuts.slice(-2); // three phrases
      let at = 0;
      for (const c of [...pick, p3.text.length]) {
        phrases.push([at, c]);
        at = c + 1; // skip the space
      }
    }
    let ms = 0;
    const timed = (s) => ({ ...s, startMs: ms, endMs: (ms += 3000) });
    const spans = [
      timed({ href: seg(ch1, 2).spineHref, para: 2 }),
      ...phrases.map(([start, end]) => timed({ href: p3.spineHref, para: 3, start, end })),
      timed({ href: p3.spineHref, para: 4 }),
      timed({ href: p3.spineHref, para: 5 }),
      timed({ href: seg(ch2, 2).spineHref, para: 2 }),
    ];
    const ch2p3 = seg(ch2, 3);
    const c2cut = ch2p3.text.search(/[,;] /) + 2;
    assert.ok(c2cut > 2, 'chapter 2 ¶3 has a comma');
    const c2end = ch2p3.text.slice(c2cut).search(/[,;.!?]/);
    spans.push(
      timed({
        href: ch2p3.spineHref,
        para: 3,
        start: c2cut,
        end: c2end < 0 ? undefined : c2cut + c2end + 1,
      }),
    );
    const PH = [1, 2, 3]; // phrase spans of ch1 ¶3
    const P4 = 4;
    const P5 = 5;
    const C2P2 = 6;
    const C2PH = 7;
    const expected = (i) => {
      const s = spans[i];
      const t = segments.find((x) => x.spineHref === s.href && x.para === s.para).text;
      return t.slice(s.start ?? 0, s.end ?? t.length);
    };
    console.log(
      '  phrases:',
      [...PH, C2PH].map((i) => JSON.stringify(expected(i).slice(0, 40))).join(' | '),
    );
    await send({ type: 'setSpans', spans, granularity: 'phrase' });

    const assertSpoken = (got, i, what) => {
      assert.ok(got && !got.none, `${what}: nothing highlighted`);
      assert.equal(strip(got.text), strip(expected(i)), `${what}: the tint covers other text`);
    };
    const waitSpoken = (section, what) =>
      waitFor(async () => {
        const g = await info();
        return g && !g.none && (section == null || g.section === section) ? g : null;
      }, what);

    // 3. Highlight the middle phrase: the reader goes to chapter 1 and keeps the phrase in view.
    step('highlight a phrase (light)');
    await send({ type: 'highlight', spanIndex: PH[1] });
    let got = await waitSpoken(null, 'spoken highlight');
    await settle();
    got = await info();
    const ch1Section = got.section;
    assertSpoken(got, PH[1], 'phrase');
    assert.equal(got.fill, '#d1f0e5');
    assert.equal(got.blend, 'multiply');
    assert.equal(got.ruleFill, '#1d6b57');
    // Tint: one rect per line, each the text box + 2px (≈ the 28px line).
    assert.ok(got.tints.length >= 2, `phrase spans ${got.tints.length} line(s)`);
    for (const t of got.tints)
      assert.ok(t.h > 22 && t.h <= got.lineHeight + 4, `tint height ${t.h}`);
    // Rule: 3px, 14px left of the text column, from the first tinted line to the last.
    assert.equal(got.rules.length, 1);
    const [rule] = got.rules;
    assert.equal(rule.w, 3);
    assert.ok(
      Math.abs(rule.x - (got.textLeft - 14)) < 0.5,
      `rule x ${rule.x} vs text left ${got.textLeft}`,
    );
    const top = Math.min(...got.tints.map((t) => t.y));
    const bottom = Math.max(...got.tints.map((t) => t.y + t.h));
    assert.ok(rule.y >= top && rule.y <= top + 6, `rule top ${rule.y} vs tint top ${top}`);
    assert.ok(
      rule.y + rule.h <= bottom && rule.y + rule.h >= bottom - 6,
      'rule ends with the last line',
    );
    // In view, in the comfortable band.
    const yOnScreen = got.frame.top + top;
    assert.ok(
      yOnScreen > got.vh * 0.2 && yOnScreen < got.vh * 0.75,
      `phrase at ${Math.round(yOnScreen)}px of ${got.vh}`,
    );
    const shotPhrase = join(shotsDir, 'ra-01-phrase-light.png');
    await page.screenshot({ path: shotPhrase });

    // 4. Next phrase: same paragraph, the page doesn't jump.
    step('next phrase');
    const before = got.start;
    await send({ type: 'highlight', spanIndex: PH[2] });
    await page.waitForTimeout(400);
    got = await info();
    assertSpoken(got, PH[2], 'next phrase');
    assert.equal(got.start, before, 'no scroll for the next phrase on screen');

    // 5. Tap → readAlongSeek (span under the finger), not tap.
    step('tap to seek');
    /** Page coordinates of a span's first tinted line, as the page is scrolled now. */
    const centre = async (g) => {
      const now = await info();
      const t = g.tints[0];
      const xy = [now.frame.left + t.x + Math.min(40, t.w / 2), now.frame.top + t.y + t.h / 2];
      assert.ok(xy[1] > 0 && xy[1] < now.vh, `tap target on screen (${Math.round(xy[1])})`);
      return xy;
    };
    await send({ type: 'highlight', spanIndex: PH[0] });
    await page.waitForTimeout(300);
    const phrase0 = await info();
    assertSpoken(phrase0, PH[0], 'first phrase');
    await send({ type: 'highlight', spanIndex: P4 });
    await page.waitForTimeout(300);
    const para4 = await info();
    assertSpoken(para4, P4, 'paragraph 4');
    await send({ type: 'highlight', spanIndex: PH[2] });
    await page.waitForTimeout(300);
    const taps = (await msgs('tap')).length;
    await page.mouse.click(...(await centre(phrase0)));
    let seek = await waitFor(async () => (await msgs('readAlongSeek'))[0], 'readAlongSeek');
    assert.equal(seek.spanIndex, PH[0], 'tap on the first phrase seeks to it');
    await page.mouse.click(...(await centre(para4)));
    seek = await waitFor(async () => (await msgs('readAlongSeek'))[1], 'second readAlongSeek');
    assert.equal(seek.spanIndex, P4, 'tap on paragraph 4 seeks to it');
    assert.equal((await msgs('tap')).length, taps, 'a seek is not also a tap');

    // 6. spanAt.
    step('spanAt');
    const spanAt = async (locator, id) => {
      await send({ type: 'spanAt', locator, id });
      return (
        await waitFor(async () => (await msgs('spanAt')).find((m) => m.id === id), `spanAt ${id}`)
      ).spanIndex;
    };
    assert.equal(await spanAt({ href: spans[0].href }, 'start'), 0, 'chapter start → first span');
    await send({ type: 'search', query: expected(PH[1]).split(' ').slice(2, 7).join(' ') });
    const [results] = await waitFor(
      async () => {
        const r = await msgs('searchResults');
        return r.length ? r : null;
      },
      'searchResults',
      60000,
    );
    const hit = results.hits.find((h) => ch1.test(h.href));
    assert.ok(hit, 'search hit in chapter 1');
    assert.equal(await spanAt(hit.cfi, 'inside'), PH[1], 'a CFI inside a phrase → that phrase');
    assert.equal(
      await spanAt({ href: seg(ch2, 0).spineHref }, 'ch2'),
      C2P2,
      'chapter 2 start → its first span',
    );
    assert.equal(
      await spanAt({ href: p3.spineHref, para: 4 }, 'para'),
      P4,
      'href + para → that paragraph',
    );
    assert.equal(
      await spanAt({ href: p3.spineHref, para: 3 }, 'para3'),
      PH[0],
      'href + para → its first phrase',
    );
    const relCurrent = await lastRelocate();
    const cur = await spanAt(null, 'current');
    assert.ok(cur != null && cur <= P4, `current place (${relCurrent.chapterLabel}) → span ${cur}`);

    // 7. A span in another section: the reader goes there.
    step('highlight in chapter 2');
    await send({ type: 'highlight', spanIndex: C2PH });
    got = await waitSpoken(null, 'chapter 2 highlight');
    got = await waitFor(async () => {
      const g = await info();
      return g && !g.none && g.section !== ch1Section ? g : null;
    }, 'chapter 2 section');
    await settle();
    got = await info();
    assertSpoken(got, C2PH, 'chapter 2 phrase');
    await page.screenshot({ path: join(shotsDir, 'ra-02-other-section.png') });

    // 8. Within 4 s of the reader scrolling, the page doesn't follow; afterwards it does.
    step('reader scrolls: page holds still for 4 s');
    const ch2Section = got.section;
    await page.mouse.move(195, 400);
    await page.mouse.wheel(0, 200);
    const scrolledAt = Date.now();
    await page.waitForTimeout(400);
    await send({ type: 'highlight', spanIndex: P5 });
    await page.waitForTimeout(800);
    got = await info();
    assert.equal(got.section, ch2Section, 'stayed in chapter 2');
    assert.ok(got.none, 'chapter 1 span not drawn in chapter 2');
    await page.waitForTimeout(Math.max(0, QUIET_MS + 200 - (Date.now() - scrolledAt)));
    await send({ type: 'highlight', spanIndex: P5 });
    got = await waitSpoken(ch1Section, 'back in chapter 1');
    await settle(300);
    assertSpoken(await info(), P5, 'paragraph 5');

    // 9. Themes.
    step('dark and sepia');
    await send({ type: 'highlight', spanIndex: PH[1] });
    await page.waitForTimeout(300);
    await send({ type: 'setTheme', theme: 'dark' });
    await settle(400);
    got = await info();
    assertSpoken(got, PH[1], 'dark');
    assert.equal(got.fill, '#0f3d2e');
    assert.equal(got.blend, 'screen');
    assert.equal(got.ruleFill, '#5fc7a8');
    await page.screenshot({ path: join(shotsDir, 'ra-03-phrase-dark.png') });
    await send({ type: 'setTheme', theme: 'sepia' });
    await settle(400);
    got = await info();
    assertSpoken(got, PH[1], 'sepia');
    assert.equal(got.blend, 'multiply');
    await page.screenshot({ path: join(shotsDir, 'ra-04-phrase-sepia.png') });
    await send({ type: 'setTheme', theme: 'light' });

    // 10. Paginated layout (foliate's own; Carrel uses scrolled, but read-along must not depend on it).
    step('paginated');
    await page.evaluate(() => {
      const r = document.querySelector('foliate-view').renderer;
      r.setAttribute('gap', '12%');
      r.setAttribute('flow', 'paginated');
    });
    await settle();
    for (const i of [P4, P5, PH[0]]) {
      await send({ type: 'highlight', spanIndex: i });
      await page.waitForTimeout(500);
      got = await info();
      assert.equal(got.scrolled, false);
      assertSpoken(got, i, `paginated span ${i}`);
      const pageLeft = got.start - got.size;
      const onPage = got.tints.filter(
        (t) => t.x + 2 >= pageLeft - 1 && t.x + 2 < pageLeft + got.size,
      );
      assert.ok(onPage.length, `paginated span ${i} is on the current page`);
      for (const r of got.rules) {
        const col = got.tints.find((t) => t.y + 2 >= r.y - 6 && Math.abs(t.x - r.x) < got.size / 2);
        assert.ok(
          col && r.x < col.x,
          `paginated rule left of its column's text (${r.x} vs ${col?.x})`,
        );
      }
    }
    await page.screenshot({ path: join(shotsDir, 'ra-05-paginated.png') });
    await page.evaluate(() => {
      const r = document.querySelector('foliate-view').renderer;
      r.setAttribute('gap', '0%');
      r.setAttribute('flow', 'scrolled');
    });
    await settle();

    // 11. clearReadAlong: no highlight, taps are taps.
    step('clearReadAlong');
    await send({ type: 'highlight', spanIndex: P4 });
    await page.waitForTimeout(500);
    const p4 = await info();
    assertSpoken(p4, P4, 'paragraph 4 again');
    await send({ type: 'clearReadAlong' });
    await page.waitForTimeout(200);
    assert.ok((await info()).none, 'cleared');
    const seeks = (await msgs('readAlongSeek')).length;
    const tapsBefore = (await msgs('tap')).length;
    await page.mouse.click(...(await centre(p4)));
    await waitFor(async () => (await msgs('tap')).length > tapsBefore, 'tap after clear');
    assert.equal((await msgs('readAlongSeek')).length, seeks, 'no seek after clear');

    const errors = await msgs('error');
    assert.equal(errors.length, 0, `bridge errors: ${JSON.stringify(errors)}`);
    console.log(`ok — screenshots in ${shotsDir} (phrase: ${shotPhrase})`);
  } finally {
    await browser.close();
    server.close();
  }
  if (failures.length) throw new Error(failures.join('\n'));
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
