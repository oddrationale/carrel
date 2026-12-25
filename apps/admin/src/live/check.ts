/**
 * Looks at a running server in a headless browser after a release, without changing anything on it.
 *
 *   mise run check:live [-- --titles]
 *
 * The only way we check a live server. The browser reaches it through the guard (guard.ts), which
 * refuses everything that could change something; the check then compares the saved places from before
 * and after, and fails if one of the books it opened differs. Server and login as in config.ts. It never
 * prints them, and book titles only when asked. Screenshots go to data/live-check/ and do show titles.
 *
 * Don't use Playwright's own requests (page.request, context.request) here: Node sends those, not the
 * browser. The API is read through the guard as well.
 */
import { mkdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  bookSeenBy,
  createClient,
  editionSeenBy,
  type BookDetail,
  type CarrelClient,
} from '@carrel/client';
import { chromium, type Browser } from 'playwright-core';
import { ConfigError, loadConfig, type AdminConfig } from '../config.js';
import { fileSessionStore } from '../session.js';
import { epubs, findLayouts, isRecent, pickAudiobook, pickPdfs, pickReadAlong } from './choose.js';
import { DEVICE_NAME, LOGIN, LOGOUT, startGuard, type Guard } from './guard.js';
import { KEPT, keep, line, type Mark } from './report.js';
import { comparePlaces, formatChange, placesOf, type Places } from './places.js';
import {
  audiobook,
  bookPage,
  ebook,
  firstLine,
  inTab,
  libraries,
  needsALook,
  pdf,
  plainPage,
  Problems,
  readAlong,
  signInAndLibrary,
  type TabResult,
  type WalkOptions,
} from './walk.js';

const USAGE = `Usage: mise run check:live [-- --titles]

Looks at the live server in a headless browser without changing anything, in about a minute.
  --titles   Say which books were opened (by default only the start of their ids)

Server and login: CARREL_URL, CARREL_EMAIL and CARREL_PASSWORD, or admin.env (see mise run admin -- --help).
Without a password, or when the server doesn't take any, it uses the session of \`mise run admin -- sign-in\`.
Screenshots: data/live-check/ (they show the library). Those of a look that failed are kept in
data/live-check-failed/, with everything it said.`;

/** After this the check stops, signs out and fails. */
const LIMIT_MS = 4 * 60_000;
/** From here on the web app opens PDFs. After going back, the server can be older than this check. */
const PDF_API_LEVEL = 13;
/** From here on it shows two libraries, who sees each file, and which second copy would be removed. */
const LIBRARIES_API_LEVEL = 17;
const root = process.env.CARREL_ROOT ?? resolve(fileURLToPath(import.meta.url), '../../../../..');
const OUT = join(root, 'data/live-check');

export interface CheckOptions {
  titles: boolean;
  out: (text: string) => void;
  /** Rejects when the check should stop early. */
  stopped: Promise<never>;
}

