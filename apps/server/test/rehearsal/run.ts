/**
 * A rehearsal of giving books owners (migration 0014), before it runs on a real server:
 *
 *   mise run rehearse:owners -- <backup.dump>        on a copy of a backup
 *   mise run rehearse:owners -- --made-up 400        on a made-up library of that many books
 *
 * It restores the backup into a throwaway Postgres, copies that, runs the migration on the copy, and compares
 * the two: every row, whose everything is, places, which edition opens, settings. Then it asks the version of the
 * server from before (--old, a git ref or a checkout; the commit this branch started from) and this one for all
 * that the owner can read, by the API and as an agent, and compares the answers. It prints counts, never titles.
 * The backup is only read, and nothing here talks to a server.
 *
 *   --old <ref or folder>   the version to compare with
 *   --books <n>             how many books to ask about one by one (default 500, spread over the library)
 *   --times                 also: how long home, lists, a book and search take, before, after, and after with
 *                           a second person who added 5% of the editions
 *   --show                  print the first differences in full (titles and all)
 */
import { execFileSync, spawn } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import postgres from 'postgres';
import { connect, runMigrations } from '../../src/db/index.js';
import { hashToken, newToken } from '../../src/lib/auth.js';
import { TOKEN_PREFIX } from '../../src/services/tokens.js';
import { startPostgres, type ThrowawayPostgres } from '../postgres.js';
import type { Answers, Questions } from './ask.js';
import { addSomeone, makeLibrary } from './made-up.js';

const SERVER = path.resolve(import.meta.dirname, '../..');
const ROOT = path.resolve(SERVER, '../..');
const { values: opts, positionals } = parseArgs({
  args: process.argv.slice(2).filter((a) => a !== '--'),
  allowPositionals: true,
  options: {
    'made-up': { type: 'string' },
    old: { type: 'string' },
    books: { type: 'string', default: '500' },
    times: { type: 'boolean', default: false },
    show: { type: 'boolean', default: false },
  },
});
const dump = positionals[0];
if (!dump === !opts['made-up']) {
  console.error('Say which: a backup file, or --made-up <number of books>.');
  process.exit(2);
}

/** Paths are from where the command was typed. */
const from = (p: string) => path.resolve(process.env.MISE_ORIGINAL_CWD ?? process.cwd(), p);
const work = mkdtempSync(path.join(tmpdir(), 'carrel-rehearsal-'));
let problems = 0;
const say = (text = '') => console.log(text);
function check(ok: boolean, what: string, detail = '') {
  if (!ok) problems++;
  if (!ok) what = what.replace('the same', 'NOT the same');
  say(`  ${ok ? 'ok     ' : 'PROBLEM'} ${what}${!ok && detail ? `: ${detail}` : ''}`);
}
const n = (x: number) => x.toLocaleString('en-US');
const seconds = (t0: number) => `${((performance.now() - t0) / 1000).toFixed(2)} s`;
const git = (...args: string[]) =>
  execFileSync('git', ['-C', ROOT, ...args], { encoding: 'utf8' }).trim();

/** apps/server of the version to compare with: a checkout as given, or a ref put next to this one. */
function oldCode(): { dir: string; name: string } {
  const old = opts.old ?? git('merge-base', 'origin/main', 'HEAD');
  let dir = path.join(from(old), 'apps/server');
  let name = old;
  if (!existsSync(dir)) {
    const sha = git('rev-parse', '--short', `${old}^{commit}`);
    name = sha;
    const at = path.join(ROOT, 'data/rehearsal', sha);
    dir = path.join(at, 'apps/server');
    if (!existsSync(path.join(dir, 'node_modules'))) {
      mkdirSync(at, { recursive: true });
      const tar = execFileSync('git', ['-C', ROOT, 'archive', sha], { maxBuffer: 2 ** 30 });
      execFileSync('tar', ['-x', '-C', at], { input: tar });
      // Its packages are the ones installed here.
      symlinkSync(path.join(SERVER, 'node_modules'), path.join(dir, 'node_modules'));
    }
    if (git('diff', '--stat', sha, 'HEAD', '--', 'packages/shared', 'pnpm-lock.yaml'))
      say(
        'Note: packages differ between the versions. To be exact, give --old a checkout with its own installed.',
      );
  }
  const count = (d: string) =>
    (
      JSON.parse(readFileSync(path.join(d, 'drizzle/meta/_journal.json'), 'utf8')) as {
        entries: unknown[];
      }
    ).entries.length;
  if (count(dir) >= count(SERVER))
    throw new Error(
      `${name} has the same migrations as this version. Give an earlier one with --old.`,
    );
  return { dir, name };
}

