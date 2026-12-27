/**
 * Editions: add one from uploaded files, add or replace chapter audio, choose which one opens,
 * rename and remove. Uploaded files go through the same checks as imports (hashing, format
 * detection, parsing or probing) and are moved into the book's folder; originals are never overwritten.
 */
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import type postgres from 'postgres';
import {
  editionName,
  type AddSegmentsRequest,
  type CreateEditionRequest,
  type DeleteEditionEffects,
  type DeleteReplacedAudioEffects,
  type Edition,
  type EditionExtent,
  type PatchEditionRequest,
} from '@carrel/shared';
import type { Ctx, PersonCtx } from './context.js';
import {
  addedBy,
  audienceOfEdition,
  changeEdition,
  fillsBook,
  followsBook,
  either,
  hiddenAtFirst,
  holdBook,
  onlyMe,
  ownChoice,
  ownJob,
  seeBook,
  seeEdition,
  showsEdition,
  takesFromOthers,
  within,
  type EditionRef,
} from './access.js';
import { movingFiles, type FileMoves } from './file-moves.js';
import { absInLibrary, holdBookOf, lockBookOf, lockLooks, writeBookJson } from './library.js';
import { getUpload, stageUploads, type StoredUpload } from './uploads.js';
import { withStoredFile } from './storage.js';
import {
  forgetEdition,
  itemsWithEdition,
  othersNaming,
  readersOfWhatGoes,
  remapAudioDerived,
} from './derived.js';
import { begins, holdAsker, mustBeAgreed, namedBook, noteDone, type How } from './effects.js';
import { countMarks, moveHighlights, nextHomeOf } from './marks.js';
import { bookDetail, getEdition, stateOfBooks, summariesByIds } from './books.js';
import { badRequest, conflict } from '../lib/http.js';
import { publish, type Audience } from '../lib/events.js';
import { errorKind, log } from '../lib/log.js';
import { inQuotes } from '../lib/names.js';
import { safeSegment } from '../lib/normalize.js';
import type {
  StoredChapter,
  StoredLocator,
  StoredProvenance,
  StoredWasBook,
} from '../db/schema.js';
import { contentHashOf } from '../lib/hash.js';
import { readPdfCover } from '../worker/parse.js';
import {
  coverFromEdition,
  insertSegments,
  MIME,
  parseUnit,
  type Parsed,
} from '../worker/import.js';
import { ffprobe, type ProbeResult } from '../worker/media-tools.js';
import { unreadable } from '../worker/parse.js';
import { AUDIO_EXT, audioFormat, EBOOK_EXT, type UnitFormat } from '../worker/scan.js';

type Sql = postgres.Sql | postgres.TransactionSql;
const asSql = (q: Sql) => q as unknown as postgres.Sql;

/**
 * While the viewer has a job for a book, they can't change its files in another way. (Someone else's job is not theirs
 * to stop or to know about: it adds a file of its own, or fails without harm when the book is gone.)
 */
export async function assertNoActiveJob(ctx: PersonCtx, bookId: string, except?: string) {
  const [busy] = await ctx.sql`
    select 1 from jobs j where j.book_id = ${bookId}::uuid and j.status in ('queued', 'running')
      and ${ownJob(ctx, 'j')} and j.id is distinct from ${except ?? null}::uuid limit 1`;
  if (busy) throw conflict('This book has a job in progress. Stop it first.', 'job_in_progress');
}

const extOf = (name: string) => path.extname(name).toLowerCase();

/** Probe uploaded audio; a file with no length isn't audio Carrel can play. */
async function probeAudio(file: string, name: string): Promise<ProbeResult> {
  let p: ProbeResult;
  try {
    p = await ffprobe(file);
  } catch {
    throw badRequest(`Can’t read “${inQuotes(name)}” as audio.`, 'unreadable');
  }
  if (!p.durationMs || p.noAudio)
    throw badRequest(`“${inQuotes(name)}” has no audio Carrel can play.`, 'unreadable');
  return p;
}

const fileChapters = (p: ProbeResult): StoredChapter[] | null =>
  p.chapters.length > 1
    ? p.chapters.map((c, i) => ({
        index: i,
        title: c.title?.trim() || `Chapter ${i + 1}`,
        startMs: c.startMs,
        endMs: c.endMs,
      }))
    : null;

const stem = (name: string) =>
  name.slice(0, name.length - path.extname(name).length).trim() || name;

