/**
 * A rehearsal of an update before it runs on a real server: what one owner has, is told and can do must be the same
 * with it as with the version before, whether or not it changes the database.
 *
 *   mise run rehearse -- <backup.dump>        on a copy of a backup
 *   mise run rehearse -- --made-up 400        on a made-up library of that many books
 *
 * It restores the backup into a throwaway Postgres, copies that, runs the migration on the copy, and compares
 * the two: every row, whose everything is, every card's schedule, reviews per card and day. Then it asks the version
 * of the server from before (--old, a git ref or a checkout; the commit this branch started from) and this one for
 * all that the owner can read, by the API and as an agent, and compares the answers; then has the owner review
 * cards, take reviews back and put cards aside in both, and join, split, trash, restore and delete books, and
 * compares again. It prints counts, never titles. The backup is only read, and nothing here talks to a server.
 *
 *   --old <ref or folder>   the version to compare with
 *   --books <n>             how many books to ask about one by one (default 500, spread over the library)
 *   --times                 also: how long home, lists, a book, study and search take, before, after, and after
 *                           with a second person who added 5% of the editions and studies those books
 *   --show                  print the first differences in full (titles and all)
 */
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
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
import { isDeepStrictEqual, parseArgs } from 'node:util';
import postgres from 'postgres';
import { connect, runMigrations } from '../../src/db/index.js';
import { migrateUpTo } from '../old-library.js';
import { hashToken, newToken } from '../../src/lib/auth.js';
import { RATINGS, schedule, type RatingName } from '../../src/lib/fsrs.js';
import { TOKEN_PREFIX } from '../../src/services/tokens.js';
import { startPostgres, type ThrowawayPostgres } from '../postgres.js';
import type { Answers, Questions } from './ask.js';
import { addOthers, addSomeone, makeLibrary } from './made-up.js';
import { NEW_WORDS, shorter } from './words.js';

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
  if (count(dir) > count(SERVER))
    throw new Error(
      `${name} has more migrations than this version. Give an earlier one with --old.`,
    );
  if (count(dir) === count(SERVER)) say('(There is no migration between them.)');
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
    ['decks', 'owner_id'],
    ['card_states', 'user_id'],
    ['card_reviews', 'user_id'],
    ['derived_items', 'owner_id'],
  ] as const)
    await none(
      `${t}: all of whoever has the book`,
      after`select count(*)::int as n from ${after(t)} t join books b on b.id = ${
        t === 'card_states' || t === 'card_reviews'
          ? after`(select c.book_id from cards c where c.id = t.card_id)`
          : after`t.book_id`
      } where t.${after(column)} is distinct from b.owner_id`,
    );
  await none(
    'Every answer to a card has an id of its own',
    after`select (count(*) - count(distinct (user_id, answer_id)))::int as n from card_reviews`,
  );
  await none(
    'Every deck and note is private',
    after`select (select count(*) from decks where shared_at is not null)::int
      + (select count(*) from derived_items where shared_at is not null)::int as n`,
  );
  await none(
    'Every constraint has been checked',
    after`select count(*)::int as n from pg_constraint where not convalidated`,
  );
}

