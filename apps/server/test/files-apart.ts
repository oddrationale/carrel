/**
 * For the tests that no book file is lost when people's files move apart: the ways that happens, a library with its
 * files on disk or in the bucket, and each way stopped at every step.
 */
import postgres from 'postgres';
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vite-plus/test';
import type { PersonCtx } from '../src/services/context.js';
import { removeEdition } from '../src/services/editions.js';
import { FileMoves } from '../src/services/file-moves.js';
import { mergeBooks, separateEdition } from '../src/services/move-editions.js';
import { stopSharingBook } from '../src/services/sharing.js';
import { deleteFromTrash } from '../src/services/trash.js';
import { filesAreRight, gather, rowsAreRight, sweep, toBucket, type Added } from './added-world.js';
import {
  asOwner,
  ctx,
  everyRow,
  library,
  other,
  owner,
  settle,
  startWorld,
  stopWorld,
} from './access-world.js';
import { FakeS3 } from './fake-s3.js';
import { MARK } from './full-library.js';
import { RealS3 } from './real-s3.js';

export let added: Added;
export let s3: FakeS3;

export function useWorld(name: string) {
  beforeAll(async () => {
    await startWorld(name);
    // (With CARREL_TEST_S3, a real S3-compatible server on this computer: real-s3.ts.)
    const real = process.env.CARREL_TEST_S3;
    s3 = real ? (new RealS3(real) as unknown as FakeS3) : new FakeS3();
    await s3.start();
  });
  afterAll(async () => {
    s3?.server.close();
    await stopWorld();
  });
  afterEach(() => {
    vi.restoreAllMocks();
    delete (ctx.config as { libraryS3?: unknown }).libraryS3;
  });
}

type Where = 'on disk' | 'in the bucket';
/** A fresh library, with its files there. */
export async function start(where: Where) {
  delete (ctx.config as { libraryS3?: unknown }).libraryS3;
  added = await gather();
  s3.objects.clear();
  if (where === 'in the bucket') {
    ctx.config.libraryS3 = { ...s3.config(), prefix: 'library/' };
    await toBucket();
  }
}

interface Change {
  what: string;
  /** What comes before it */
  first?: () => Promise<unknown>;
  who: () => PersonCtx;
  run: (as: PersonCtx) => Promise<unknown>;
  /** The files that are still there, by title, when it's done */
  left: string[];
}
export const OWNERS = [`${MARK} Nights`, `${MARK} Nights again`, `${MARK} Nights by ear`];
export const THEIRS = ['Pip aloud', 'Pip’s copy', 'Pip’s draft'];
export const REST = [`${MARK} Days`, `${MARK} Lost`];
export const CHANGES: Change[] = [
  {
    what: 'stopping sharing',
    who: () => owner.ctx,
    run: (as) => stopSharingBook(as, library.book),
    left: [...OWNERS, ...THEIRS, ...REST],
  },
  {
    what: 'deleting for good',
    first: () => asOwner('DELETE', `/books/${library.book}`),
    who: () => owner.ctx,
    run: (as) => deleteFromTrash(as, library.book),
    left: [...THEIRS, ...REST],
  },
  {
    what: 'joining into a private book',
    who: () => owner.ctx,
    run: (as) => mergeBooks(as, library.book, library.other),
    left: [...OWNERS, ...THEIRS, ...REST],
  },
  {
    what: 'taking one’s own file out',
    who: () => other.ctx,
    run: (as) => separateEdition(as, added.audio),
    left: [...OWNERS, ...THEIRS, ...REST],
  },
  {
    what: 'removing one’s own file',
    who: () => other.ctx,
    run: (as) => removeEdition(as, added.copy),
    left: [...OWNERS, 'Pip aloud', 'Pip’s draft', ...REST],
  },
];

export const titles = async () =>
  (
    await ctx.sql<{ title: string }[]>`
      select e.title from editions e join files f on f.edition_id = e.id`
  )
    .map((e) => e.title)
    .sort();
export const inOnePiece = async (strays = false) => {
  await settle();
  await filesAreRight({ strays, s3 });
  await rowsAreRight();
};

/** What a transaction has asked of the database. */
interface Asked {
  n: number;
  last?: string;
  begun?: boolean;
}

