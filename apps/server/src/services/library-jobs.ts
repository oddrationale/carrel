/**
 * Library jobs: adding many or large files runs in the worker as a job (kind `import`), so it
 * survives a restart and shows in the apps. Small additions run right away instead. MCP tasks are
 * these jobs seen over MCP (src/mcp/tasks.ts).
 */
import type { AddSegmentsRequest, CreateEditionRequest, Job } from '@carrel/shared';
import type { Ctx } from './context.js';
import { addBook, type AddBookRequest } from './add-book.js';
import { addSegments, createEdition } from './editions.js';
import { getJob } from './sources.js';
import { getUpload } from './uploads.js';
import { badRequest, conflict, HttpError, notFound } from '../lib/http.js';
import { publish } from '../lib/events.js';
import type { AddedUnit } from '../worker/import.js';
import { log } from '../lib/log.js';

export const IMPORT_QUEUE = 'library-import';
const BIG_BYTES = 100 * 1024 * 1024;
const MANY_FILES = 10;

export type LibraryWork =
  | { op: 'add_book'; req: AddBookRequest }
  | { op: 'add_edition'; bookId: string; req: CreateEditionRequest }
  | { op: 'add_chapter_audio'; editionId: string; req: AddSegmentsRequest };

/** What a library job did, kept in its row (`result`). */
export interface LibraryResult {
  editionId: string;
  /** Set when the files were added as a book: what the import decided */
  book?: AddedUnit;
}

export const uploadsOf = (w: LibraryWork): string[] =>
  w.op === 'add_book'
    ? w.req.files
    : w.op === 'add_edition'
      ? w.req.files.map((f) => f.upload)
      : w.req.segments.map((s) => s.upload);

/** Whether this should run as a job: many files to probe and move, or big ones. */
export async function isBigWork(ctx: Ctx, w: LibraryWork): Promise<boolean> {
  const ids = uploadsOf(w);
  let bytes = 0;
  for (const id of ids) bytes += (await getUpload(ctx, id)).sizeBytes; // also fails early on a bad id
  return ids.length > MANY_FILES || bytes > BIG_BYTES;
}

export async function doLibraryWork(
  ctx: Ctx,
  w: LibraryWork,
  jobId?: string,
): Promise<LibraryResult> {
  if (w.op === 'add_chapter_audio')
    return { editionId: (await addSegments(ctx, w.editionId, w.req, jobId)).id };
  if (jobId) {
    // Stopped after saving the edition but before saying so.
    const [made] = await ctx.sql`select 1 from editions where id = ${jobId}::uuid`;
    if (made) return { editionId: jobId };
  }
  if (w.op === 'add_book') {
    const book = await addBook(ctx, w.req, jobId);
    return { editionId: book.editionId, book };
  }
  return { editionId: (await createEdition(ctx, w.bookId, w.req, jobId)).id };
}

export async function startLibraryJob(ctx: Ctx, userId: string, w: LibraryWork): Promise<Job> {
  const { sql } = ctx;
  if (w.op === 'add_book') {
    const name = (await getUpload(ctx, w.req.files[0]!)).name;
    return queueJob(ctx, userId, w, `Adding ${name}`, null);
  }
  const [book] = await sql<{ id: string; title: string }[]>`
    select b.id, b.title from books b where b.deleted_at is null and b.id = ${
      w.op === 'add_edition'
        ? sql`${w.bookId}::uuid`
        : sql`(select book_id from editions where id = ${w.editionId}::uuid)`
    }`;
  if (!book) throw notFound(w.op === 'add_edition' ? 'Book not found.' : 'Edition not found.');
  const label = `Adding ${w.op === 'add_edition' ? 'an edition of' : 'chapter audio to'} ${book.title}`;
  return queueJob(ctx, userId, w, label, book.id);
}

async function queueJob(
  ctx: Ctx,
  userId: string,
  w: LibraryWork,
  label: string,
  bookId: string | null,
): Promise<Job> {
  const { sql } = ctx;
  const [row] = await sql<{ id: string }[]>`
    insert into jobs (kind, status, label, payload, book_id, user_id)
    values ('import', 'queued', ${label}, ${sql.json({ work: w } as never)}, ${bookId}::uuid, ${userId}::uuid)
    returning id`;
  if (ctx.enqueue) await ctx.enqueue(IMPORT_QUEUE, { jobId: row!.id });
  const job = (await getJob(ctx, row!.id))!;
  void publish(sql, { type: 'job', data: job });
  return job;
}