/** How every card goes, and its history, for the owner: kept with the card before, and with the person now. */
async function compareStudy(before: postgres.Sql, after: postgres.Sql, me: string) {
  const same = async (
    what: string,
    a: postgres.PendingQuery<any>,
    b: postgres.PendingQuery<any>,
  ) => {
    const [x, y] = await Promise.all([a, b]);
    const other = [...x.keys()].filter((i) => JSON.stringify(x[i]) !== JSON.stringify(y[i]));
    check(
      x.length === y.length && !other.length,
      `${what}: ${n(y.length)}, the same`,
      `${n(x.length)} before, ${n(other.length)} differ`,
    );
  };
  const schedule = (sql: postgres.Sql) => sql`state, due::text, stability, difficulty, reps, lapses,
    scheduled_days, learning_steps, last_review::text, suspended`;
  const perPerson = (sql: postgres.Sql) =>
    sql`select card_id as id, ${schedule(sql)} from card_states where user_id = ${me}::uuid order by card_id`;
  // (A version from before migration 0015 keeps the schedule with the card.)
  const [had] = await before<
    { own: boolean }[]
  >`select to_regclass('card_states') is not null as own`;
  await same(
    'Cards, with their state, due date, stability, difficulty, reps and lapses',
    had!.own
      ? perPerson(before)
      : before`select id, ${schedule(before)} from cards c
      where exists (select 1 from books b where b.id = c.book_id and b.owner_id = ${me}::uuid) order by id`,
    perPerson(after),
  );
  for (const s of await after<{ what: string; n: number }[]>`
    select case when suspended then 'put aside' else (array['new', 'learning', 'in review', 'relearning'])[state + 1] end as what,
      count(*)::int as n from card_states where user_id = ${me}::uuid group by 1 order by 1`)
    say(`          ${n(s.n).padStart(9)} ${s.what}`);
  const days = (sql: postgres.Sql, mine: postgres.PendingQuery<any>) => sql`
    select card_id, (reviewed_at at time zone 'UTC')::date::text as day, kind, count(*)::int as n, sum(rating)::int as ratings,
      sum(duration_ms)::text as ms, count(*) filter (where exists (select 1 from card_reviews v where v.voids_id = r.id))::int as undone
    from card_reviews r where ${mine} group by 1, 2, 3 order by 1, 2, 3`;
  await same(
    'Reviews, by card and day (and those taken back)',
    days(
      before,
      before`exists (select 1 from cards c join books b on b.id = c.book_id where c.id = r.card_id and b.owner_id = ${me}::uuid)`,
    ),
    days(after, after`r.user_id = ${me}::uuid`),
  );
  const [r] =
    await after`select count(*) filter (where kind = 'review')::int as reviews, count(*) filter (where kind = 'void')::int as undone,
    count(distinct reviewed_at::date)::int as days from card_reviews where user_id = ${me}::uuid`;
  say(`          (${n(r!.reviews)} reviews on ${n(r!.days)} days, ${n(r!.undone)} taken back)`);
  await compareReplay(after, me);
}

/**
 * When an answer arrives late or an older one is taken back, the ones after it are worked out again. How many of those
 * there are would then give what they gave. (Only to know: made-up reviews have nothing to do with their schedules,
 * and nothing is worked out again until then.)
 */
async function compareReplay(sql: postgres.Sql, me: string) {
  const rows = await sql<{ rating: number; at: Date; prev: any; then: any }[]>`
    select rating, reviewed_at as at, prev, coalesce(lead(prev) over (partition by card_id order by reviewed_at, r.id),
        (select jsonb_build_object('stability', s.stability, 'difficulty', s.difficulty, 'state', s.state, 'reps', s.reps)
          from card_states s where s.card_id = r.card_id and s.user_id = r.user_id)) as then
    from card_reviews r where kind = 'review' and user_id = ${me}::uuid
      and not exists (select 1 from card_reviews v where v.voids_id = r.id)`;
  const names = Object.keys(RATINGS) as RatingName[];
  const same = rows.filter(({ rating, at, prev, then }) => {
    if (!prev?.due) return false;
    const from = {
      ...prev,
      due: new Date(prev.due),
      lastReview: prev.lastReview ? new Date(prev.lastReview) : null,
    };
    const got = schedule(from, names[rating - 1]!, at);
    return (['stability', 'difficulty', 'state', 'reps'] as const).every((k) => got[k] === then[k]);
  });
  say(`          (${n(same.length)} of ${n(rows.length)} that count give the same again)`);
}

