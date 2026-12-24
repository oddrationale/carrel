// Books that try to do more than be read, and links to books that aren't the server's. Run with `node test/hostile.test.mjs`.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { findChromium, loadPlaywright, openPage, pkg, repo, serve, step } from './harness.mjs';

const { strToU8, zipSync } = createRequire(join(repo, 'apps/server/package.json'))('fflate');

const TYPES = {
  css: 'text/css',
  svg: 'image/svg+xml',
  js: 'text/javascript',
  woff2: 'font/woff2',
  wav: 'audio/wav',
};

/** An EPUB with these chapters (head and body of each). */
function makeBook(chapters, { fixed = false, extra = {} } = {}) {
  const files = {
    mimetype: 'application/epub+zip',
    'META-INF/container.xml':
      '<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>',
    'book.opf': `<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id">
<metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">x</dc:identifier><dc:title>Hostile</dc:title><dc:language>en</dc:language>
${fixed ? '<meta property="rendition:layout">pre-paginated</meta>' : ''}</metadata>
<manifest>${Object.keys(extra)
      .map((f, i) => `<item id="x${i}" href="${f}" media-type="${TYPES[f.split('.').at(-1)]}"/>`)
      .join(
        '',
      )}${chapters.map((_, i) => `<item id="c${i}" href="c${i}.xhtml" media-type="${chapters[i].type ?? 'application/xhtml+xml'}"/>`).join('')}</manifest>
<spine>${chapters.map((_, i) => `<itemref idref="c${i}"/>`).join('')}</spine></package>`,
  };
  for (const [i, c] of chapters.entries())
    files[`c${i}.xhtml`] =
      `<html xmlns="http://www.w3.org/1999/xhtml"><head><title>c</title><meta name="viewport" content="width=600, height=800"/>${c.head ?? ''}</head><body>${c.body}</body></html>`;
  Object.assign(files, extra);
  const bytes = (v) => (typeof v === 'string' ? strToU8(v) : new Uint8Array(v));
  return Buffer.from(
    zipSync(Object.fromEntries(Object.entries(files).map(([k, v]) => [k, bytes(v)]))),
  );
}

const PLAIN = '<p>Just a chapter.</p>';

/** Where the book's frame is now, and what it shows. */
const frameNow = (page) =>
  page.evaluate(() => {
    const c = document.querySelector('foliate-view')?.renderer?.getContents()[0];
    return { url: c?.doc?.location.href ?? '', text: c?.doc?.body?.textContent ?? '' };
  });