function restore(pg: ThrowawayPostgres, file: string, database: string) {
  execFileSync(
    pg.bin,
    [
      'exec',
      '-i',
      pg.name,
      'pg_restore',
      '-U',
      'carrel',
      '-d',
      database,
      '--no-owner',
      '--no-privileges',
      '--clean',
      '--if-exists',
      '--exit-on-error',
    ],
    { stdio: [openSync(file, 'r'), 'inherit', 'inherit'] },
  );
}

// ---------------------------------------------------------------------------- the data

interface TableFacts {
  rows: number;
  /** Of every row, whatever the order */
  hash: string;
  sums: Record<string, string>;
}

/** Counts, sums and a hash of what a table has in these columns. */
async function facts(sql: postgres.Sql, table: string, columns: string[]): Promise<TableFacts> {
  const types = await sql<{ name: string; type: string; made: string }[]>`
    select column_name as name, data_type as type, is_generated as made from information_schema.columns
    where table_schema = 'public' and table_name = ${table} and column_name = any(${columns})`;
  const kept = types
    .filter((c) => c.made === 'NEVER')
    .map((c) => c.name)
    .sort();
  const numbers = types
    .filter((c) => /int|real|double|numeric/.test(c.type))
    .map((c) => c.name)
    .sort();
  const col = (c: string) => `t."${c}"`;
  const [row] = await sql.unsafe(`select count(*)::int as rows,
    coalesce(sum(hashtextextended(row(${kept.map(col).join(', ')})::text, 0)::numeric), 0)::text as hash,
    jsonb_build_object(${numbers.map((c) => `'${c}', round(sum(${col(c)})::numeric, 3)::text`).join(', ')}) as sums
    from "${table}" t`);
  return row as unknown as TableFacts;
}

const tablesOf = async (sql: postgres.Sql) => {
  const rows = await sql<{ t: string; c: string }[]>`
    select c.table_name as t, c.column_name as c from information_schema.columns c
    join information_schema.tables x using (table_schema, table_name)
    where c.table_schema = 'public' and x.table_type = 'BASE TABLE' order by 1, 2`;
  const tables = new Map<string, string[]>();
  for (const { t, c } of rows) tables.set(t, [...(tables.get(t) ?? []), c]);
  return tables;
};