/** What the owner does next, in both: review, take back, put aside, reword, on cards of every kind. */
async function deeds(sql: postgres.Sql, me: string) {
  const cards = await sql<{ id: string }[]>`
    select id from (select c.id, c.state, row_number() over (partition by c.state, c.suspended order by md5(c.id::text)) as n
      from cards c join books b on b.id = c.book_id where b.owner_id = ${me}::uuid and b.deleted_at is null) x
    where n <= 15 order by n, state, id`;
  const undo = { method: 'POST', url: '/review/undo' };
  // As apps from API level 26 do it: with an id. (After all the others: an undo without one is about those only.)
  const named = cards.slice(0, 20).flatMap(({ id }, i) => {
    const answer = {
      method: 'POST',
      url: `/review/${id}`,
      body: { rating: i % 3 ? 'good' : 'again', durationMs: 2000 + i, id: randomUUID() },
    };
    const back = { ...undo, body: { reviewId: answer.body.id, cardId: id } };
    return i % 2 ? [answer] : [answer, back];
  });
  const plain = cards.flatMap(({ id }, i) => {
    const rate = (rating: string) => ({
      method: 'POST',
      url: `/review/${id}`,
      body: { rating, durationMs: 1000 + i },
    });
    const change = (body: object) => ({ method: 'PATCH', url: `/cards/${id}`, body });
    const rating = ['again', 'hard', 'good', 'easy'][i % 4]!;
    return [
      [rate(rating)],
      [rate(rating), undo],
      [rate('again'), rate(rating), undo],
      [change({ suspended: true })],
      [change({ suspended: false }), rate(rating)],
      [rate(rating), undo, undo],
      [change({ question: `Changed ${i}?` }), rate(rating), change({ suspended: true })],
    ][i % 7]!;
  });
  return [...plain, ...named];
}

