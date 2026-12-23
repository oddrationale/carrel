/**
 * Database backups: pg_dump files in BACKUP_DIR (custom format), kept 7 daily and 4 weekly by default,
 * with an optional off-server copy in an S3-compatible bucket, and a restore that replaces the database
 * in one transaction.
 */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import type { Backup, BackupKind, BackupsResponse } from '@carrel/shared';
import type { Config } from '../config.js';
import type { AppCtx, PersonCtx, SystemCtx } from './context.js';
import { checkRunsServer } from './access.js';
import { notFound } from '../lib/http.js';
import { log } from '../lib/log.js';
import { Bucket } from '../lib/s3.js';

export const BACKUP_QUEUE = 'backup';
/** Backups made with "Back up now" that are kept. */
export const KEEP_MANUAL = 3;
const API = '/api/v1';
/** With a backup's id: held by the worker for as long as it makes that backup. */
const MAKING = 727_008;

interface BackupRow {
  id: string;
  kind: BackupKind;
  status: Backup['status'];
  file_name: string | null;
  size_bytes: number | null;
  error: string | null;
  remote_key: string | null;
  remote_error: string | null;
  created_at: Date;
  finished_at: Date | null;
}

function backupFromRow(r: BackupRow): Backup {
  const b: Backup = {
    id: r.id,
    kind: r.kind,
    status: r.status,
    createdAt: r.created_at.toISOString(),
    uploaded: !!r.remote_key,
  };
  if (r.finished_at) b.finishedAt = r.finished_at.toISOString();
  if (r.size_bytes != null) b.sizeBytes = Number(r.size_bytes);
  if (r.error) b.error = r.error;
  if (r.remote_error) b.uploadError = r.remote_error;
  if (r.status === 'done' && r.file_name) b.downloadUrl = `${API}/backups/${r.id}/download`;
  return b;
}

async function getBackup(app: AppCtx, id: string): Promise<BackupRow | undefined> {
  const [row] = await app.sql<BackupRow[]>`select * from backups where id = ${id}::uuid`;
  return row;
}

export async function listBackups(ctx: PersonCtx): Promise<BackupsResponse> {
  checkRunsServer(ctx);
  const rows = await ctx.sql<BackupRow[]>`select * from backups order by created_at desc limit 50`;
  return {
    items: rows.map(backupFromRow),
    schedule: ctx.config.backupCron,
    offsite: !!ctx.config.backupS3,
    keepDaily: ctx.config.backupKeepDaily,
    keepWeekly: ctx.config.backupKeepWeekly,
  };
}

/** "Back up now": queue a backup for the worker, or return the one already waiting or running. */
export async function requestBackup(ctx: PersonCtx): Promise<Backup> {
  checkRunsServer(ctx);
  const { sql } = ctx;
  await failInterrupted(ctx);
  const [pending] = await sql<BackupRow[]>`
    select * from backups where status in ('queued', 'running') and created_at > now() - interval '6 hours'
    order by created_at desc limit 1`;
  if (pending) return backupFromRow(pending);
  const [row] = await sql<BackupRow[]>`
    insert into backups (kind, user_id) values ('manual', ${ctx.viewer.userId}::uuid) returning *`;
  if (ctx.enqueue) await ctx.enqueue(BACKUP_QUEUE, { backupId: row!.id });
  return backupFromRow(row!);
}

/** One backup's state (for MCP tasks); null when there's none for the viewer. */
export async function backupStatus(ctx: PersonCtx, id: string): Promise<Backup | null> {
  if (ctx.viewer.role !== 'owner') return null;
  const row = await getBackup(ctx, id);
  return row ? backupFromRow(row) : null;
}

/** Absolute path of a finished backup's file, for downloading. */
export async function backupFile(
  ctx: PersonCtx,
  id: string,
): Promise<{ abs: string; name: string }> {
  checkRunsServer(ctx);
  const row = await getBackup(ctx, id);
  if (!row || row.status !== 'done' || !row.file_name) throw notFound('Backup not found.');
  const abs = path.join(ctx.config.backupDir, path.basename(row.file_name));
  if (!existsSync(abs)) throw notFound('This backup’s file is no longer on the server.');
  return { abs, name: row.file_name };
}

// ---------------------------------------------------------------------------
// pg_dump / pg_restore / psql
// ---------------------------------------------------------------------------

function pgBin(config: Pick<Config, 'pgBinDir'>, name: string): string {
  return config.pgBinDir ? path.join(config.pgBinDir, name) : name;
}

/** Connection for the Postgres tools: the URL without its password (which goes in PGPASSWORD). */
export function pgConnection(databaseUrl: string): { dbname: string; env: Record<string, string> } {
  const u = new URL(databaseUrl);
  const password = decodeURIComponent(u.password);
  u.password = '';
  return { dbname: u.toString(), env: password ? { PGPASSWORD: password } : {} };
}

