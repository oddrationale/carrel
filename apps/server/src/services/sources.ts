import { readdir, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import type { Job, Source, CreateSourceRequest } from '@carrel/shared';
import type { AppCtx, Ctx, PersonCtx } from './context.js';
import { audienceOfJob, checkRunsServer, ownJob, whoRunsServer } from './access.js';
import { badRequest, conflict, notFound } from '../lib/http.js';
import { publish } from '../lib/events.js';

interface SourceRow {
  id: string;
  path: string;
  kind: Source['kind'];
  label: string;
  status: Source['status'];
  error: string | null;
  last_scan_at: Date | null;
  book_count: number;
}

function sourceFromRow(r: SourceRow): Source {
  const s: Source = {
    id: r.id,
    path: r.path,
    kind: r.kind,
    label: r.label,
    status: r.status,
    bookCount: r.book_count,
  };
  if (r.last_scan_at) s.lastScanAt = r.last_scan_at.toISOString();
  if (r.error) s.error = r.error;
  return s;
}

export async function listSources(ctx: PersonCtx): Promise<Source[]> {
  checkRunsServer(ctx);
  const rows = await ctx.sql<SourceRow[]>`
    select s.*, (select count(distinct e.book_id)::int from editions e join books b on b.id = e.book_id
      where e.source_id = s.id and b.owner_id = s.user_id and b.deleted_at is null) as book_count
    from sources s order by s.created_at`;
  return rows.map(sourceFromRow);
}

export async function getSource(ctx: Ctx, id: string): Promise<Source> {
  checkRunsServer(ctx);
  const rows = await ctx.sql<SourceRow[]>`
    select s.*, (select count(distinct e.book_id)::int from editions e join books b on b.id = e.book_id
      where e.source_id = s.id and b.owner_id = s.user_id and b.deleted_at is null) as book_count
    from sources s where s.id = ${id}::uuid`;
  if (!rows[0]) throw notFound('Source not found.');
  return sourceFromRow(rows[0]);
}

/** Resolve a user-supplied path (relative to SOURCES_DIR, or absolute inside it) to { abs, rel }. */
export async function resolveSourcePath(
  sourcesDir: string,
  input: string | undefined,
): Promise<{ abs: string; rel: string }> {
  const root = await realpath(sourcesDir).catch(() => {
    throw badRequest(
      `The sources folder (${sourcesDir}) does not exist on the server.`,
      'sources_dir_missing',
    );
  });
  const raw = (input ?? '').trim();
  const candidate = path.isAbsolute(raw) ? raw : path.resolve(root, raw || '.');
  let abs: string;
  try {
    abs = await realpath(candidate);
  } catch {
    throw badRequest('That folder does not exist.', 'not_found');
  }
  if (abs !== root && !abs.startsWith(root + path.sep)) {
    throw badRequest('Sources must be inside the sources folder.', 'outside_sources_dir');
  }
  const st = await stat(abs);
  if (!st.isDirectory()) throw badRequest('That is not a folder.', 'not_a_folder');
  const rel = path.relative(root, abs) || '.';
  return { abs, rel };
}

export async function absSourcePath(sourcesDir: string, rel: string): Promise<string> {
  const root = await realpath(sourcesDir);
  return rel === '.' ? root : path.resolve(root, rel);
}

export async function browse(
  ctx: PersonCtx,
  rel?: string,
): Promise<{ dirs: string[]; path: string }> {
  checkRunsServer(ctx);
  const { abs, rel: r } = await resolveSourcePath(ctx.config.sourcesDir, rel);
  const entries = await readdir(abs, { withFileTypes: true });
  const dirs = entries
    .filter((e) => e.isDirectory() && !e.name.startsWith('.'))
    .map((e) => (r === '.' ? e.name : path.join(r, e.name)))
    .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
  return { dirs, path: r };
}

/** Watch a folder. What's in it is added to the library of whoever adds it. */
export async function addSource(ctx: PersonCtx, req: CreateSourceRequest): Promise<Source> {
  checkRunsServer(ctx);
  const { rel } = await resolveSourcePath(ctx.config.sourcesDir, req.path);
  const label = req.label?.trim() || (rel === '.' ? 'Sources' : path.basename(rel));
  const kind = req.kind ?? 'folder';
  const ins = await ctx.sql<{ id: string }[]>`
    insert into sources (user_id, path, kind, label) values (${ctx.viewer.userId}::uuid, ${rel}, ${kind}, ${label})
    on conflict (path) do nothing returning id`;
  if (!ins[0]) throw conflict('That folder is already a source.', 'already_exists');
  void publish(ctx.sql, { type: 'library', data: { reason: 'sources' } }, whoRunsServer);
  return getSource(ctx, ins[0].id);
}

export async function deleteSource(ctx: PersonCtx, id: string): Promise<void> {
  checkRunsServer(ctx);
  const res = await ctx.sql`delete from sources where id = ${id}::uuid`;
  if (res.count === 0) throw notFound('Source not found.');
  // Imported books stay in the library; forget the seen-file cache so re-adding rescans.
  await ctx.sql`delete from source_files where source_id = ${id}::uuid and status <> 'removed'`;
  void publish(ctx.sql, { type: 'library', data: { reason: 'sources' } }, whoRunsServer);
}

// ---------------------------------------------------------------------------
// Jobs
// ---------------------------------------------------------------------------

interface JobRow {
  id: string;
  kind: Job['kind'];
  status: Job['status'];
  progress: number | null;
  label: string;
  error: string | null;
  created_at: Date;
  finished_at: Date | null;
  book_id: string | null;
  user_id: string | null;
}

export function jobFromRow(r: JobRow): Job {
  const j: Job = {
    id: r.id,
    kind: r.kind,
    status: r.status,
    label: r.label,
    createdAt: r.created_at.toISOString(),
  };
  if (r.progress != null) j.progress = r.progress;
  if (r.finished_at) j.finishedAt = r.finished_at.toISOString();
  if (r.error) j.error = r.error;
  if (r.book_id) j.bookId = r.book_id;
  return j;
}

/** Active jobs of one book the viewer started, oldest first. */
export async function activeJobsForBook(ctx: Ctx, bookId: string): Promise<Job[]> {
  const rows = await ctx.sql<JobRow[]>`
    select * from jobs j where j.book_id = ${bookId}::uuid and j.status in ('queued', 'running')
      and ${ownJob(ctx, 'j')} order by j.created_at`;
  return rows.map(jobFromRow);
}

export async function listJobs(ctx: Ctx, active: boolean): Promise<Job[]> {
  const rows = await ctx.sql<JobRow[]>`
    select * from jobs j where ${ownJob(ctx, 'j')}
      ${active ? ctx.sql`and j.status in ('queued', 'running')` : ctx.sql``}
    order by j.created_at desc limit 50`;
  return rows.map(jobFromRow);
}

/** A job the viewer started. */
export async function seeJob(ctx: Ctx, id: string): Promise<Job | undefined> {
  return (await seeJobResult(ctx, id))?.job;
}

/** A job the viewer started, and what its work left as `result`. */
export async function seeJobResult(
  ctx: Ctx,
  id: string,
): Promise<{ job: Job; result: unknown } | undefined> {
  const [r] = await ctx.sql<(JobRow & { result: unknown })[]>`
    select * from jobs j where j.id = ${id}::uuid and ${ownJob(ctx, 'j')}`;
  return r && { job: jobFromRow(r), result: r.result };
}

/** Tell whoever a job runs for how it's going. */
export async function announceJob(app: AppCtx, id: string): Promise<void> {
  const [r] = await app.sql<JobRow[]>`select * from jobs where id = ${id}::uuid`;
  if (r) await publish(app.sql, { type: 'job', data: jobFromRow(r) }, audienceOfJob(r.user_id));
}

/** Create (or reuse an already queued) scan job and hand it to the worker queue. */
export async function requestScan(ctx: Ctx, sourceId?: string): Promise<Job> {
  checkRunsServer(ctx);
  const { sql, viewer } = ctx;
  let label = 'Scanning all sources';
  if (sourceId) {
    const src = await getSource(ctx, sourceId);
    label = `Scanning ${src.label}`;
  }
  const key = sourceId ?? 'all';
  const [existing] = await sql<JobRow[]>`
    select * from jobs where kind = 'scan' and status = 'queued' and payload->>'key' = ${key}
    order by created_at desc limit 1`;
  if (existing) return jobFromRow(existing);
  const [row] = await sql<JobRow[]>`
    insert into jobs (kind, status, label, payload, user_id)
    values ('scan', 'queued', ${label}, ${sql.json({ key, sourceId: sourceId ?? null } as never)}, ${viewer.kind === 'person' ? viewer.userId : null})
    returning *`;
  const job = jobFromRow(row!);
  if (ctx.enqueue) await ctx.enqueue('scan', { jobId: job.id, sourceId: sourceId ?? null });
  void announceJob(ctx, job.id);
  return job;
}