/** What the owner does with books and editions, in both. (A backup has no book files, so none are added.) */
async function moves(sql: postgres.Sql, me: string) {
  const books = await sql<{ id: string }[]>`
    select b.id from books b where b.owner_id = ${me}::uuid and b.deleted_at is null and exists (
        select 1 from editions e where e.book_id = b.id)
      and not exists (select 1 from jobs j where j.book_id = b.id and j.status in ('queued', 'running'))
      and not exists (select 1 from files f join editions e on e.id = f.edition_id
        where e.book_id = b.id and f.object_key is null)
    order by (select count(*) from derived_items i where i.book_id = b.id)
      + (select count(*) from cards c where c.book_id = b.id) desc, md5(b.id::text) limit 24`;
  const act = (method: string, url: string, body?: object) => ({ method, url, body });
  const acts = [];
  for (let i = 0; i + 5 < books.length; i += 6) {
    const [a, b, c, d, e, f] = books.slice(i, i + 6).map((x) => x.id) as [string, ...string[]];
    const [moved] = await sql<{ id: string }[]>`
      select id from editions where book_id = ${b!}::uuid order by created_at, id limit 1`;
    // (One that joins the third as its companion: taking that out again leaves a shared book with what it had.)
    const others = await sql<{ id: string }[]>`
      select id from editions where book_id = ${d!}::uuid order by created_at desc, id limit 1`;
    // (`share`: that others see what joins a shared book, as they did up to API level 21, which doesn't know the word.)
    acts.push(
      act('POST', `/books/${a}/merge`, { bookIds: [b], share: true }),
      act('POST', `/books/${c}/merge`, { bookIds: [d], as: 'companion', share: true }),
      act('POST', `/editions/${moved!.id}/separate`),
      act('DELETE', `/editions/${others[0]!.id}`),
      act('DELETE', `/books/${e}`),
      act('DELETE', `/books/${f}`),
      act('POST', `/trash/${e}/restore`),
      act('DELETE', `/trash/${f}`),
      act('DELETE', `/books/${c}`),
      act('POST', `/books/${a}/derived`, {
        kind: 'summary',
        title: 'Rehearsed',
        format: 'markdown',
        body: 'Short.',
        provenance: { madeBy: 'owner' },
      }),
      act('POST', '/cards', { bookId: a, question: 'Rehearsed?', answer: 'Yes' }),
    );
  }
  return acts;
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
    { name: 'library_overview', args: {} },
    ...['authors', 'shelves', 'decks'].map((show) => ({
      name: 'library_overview',
      args: { show },
      was: { name: `list_${show}`, args: {} },
    })),
    // (How many they give by themselves differs.)
    ...[{ limit: 100 }, { limit: 100, offset: 100 }].map((args) => ({
      name: 'search_library',
      args,
      was: { name: 'list_books', args },
    })),
    ...words.map((query) => ({ name: 'search_library', args: { query } })),
    ...some.slice(0, 100).flatMap((book_id) => [
      { name: 'get_book', args: { book_id } },
      { name: 'read_text', args: { book_id }, was: { name: 'get_contents', args: { book_id } } },
      {
        name: 'get_study_material',
        args: { book_id, limit: 200 },
        was: { name: 'get_deck', args: { book_id, limit: 200 } },
      },
      { name: 'read_text', args: { book_id, chapter: 1 } },
    ]),
    ...derived.slice(0, 100).map((d) => ({
      name: 'get_study_material',
      args: { item_id: d.id },
      was: { name: 'get_notes', args: { item_id: d.id } },
    })),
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
      {
        cwd: SERVER,
        stdio: ['ignore', 'ignore', 'inherit'],
        // (Warnings name files and books.)
        env: { ...process.env, LOG_LEVEL: 'error' },
      },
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

/** What this version adds to answers that were there before. Only as additions: a value that changed is a difference. */
const NEW_FIELDS = [
  '/me → .body.user.role',
  '/sources → .body[].person',
  // Shelves of the shared library (0.10.0)
  '/shelves → .body.shared',
  '/shelves → .body.items[].canChange',
  '/books/:id → .body.sharedShelves',
  'act POST /books/:id/merge → .body.sharedShelves',
  'act POST /editions/:id/separate → .body.sharedShelves',
  // When a file was added, and which one is the second copy (0.13)
  '/books/:id → .body.editions[].addedAt',
  '/editions/:id → .body.addedAt',
  '/needs-a-look → .body.items[].editionId',
  // What there is of each book to read or listen to (API level 20)
  '/library/home → .body.continue[].formats',
  '/library/home → .body.recentlyAdded[].formats',
  '/library/home → .body.formats',
  '/library/home → .body.hasProgress',
  '/books → .body.items[].formats',
  '/search → .body.books[].formats',
  '/search → .body.passageBooks[].formats',
  '/library/search-books → .body.items[].formats',
  '/trash → .body.items[].formats',
  '/books/:id → .body.formats',
  'act POST /books/:id/merge → .body.formats',
  'act POST /editions/:id/separate → .body.formats',
  // Series in lists and search, and whether there are any (API level 21)
  '/library/home → .body.continue[].series',
  '/library/home → .body.recentlyAdded[].series',
  '/library/home → .body.hasSeries',
  '/books → .body.items[].series',
  '/search → .body.books[].series',
  '/search → .body.passageBooks[].series',
  '/search → .body.series',
  '/library/search-books → .body.items[].series',
  '/trash → .body.items[].series',
  'act POST /books/:id/merge → .body.series',
  'act POST /editions/:id/separate → .body.series',
  // Of a shared book, how many of its files only its owner sees (API level 22)
  '/library/home → .body.continue[].onlyYou',
  '/library/home → .body.recentlyAdded[].onlyYou',
  '/books → .body.items[].onlyYou',
  '/books/:id → .body.onlyYou',
  '/search → .body.books[].onlyYou',
  '/search → .body.passageBooks[].onlyYou',
  '/library/search-books → .body.items[].onlyYou',
  '/trash → .body.items[].onlyYou',
  'act POST /books/:id/merge → .body.onlyYou',
  'act POST /editions/:id/separate → .body.onlyYou',
  // What an answer to a card goes by (API level 26)
  'act POST /review/:id → .body.review',
];

/** What else this version answers differently on purpose, by question and field: what the old value is now. */
const NEW_VALUES: Record<string, (old: unknown) => unknown> = {
  '/derived/:id → .body.error.message': (m) => shorter(String(m)),
  '/derived/:id/content → .body.error.message': (m) => shorter(String(m)),
};

/** For what each version made anew */
const NEW_ID = '00000000-0000-4000-8000-000000000000';

function compareAnswers(was: Answers, is: Answers, but: string[] = [], known?: Set<string>) {
  const all = Object.keys(was);
  // (What each version made anew has an id of its own, and a cover's address says when the book was changed.)
  // (Agents get the start of an id.)
  const starts = new Set([...(known ?? [])].map((id) => id.slice(0, 8)));
  const sameNew = (a: Answers) =>
    JSON.parse(
      JSON.stringify(a)
        .replace(UUID, (id) => (known!.has(id) ? id : NEW_ID))
        .replace(/(\[|_id: )([0-9a-f]{8})(?![0-9a-f-])/g, (all, before, id) =>
          starts.has(id) ? all : `${before}${NEW_ID.slice(0, 8)}`,
        )
        .replace(/(\/cover\?v=)\d+/g, '$1'),
    ) as Answers;
  if (known) [was, is] = [sameNew(was), sameNew(is)];
  let same = 0;
  const errors = new Map<string, number>();
  const found = new Map<string, { count: number; first: string }>();
  const added = new Set<string>();
  for (const q of all) {
    const [asked, now] = [was[q], is[q]] as [
      { status: number; body: unknown },
      { status: number; body: unknown },
    ];
    let [a, b] = [asked, now];
    const words = NEW_WORDS[kindOf(q)];
    // (When the version before says it in the new words already, there is nothing to change.)
    if (words && typeof a.body === 'string' && typeof b.body === 'string' && a.body !== b.body) {
      a = { ...a, body: words.old(a.body) };
      if (words.now) b = { ...b, body: words.now(b.body as string) };
      if (a.body !== asked.body) added.add(`${kindOf(q)}, in other words`);
    }
    const d = differences(settle(a), settle(b)).filter((x) => {
      // (What is done with books is numbered.)
      // (Whatever a list was asked for with.)
      const what = `${kindOf(q).replace(/\?.*| \(\d+\)$/, '')} → ${x.at}`;
      if (x.a === undefined && NEW_FIELDS.includes(what)) return !added.add(what);
      const now = NEW_VALUES[what];
      if (now && isDeepStrictEqual(now(x.a), x.b)) return !added.add(`${what}, changed`);
      return !but.some((e) => x.at.endsWith(e));
    });
    if (!d.length) {
      same++;
      if (a.status >= 300)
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
  for (const k of added) say(`          (new: ${k})`);
  for (const [k, c] of errors) say(`          (${n(c)} × an error in both: ${k})`);
  for (const [k, { count, first }] of [...found].slice(0, 40)) {
    say(`          differs ${n(count)} ×: ${k}`);
    if (opts.show) say(`            ${first}`);
  }
  if (found.size)
    say(
      `          Is this on purpose? Then list it in ${path.relative(ROOT, import.meta.filename)}: a new field in NEW_FIELDS, other words for agents in NEW_WORDS (words.ts), another value in NEW_VALUES. Otherwise a release with a database change stops right before going live.`,
    );
}

// ---------------------------------------------------------------------------- all of it

const old = oldCode();
say(
  `Comparing ${old.name} with this version, on ${dump ? 'a copy of the backup' : `a made-up library of ${opts['made-up']} books`}.`,
);
const pg = await startPostgres(`carrel-dev-rehearsal-${process.pid}`, {
  minutes: 60,
  // A small made-up library fits in memory (400 books take about 600 MB of it); a real one may not.
  inMemory: !dump && Number(opts['made-up']) <= 400,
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
  // The made-up library is one from before cards had owners (0015), so that updates since then run on it too.
  else
    await migrateUpTo(at('before'), path.join(old.dir, 'drizzle'), 14, path.join(work, 'until-14'));
  if (!dump) {
    const { sql, close } = connect(at('before'), { max: 4 });
    await makeLibrary(sql, Number(opts['made-up']));
    await close();
  }
  // (A backup may be older than the version before, too.)
  await runMigrations(at('before'), path.join(old.dir, 'drizzle'));
  if (!dump) {
    const { sql, close } = connect(at('before'), { max: 1 });
    await addOthers(sql);
    await close();
  }
  let before = connect(at('before'), { max: 4 });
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
    const decks =
      await before.sql`insert into decks (book_id, owner_id) select id, owner_id from books b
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
    say('\nWhat the owner has studied');
    await compareStudy(before.sql, after.sql, me.id);

    say('\nWhat the owner is answered, by the version before and by this one');
    const q = await questions(before.sql, me.id, Number(opts.books));
    const about = { session, token, now: Date.now(), urls: q.urls, tools: q.tools };
    t0 = performance.now();
    const both = (more: Partial<Questions> = {}) =>
      Promise.all(
        (
          [
            [old.dir, 'before'],
            [SERVER, 'after'],
          ] as const
        ).map(([code, database]) =>
          ask(
            { ...about, ...more, code, databaseUrl: at(database), dir: path.join(work, 'files') },
            database,
          ),
        ),
      ) as Promise<[Answers, Answers]>;
    const [was, is] = await both();
    say(`  (About ${n(q.books)} of ${n(q.total)} books one by one, and all lists. ${seconds(t0)})`);
    compareAnswers(was, is);

    const acts = await deeds(before.sql, me.id);
    say(
      `\nAfter ${n(acts.length)} more reviews, undos and changes to cards, made with each version`,
    );
    const cards = /^\/(decks|study|review)/;
    compareAnswers(
      ...(await both({ acts, urls: q.urls.filter((u) => cards.test(u)), tools: [] })),
      // (When a card was last changed is by the database's clock.)
      ['.updatedAt'],
      // (An answer that was sent without an id gets one of its own from each version.)
      new Set(JSON.stringify([was, q, acts]).match(UUID)),
    );
    await compareStudy(before.sql, after.sql, me.id);

    const changes = await moves(before.sql, me.id);
    say(
      `\nAfter ${n(changes.length)} times joining, splitting, trashing, restoring and deleting books, made with each version`,
    );
    const known = new Set(JSON.stringify([was, q, changes]).match(UUID));
    const [wasThen, isThen] = await both({ acts: changes });
    const worked = Object.entries(wasThen).filter(
      ([k, a]) => k.startsWith('act ') && typeof a === 'object' && a.status < 300,
    );
    say(`  (${n(worked.length)} of them worked in the version before.)`);
    const clocks = ['updated', 'created', 'added', 'trashed', 'lastUsed'].map((c) => `.${c}At`);
    compareAnswers(wasThen, isThen, [...clocks, '.deleteAfter'], known);

    if (opts.times) {
      say('\nHow long it takes, in ms (median of 15, one at a time)');
      // Statistics as autovacuum leaves them, and no leftovers of the migration's own changes.
      for (const d of [before, after]) await d.sql`vacuum analyze`;
      const [book] = await before.sql<
        { id: string }[]
      >`select book_id as id from editions e join books b on b.id = e.book_id
        where b.deleted_at is null group by book_id order by count(*) desc, book_id limit 1`;
      const [deck] = await before.sql<{ id: string }[]>`
        select d.id from decks d join books b on b.id = d.book_id join cards c on c.deck_id = d.id
        where b.deleted_at is null group by d.id order by count(*) desc, d.id limit 1`;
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
        'Study, statistics': '/study/stats',
        'Study, next card': '/review/next',
        'Study, next card of one deck': `/review/next?deckId=${deck?.id}`,
        Decks: '/decks',
        'One deck': `/decks/${deck?.id}`,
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