/** Rebuild an audiobook's timeline from its current files: track order, start times, chapters, length. */
async function recomputeAudio(q: Sql, editionId: string) {
  const sql = asSql(q);
  const files = await sql<
    {
      id: string;
      duration_ms: number | null;
      title: string | null;
      chapters: StoredChapter[] | null;
      sha256: string;
    }[]
  >`select id, duration_ms, title, chapters, sha256 from files
    where edition_id = ${editionId}::uuid and replaced_at is null order by track_index, name`;
  let start = 0;
  const chapters: StoredChapter[] = [];
  for (const [i, f] of files.entries()) {
    const dur = Number(f.duration_ms ?? 0);
    await sql`update files set track_index = ${i}, start_ms = ${start} where id = ${f.id}::uuid`;
    if (f.chapters && f.chapters.length > 1)
      for (const c of f.chapters)
        chapters.push({
          index: 0,
          title: c.title,
          startMs: start + c.startMs,
          endMs: start + Math.min(c.endMs, dur),
        });
    else
      chapters.push({
        index: 0,
        title: f.title || `Part ${i + 1}`,
        startMs: start,
        endMs: start + dur,
      });
    start += dur;
  }
  chapters.forEach((c, i) => (c.index = i));
  const [size] = await sql<{ n: number }[]>`
    select coalesce(sum(size_bytes), 0)::bigint as n from files where edition_id = ${editionId}::uuid`;
  await sql`
    update editions set duration_ms = ${start}, chapters = ${sql.json(chapters as never)}, size_bytes = ${Number(size?.n ?? 0)},
      content_hash = ${contentHashOf(files.map((f) => f.sha256))}
    where id = ${editionId}::uuid`;
}

/**
 * Before an imported or narrated audiobook takes chapter audio, give each of its files the chapters
 * it holds (file time) and the edition's provenance, so the timeline can be rebuilt from files.
 */
async function prepareForSegments(q: Sql, e: EditionRef) {
  const sql = asSql(q);
  const files = await sql<
    {
      id: string;
      start_ms: number | null;
      duration_ms: number | null;
      title: string | null;
      chapters: StoredChapter[] | null;
    }[]
  >`select id, start_ms, duration_ms, title, chapters from files
    where edition_id = ${e.id}::uuid and replaced_at is null order by track_index, name`;
  for (const f of files) {
    if (f.chapters) continue;
    const s = Number(f.start_ms ?? 0);
    const d = Number(f.duration_ms ?? 0);
    const inside = (e.chapters ?? []).filter((c) => c.startMs >= s - 500 && c.startMs < s + d);
    const local = inside.map((c, i) => ({
      index: i,
      title: c.title,
      startMs: Math.max(0, c.startMs - s),
      endMs: Math.min(d, c.endMs - s),
    }));
    await sql`
      update files set
        chapters = ${local.length > 1 ? sql.json(local as never) : null},
        title = ${local.length === 1 ? local[0]!.title : (f.title ?? null)}
      where id = ${f.id}::uuid`;
  }
  await sql`
    update files set provenance = ${e.provenance ? sql.json(e.provenance as never) : sql.json({ madeBy: 'import' } as never)}
    where edition_id = ${e.id}::uuid and provenance is null`;
}

// ---------------------------------------------------------------------------- create