/** Returns whether everything passed. */
export async function checkLive(config: AdminConfig, opts: CheckOptions): Promise<boolean> {
  const started = Date.now();
  const lines: { mark: Mark; name: string }[] = [];
  const secrets: [string, string][] = [
    ...(config.password ? [[config.password, '<password>'] as [string, string]] : []),
    [config.email, '<email>'],
    [new URL(config.url).origin, '<server>'],
    [new URL(config.url).host, '<server>'],
    [new URL(config.url).hostname, '<server>'],
  ];
  const titles = new Set<string>();
  const hide = (text: string) => {
    for (const [from, to] of secrets) text = text.replaceAll(from, to);
    if (!opts.titles) for (const t of titles) text = text.replaceAll(t, '<title>');
    return text;
  };
  const add = (mark: Mark, name: string, detail = '') => {
    lines.push({ mark, name });
    opts.out(line(mark, name, hide(detail)));
  };
  const report = (r: TabResult) =>
    add(r.ok ? 'pass' : 'FAIL', r.name, `${r.detail} (${(r.ms / 1000).toFixed(1)} s)`);
  /** One thing to check; a failure is noted and the rest goes on. */
  const step = async (name: string, fn: () => Promise<string>) => {
    try {
      add('pass', name, await fn());
      return true;
    } catch (e) {
      add('FAIL', name, firstLine(e));
      return false;
    }
  };

  const problems = new Problems();
  const openedIds = new Set<string>();
  const open = (book: BookDetail) => book.editions.forEach((e) => openedIds.add(e.id));
  let before: Places | null = null;
  let browser: Browser | null = null;
  let guard: Guard | null = null;
  let api: CarrelClient | null = null;

  const walk = async () => {
    guard = await startGuard(config.url);
    const base = guard.url;
    const client = (api = createClient({ baseUrl: base }));
    await step('healthz', async () => {
      await client.healthz();
      return 'ok';
    });
    const login = await howToSignIn(client, config);
    if (typeof login === 'string') await borrowSession(login, client, guard, secrets);
    await step('mcp without a token', () => mcpRefuses(config.url));

    browser = await chromium.launch({
      ...guard.browserOptions,
      executablePath: process.env.CHROMIUM || undefined,
      // A signal ends the check through `stopped`, which signs out first.
      handleSIGINT: false,
      handleSIGTERM: false,
      handleSIGHUP: false,
    });
    const tab: WalkOptions = {
      browser,
      base,
      shot: async (page, name) => {
        await page.screenshot({ path: join(OUT, `${name.replaceAll(' ', '-')}.png`) });
      },
    };
    const signedIn = await inTab(
      tab,
      problems,
      'library',
      (page) => signInAndLibrary(page, base, typeof login === 'string' ? null : login),
      // The app asks who is signed in before anyone is.
      (m) => /status of 401/.test(m.text()) && m.location().url.endsWith('/api/v1/me'),
    );
    report(signedIn);
    if (typeof login !== 'string' && !guard.signedIn()) throw new Error('not signed in');

    // Before any book is opened. Without this there is no proof afterwards, so nothing gets opened.
    const books = await allBooks(client);
    for (const b of books) if (b.title.length > 2) titles.add(b.title);
    before = placesOf(books);

    const which = (b: BookDetail) =>
      `${opts.titles ? `“${b.title}”` : b.id.slice(0, 8)}${isRecent(b) ? ', read lately' : ''}`;
    const jobs: (() => Promise<void>)[] = [];
    const job = (name: string, fn: Parameters<typeof inTab>[3], book?: BookDetail) =>
      jobs.push(async () => {
        const r = await inTab(tab, problems, name, fn);
        report(book ? { ...r, detail: `${r.detail} [${which(book)}]` } : r);
      });

    const pair = pickReadAlong(books);
    const audio = pickAudiobook(books.filter((b) => b !== pair?.book)) ?? pickAudiobook(books);
    const layouts = findLayouts(epubs(books), (url, from, to) => bytes(base + url, from, to));

    if (pair) {
      open(pair.book);
      const { audioEditionId, ebookEditionId } = pair.pair;
      job(
        'read-along',
        async (page) => {
          const { spans } = await client.alignment(audioEditionId, ebookEditionId);
          const span = spans[Math.floor(spans.length / 3)];
          if (!span) throw new Error('The read-along has no synced text.');
          return readAlong(page, base, ebookEditionId, span.href);
        },
        pair.book,
      );
    } else add('skip', 'read-along', 'no book has it');
    if (audio) {
      open(audio.book);
      job('audiobook', (page) => audiobook(page, base, audio.edition.id), audio.book);
    } else add('skip', 'audiobook', 'none in the library');
    const apiLevel = (await client.status()).apiLevel ?? 1;
    const pdfs = pickPdfs(books);
    if (!pdfs.length) add('skip', 'pdf', 'none in the library');
    else if (apiLevel < PDF_API_LEVEL)
      add('skip', 'pdf', 'this version of Carrel doesn’t open them');
    else {
      for (const { book } of pdfs) open(book);
      job('pdf', async (page) => {
        const passed: string[] = [];
        let broken = false;
        for (const { book, edition } of pdfs) {
          const look = await pdf(page, base, edition.id);
          if (!look.skip)
            return `draws its pages and scrolls${passed.length ? `, after ${passed.join(', ')}` : ''} [${which(book)}]`;
          passed.push(`one that ${look.skip} [${which(book)}]`);
          broken ||= !!look.broken;
        }
        if (broken) throw new Error(`No PDF opened: ${passed.join(', ')}.`);
        return `nothing to see: ${passed.join(', ')}`;
      });
    }
    const shown = pair?.book ?? audio?.book ?? books[0];
    const [home, shelves] = await Promise.all([client.libraryHome(), client.shelves()]);
    const newPages = apiLevel >= LIBRARIES_API_LEVEL;
    if (shown) {
      const whoSees = newPages && (home.hasOtherPeople !== false || !!shown.shared);
      const differ = shown.editions.filter(
        (e) => editionSeenBy(shown, e).who !== bookSeenBy(shown).who,
      ).length;
      job(
        'book page',
        (page) => bookPage(page, base, shown.id, shown.title, whoSees ? differ : undefined),
        shown,
      );
    } else add('skip', 'book page', 'the library is empty');
    if (!newPages) {
      add('skip', 'libraries', 'this version of Carrel doesn’t tell them apart');
      add('skip', 'needs a look', 'this version of Carrel doesn’t say which copy it is');
    } else {
      if (!home.hasOtherPeople && !home.sharing?.length && !shelves.shared?.length)
        add('skip', 'libraries', 'there is only one');
      else
        job('libraries', (page) =>
          libraries(page, base, { mine: shelves.items[0]?.id, shared: shelves.shared?.[0]?.id }),
        );
      const { items } = await client.needsALook();
      const copies = items.filter(
        (i) => i.kind === 'duplicate' && i.action === 'merge' && i.editionId,
      );
      job('needs a look', (page) =>
        needsALook(page, base, { items: items.length, copies: copies.length }),
      );
    }
    job('study', (page) => plainPage(page, base, '/study', 'study-summary'));
    job('settings', (page) => plainPage(page, base, '/settings', 'connections-row'));
    job('connections', (page) => plainPage(page, base, '/settings/connections', 'mcp-address'));
    job('backups', (page) => plainPage(page, base, '/settings/backups', 'backup-now'));

    const lane = async () => {
      for (let next; (next = jobs.shift());) await next();
    };
    const lanes = [lane(), lane()];
    // The third looks for the ebooks first.
    lanes.push(
      (async () => {
        const { ordinary, fixed, looked, total, unreadable } = await layouts;
        const searched = `looked into ${looked} of ${total} EPUBs${unreadable ? `, ${unreadable} unreadable` : ''}`;
        for (const [name, choice] of [
          ['ebook', ordinary],
          ['fixed-layout ebook', fixed],
        ] as const) {
          if (!choice) {
            add('skip', name, `none found (${searched})`);
            continue;
          }
          open(choice.book);
          job(name, (page) => ebook(page, base, choice.edition.id, choice === fixed), choice.book);
        }
        await lane();
      })(),
    );
    await Promise.all(lanes);
  };

  try {
    const walking = walk();
    walking.catch(() => {}); // when `stopped` won, what it still throws doesn't matter
    await Promise.race([walking, opts.stopped]);
  } catch (e) {
    add('FAIL', 'the check itself', `stopped early: ${firstLine(e)}`);
  }

  // From here on everything runs, whatever happened above. The assertions keep TypeScript from
  // believing that these are still null: they are set inside walk().
  const g = guard as Guard | null;
  const client = api as CarrelClient | null;
  const saved = before as Places | null;
  await (browser as Browser | null)?.close().catch(() => {});
  if (g && client) {
    await g.quiet();
    if (problems.all.length) for (const p of problems.all) add('FAIL', `error in ${p.tab}`, p.text);
    else add('pass', 'console and page errors', 'none');

    if (saved)
      await step('saved places', async () => {
        const { opened, others } = comparePlaces(
          saved,
          placesOf(await allBooks(client)),
          openedIds,
        );
        for (const o of others)
          opts.out(`note  another book’s place changed meanwhile, ${formatChange(o)}`);
        if (opened.length)
          throw new Error(
            `!!! THE PLACE CHANGED IN A BOOK THIS CHECK OPENED !!! ${opened.map(formatChange).join('; ')}`,
          );
        return `the same as before in all ${openedIds.size} editions of the books opened`;
      });
    else add('FAIL', 'saved places', 'not read before the check, so no book was opened');

    const wrote = g.changes.filter((c) => c !== `POST ${LOGIN}` && c !== `POST ${LOGOUT}`);
    const stops = [...g.refused].filter(([what]) => !/another address/.test(what));
    add(
      wrote.length ? 'FAIL' : 'pass',
      'nothing sent that changes anything',
      wrote.join(', ') ||
        `refused ${stops.map(([what, n]) => `${what} ×${n}`).join(', ') || 'nothing, as nothing tried'}`,
    );
    if (g.signedIn()) await step('sign out', () => signOut(client));
  }
  await g?.close();

  const failed = lines.filter((l) => l.mark === 'FAIL').length;
  const skipped = lines.filter((l) => l.mark === 'skip').length;
  opts.out(
    `\n${failed ? `FAILED: ${failed} of ${lines.length}` : `PASSED: all ${lines.length - skipped}`}` +
      `${skipped ? `, ${skipped} skipped` : ''}, in ${Math.round((Date.now() - started) / 1000)} s.`,
  );
  return failed === 0;
}

