/**
 * Long audiobooks as several files. Android's player (Media3) keeps a table entry for every AAC frame
 * of an MP4 in memory: about 200 MB for a 50-hour book, which is more than an app's heap allows, so
 * playback fails with "Source error". A narrated audiobook longer than MAX_PART_MS is stored as
 * parts cut at chapter boundaries instead; the edition's files become tracks laid out in whole-book
 * time (files.start_ms), which the apps already play as one book.
 */
import { createHash } from 'node:crypto';
import { createReadStream, existsSync } from 'node:fs';
import { copyFile, mkdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type postgres from 'postgres';
import type { SystemCtx } from '../services/context.js';
import { absInLibrary, writeBookJson } from '../services/library.js';
import { log } from '../lib/log.js';
import { runFfmpeg } from './audio.js';
import { audioInput, ffprobe } from './media-tools.js';

/** Longest part: about 40 MB of player memory, well inside an Android app's heap. */
export const MAX_PART_MS = 8 * 3600_000;

export interface TimedChapter {
  title: string;
  startMs: number;
  endMs: number;
}

export interface PartPlan {
  /** Index of the part's first and last chapter. */
  first: number;
  last: number;
  startMs: number;
  endMs: number;
}

/**
 * Group chapters into as few parts as keep each part under `maxMs`, with cuts at the chapter starts
 * closest to equal shares. A single chapter longer than `maxMs` becomes a part of its own.
 */
export function planParts(chapters: TimedChapter[], maxMs: number = MAX_PART_MS): PartPlan[] {
  const n = chapters.length;
  if (n === 0) return [];
  const start = chapters[0]!.startMs;
  const end = chapters[n - 1]!.endMs;
  const whole = (first: number, last: number): PartPlan => ({
    first,
    last,
    startMs: chapters[first]!.startMs,
    endMs: chapters[last]!.endMs,
  });
  if (end - start <= maxMs || n === 1) return [whole(0, n - 1)];
  for (let parts = Math.ceil((end - start) / maxMs); parts <= n; parts++) {
    const cuts: number[] = [];
    for (let k = 1; k < parts; k++) {
      const target = start + ((end - start) * k) / parts;
      const from = (cuts.at(-1) ?? 0) + 1;
      let best = -1;
      for (let i = from; i < n; i++)
        if (
          best < 0 ||
          Math.abs(chapters[i]!.startMs - target) < Math.abs(chapters[best]!.startMs - target)
        )
          best = i;
      if (best < 0) break;
      cuts.push(best);
    }
    if (cuts.length !== parts - 1) continue;
    const plan = [0, ...cuts].map((first, k) => whole(first, (cuts[k] ?? n) - 1));
    if (plan.every((p) => p.endMs - p.startMs <= maxMs || p.first === p.last)) return plan;
  }
  return chapters.map((_, i) => whole(i, i));
}

const metaEscape = (s: string) => s.replace(/[\\=;#\n]/g, (c) => (c === '\n' ? ' ' : `\\${c}`));

export interface PartFile {
  file: string;
  /** Where the part starts in the whole book (the first chapter's start). */
  startMs: number;
  durationMs: number;
}

/**
 * Cut an M4B into parts with stream copy (no re-encoding): each part keeps the tags and cover, and
 * gets its own chapter markers. Cuts land on AAC frame boundaries, within 23 ms of the chapter start.
 */
export async function splitM4b(opts: {
  file: string;
  chapters: TimedChapter[];
  plan: PartPlan[];
  outDir: string;
  baseName: string;
}): Promise<PartFile[]> {
  await mkdir(opts.outDir, { recursive: true });
  const { cover } = await ffprobe(opts.file);
  const out: PartFile[] = [];
  for (const [k, part] of opts.plan.entries()) {
    const meta = path.join(opts.outDir, `part-${k + 1}.txt`);
    let m = ';FFMETADATA1\n';
    for (let i = part.first; i <= part.last; i++) {
      const c = opts.chapters[i]!;
      m += `[CHAPTER]\nTIMEBASE=1/1000\nSTART=${c.startMs - part.startMs}\nEND=${c.endMs - part.startMs}\ntitle=${metaEscape(c.title)}\n`;
    }
    await writeFile(meta, m);
    const file = path.join(
      opts.outDir,
      `${opts.baseName} - Part ${k + 1} of ${opts.plan.length}.m4b`,
    );
    const last = k === opts.plan.length - 1;
    const args = ['-v', 'error', '-y', '-ss', String(part.startMs / 1000)];
    if (!last) args.push('-t', String((part.endMs - part.startMs) / 1000));
    args.push(
      ...audioInput(opts.file),
      '-i',
      opts.file,
      '-i',
      meta,
      '-map',
      '0:a',
      '-map_metadata',
      '0',
      '-map_chapters',
      '1',
    );
    if (cover !== undefined) args.push('-map', `0:${cover}`, '-disposition:v:0', 'attached_pic');
    args.push('-metadata', `track=${k + 1}/${opts.plan.length}`);
    args.push('-c', 'copy', '-movflags', '+faststart', '-f', 'mp4', file);
    await runFfmpeg(args, { timeoutMs: 3600_000 });
    await rm(meta, { force: true });
    out.push({ file, startMs: part.startMs, durationMs: (await ffprobe(file)).durationMs });
  }
  return out;
}

export function sha256File(file: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const h = createHash('sha256');
    createReadStream(file)
      .on('data', (d) => h.update(d))
      .on('error', reject)
      .on('end', () => resolve(h.digest('hex')));
  });
}

/** An edition's content hash: the file's own hash, or a hash of its files' hashes. */
export const contentHashOf = (shas: string[]) =>
  shas.length === 1 ? shas[0]! : createHash('sha256').update(shas.join('\n')).digest('hex');

/** Move a file into a folder under `name`, adding " 2", " 3"… before the extension if it's taken. */
export async function moveInto(src: string, folderAbs: string, name: string): Promise<string> {
  await mkdir(folderAbs, { recursive: true });
  const ext = path.extname(name);
  const stem = name.slice(0, name.length - ext.length);
  let dest = path.join(folderAbs, name);
  for (let i = 2; existsSync(dest); i++) dest = path.join(folderAbs, `${stem} ${i}${ext}`);
  try {
    await rename(src, dest);
  } catch {
    await copyFile(src, dest);
    await rm(src, { force: true });
  }
  return dest;
}

/**
 * Split audiobooks Carrel narrated itself (AI-made, and not by an agent) before parts existed: those
 * stored as one file longer than `maxMs`. Imported audiobooks are never touched. Safe to run again: a split edition has several
 * files and is skipped.
 */
export async function splitLongNarrations(
  ctx: SystemCtx,
  maxMs: number = MAX_PART_MS,
): Promise<number> {
  const { sql } = ctx;
  const rows = await sql<
    {
      id: string;
      book_id: string;
      folder: string;
      chapters: TimedChapter[] | null;
      file_id: string;
      rel_path: string;
      name: string;
    }[]
  >`
    select e.id, e.book_id, b.folder, e.chapters, f.id as file_id, f.rel_path, f.name
    from editions e join books b on b.id = e.book_id join files f on f.edition_id = e.id
    where e.kind = 'audiobook' and e.provenance->>'madeBy' = 'librarian' and e.provenance ? 'model'
      and not e.provenance ? 'agent' and f.object_key is null and e.duration_ms > ${maxMs}
      and (select count(*) from files f2 where f2.edition_id = e.id) = 1`;
  let done = 0;
  for (const r of rows) {
    const plan = planParts(r.chapters ?? [], maxMs);
    if (plan.length < 2) continue;
    const folderAbs = absInLibrary(ctx.config.libraryDir, r.folder);
    const src = path.join(folderAbs, r.rel_path);
    const tmp = path.join(ctx.config.workDir, 'split', r.id);
    const moved: string[] = [];
    try {
      if (!existsSync(src)) throw new Error('The audiobook file is missing.');
      log.info('splitting a long audiobook into parts', { editionId: r.id, parts: plan.length });
      const parts = await splitM4b({
        file: src,
        chapters: r.chapters!,
        plan,
        outDir: tmp,
        baseName: path.basename(r.name, path.extname(r.name)),
      });
      for (const p of parts) moved.push(await moveInto(p.file, folderAbs, path.basename(p.file)));
      const sizes = await Promise.all(moved.map(async (f) => (await stat(f)).size));
      const shas: string[] = [];
      for (const f of moved) shas.push(await sha256File(f));
      await sql.begin(async (tx) => {
        const q = tx as unknown as postgres.Sql;
        const [now] = await q`
          select 1 from books where id = ${r.book_id}::uuid and folder = ${r.folder} for key share`;
        const [gone] = now
          ? await q`delete from files using editions e where files.id = ${r.file_id}::uuid and files.object_key is null
              and e.id = files.edition_id and e.book_id = ${r.book_id}::uuid returning files.id`
          : [];
        if (!gone) throw new Error('The audiobook was moved or removed.');
        for (const [k, p] of parts.entries())
          await q`
            insert into files (edition_id, name, rel_path, size_bytes, mime, sha256, track_index, duration_ms, start_ms, title)
            values (${r.id}::uuid, ${path.basename(moved[k]!)}, ${path.relative(folderAbs, moved[k]!)}, ${sizes[k]!},
              'audio/mp4', ${shas[k]!}, ${k}, ${p.durationMs}, ${p.startMs},
              ${`Part ${k + 1} of ${parts.length}`})`;
        await q`
          update editions set size_bytes = ${sizes.reduce((a, b) => a + b, 0)}, content_hash = ${contentHashOf(shas)}
          where id = ${r.id}::uuid`;
      });
      await rm(src, { force: true });
      await writeBookJson(ctx, r.book_id).catch(() => {});
      done++;
    } catch (e) {
      for (const f of moved) await rm(f, { force: true });
      log.warn('could not split a long audiobook', { editionId: r.id, error: String(e) });
    } finally {
      await rm(tmp, { recursive: true, force: true });
    }
  }
  return done;
}