async function announce(ctx: Ctx, id: string) {
  const job = await getJob(ctx, id);
  if (job) void publish(ctx.sql, { type: 'job', data: job });
}

/** Worker: run one import job. A job that is already running, stopped or done isn't run again. */
export async function runLibraryJob(ctx: Ctx, jobId: string): Promise<void> {
  const { sql } = ctx;
  const [job] = await sql<{ payload: { work: LibraryWork } }[]>`
    update jobs set status = 'running', started_at = now(),
      payload = payload || jsonb_build_object('tries', coalesce((payload->>'tries')::int, 0) + 1)
    where id = ${jobId}::uuid and kind = 'import' and status = 'queued'
    returning payload`;
  if (!job) return;
  await announce(ctx, jobId);
  try {
    const result = await doLibraryWork(ctx, job.payload.work, jobId);
    await sql`update jobs set status = 'done', progress = 1, finished_at = now(),
      result = ${sql.json(result as never)}, book_id = coalesce(book_id, ${result.book?.bookId ?? null}::uuid)
      where id = ${jobId}::uuid`;
  } catch (e) {
    if (!(e instanceof HttpError))
      log.error('library job failed', {
        jobId,
        error: e instanceof Error ? (e.stack ?? e.message) : String(e),
      });
    const message = e instanceof HttpError ? e.message : 'Something went wrong on the server.';
    await sql`update jobs set status = 'failed', error = ${message}, finished_at = now() where id = ${jobId}::uuid`;
  }
  await announce(ctx, jobId);
}

/** How often a job is started when the worker keeps dying during it. */
const MAX_TRIES = 2;

/** Worker start: send jobs again that a stopped worker left waiting or half done. */
export async function resumeLibraryJobs(ctx: Ctx): Promise<void> {
  const failed = await ctx.sql<{ id: string }[]>`
    update jobs set status = 'failed', finished_at = now(),
      error = 'Carrel stopped twice while adding this, so it won’t try again. The file may be damaged.'
    where kind = 'import' and status = 'running' and (payload->>'tries')::int >= ${MAX_TRIES} returning id`;
  for (const r of failed) {
    log.warn('gave up on a library job that stopped the worker twice', { jobId: r.id });
    await announce(ctx, r.id);
  }
  const rows = await ctx.sql<{ id: string }[]>`
    update jobs set status = 'queued' where kind = 'import' and status in ('queued', 'running') returning id`;
  for (const r of rows) {
    log.info('resuming library job', { jobId: r.id });
    if (ctx.enqueue) await ctx.enqueue(IMPORT_QUEUE, { jobId: r.id });
  }
}

/** Worker stop: being asked to stop (an update, say) isn't the job's fault, so this try doesn't count. */
export async function uncountRunningJobs(ctx: Ctx): Promise<void> {
  await ctx.sql`
    update jobs set payload = payload || jsonb_build_object('tries', (payload->>'tries')::int - 1)
    where kind = 'import' and status = 'running' and (payload->>'tries')::int > 0`;
}

/** Stop a job. Only an import that hasn't started can be stopped: once files are being moved it runs to the end. */
export async function cancelLibraryJob(ctx: Ctx, jobId: string): Promise<Job> {
  const before = await getJob(ctx, jobId);
  if (!before) throw notFound('Job not found.');
  if (['done', 'failed', 'cancelled'].includes(before.status)) return before;
  if (before.kind !== 'import') throw badRequest('This job can’t be stopped.', 'not_cancellable');
  const rows = await ctx.sql`
    update jobs set status = 'cancelled', finished_at = now()
    where id = ${jobId}::uuid and kind = 'import' and status = 'queued' returning id`;
  const job = await getJob(ctx, jobId);
  if (!job) throw notFound('Job not found.');
  if (!rows.length && job.status === 'running')
    throw conflict('This job is already being finished and can’t be stopped.', 'too_late');
  if (rows.length) void publish(ctx.sql, { type: 'job', data: job });
  return job;
}
