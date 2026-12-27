/**
 * Carrel entry point. Role by argv: `server` (HTTP API + static files), `worker` (imports, watcher,
 * scheduled scans and backups) or `all` (everything in one process, for local development).
 * `restore <file|latest> [--force]` replaces the database with a backup (stop the server and worker first).
 * `sign-in-link [email]` prints a link and a code that sign someone in once, for when they can't otherwise.
 * `passwords-on` turns passwords on again, after the owner turned them off.
 * `agent-reads` shows which operations of the API agents ran, and what they looked for and didn't find.
 */
import { mkdir, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { serve } from '@hono/node-server';
import { PgBoss } from 'pg-boss';
import { config, secretProblem, VERSION } from './config.js';
import { connect, runMigrations, waitForMigrations } from './db/index.js';
import { EventHub } from './lib/events.js';
import { log } from './lib/log.js';
import type { AppCtx } from './services/context.js';
import { asSystem } from './services/system-viewer.js';
import { readCounts } from './services/agent-reads.js';
import { createApp } from './api/app.js';
import { startWorker } from './worker/index.js';
import { closeParser } from './worker/parse.js';
import { restoreDatabase } from './services/backups.js';
import { IMPORT_QUEUE } from './services/library-jobs.js';
import { moveToDisk } from './services/storage.js';
import { findPerson } from './services/people.js';
import {
  codeLink,
  makeRecoveryCode,
  passwordsOn,
  passwordsSetOff,
  passwordsWork,
  RECOVERY_MINUTES,
} from './services/sign-in.js';

type Role = 'server' | 'worker' | 'all';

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
        'The server or worker is still connected to the database. Stop them first ' +
          '(docker compose stop server worker), or add --force.',
      );
      process.exit(1);
    }
  } finally {
    await database.close();
  }
  log.info('restoring the database', { file });
  await restoreDatabase(config, file);
  log.info('database restored; start the server and worker again', { file });
}

/** Bring the library's files back from the bucket to this disk. Stop the worker first, or it moves them again. */
async function storageToDisk() {
  const database = connect(config.databaseUrl, { max: 2 });
  try {
    const r = await moveToDisk(asSystem({ sql: database.sql, config }, 'storage'));
    log.info('files are back on disk', { ...r });
    if (r.failed) process.exitCode = 1;
  } finally {
    await database.close();
  }
}

/** A way back in for someone who can't sign in. Whoever can run this can read the whole database anyway. */
async function signInLink(email: string | undefined) {
  const database = connect(config.databaseUrl, { max: 1 });
  try {
    const ctx = asSystem({ sql: database.sql, config }, 'sign-in');
    const person = await findPerson(ctx, email);
    if (!person) {
      console.error(
        email
          ? `No account has the email ${email}.`
          : `There is no account yet. Set the server up at ${config.publicUrl}/setup.`,
      );
      process.exitCode = 1;
      return;
    }
    const code = await makeRecoveryCode(ctx, person.id);
    console.log(
      `\nSigns in ${person.name} (${person.email}), once, in the next ${RECOVERY_MINUTES} minutes:\n\n` +
        `  ${codeLink(config.publicUrl, code)}\n\n` +
        `Or choose “Use a one-time code” where you sign in, on the web or in the app, and enter\n\n  ${code}\n\n` +
        // (This process may not have the settings for email that the server has, so it doesn't look at those.)
        ((await passwordsSetOff(ctx)) ? '' : 'You can choose a new password at the same time. ') +
        'Don’t share either: they open your library.\n',
    );
  } finally {
    await database.close();
  }
}

/** Without looking at anything else: it's for when something doesn't work. */
async function turnPasswordsOn() {
  const database = connect(config.databaseUrl, { max: 1 });
  try {
    await passwordsOn(asSystem({ sql: database.sql, config }, 'sign-in'));
    console.log(
      '\nPasswords work again, the same ones as before. If you don’t know yours, `sign-in-link` lets you choose a new one.\n',
    );
  } finally {
    await database.close();
  }
}

/** For deciding about the trial (#209). */
async function agentReads() {
  const database = connect(config.databaseUrl, { max: 1 });
  try {
    const { ran, missed } = await readCounts(asSystem({ sql: database.sql, config }, 'clean-up'));
    const lines = (some: { what: string; n: number }[]) =>
      some.map((r) => `  ${String(r.n).padStart(5)}  ${r.what}`).join('\n') || '  Nothing yet.';
    console.log(
      `\nOperations that agents ran:\n${lines(ran)}\n\nWhat they looked for and didn’t find, by word:\n${lines(missed)}\n`,
    );
  } finally {
    await database.close();
  }
}

/** What the owner should know about email: in the log, as in Settings. */
async function checkMail(ctx: AppCtx) {
  if (config.mailProblem) log.warn(config.mailProblem);
  if (config.agentProblem) log.warn(config.agentProblem);
  if ((await passwordsSetOff(ctx)) && (await passwordsWork(ctx)))
    log.warn('Passwords are turned off, but this server can’t send email, so they work for now.');
}

/** A new server asks for a code from its log, so that whoever finds it first can't make it theirs. */
async function announceSetup(ctx: AppCtx) {
  const [someone] = await ctx.sql`select 1 from users limit 1`;
  if (someone) return;
  // (Not through `log`, so that it shows at every LOG_LEVEL.)
  console.log(
    `\nThis server has no account yet. Open ${config.publicUrl}/setup and enter this setup code:\n\n` +
      `  ${ctx.setupCode}\n\nIt works once. Starting the server again prints a new one.\n`,
  );
}

async function main() {
  if (process.argv[2] === 'restore') return restore(process.argv.slice(3));
  if (process.argv[2] === 'storage-to-disk') return storageToDisk();
  if (process.argv[2] === 'sign-in-link') return signInLink(process.argv[3]);
  if (process.argv[2] === 'passwords-on') return turnPasswordsOn();
  if (process.argv[2] === 'agent-reads') return agentReads();
  const role = (process.argv[2] ?? 'server') as Role;
  if (!['server', 'worker', 'all'].includes(role)) {
    console.error(
      `Unknown role "${role}". Use: server | worker | all | restore | storage-to-disk | sign-in-link | passwords-on | agent-reads`,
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

  const ctx: AppCtx = {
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
    await announceSetup(ctx);
    await checkMail(ctx);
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
    closeParser();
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
