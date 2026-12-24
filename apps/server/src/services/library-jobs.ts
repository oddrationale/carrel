/**
 * Library jobs: adding many or large files runs in the worker as a job (kind `import`), so it
 * survives a restart and shows in the apps. Small additions run right away instead. MCP tasks are
 * these jobs seen over MCP (src/mcp/tasks.ts).
 */
import type postgres from 'postgres';
import type { AddSegmentsRequest, CreateEditionRequest, Job } from '@carrel/shared';
import { forPerson, type AppCtx, type PersonCtx, type SystemCtx } from './context.js';
import { changeEdition, ownJob, seeBook } from './access.js';
import { holdBookOf } from './library.js';
import { personById } from './people.js';
import { addBook, type AddBookRequest } from './add-book.js';
import { addSegments, createEdition } from './editions.js';
import { announceJob, seeJob } from './sources.js';
import { getUpload } from './uploads.js';
import { badRequest, conflict, HttpError, notFound } from '../lib/http.js';
import type { AddedUnit } from '../worker/import.js';
import { log } from '../lib/log.js';

export const IMPORT_QUEUE = 'library-import';
const BIG_BYTES = 100 * 1024 * 1024;
const MANY_FILES = 10;
/** How many files or books a member can have waiting to be added. */
export const MOST_WAITING = 50;

/**
 * Whether others may see what is added at once: the person adds it in the app, or agreed to it when an agent asked. It
 * goes with a job, since a book may be shared by the time that runs. Without it a new edition is hidden from others at
 * first (`hiddenAtFirst` in access.ts), and chapter audio isn't added to what they see. That goes for a job from
 * before this was written down too: nothing on it tells the app from a script with an access token.
 */
interface Agreed {
  agreed?: boolean;
}

export type LibraryWork =
  | { op: 'add_book'; req: AddBookRequest & Agreed }
  | ({ op: 'add_edition'; bookId: string; req: CreateEditionRequest } & Agreed)
  | ({ op: 'add_chapter_audio'; editionId: string; req: AddSegmentsRequest } & Agreed);

/** What a library job did, kept in its row (`result`). */
export interface LibraryResult {
  editionId: string;
  /** Set when the files were added as a book: what the import decided */
  book?: AddedUnit;
  /** The person agreed that others see this edition, with what is added to it later */
  agreed?: boolean;
}

export const uploadsOf = (w: LibraryWork): string[] =>
  w.op === 'add_book'
    ? w.req.files
    : w.op === 'add_edition'
      ? w.req.files.map((f) => f.upload)
      : w.req.segments.map((s) => s.upload);

/** Whether this should run as a job: many files to probe and move, or big ones. */
export async function isBigWork(ctx: PersonCtx, w: LibraryWork): Promise<boolean> {
  const ids = uploadsOf(w);
  let bytes = 0;
  for (const id of ids) bytes += (await getUpload(ctx, id)).sizeBytes; // also fails early on a bad id
  return ids.length > MANY_FILES || bytes > BIG_BYTES;
}

export async function doLibraryWork(
  ctx: PersonCtx,
  w: LibraryWork,
  jobId?: string,
): Promise<LibraryResult> {
  if (w.op === 'add_chapter_audio')
    return { editionId: (await addSegments(ctx, w.editionId, w.req, jobId, !w.agreed)).id };
  if (jobId) {
    // Stopped after saving the edition but before saying so.
    const [made] = await ctx.sql`select 1 from editions where id = ${jobId}::uuid`;
    if (made) return { editionId: jobId, ...(w.op === 'add_edition' ? agreedTo(w) : {}) };
  }
  if (w.op === 'add_book') {
    const { agreed, ...req } = w.req;
    const book = await addBook(ctx, { ...req, unasked: !agreed }, jobId);
    return { editionId: book.editionId, book };
  }
  const e = await createEdition(ctx, w.bookId, w.req, jobId, !w.agreed);
  return { editionId: e.id, ...agreedTo(w) };
}
const agreedTo = (w: Agreed) => (w.agreed ? { agreed: true } : {});

