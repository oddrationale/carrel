import { readFileSync } from 'node:fs';
import path from 'node:path';
import postgres from 'postgres';
import { drizzle, type PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import * as schema from './schema.js';
import { log } from '../lib/log.js';

export type DB = PostgresJsDatabase<typeof schema>;

export interface Database {
  sql: postgres.Sql;
  close: () => Promise<void>;
}

export function connect(url: string, opts: { max?: number } = {}): Database {
  const sql = postgres(url, {
    max: opts.max ?? 10,
    onnotice: () => {},
    // int8 (counts, sizes, durations) as JS numbers
    types: {
      bigint: {
        to: 20,
        from: [20],
        parse: (x: string) => Number(x),
        serialize: (x: number) => String(x),
      },
    },
    connection: { application_name: 'carrel' },
  });
  // Note: drizzle is only used for migrations, on its own connection: its postgres-js driver replaces the
  // client's json/date serializers, which would break raw `sql.json()` and Date results here.
  return { sql, close: () => sql.end({ timeout: 5 }) };
}

const MIGRATION_LOCK = 727_001;

/** Run migrations under an advisory lock (server role). */
export async function runMigrations(url: string, migrationsDir: string): Promise<void> {
  const sql = postgres(url, { max: 1, onnotice: () => {} });
  const db = drizzle(sql, { schema });
  await sql`select pg_advisory_lock(${MIGRATION_LOCK})`;
  try {
    await sql`create extension if not exists pg_trgm`;
    await sql`create extension if not exists unaccent`;
    await migrate(db, { migrationsFolder: migrationsDir });
  } catch (e) {
    // A migration that stops says why (RAISE EXCEPTION). Drizzle would show its whole text instead.
    const why = (e as { cause?: { code?: string; message?: string } }).cause;
    if (why?.code === 'P0001') throw new Error(why.message, { cause: e });
    throw e;
  } finally {
    await sql`select pg_advisory_unlock(${MIGRATION_LOCK})`.catch(() => {});
    await sql.end({ timeout: 5 });
  }
}

function expectedMigrationCount(migrationsDir: string): number {
  const journal = JSON.parse(
    readFileSync(path.join(migrationsDir, 'meta', '_journal.json'), 'utf8'),
  ) as {
    entries: unknown[];
  };
  return journal.entries.length;
}

/** Wait until the server has applied every migration (worker role). */
export async function waitForMigrations(
  database: Database,
  migrationsDir: string,
  timeoutMs = 300_000,
) {
  const expected = expectedMigrationCount(migrationsDir);
  const start = Date.now();
  let warned = false;
  for (;;) {
    try {
      const rows = await database.sql<{ n: number }[]>`
        select count(*)::int as n from drizzle.__drizzle_migrations`;
      if ((rows[0]?.n ?? 0) >= expected) return;
    } catch {
      // table not there yet
    }
    if (Date.now() - start > timeoutMs)
      throw new Error('Timed out waiting for database migrations');
    if (!warned) {
      log.info('waiting for the server to run database migrations');
      warned = true;
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
}

export { schema };
