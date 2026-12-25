import { existsSync } from 'node:fs';
import { realpath } from 'node:fs/promises';
import chokidar, { type FSWatcher } from 'chokidar';
import { PgBoss } from 'pg-boss';
import { forPerson, type AppCtx, type SystemCtx } from '../services/context.js';
import { asSystem } from '../services/system-viewer.js';
import { whoRunsServer } from '../services/access.js';
import { deleteLeftPeople, sweepFolders } from '../services/leaving.js';
import { isHere, personById } from '../services/people.js';
import { absSourcePath, announceJob, overlapping, requestScan } from '../services/sources.js';
import { EventHub, publish } from '../lib/events.js';
import { log } from '../lib/log.js';
import { walkUnits } from './scan.js';
import {
  forgetTries,
  importUnit,
  measureCovers,
  nothingNewIn,
  type AddedUnit,
  type ImportOutcome,
  type ImportResult,
} from './import.js';
import { repairAudioDetails } from './repair-details.js';
import { startPdfReading } from './pdf-reading.js';
import { splitLongNarrations } from './audiobook-parts.js';
import { BACKUP_QUEUE, failInterrupted, runBackup, scheduledBackup } from '../services/backups.js';
import { emptyOldTrash } from '../services/trash.js';
import { cleanupUploads } from '../services/uploads.js';
import {
  IMPORT_QUEUE,
  resumeLibraryJobs,
  runLibraryJob,
  uncountRunningJobs,
} from '../services/library-jobs.js';
import { pruneActivity } from '../services/tokens.js';
import { pruneCounts } from '../services/agent-reads.js';
import { pruneOAuth } from '../services/oauth.js';
import { pruneSignIn } from '../services/sign-in.js';
import { finishFolderMoves } from '../services/library.js';
import { startBucketMover } from '../services/storage.js';

export const QUEUES = {
  scan: 'scan',
  scanAll: 'scan-all',
  backupScheduled: 'backup-scheduled',
  trashCleanup: 'trash-cleanup',
} as const;

async function setJob(
  app: AppCtx,
  id: string,
  patch: { status?: string; progress?: number | null; label?: string; error?: string | null },
) {
  const { sql } = app;
  await sql`
    update jobs set
      status = coalesce(${patch.status ?? null}, status),
      progress = ${patch.progress === undefined ? sql`progress` : patch.progress},
      label = coalesce(${patch.label ?? null}, label),
      error = ${patch.error === undefined ? sql`error` : patch.error},
      started_at = case when ${patch.status ?? null}::text = 'running' and started_at is null then now() else started_at end,
      finished_at = case when ${patch.status ?? null}::text in ('done', 'failed') then now() else finished_at end
    where id = ${id}::uuid`;
  await announceJob(app, id);
}

/** A big first scan can add thousands; its result lists the first ones. */
const MAX_LISTED = 100;

/** What a scan found, kept in its job row (`result`): in the folders of whoever it runs for. */
export interface ScanResult {
  added: AddedUnit[];
  addedCount: number;
  /** Second copies of files already in the library, left out */
  copies: number;
  unreadable: number;
  /** Added from other people's folders, to their libraries: only how many */
  forOthers?: number;
}

/** Whoever a scan's result is for: who asked, or else who runs the server. */
async function scanIsFor(app: AppCtx, jobId: string): Promise<string | undefined> {
  const [r] = await app.sql<{ id: string }[]>`
    select coalesce((select user_id from jobs where id = ${jobId}::uuid),
      (select id from users where role = 'owner')) as id`;
  return r?.id;
}