/** A query as postgres.js makes it: `handler` sends it, when it's awaited. */
interface Query {
  strings: readonly string[];
  handler: (query: Query) => void;
  reject: (error: Error) => void;
}

/**
 * Their context, with a database that fails the `n`th query of the transaction. (Clearing up is another.) Only
 * what is sent counts: a piece of a query is never sent by itself, and failing where one is made is the same stop
 * as at the query before it, many times over.
 */
function failingAt(as: PersonCtx, n: number, asked: Asked): PersonCtx {
  const sql = new Proxy(ctx.sql, {
    get(target, key) {
      if (key !== 'begin') return Reflect.get(target, key);
      if (asked.begun) return target.begin.bind(target);
      asked.begun = true;
      return (work: (tx: unknown) => unknown) =>
        target.begin((tx) =>
          work(
            new Proxy(tx, {
              apply(t, self, args) {
                const made = Reflect.apply(t as never, self, args) as Partial<Query>;
                const send = made.handler;
                // (What postgres.js keeps on the handler, its settings among it, stays on it.)
                if (send)
                  made.handler = Object.assign((query: Query) => {
                    asked.last = query.strings.join(' … ').replace(/\s+/g, ' ').trim();
                    if (++asked.n === n) query.reject(new Error('Stopped here.'));
                    else send(query);
                  }, send);
                return made;
              },
            }),
          ),
        );
    },
  });
  return { ...as, sql: sql as postgres.Sql };
}

/** Where a test that goes step by step stands. */
interface Stand {
  step: number;
  doing: string;
  since: number;
  from: number;
  asked: Asked;
}

/** For a test that ran out of time: how far it was, and what the database and the bucket were waiting for. */
async function whereItStands(at: Stand) {
  const seconds = (from: number) => `${((Date.now() - from) / 1000).toFixed(1)} s`;
  const told = [
    `Stood at step ${at.step}, ${at.doing}: ${seconds(at.since)} in that, ${seconds(at.from)} in all.`,
    `The last query of the change: ${at.asked.last?.slice(0, 300) ?? 'none yet'}`,
    `Asked of the bucket and not answered: ${[...(s3.unanswered ?? [])].map((r) => `${r.method} ${r.url}`).join(', ') || 'nothing'}`,
  ];
  const sql = postgres(ctx.config.databaseUrl, { max: 1, connect_timeout: 5 });
  try {
    const sessions = await sql`
      select pid, state, wait_event_type, wait_event, pg_blocking_pids(pid) as blocked_by,
        round(extract(epoch from clock_timestamp() - xact_start), 1)::text as seconds_in_transaction,
        left(regexp_replace(query, '\\s+', ' ', 'g'), 200) as query
      from pg_stat_activity
      where datname = current_database() and pid <> pg_backend_pid()
      order by xact_start`;
    told.push(...sessions.map((s) => JSON.stringify(s)));
  } catch (e) {
    told.push(`(The database didn’t say: ${(e as Error).message})`);
  } finally {
    await sql.end({ timeout: 1 });
  }
  return told.join('\n');
}

/** A database that fails when all of a transaction is done but the saving. */
const dyingAtTheEnd = () =>
  new Proxy(ctx.sql, {
    get: (target, key) =>
      key !== 'begin'
        ? Reflect.get(target, key)
        : (work: (tx: postgres.TransactionSql) => unknown) =>
            target.begin(async (tx) => {
              await work(tx);
              throw new Error('Stopped here.');
            }),
  }) as postgres.Sql;

