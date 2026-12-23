/**
 * Carrel entry point. Role by argv: `server` (HTTP API + static files), `worker` (imports, watcher,
 * scheduled scans and backups), `agent` (the librarian's agent service) or `all` (everything in one
 * process, for local development).
 * `restore <file|latest> [--force]` replaces the database with a backup (stop the server and worker first).
 */
import { mkdir, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { serve } from '@hono/node-server';
import { PgBoss } from 'pg-boss';
import { config, secretProblem, VERSION } from './config.js';
import { connect, runMigrations, waitForMigrations } from './db/index.js';
import { EventHub } from './lib/events.js';
import { log } from './lib/log.js';
import type { Ctx } from './services/context.js';
import { createApp } from './api/app.js';
import { startWorker } from './worker/index.js';
import { restoreDatabase } from './services/backups.js';
import { IMPORT_QUEUE } from './services/library-jobs.js';
import { moveToDisk } from './services/storage.js';

type Role = 'server' | 'worker' | 'agent' | 'all';

/** `restore <file|latest> [--force]`: replace the database with a backup. */
async function restore(args: string[]) {
  const force = args.includes('--force');
  const what = args.find((a) => !a.startsWith('--'));
  if (!what) {
    console.error(
      'Usage: restore <file|latest> [--force]\n' +
        `  <file>   a backup file, or its name in BACKUP_DIR (${config.backupDir})\n` +
        '  latest   the newest backup in BACKUP_DIR\n' +
        '  --force  restore even while the server or worker is connected to the database',
    );
    process.exit(2);
  }
  let file = what;
  if (what === 'latest') {
    const names = (await readdir(config.backupDir).catch(() => [] as string[])).filter((n) =>
      n.endsWith('.dump'),
    );
    const dated = await Promise.all(
      names.map(async (n) => ({ n, at: (await stat(path.join(config.backupDir, n))).mtimeMs })),
    );
    dated.sort((a, b) => b.at - a.at);
    if (!dated[0]) throw new Error(`No backups in ${config.backupDir}`);
    file = path.join(config.backupDir, dated[0].n);
  } else if (!what.includes('/')) {
    file = path.join(config.backupDir, what);
  }
  const database = connect(config.databaseUrl, { max: 1 });
  try {
    const [busy] = await database.sql<{ n: number }[]>`
      select count(*)::int as n from pg_stat_activity
      where datname = current_database() and pid <> pg_backend_pid() and application_name like 'carrel%'`;
    if (busy && busy.n > 0 && !force) {
      console.error(
        'The server, worker or agent is still connected to the database. Stop them first ' +
          '(docker compose stop server worker agent), or add --force.',
      );
      process.exit(1);
    }
  } finally {
    await database.close();
  }
  log.info('restoring the database', { file });
  await restoreDatabase(config, file);
  log.info('database restored; start the server, worker and agent again', { file });
}

/** Bring the library's files back from the bucket to this disk. Stop the worker first, or it moves them again. */
async function storageToDisk() {
  const database = connect(config.databaseUrl, { max: 2 });
  try {
    const r = await moveToDisk({ sql: database.sql, config });
    log.info('files are back on disk', { ...r });
    if (r.failed) process.exitCode = 1;
  } finally {
    await database.close();
  }
}

/** The librarian's agent service. Its libraries are large, so only this role loads them. */
async function startAgent(port: number, hostname?: string) {
  const { selfHostedProfile, startService } = await import('@carrel/agent');
  const profile = await selfHostedProfile(config.databaseUrl);
  const service = await startService({
    profile,
    sessionSecret: config.sessionSecret,
    port,
    ...(hostname ? { hostname } : {}),
  });
  return {
    port: service.port,
    async stop() {
      await service.close();
      await profile.close();
    },
  };
}

async function main() {
  if (process.argv[2] === 'restore') return restore(process.argv.slice(3));
  if (process.argv[2] === 'storage-to-disk') return storageToDisk();
  const role = (process.argv[2] ?? 'server') as Role;
  if (!['server', 'worker', 'agent', 'all'].includes(role)) {
    console.error(
      `Unknown role "${role}". Use: server | worker | agent | all | restore | storage-to-disk`,
    );
    process.exit(2);
  }
  log.setRole(role);
  const problem = secretProblem();
  if (problem?.refuse) {
    log.error(problem.message);
    process.exit(1);
  }
  if (problem) log.warn(problem.message);
  log.info(`Carrel ${VERSION} starting`, {
    role,
    libraryDir: config.libraryDir,
    sourcesDir: config.sourcesDir,
    ...(role === 'server' || role === 'all'
      ? { webDir: config.webDir, readerDir: config.readerDir, port: config.port }
      : {}),
  });

  const database = connect(config.databaseUrl, { max: role === 'worker' ? 5 : 10 });
  // Wait for Postgres to accept connections (compose may start us first).
  for (let i = 0; ; i++) {
    try {
      await database.sql`select 1`;
      break;
    } catch (e) {
      if (i >= 60) throw e;
      if (i === 0) log.info('waiting for Postgres…');
      await new Promise((r) => setTimeout(r, 1000));
    }
  }

  if (role === 'agent') {
    await waitForMigrations(database, config.migrationsDir);
    await database.close();
    const agent = await startAgent(config.agentPort ?? 3100);
    log.info(`the librarian’s service listens on port ${agent.port}`);
    const stop = () => {
      setTimeout(() => process.exit(1), 10_000).unref();
      void agent.stop().finally(() => process.exit(0));
    };
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
    return;
  }

  if (role === 'worker') await waitForMigrations(database, config.migrationsDir);
  else await runMigrations(config.databaseUrl, config.migrationsDir);

  await mkdir(config.libraryDir, { recursive: true }).catch((e) =>
    log.warn('cannot create LIBRARY_DIR', { error: String(e) }),
  );

  const boss = new PgBoss({
    connectionString: config.databaseUrl,
    schema: 'pgboss',
    max: 4,
    application_name: `carrel-${role}`,
    // Only the worker runs maintenance and cron.
    supervise: role !== 'server',
    schedule: role !== 'server',
  });
  boss.on('error', (e: unknown) => log.error('pg-boss error', { error: String(e) }));
  await boss.start();
  await boss.createQueue('scan', { retryLimit: 1, expireInSeconds: 6 * 3600 });
  await boss.createQueue(IMPORT_QUEUE, { retryLimit: 0, expireInSeconds: 6 * 3600 });
  await boss.createQueue('backup', { retryLimit: 0, expireInSeconds: 6 * 3600 });

  const ctx: Ctx = {
    sql: database.sql,
    config,
    enqueue: (name, data, opts) => boss.send(name, data, opts ?? {}),
  };

  const stops: (() => Promise<void>)[] = [];

  if (role === 'server' || role === 'all') {
    const hub = new EventHub(database.sql);
    await hub.start();
    ctx.hub = hub;
    if (role === 'all' && config.librarian && !config.agentUrl) {
      const agent = await startAgent(0, '127.0.0.1');
      config.agentUrl = `http://127.0.0.1:${agent.port}`;
      stops.push(() => agent.stop());
    }
    const app = createApp(ctx);
    await ctx.librarian?.recover();
    stops.push(async () => ctx.librarian?.close());
    const server = serve(
      { fetch: app.fetch, port: config.port, hostname: process.env.HOST ?? '0.0.0.0' },
      (info) => {
        log.info(`listening on http://localhost:${info.port}`);
      },
    );
    stops.push(
      () =>
        new Promise<void>((resolve) => {
          server.close(() => resolve());
          setTimeout(resolve, 3000).unref();
        }),
    );
  }

  if (role === 'worker' || role === 'all') {
    stops.push(await startWorker(ctx, boss));
  }

  let stopping = false;
  const shutdown = async (sig: string) => {
    if (stopping) return;
    stopping = true;
    log.info(`received ${sig}, shutting down`);
    const t = setTimeout(() => process.exit(1), 15_000);
    t.unref();
    for (const s of stops.reverse()) await s().catch(() => {});
    await boss.stop({ graceful: true, timeout: 5000 }).catch(() => {});
    await database.close().catch(() => {});
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

main().catch((e) => {
  log.error('fatal', { error: e instanceof Error ? (e.stack ?? e.message) : String(e) });
  process.exit(1);
});
