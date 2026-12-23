import { existsSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import path from 'node:path';
import chokidar, { type FSWatcher } from 'chokidar';
import { PgBoss } from 'pg-boss';
import type { Ctx } from '../services/context.js';
import { absSourcePath, getJob, requestScan } from '../services/sources.js';
import { EventHub, publish } from '../lib/events.js';
import { log } from '../lib/log.js';
import { walkUnits } from './scan.js';
import {
  forgetTries,
  importUnit,
  measureCovers,
  type AddedUnit,
  type ImportOutcome,
} from './import.js';
import { repairAudioDetails } from './repair-details.js';
import { splitLongNarrations } from './audiobook-parts.js';
import { BACKUP_QUEUE, runBackup, scheduledBackup } from '../services/backups.js';
import { emptyOldTrash } from '../services/trash.js';
import { cleanupUploads } from '../services/uploads.js';
import {
  IMPORT_QUEUE,
  resumeLibraryJobs,
  runLibraryJob,
  uncountRunningJobs,
} from '../services/library-jobs.js';
import { pruneActivity } from '../services/tokens.js';
import { pruneOAuth } from '../services/oauth.js';
import { startBucketMover } from '../services/storage.js';

export const QUEUES = {
  scan: 'scan',
  scanAll: 'scan-all',
  backupScheduled: 'backup-scheduled',
  trashCleanup: 'trash-cleanup',
} as const;

async function setJob(
  ctx: Ctx,
  id: string,
  patch: { status?: string; progress?: number | null; label?: string; error?: string | null },
) {
  const { sql } = ctx;
  await sql`
    update jobs set
      status = coalesce(${patch.status ?? null}, status),
      progress = ${patch.progress === undefined ? sql`progress` : patch.progress},
      label = coalesce(${patch.label ?? null}, label),
      error = ${patch.error === undefined ? sql`error` : patch.error},
      started_at = case when ${patch.status ?? null}::text = 'running' and started_at is null then now() else started_at end,
      finished_at = case when ${patch.status ?? null}::text in ('done', 'failed') then now() else finished_at end
    where id = ${id}::uuid`;
  const job = await getJob(ctx, id);
  if (job) await publish(sql, { type: 'job', data: job });
}

/** A big first scan can add thousands; its result lists the first ones. */
const MAX_LISTED = 100;

/** What a scan found, kept in its job row (`result`). */
export interface ScanResult {
  added: AddedUnit[];
  addedCount: number;
  /** Second copies of files already in the library, left out */
  copies: number;
  unreadable: number;
}

/** Scan one source (or all) and import what's new. Updates the jobs row as it goes. */
export async function runScan(
  ctx: Ctx,
  jobId: string | null,
  sourceId: string | null,
): Promise<Record<ImportOutcome, number>> {
  const { sql, config } = ctx;
  const counts: Record<ImportOutcome, number> = {
    imported: 0,
    skipped: 0,
    duplicate: 0,
    unreadable: 0,
  };
  const added: AddedUnit[] = [];
  const sources = sourceId
    ? await sql<
        { id: string; path: string; label: string }[]
      >`select id, path, label from sources where id = ${sourceId}::uuid`
    : await sql<
        { id: string; path: string; label: string }[]
      >`select id, path, label from sources order by created_at`;
  if (jobId) await setJob(ctx, jobId, { status: 'running', progress: 0 });
  let failed: string | null = null;
  try {
    for (const src of sources) {
      await sql`update sources set status = 'scanning', error = null where id = ${src.id}::uuid`;
      void publish(sql, { type: 'library', data: { reason: 'sources' } });
      try {
        const root = await absSourcePath(config.sourcesDir, src.path);
        if (!existsSync(root)) throw new Error('This folder is missing.');
        const units = await walkUnits(root);
        let last = 0;
        for (let i = 0; i < units.length; i++) {
          const u = units[i]!;
          try {
            const r = await importUnit(ctx, u, { id: src.id, label: src.label });
            counts[r.outcome]++;
            if (r.outcome === 'imported') added.push(r.added);
          } catch (e) {
            counts.unreadable++;
            log.error('import failed', {
              path: u.path,
              error: e instanceof Error ? (e.stack ?? e.message) : String(e),
            });
          }
          if (jobId && Date.now() - last > 1000) {
            last = Date.now();
            await setJob(ctx, jobId, {
              progress: (i + 1) / units.length,
              label: `Importing from ${src.label} · ${i + 1} of ${units.length}`,
            });
          }
        }
        await sql`update sources set status = 'idle', last_scan_at = now(), error = null where id = ${src.id}::uuid`;
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        failed = msg;
        await sql`update sources set status = 'error', error = ${msg}, last_scan_at = now() where id = ${src.id}::uuid`;
      }
      void publish(sql, { type: 'library', data: { reason: 'sources' } });
    }
  } finally {
    if (jobId) {
      const summary =
        counts.imported > 0
          ? `Added ${counts.imported} ${counts.imported === 1 ? 'item' : 'items'}`
          : 'Nothing new found';
      // What an agent that asked for the scan is told (src/mcp/tasks.ts).
      const result: ScanResult = {
        added: added.slice(0, MAX_LISTED),
        addedCount: added.length,
        copies: counts.duplicate,
        unreadable: counts.unreadable,
      };
      await sql`update jobs set result = ${sql.json(result as never)} where id = ${jobId}::uuid`;
      await setJob(
        ctx,
        jobId,
        failed && sources.length === 1
          ? { status: 'failed', error: failed, progress: 1 }
          : { status: 'done', progress: 1, label: summary },
      );
    }
  }
  log.info('scan finished', { ...counts, sourceId });
  return counts;
}

/** Watches source folders and requests a scan when files change. */
class SourceWatcher {
  private watchers = new Map<string, FSWatcher>();
  private timers = new Map<string, NodeJS.Timeout>();
  private chain: Promise<void> = Promise.resolve();
  constructor(private ctx: Ctx) {}

  /** Serialized so overlapping calls never create two watchers for one source. */
  sync(): Promise<void> {
    this.chain = this.chain
      .then(() => this.doSync())
      .catch((e) => log.warn('watcher sync failed', { error: String(e) }));
    return this.chain;
  }

  private async doSync(): Promise<void> {
    const rows = await this.ctx.sql<{ id: string; path: string }[]>`select id, path from sources`;
    const want = new Map<string, string>();
    for (const r of rows) {
      try {
        want.set(r.id, await absSourcePath(this.ctx.config.sourcesDir, r.path));
      } catch {
        /* missing */
      }
    }
    for (const [id, w] of this.watchers) {
      if (!want.has(id)) {
        await w.close();
        this.watchers.delete(id);
      }
    }
    for (const [id, abs] of want) {
      if (this.watchers.has(id) || !existsSync(abs)) continue;
      const w = chokidar.watch(abs, {
        ignoreInitial: true,
        ignored: (p: string) => /(^|[/\\])\.[^/\\]/.test(p) || p.endsWith('.part'),
        awaitWriteFinish: { stabilityThreshold: 4000, pollInterval: 500 },
        usePolling: this.ctx.config.watchPolling,
        interval: 10_000,
        binaryInterval: 30_000,
      });
      w.on('all', () => this.nudge(id));
      w.on('error', (e) => log.warn('watcher error', { sourceId: id, error: String(e) }));
      this.watchers.set(id, w);
      log.info('watching source', {
        sourceId: id,
        path: abs,
        polling: this.ctx.config.watchPolling,
      });
    }
  }

  private nudge(sourceId: string) {
    clearTimeout(this.timers.get(sourceId));
    this.timers.set(
      sourceId,
      setTimeout(() => {
        this.timers.delete(sourceId);
        requestScan(this.ctx, sourceId).catch((e) =>
          log.warn('scan request failed', { error: String(e) }),
        );
      }, 8000),
    );
  }

  async close() {
    for (const t of this.timers.values()) clearTimeout(t);
    for (const w of this.watchers.values()) await w.close();
  }
}

export async function startWorker(ctx: Ctx, boss: PgBoss): Promise<() => Promise<void>> {
  await boss.createQueue(QUEUES.scan, { retryLimit: 1, expireInSeconds: 6 * 3600 });
  await boss.createQueue(QUEUES.scanAll, { retryLimit: 0 });
  await boss.schedule(QUEUES.scanAll, ctx.config.scanCron, {});

  await boss.work<{ jobId: string | null; sourceId: string | null }>(
    QUEUES.scan,
    { localConcurrency: 1, pollingIntervalSeconds: 2 },
    async ([job]) => {
      if (!job) return;
      const { jobId, sourceId } = job.data;
      try {
        await runScan(ctx, jobId, sourceId);
      } catch (e) {
        if (jobId)
          await setJob(ctx, jobId, {
            status: 'failed',
            error: e instanceof Error ? e.message : String(e),
          });
        throw e;
      }
    },
  );
  await boss.work(QUEUES.scanAll, { localConcurrency: 1, pollingIntervalSeconds: 30 }, async () => {
    await requestScan(ctx);
  });

  // Adding large editions and chapter audio (small ones run in the server).
  await boss.createQueue(IMPORT_QUEUE, { retryLimit: 0, expireInSeconds: 6 * 3600 });
  await resumeLibraryJobs(ctx);
  await boss.work<{ jobId: string }>(
    IMPORT_QUEUE,
    { localConcurrency: 1, pollingIntervalSeconds: 2 },
    async ([job]) => {
      if (job) await runLibraryJob(ctx, job.data.jobId);
    },
  );

  // Data safety: scheduled database backups ("Back up now" sends to BACKUP_QUEUE) and the trash's auto-empty.
  const tz = ctx.config.timezone;
  await boss.createQueue(BACKUP_QUEUE, { retryLimit: 0, expireInSeconds: 6 * 3600 });
  await boss.createQueue(QUEUES.backupScheduled, { retryLimit: 0, expireInSeconds: 6 * 3600 });
  if (ctx.config.backupCron)
    await boss.schedule(QUEUES.backupScheduled, ctx.config.backupCron, {}, { tz, missed: 'once' });
  else await boss.unschedule(QUEUES.backupScheduled);
  await boss.work<{ backupId: string }>(
    BACKUP_QUEUE,
    { localConcurrency: 1, pollingIntervalSeconds: 5 },
    async ([job]) => {
      if (job) await runBackup(ctx, job.data.backupId);
    },
  );
  await boss.work(
    QUEUES.backupScheduled,
    { localConcurrency: 1, pollingIntervalSeconds: 30 },
    async () => {
      await scheduledBackup(ctx);
    },
  );
  await boss.createQueue(QUEUES.trashCleanup, { retryLimit: 1 });
  await boss.schedule(QUEUES.trashCleanup, '17 4 * * *', {}, { tz, missed: 'once' });
  await boss.work(
    QUEUES.trashCleanup,
    { localConcurrency: 1, pollingIntervalSeconds: 60 },
    async () => {
      await emptyOldTrash(ctx);
      // Uploads that were never added to a book.
      await cleanupUploads(ctx);
      await pruneActivity(ctx);
      await pruneOAuth(ctx);
    },
  );
  // Backups left "running" or "queued" by a stopped worker.
  await ctx.sql`update backups set status = 'failed', error = 'Interrupted', finished_at = now()
    where status in ('queued', 'running') and created_at < now() - interval '6 hours'`;

  // Scan jobs left "running" by a crashed worker.
  await ctx.sql`update jobs set status = 'failed', error = 'Interrupted', finished_at = now()
    where status = 'running' and kind = 'scan' and started_at < now() - interval '6 hours'`;
  // Narrated audiobooks saved as one very long file don't play on Android; store them as parts.
  void splitLongNarrations(ctx).catch((e) =>
    log.warn('splitting long audiobooks failed', { error: String(e) }),
  );

  void measureCovers(ctx).catch((e) => log.warn('measuring covers failed', { error: String(e) }));

  void repairAudioDetails(ctx).catch((e) =>
    log.warn('correcting audiobook details failed', { error: String(e) }),
  );

  // Work files of the narration job earlier versions had.
  for (const dir of ['narration', 'previews'])
    await rm(path.join(ctx.config.workDir, dir), { recursive: true, force: true }).catch(() => {});

  const stopMover = startBucketMover(ctx);
  const watcher = new SourceWatcher(ctx);
  await watcher.sync();
  const syncTimer = setInterval(() => void watcher.sync().catch(() => {}), 60_000);
  // Start watching a new source right away (the server announces source changes over NOTIFY).
  const hub = ctx.hub ?? new EventHub(ctx.sql);
  if (!ctx.hub) await hub.start();
  const unsubscribe = hub.subscribe((msg) => {
    if (msg.type === 'library' && msg.data.reason === 'sources')
      void watcher.sync().catch(() => {});
  });
  log.info('worker ready', {
    scanCron: ctx.config.scanCron,
    backupCron: ctx.config.backupCron ?? 'off',
    backupsOffsite: !!ctx.config.backupS3,
    libraryIn: ctx.config.libraryS3 ? 'bucket' : 'disk',
    trashDays: ctx.config.trashDays,
  });
  return async () => {
    // First: there may be little time before the process is killed.
    await uncountRunningJobs(ctx).catch(() => {});
    await forgetTries(ctx).catch(() => {});
    stopMover();
    clearInterval(syncTimer);
    unsubscribe();
    await watcher.close();
  };
}