export async function startLibraryJob(ctx: PersonCtx, w: LibraryWork): Promise<Job> {
  if (w.op === 'add_book') {
    const name = (await getUpload(ctx, w.req.files[0]!)).name;
    return queueJob(ctx, w, async () => ({ label: `Adding ${name}`, bookId: null }));
  }
  const bookOf = async (now: PersonCtx) =>
    seeBook(
      now,
      w.op === 'add_edition' ? w.bookId : (await changeEdition(now, w.editionId)).book_id,
    );
  await bookOf(ctx);
  return queueJob(ctx, w, async (tx) => {
    const now = { ...ctx, sql: tx };
    // (Before the person, as everything that takes both: `lockBooks` in library.ts.)
    await holdBookOf(tx, async () => (await bookOf(now)).id);
    const book = await bookOf(now);
    return {
      label: `Adding ${w.op === 'add_edition' ? 'an edition of' : 'chapter audio to'} ${book.title}`,
      bookId: book.id,
    };
  });
}

async function queueJob(
  ctx: PersonCtx,
  w: LibraryWork,
  about: (tx: postgres.Sql) => Promise<{ label: string; bookId: string | null }>,
): Promise<Job> {
  const { sql } = ctx;
  const row = await sql.begin(async (tx) => {
    const { label, bookId } = await about(tx as unknown as postgres.Sql);
    // Count and insert under the same lock. Removal takes it before cancelling queued work.
    const [here] =
      await tx`select 1 from users where id=${ctx.viewer.userId}::uuid and removed_at is null for update`;
    if (!here) throw new HttpError(410, 'gone', 'The person who asked for this is gone.');
    if (ctx.viewer.role !== 'owner') {
      const [n] = await tx<{ waiting: number }[]>`
      select count(*)::int as waiting from jobs j where j.kind = 'import' and j.status = 'queued' and ${ownJob(ctx, 'j')}`;
      if (n!.waiting >= MOST_WAITING)
        throw new HttpError(
          429,
          'too_many_jobs',
          `${MOST_WAITING} of your files are waiting to be added. Wait until some are done.`,
        );
    }
    const [job] = await tx<{ id: string }[]>`
    insert into jobs (kind, status, label, payload, book_id, user_id)
    values ('import', 'queued', ${label}, ${sql.json({ work: w } as never)}, ${bookId}::uuid, ${ctx.viewer.userId}::uuid)
    returning id`;
    return job!;
  });
  await sendJob(ctx, row.id);
  void announceJob(ctx, row!.id);
  return (await seeJob(ctx, row!.id))!;
}

/**
 * Hand a job to the worker, which does one at a time. Those of whoever runs the server go first. Members take turns:
 * everyone's first one comes before anyone's second.
 */
async function sendJob(app: AppCtx, jobId: string): Promise<void> {
  if (!app.enqueue) return;
  const [j] = await app.sql<{ turn: number }[]>`
    select case when u.role = 'owner' then 0 else (
      select count(*)::int from jobs o where o.user_id = j.user_id and o.kind = 'import'
        and o.status in ('queued', 'running') and (o.created_at, o.id) <= (j.created_at, j.id)) end as turn
    from jobs j join users u on u.id = j.user_id where j.id = ${jobId}::uuid`;
  await app.enqueue(IMPORT_QUEUE, { jobId }, { priority: -(j?.turn ?? 0) });
}

/** The person a job runs for: whoever asked, as they are now. */
async function whoAsked(app: AppCtx, userId: string | null): Promise<PersonCtx> {
  const person = userId && (await personById(app, userId));
  if (!person) throw new HttpError(410, 'gone', 'The person who asked for this is gone.');
  return forPerson(app, person, { kind: 'server', task: 'job' });
}