/** Add files to a book the viewer sees as an edition. On someone else's book it is theirs, and private until they share it. */
export async function createEdition(
  ctx: PersonCtx,
  bookId: string,
  req: CreateEditionRequest,
  /** The new edition's id (a job uses its own, so a resumed job can tell it already finished) */
  editionId: string = randomUUID(),
): Promise<Edition> {
  const { sql } = ctx;
  const seen = await seeBook(ctx, bookId);
  const ups: StoredUpload[] = [];
  for (const f of req.files) ups.push(await getUpload(ctx, f.upload));
  if (new Set(ups.map((u) => u.id)).size !== ups.length)
    throw badRequest('Each upload can be used once.');
  const exts = ups.map((u) => extOf(u.name));
  let kind: 'ebook' | 'audiobook';
  let format: UnitFormat;
  if (EBOOK_EXT[exts[0]!]) {
    kind = 'ebook';
    format = EBOOK_EXT[exts[0]!]!;
    if (ups.length > 1) throw badRequest('An ebook edition is one file.');
  } else if (AUDIO_EXT.has(exts[0]!)) {
    kind = 'audiobook';
    const bad = ups.find((u) => !AUDIO_EXT.has(extOf(u.name)));
    if (bad) throw badRequest(`“${inQuotes(bad.name)}” isn’t an audio file.`, 'unsupported_format');
    format = audioFormat(exts);
  } else {
    throw badRequest(
      `Carrel can’t add ${exts[0] || 'files without an extension'} files. Use EPUB, PDF or audio (M4B, MP3, M4A).`,
      'unsupported_format',
    );
  }
  if (req.chapterAudio && kind !== 'audiobook')
    throw badRequest('Chapter audio is for audiobooks.');
  const contentHash = contentHashOf(ups.map((u) => u.sha256));
  const [dup] =
    await sql`select 1 from editions e where e.book_id = ${bookId}::uuid and e.content_hash = ${contentHash}
      and ${showsEdition(ctx, 'e')}`;
  if (dup) throw conflict('This file is already in this book.', 'duplicate');
  let extent = req.extent ?? 'full';
  if (req.sourceEditionId) {
    const [src] = await sql<{ extent: EditionExtent }[]>`
      select e.extent from editions e where e.id = ${req.sourceEditionId}::uuid and e.book_id = ${bookId}::uuid
        and ${showsEdition(ctx, 'e')}`;
    if (!src) throw badRequest('The source must be an edition of this book.', 'bad_source');
    // A narration of an adaptation is an adaptation too.
    extent = req.extent ?? src.extent;
  }

  // Several files go in a folder of their own, and one goes in the book's.
  const several = ups.length > 1 ? `audio-${editionId.slice(0, 8)}` : '';
  const stage = {
    name: `edition-${editionId}`,
    inside: several,
    ...(several ? {} : { as: `${safeSegment(req.title ?? stem(ups[0]!.name), 80)}${exts[0]}` }),
  };
  return stageUploads(ctx, ups, stage, async (staged) => {
    let parsed: Parsed;
    const probes: ProbeResult[] = [];
    try {
      parsed = await parseUnit({
        kind,
        format,
        path: ups.length === 1 ? staged[0]! : path.dirname(staged[0]!),
        dir: path.dirname(staged[0]!),
        files: staged.map((p, i) => ({ path: p, size: ups[i]!.sizeBytes, mtimeMs: 0 })),
      });
      if (kind === 'audiobook')
        for (const [i, d] of staged.entries()) probes.push(await probeAudio(d, ups[i]!.name));
    } catch (e) {
      if (e instanceof Error && 'status' in e) throw e;
      log.warn('could not read uploaded file', { name: ups[0]!.name, error: String(e) });
      throw badRequest(unreadable(e, ups[0]!.name), 'unreadable');
    }

    const provenance: StoredProvenance = req.provenance ?? { madeBy: 'owner' };
    const narrators = req.narrators ?? parsed.narrators;
    const title =
      req.title ??
      (kind === 'ebook' ? parsed.editionTitle : probes[0]?.tags.album?.trim() || seen.title);
    await movingFiles(ctx, async (q, moves) => {
      const now = { ...ctx, sql: q };
      // The book as it is now: reading the files took a while.
      const book = await holdBook(now, bookId);
      await q`
        insert into editions (id, book_id, added_by, hidden_at, kind, format, title, narrators, duration_ms, size_bytes, page_count, toc, chapters, spine,
          content_hash, provenance, source_edition_id, extent)
        values (${editionId}::uuid, ${bookId}::uuid, ${addedBy(now, bookId)}, ${hiddenAtFirst(now, bookId, !!req.share)}, ${kind}, ${format}, ${title}, ${narrators}, ${parsed.durationMs ?? null},
          ${ups.reduce((n, u) => n + u.sizeBytes, 0)}, ${parsed.pageCount ?? null}, ${q.json(parsed.toc as never)},
          ${q.json(parsed.chapters as never)}, ${q.json(parsed.spine as never)}, ${contentHash}, ${q.json(provenance as never)},
          (select e.id from editions e where e.id = ${req.sourceEditionId ?? null}::uuid and e.book_id = ${bookId}::uuid), ${extent})`;
      for (const [i, file] of staged.entries()) {
        const rel = await moves.bring(file, book.folder, several, path.basename(file));
        const spec = req.files[i]!;
        const track = parsed.tracks[i];
        const fileTitle =
          spec.title ??
          (req.chapterAudio ? probes[i]?.tags.title?.trim() || stem(ups[i]!.name) : track?.title);
        await q`
          insert into files (edition_id, name, rel_path, size_bytes, mime, sha256, track_index, duration_ms, start_ms, title,
            provenance, chapters)
          values (${editionId}::uuid, ${path.basename(rel)}, ${rel}, ${ups[i]!.sizeBytes},
            ${MIME[extOf(rel)] ?? 'application/octet-stream'}, ${ups[i]!.sha256}, ${i}, ${track?.durationMs ?? null},
            ${track?.startMs ?? null}, ${fileTitle ?? null},
            ${req.chapterAudio ? q.json((spec.provenance ?? provenance) as never) : null},
            ${req.chapterAudio && probes[i] && fileChapters(probes[i]!) ? q.json(fileChapters(probes[i]!) as never) : null})`;
      }
      if (req.chapterAudio) await recomputeAudio(q, editionId);
      if (req.preferred)
        await chooseEdition(ctx, q, { id: editionId, book_id: bookId, kind }, true);
      return book;
    });

    if (parsed.segments.length) await insertSegments(sql, editionId, parsed.segments);
    // (The cover is the book's, so a file that someone else adds doesn't change it, nor one that others don't see.)
    if (parsed.cover)
      await coverFromEdition(ctx, bookId, editionId, parsed.cover, kind, true).catch((e) =>
        log.warn('cover extraction failed', { bookId, error: String(e) }),
      );
    await writeBookJson(ctx, bookId).catch((e) =>
      log.warn('book.json write failed', { error: String(e) }),
    );
    void publish(
      sql,
      { type: 'library', data: { reason: 'edition_added', bookId } },
      audienceOfEdition(ctx, editionId),
    );
    log.info('edition added', {
      bookId,
      editionId,
      kind,
      format,
      files: ups.length,
      madeBy: provenance.madeBy,
    });
    return getEdition(ctx, editionId);
  });
}

// ---------------------------------------------------------------------------- chapter audio