async function compareData(before: postgres.Sql, after: postgres.Sql, me: string) {
  say('\nRows, before and after (every column that was there before)');
  const [was, is] = [await tablesOf(before), await tablesOf(after)];
  for (const [table, names] of was) {
    const [a, b] = await Promise.all([facts(before, table, names), facts(after, table, names)]);
    const same =
      a.hash === b.hash && a.rows === b.rows && JSON.stringify(a.sums) === JSON.stringify(b.sums);
    const sums = Object.keys(a.sums).length;
    const added = (is.get(table) ?? []).filter((c) => !names.includes(c));
    check(
      same,
      `${table.padEnd(18)} ${n(b.rows).padStart(9)} rows${sums ? `, ${sums} sums` : ''}, all the same${added.length ? ` (new: ${added.join(', ')})` : ''}`,
      `${a.rows} rows before; sums ${JSON.stringify(a.sums)} before, ${JSON.stringify(b.sums)} after`,
    );
  }
  for (const t of is.keys())
    if (!was.has(t)) {
      const [r] = await after.unsafe(`select count(*)::int as n from "${t}"`);
      say(`          ${t.padEnd(18)} ${n(r!.n as number).padStart(9)} rows (new)`);
    }

  say('\nWhose everything is');
  const none = async (what: string, q: postgres.PendingQuery<postgres.Row[]>) => {
    const [r] = await q;
    check(r!.n === 0, what, `${r!.n} aren’t`);
  };
  await none(
    'The first account runs the server, and nobody else does',
    after`select count(*)::int as n from users where (role = 'owner') <> (id = ${me}::uuid)`,
  );
  for (const [t, column] of [
    ['books', 'owner_id'],
    ['progress', 'user_id'],
    ['shelves', 'user_id'],
    ['needs_look', 'user_id'],
    ['sources', 'user_id'],
    ['user_books', 'user_id'],
    ['user_settings', 'user_id'],
  ] as const)
    await none(
      `${t}: all of the first account`,
      after`select count(*)::int as n from ${after(t)} where ${after(column)} is distinct from ${me}::uuid`,
    );
  await none(
    'Every book is private',
    after`select count(*)::int as n from books where shared_at is not null`,
  );
  await none(
    'Every edition came with its book, and none is shared or hidden by itself',
    after`select count(*)::int as n from editions where added_by is not null or shared_at is not null or hidden_at is not null`,
  );
  await none(
    'Every constraint has been checked',
    after`select count(*)::int as n from pg_constraint where not convalidated`,
  );

  say('\nWhat was kept once for everyone');
  const same = async (
    what: string,
    a: PromiseLike<readonly unknown[]>,
    b: PromiseLike<readonly unknown[]>,
  ) => {
    const [x, y] = [await a, await b];
    check(
      JSON.stringify(x) === JSON.stringify(y),
      `${what}: ${n(y.length)}, the same`,
      `${x.length} before`,
    );
  };
  await same(
    'Places, by edition',
    before`select edition_id, locator, fraction, label, updated_at, device from progress order by edition_id`,
    after`select edition_id, locator, fraction, label, updated_at, device from progress where user_id = ${me}::uuid order by edition_id`,
  );
  await same(
    'Books with an edition that opens',
    before`select id, preferred_ebook_id as e, preferred_audiobook_id as a from books
      where preferred_ebook_id is not null or preferred_audiobook_id is not null order by id`,
    after`select book_id as id, preferred_ebook_id as e, preferred_audiobook_id as a from user_books
      where user_id = ${me}::uuid order by book_id`,
  );
  await same(
    'Settings',
    before`select key, value from settings where key in ('newCardsPerDay', 'theme') order by key`,
    after`select key, value from user_settings where user_id = ${me}::uuid order by key`,
  );
}

// ---------------------------------------------------------------------------- the answers