/** Do a job's work. The book it's for may become another one meanwhile (keep-own.ts): then once more, for that one. */
async function workWhereverItIs(
  ctx: SystemCtx,
  jobId: string,
  userId: string | null,
  work: LibraryWork,
): Promise<LibraryResult> {
  const person = await whoAsked(ctx, userId);
  try {
    return await doLibraryWork(person, work, jobId);
  } catch (e) {
    const [now] = await ctx.sql<{ work: LibraryWork }[]>`
      select payload->'work' as work from jobs where id = ${jobId}::uuid`;
    const bookOf = (w?: LibraryWork) => (w?.op === 'add_edition' ? w.bookId : undefined);
    if (!now || bookOf(now.work) === bookOf(work)) throw e;
    return doLibraryWork(person, now.work, jobId);
  }
}

/** Worker: run one import job, as the person who started it. A job that is already running, stopped or done isn't run again. */
export async function runLibraryJob(ctx: SystemCtx, jobId: string): Promise<void> {
  const { sql } = ctx;
  const [job] = await sql<{ payload: { work: LibraryWork }; user_id: string | null }[]>`
    update jobs set status = 'running', started_at = now(),
      payload = payload || jsonb_build_object('tries', coalesce((payload->>'tries')::int, 0) + 1)
    where id = ${jobId}::uuid and kind = 'import' and status = 'queued'
    returning payload, user_id`;
  if (!job) return;
  await announceJob(ctx, jobId);
  try {
    const result = await workWhereverItIs(ctx, jobId, job.user_id, job.payload.work);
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
  await announceJob(ctx, jobId);
}

/** How often a job is started when the worker keeps dying during it. */
const MAX_TRIES = 2;

/** Worker start: send jobs again that a stopped worker left waiting or half done. */
export async function resumeLibraryJobs(ctx: SystemCtx): Promise<void> {
  const failed = await ctx.sql<{ id: string }[]>`
    update jobs set status = 'failed', finished_at = now(),
      error = 'Carrel stopped twice while adding this, so it won’t try again. The file may be damaged.'
    where kind = 'import' and status = 'running' and (payload->>'tries')::int >= ${MAX_TRIES} returning id`;
  for (const r of failed) {
    log.warn('gave up on a library job that stopped the worker twice', { jobId: r.id });
    await announceJob(ctx, r.id);
  }
  const rows = await ctx.sql<{ id: string }[]>`
    update jobs set status = 'queued' where kind = 'import' and status in ('queued', 'running') returning id`;
  for (const r of rows) {
    log.info('resuming library job', { jobId: r.id });
    await sendJob(ctx, r.id);
  }
}

/** Worker stop: being asked to stop (an update, say) isn't the job's fault, so this try doesn't count. */
export async function uncountRunningJobs(ctx: SystemCtx): Promise<void> {
  await ctx.sql`
    update jobs set payload = payload || jsonb_build_object('tries', (payload->>'tries')::int - 1)
    where kind = 'import' and status = 'running' and (payload->>'tries')::int > 0`;
}

/** Stop a job. Only an import that hasn't started can be stopped: once files are being moved it runs to the end. */
export const cancelLibraryJob = async (ctx: PersonCtx, jobId: string): Promise<Job> =>
  (await stopLibraryJob(ctx, jobId)).job;

/** The same, and whether this is what stopped it: it may have been over already. */
export async function stopLibraryJob(
  ctx: PersonCtx,
  jobId: string,
): Promise<{ job: Job; stopped: boolean }> {
  const before = await seeJob(ctx, jobId);
  if (!before) throw notFound('Job not found.');
  if (['done', 'failed', 'cancelled'].includes(before.status))
    return { job: before, stopped: false };
  if (before.kind !== 'import') throw badRequest('This job can’t be stopped.', 'not_cancellable');
  const rows = await ctx.sql`
    update jobs set status = 'cancelled', finished_at = now()
    where id = ${jobId}::uuid and kind = 'import' and status = 'queued' returning id`;
  const job = await seeJob(ctx, jobId);
  if (!job) throw notFound('Job not found.');
  if (!rows.length && job.status === 'running')
    throw conflict('This job is already being finished and can’t be stopped.', 'too_late');
  if (rows.length) void announceJob(ctx, jobId);
  return { job, stopped: rows.length > 0 };
}
