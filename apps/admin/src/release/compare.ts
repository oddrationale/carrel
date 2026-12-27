/**
 * Compares two database backups, one from just before a release went live and one from just after: did
 * every row survive? Both are restored into a throwaway Postgres on this computer, so nothing here
 * touches the server. It says how many rows of which table, never what is in them.
 */
import { execFileSync } from 'node:child_process';
import { closeSync, openSync } from 'node:fs';
import { join } from 'node:path';

/** Carrel's own bookkeeping, which moves all the time. */
const BOOKKEEPING = [
  'access_tokens',
  'backups',
  'jobs',
  'needs_look',
  'oauth_clients',
  'oauth_codes',
  'oauth_tokens',
  'removed_objects',
  'sessions',
  'sign_in_codes',
  'source_files',
  'sources',
  'token_activity',
];
/** These can change while people read. The original keys must all survive. */
const KEYS: Record<string, string[]> = {
  card_states: ['user_id', 'card_id'],
  progress: ['user_id', 'edition_id'],
  user_books: ['user_id', 'book_id'],
  user_settings: ['user_id', 'key'],
  settings: ['key'],
};

export interface TableDifference {
  table: string;
  before: number;
  /** Null: the table is gone */
  after: number | null;
  /** Rows from before that aren't there any more as they were: changed, or gone */
  gone: number;
  /** Rows that weren't there before as they are: changed, or new */
  fresh: number;
  missingKeys?: number;
}

export interface Comparison {
  migrations: { before: number; after: number };
  tables: number;
  rows: number;
  differences: TableDifference[];
}

export interface Verdict {
  notes: string[];
  problems: string[];
}

/** `accepted` are tables somebody has looked at, or that the update changes on purpose. */
export function judge(c: Comparison, accepted: string[] = []): Verdict {
  const notes: string[] = [];
  const problems: string[] = [];
  for (const d of c.differences) {
    if (BOOKKEEPING.includes(d.table) && d.after !== null) continue;
    const lost = d.before - (d.after ?? 0);
    const text =
      d.after === null
        ? `${d.table}: the table is gone (it had ${d.before} rows)`
        : `${d.table}: ${d.before} rows before, ${d.after} after; ${d.gone} changed or gone, ${d.fresh} changed or new`;
    const fine = d.after !== null && lost <= 0 && (d.missingKeys ?? d.gone) === 0;
    if (fine || accepted.includes(d.table)) notes.push(text);
    else problems.push(text);
  }
  return { notes, problems };
}

export function compareBackups(before: string, after: string, root: string): Comparison {
  const bin = execFileSync(join(root, 'scripts/dev/container.sh'), { encoding: 'utf8' }).trim();
  const name = `carrel-compare-${process.pid}`;
  const inside = (args: string[], stdin?: number) =>
    execFileSync(bin, ['exec', '-i', name, ...args], {
      encoding: 'utf8',
      maxBuffer: 2 ** 30,
      stdio: [stdin ?? 'ignore', 'pipe', 'pipe'],
    });
  const query = (database: string, sql: string) =>
    inside(['psql', '-XAtq', '-F', '\t', '-U', 'carrel', '-d', database, '-c', sql])
      .split('\n')
      .filter(Boolean)
      .map((l) => l.split('\t'));
  // It ends itself after a while, in case this process is killed before it can remove it.
  try {
    execFileSync(
      bin,
      // prettier-ignore
      ['run', '-d', '--rm', '--name', name, '-e', 'POSTGRES_USER=carrel', '-e', 'POSTGRES_PASSWORD=carrel',
       '--entrypoint', 'timeout', 'docker.io/pgvector/pgvector:pg17', '20m', 'docker-entrypoint.sh', 'postgres',
       '-c', 'fsync=off', '-c', 'synchronous_commit=off', '-c', 'full_page_writes=off'],
      { stdio: ['ignore', 'ignore', 'inherit'] },
    );
    // Over TCP: while it sets itself up, Postgres listens on its socket only.
    inside([
      'sh',
      '-c',
      'for i in $(seq 120); do pg_isready -q -h 127.0.0.1 -U carrel && exit 0; sleep 0.5; done; exit 1',
    ]);
    for (const [database, file] of [
      ['before', before],
      ['after', after],
    ] as const) {
      inside(['createdb', '-U', 'carrel', database]);
      const fd = openSync(file, 'r');
      try {
        inside(
          // Tables and rows only: making the search indexes takes most of the time, and nothing here needs them.
          // prettier-ignore
          ['pg_restore', '-U', 'carrel', '-d', database, '--no-owner', '--no-privileges', '--exit-on-error',
         '--section=pre-data', '--section=data'],
          fd,
        );
      } finally {
        closeSync(fd);
      }
    }
    const migrations = (database: string) =>
      Number(query(database, 'select count(*) from drizzle.__drizzle_migrations')[0]![0]);
    const columns = (database: string) => {
      const tables = new Map<string, string[]>();
      for (const [table, column] of query(
        database,
        `select c.table_name, c.column_name from information_schema.columns c
         join information_schema.tables t using (table_schema, table_name)
         where c.table_schema = 'public' and t.table_type = 'BASE TABLE' and c.is_generated = 'NEVER'
         order by 1, 2`,
      ))
        tables.set(table!, [...(tables.get(table!) ?? []), column!]);
      return tables;
    };
    const was = columns('before');
    const is = columns('after');
    const hash = (kept: string[]) =>
      `hashtextextended(row(${kept.map((c) => `t."${c}"`).join(', ')})::text, 0)`;
    const differences: TableDifference[] = [];
    let rows = 0;
    for (const [table, names] of was) {
      // The columns that both have: what an update adds or takes away shows in its own rehearsal.
      const kept = names.filter((c) => is.get(table)?.includes(c));
      const facts = (database: string) =>
        query(
          database,
          `select count(*), coalesce(sum(${hash(kept)}::numeric), 0) from "${table}" t`,
        )[0]!;
      if (!kept.length) {
        const n = Number(query('before', `select count(*) from "${table}"`)[0]![0]);
        differences.push({ table, before: n, after: null, gone: n, fresh: 0 });
        continue;
      }
      const [a, b] = [facts('before'), facts('after')];
      rows += Number(a[0]);
      if (a.join() === b.join()) continue;
      const keys = KEYS[table];
      const checkKeys = keys?.every((k) => kept.includes(k));
      const each = (database: string) =>
        query(
          database,
          `select ${hash(kept)}${checkKeys ? ', ' + hash(keys!) : ''} from "${table}" t`,
        );
      const left = new Map<string, number>();
      const missing = new Set<string>();
      for (const [h, key] of each('before')) {
        left.set(h!, (left.get(h!) ?? 0) + 1);
        if (key) missing.add(key);
      }
      let fresh = 0;
      for (const [h, key] of each('after')) {
        if (key) missing.delete(key);
        const n = left.get(h!) ?? 0;
        if (n) left.set(h!, n - 1);
        else fresh++;
      }
      const gone = [...left.values()].reduce((sum, n) => sum + n, 0);
      differences.push({
        table,
        before: Number(a[0]),
        after: Number(b[0]),
        gone,
        fresh,
        ...(checkKeys ? { missingKeys: missing.size } : {}),
      });
    }
    return {
      migrations: { before: migrations('before'), after: migrations('after') },
      tables: was.size,
      rows,
      differences,
    };
  } finally {
    // -v: or the volume with the restored library stays behind.
    try {
      execFileSync(bin, ['rm', '-f', '-v', name], { stdio: 'ignore' });
    } catch {
      /* Not there: it never started. What went wrong is the error to report. */
    }
  }
}
