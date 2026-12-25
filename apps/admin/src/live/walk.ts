/** The pages a live check opens, each in a tab of its own. Everything goes through `base`. */
import type { Browser, ConsoleMessage, Page } from 'playwright-core';
import { REFUSED } from './guard.js';
import { Requests } from './requests.js';

export interface TabResult {
  name: string;
  ok: boolean;
  detail: string;
  ms: number;
}

export interface WalkOptions {
  browser: Browser;
  /** The server as the browser sees it: the guard's address. */
  base: string;
  /** Saves a screenshot under this name. */
  shot: (page: Page, name: string) => Promise<void>;
}

/** Console and page errors by tab, without the ones that come from the guard's own refusals. */
export class Problems {
  readonly all: { tab: string; text: string }[] = [];

  watch(page: Page, tab: string, expected: (m: ConsoleMessage) => boolean = () => false) {
    page.on('pageerror', (e) => this.all.push({ tab, text: `page error: ${e.message}` }));
    page.on('console', (m) => {
      if (m.type() !== 'error' || isRefusal(m.text()) || expected(m)) return;
      this.all.push({ tab, text: `console: ${m.text()}` });
    });
  }
}

/** "Failed to load resource: the server responded with a status of 423 (Locked)" */
export const isRefusal = (text: string) =>
  new RegExp(`^Failed to load resource: .*\\bstatus of ${REFUSED}\\b`).test(text);

/** Opens a tab, does something in it, takes a screenshot, and always closes it. */
export async function inTab(
  { browser, base, shot }: WalkOptions,
  problems: Problems,
  name: string,
  fn: (page: Page) => Promise<string>,
  expected?: (m: ConsoleMessage) => boolean,
): Promise<TabResult> {
  const started = Date.now();
  const done = (ok: boolean, detail: string) => ({ name, ok, detail, ms: Date.now() - started });
  // A context each: the tabs don't share audio, settings or the browser's connections per address.
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(15_000);
    problems.watch(page, name, expected);
    const requests = new Requests(page, base);
    try {
      const detail = await fn(page);
      await shot(page, name);
      return done(true, detail);
    } catch (e) {
      const asked = String(requests); // before the screenshot, which takes a moment
      await shot(page, name).catch(() => {});
      return done(false, `${firstLine(e)} ${asked}`);
    } finally {
      // Closing is part of the check: this is when the web app saves the place.
      await page.close();
    }
  } catch (e) {
    return done(false, firstLine(e));
  } finally {
    await context.close().catch(() => {});
  }
}

export const firstLine = (e: unknown) =>
  (e instanceof Error ? e.message : String(e)).split('\n')[0]!.slice(0, 300);

function must(ok: unknown, message: string): asserts ok {
  if (!ok) throw new Error(message);
}

export async function signInAndLibrary(
  page: Page,
  base: string,
  /** Null when the guard has a session already. */
  login: { email: string; password: string } | null,
): Promise<string> {
  await page.goto(`${base}/`);
  if (login) {
    await page.fill('#email', login.email);
    await page.fill('#password', login.password);
    await page.click('button[type=submit]');
    const alert = page.getByRole('alert').first();
    await Promise.race([
      page.waitForURL((u) => u.pathname === '/'),
      alert.waitFor().then(async () => {
        throw new Error(`Signing in failed: ${await alert.innerText()}`);
      }),
    ]);
  }
  const tiles = page.locator('.cv-slot');
  await tiles.first().waitFor();
  const covers = () =>
    page.evaluate(() => {
      const images = Array.from(document.querySelectorAll<HTMLImageElement>('.cv-slot img')).filter(
        (i) => {
          const b = i.getBoundingClientRect();
          return b.width > 0 && b.top < innerHeight && b.bottom > 0 && b.left < innerWidth;
        },
      );
      return {
        images: images.length,
        loaded: images.filter((i) => i.complete && i.naturalWidth > 0).length,
      };
    });
  let seen = await covers();
  for (let i = 0; i < 75 && (!seen.images || seen.loaded < seen.images); i++) {
    await page.waitForTimeout(200);
    seen = await covers();
  }
  must(seen.images > 0, 'No covers on the screen.');
  must(
    seen.loaded === seen.images,
    `${seen.images - seen.loaded} of ${seen.images} covers didn’t load.`,
  );
  return `${seen.loaded} covers on the screen`;
}