/** A tenth of a second of silence. */
function silence() {
  const wav = Buffer.alloc(44 + 1600);
  wav.write('RIFF', 0);
  wav.writeUInt32LE(36 + 1600, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  for (const [at, v] of [
    [20, 1],
    [22, 1],
    [32, 2],
    [34, 16],
  ])
    wav.writeUInt16LE(v, at);
  wav.writeUInt32LE(8000, 24);
  wav.writeUInt32LE(16000, 28);
  wav.write('data', 36);
  wav.writeUInt32LE(1600, 40);
  return wav;
}

const FONT = 'Literata-Latin-Italic.woff2';
const PICTURE =
  '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><rect width="40" height="40"/></svg>';

/** A book that asks another server for everything a page can, beside what it brings itself. */
const curiousBook = (out, fixed) =>
  makeBook(
    [
      {
        head: `<link rel="stylesheet" href="own.css"/><link rel="stylesheet" href="${out}/linked.css"/>
<style>@import url(${out}/imported.css); .own { background: url(${out}/background.png) }</style>
<script>top.scriptRan = 'inline'</script><script src="own.js"></script><script src="${out}/remote.js"></script>`,
        body: `<p class="own">A chapter that looks like any other.</p>
<img id="own" alt="" src="own.svg"/><audio id="sound" preload="auto" src="own.wav"></audio>
<img alt="" src="${out}/picture.png" onerror="top.scriptRan = 'handler'"/>
<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"><image href="${out}/drawn.png" width="9" height="9"/></svg>
<p style="font-family: Remote">Text in a remote font.</p>
<iframe src="${out}/frame.html"></iframe>
<object data="${out}/object.svg" type="image/svg+xml"></object><embed src="${out}/embed.svg"/>
<video preload="auto" src="${out}/film.mp4" poster="${out}/poster.png"></video><audio preload="auto" src="${out}/sound.mp3"></audio>`,
      },
    ],
    {
      fixed,
      extra: {
        'own.css': `@font-face { font-family: Own; src: url(own.woff2) }
@font-face { font-family: Remote; src: url(${out}/font.woff2) }
.own { font-family: Own; border-top: 3px solid }`,
        'own.js': "top.scriptRan = 'from the book'",
        'own.svg': PICTURE,
        'own.wav': silence(),
        'own.woff2': readFileSync(join(pkg, 'dist/fonts', FONT)),
      },
    },
  );

/** The content policy: a book shows what it brings, and reaches nothing else. */
async function checkCuriousBooks(browser) {
  const elsewhere = await serve({ headers: { 'access-control-allow-origin': '*' }, policy: null });
  const files = {
    '/curious.epub': curiousBook(elsewhere.base),
    '/curious-fixed.epub': curiousBook(elsewhere.base, true),
  };
  const guarded = await serve({ files });
  const open = await serve({ files, policy: null });
  const failures = [];
  const { page, msgs, waitFor, settle } = await openPage(browser, failures);
  const read = async (server, flow, book = 'curious') => {
    elsewhere.requests.length = 0;
    await page.goto(`${server.base}/reader/reader.html?src=/${book}.epub&flow=${flow}`);
    await waitFor(async () => (await msgs('ready')).length, 'ready');
    await settle(1000);
    return page.evaluate(async () => {
      const { doc } = document.querySelector('foliate-view').renderer.getContents()[0];
      const own = doc.querySelector('.own');
      return {
        picture: doc.querySelector('#own').naturalWidth,
        sound: doc.querySelector('#sound').readyState > 0,
        border: doc.defaultView.getComputedStyle(own).borderTopWidth,
        font: [...doc.fonts].find((f) => /Own/.test(f.family))?.status,
        script: window.scriptRan ?? null,
      };
    });
  };
  const brought = { picture: 40, sound: true, border: '3px', font: 'loaded' };
  try {
    for (const flow of ['paginated', 'scrolled']) {
      step(`a book reaches no other server, and shows all it brings (${flow})`);
      assert.deepEqual(await read(guarded, flow), { ...brought, script: null });
      assert.deepEqual(elsewhere.requests, []);
    }
    step('nor does one with a fixed layout');
    assert.deepEqual(await read(guarded, 'scrolled', 'curious-fixed'), {
      ...brought,
      script: null,
    });
    assert.deepEqual(elsewhere.requests, []);
    step('(and without the policy it would)');
    assert.ok((await read(open, 'scrolled', 'curious-fixed')).script, 'its scripts run');
    assert.ok(elsewhere.requests.includes('/picture.png'), 'and it reaches the other server');
    const { script } = await read(open, 'scrolled');
    assert.ok(script, 'its scripts run');
    for (const f of [
      'linked.css',
      'imported.css',
      'background.png',
      'remote.js',
      'picture.png',
      'drawn.png',
      'font.woff2',
      'frame.html',
      'object.svg',
      'embed.svg',
      'film.mp4',
      'poster.png',
      'sound.mp3',
    ])
      assert.ok(elsewhere.requests.includes(`/${f}`), `${f} was asked for`);
  } finally {
    await page.close();
    for (const s of [guarded, open, elsewhere]) s.close();
  }
  assert.deepEqual(failures, []);
}

async function checkHostileBooks(browser) {
  const elsewhere = await serve({
    files: { '/book.epub': makeBook([{ body: PLAIN }]), '/page.html': '<p>Sign in again</p>' },
    headers: { 'access-control-allow-origin': '*' },
    policy: null,
  });
  const refresh = `<META HTTP-EQUIV="Refresh" content="0;url=${elsewhere.base}/page.html"/>`;
  const escaped = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
  const chapters = [
    { head: refresh.toLowerCase(), body: PLAIN },
    // Not valid XHTML, so it's read as HTML, where capitals count too.
    { body: `<p>Second.</p><div>${refresh}<br></div>` },
    // XHTML under its other names, and a page inside the page.
    { type: 'application/xml', head: refresh.toLowerCase(), body: '<p>Third.</p>' },
    { type: 'text/xml', head: refresh.toLowerCase(), body: '<p>Fourth.</p>' },
    { body: `<p>Fifth.</p><iframe srcdoc="${escaped(refresh)}"></iframe>` },
    {
      body: `<p>Sixth.</p><iframe srcdoc="${escaped(refresh).replace('HTTP', '&amp;#72;TTP')}"></iframe>`,
    },
  ];
  // Without the content policy, which would stop these too.
  const server = await serve({
    policy: null,
    files: {
      '/own.epub': makeBook([{ body: PLAIN }]),
      '/refresh.epub': makeBook(chapters),
      '/refresh-fixed.epub': makeBook(chapters, { fixed: true }),
    },
  });
  const failures = [];
  const { page, msgs, waitFor, send, settle } = await openPage(browser, failures);
  const open = (src, extra = '') =>
    page.goto(`${server.base}/reader/reader.html?src=${encodeURIComponent(src)}${extra}`);
  const isReady = () => waitFor(async () => (await msgs('ready')).length, 'ready');
  try {
    step('only opens books from its own server');
    const { host } = new URL(server.base);
    for (const src of [
      `${elsewhere.base}/book.epub`,
      `${elsewhere.base.replace('http:', '')}/book.epub`,
      `\\\\${new URL(elsewhere.base).host}\\book.epub`,
      `blob:${server.base}/0b0b0b0b-0000-4000-8000-000000000000`,
      'data:application/epub+zip;base64,UEsFBgAAAAAAAAAAAAAAAAAAAAAAAA==',
      `http://reader:secret@${host}/own.epub`,
      `https://${host}/own.epub`,
      'http://',
    ]) {
      await open(src);
      const [error] = await waitFor(async () => {
        const e = await msgs('error');
        return e.length ? e : null;
      }, `a refusal of ${src}`);
      assert.equal(error.message, 'The book is on another server', src);
    }
    assert.deepEqual(elsewhere.requests, [], 'nothing was asked of the other server');

    step('sends a link’s key as a header, so the book’s address stays the same');
    const asked = page.waitForRequest((r) => r.url().includes('/own.epub'));
    await open(`${server.base}/own.epub?k=the.key-1&v=2`);
    const request = await asked;
    assert.equal(request.url(), `${server.base}/own.epub?v=2`);
    assert.equal((await request.allHeaders())['x-carrel-link'], 'the.key-1');
    await isReady();

    // As Android apps from before links send it, and the shorter forms.
    for (const [src, extra] of [
      [`${server.base}/own.epub?t=abc%2B1`, ''],
      ['/own.epub', '&t=abc'],
      ['../own.epub', ''],
    ]) {
      await open(src, extra);
      await isReady();
    }

    for (const [name, flow] of [
      ['refresh', 'scrolled'],
      ['refresh', 'paginated'],
      ['refresh-fixed', 'scrolled'],
    ]) {
      step(`a page refresh in a book does nothing (${name}, ${flow})`);
      await open(`/${name}.epub`, `&flow=${flow}`);
      await isReady();
      const texts = ['Just a chapter.', 'Second.', 'Third.', 'Fourth.', 'Fifth.', 'Sixth.'];
      for (const [i, text] of texts.entries()) {
        await send({ type: 'goTo', href: `c${i}.xhtml` });
        await settle();
        const f = await frameNow(page);
        assert.match(f.url, /^blob:/);
        assert.ok(f.text.includes(text), `${name} ${flow}: ${JSON.stringify(f)}`);
      }
    }
    assert.deepEqual(elsewhere.requests, [], 'the other server saw nothing');
  } finally {
    await page.close();
    server.close();
    elsewhere.close();
  }
  assert.deepEqual(failures, []);
}

async function main() {
  const { chromium } = loadPlaywright();
  const browser = await chromium.launch({ executablePath: findChromium(), headless: true });
  try {
    await checkHostileBooks(browser);
    await checkCuriousBooks(browser);
  } finally {
    await browser.close();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