/** Each change, whole and stopped at every step. */
export const stoppedAnywhere = (where: Where) =>
  describe.each(CHANGES)('$what', ({ first, who, run, left }) => {
    beforeEach(async () => {
      await start(where);
      await first?.();
      await settle();
    });

    const done = async (strays = false) => {
      await inOnePiece(strays);
      expect(await titles()).toEqual([...left].sort());
      if (where === 'on disk') return;
      // Once what nobody has any more is cleared, everything else is still there.
      await sweep();
      await filesAreRight({ strays, s3 });
      expect(s3.objects.size).toBe(left.length);
    };
    const nothingChanged = async (before: Record<string, string>, strays = false) => {
      expect(await everyRow()).toEqual(before);
      await filesAreRight({ strays, s3 });
    };

    it('leaves every file where the library says it is', async () => {
      await run(who());
      await done();
    });

    it('stopped by the database at any step, changes nothing and works the next time', async ({
      signal,
      onTestFailed,
    }) => {
      const at: Stand = { step: 0, doing: '', since: 0, from: Date.now(), asked: { n: 0 } };
      let told: Promise<string> | undefined;
      const tell = () => (told ??= whereItStands(at));
      // (The moment the time is up, before anything is cleared away.)
      signal.addEventListener('abort', () => void tell());
      onTestFailed(async () => console.error(await tell()));
      const now = (doing: string) => Object.assign(at, { doing, since: Date.now() });

      const before = await everyRow();
      let steps = 0;
      for (let n = 1; ; n++) {
        // (A test whose time is up goes on by itself, into the tests after it.)
        signal.throwIfAborted();
        const asked: Asked = { n: 0 };
        Object.assign(at, { step: n, asked });
        now('running the change');
        const stopped = await run(failingAt(who(), n, asked)).then(
          () => null,
          (e: Error) => e.message,
        );
        if (stopped === null) {
          // (Nor did it go on past a stop.)
          expect(asked.n).toBeLessThan(n);
          break;
        }
        expect(stopped).toBe('Stopped here.');
        now('checking that nothing changed');
        await nothingChanged(before);
        steps = n;
      }
      expect(steps).toBeGreaterThan(5);
      now('checking what is left');
      await done();
    });

    it('stopped by the disk at any file, changes nothing and works the next time', async () => {
      const before = await everyRow();
      for (let n = 1; ; n++) {
        let at = 0;
        for (const name of ['place', 'copy'] as const) {
          const real = FileMoves.prototype[name] as (...args: unknown[]) => Promise<unknown>;
          vi.spyOn(FileMoves.prototype, name).mockImplementation(async function (
            this: FileMoves,
            ...args: unknown[]
          ) {
            const out = await Reflect.apply(real, this, args);
            // (The worst moment: the file is there, and nothing knows yet.)
            if (++at === n) throw new Error('No space left.');
            return out as never;
          } as never);
        }
        const stopped = await run(who()).then(
          () => null,
          (e: Error) => e.message,
        );
        vi.restoreAllMocks();
        if (stopped === null) break;
        expect(stopped).toBe('No space left.');
        await nothingChanged(before);
      }
      await done();
    });

    it('when the server dies before it’s saved, nothing changed, and it works afterwards', async () => {
      const before = await everyRow();
      vi.spyOn(FileMoves.prototype as any, 'clear').mockResolvedValue(undefined);
      const dying = { ...who(), sql: dyingAtTheEnd() };
      await expect(run(dying)).rejects.toThrow('Stopped here.');
      vi.restoreAllMocks();
      await nothingChanged(before, true);
      await run(who());
      await done(true);
    });

    it('when the server dies just after it’s saved, every file is where the library says', async () => {
      vi.spyOn(FileMoves.prototype as any, 'clear').mockResolvedValue(undefined);
      await run(who());
      vi.restoreAllMocks();
      await done(true);
    });

    it('when it’s saved but nobody hears so any more, every file is where the library says', async () => {
      const unheard = new Proxy(ctx.sql, {
        get: (target, key) =>
          key !== 'begin'
            ? Reflect.get(target, key)
            : async (work: (tx: postgres.TransactionSql) => unknown) => {
                await target.begin(work);
                throw new Error('The connection is gone.');
              },
      });
      await expect(run({ ...who(), sql: unheard })).rejects.toThrow('The connection is gone.');
      await done(true);
    });

    it('when the last word of the database is missing, both places stay', async () => {
      await ctx.sql`create or replace function stop_here() returns trigger language plpgsql as
        $$ begin raise exception 'Not saved.'; end $$`;
      const tables = ['editions', 'books'];
      for (const t of tables)
        await ctx.sql
          .unsafe(`create constraint trigger stop_here after insert or update or delete on ${t}
          deferrable initially deferred for each row execute function stop_here()`);
      const before = await everyRow();
      try {
        await expect(run(who())).rejects.toThrow('Not saved.');
      } finally {
        for (const t of tables) await ctx.sql.unsafe(`drop trigger stop_here on ${t}`);
      }
      await nothingChanged(before, true);
      await run(who());
      await done(true);
    });
  });