export async function bookPage(
  page: Page,
  base: string,
  bookId: string,
  title: string,
  /**
   * Of the book's files, how many others see than see the book, when it has to say who sees what: when there is
   * someone else, or the book is shared.
   */
  differ?: number,
) {
  await page.goto(`${base}/books/${bookId}`);
  await page.getByRole('heading', { level: 1, name: title, exact: true }).waitFor();
  await page.getByTestId('read-btn').or(page.getByTestId('listen-btn')).first().waitFor();
  if (differ === undefined) return 'title and buttons show';
  const files = page.getByTestId('edition-row');
  // (In 0.20 and before they were on the page itself, and each said who sees it.)
  const door = page.getByTestId('open-files').first();
  await door.or(files.first()).first().waitFor();
  const old = !(await door.count());
  if (!old) {
    await page.getByTestId('book-sharing').waitFor();
    await door.click();
  }
  await files.first().waitFor();
  const all = await files.count();
  const said = files.filter({ has: page.getByTestId('seen-by') });
  const due = old ? all : differ;
  if (due) await said.first().waitFor();
  const labelled = await said.count();
  must(labelled === due, `${labelled} of ${all} files say who sees them, not ${due}.`);
  // For the screenshot.
  await files.first().scrollIntoViewIfNeeded();
  return `title and buttons show, and who sees its files (${labelled} of ${all} say so)`;
}

/** The two libraries in the sidebar, a shelf of each, and the Select button, which only this page knows about. */
export async function libraries(
  page: Page,
  base: string,
  /** A shelf of each library, if it has one. */
  shelves: { mine?: string; shared?: string },
): Promise<string> {
  const looked: string[] = [];
  for (const whose of ['mine', 'shared'] as const) {
    await page.goto(`${base}/?whose=${whose}`);
    await page.locator(`a[aria-current=page][href*="whose=${whose}"]`).first().waitFor();
    looked.push(whose === 'mine' ? 'My library' : 'Shared library');
    const shelf = shelves[whose];
    if (!shelf) continue;
    await page.goto(`${base}/?shelf=${encodeURIComponent(shelf)}`);
    const icon = whose === 'mine' ? '.lucide-lock' : '.lucide-users';
    await page.getByTestId('shelf-sharing').locator(icon).waitFor();
    looked.push('a shelf in it');
  }
  await page.goto(`${base}/`);
  await page.locator('.cv-slot').first().waitFor();
  await page.getByRole('button', { name: 'Select', exact: true }).click();
  await page.getByRole('button', { name: 'Done', exact: true }).waitFor();
  return `${looked.join(', ')}, and Select show`;
}

/** What needs a look, with its buttons. None of them is pressed. */
export async function needsALook(
  page: Page,
  base: string,
  /** How many there are, and how many of them are a second copy that can be removed there. */
  expected: { items: number; copies: number },
): Promise<string> {
  await page.goto(`${base}/settings/sources`);
  await page.getByTestId('add-source').waitFor();
  const rows = page.getByTestId('needs-row');
  if (expected.items) {
    // (After 0.22 they have a page of their own.)
    const link = page.getByTestId('attention-row');
    await rows.or(link).first().waitFor();
    if (await link.count()) await link.click();
    await rows.first().waitFor();
  }
  const shown = await rows.count();
  must(shown === expected.items, `${shown} of ${expected.items} show.`);
  const remove = page.getByRole('button', { name: /^(Delete|Remove) this copy…$/ });
  const copies = rows.filter({ has: remove });
  const offered = await copies.count();
  must(offered === expected.copies, `${offered} of ${expected.copies} second copies offer to go.`);
  if (offered) await copies.first().scrollIntoViewIfNeeded();
  return `${shown} show${offered ? `, ${offered} of them a second copy that can be removed` : ''}`;
}