function spawnTool(
  bin: string,
  args: string[],
  env: Record<string, string>,
  stdio: ['ignore' | 'pipe', 'ignore' | 'pipe'],
) {
  const p = spawn(bin, args, { env: { ...process.env, ...env }, stdio: [...stdio, 'pipe'] });
  const name = path.basename(bin);
  let err = '';
  p.stderr?.on('data', (d: Buffer) => {
    err = (err + d.toString()).slice(-4000);
  });
  const exited = new Promise<void>((resolve, reject) => {
    p.on('error', (e: NodeJS.ErrnoException) =>
      reject(
        new Error(
          e.code === 'ENOENT'
            ? `${name} isn’t installed (set PG_BIN_DIR to its folder).`
            : `${name}: ${e.message}`,
        ),
      ),
    );
    p.on('close', (code) =>
      code === 0
        ? resolve()
        : reject(
            new Error(
              `${name} failed (exit ${code}): ${err.trim().split('\n').slice(-3).join(' ')}`,
            ),
          ),
    );
  });
  return { p, exited };
}

/** pg_dump the whole database to `file` (custom format: compressed, restorable with pg_restore). */
export async function dumpDatabase(config: Config, file: string): Promise<void> {
  const { dbname, env } = pgConnection(config.databaseUrl);
  const dump = spawnTool(
    pgBin(config, 'pg_dump'),
    ['--format=custom', `--file=${file}`, `--dbname=${dbname}`],
    env,
    ['ignore', 'ignore'],
  );
  await dump.exited;
}

/** Drops every schema of the database (so nothing newer than the dump is left behind). */
const WIPE_SQL = `DO $$ DECLARE r record; BEGIN
  FOR r IN SELECT nspname FROM pg_namespace
           WHERE nspname NOT LIKE 'pg\\_%' AND nspname <> 'information_schema' LOOP
    EXECUTE format('DROP SCHEMA %I CASCADE', r.nspname);
  END LOOP;
  CREATE SCHEMA public;
END $$;`;

/**
 * Replace the database with a backup, in one transaction: if anything fails, nothing changes.
 * pg_restore turns the dump into SQL for psql; COMMIT is sent only after pg_restore read the whole
 * dump without an error. Stop the server and the worker first.
 */
export async function restoreDatabase(config: Config, file: string): Promise<void> {
  if (!existsSync(file)) throw new Error(`No such file: ${file}`);
  const { dbname, env } = pgConnection(config.databaseUrl);
  const psql = spawnTool(
    pgBin(config, 'psql'),
    ['--no-psqlrc', '--quiet', '--set=ON_ERROR_STOP=1', `--dbname=${dbname}`, '--file=-'],
    env,
    ['pipe', 'ignore'],
  );
  const restore = spawnTool(
    pgBin(config, 'pg_restore'),
    ['--no-owner', '--no-privileges', '--file=-', file],
    env,
    ['ignore', 'pipe'],
  );
  // If psql stops early (an SQL error), stop pg_restore too instead of leaving it blocked on its output.
  psql.p.on('close', () => restore.p.kill());
  const stdin = psql.p.stdin!;
  stdin.on('error', () => {}); // psql stopped early; its exit code says why
  stdin.write(`BEGIN;\n${WIPE_SQL}\n`);
  restore.p.stdout!.pipe(stdin, { end: false });
  const restored = await restore.exited.then(
    () => null,
    (e: Error) => e,
  );
  // Without COMMIT, psql ends at end of input and Postgres rolls the transaction back.
  stdin.end(restored ? undefined : 'COMMIT;\n');
  const applied = await psql.exited.then(
    () => null,
    (e: Error) => e,
  );
  if (applied) throw applied;
  if (restored) throw restored;
}

// ---------------------------------------------------------------------------
// Worker side
// ---------------------------------------------------------------------------

function fileNameFor(id: string, kind: BackupKind, at: Date): string {
  const stamp = at
    .toISOString()
    .replace(/\.\d+Z$/, 'Z')
    .replace(/:/g, '-');
  return `carrel-${stamp}-${kind}-${id.slice(0, 8)}.dump`;
}

/**
 * Marks backups whose worker stopped or crashed as failed, so that they don't stand in the way of new ones.
 * Such a worker's connection is gone, and the lock with it; one that is still busy has it, also when a new
 * worker has started already. (Versions from before this lock don't take it, but their pg_dump is connected.)
 * After restoring a backup its own row is here too: it was running when it was saved. Files stay as they are.
 */
export async function failInterrupted(app: AppCtx): Promise<number> {
  const { count } = await app.sql`
    update backups set status = 'failed', error = 'Interrupted', finished_at = now()
    where status = 'running' and pg_try_advisory_xact_lock(${MAKING}, hashtext(id::text))
      and not exists (select 1 from pg_stat_activity
        where datname = current_database() and application_name = 'pg_dump')`;
  if (count) log.warn('a backup was interrupted', { count });
  return count;
}