/** Every address and agent tool that only reads, for all there is (or `books` books of it). */
async function questions(sql: postgres.Sql, me: string, books: number) {
  const ids = async (q: PromiseLike<readonly { id: string }[]>) => (await q).map((r) => r.id);
  const total = (await sql<{ n: number }[]>`select count(*)::int as n from books`)[0]!.n;
  const some =
    await ids(sql`select id from (select id, row_number() over (order by created_at, id) as n from books) x
    where n % ${Math.max(1, Math.ceil(total / books))} = 0`);
  const editions = await sql<{ id: string; book: string; kind: string }[]>`
    select id, book_id as book, kind from editions where book_id = any(${some}::uuid[])`;
  const derived = await sql<{ id: string; kind: string }[]>`
    select id, kind from derived_items where book_id = any(${some}::uuid[])`;
  const decks = await ids(sql`select id from decks where book_id = any(${some}::uuid[])`);
  const shelves = await ids(sql`select id from shelves`);
  const authors = await ids(sql`select id from authors order by md5(id::text) limit 20`);
  const jobs = await ids(
    sql`select id from jobs where user_id is null or user_id = ${me}::uuid order by created_at desc limit 20`,
  );
  // Words to look for: a few common ones, and a few that are rare.
  const words = (
    await sql<{ word: string }[]>`
    with w as (select lower(w) as word, count(*) as n from (select text from text_segments tablesample system (20) limit 20000) t,
      regexp_split_to_table(t.text, '[^[:alpha:]]+') w where length(w) > 4 group by 1)
    (select word from w order by n desc, word limit 4) union all (select word from w order by n, word limit 4)`
  ).map((r) => r.word);
  const titles = (
    await sql<
      { word: string }[]
    >`select distinct split_part(norm_title, ' ', 1) as word from books order by 1 limit 6`
  )
    .map((r) => r.word)
    .filter(Boolean);
  const say = encodeURIComponent;
  const pages = (url: string, size: number) =>
    Array.from(
      { length: Math.ceil(total / size) + 1 },
      (_, i) => `${url}limit=${size}&offset=${i * size}`,
    );
  const urls = [
    '/me',
    '/settings',
    '/library/home',
    '/authors',
    '/shelves',
    '/decks',
    '/study/summary',
    '/study/stats',
    '/review/next',
    '/needs-a-look',
    '/jobs',
    '/trash',
    '/connections',
    '/sources',
    '/backups',
    '/access-tokens',
    '/access-tokens/activity',
    '/books',
    ...['title', 'author', 'added', 'opened'].flatMap((s) => pages(`/books?sort=${s}&`, 500)),
    ...shelves.map((s) => `/books?shelf=${s}`),
    ...authors.map((a) => `/books?author=${a}`),
    ...titles.flatMap((t) => [`/books?q=${say(t)}`, `/search?q=${say(t)}`]),
    ...words.flatMap((w) => [
      `/search?q=${say(w)}`,
      `/search?q=${say(w)}&transcripts=true`,
      `/search?q=${say(w)}&limit=100&offset=20`,
    ]),
    ...some.flatMap((b) => [`/books/${b}`, `/books/${b}/derived`]),
    ...some
      .slice(0, 20)
      .flatMap((b) => words.slice(0, 2).map((w) => `/search?q=${say(w)}&bookId=${b}`)),
    ...editions.flatMap((e) => [`/editions/${e.id}`, `/editions/${e.id}/toc`, `/progress/${e.id}`]),
    ...editions
      .filter((e) => e.kind === 'audiobook')
      .flatMap((e) => [
        `/editions/${e.id}/audio`,
        `/editions/${e.id}/transcript`,
        `/editions/${e.id}/alignment`,
      ]),
    ...derived.flatMap((d) => [`/derived/${d.id}`, `/derived/${d.id}/content`]),
    ...decks.flatMap((d) => [`/decks/${d}`, `/review/next?deckId=${d}`]),
  ];
  const tools: Questions['tools'] = [
    ...['library_overview', 'list_books', 'list_authors', 'list_shelves', 'list_decks'].map(
      (name) => ({ name, args: {} }),
    ),
    { name: 'list_books', args: { limit: 100, offset: 100 } },
    ...words.map((query) => ({ name: 'search_library', args: { query } })),
    ...some.slice(0, 100).flatMap((book_id) => [
      { name: 'get_book', args: { book_id } },
      { name: 'get_contents', args: { book_id } },
      { name: 'get_deck', args: { book_id } },
      { name: 'read_text', args: { book_id, chapter: 1 } },
    ]),
    ...derived.slice(0, 100).map((d) => ({ name: 'get_notes', args: { item_id: d.id } })),
    ...jobs.map((job_id) => ({ name: 'job_status', args: { job_id } })),
  ];
  return { urls: [...new Set(urls)], tools, books: some.length, total, words };
}

async function ask(q: Questions, name: string): Promise<Answers> {
  const [input, output] = [path.join(work, `${name}.q.json`), path.join(work, `${name}.a.json`)];
  writeFileSync(input, JSON.stringify(q));
  await new Promise<void>((resolve, reject) => {
    const p = spawn(
      process.execPath,
      ['--import', 'vite-plus/register', path.join(import.meta.dirname, 'ask.ts'), input, output],
      { cwd: SERVER, stdio: ['ignore', 'ignore', 'inherit'] },
    );
    p.on('exit', (code) =>
      code === 0 ? resolve() : reject(new Error(`Asking the ${name} version failed.`)),
    );
  });
  return JSON.parse(readFileSync(output, 'utf8')) as Answers;
}

/** Where two answers differ, by path, with list positions left out. */
function differences(a: unknown, b: unknown, at = ''): { at: string; a: unknown; b: unknown }[] {
  if (Object.is(a, b)) return [];
  if (
    a &&
    b &&
    typeof a === 'object' &&
    typeof b === 'object' &&
    Array.isArray(a) === Array.isArray(b)
  ) {
    if (Array.isArray(a) && a.length !== (b as unknown[]).length)
      return [{ at: `${at}[] (how many)`, a: a.length, b: (b as unknown[]).length }];
    return [...new Set([...Object.keys(a), ...Object.keys(b)])].flatMap((k) =>
      differences((a as any)[k], (b as any)[k], Array.isArray(a) ? `${at}[]` : `${at}.${k}`),
    );
  }
  return [{ at: at || '(all of it)', a, b }];
}