export async function addSegments(
  ctx: PersonCtx,
  editionId: string,
  req: AddSegmentsRequest,
  /** The job doing this, when it runs in the worker */
  jobId?: string,
  /** An agent adds it, and the person wasn't asked: then nothing is added to what others see */
  unasked = false,
): Promise<Edition> {
  const { sql } = ctx;
  const e = await changeEdition(ctx, editionId);
  if (e.kind !== 'audiobook') throw badRequest('Chapter audio is for audiobooks.');
  await assertNoActiveJob(ctx, e.book_id, jobId);
  const ups: StoredUpload[] = [];
  for (const s of req.segments) ups.push(await getUpload(ctx, s.upload));
  if (new Set(ups.map((u) => u.id)).size !== ups.length)
    throw badRequest('Each upload can be used once.');
  for (const u of ups)
    if (!AUDIO_EXT.has(extOf(u.name)))
      throw badRequest(`“${inQuotes(u.name)}” isn’t an audio file.`, 'unsupported_format');

  const current = await sql<{ id: string; start_ms: number | null; duration_ms: number | null }[]>`
    select id, start_ms, duration_ms from files where edition_id = ${editionId}::uuid and replaced_at is null
    order by track_index, name`;
  // Plan the new order before touching anything, so a bad index fails cleanly.
  type Slot = { old: string } | { add: number };
  const slots: Slot[] = current.map((f) => ({ old: f.id }));
  const replaced = new Map<string, number>(); // old file id -> index of the new segment
  req.segments.forEach((s, k) => {
    if (s.replace !== undefined) {
      const slot = slots[s.replace];
      if (!slot) throw badRequest(`There’s no part ${s.replace} to replace.`, 'bad_index');
      if ('add' in slot) throw badRequest(`Part ${s.replace} is replaced twice.`, 'bad_index');
      replaced.set(slot.old, k);
      slots[s.replace] = { add: k };
    } else if (s.at !== undefined) {
      if (s.at > slots.length)
        throw badRequest(`There’s no part ${s.at} to insert before.`, 'bad_index');
      slots.splice(s.at, 0, { add: k });
    } else slots.push({ add: k });
  });

  return stageUploads(ctx, ups, { name: `chapters-${jobId ?? randomUUID()}` }, async (staged) => {
    const probes: ProbeResult[] = [];
    for (const [i, u] of ups.entries()) probes.push(await probeAudio(staged[i]!, u.name));

    const version = e.version + 1;
    const oldStart = new Map(current.map((f) => [f.id, Number(f.start_ms ?? 0)]));
    const oldDur = new Map(current.map((f) => [f.id, Number(f.duration_ms ?? 0)]));
    const { bookId, people } = await movingFiles(ctx, async (q, moves) => {
      // The book it's in by now: reading the files took a while.
      const asBefore = { ...ctx, sql: q };
      const book = await holdBookOf(
        q,
        async () => (await changeEdition(asBefore, editionId)).book_id,
      );
      // (With the edition held as well: showing or sharing it alone takes only that.)
      const [held] = await q<{ title: string }[]>`
        select title from editions where id = ${editionId}::uuid for update`;
      if (unasked && !within(await audienceOfEdition(asBefore, editionId), onlyMe(ctx)))
        throw conflict(
          `Nothing was added: others can now see “${inQuotes(held!.title)}”, and the user didn’t agree to share this audio. ` +
            'Call add_chapter_audio again to ask them. The files stay uploaded for 1 day.',
          'not_agreed',
        );
      await prepareForSegments(q, e);
      if (replaced.size)
        await q`update files set replaced_at = now() where id = any(${[...replaced.keys()]}::uuid[])`;
      const newIds: string[] = [];
      for (const [k, s] of req.segments.entries()) {
        const u = ups[k]!;
        const p = probes[k]!;
        const rel = await moves.bring(
          staged[k]!,
          book.folder,
          `audio-${editionId.slice(0, 8)}`,
          u.name,
        );
        const [row] = await q<{ id: string }[]>`
          insert into files (edition_id, name, rel_path, size_bytes, mime, sha256, track_index, duration_ms, start_ms, title,
            provenance, chapters, version)
          values (${editionId}::uuid, ${path.basename(rel)}, ${rel}, ${u.sizeBytes},
            ${MIME[extOf(u.name)] ?? 'application/octet-stream'}, ${u.sha256}, ${100000 + k}, ${p.durationMs}, 0,
            ${s.title ?? (p.tags.title?.trim() || stem(u.name))},
            ${q.json((s.provenance ?? e.provenance ?? { madeBy: 'owner' }) as never)},
            ${fileChapters(p) ? q.json(fileChapters(p) as never) : null}, ${version})
          returning id`;
        newIds.push(row!.id);
      }
      const order = slots.map((s) => ('old' in s ? s.old : newIds[s.add]!));
      for (const [i, id] of order.entries())
        await q`update files set track_index = ${i} where id = ${id}::uuid`;
      await recomputeAudio(q, editionId);
      await q`update editions set version = ${version} where id = ${editionId}::uuid`;

      // Move read-along, transcripts and everyone's listening place to the new timeline.
      const now = await q<{ id: string; start_ms: number; duration_ms: number }[]>`
        select id, start_ms, duration_ms from files where edition_id = ${editionId}::uuid and replaced_at is null`;
      const newStart = new Map(now.map((f) => [f.id, Number(f.start_ms)]));
      const owner = (ms: number) =>
        current.find((f, i) => {
          const s = oldStart.get(f.id)!;
          return ms >= s && (ms < s + oldDur.get(f.id)! || i === current.length - 1);
        });
      const map = (ms: number) => {
        const f = owner(ms);
        if (!f || replaced.has(f.id)) return null;
        return newStart.get(f.id)! + (ms - oldStart.get(f.id)!);
      };
      await remapAudioDerived(ctx, q, editionId, map);
      const [d] = await q<
        { duration_ms: number }[]
      >`select duration_ms from editions where id = ${editionId}::uuid`;
      const total = Number(d?.duration_ms ?? 0);
      const movePlace = (ms: number) => {
        const f = owner(ms);
        const k = f ? replaced.get(f.id) : undefined;
        const audioMs = map(ms) ?? (k !== undefined ? newStart.get(newIds[k]!)! : 0);
        return { audioMs, fraction: total ? Math.min(1, audioMs / total) : 0 };
      };
      const places = await q<{ user_id: string; locator: StoredLocator }[]>`
        select user_id, locator from progress where edition_id = ${editionId}::uuid for update`;
      for (const p of places) {
        if (p.locator.audioMs === undefined) continue;
        const { audioMs, fraction } = movePlace(p.locator.audioMs);
        await q`update progress set locator = ${q.json({ ...p.locator, audioMs } as never)},
            fraction = ${fraction}
          where edition_id = ${editionId}::uuid and user_id = ${p.user_id}::uuid`;
      }
      const marks = await q<
        { id: string; user_id: string; locator: StoredLocator; fraction: number }[]
      >`
        select id, user_id, locator, fraction from marks where edition_id = ${editionId}::uuid
          and kind = 'bookmark' and deleted_at is null and locator ? 'audioMs' for update`;
      const moved = marks.flatMap(({ id, user_id, locator, fraction }) => {
        if (locator.audioMs === undefined) return [];
        const next = movePlace(locator.audioMs);
        if (next.audioMs === locator.audioMs && next.fraction === fraction) return [];
        return [{ id, user_id, audio_ms: next.audioMs, fraction: next.fraction }];
      });
      if (moved.length)
        await q`update marks m set locator = jsonb_set(m.locator, '{audioMs}', to_jsonb(p.audio_ms)),
            fraction = p.fraction
          from jsonb_to_recordset(${q.json(moved)}::jsonb)
            as p(id uuid, user_id uuid, audio_ms double precision, fraction double precision)
          where m.id = p.id and m.user_id = p.user_id`;
      return { bookId: book.id, people: [...new Set(moved.map((m) => m.user_id))] };
    });
    await writeBookJson(ctx, bookId).catch((err) =>
      log.warn('book.json write failed', { error: String(err) }),
    );
    void publish(
      sql,
      { type: 'library', data: { reason: 'edition_changed', bookId } },
      audienceOfEdition(ctx, editionId),
    );
    if (people.length)
      void publish(sql, { type: 'library', data: { reason: 'bookmarks' } }, { people });
    return getEdition(ctx, editionId);
  });
}

