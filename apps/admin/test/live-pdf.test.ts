import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { chromium, type Browser, type Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vite-plus/test';
import { pdf } from '../src/live/walk.js';

// The full browser, like the reader's tests: CI doesn't install the smaller headless one.
const CHROMIUM = process.env.CHROMIUM || chromium.executablePath();

/** Stands in for the PDF reader: as much of its page as the check looks at. The id in the address says how it is. */
const READER = `<!doctype html><meta charset="utf-8"><style>
  .carrel-pdf { position: relative; height: 600px; overflow: auto }
  .page { height: 800px; margin-bottom: 10px }
  canvas { width: 100%; height: 100% }
</style><main></main><footer data-testid="reader-footer"></footer><script>
const how = location.pathname.split('/').pop();
const main = document.querySelector('main');
const says = {
  locked: 'This PDF is locked with a password, and Carrel can’t open those.',
  damaged: 'The file is damaged, or it isn’t really a PDF.',
  away: 'The server couldn’t be reached.',
}[how];
if (says) main.innerHTML = '<div role="alert"><p>This book couldn’t be opened</p><p>' + says + '</p></div>';
else {
  const box = document.createElement('div');
  box.className = 'carrel-pdf';
  const count = how === 'single' ? 1 : 6;
  if (how === 'single') box.style.height = '900px';
  for (let n = 1; n <= count; n++) {
    const page = document.createElement('div');
    page.className = 'page';
    if (how !== 'undrawn' || n === 1) {
      const canvas = document.createElement('canvas');
      canvas.width = 600; canvas.height = 800;
      const paint = canvas.getContext('2d');
      paint.fillStyle = '#fff'; paint.fillRect(0, 0, 600, 800);
      paint.fillStyle = '#222';
      if (how !== 'empty' && !(how === 'title' && n < 4)) paint.fillText('A line of text', 80, 90);
      page.append(canvas);
    }
    box.append(page);
  }
  main.append(box);
  const tell = () => {
    const n = Math.floor(box.scrollTop / 810) + 1;
    document.querySelector('footer').textContent = 'Page ' + n + ' of ' + count + ' · ' +
      Math.round((100 * box.scrollTop) / box.scrollHeight) + '% of book';
  };
  box.onscroll = tell;
  tell();
  onkeydown = (e) => {
    if (e.key === 'PageDown' && how !== 'stuck') box.scrollBy({ top: 540, behavior: 'smooth' });
  };
}
</script>`;

describe.concurrent('looking at a PDF', { timeout: 30_000 }, () => {
  let server: Server;
  let base: string;
  let browser: Browser;
  const asked: string[] = [];
  beforeAll(async () => {
    server = createServer((req, res) => {
      asked.push(req.url!);
      res.writeHead(200, { 'content-type': 'text/html' }).end(READER);
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    browser = await chromium.launch({ executablePath: CHROMIUM });
  });
  afterAll(async () => {
    await browser.close();
    server.close();
  });
  const look = async (how: string) => {
    const page: Page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    try {
      return await pdf(page, base, how, 3);
    } finally {
      await page.close();
    }
  };

  it('passes when pages are drawn and move on, from the first page and not the owner’s', async () => {
    expect(await look('fine')).toEqual({});
    expect(asked).toContain(`/read/fine?href=${encodeURIComponent('#page=1')}`);
  });
  it('reads on past empty first pages', async () => {
    expect(await look('title')).toEqual({});
  });
  it('goes on to another for a file that can’t show whether the reader works', async () => {
    expect(await look('locked')).toEqual({ skip: 'is locked' });
    expect(await look('single')).toEqual({ skip: 'fits on one screen' });
    // This can also be the reader: at least one PDF has to open then.
    expect(await look('damaged')).toMatchObject({ broken: true });
  });
  it.each([
    ['empty', 'The pages are empty.'],
    ['stuck', 'It didn’t scroll.'],
    ['undrawn', 'pages on the screen were drawn'],
    ['away', 'The server couldn’t be reached.'],
  ])('fails when it is %s', async (how, why) => {
    await expect(look(how)).rejects.toThrow(why);
  });
});
