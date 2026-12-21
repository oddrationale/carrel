/**
 * The narration workflow, a LangGraph graph checkpointed in Postgres (thread id = job id):
 *
 *   START → chapter ⟲ (one chapter per step; a checkpoint after each) → assemble → END
 *              ↓ ↑
 *            approve (interrupt: paused until the owner approves a new ceiling)
 *
 * `chapter` synthesizes the chapter's requests one by one. Before each request it checks Stop and
 * the ceiling (spent so far + this request ≤ ceiling, else → approve). Finished requests are kept in
 * narration_chunks, so a chapter that is re-run (restart, approval) never pays twice. Each request's
 * cost is written to ai_usage as it happens. `assemble` joins the chapters into an M4B with chapter
 * markers and the cover, adds the audiobook edition and saves its read-along data.
 */
import { mkdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { Annotation, Command, END, START, StateGraph, interrupt } from '@langchain/langgraph';
import { PostgresSaver } from '@langchain/langgraph-checkpoint-postgres';
import type postgres from 'postgres';
import type { Ctx } from '../services/context.js';
import {
  CHECKPOINT_SCHEMA,
  discardNarrationWork,
  finishCancelled,
  scriptForEdition,
  workDirFor,
  type NarrationOptions,
  type StoredScript,
} from '../services/narration.js';
import { getJob } from '../services/sources.js';
import { absInLibrary, writeBookJson } from '../services/library.js';
import { client } from '../services/ai/key.js';
import { reconcileLater, recordUsage } from '../services/ai/spending.js';
import { resolveVoice } from '../services/ai/voices.js';
import {
  OpenRouterError,
  type OpenRouterClient,
  type SpeechRequest,
  type SpeechResult,
} from '../services/ai/openrouter.js';
import {
  ceilingFor,
  chapterSpans,
  chunkChapter,
  paragraphSpanForChunk,
  phraseSpansForChunk,
  roundUsd,
  type Chunk,
  type ScriptChapter,
  type Span,
} from '../lib/narration-text.js';
import { safeSegment } from '../lib/normalize.js';
import { publish } from '../lib/events.js';
import { log } from '../lib/log.js';
import { clipDurationMs, writeChapterAudio, writeM4b } from './audio.js';
import { ffprobe } from './media-tools.js';
import {
  MAX_PART_MS,
  contentHashOf,
  moveInto,
  planParts,
  sha256File,
  splitM4b,
  type PartFile,
} from './audiobook-parts.js';

/** Silence after each request's audio, and at the end of a chapter. */
export const GAP_MS = { phrase: 400, paragraph: 300 } as const;
export const CHAPTER_TAIL_MS = 1500;

export interface NarrationDeps {
  /** Replace the OpenRouter client (tests). */
  api?: OpenRouterClient;
  /** Called after each finished request (tests use it to simulate a crash). */
  afterChunk?: (info: { chapter: number; chunk: number }) => Promise<void> | void;
  /** Progress publish interval (ms). */
  heartbeatMs?: number;
  /** Don't take the per-job lock (tests that simulate a worker dying mid-run). */
  noLock?: boolean;
}

export class NarrationCancelled extends Error {
  constructor() {
    super('cancelled');
  }
}

// ---------------------------------------------------------------------------------------------
// Checkpointer
// ---------------------------------------------------------------------------------------------

let saver: { url: string; p: Promise<PostgresSaver> } | null = null;

export function narrationCheckpointer(ctx: Ctx): Promise<PostgresSaver> {
  if (saver && saver.url === ctx.config.databaseUrl) return saver.p;
  const p = (async () => {
    await ctx.sql`create schema if not exists ${ctx.sql(CHECKPOINT_SCHEMA)}`;
    const s = PostgresSaver.fromConnString(ctx.config.databaseUrl, { schema: CHECKPOINT_SCHEMA });
    await s.setup();
    return s;
  })();
  saver = { url: ctx.config.databaseUrl, p };
  p.catch(() => {
    saver = null;
  });
  return p;
}

export async function closeNarrationCheckpointer(): Promise<void> {
  const s = saver;
  saver = null;
  if (s) await (await s.p.catch(() => null))?.end().catch(() => {});
}

// ---------------------------------------------------------------------------------------------
// Graph
// ---------------------------------------------------------------------------------------------

const State = Annotation.Root({
  jobId: Annotation<string>(),
  /** next chapter to narrate (a state key can't share a node's name) */
  nextChapter: Annotation<number>(),
  chapters: Annotation<number>(),
  needsApproval: Annotation<boolean>(),
  done: Annotation<boolean>(),
});
type NarrationState = typeof State.State;

const pad = (n: number) => String(n).padStart(4, '0');
const clipName = (chapter: number, chunk: number) => `ch${pad(chapter)}-${pad(chunk)}.mp3`;
const chapterName = (chapter: number) => `ch${pad(chapter)}.m4a`;

interface ChunkRow {
  chunk: number;
  file: string;
  duration_ms: number;
  characters: number;
  spans: Span[];
}

class Run {
  private script: StoredScript | null = null;
  private api: OpenRouterClient | null;
  private doneChars = 0;
  private runStart = Date.now();
  private runStartChars = 0;
  private lastReport = 0;

  constructor(
    private ctx: Ctx,
    readonly jobId: string,
    private deps: NarrationDeps,
  ) {
    this.api = deps.api ?? null;
  }

  get sql(): postgres.Sql {
    return this.ctx.sql;
  }
  get dir(): string {
    return workDirFor(this.ctx, this.jobId);
  }

  async loadScript(): Promise<StoredScript> {
    if (this.script) return this.script;
    const [row] = await this.sql<
      { script: StoredScript }[]
    >`select script from narration_scripts where job_id = ${this.jobId}::uuid`;
    if (!row) throw new Error('Narration script missing');
    this.script = row.script;
    const [d] = await this.sql<{ n: number }[]>`
      select coalesce(sum(characters), 0)::int as n from narration_chunks where job_id = ${this.jobId}::uuid`;
    this.doneChars = d?.n ?? 0;
    this.runStartChars = this.doneChars;
    this.runStart = Date.now();
    return this.script;
  }

  private async client(): Promise<OpenRouterClient> {
    this.api ??= await client(this.ctx);
    return this.api;
  }

  async throwIfCancelled(): Promise<void> {
    const [j] = await this.sql<
      { cancel_requested: boolean }[]
    >`select cancel_requested from jobs where id = ${this.jobId}::uuid`;
    if (!j || j.cancel_requested) throw new NarrationCancelled();
  }

  /** Update progress, time left and publish the job (throttled unless forced). */
  async report(force = false): Promise<void> {
    if (!force && Date.now() - this.lastReport < 1500) return;
    this.lastReport = Date.now();
    const script = this.script;
    if (!script) return;
    const fraction = script.characters ? Math.min(0.99, this.doneChars / script.characters) : 0;
    const left = Math.max(0, script.characters - this.doneChars);
    const doneThisRun = this.doneChars - this.runStartChars;
    const elapsed = (Date.now() - this.runStart) / 1000;
    const [p] = await this.sql<
      { payload: { estimateMinutes?: number } }[]
    >`select payload from jobs where id = ${this.jobId}::uuid`;
    const estimate = Number(p?.payload.estimateMinutes ?? 1);
    const minutesLeft =
      doneThisRun > 2000 && elapsed > 20
        ? left / (doneThisRun / elapsed) / 60 + 0.5
        : Math.max(0.5, estimate * (1 - fraction));
    await this.sql`update jobs set progress = ${fraction}, minutes_left = ${minutesLeft} where id = ${this.jobId}::uuid and status = 'running'`;
    const job = await getJob(this.ctx, this.jobId);
    if (job) await publish(this.sql, { type: 'job', data: job });
  }

  private async speech(req: SpeechRequest): Promise<{ res: SpeechResult; api: OpenRouterClient }> {
    const api = await this.client();
    return { res: await api.speech(req), api };
  }

  /** chapter node */
  async chapter(s: NarrationState): Promise<Partial<NarrationState>> {
    const script = await this.loadScript();
    const voice = script.voice;
    const chIdx = s.nextChapter;
    const ch = script.chapters[chIdx]!;
    const chunks = chunkChapter(ch, voice.maxChars, voice.sync);
    await mkdir(this.dir, { recursive: true });
    const doneRows = await this.sql<{ chunk: number; file: string }[]>`
      select chunk, file from narration_chunks where job_id = ${this.jobId}::uuid and chapter = ${chIdx}`;
    const done = new Set(
      doneRows.filter((r) => existsSync(path.join(this.dir, r.file))).map((r) => r.chunk),
    );
    for (let k = 0; k < chunks.length; k++) {
      if (done.has(k)) continue;
      await this.throwIfCancelled();
      const chunk = chunks[k]!;
      const cost = chunk.text.length * voice.pricePerChar;
      const [money] = await this.sql<{ spent_usd: number; ceiling_usd: number | null }[]>`
        select spent_usd, ceiling_usd from jobs where id = ${this.jobId}::uuid`;
      const spent = Number(money?.spent_usd ?? 0);
      const ceiling = Number(money?.ceiling_usd ?? 0);
      if (spent + cost > ceiling + 1e-9) {
        const remainingChars = this.remainingChars(script, chIdx, chunks, k, done);
        const suggested = Math.max(
          ceilingFor(spent + remainingChars * voice.pricePerChar),
          Math.floor(ceiling) + 1,
        );
        await this.sql`update jobs set suggested_ceiling_usd = ${suggested} where id = ${this.jobId}::uuid`;
        log.info('narration paused at its ceiling', {
          jobId: this.jobId,
          spent,
          ceiling,
          suggested,
        });
        return { needsApproval: true };
      }
      const { res, api } = await this.speech({
        model: voice.model,
        voice: voice.voice,
        input: chunk.text,
        words: voice.sync === 'phrase',
      });
      const usageId = await recordUsage(this.sql, {
        kind: 'narration',
        jobId: this.jobId,
        model: voice.model,
        characters: chunk.text.length,
        costUsd: cost,
        generationId: res.generationId ?? null,
      });
      reconcileLater(this.sql, api, usageId, res.generationId);
      const file = clipName(chIdx, k);
      const abs = path.join(this.dir, file);
      await writeFile(`${abs}.part`, res.audio);
      await rename(`${abs}.part`, abs);
      const durationMs = await clipDurationMs(abs);
      const spans = this.clipSpans(ch, chunk, res, durationMs);
      await this.sql`
        insert into narration_chunks (job_id, chapter, chunk, file, duration_ms, characters, cost_usd, spans)
        values (${this.jobId}::uuid, ${chIdx}, ${k}, ${file}, ${durationMs}, ${chunk.text.length}, ${roundUsd(cost)}, ${this.sql.json(spans as never)})
        on conflict (job_id, chapter, chunk) do update set file = excluded.file, duration_ms = excluded.duration_ms,
          characters = excluded.characters, cost_usd = excluded.cost_usd, spans = excluded.spans`;
      this.doneChars += chunk.text.length;
      await this.report();
      await this.deps.afterChunk?.({ chapter: chIdx, chunk: k });
    }
    await writeChapterAudio(
      chunks.map((_, k) => path.join(this.dir, clipName(chIdx, k))),
      GAP_MS[voice.sync],
      CHAPTER_TAIL_MS,
      path.join(this.dir, chapterName(chIdx)),
    );
    log.info('narrated chapter', {
      jobId: this.jobId,
      chapter: chIdx + 1,
      of: script.chapters.length,
      title: ch.title,
    });
    return { nextChapter: chIdx + 1, needsApproval: false };
  }

  private remainingChars(
    script: StoredScript,
    chIdx: number,
    chunks: Chunk[],
    from: number,
    done: Set<number>,
  ): number {
    let n = 0;
    for (let k = from; k < chunks.length; k++) if (!done.has(k)) n += chunks[k]!.text.length;
    for (let c = chIdx + 1; c < script.chapters.length; c++)
      n += script.chapters[c]!.paras.reduce((m, p) => m + p.speak.length, 0);
    return n;
  }

  private clipSpans(
    ch: ScriptChapter,
    chunk: Chunk,
    res: SpeechResult,
    durationMs: number,
  ): Span[] {
    if (this.script!.voice.sync === 'paragraph')
      return paragraphSpanForChunk(ch, chunk, durationMs);
    if (res.words?.length) {
      const spans = phraseSpansForChunk(ch, chunk, res.words, durationMs);
      if (spans.length) return spans;
    }
    // no timings came back: share the clip between its paragraphs by length
    log.warn('no word timings in a phrase-mode response; using paragraph spans for it', {
      jobId: this.jobId,
    });
    const total = chunk.pieces.reduce((n, p) => n + (p.to - p.from), 0) || 1;
    let t = 0;
    return chunk.pieces.map((p) => {
      const para = ch.paras[p.pi]!;
      const len = Math.round(((p.to - p.from) / total) * durationMs);
      const span: Span = { href: para.href, para: para.para, startMs: t, endMs: t + len };
      t += len;
      return span;
    });
  }

  /** assemble node */
  async assemble(): Promise<Partial<NarrationState>> {
    await this.throwIfCancelled();
    const script = await this.loadScript();
    const voice = script.voice;
    const { sql } = this;
    const [book] = await sql<
      { id: string; title: string; folder: string; cover_path: string | null; authors: string[] }[]
    >`
      select b.id, b.title, b.folder, b.cover_path,
        coalesce((select array_agg(a.name order by ba.position) from book_authors ba join authors a on a.id = ba.author_id
          where ba.book_id = b.id), '{}') as authors
      from jobs j join books b on b.id = j.book_id where j.id = ${this.jobId}::uuid`;
    if (!book) throw new Error('The book was deleted.');

    // Chapter timeline: chapter files' real lengths; spans inside a chapter from the clips' exact lengths.
    const chapters: { file: string; title: string; startMs: number; endMs: number }[] = [];
    const spans: Span[] = [];
    let t = 0;
    for (let c = 0; c < script.chapters.length; c++) {
      const file = path.join(this.dir, chapterName(c));
      const rows = await sql<ChunkRow[]>`
        select chunk, file, duration_ms, characters, spans from narration_chunks
        where job_id = ${this.jobId}::uuid and chapter = ${c} order by chunk`;
      if (!existsSync(file)) {
        await writeChapterAudio(
          rows.map((r) => path.join(this.dir, r.file)),
          GAP_MS[voice.sync],
          CHAPTER_TAIL_MS,
          file,
        );
      }
      const probed = (await ffprobe(file)).durationMs;
      const cs = chapterSpans(
        rows.map((r) => ({ durationMs: r.duration_ms, spans: r.spans })),
        GAP_MS[voice.sync],
        voice.sync,
      );
      for (const s of cs.spans)
        spans.push({ ...s, startMs: s.startMs + t, endMs: Math.min(s.endMs, cs.durationMs) + t });
      chapters.push({ file, title: script.chapters[c]!.title, startMs: t, endMs: t + probed });
      t += probed;
    }

    const coverAbs = book.cover_path
      ? absInLibrary(this.ctx.config.libraryDir, path.join(book.folder, book.cover_path))
      : null;
    const out = path.join(this.dir, 'book.m4b');
    const author = book.authors.join(', ');
    await writeM4b({
      chapters,
      outFile: out,
      workDir: this.dir,
      coverJpg: coverAbs && existsSync(coverAbs) && /\.jpe?g$/i.test(coverAbs) ? coverAbs : null,
      tags: {
        title: book.title,
        album: book.title,
        ...(author ? { artist: author, album_artist: author } : {}),
        composer: `AI narration · ${voice.voiceName}`,
        genre: 'Audiobook',
        comment: `Narrated by Carrel with ${voice.model} (${voice.voice}).`,
      },
    });
    const probe = await ffprobe(out);
    const durationMs = probe.durationMs || t;

    // A long book becomes several files (see audiobook-parts.ts), each a track in whole-book time.
    const baseName = `${safeSegment(book.title, 80)} - AI narration (${safeSegment(voice.voiceName, 40)})`;
    const plan = planParts(chapters, this.ctx.config.audiobookMaxPartMs ?? MAX_PART_MS);
    const outputs: PartFile[] =
      plan.length > 1
        ? await splitM4b({
            file: out,
            chapters,
            plan,
            outDir: path.join(this.dir, 'parts'),
            baseName,
          })
        : [{ file: out, startMs: 0, durationMs }];

    // Move them into the book's folder.
    const folderAbs = absInLibrary(this.ctx.config.libraryDir, book.folder);
    const dests: string[] = [];
    for (const o of outputs)
      dests.push(
        await moveInto(
          o.file,
          folderAbs,
          plan.length > 1 ? path.basename(o.file) : `${baseName}.m4b`,
        ),
      );
    await rm(out, { force: true });
    const sizes = await Promise.all(dests.map(async (d) => (await stat(d)).size));
    const shas: string[] = [];
    for (const d of dests) shas.push(await sha256File(d));
    const size = sizes.reduce((a, b) => a + b, 0);
    const sha = contentHashOf(shas);
    const editionId = randomUUID();
    const storedChapters = chapters.map((c, i) => ({
      index: i,
      title: c.title,
      startMs: c.startMs,
      endMs: c.endMs,
    }));
    const coverage = script.bookCharacters
      ? Math.min(1, script.narratedTextChars / script.bookCharacters)
      : 0;
    const [spent] = await sql<
      { spent_usd: number }[]
    >`select spent_usd from jobs where id = ${this.jobId}::uuid`;
    const provenance = {
      madeBy: 'librarian',
      service: 'openrouter',
      provider: voice.provider,
      model: voice.model,
      voice: voice.voice,
      voiceName: voice.voiceName,
      costUsd: Math.round(Number(spent?.spent_usd ?? 0) * 10000) / 10000,
    };
    try {
      await sql.begin(async (tx) => {
        const q = tx as unknown as postgres.Sql;
        await q`
          insert into editions (id, book_id, kind, format, title, narrators, duration_ms, size_bytes, chapters, content_hash, narration,
            provenance, source_edition_id)
          values (${editionId}::uuid, ${book.id}::uuid, 'audiobook', 'm4b', ${`AI narration · ${voice.voiceName}`}, ${[voice.voiceName]},
            ${durationMs}, ${size}, ${q.json(storedChapters as never)}, ${sha},
            ${q.json({ provider: voice.provider, model: voice.model, voice: voice.voice, voiceName: voice.voiceName } as never)},
            ${q.json(provenance as never)}, ${script.ebookEditionId}::uuid)`;
        for (const [k, o] of outputs.entries())
          await q`
            insert into files (edition_id, name, rel_path, size_bytes, mime, sha256, track_index, duration_ms, start_ms, title)
            values (${editionId}::uuid, ${path.basename(dests[k]!)}, ${path.relative(folderAbs, dests[k]!)}, ${sizes[k]!},
              'audio/mp4', ${shas[k]!}, ${k}, ${o.durationMs}, ${o.startMs},
              ${outputs.length > 1 ? `Part ${k + 1} of ${outputs.length}` : book.title})`;
        // Read-along data is derived content: one read_along item for this audiobook–ebook pair.
        const doc = {
          granularity: voice.sync,
          coverage,
          spans: spans.map((sp) => {
            const startMs = Math.round(sp.startMs);
            const out: {
              href: string;
              para: number;
              start?: number;
              end?: number;
              startMs: number;
              endMs: number;
            } = {
              href: sp.href,
              para: sp.para,
              startMs,
              endMs: Math.round(Math.max(sp.startMs, Math.min(sp.endMs, durationMs))),
            };
            if (sp.start != null) out.start = sp.start;
            if (sp.end != null) out.end = sp.end;
            return out;
          }),
        };
        const body = JSON.stringify(doc);
        const [item] = await q<{ id: string }[]>`
          insert into derived_items (book_id, kind, title, scope, sources)
          values (${book.id}::uuid, 'read_along', 'Read-along', ${q.json({ editionId } as never)},
            ${[editionId, script.ebookEditionId]}::uuid[])
          returning id`;
        await q`
          insert into derived_versions (item_id, version, provenance, format, body, mime, size_bytes, meta)
          values (${item!.id}::uuid, 1, ${q.json(provenance as never)}, 'json', ${body}, 'application/json',
            ${Buffer.byteLength(body)}, ${q.json({ granularity: voice.sync, coverage, spans: doc.spans.length } as never)})`;
        await q`
          update jobs set status = 'done', progress = 1, minutes_left = null, finished_at = now(), label = 'Audiobook ready',
            payload = payload || ${q.json({ editionId } as never)}::jsonb
          where id = ${this.jobId}::uuid`;
      });
    } catch (e) {
      for (const d of dests) await rm(d, { force: true });
      throw e;
    }
    await writeBookJson(this.ctx, book.id).catch((e) =>
      log.warn('book.json write failed', { error: String(e) }),
    );
    log.info('narration finished', {
      jobId: this.jobId,
      editionId,
      durationMs,
      chapters: chapters.length,
      spans: spans.length,
    });
    return { done: true };
  }
}

function buildGraph(run: Run, checkpointer: PostgresSaver) {
  return new StateGraph(State)
    .addNode('chapter', (s) => run.chapter(s))
    .addNode('approve', () => {
      // Pauses the graph; the job is resumed with Command({ resume: { ceilingUsd } }) after approval.
      interrupt({ reason: 'ceiling' });
      return { needsApproval: false };
    })
    .addNode('assemble', () => run.assemble())
    .addConditionalEdges(START, (s) => (s.nextChapter < s.chapters ? 'chapter' : 'assemble'), [
      'chapter',
      'assemble',
    ])
    .addConditionalEdges(
      'chapter',
      (s) => (s.needsApproval ? 'approve' : s.nextChapter < s.chapters ? 'chapter' : 'assemble'),
      ['approve', 'chapter', 'assemble'],
    )
    .addEdge('approve', 'chapter')
    .addEdge('assemble', END)
    .compile({ checkpointer });
}

// ---------------------------------------------------------------------------------------------
// Running a job
// ---------------------------------------------------------------------------------------------

interface JobRow {
  id: string;
  kind: string;
  status: string;
  cancel_requested: boolean;
  ceiling_usd: number | null;
  payload: { ebookEditionId: string; model: string; voice: string; options?: NarrationOptions };
}

async function ensureScript(ctx: Ctx, job: JobRow): Promise<StoredScript> {
  const [row] = await ctx.sql<
    { script: StoredScript }[]
  >`select script from narration_scripts where job_id = ${job.id}::uuid`;
  if (row) return row.script;
  const voice = await resolveVoice(ctx, job.payload.model, job.payload.voice);
  const script = await scriptForEdition(ctx, job.payload.ebookEditionId, job.payload.options ?? {});
  const stored: StoredScript = {
    ...script,
    ebookEditionId: job.payload.ebookEditionId,
    voice,
    narratedTextChars: script.chapters.reduce(
      (n, c) => n + c.paras.reduce((m, p) => m + p.text.length, 0),
      0,
    ),
  };
  await ctx.sql`insert into narration_scripts (job_id, script) values (${job.id}::uuid, ${ctx.sql.json(stored as never)})
    on conflict (job_id) do nothing`;
  return stored;
}

async function publishJob(ctx: Ctx, jobId: string) {
  const job = await getJob(ctx, jobId);
  if (job) await publish(ctx.sql, { type: 'job', data: job });
}

export type NarrationOutcome = 'done' | 'paused' | 'cancelled' | 'failed' | 'skipped';

/**
 * Run (or resume) a narration job until it finishes, pauses at its ceiling, is stopped or fails.
 * Safe to call again for the same job: it continues from the last checkpoint.
 */
export async function runNarrationJob(
  ctx: Ctx,
  jobId: string,
  opts: { resume?: { ceilingUsd: number } } = {},
  deps: NarrationDeps = {},
): Promise<NarrationOutcome> {
  if (deps.noLock) return runLocked(ctx, jobId, opts, deps);
  // One run per job at a time (the worker runs two narrations at once): a session advisory lock on a
  // reserved connection. If the worker dies, its connection closes and the lock goes with it.
  const conn = await ctx.sql.reserve();
  try {
    const [l] = await conn<{ ok: boolean }[]>`
      select pg_try_advisory_lock(hashtext('narration'), hashtext(${jobId})) as ok`;
    if (!l?.ok) {
      log.warn('narration already running elsewhere; skipping', { jobId });
      return 'skipped';
    }
    try {
      return await runLocked(ctx, jobId, opts, deps);
    } finally {
      await conn`select pg_advisory_unlock(hashtext('narration'), hashtext(${jobId}))`.catch(
        () => {},
      );
    }
  } finally {
    conn.release();
  }
}

async function runLocked(
  ctx: Ctx,
  jobId: string,
  opts: { resume?: { ceilingUsd: number } },
  deps: NarrationDeps,
): Promise<NarrationOutcome> {
  const { sql } = ctx;
  const [job] = await sql<JobRow[]>`
    select id, kind, status, cancel_requested, ceiling_usd, payload from jobs where id = ${jobId}::uuid`;
  if (!job || job.kind !== 'narration') return 'skipped';
  if (['done', 'failed', 'cancelled'].includes(job.status)) return 'skipped';
  if (job.cancel_requested) {
    await finishCancelled(ctx, jobId);
    return 'cancelled';
  }
  if (job.status === 'paused' && !opts.resume) return 'skipped';

  await sql`
    update jobs set status = 'running', started_at = coalesce(started_at, now()), pause_reason = null, suggested_ceiling_usd = null, error = null
    where id = ${jobId}::uuid`;
  await publishJob(ctx, jobId);

  const run = new Run(ctx, jobId, deps);
  const heartbeat = setInterval(
    () => void run.report(true).catch(() => {}),
    deps.heartbeatMs ?? 3000,
  );
  heartbeat.unref();
  try {
    const checkpointer = await narrationCheckpointer(ctx);
    const graph = buildGraph(run, checkpointer);
    const config = {
      configurable: { thread_id: jobId },
      recursionLimit: 1_000_000,
      durability: 'sync' as const,
    };
    const snap = await graph.getState(config);
    const started = !!(snap.values as Partial<NarrationState> | undefined)?.jobId;
    let input: Partial<NarrationState> | Command | null;
    if (!started) {
      const script = await ensureScript(ctx, job);
      input = {
        jobId,
        nextChapter: 0,
        chapters: script.chapters.length,
        needsApproval: false,
        done: false,
      };
    } else if (snap.tasks.some((t) => (t.interrupts?.length ?? 0) > 0)) {
      input = new Command({
        resume: { ceilingUsd: opts.resume?.ceilingUsd ?? Number(job.ceiling_usd ?? 0) },
      });
    } else if (snap.next.length) {
      input = null; // resume after a restart or crash
    } else {
      log.warn('narration graph already finished; nothing to do', { jobId });
      return 'skipped';
    }
    await run.loadScript();
    await run.report(true);
    const out = (await graph.invoke(
      input as Parameters<typeof graph.invoke>[0],
      config,
    )) as NarrationState & { __interrupt__?: unknown[] };
    if (out.__interrupt__?.length) {
      await sql`update jobs set status = 'paused', pause_reason = 'ceiling', minutes_left = null where id = ${jobId}::uuid`;
      await publishJob(ctx, jobId);
      return 'paused';
    }
    await discardNarrationWork(ctx, jobId);
    await publishJob(ctx, jobId);
    void publish(sql, {
      type: 'library',
      data: { reason: 'imported', bookId: (await getJob(ctx, jobId))?.bookId },
    });
    return 'done';
  } catch (e) {
    if (e instanceof NarrationCancelled) {
      await finishCancelled(ctx, jobId);
      log.info('narration stopped', { jobId });
      return 'cancelled';
    }
    const msg = e instanceof Error ? e.message : String(e);
    // Out of OpenRouter credit, or an error after audio was already paid for: pause and keep the
    // work (finished requests are in narration_chunks), so resuming never pays twice.
    const outOfCredit = e instanceof OpenRouterError && e.status === 402;
    const [spent] = await sql<{ spent_usd: number | null }[]>`
      select spent_usd from jobs where id = ${jobId}::uuid`;
    if (outOfCredit || Number(spent?.spent_usd ?? 0) > 0) {
      const reason = outOfCredit ? 'credits' : 'error';
      log.warn('narration paused after an error', { jobId, reason, error: msg });
      await sql`update jobs set status = 'paused', pause_reason = ${reason}, error = ${msg.slice(0, 500)}, minutes_left = null
        where id = ${jobId}::uuid`;
      await publishJob(ctx, jobId);
      return 'paused';
    }
    log.error('narration failed', { jobId, error: e instanceof Error ? (e.stack ?? msg) : msg });
    await discardNarrationWork(ctx, jobId);
    await sql`update jobs set status = 'failed', error = ${msg.slice(0, 500)}, finished_at = now(), minutes_left = null where id = ${jobId}::uuid`;
    await publishJob(ctx, jobId);
    return 'failed';
  } finally {
    clearInterval(heartbeat);
  }
}