/** Make the backup for a queued row: dump, upload the off-server copy, then prune old backups. */
export async function runBackup(ctx: SystemCtx, id: string): Promise<Backup> {
  const { sql, config } = ctx;
  const row = await getBackup(ctx, id);
  if (!row) throw new Error(`No backup ${id}`);
  if (row.status === 'done') return backupFromRow(row);
  // The lock's transaction does nothing else, and ends with this worker if not before.
  const name = await sql.begin(async (lock) => {
    await lock`select pg_advisory_xact_lock(${MAKING}, hashtext(${row.id}))`;
    return makeDump(ctx, row);
  });
  if (name && config.backupS3) {
    const bucket = new Bucket(config.backupS3);
    const key = bucket.key(name);
    try {
      await bucket.upload(key, path.join(config.backupDir, name));
      await sql`update backups set remote_key = ${key}, remote_error = null where id = ${id}::uuid`;
      log.info('backup copied to the bucket', { key });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      await sql`update backups set remote_error = ${msg} where id = ${id}::uuid`;
      log.error('backup upload failed', { key, error: msg });
    }
  }
  if (name)
    await pruneBackups(ctx).catch((e) => log.warn('pruning backups failed', { error: String(e) }));
  return backupFromRow((await getBackup(ctx, id))!);
}

/** The dump's file name; null when it failed. */
async function makeDump(ctx: SystemCtx, { id, kind }: BackupRow): Promise<string | null> {
  const { sql, config } = ctx;
  await sql`update backups set status = 'running', error = null where id = ${id}::uuid`;
  const name = fileNameFor(id, kind, new Date());
  const abs = path.join(config.backupDir, name);
  const partial = `${abs}.partial`;
  const t0 = Date.now();
  try {
    await mkdir(config.backupDir, { recursive: true });
    await dumpDatabase(config, partial);
    await rename(partial, abs);
    const { size } = await stat(abs);
    await sql`update backups set status = 'done', error = null, file_name = ${name}, size_bytes = ${size},
      finished_at = now()
      where id = ${id}::uuid`;
    log.info('backup made', { kind, file: name, bytes: size, ms: Date.now() - t0 });
    return name;
  } catch (e) {
    await rm(partial, { force: true }).catch(() => {});
    const msg = e instanceof Error ? e.message : String(e);
    await sql`update backups set status = 'failed', error = ${msg}, finished_at = now() where id = ${id}::uuid`;
    log.error('backup failed', { kind, error: msg });
    return null;
  }
}

/**
 * The scheduled backup. It counts as the weekly one when the last weekly backup is about a week old,
 * otherwise as a daily one. Skipped while another backup is running.
 */
export async function scheduledBackup(ctx: SystemCtx, now = new Date()): Promise<Backup | null> {
  const { sql } = ctx;
  await failInterrupted(ctx);
  const [busy] = await sql`
    select 1 from backups where status = 'running' and created_at > now() - interval '6 hours'`;
  if (busy) return null;
  const [weekly] = await sql<{ created_at: Date }[]>`
    select created_at from backups where kind = 'weekly' and status = 'done' order by created_at desc limit 1`;
  const sixAndAHalfDays = 6.5 * 86_400_000;
  const kind: BackupKind =
    ctx.config.backupKeepWeekly > 0 &&
    (!weekly || now.getTime() - weekly.created_at.getTime() >= sixAndAHalfDays)
      ? 'weekly'
      : 'daily';
  const [row] = await sql<
    { id: string }[]
  >`insert into backups (kind) values (${kind}) returning id`;
  return runBackup(ctx, row!.id);
}

/** Keep the newest daily, weekly and manual backups; delete older files, bucket copies and rows. */
export async function pruneBackups(ctx: SystemCtx): Promise<number> {
  const { sql, config } = ctx;
  const bucket = config.backupS3 ? new Bucket(config.backupS3) : null;
  const keep: [BackupKind, number][] = [
    ['daily', config.backupKeepDaily],
    ['weekly', config.backupKeepWeekly],
    ['manual', KEEP_MANUAL],
  ];
  let removed = 0;
  const drop = async (r: BackupRow) => {
    if (r.file_name)
      await rm(path.join(config.backupDir, path.basename(r.file_name)), { force: true });
    if (r.remote_key && bucket) {
      try {
        await bucket.remove(r.remote_key);
      } catch (e) {
        // Keep the row so the next prune tries again.
        log.warn('could not delete an old backup from the bucket', {
          key: r.remote_key,
          error: String(e),
        });
        return;
      }
    }
    await sql`delete from backups where id = ${r.id}::uuid`;
    removed++;
  };
  for (const [kind, n] of keep) {
    const old = await sql<BackupRow[]>`
      select * from backups where kind = ${kind} and status = 'done' order by created_at desc offset ${n}`;
    for (const r of old) await drop(r);
  }
  const failed = await sql<BackupRow[]>`
    select * from backups where status = 'failed' and created_at < now() - interval '14 days'`;
  for (const r of failed) await drop(r);
  return removed;
}
