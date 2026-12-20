/**
 * Narration (a heavy, paid job): estimate → start with the approved estimate → the worker narrates
 * chapter by chapter, pausing at the ceiling → a new "AI narration" audiobook edition plus read-along spans.
 */
import { readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import type {
  AlignmentResponse,
  Job,
  NarrationEstimate,
  NarrationEstimateRequest,
  ReadAlong,
} from '@carrel/shared';
import type postgres from 'postgres';
import type { Ctx } from './context.js';
import { badRequest, conflict, notFound } from '../lib/http.js';
import { publish } from '../lib/events.js';
import { log } from '../lib/log.js';
import {
  buildScript,
  ceilingFor,
  chunkChapter,
  roundUsd,
  type Script,
  type SegmentLike,
} from '../lib/narration-text.js';
import { epubStructure } from '../worker/epub.js';
import { absInLibrary } from './library.js';
import { getJob } from './sources.js';
import { getSpending } from './ai/spending.js';
import { resolveVoice, type ResolvedVoice } from './ai/voices.js';
import { aiEnabled } from './settings.js';

export const NARRATION_QUEUE = 'narration';
/** Narrations at once (queued, running or paused); the worker runs this many in parallel. */
export const MAX_NARRATIONS = 2;
export const CHECKPOINT_SCHEMA = 'langgraph';

export interface NarrationOptions {
  chapterRange?: { from: number; to: number };
}

/** What the worker reads: written to narration_scripts when the job starts. */
export interface StoredScript extends Script {
  ebookEditionId: string;
  voice: ResolvedVoice;
  /** text characters of the narrated paragraphs (for coverage) */
  narratedTextChars: number;
}

export const workDirFor = (ctx: Ctx, jobId: string) =>
  path.join(ctx.config.workDir, 'narration', jobId);

/** Script for an ebook edition: text_segments in book order + epub:type structure from the EPUB. */
export async function scriptForEdition(
  ctx: Ctx,
  ebookEditionId: string,
  opts: NarrationOptions = {},
): Promise<Script> {
  const { sql } = ctx;
  const [ed] = await sql<
    { kind: string; format: string; rel_path: string | null; folder: string }[]
  >`
    select e.kind, e.format, f.rel_path, b.folder from editions e join books b on b.id = e.book_id
    left join lateral (select rel_path from files where edition_id = e.id order by track_index limit 1) f on true
    where e.id = ${ebookEditionId}::uuid`;
  if (!ed) throw notFound('Edition not found.');
  if (ed.kind !== 'ebook' || ed.format !== 'epub' || !ed.rel_path)
    throw badRequest('Narration needs an EPUB edition.', 'not_epub');
  const segments = await sql<
    { spine_index: number; spine_href: string; para: number; chapter_label: string; text: string }[]
  >`
    select spine_index, spine_href, para, chapter_label, text from text_segments
    where edition_id = ${ebookEditionId}::uuid order by spine_index, para`;
  let structure = new Map<
    string,
    {
      types: string[];
      noterefs: Map<number, [number, number][]>;
      headingParas: Set<number>;
      skipParas: Set<number>;
    }
  >();
  try {
    const buf = new Uint8Array(
      await readFile(absInLibrary(ctx.config.libraryDir, path.join(ed.folder, ed.rel_path))),
    );
    structure = epubStructure(buf);
  } catch (e) {
    log.warn('could not read EPUB structure; narrating every document', {
      ebookEditionId,
      error: String(e),
    });
  }
  const segs: SegmentLike[] = segments.map((s) => ({
    spineIndex: s.spine_index,
    spineHref: s.spine_href,
    para: s.para,
    chapterLabel: s.chapter_label,
    text: s.text,
  }));
  return buildScript(segs, structure, opts);
}

/**
 * About how long making it takes (requests run one at a time). Calibrated on real runs, 2026-12-20:
 * eleven-v4-turbo ~130 characters/s of input (a 4,000-character request takes ~30 s); MAI-Voice-2.1-Flash
 * ~0.65 s per paragraph request.
 */
export function makeMinutes(
  voice: Pick<ResolvedVoice, 'provider' | 'model'>,
  characters: number,
  requests: number,
): number {
  const el = voice.provider !== 'microsoft'; // ElevenLabs and Fish: large timed requests
  const perRequestSec = el ? 1 : 0.35;
  const charsPerSec = el ? (voice.model.endsWith('turbo') ? 130 : 80) : 300;
  const assemblySec = (characters / 15) * 0.01 + 5; // ffmpeg: ~1% of the listening time
  return Math.max(
    1,
    Math.ceil((requests * perRequestSec + characters / charsPerSec + assemblySec) / 60),
  );
}

/** Listening length: about 15 characters a second. */
export const audioMinutes = (characters: number) => Math.max(1, Math.round(characters / 15 / 60));

export async function estimateNarration(
  ctx: Ctx,
  bookId: string,
  req: NarrationEstimateRequest,
): Promise<NarrationEstimate> {
  if (!(await aiEnabled(ctx)))
    throw badRequest('Turn on AI features in Settings first.', 'ai_disabled');
  const [ed] = await ctx.sql<{ id: string }[]>`
    select id from editions where id = ${req.ebookEditionId}::uuid and book_id = ${bookId}::uuid`;
  if (!ed) throw notFound('That ebook isn’t part of this book.');
  const voice = await resolveVoice(ctx, req.model, req.voice);
  const opts: NarrationOptions = req.chapterRange ? { chapterRange: req.chapterRange } : {};
  const script = await scriptForEdition(ctx, req.ebookEditionId, opts);
  if (!script.characters) throw badRequest('There’s no text to read in this ebook.', 'no_text');
  // Billed characters are the request texts (paragraphs joined by blank lines), a little more than the text itself.
  const chunks = script.chapters.flatMap((ch) => chunkChapter(ch, voice.maxChars, voice.sync));
  const requests = chunks.length;
  const characters = chunks.reduce((n, c) => n + c.text.length, 0);
  const costUsd = roundUsd(characters * voice.pricePerChar);
  const ceilingUsd = ceilingFor(costUsd);
  const minutes = makeMinutes(voice, characters, requests);
  const spending = await getSpending(ctx);
  const [row] = await ctx.sql<{ id: string }[]>`
    insert into cost_estimates (kind, book_id, ebook_edition_id, model, voice, characters, chapters, cost_usd, ceiling_usd, minutes, options)
    values ('narration', ${bookId}::uuid, ${req.ebookEditionId}::uuid, ${voice.model}, ${voice.voice}, ${characters},
      ${script.chapters.length}, ${costUsd}, ${ceilingUsd}, ${minutes}, ${ctx.sql.json(opts as never)})
    returning id`;
  return {
    estimateId: row!.id,
    characters,
    chapters: script.chapters.length,
    costUsd,
    ceilingUsd,
    minutes,
    monthLeftUsd: spending.leftUsd,
    overLimit: ceilingUsd > spending.leftUsd,
    audioMinutes: audioMinutes(script.characters),
  };
}

const NARRATION_LOCK = 727_002;

export async function startNarration(ctx: Ctx, estimateId: string): Promise<Job> {
  if (!(await aiEnabled(ctx)))
    throw badRequest('Turn on AI features in Settings first.', 'ai_disabled');
  const jobId = await ctx.sql.begin(async (tx) => {
    const q = tx as unknown as postgres.Sql;
    await q`select pg_advisory_xact_lock(${NARRATION_LOCK})`;
    const [est] = await q<
      {
        id: string;
        book_id: string;
        ebook_edition_id: string;
        model: string;
        voice: string;
        characters: number;
        chapters: number;
        cost_usd: number;
        ceiling_usd: number;
        minutes: number;
        options: NarrationOptions;
        job_id: string | null;
        created_at: Date;
      }[]
    >`select * from cost_estimates where id = ${estimateId}::uuid and kind = 'narration'`;
    if (!est) throw notFound('Estimate not found. Make a new estimate first.');
    if (est.job_id) throw conflict('This estimate was already used.', 'estimate_used');
    if (Date.now() - est.created_at.getTime() > 7 * 24 * 3600_000)
      throw badRequest('This estimate is out of date. Make a new one.', 'estimate_expired');
    const [active] = await q<{ n: number }[]>`
      select count(*)::int as n from jobs where kind = 'narration' and status in ('queued', 'running', 'paused')`;
    if ((active?.n ?? 0) >= MAX_NARRATIONS)
      throw conflict(
        'Two audiobooks are already being made. Wait for one to finish or stop it first.',
        'narration_running',
      );
    const [job] = await q<{ id: string }[]>`
      insert into jobs (kind, status, label, book_id, estimate_id, ceiling_usd, progress, minutes_left, payload)
      values ('narration', 'queued', 'Making an audiobook', ${est.book_id}::uuid, ${est.id}::uuid, ${est.ceiling_usd}, 0, ${est.minutes},
        ${q.json({
          ebookEditionId: est.ebook_edition_id,
          model: est.model,
          voice: est.voice,
          characters: est.characters,
          estimateUsd: est.cost_usd,
          estimateMinutes: est.minutes,
          options: est.options,
        } as never)})
      returning id`;
    await q`update cost_estimates set job_id = ${job!.id}::uuid where id = ${est.id}::uuid`;
    return job!.id;
  });
  if (ctx.enqueue) await ctx.enqueue(NARRATION_QUEUE, { jobId });
  const job = (await getJob(ctx, jobId))!;
  void publish(ctx.sql, { type: 'job', data: job });
  return job;
}

/** Delete a narration's work files, its script/chunk rows and its LangGraph checkpoints. Usage stays. */
export async function discardNarrationWork(ctx: Ctx, jobId: string): Promise<void> {
  await rm(workDirFor(ctx, jobId), { recursive: true, force: true }).catch((e) =>
    log.warn('could not delete narration work', { jobId, error: String(e) }),
  );
  await ctx.sql`delete from narration_chunks where job_id = ${jobId}::uuid`;
  await ctx.sql`delete from narration_scripts where job_id = ${jobId}::uuid`;
  const [has] =
    await ctx.sql`select 1 from information_schema.tables where table_schema = ${CHECKPOINT_SCHEMA} and table_name = 'checkpoints'`;
  if (has) {
    for (const t of ['checkpoint_writes', 'checkpoint_blobs', 'checkpoints']) {
      await ctx.sql`delete from ${ctx.sql(CHECKPOINT_SCHEMA)}.${ctx.sql(t)} where thread_id = ${jobId}`.catch(
        () => {},
      );
    }
  }
}

/** Mark a job cancelled and discard its partial audio (the money already spent stays spent). */
export async function finishCancelled(ctx: Ctx, jobId: string): Promise<void> {
  await discardNarrationWork(ctx, jobId);
  await ctx.sql`
    update jobs set status = 'cancelled', finished_at = now(), minutes_left = null, pause_reason = null, suggested_ceiling_usd = null
    where id = ${jobId}::uuid`;
  const job = await getJob(ctx, jobId);
  if (job) await publish(ctx.sql, { type: 'job', data: job });
}

/** Stop: the worker stops at the next chunk; a queued or paused job stops right away. */
export async function cancelJob(ctx: Ctx, jobId: string): Promise<Job> {
  const [row] = await ctx.sql<
    { kind: string; status: string }[]
  >`select kind, status from jobs where id = ${jobId}::uuid`;
  if (!row) throw notFound('Job not found.');
  if (row.kind !== 'narration')
    throw badRequest('Only paid jobs can be stopped.', 'not_cancellable');
  if (['done', 'failed', 'cancelled'].includes(row.status)) return (await getJob(ctx, jobId))!;
  await ctx.sql`update jobs set cancel_requested = true where id = ${jobId}::uuid`;
  if (row.status === 'queued' || row.status === 'paused') await finishCancelled(ctx, jobId);
  const job = (await getJob(ctx, jobId))!;
  void publish(ctx.sql, { type: 'job', data: job });
  return job;
}

/** Resume a paused job: at its ceiling with a new, higher ceiling; after running out of credit or an error, with the same one. */
export async function approveCeiling(ctx: Ctx, jobId: string, ceilingUsd: number): Promise<Job> {
  const [row] = await ctx.sql<
    { kind: string; status: string; spent_usd: number; pause_reason: string | null }[]
  >`
    select kind, status, spent_usd, pause_reason from jobs where id = ${jobId}::uuid`;
  if (!row) throw notFound('Job not found.');
  if (row.kind !== 'narration' || row.status !== 'paused')
    throw conflict('This job isn’t waiting for approval.', 'not_paused');
  if (ceilingUsd <= row.spent_usd)
    throw badRequest(
      `The new ceiling must be more than the $${roundUsd(row.spent_usd).toFixed(2)} already spent.`,
      'ceiling_too_low',
    );
  await ctx.sql`
    update jobs set ceiling_usd = ${ceilingUsd}, status = 'queued', pause_reason = null, suggested_ceiling_usd = null, error = null
    where id = ${jobId}::uuid`;
  if (ctx.enqueue) await ctx.enqueue(NARRATION_QUEUE, { jobId, resume: { ceilingUsd } });
  const job = (await getJob(ctx, jobId))!;
  void publish(ctx.sql, { type: 'job', data: job });
  return job;
}

export async function activeJobsForBook(ctx: Ctx, bookId: string): Promise<Job[]> {
  const rows = await ctx.sql<{ id: string }[]>`
    select id from jobs where book_id = ${bookId}::uuid and status in ('queued', 'running', 'paused') order by created_at`;
  const out: Job[] = [];
  for (const r of rows) {
    const j = await getJob(ctx, r.id);
    if (j) out.push(j);
  }
  return out;
}

export async function readAlongForBook(ctx: Ctx, bookId: string): Promise<ReadAlong | null> {
  const [a] = await ctx.sql<
    {
      audio_edition_id: string;
      ebook_edition_id: string;
      granularity: 'phrase' | 'paragraph';
      coverage: number;
    }[]
  >`
    select a.audio_edition_id, a.ebook_edition_id, a.granularity, a.coverage from alignments a
    join editions e on e.id = a.audio_edition_id
    where e.book_id = ${bookId}::uuid order by a.created_at desc limit 1`;
  if (!a) return null;
  return {
    audioEditionId: a.audio_edition_id,
    ebookEditionId: a.ebook_edition_id,
    granularity: a.granularity,
    coverage: Number(a.coverage),
  };
}

export async function getAlignment(
  ctx: Ctx,
  audioEditionId: string,
  ebookEditionId?: string,
): Promise<AlignmentResponse> {
  const [a] = ebookEditionId
    ? await ctx.sql<
        {
          id: string;
          ebook_edition_id: string;
          granularity: 'phrase' | 'paragraph';
          coverage: number;
        }[]
      >`
        select id, ebook_edition_id, granularity, coverage from alignments
        where audio_edition_id = ${audioEditionId}::uuid and ebook_edition_id = ${ebookEditionId}::uuid`
    : await ctx.sql<
        {
          id: string;
          ebook_edition_id: string;
          granularity: 'phrase' | 'paragraph';
          coverage: number;
        }[]
      >`
        select id, ebook_edition_id, granularity, coverage from alignments
        where audio_edition_id = ${audioEditionId}::uuid order by created_at desc limit 1`;
  if (!a) throw notFound('This audiobook isn’t synced with that ebook.');
  const rows = await ctx.sql<
    {
      href: string;
      para: number;
      start_char: number | null;
      end_char: number | null;
      start_ms: number;
      end_ms: number;
    }[]
  >`
    select href, para, start_char, end_char, start_ms, end_ms from alignment_spans where alignment_id = ${a.id}::uuid order by seq`;
  return {
    granularity: a.granularity,
    audioEditionId,
    ebookEditionId: a.ebook_edition_id,
    coverage: Number(a.coverage),
    spans: rows.map((r) => {
      const s: AlignmentResponse['spans'][number] = {
        href: r.href,
        para: r.para,
        startMs: r.start_ms,
        endMs: r.end_ms,
      };
      if (r.start_char !== null) s.start = r.start_char;
      if (r.end_char !== null) s.end = r.end_char;
      return s;
    }),
  };
}
