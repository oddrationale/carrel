import { readdir, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import type postgres from 'postgres';
import type { Job, Source, CreateSourceRequest } from '@carrel/shared';
import { forPerson, type AppCtx, type Check, type Ctx, type PersonCtx } from './context.js';
import { audienceOfJob, canSeeBook, checkRunsServer, ownJob, whoRunsServer } from './access.js';
import { badRequest, conflict, notFound } from '../lib/http.js';
import { publish } from '../lib/events.js';
import { log } from '../lib/log.js';
import { inQuotes } from '../lib/names.js';

interface SourceRow {
  id: string;
  path: string;
  kind: Source['kind'];
  label: string;
  status: Source['status'];
  error: string | null;
  last_scan_at: Date | null;
  book_count: number;
  user_id: string;
  person_name: string;
  person_removed: boolean;
}

function sourceFromRow(r: SourceRow): Source {
  const s: Source = {
    id: r.id,
    path: r.path,
    kind: r.kind,
    label: r.label,
    status: r.status,
    bookCount: r.book_count,
    person: { id: r.user_id, name: r.person_name, removed: r.person_removed },
  };
  if (r.last_scan_at) s.lastScanAt = r.last_scan_at.toISOString();
  if (r.error) s.error = r.error;
  return s;
}

const sourceRows = (ctx: Ctx, id?: string) => ctx.sql<SourceRow[]>`
  select s.*, u.name as person_name, u.removed_at is not null as person_removed,
    (select count(distinct e.book_id)::int from editions e join books b on b.id = e.book_id
      where e.source_id = s.id and b.owner_id = s.user_id and b.deleted_at is null) as book_count
  from sources s join users u on u.id = s.user_id
  ${id ? ctx.sql`where s.id = ${id}::uuid` : ctx.sql``} order by s.created_at`;

export async function listSources(ctx: PersonCtx): Promise<Source[]> {
  checkRunsServer(ctx);
  return (await sourceRows(ctx)).map(sourceFromRow);
}

export async function getSource(ctx: Ctx, id: string): Promise<Source> {
  checkRunsServer(ctx);
  const rows = await sourceRows(ctx, id);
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

const within = (inner: string, outer: string) =>
  inner === outer || inner.startsWith(outer === path.sep ? outer : outer + path.sep);

/** Same directory under a different spelling on a case-insensitive disk, or another mount. */
async function containsDirectory(outer: string, inner: string) {
  const wanted = await stat(outer, { bigint: true }).catch(() => null);
  if (!wanted) return false;
  for (let dir = inner; ; dir = path.dirname(dir)) {
    const found = await stat(dir, { bigint: true }).catch(() => null);
    if (found && found.dev === wanted.dev && found.ino === wanted.ino) return true;
    if (dir === path.dirname(dir)) return false;
  }
}

/**
 * A folder of someone else's that this one is, is inside of or has inside it, whatever links lead there. A file has
 * one row in `source_files`, and goes to one library: which one must not depend on which folder was looked at first.
 */
export async function overlapping(
  app: AppCtx,
  folder: string,
  userId: string,
): Promise<{ label: string; person: string } | null> {
  const here = await realpath(folder).catch(() => folder);
  const others = await app.sql<{ path: string; label: string; person: string }[]>`
    select s.path, s.label, u.name as person from sources s join users u on u.id = s.user_id
    where s.user_id <> ${userId}::uuid order by s.created_at`;
  for (const o of others) {
    const abs = await absSourcePath(app.config.sourcesDir, o.path);
    const there = await realpath(abs).catch(() => abs);
    if (
      within(here, there) ||
      within(there, here) ||
      (await containsDirectory(here, there)) ||
      (await containsDirectory(there, here))
    )
      return o;
  }
  return null;
}

/** Watch a folder. What's in it is added to the library of the person given, or of whoever adds it. */
export async function addSource(
  ctx: PersonCtx,
  req: CreateSourceRequest,
  check?: Check,
): Promise<Source> {
  checkRunsServer(ctx);
  const person = req.personId ?? ctx.viewer.userId;
  const { abs, rel } = await resolveSourcePath(ctx.config.sourcesDir, req.path);
  const label = req.label?.trim() || (rel === '.' ? 'Sources' : path.basename(rel));
  const kind = req.kind ?? 'folder';
  const id = await ctx.sql.begin(async (tx) => {
    // (One at a time, so that two at once see each other.)
    await tx`select pg_advisory_xact_lock(727005)`;
    const [active] =
      await tx`select 1 from users where id = ${person}::uuid and removed_at is null for share`;
    if (!active) throw notFound('Nobody here has that id.');
    const [same] = await tx`select 1 from sources where path = ${rel}`;
    if (same) throw conflict('That folder is already a source.', 'already_exists');
    const now = { ...ctx, sql: tx as unknown as postgres.Sql };
    const other = await overlapping(now, abs, person);
    if (other)
      throw conflict(
        `That folder overlaps with “${inQuotes(other.label)}”, whose books go to ${inQuotes(other.person)}. Two people’s folders can’t be inside each other. Choose another folder, or remove that source first.`,
        'overlaps',
      );
    await check?.(now);
    const [s] = await tx<{ id: string }[]>`
      insert into sources (user_id, path, kind, label) values (${person}::uuid, ${rel}, ${kind}, ${label})
      returning id`;
    return s!.id;
  });
  void publish(ctx.sql, { type: 'library', data: { reason: 'sources' } }, whoRunsServer);
  return getSource(ctx, id);
}

export async function deleteSource(ctx: PersonCtx, id: string, check?: Check): Promise<void> {
  checkRunsServer(ctx);
  await ctx.sql.begin(async (tx) => {
    await tx`select 1 from sources where id = ${id}::uuid for update`;
    await check?.({ ...ctx, sql: tx as unknown as postgres.Sql });
    const res = await tx`delete from sources where id = ${id}::uuid`;
    if (res.count === 0) throw notFound('Source not found.');
    // Imported books stay in the library; forget the seen-file cache so re-adding rescans.
    await tx`delete from source_files where source_id = ${id}::uuid and status <> 'removed'`;
  });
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

/** The book of a job `j`, when the viewer sees it. (Selected after the job's own columns, which it then stands for.) */
const bookSeen = (ctx: Ctx) => ctx.sql`
  (select jb.id from books jb where jb.id = j.book_id and ${canSeeBook(ctx, 'jb')}) as book_id`;

/** Active jobs of one book the viewer started, oldest first. */
export async function activeJobsForBook(ctx: Ctx, bookId: string): Promise<Job[]> {
  const rows = await ctx.sql<JobRow[]>`
    select * from jobs j where j.book_id = ${bookId}::uuid and j.status in ('queued', 'running')
      and ${ownJob(ctx, 'j')} order by j.created_at`;
  return rows.map(jobFromRow);
}

export async function listJobs(ctx: Ctx, active: boolean): Promise<Job[]> {
  const rows = await ctx.sql<JobRow[]>`
    select j.*, ${bookSeen(ctx)} from jobs j where ${ownJob(ctx, 'j')}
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
    select j.*, ${bookSeen(ctx)} from jobs j where j.id = ${id}::uuid and ${ownJob(ctx, 'j')}`;
  return r && { job: jobFromRow(r), result: r.result };
}

/** Tell whoever a job runs for how it's going. (What they miss, they see when they look: it never fails the work.) */
export const announceJob = (app: AppCtx, id: string): Promise<void> =>
  tellOfJob(app, id).catch((e) => log.warn('could not announce a job', { id, error: String(e) }));

async function tellOfJob(app: AppCtx, id: string): Promise<void> {
  const [whose] = await app.sql<{ user_id: string | null }[]>`
    select user_id from jobs where id = ${id}::uuid`;
  if (!whose) return;
  // (A job without a person is about the server, not a book.)
  const [r] = await app.sql<JobRow[]>`select j.*, ${
    whose.user_id
      ? bookSeen(forPerson(app, { id: whose.user_id, role: 'member' }))
      : app.sql`null::uuid as book_id`
  } from jobs j where j.id = ${id}::uuid`;
  if (r) await publish(app.sql, { type: 'job', data: jobFromRow(r) }, audienceOfJob(r.user_id));
}

/** Create (or reuse an already queued) scan job and hand it to the worker queue. */
export async function requestScan(ctx: Ctx, sourceId?: string): Promise<Job> {
  checkRunsServer(ctx);
  const { sql, viewer } = ctx;
  let label = 'Scanning all sources';
  if (sourceId) {
    const src = await getSource(ctx, sourceId);
    if (src.person!.removed)
      throw conflict(
        `${inQuotes(src.person!.name)} was removed, so this folder isn’t scanned.`,
        'person_removed',
      );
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