/**
 * The check goes on with the admin CLI's saved session: the guard carries it, so the browser never holds it and
 * can't end it; nothing printed shows it; and one that has ended is said at once.
 */
export async function borrowSession(
  session: string,
  client: Pick<CarrelClient, 'me'>,
  guard: Pick<Guard, 'borrow'>,
  secrets: [string, string][],
): Promise<void> {
  secrets.push([session, '<session>']);
  guard.borrow(session);
  // (Said here, or it would only show as a page that never fills.)
  await client.me().catch(() => {
    throw new Error('The saved session has ended. Run `mise run admin -- sign-in` first.');
  });
}

/** The login, or the admin CLI's saved session when there is no password or the server doesn't take it. */
export async function howToSignIn(
  client: CarrelClient,
  config: AdminConfig,
): Promise<{ email: string; password: string } | string> {
  const { signIn } = await client.status();
  const { email, password } = config;
  if (password && signIn?.password !== false) return { email, password };
  const saved = fileSessionStore(config).load();
  if (!saved)
    throw new Error('It takes no password here. Run `mise run admin -- sign-in` once first.');
  return saved;
}

/** Every book with its editions and their places. */
async function allBooks(client: CarrelClient): Promise<BookDetail[]> {
  const ids: string[] = [];
  for (let total = 1; ids.length < total;) {
    const page = await client.books({ limit: 500, offset: ids.length });
    if (!page.items.length) break;
    ids.push(...page.items.map((b) => b.id));
    total = page.total;
  }
  const books: BookDetail[] = [];
  await Promise.all(
    Array.from({ length: 6 }, async () => {
      for (let id; (id = ids.shift());) books.push(await client.book(id));
    }),
  );
  return books.sort((a, b) => (a.id < b.id ? -1 : 1));
}