/** Opens a page of the app and waits for its heading and for one thing on it. */
export async function plainPage(page: Page, base: string, path: string, testId: string) {
  await page.goto(`${base}${path}`);
  await page.getByRole('heading', { level: 1 }).waitFor();
  await page.getByTestId(testId).first().waitFor();
  return 'shows';
}

async function openReader(page: Page, base: string, editionId: string, query = '') {
  await page.goto(`${base}/read/${editionId}${query}`);
  const place = page.getByTestId('reader-footer').filter({ hasText: /\d+%/ });
  await place.waitFor({ timeout: 40_000 }).catch(() => {
    throw new Error('The reader didn’t open the book in 40 s.');
  });
}

/** What is on the page of the book: read from the reader itself, as the text is in frames. */
const inReader = (page: Page) =>
  page.evaluate(() => {
    interface Renderer extends Element {
      getContents(): { doc?: Document }[];
    }
    const view = document.querySelector('foliate-view') as
      | (Element & { renderer?: Renderer })
      | null;
    const docs = view?.renderer?.getContents().map((c) => c.doc) ?? [];
    return {
      fixed: view?.renderer?.localName === 'foliate-fxl',
      letters: docs.reduce((n, d) => n + (d?.body?.textContent?.trim().length ?? 0), 0),
      pictures: docs.reduce((n, d) => n + (d?.querySelectorAll('img, svg, image').length ?? 0), 0),
    };
  });

export async function ebook(
  page: Page,
  base: string,
  editionId: string,
  fixed: boolean,
): Promise<string> {
  await openReader(page, base, editionId);
  // Reading on makes the app save the place, first on a timer and again when the tab closes.
  await page.keyboard.press('PageDown');
  await page.waitForTimeout(1000);
  await page.keyboard.press('PageDown');
  await page.waitForTimeout(2000);
  const seen = await inReader(page);
  must(seen.fixed === fixed, `Opened as ${seen.fixed ? 'a fixed-layout' : 'an ordinary'} book.`);
  must(seen.letters + seen.pictures > 0, 'The page of the book is empty.');
  return 'opens and turns pages';
}

/** What the PDF reader shows now: how far it has scrolled, and what is on the pages on the screen. */
const inPdf = (page: Page) =>
  page.evaluate(() => {
    const box = document.querySelector('.carrel-pdf');
    const seen = { top: 0, room: 0, pages: 0, drawn: 0, ink: false };
    if (!box) return seen;
    seen.top = box.scrollTop;
    seen.room = box.scrollHeight - box.clientHeight;
    const view = box.getBoundingClientRect();
    for (const p of Array.from(box.querySelectorAll('.page'))) {
      const { top, bottom } = p.getBoundingClientRect();
      if (Math.min(bottom, view.bottom) - Math.max(top, view.top) < 40) continue;
      seen.pages++;
      const canvas = p.querySelector('canvas');
      if (!canvas?.width || !canvas.height) continue;
      seen.drawn++;
      // Made small, then looked at: a page with anything on it isn't the same colour everywhere.
      const small = document.createElement('canvas');
      small.width = small.height = 300;
      const paint = small.getContext('2d')!;
      paint.drawImage(canvas, 0, 0, 300, 300);
      const { data } = paint.getImageData(0, 0, 300, 300);
      let [least, most] = [255, 0];
      for (let i = 0; i < data.length; i += 4) {
        least = Math.min(least, data[i + 1]!);
        most = Math.max(most, data[i + 1]!);
      }
      seen.ink ||= most - least > 8;
    }
    return seen;
  });