/** Delete audio that newer chapter audio replaced. An agent's person has to agree to it first. */
export async function removeReplacedAudio(
  ctx: PersonCtx,
  editionId: string,
  how: How = {},
): Promise<{ edition: Edition; effects: DeleteReplacedAudioEffects }> {
  const [bookId, edition, effects] = await movingFiles(ctx, async (q, moves) => {
    const now = { ...ctx, sql: q };
    await begins(now, how);
    const book = await lockBookOf(q, async () => (await changeEdition(now, editionId)).book_id);
    await holdAsker(now);
    // What the question names stays as it is until this is over.
    await q`select 1 from editions where id = ${editionId}::uuid for update`;
    await q`select 1 from files where edition_id = ${editionId}::uuid order by id for update`;
    const effects = await effectsOfRemovingReplaced(now, editionId, book.id);
    const none = !effects.files.length;
    // (Again, there is nothing to agree to any more, and nothing to change.)
    if (none && !how.preview) return [null, await getEdition(now, editionId), effects] as const;
    mustBeAgreed(now, how, {
      effects,
      ask: !none,
      input: { id: editionId },
      state: [...(await stateOfBooks(now, [book.id]))],
    });
    const rows = await q<{ rel_path: string; object_key: string | null }[]>`
      delete from files where edition_id = ${editionId}::uuid and replaced_at is not null returning rel_path, object_key`;
    for (const r of rows)
      if (!r.object_key)
        moves.drop(absInLibrary(ctx.config.libraryDir, path.join(book.folder, r.rel_path)));
    await q`
      update editions set size_bytes = (select coalesce(sum(size_bytes), 0) from files where edition_id = ${editionId}::uuid)
      where id = ${editionId}::uuid`;
    // (Looked up in here: once it's done, that the book just went to the trash is no failure.)
    const left = await getEdition(now, editionId);
    await noteDone(now, { tool: 'remove_replaced_audio', effects, bookId: book.id });
    return [book.id, left, effects] as const;
  });
  if (!bookId) return { edition, effects };
  await writeBookJson(ctx, bookId).catch(() => {});
  void publish(
    ctx.sql,
    { type: 'library', data: { reason: 'edition_changed', bookId } },
    audienceOfEdition(ctx, editionId),
  );
  return { edition, effects };
}