async function bytes(url: string, start: number, end: number): Promise<Buffer> {
  const res = await fetch(url, { headers: { range: `bytes=${start}-${end - 1}` } });
  if (res.status !== 206) {
    await res.body?.cancel();
    throw new Error(`no part of the file (${res.status})`);
  }
  return Buffer.from(await res.arrayBuffer());
}

/** Asked directly, as the guard refuses it: without a token this can't change anything. */
async function mcpRefuses(url: string): Promise<string> {
  const res = await fetch(new URL('/mcp', url), {
    method: 'POST',
    redirect: 'error',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
  });
  await res.body?.cancel();
  if (res.status !== 401) throw new Error(`answered ${res.status} instead of 401`);
  return 'refused (401)';
}

async function signOut(client: CarrelClient): Promise<string> {
  for (let tries = 1; ; tries++) {
    try {
      await client.logout();
      break;
    } catch (e) {
      if (tries === 3)
        throw new Error(`Not signed out: end the “${DEVICE_NAME}” session. ${firstLine(e)}`);
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
  const me = await client.me().then(
    () => 200,
    (e: { status?: number }) => e.status,
  );
  if (me !== 401) throw new Error(`The session still answers (${me}).`);
  return 'the session is gone';
}

async function main(argv: string[]): Promise<number> {
  if (argv.includes('--help') || argv.includes('-h')) {
    console.log(USAGE);
    return 0;
  }
  const unknown = argv.find((a) => a !== '--titles');
  if (unknown) {
    console.error(`Unknown option ${unknown}\n\n${USAGE}`);
    return 2;
  }
  let config: AdminConfig;
  try {
    config = loadConfig(process.env);
    // Said here, as the error of `new URL` has the address in it.
    if (!URL.canParse(config.url)) throw new ConfigError('CARREL_URL isn’t a valid address.');
  } catch (e) {
    if (!(e instanceof ConfigError)) throw e;
    console.error(e.message.replace(/ \(got ".*"\)/, ''));
    return 2;
  }
  rmSync(OUT, { recursive: true, force: true });
  mkdirSync(OUT, { recursive: true, mode: 0o700 });
  const stopped = new Promise<never>((_, stop) => {
    for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const)
      process.on(signal, () => stop(new Error(signal)));
    setTimeout(() => stop(new Error('it took too long')), LIMIT_MS).unref();
  });
  stopped.catch(() => {});
  const said: string[] = [];
  const ok = await checkLive(config, {
    titles: argv.includes('--titles'),
    out: (t) => {
      said.push(t);
      console.log(t);
    },
    stopped,
  });
  // The next look starts with an empty folder.
  console.log(
    ok ? `Screenshots: ${OUT}` : `${KEPT}the screenshots and all of this are in ${keep(OUT, said)}`,
  );
  return ok ? 0 : 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href)
  process.exit(await main(process.argv.slice(2)));
