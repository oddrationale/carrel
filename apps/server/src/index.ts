/**
 * Carrel entry point. Role by argv: `server` (HTTP API + static files), `worker` (imports, watcher,
 * scheduled scans) or `all` (both in one process, for local development).
 */
import { mkdir } from 'node:fs/promises';
import { serve } from '@hono/node-server';
import { PgBoss } from 'pg-boss';
import { config, VERSION } from './config.js';
import { connect, runMigrations, waitForMigrations } from './db/index.js';
import { EventHub } from './lib/events.js';
import { log } from './lib/log.js';
import type { Ctx } from './services/context.js';
import { createApp } from './api/app.js';
import { startWorker } from './worker/index.js';

type Role = 'server' | 'worker' | 'all';

async function main() {
  const role = (process.argv[2] ?? 'server') as Role;
  if (!['server', 'worker', 'all'].includes(role)) {
    console.error(`Unknown role "${role}". Use: server | worker | all`);
    process.exit(2);
  }
  log.setRole(role);
  log.info(`Carrel ${VERSION} starting`, {
    role,
    libraryDir: config.libraryDir,
    sourcesDir: config.sourcesDir,
    ...(role !== 'worker'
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
  await boss.createQueue('narration', { retryLimit: 0, expireInSeconds: 23 * 3600 });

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
    const app = createApp(ctx);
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