async function effectsOfRemovingReplaced(
  now: PersonCtx,
  editionId: string,
  bookId: string,
): Promise<DeleteReplacedAudioEffects> {
  const e = await getEdition(now, editionId);
  const [book] = await summariesByIds(now, [bookId]);
  return {
    operation: 'deleteReplacedAudio',
    book: namedBook(book!),
    edition: { id: e.id, title: e.title },
    files: (e.replacedFiles ?? [])
      .map(({ id, name, sizeBytes }) => ({ id, name, sizeBytes }))
      .sort((a, b) => (a.name === b.name ? (a.id < b.id ? -1 : 1) : a.name < b.name ? -1 : 1)),
    undo: { how: 'none' },
  };
}

// ---------------------------------------------------------------------------- patch, remove

/** Which edition of its kind opens, for the viewer: this one, or (false) Carrel's choice again. */
async function chooseEdition(
  ctx: PersonCtx,
  q: Sql,
  e: Pick<EditionRef, 'id' | 'book_id' | 'kind'>,
  chosen: boolean,
): Promise<void> {
  const sql = asSql(q);
  const col = sql(e.kind === 'ebook' ? 'preferred_ebook_id' : 'preferred_audiobook_id');
  if (chosen)
    await sql`insert into user_books (user_id, book_id, ${col})
      values (${ctx.viewer.userId}::uuid, ${e.book_id}::uuid, ${e.id}::uuid)
      on conflict (user_id, book_id) do update set ${col} = excluded.${col}`;
  else
    await sql`update user_books ub set ${col} = null
      where ub.book_id = ${e.book_id}::uuid and ub.${col} = ${e.id}::uuid and ${ownChoice(ctx, 'ub')}`;
}

/** Change an edition, which takes having added it, or choose it, which takes only seeing it. */
export async function patchEdition(
  ctx: PersonCtx,
  editionId: string,
  { preferred, ...details }: PatchEditionRequest,
): Promise<Edition> {
  const e = await seeEdition(ctx, editionId);
  const changes = Object.values(details).some((v) => v !== undefined);
  if (changes) await updateEdition(ctx, editionId, details);
  if (preferred !== undefined) {
    // (With its book held first, as whoever removes or moves the edition has it.)
    const bookId = await ctx.sql.begin(async (tx) => {
      const now = { ...ctx, sql: asSql(tx) };
      const { id } = await holdBookOf(tx, async () => (await seeEdition(now, editionId)).book_id);
      await chooseEdition(now, tx, { ...e, book_id: id }, preferred);
      return id;
    });
    if (!changes)
      void publish(
        ctx.sql,
        { type: 'library', data: { reason: 'edition_changed', bookId } },
        onlyMe(ctx),
      );
  }
  return getEdition(ctx, editionId);
}

export async function updateEdition(
  ctx: Ctx,
  editionId: string,
  req: Omit<PatchEditionRequest, 'preferred'>,
): Promise<void> {
  const e = await changeEdition(ctx, editionId);
  const { sql } = ctx;
  await sql.begin(async (tx) => {
    const q = tx as unknown as postgres.Sql;
    if (req.extent !== undefined) {
      // (With its book held, so that nothing else that others count on goes meanwhile.)
      const now = { ...ctx, sql: q };
      await lockBookOf(q, async () => (await changeEdition(now, editionId)).book_id);
      if (await takesFromOthers(now, editionId, { extent: req.extent }))
        throw conflict(
          'This is the only file that others can open. Stop sharing the book first, or share another file.',
          'last_shared',
        );
    }
    if (req.title !== undefined)
      await q`update editions set title = ${req.title} where id = ${editionId}::uuid`;
    if (req.narrators !== undefined)
      await q`update editions set narrators = ${req.narrators} where id = ${editionId}::uuid`;
    if (req.extent !== undefined)
      await q`update editions set extent = ${req.extent} where id = ${editionId}::uuid`;
  });
  await writeBookJson(ctx, e.book_id).catch(() => {});
  void publish(
    sql,
    { type: 'library', data: { reason: 'edition_changed', bookId: e.book_id } },
    audienceOfEdition(ctx, editionId),
  );
}

/**
 * Whether the book would be left with nothing of its own without this edition. What others added to it
 * doesn't count: they can take that away again.
 */
export async function isOnlyEdition(ctx: Ctx, editionId: string): Promise<boolean> {
  const [only] = await ctx.sql`
    select 1 from editions e where e.id = ${editionId}::uuid and ${followsBook(ctx, 'e')} and not exists (
      select 1 from editions o where o.book_id = e.book_id and o.id <> e.id and ${followsBook(ctx, 'o')})`;
  return !!only;
}