/** Scan one source (or all) and import what's new. Updates the jobs row as it goes. */
export async function runScan(
  ctx: SystemCtx,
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
  const result: ScanResult = { added: [], addedCount: 0, copies: 0, unreadable: 0, forOthers: 0 };
  const isFor = jobId ? await scanIsFor(ctx, jobId) : undefined;
  const sources = await sql<{ id: string; path: string; label: string; user_id: string }[]>`
    select s.id, s.path, s.label, s.user_id from sources s join users u on u.id = s.user_id
    where ${isHere(ctx, 'u')} ${sourceId ? sql`and s.id = ${sourceId}::uuid` : sql``} order by s.created_at`;
  const note = (whose: string, r: ImportResult) => {
    const theirs = whose !== isFor;
    if (r.outcome === 'imported') {
      if (theirs) result.forOthers!++;
      else {
        result.addedCount++;
        if (result.added.length < MAX_LISTED) result.added.push(r.added);
      }
    } else if (!theirs) {
      if (r.outcome === 'duplicate') result.copies++;
      if (r.outcome === 'unreadable') result.unreadable++;
    }
  };
  if (jobId) await setJob(ctx, jobId, { status: 'running', progress: 0 });
  let failed: string | null = null;
  try {
    for (const src of sources) {
      await sql`update sources set status = 'scanning', error = null where id = ${src.id}::uuid`;
      void publish(sql, { type: 'library', data: { reason: 'sources' } }, whoRunsServer);
      try {
        const root = await absSourcePath(config.sourcesDir, src.path);
        if (!existsSync(root)) throw new Error('This folder is missing.');
        // (Checked when it was added too, but folders and links can have changed since.)
        const other = await overlapping(ctx, root, src.user_id);
        if (other)
          throw new Error(
            `This folder overlaps with “${other.label}”, whose books go to ${other.person}. Nothing is added from it until it doesn’t.`,
          );
        // The saved path was canonical when added. Never follow a replacement link,
        // even to a folder that no other source currently names.
        if ((await realpath(root)) !== root)
          throw new Error('This folder has changed. Add it again.');
        const units = await walkUnits(root);
        // (As things were when the folder was looked through. What changes later is for the next scan.)
        const unchanged = await nothingNewIn(sql, src.user_id, units);
        let last = 0;
        for (let i = 0; i < units.length; i++) {
          const u = units[i]!;
          if (unchanged.has(u)) counts.skipped++;
          else {
            // What's in it is for the folder's person, as if they had sent the files themselves. Once they are
            // removed, the rest waits.
            const person = await personById(ctx, src.user_id);
            if (!person) break;
            try {
              // Removing or reassigning this source waits for this one import, never the whole scan.
              const r = await sql.begin(async (tx) => {
                const [same] =
                  await tx`select 1 from sources where id=${src.id}::uuid and user_id=${person.id}::uuid and path=${src.path} for share`;
                if (!same) return null;
                for (const file of [...u.files.map((f) => f.path), u.calibreOpf, u.folderCover]) {
                  if (file && (await realpath(file)) !== file)
                    throw new Error('This file has moved. Scan again.');
                }
                return importUnit(forPerson(ctx, person, { kind: 'server', task: 'scan' }), u, {
                  id: src.id,
                  label: src.label,
                });
              });
              if (!r) break;
              counts[r.outcome]++;
              note(src.user_id, r);
            } catch (e) {
              counts.unreadable++;
              note(src.user_id, { outcome: 'unreadable' });
              log.error('import failed', {
                path: u.path,
                error: e instanceof Error ? (e.stack ?? e.message) : String(e),
              });
            }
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
      void publish(sql, { type: 'library', data: { reason: 'sources' } }, whoRunsServer);
    }
  } finally {
    if (jobId) {
      const summary =
        counts.imported > 0
          ? `Added ${counts.imported} ${counts.imported === 1 ? 'item' : 'items'}`
          : 'Nothing new found';
      // What an agent that asked for the scan is told (src/mcp/tasks.ts).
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
  constructor(private ctx: SystemCtx) {}

  /** Serialized so overlapping calls never create two watchers for one source. */
  sync(): Promise<void> {
    this.chain = this.chain
      .then(() => this.doSync())
      .catch((e) => log.warn('watcher sync failed', { error: String(e) }));
    return this.chain;
  }

  private async doSync(): Promise<void> {
    const rows = await this.ctx.sql<{ id: string; path: string }[]>`
      select s.id, s.path from sources s join users u on u.id = s.user_id where ${isHere(this.ctx, 'u')}`;
    const want = new Map<string, string>();
    for (const r of rows) {
      try {
        const abs = await absSourcePath(this.ctx.config.sourcesDir, r.path);
        if ((await realpath(abs)) === abs) want.set(r.id, abs);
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
        followSymlinks: false,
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

/** Also changes the schedule a server has stored, which outlives its settings. */
export async function scheduleScans(
  boss: PgBoss,
  { scanCron, timezone: tz }: Pick<AppCtx['config'], 'scanCron' | 'timezone'>,
): Promise<void> {
  await boss.createQueue(QUEUES.scanAll, { retryLimit: 0 });
  // Once a day is too rare to leave one out because the server was off just then.
  await boss.schedule(QUEUES.scanAll, scanCron, {}, { tz, missed: 'once' });
}

export async function startWorker(app: AppCtx, boss: PgBoss): Promise<() => Promise<void>> {
  await boss.createQueue(QUEUES.scan, { retryLimit: 1, expireInSeconds: 6 * 3600 });
  await scheduleScans(boss, app.config);

  await boss.work<{ jobId: string | null; sourceId: string | null }>(
    QUEUES.scan,
    { localConcurrency: 1, pollingIntervalSeconds: 2 },
    async ([job]) => {
      if (!job) return;
      const { jobId, sourceId } = job.data;
      try {
        await runScan(asSystem(app, 'scan'), jobId, sourceId);
      } catch (e) {
        if (jobId)
          await setJob(app, jobId, {
            status: 'failed',
            error: e instanceof Error ? e.message : String(e),
          });
        throw e;
      }
    },
  );
  await boss.work(QUEUES.scanAll, { localConcurrency: 1, pollingIntervalSeconds: 30 }, async () => {
    await requestScan(asSystem(app, 'scan'));
  });

  // Adding large editions and chapter audio (small ones run in the server).
  await boss.createQueue(IMPORT_QUEUE, { retryLimit: 0, expireInSeconds: 6 * 3600 });
  await finishFolderMoves(asSystem(app, 'repairs'));
  await resumeLibraryJobs(asSystem(app, 'jobs'));
  await boss.work<{ jobId: string }>(
    IMPORT_QUEUE,
    { localConcurrency: 1, pollingIntervalSeconds: 2 },
    async ([job]) => {
      if (job) await runLibraryJob(asSystem(app, 'jobs'), job.data.jobId);
    },
  );

  // Data safety: scheduled database backups ("Back up now" sends to BACKUP_QUEUE) and the trash's auto-empty.
  const tz = app.config.timezone;
  await boss.createQueue(BACKUP_QUEUE, { retryLimit: 0, expireInSeconds: 6 * 3600 });
  await boss.createQueue(QUEUES.backupScheduled, { retryLimit: 0, expireInSeconds: 6 * 3600 });
  if (app.config.backupCron)
    await boss.schedule(QUEUES.backupScheduled, app.config.backupCron, {}, { tz, missed: 'once' });
  else await boss.unschedule(QUEUES.backupScheduled);
  await boss.work<{ backupId: string }>(
    BACKUP_QUEUE,
    { localConcurrency: 1, pollingIntervalSeconds: 5 },
    async ([job]) => {
      if (job) await runBackup(asSystem(app, 'backups'), job.data.backupId);
    },
  );
  await boss.work(
    QUEUES.backupScheduled,
    { localConcurrency: 1, pollingIntervalSeconds: 30 },
    async () => {
      await scheduledBackup(asSystem(app, 'backups'));
    },
  );
  await boss.createQueue(QUEUES.trashCleanup, { retryLimit: 1 });
  await boss.schedule(QUEUES.trashCleanup, '17 4 * * *', {}, { tz, missed: 'once' });
  await boss.work(
    QUEUES.trashCleanup,
    { localConcurrency: 1, pollingIntervalSeconds: 60 },
    async () => {
      await emptyOldTrash(asSystem(app, 'clean-up'));
      await deleteLeftPeople(asSystem(app, 'clean-up'));
      await sweepFolders(asSystem(app, 'clean-up'));
      // Uploads that were never added to a book.
      await cleanupUploads(asSystem(app, 'clean-up'));
      await pruneActivity(asSystem(app, 'clean-up'));
      await pruneCounts(asSystem(app, 'clean-up'));
      await pruneOAuth(asSystem(app, 'clean-up'));
      await pruneSignIn(asSystem(app, 'clean-up'));
    },
  );
  // Backups left "running" by a stopped worker: now, and later when one stops that is still busy now.
  const endInterrupted = () =>
    failInterrupted(app).catch((e) =>
      log.warn('looking for interrupted backups failed', { error: String(e) }),
    );
  await endInterrupted();
  // Whatever else was left behind.
  await app.sql`update backups set status = 'failed', error = 'Interrupted', finished_at = now()
    where status in ('queued', 'running') and created_at < now() - interval '6 hours'`;

  // Scan jobs left "running" by a crashed worker.
  await app.sql`update jobs set status = 'failed', error = 'Interrupted', finished_at = now()
    where status = 'running' and kind = 'scan' and started_at < now() - interval '6 hours'`;
  // Narrated audiobooks saved as one very long file don't play on Android; store them as parts.
  void splitLongNarrations(asSystem(app, 'repairs')).catch((e) =>
    log.warn('splitting long audiobooks failed', { error: String(e) }),
  );

  void measureCovers(asSystem(app, 'repairs')).catch((e) =>
    log.warn('measuring covers failed', { error: String(e) }),
  );

  void repairAudioDetails(asSystem(app, 'repairs')).catch((e) =>
    log.warn('correcting audiobook details failed', { error: String(e) }),
  );

  const stopMover = startBucketMover(asSystem(app, 'storage'));
  const pdfs = startPdfReading(asSystem(app, 'jobs'));
  const watcher = new SourceWatcher(asSystem(app, 'scan'));
  await watcher.sync();
  const syncTimer = setInterval(() => {
    void watcher.sync().catch(() => {});
    void endInterrupted();
  }, 60_000);
  // Start watching a new source right away (the server announces source changes over NOTIFY).
  const hub = app.hub ?? new EventHub(app.sql);
  if (!app.hub) await hub.start();
  const unsubscribe = hub.subscribe(
    () => true,
    (msg) => {
      if (msg.type !== 'library') return;
      if (msg.data.reason === 'sources') void watcher.sync().catch(() => {});
      if (msg.data.reason === 'imported' || msg.data.reason === 'edition_added') pdfs.now();
    },
  );
  log.info('worker ready', {
    scanCron: app.config.scanCron,
    backupCron: app.config.backupCron ?? 'off',
    backupsOffsite: !!app.config.backupS3,
    libraryIn: app.config.libraryS3 ? 'bucket' : 'disk',
    trashDays: app.config.trashDays,
  });
  return async () => {
    // First: there may be little time before the process is killed.
    await uncountRunningJobs(asSystem(app, 'jobs')).catch(() => {});
    await forgetTries(app).catch(() => {});
    stopMover();
    pdfs.stop();
    clearInterval(syncTimer);
    unsubscribe();
    await watcher.close();
  };
}