/** Waits until the PDF stands still and every page on the screen is drawn. */
async function pdfDrawn(page: Page, patience: number) {
  let last = await inPdf(page);
  for (let i = 0; i < patience * 5; i++) {
    await page.waitForTimeout(200);
    const now = await inPdf(page);
    if (now.top === last.top && now.pages > 0 && now.drawn === now.pages) return now;
    last = now;
  }
  throw new Error(
    `Only ${last.drawn} of the ${last.pages} pages on the screen were drawn in ${patience} s.`,
  );
}

/**
 * Opens a PDF at its first page, wherever the owner's own place is, and reads on. `skip` says why this file is
 * no use for the check, and `broken` whether that can also be the reader's fault: then another has to open.
 */
export async function pdf(
  page: Page,
  base: string,
  editionId: string,
  /** How many seconds the pages on the screen may take. */
  patience = 15,
): Promise<{ skip?: string; broken?: boolean }> {
  await page.goto(`${base}/read/${editionId}?href=${encodeURIComponent('#page=1')}`);
  const place = page.getByTestId('reader-footer').filter({ hasText: /^Page \d+ of \d+/ });
  const failed = page.getByRole('alert');
  await place.or(failed).first().waitFor({ timeout: 40_000 });
  if (await failed.isVisible()) {
    const why = (await failed.innerText()).replace(/\s+/g, ' ');
    if (/password/.test(why)) return { skip: 'is locked' };
    if (/damaged|more pages than/.test(why))
      return { skip: 'is damaged or too long', broken: true };
    throw new Error(`The reader says: ${why}`);
  }
  let now = await pdfDrawn(page, patience);
  if (now.room < 100) return { skip: 'fits on one screen' };
  const start = { top: now.top, footer: await place.innerText() };
  let ink = now.ink;
  // The first pages of a book can be empty.
  for (let i = 0; i < 8 && (i < 2 || !ink) && now.top < now.room - 2; i++) {
    await page.keyboard.press('PageDown');
    now = await pdfDrawn(page, patience);
    ink ||= now.ink;
  }
  must(now.top > start.top, 'It didn’t scroll.');
  must(ink, 'The pages are empty.');
  must((await place.innerText()) !== start.footer, 'The place at the bottom stayed the same.');
  // Reading on makes the app save the place, first on a timer and again when the tab closes.
  await page.waitForTimeout(2000);
  return {};
}

/** Waits until the sound has moved on by `seconds` from wherever it starts. */
async function plays(page: Page, seconds: number): Promise<string> {
  const now = () =>
    page.evaluate(() => {
      const e = (window as unknown as { __carrelAudio?: { element: HTMLAudioElement } })
        .__carrelAudio?.element;
      return {
        at: e?.currentTime ?? 0,
        on: !!e && !e.paused && e.readyState >= 3,
        error: e?.error?.code,
      };
    });
  // Sound that has moved in ten small steps really plays: a jump to a saved place is one big step.
  let last = await now();
  let played = 0;
  for (let i = 0; i < 150 && played < seconds; i++) {
    await page.waitForTimeout(200);
    const t = await now();
    must(!t.error, `The browser couldn’t play the sound (error ${t.error}).`);
    if (t.on && t.at > last.at && t.at - last.at < 1.5) played += t.at - last.at;
    last = t;
  }
  must(played >= seconds, `The sound didn’t play (${played.toFixed(1)} s in 30 s).`);
  return `played ${played.toFixed(1)} s`;
}

export async function audiobook(page: Page, base: string, editionId: string): Promise<string> {
  await page.goto(`${base}/listen/${editionId}`);
  await page.getByTestId('player-toggle').click();
  return plays(page, 2.5);
}

/** `href` is a chapter with synced text, wherever the owner's own place is. */
export async function readAlong(
  page: Page,
  base: string,
  ebookEditionId: string,
  href: string,
): Promise<string> {
  await openReader(page, base, ebookEditionId, `?href=${encodeURIComponent(href)}`);
  await page.getByTestId('along-button').click();
  await page.getByTestId('read-along-bar').waitFor();
  const detail = await plays(page, 2.5);
  await page.getByTestId('along-title').filter({ hasText: 'Reading along' }).waitFor();
  return `${detail}, following the text`;
}