/**
 * A file that others see only now brings the cover it held back: when its book has none, and there's one in the file.
 * (A cover image beside it in a source folder comes with the next scan.) Nothing fails over this.
 */
export async function coverFromShown(ctx: PersonCtx, editionId: string): Promise<void> {
  try {
    const [e] = await ctx.sql<
      {
        book_id: string;
        kind: 'ebook' | 'audiobook';
        format: UnitFormat;
        file: string | null;
      }[]
    >`
      select e.book_id, e.kind, e.format,
        (select f.id from files f where f.edition_id = e.id and f.replaced_at is null
          order by f.track_index, f.name limit 1) as file
      from editions e join books b on b.id = e.book_id
      where e.id = ${editionId}::uuid and (b.cover_path is null or (b.cover_from = 'pdf_page' and e.format <> 'pdf'))
        and ${fillsBook(ctx, 'e')}`;
    if (!e?.file) return;
    const added = await withStoredFile(ctx, e.file, async (file) => {
      if (e.format === 'pdf') {
        const pdfPage = await readPdfCover(file);
        return (
          !!pdfPage && coverFromEdition(ctx, e.book_id, editionId, { ext: 'jpg', pdfPage }, e.kind)
        );
      }
      const { cover } = await parseUnit({
        kind: e.kind,
        format: e.format,
        path: file,
        dir: path.dirname(file),
        files: [{ path: file, size: 0, mtimeMs: 0 }],
      });
      return !!cover && coverFromEdition(ctx, e.book_id, editionId, cover, e.kind);
    });
    if (!added) return;
    await writeBookJson(ctx, e.book_id);
    void publish(
      ctx.sql,
      { type: 'library', data: { reason: 'edition_changed', bookId: e.book_id } },
      audienceOfEdition(ctx, editionId),
    );
  } catch (e) {
    log.warn('could not add the cover of a file that is shown now', {
      editionId,
      error: String(e),
    });
  }
}

/**
 * A shared book keeps something of its own that others can open. (Stopping sharing is the person's to choose, and
 * never done for them.)
 */
export async function assertStaysOpenToOthers(ctx: Ctx, editionId: string): Promise<void> {
  if (await takesFromOthers(ctx, editionId, 'gone'))
    throw conflict(
      'This is the only file that others can open. Stop sharing the book first, or share another file.',
      'last_shared',
    );
}

/** Take an edition out of its book, with its files and what was made for it. Returns the book. */
export async function dropEdition(
  ctx: PersonCtx,
  editionId: string,
  {
    bookOf = async (now) => (await changeEdition(now, editionId)).book_id,
    first,
    check,
    last,
  }: {
    /** The book it's in; fails when the viewer may not remove it */
    bookOf?: (now: PersonCtx) => Promise<string>;
    /** Before anything is held */
    first?: (now: PersonCtx) => Promise<void>;
    /** Once nothing else can change the book, and before anything goes. Fails when it may not. */
    check?: (now: PersonCtx, bookId: string) => Promise<void>;
    /** When it's gone, and before that is saved */
    last?: (now: PersonCtx, bookId: string, moves: FileMoves) => Promise<void>;
  } = {},
): Promise<string> {
  const bookId = await movingFiles(ctx, async (q, moves) => {
    const now = { ...ctx, sql: q };
    await first?.(now);
    const book = await lockBookOf(q, () => bookOf(now));
    await check?.(now, book.id);
    await eraseEdition(now, moves, editionId, book.folder);
    await last?.(now, book.id, moves);
    return book.id;
  });
  // The book's cover stays, also when it's from this edition.
  await writeBookJson(ctx, bookId).catch((err) =>
    log.warn('book.json write failed', { error: errorKind(err) }),
  );
  return bookId;
}

/**
 * Delete one edition with its files and what was made for it, as part of `movingFiles`, on whose connection `now`
 * asks. The caller holds the book it's in, whose folder this is, and saves that when it's done.
 */
export async function eraseEdition(
  now: PersonCtx,
  moves: FileMoves,
  editionId: string,
  folder: string,
): Promise<void> {
  const { sql: q, config } = now;
  await moveHighlights(now, editionId);
  const files = await q<{ rel_path: string }[]>`
    select rel_path from files where edition_id = ${editionId}::uuid and object_key is null for update`;
  for (const f of files) moves.drop(absInLibrary(config.libraryDir, path.join(folder, f.rel_path)));
  // Keep the source-file records so the next scan doesn't import this edition again.
  await q`update source_files set status = 'removed', edition_id = null, removed_for = ${now.viewer.userId}::uuid
    where edition_id = ${editionId}::uuid`;
  for (const f of await forgetEdition(now, q, editionId)) moves.drop(f);
  const [gone] = await q<{ was: StoredWasBook | null }[]>`
    delete from editions where id = ${editionId}::uuid returning was_book as was`;
  // The cover it had as a book of its own. (It stays when another file of that book is here still.)
  const cover = gone?.was?.cover;
  for (const rel of cover ? new Set([cover.lg, cover.sm]) : [])
    moves.drop(absInLibrary(config.libraryDir, path.join(folder, rel)));
}