const UUID = /[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/g;
/** The question without what it is about */
const kindOf = (q: string) =>
  q.startsWith('tool ')
    ? q.split(' ').slice(0, 2).join(' ')
    : q.replace(UUID, ':id').replace(/=[^&]*/g, '=…');

/** Books with as many passages come in any order, in both versions. */
function settle(a: { status: number; body: any }) {
  a.body?.passageTotalsByBook?.sort(
    (x: any, y: any) => y.total - x.total || (x.bookId < y.bookId ? -1 : 1),
  );
  return a;
}

function compareAnswers(was: Answers, is: Answers) {
  const all = Object.keys(was);
  let same = 0;
  const errors = new Map<string, number>();
  const found = new Map<string, { count: number; first: string }>();
  for (const q of all) {
    const [a, b] = [was[q], is[q]] as [
      { status: number; body: unknown },
      { status: number; body: unknown },
    ];
    const d = differences(settle(a), settle(b));
    if (!d.length) {
      same++;
      if (a.status !== 200)
        errors.set(`${kindOf(q)}: ${a.status}`, (errors.get(`${kindOf(q)}: ${a.status}`) ?? 0) + 1);
      continue;
    }
    for (const key of new Set(d.map((x) => `${kindOf(q)} → ${x.at}`))) {
      const first = JSON.stringify(d[0]).slice(0, 2000);
      const f = found.get(key) ?? { count: 0, first: `${q}\n              ${first}` };
      found.set(key, { ...f, count: f.count + 1 });
    }
  }
  check(same === all.length, `${n(all.length)} questions, ${n(same)} answers the same`);
  for (const [k, c] of errors) say(`          (${n(c)} × an error in both: ${k})`);
  for (const [k, { count, first }] of [...found].slice(0, 40)) {
    say(`          differs ${n(count)} ×: ${k}`);
    if (opts.show) say(`            ${first}`);
  }
}

// ---------------------------------------------------------------------------- all of it

const old = oldCode();
say(
  `Comparing ${old.name} with this version, on ${dump ? 'a copy of the backup' : `a made-up library of ${opts['made-up']} books`}.`,
);
const pg = await startPostgres(`carrel-dev-rehearsal-${process.pid}`, {
  minutes: 60,
  settings: ['shared_buffers=512MB', 'dynamic_shared_memory_type=mmap', 'max_connections=60'],
});
process.on('SIGINT', () => {
  pg.stop();
  process.exit(130);
});
try {
  const at = (database: string) => pg.url.replace(/[^/]+$/, database);
  const admin = postgres(pg.url, { max: 1, onnotice: () => {} });
  await admin`create database before`;
  let t0 = performance.now();
  if (dump) restore(pg, from(dump), 'before');
  // (A backup may be older than the version before, too.)
  await runMigrations(at('before'), path.join(old.dir, 'drizzle'));
  let before = connect(at('before'), { max: 4 });
  if (!dump) await makeLibrary(before.sql, Number(opts['made-up']));
  say(`${dump ? 'Restored' : 'Made'} in ${seconds(t0)}.`);

  const [me] = await before.sql<
    { id: string }[]
  >`select id from users order by created_at, id limit 1`;
  const [session, token] = [newToken(), TOKEN_PREFIX + newToken()];
  if (me) {
    // To ask as the owner, on these copies only. And opening a book makes it a deck, with an id of its own: do that first.
    await before.sql`insert into sessions (user_id, token_hash, kind) values (${me.id}::uuid, ${hashToken(session)}, 'device')`;
    await before.sql`insert into access_tokens (user_id, name, token_hash, hint, scope)
      values (${me.id}::uuid, 'Rehearsal', ${hashToken(token)}, 'xxxx', 'write')`;
    const decks = await before.sql`insert into decks (book_id) select id from books b
      where not exists (select 1 from decks d where d.book_id = b.id) returning id`;
    say(
      `(Added for the rehearsal: a session, an access token, and ${n(decks.length)} empty decks that opening a book would make.)`,
    );
  }
  await before.sql`analyze`;
  await before.close();
  await admin`create database after template before`;
  t0 = performance.now();
  await runMigrations(at('after'), path.join(SERVER, 'drizzle'));
  say(`The migration took ${seconds(t0)}.`);
  before = connect(at('before'), { max: 4 });
  const after = connect(at('after'), { max: 4 });
  if (!me) say('There is no account and there are no books, so there is nothing to compare.');
  else {
    await compareData(before.sql, after.sql, me.id);

    say('\nWhat the owner is answered, by the version before and by this one');
    const q = await questions(before.sql, me.id, Number(opts.books));
    // A transcript or read-along now shows only with every edition it is for, in the same book.
    const lost = await before.sql<{ kind: string; why: string; trashed: boolean; n: number }[]>`
      select i.kind, b.deleted_at is not null as trashed, count(*)::int as n,
        case when cardinality(i.sources) = 0 then 'names no edition'
          when exists (select 1 from unnest(i.sources) s where not exists (select 1 from editions e where e.id = s))
            then 'is for an edition that is gone'
          else 'is for an edition that is in another book now' end as why
      from derived_items i join books b on b.id = i.book_id
      where i.kind in ('transcript', 'read_along') and (cardinality(i.sources) = 0 or exists (
        select 1 from unnest(i.sources) s where not exists (
          select 1 from editions e where e.id = s and e.book_id = i.book_id)))
      group by 1, 2, 4 order by 1, 4, 2`;
    for (const l of lost)
      say(
        `  note    ${n(l.n)} × a ${l.kind.replace('_', '-')} that ${l.why}${l.trashed ? ' (its book is in the trash)' : ''}. This version leaves it out, so answers about it differ.`,
      );
    if (!lost.length)
      say('  (No transcript or read-along is without its editions: none will be left out.)');
    const about = { session, token, now: Date.now(), urls: q.urls, tools: q.tools };
    t0 = performance.now();
    const [was, is] = await Promise.all([
      ask(
        { ...about, code: old.dir, databaseUrl: at('before'), dir: path.join(work, 'files') },
        'old',
      ),
      ask(
        { ...about, code: SERVER, databaseUrl: at('after'), dir: path.join(work, 'files') },
        'new',
      ),
    ]);
    say(`  (About ${n(q.books)} of ${n(q.total)} books one by one, and all lists. ${seconds(t0)})`);
    compareAnswers(was, is);

    if (opts.times) {
      say('\nHow long it takes, in ms (median of 15, one at a time)');
      // Statistics as autovacuum leaves them, and no leftovers of the migration's own changes.
      for (const d of [before, after]) await d.sql`vacuum analyze`;
      const [book] = await before.sql<
        { id: string }[]
      >`select book_id as id from editions e join books b on b.id = e.book_id
        where b.deleted_at is null group by book_id order by count(*) desc, book_id limit 1`;
      const urls = {
        Home: '/library/home',
        'Books, first 60': '/books?limit=60',
        'Books by title, 60 further on': '/books?sort=title&limit=60&offset=60',
        'Books, by when opened': '/books?sort=opened&limit=60',
        Authors: '/authors',
        'One book': `/books/${book!.id}`,
        'Search, a common word': `/search?q=${encodeURIComponent(q.words[0]!)}`,
        'Search, a rare word': `/search?q=${encodeURIComponent(q.words.at(-1)!)}`,
        'Search in one book': `/search?q=${encodeURIComponent(q.words[0]!)}&bookId=${book!.id}`,
        'Study, summary': '/study/summary',
      };
      const time = (code: string, database: string, name: string) =>
        ask(
          {
            ...about,
            code,
            databaseUrl: at(database),
            dir: path.join(work, 'files'),
            urls: Object.values(urls),
            tools: [],
            times: 15,
          },
          name,
        );
      const rounds: Answers[] = [];
      rounds.push(await time(old.dir, 'before', 'old'), await time(SERVER, 'after', 'new'));
      const someone = await addSomeone(after.sql);
      await after.sql`vacuum analyze`;
      rounds.push(await time(SERVER, 'after', 'new'));
      say(
        `  ${''.padEnd(32)}${['before', 'after', 'with others'].map((h) => h.padStart(13)).join('')}`,
      );
      for (const [name, url] of Object.entries(urls))
        say(
          `  ${name.padEnd(32)}${rounds.map((r) => (r[url] as number).toFixed(1).padStart(13)).join('')}`,
        );
      say(
        `  (With others: one more person, who added ${n(someone.editions)} of the editions to books that are shared.)`,
      );
    }
  }
  await before.close();
  await after.close();
  await admin.end();
} finally {
  pg.stop();
  rmSync(work, { recursive: true, force: true });
}
say(problems ? `\n${problems} problems.` : '\nNothing is lost or changed.');
process.exit(problems ? 1 : 0);
