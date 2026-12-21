import { readdir, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import type { Job, Source, CreateSourceRequest } from '@carrel/shared';
import type { Ctx } from './context.js';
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

export async function listSources(ctx: Ctx): Promise<Source[]> {
  const rows = await ctx.sql<SourceRow[]>`
    select s.*, (select count(distinct e.book_id)::int from editions e join books b on b.id = e.book_id
      where e.source_id = s.id and b.deleted_at is null) as book_count
    from sources s order by s.created_at`;
  return rows.map(sourceFromRow);
}

export async function getSource(ctx: Ctx, id: string): Promise<Source> {
  const rows = await ctx.sql<SourceRow[]>`
    select s.*, (select count(distinct e.book_id)::int from editions e join books b on b.id = e.book_id
      where e.source_id = s.id and b.deleted_at is null) as book_count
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

export async function browse(ctx: Ctx, rel?: string): Promise<{ dirs: string[]; path: string }> {
  const { abs, rel: r } = await resolveSourcePath(ctx.config.sourcesDir, rel);
  const entries = await readdir(abs, { withFileTypes: true });
  const dirs = entries
    .filter((e) => e.isDirectory() && !e.name.startsWith('.'))
    .map((e) => (r === '.' ? e.name : path.join(r, e.name)))
    .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
  return { dirs, path: r };
}

export async function addSource(ctx: Ctx, req: CreateSourceRequest): Promise<Source> {
  const { rel } = await resolveSourcePath(ctx.config.sourcesDir, req.path);
  const label = req.label?.trim() || (rel === '.' ? 'Sources' : path.basename(rel));
  const kind = req.kind ?? 'folder';
  const ins = await ctx.sql<{ id: string }[]>`
    insert into sources (path, kind, label) values (${rel}, ${kind}, ${label})
    on conflict (path) do nothing returning id`;
  if (!ins[0]) throw conflict('That folder is already a source.', 'already_exists');
  void publish(ctx.sql, { type: 'library', data: { reason: 'sources' } });
  return getSource(ctx, ins[0].id);
}

export async function deleteSource(ctx: Ctx, id: string): Promise<void> {
  const res = await ctx.sql`delete from sources where id = ${id}::uuid`;
  if (res.count === 0) throw notFound('Source not found.');
  // Imported books stay in the library; forget the seen-file cache so re-adding rescans.
  await ctx.sql`delete from source_files where source_id = ${id}::uuid and status <> 'removed'`;
  void publish(ctx.sql, { type: 'library', data: { reason: 'sources' } });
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
  spent_usd: number | null;
  ceiling_usd: number | null;
  minutes_left: number | null;
  pause_reason: string | null;
  suggested_ceiling_usd: number | null;
}

const usd = (n: number) => Math.round(n * 1e4) / 1e4;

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
  if (r.kind === 'narration') {
    j.spentUsd = usd(Number(r.spent_usd ?? 0));
    if (r.ceiling_usd != null) j.ceilingUsd = Number(r.ceiling_usd);
    if (r.minutes_left != null && ['queued', 'running'].includes(r.status))
      j.minutesLeft = Math.max(1, Math.round(Number(r.minutes_left)));
    if (r.status === 'paused' && r.pause_reason === 'ceiling') {
      j.pauseReason = 'ceiling';
      if (r.suggested_ceiling_usd != null) j.suggestedCeilingUsd = Number(r.suggested_ceiling_usd);
    } else if (
      r.status === 'paused' &&
      (r.pause_reason === 'credits' || r.pause_reason === 'error')
    ) {
      j.pauseReason = r.pause_reason;
    }
  }
  return j;
}

/** Active jobs of one book, oldest first. */
export async function activeJobsForBook(ctx: Ctx, bookId: string): Promise<Job[]> {
  const rows = await ctx.sql<JobRow[]>`
    select * from jobs where book_id = ${bookId}::uuid and status in ('queued', 'running', 'paused') order by created_at`;
  return rows.map(jobFromRow);
}

export async function listJobs(ctx: Ctx, active: boolean): Promise<Job[]> {
  const rows = active
    ? await ctx.sql<
        JobRow[]
      >`select * from jobs where status in ('queued','running','paused') order by created_at desc limit 50`
    : await ctx.sql<JobRow[]>`select * from jobs order by created_at desc limit 50`;
  return rows.map(jobFromRow);
}

export async function getJob(ctx: Ctx, id: string): Promise<Job | undefined> {
  const [r] = await ctx.sql<JobRow[]>`select * from jobs where id = ${id}::uuid`;
  return r ? jobFromRow(r) : undefined;
}

/** Create (or reuse an already queued) scan job and hand it to the worker queue. */
export async function requestScan(ctx: Ctx, sourceId?: string, userId?: string): Promise<Job> {
  const { sql } = ctx;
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
    values ('scan', 'queued', ${label}, ${sql.json({ key, sourceId: sourceId ?? null } as never)}, ${userId ?? null})
    returning *`;
  const job = jobFromRow(row!);
  if (ctx.enqueue) await ctx.enqueue('scan', { jobId: job.id, sourceId: sourceId ?? null });
  void publish(sql, { type: 'job', data: job });
  return job;
}