/** What removing this edition does, for whoever removes it. All it names is held by now. */
async function effectsOfRemoving(
  now: PersonCtx,
  editionId: string,
  bookId: string,
  audience: Audience,
): Promise<DeleteEditionEffects> {
  const book = await bookDetail(now, bookId);
  const e = await getEdition(now, editionId);
  const items = await itemsWithEdition(now, editionId);
  const pairs = items.filter((d) => d.kind === 'read_along').flatMap((d) => d.sources);
  const bookmarks = await countMarks(now, 'bookmark', editionId);
  const highlights = await countMarks(now, 'highlight', editionId);
  const next = highlights ? await nextHomeOf(now, editionId) : undefined;
  const to = book.editions.find((x) => x.id === next);
  const seenBy = within(audience, onlyMe(now))
    ? 'you'
    : e.hiddenByOwner && book.sharedBy
      ? 'sharer'
      : 'everyone';
  // Always in the same order, so that the same facts have the same mark.
  const inOrder = <T extends { id: string }>(some: T[]) =>
    some.sort((a, b) => (a.id < b.id ? -1 : 1));
  return {
    operation: 'deleteEdition',
    book: namedBook(book),
    edition: {
      id: e.id,
      title: e.title,
      kind: e.kind,
      label: editionName({ ...e, extent: 'full' }),
      sizeBytes: e.sizeBytes,
      imported: e.provenance?.madeBy === 'import',
    },
    seenBy,
    ...(seenBy === 'sharer' ? { sharer: book.sharedBy!.name } : {}),
    lost: {
      place: !!e.progress,
      transcript: items.some((d) => d.kind === 'transcript'),
      readAlongWith: inOrder(
        book.editions
          .filter((x) => x.id !== e.id && pairs.includes(x.id))
          .map(({ id, title }) => ({ id, title })),
      ),
      notes: inOrder(
        items
          .filter((d) => !['read_along', 'transcript'].includes(d.kind))
          .map(({ id, title, kind, shared }) => ({
            id,
            title,
            kind,
            ...(shared && (book.shared || book.sharedBy) ? { shared: true } : {}),
          })),
      ),
      ...(highlights && !to ? { highlights } : {}),
      ...(bookmarks ? { bookmarks } : {}),
    },
    ...(to
      ? {
          highlightsMove: {
            count: highlights,
            to: { id: to.id, title: to.title, label: editionName({ ...to, extent: 'full' }) },
          },
        }
      : {}),
    undo: { how: 'none' },
  };
}

/**
 * Remove one edition (#44): its files in the library, places, read-along and transcripts made for
 * it. The book's only edition can't be removed (move the book to the trash instead). Imported
 * files in the sources stay untouched and aren't imported again. An agent's person has to agree to it first.
 */
export async function removeEdition(
  ctx: PersonCtx,
  editionId: string,
  how: How = {},
  /** Whether what it's done for still holds, with what needs a look about the book held too */
  still?: (now: PersonCtx) => Promise<void>,
): Promise<{ bookId: string; effects: DeleteEditionEffects }> {
  let audience: Audience = { people: [] };
  let readers: Audience = { people: [] };
  let effects!: DeleteEditionEffects;
  const bookId = await dropEdition(ctx, editionId, {
    first: (now) => begins(now, how),
    check: async (now, book) => {
      const { sql } = now;
      await holdAsker(now);
      await lockLooks(sql, [book]);
      await still?.(now);
      // What the question names stays as it is until this is over: nothing is renamed, and no place is saved in it.
      await sql`select 1 from editions where book_id = ${book}::uuid order by id for update`;
      await sql`select 1 from derived_items where book_id = ${book}::uuid order by id for update`;
      if (await isOnlyEdition(now, editionId))
        throw conflict(
          'This book has no other ebook or audiobook. Move the book to trash instead.',
          'last_edition',
        );
      await assertStaysOpenToOthers(now, editionId);
      await assertNoActiveJob(now, book);
      audience = await audienceOfEdition(now, editionId);
      readers = either(await readersOfWhatGoes(now, editionId), await othersNaming(now, editionId));
      effects = await effectsOfRemoving(now, editionId, book, audience);
      mustBeAgreed(now, how, {
        effects,
        ask: true,
        input: { id: editionId },
        state: [...(await stateOfBooks(now, [book]))],
      });
    },
    last: (now, book) => noteDone(now, { tool: 'remove_edition', effects, bookId: book }),
  });
  void publish(ctx.sql, { type: 'library', data: { reason: 'edition_removed', bookId } }, audience);
  // Notes made for a file can have readers who never saw it, and others' notes that name it stay without the name.
  // (They hear of the notes, not of the file.)
  if (!within(readers, audience))
    void publish(
      ctx.sql,
      { type: 'library', data: { reason: 'derived_changed', bookId } },
      readers,
    );
  log.info('edition removed', { bookId, editionId });
  return { bookId, effects };
}
