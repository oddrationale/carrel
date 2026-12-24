/**
 * Import pipeline: hash -> skip/duplicate -> parse -> link -> copy into the library -> DB rows -> text segments.
 */
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { constants as fsc } from 'node:fs';
import { copyFile, mkdir, readFile, rm, rmdir, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type postgres from 'postgres';
import type { AppCtx, PersonCtx, SystemCtx } from '../services/context.js';
import {
  audienceOfEdition,
  fillsBook,
  followsBook,
  hiddenAtFirst,
  ownBook,
  ownNeedsLook,
} from '../services/access.js';
import { absInLibrary, bookFolderFor, lockBooks, writeBookJson } from '../services/library.js';
import { setBookAuthors } from '../services/catalog.js';
import { ensureDeck } from '../services/study.js';
import { publish } from '../lib/events.js';
import { log } from '../lib/log.js';
import { inQuotes } from '../lib/names.js';
import {
  authorSurname,
  bookKey,
  clip,
  coverColors,
  decideLink,
  cleanTitle,
  LONGEST,
  normalizeTitle,
  safeSegment,
  sortTitle,
  splitPeople,
  type LinkCandidate,
  type LinkDecision,
} from '../lib/normalize.js';
import type { StoredProvenance } from '../db/schema.js';
import { parseOpfMetadata, publicationYear, type BookMeta, type EpubSegment } from './epub.js';
import { parseFile, TooBigError } from './parse.js';
import type { PdfMeta } from './pdf.js';
import {
  extractCover,
  ffprobe,
  imageAspect,
  jpegAspect,
  resizeImage,
  resizeImagePair,
  type ProbeResult,
} from './media-tools.js';
import { SMALLEST_COVER } from '../services/smallest-cover.js';
import {
  chapterTitleFrom,
  isGenericFolderName,
  narratorFromTags,
  titleFromName,
  type Unit,
} from './scan.js';

export interface SourceInfo {
  id: string;
  label: string;
}

export type ImportOutcome = 'imported' | 'skipped' | 'duplicate' | 'unreadable';

/** What adding a unit did. */
export interface AddedUnit {
  bookId: string;
  editionId: string;
  /** false = it joined a book that was already in the library */
  newBook: boolean;
  /** The book already had an edition in this format, so this may be a second copy */
  secondCopy: boolean;
  /** The file had no title, so its name was used */
  noTitle?: boolean;
  /** Another book this might be the same as */
  maybeSameAs?: string;
}
export type ImportResult =
  | { outcome: 'imported'; added: AddedUnit }
  | { outcome: Exclude<ImportOutcome, 'imported'> };

export const MIME: Record<string, string> = {
  '.epub': 'application/epub+zip',
  '.pdf': 'application/pdf',
  '.mp3': 'audio/mpeg',
  '.m4b': 'audio/mp4',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.ogg': 'audio/ogg',
  '.opus': 'audio/ogg',
  '.flac': 'audio/flac',
  '.kfx': 'application/octet-stream',
  '.azw': 'application/vnd.amazon.ebook',
  '.azw3': 'application/vnd.amazon.ebook',
  '.mobi': 'application/x-mobipocket-ebook',
};

const FORMAT_LABEL: Record<string, string> = {
  epub: 'EPUB',
  pdf: 'PDF',
  m4b: 'M4B',
  mp3: 'MP3',
  m4a: 'M4A',
  kfx: 'KFX',
  other: 'File',
};

export function sha256File(file: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const h = createHash('sha256');
    createReadStream(file)
      .on('data', (d) => h.update(d))
      .on('error', reject)
      .on('end', () => resolve(h.digest('hex')));
  });
}

export interface Parsed {
  titles: string[];
  titleMissing: boolean;
  authors: string[];
  narrators: string[];
  meta: Partial<BookMeta>;
  editionTitle: string;
  durationMs?: number;
  pageCount?: number;
  toc: { label: string; href: string; level: number }[];
  spine: { href: string; chars: number; label: string }[];
  segments: EpubSegment[];
  chapters: { index: number; title: string; startMs: number; endMs: number }[];
  tracks: { durationMs: number; startMs: number; title: string }[];
  cover?: {
    data?: Uint8Array;
    file?: string;
    embeddedFrom?: { file: string; stream: number };
    ext: string;
  };
}

/** Audible's own tags, which list people with commas and never write "Last, First". */
const fromAudible = (t: Record<string, string | undefined>, unit?: Pick<Unit, 'asin'>) =>
  !!(t.audible_asin || t.audible_acr || unit?.asin);

/** The title and people an audio file's tags give. */
export function detailsFromTags(
  t: Record<string, string | undefined>,
  opts: { audible?: boolean } = {},
): { title?: string; authors: string[]; narrators: string[] } {
  const listed = opts.audible || fromAudible(t);
  // Some store files have a promotional link where the album should be.
  const title = [t.album, t.title].find((x) => x?.trim() && !/https?:\/\//i.test(x));
  let authors = splitPeople(t.album_artist ?? t.artist ?? t.author ?? t.composer, { listed });
  if (!authors.length && t.artist) authors = splitPeople(t.artist, { listed });
  return {
    ...(title ? { title } : {}),
    authors,
    narrators: splitPeople(narratorFromTags(t, listed), { listed }),
  };
}

const folderCoverOf = (unit: Unit): Parsed['cover'] =>
  unit.folderCover
    ? {
        file: unit.folderCover,
        ext: path.extname(unit.folderCover).slice(1).toLowerCase(),
      }
    : undefined;

/**
 * A cover image that turned up beside a book of the viewer's that was imported without one. The folder's picture is of
 * all its files, so every one of them has to be in one and the same edition, which may fill its book.
 */
async function addMissingCover(ctx: PersonCtx, unit: Unit): Promise<void> {
  const cover = folderCoverOf(unit);
  if (!cover) return;
  const paths = unit.files.map((f) => f.path);
  const [b] = await ctx.sql<{ id: string; edition_id: string }[]>`
    select b.id, e.id as edition_id from source_files s join editions e on e.id = s.edition_id
    join books b on b.id = e.book_id
    where s.path = any(${paths}) and s.status = 'imported' and b.cover_path is null and b.deleted_at is null
      and ${ownBook(ctx, 'b')} and ${fillsBook(ctx, 'e')}
    group by b.id, e.id having count(*) = ${paths.length}`;
  if (!b) return;
  try {
    if (await coverFromEdition(ctx, b.id, b.edition_id, cover, unit.kind))
      await writeBookJson(ctx, b.id);
  } catch (e) {
    log.warn('could not add a cover', { bookId: b.id, error: String(e) });
  }
}

/** Most authors, narrators and other lists of names have a few. */
const MOST_NAMES = 100;

/**
 * What a file said, in what the library can hold: Postgres takes no NUL characters, and nothing about a book
 * is longer than LONGEST. The text itself is kept whole.
 */
export function withinLimits(p: Parsed): Parsed {
  const line = (s: string, max: number) => clip(s.replaceAll('\0', ''), max);
  const names = (list: string[]) =>
    list
      .slice(0, MOST_NAMES)
      .map((s) => line(s, LONGEST.name).trim())
      .filter(Boolean);
  const { meta } = p;
  return {
    ...p,
    titles: p.titles.map((s) => line(s, LONGEST.title)),
    editionTitle: line(p.editionTitle, LONGEST.title),
    authors: names(p.authors),
    narrators: names(p.narrators),
    meta: {
      ...meta,
      ...(meta.title ? { title: line(meta.title, LONGEST.title) } : {}),
      ...(meta.description ? { description: line(meta.description, LONGEST.description) } : {}),
      ...(meta.language ? { language: line(meta.language, LONGEST.other) } : {}),
      ...(meta.series
        ? { series: { ...meta.series, name: line(meta.series.name, LONGEST.other) } }
        : {}),
      ...(meta.tags ? { tags: names(meta.tags) } : {}),
      ...(meta.identifiers
        ? {
            identifiers: Object.fromEntries(
              Object.entries(meta.identifiers)
                .slice(0, MOST_NAMES)
                .map(([k, v]) => [line(k, LONGEST.other), line(v, LONGEST.other)]),
            ),
          }
        : {}),
    },
    toc: p.toc.map((t) => ({
      ...t,
      label: line(t.label, LONGEST.other),
      href: t.href.replaceAll('\0', ''),
    })),
    spine: p.spine.map((t) => ({
      ...t,
      label: line(t.label, LONGEST.other),
      href: t.href.replaceAll('\0', ''),
    })),
    segments: p.segments.map((t) => ({
      ...t,
      chapterLabel: line(t.chapterLabel, LONGEST.other),
      spineHref: t.spineHref.replaceAll('\0', ''),
      text: t.text.replaceAll('\0', ''),
    })),
    chapters: p.chapters.map((t) => ({ ...t, title: line(t.title, LONGEST.other) })),
    tracks: p.tracks.map((t) => ({ ...t, title: line(t.title, LONGEST.other) })),
  };
}

/** Calibre's metadata.opf is a few KB. */
const MAX_OPF = 5 * 1024 * 1024;

export async function parseUnit(unit: Unit): Promise<Parsed> {
  const firstFile = unit.files[0]!.path;
  const base: Parsed = {
    titles: [],
    titleMissing: false,
    authors: [],
    narrators: [],
    meta: {},
    editionTitle: '',
    toc: [],
    spine: [],
    segments: [],
    chapters: [],
    tracks: [],
  };

  if (unit.kind === 'ebook') {
    if (unit.format === 'epub') {
      const r = await parseFile('epub', firstFile);
      base.meta = r.meta;
      // Project Gutenberg's dc:date is the ebook's release date, not when the book was written.
      if (r.meta.identifiers.gutenberg || /gutenberg/i.test(JSON.stringify(r.meta.identifiers)))
        delete base.meta.year;
      if (r.meta.title) base.titles.push(r.meta.title);
      // Some files put every author in one name.
      base.authors = r.meta.authors
        .slice(0, MOST_NAMES)
        .flatMap((a) => (a.includes(',') ? splitPeople(a) : [a]));
      base.narrators = r.meta.narrators;
      base.toc = r.toc;
      base.spine = r.spine;
      base.segments = r.segments;
      if (r.cover) base.cover = { data: r.cover.data, ext: r.cover.ext };
    } else if (unit.format === 'pdf') {
      // A PDF opens fine without its details, so one that takes too much to read is added without them.
      const p = await parseFile('pdf', firstFile).catch((e): PdfMeta => {
        if (!(e instanceof TooBigError)) throw e;
        log.warn('added a PDF without its details', { file: firstFile, error: String(e) });
        return {};
      });
      if (p.title) base.titles.push(p.title);
      if (p.author) base.authors = splitPeople(p.author);
      if (p.pageCount) base.pageCount = p.pageCount;
      if (p.year) base.meta.year = p.year;
    }
  } else {
    const probes: ProbeResult[] = [];
    for (const f of unit.files) probes.push(await ffprobe(f.path));
    // (A video alone, say, under an audiobook's name.)
    if (probes.some((p) => p.noAudio)) throw new Error('There is no audio in it');
    const t = probes[0]?.tags ?? {};
    const folderName = path.basename(unit.dir);
    const multi = unit.files.length > 1;
    if (multi && !isGenericFolderName(folderName))
      base.titles.push(titleFromName(folderName.replace(/\s*\[[A-Z0-9]{10}\]\s*/, ' ')));
    // The title of one of many tracks is a chapter's.
    const tagged = detailsFromTags(multi ? { ...t, title: undefined } : t, {
      audible: fromAudible(t, unit),
    });
    if (tagged.title) base.titles.push(tagged.title);
    base.authors = tagged.authors;
    base.narrators = tagged.narrators;
    const year = publicationYear(t.date ?? t.year);
    if (year) base.meta.year = year;
    if (t.description || t.comment) {
      const d = (t.description ?? t.comment)!;
      if (d.length > 40) base.meta.description = d;
    }
    let start = 0;
    unit.files.forEach((f, i) => {
      const p = probes[i]!;
      const title = chapterTitleFrom(p.tags.title, f.path, i);
      base.tracks.push({ durationMs: p.durationMs, startMs: start, title });
      start += p.durationMs;
    });
    base.durationMs = start;
    const single = probes[0];
    if (!multi && single && single.chapters.length > 1) {
      base.chapters = single.chapters.map((c, i) => ({
        index: i,
        title: c.title?.trim() || `Chapter ${i + 1}`,
        startMs: c.startMs,
        endMs: c.endMs,
      }));
    } else {
      base.chapters = base.tracks.map((tr, i) => ({
        index: i,
        title: tr.title,
        startMs: tr.startMs,
        endMs: tr.startMs + tr.durationMs,
      }));
    }
    if (unit.folderCover) base.cover = folderCoverOf(unit);
    else {
      const i = probes.findIndex((p) => p.cover !== undefined);
      if (i >= 0)
        base.cover = {
          embeddedFrom: { file: unit.files[i]!.path, stream: probes[i]!.cover! },
          ext: 'jpg',
        };
    }
  }

  if (unit.kind === 'ebook' && !base.cover) base.cover = folderCoverOf(unit);

  // Calibre metadata.opf beside the file wins over embedded metadata.
  if (unit.calibreOpf) {
    try {
      if ((await stat(unit.calibreOpf)).size > MAX_OPF) throw new Error('It is too big.');
      const { meta } = parseOpfMetadata(await readFile(unit.calibreOpf, 'utf8'));
      if (meta.title) base.titles.unshift(meta.title);
      if (meta.authors.length) base.authors = meta.authors;
      base.meta = {
        ...base.meta,
        ...Object.fromEntries(
          Object.entries(meta).filter(
            ([, v]) => v !== undefined && !(Array.isArray(v) && !v.length),
          ),
        ),
      };
    } catch (e) {
      log.warn('could not read metadata.opf', { file: unit.calibreOpf, error: String(e) });
    }
  }
  if (unit.asin) base.meta.identifiers = { ...base.meta.identifiers, asin: unit.asin };

  base.titles = base.titles
    .map((s) => cleanTitle(s.replaceAll('\0', '').replace(/\s+/g, ' ')))
    .filter(Boolean);
  if (!base.titles.length) {
    base.titleMissing = true;
    base.titles.push(
      titleFromName(unit.kind === 'audiobook' && unit.files.length > 1 ? unit.dir : firstFile),
    );
  }
  base.editionTitle = base.titles[0]!;
  return withinLimits(base);
}

/**
 * Books of the viewer's own that a file might belong to. A file never joins someone else's book, shared or not,
 * and what others added to the viewer's doesn't count: they may be keeping it to themselves.
 */
async function linkCandidates(ctx: PersonCtx, normTitle: string): Promise<LinkCandidate[]> {
  const { sql } = ctx;
  if (!normTitle) return [];
  const rows = await sql<
    {
      id: string;
      title: string;
      norm_title: string;
      norm_author: string;
      sim: number;
      formats: string[];
    }[]
  >`
    select id, title, norm_title, norm_author, similarity(norm_title, ${normTitle})::float8 as sim,
      array(select distinct e.format from editions e where e.book_id = books.id and ${followsBook(ctx, 'e')}) as formats
    from books
    where ${ownBook(ctx, 'books')} and deleted_at is null and (norm_title = ${normTitle} or norm_title % ${normTitle})
    order by sim desc, created_at limit 50`;
  return rows.map((r) => ({
    bookId: r.id,
    normTitle: r.norm_title,
    normAuthor: r.norm_author,
    similarity: r.sim,
    title: r.title,
    formats: r.formats,
  }));
}

export async function uniquePath(abs: string): Promise<string> {
  const exists = (p: string) =>
    stat(p).then(
      () => true,
      () => false,
    );
  if (!(await exists(abs))) return abs;
  const ext = path.extname(abs);
  const stem = abs.slice(0, abs.length - ext.length);
  for (let i = 2; i < 1000; i++) {
    const cand = `${stem} (${i})${ext}`;
    if (!(await exists(cand))) return cand;
  }
  return `${stem}-${randomUUID().slice(0, 8)}${ext}`;
}

/** Measure covers saved before Carrel kept their shape (apps draw covers uncropped). */
export async function measureCovers(ctx: SystemCtx): Promise<number> {
  const rows = await ctx.sql<{ id: string; folder: string; cover_path: string }[]>`
    select id, folder, cover_path from books where cover_path is not null and cover_aspect is null`;
  let n = 0;
  for (const b of rows) {
    const aspect = await imageAspect(
      absInLibrary(ctx.config.libraryDir, path.join(b.folder, b.cover_path)),
    );
    if (aspect === null) continue;
    await ctx.sql`update books set cover_aspect = ${aspect}
      where id = ${b.id}::uuid and cover_path = ${b.cover_path} and cover_aspect is null`;
    n++;
  }
  if (n) log.info('covers measured', { books: n });
  return n;
}

/**
 * Give a book the cover that came with one of its editions, in one step with the book held: the edition is still on
 * it and may fill it. Reading a file takes a while, and it can have been split off or hidden meanwhile. An ebook's
 * cover takes the place of an audiobook's when `replaces` says so. Whether the book has it now.
 */
export async function coverFromEdition(
  ctx: Pick<PersonCtx, 'sql' | 'config'>,
  bookId: string,
  editionId: string,
  cover: NonNullable<Parsed['cover']>,
  kind: 'ebook' | 'audiobook',
  replaces = false,
): Promise<boolean> {
  return (await ctx.sql.begin(async (q) => {
    const tx = q as unknown as postgres.Sql;
    await lockBooks(tx, bookId);
    const [b] = await tx<{ folder: string }[]>`
      select b.folder from books b join editions e on e.book_id = b.id
      where b.id = ${bookId}::uuid and e.id = ${editionId}::uuid and ${fillsBook({ sql: tx }, 'e')}
        and (b.cover_path is null or (${replaces && kind === 'ebook'} and b.cover_from = 'audiobook'))`;
    if (!b) return false;
    // (The files have the same names every time, so they're written only when the book will take them.)
    const names = await writeCovers(ctx, absInLibrary(ctx.config.libraryDir, b.folder), cover);
    if (!names) return false;
    await tx`update books set cover_path = ${names.lg}, cover_sm_path = ${names.sm}, cover_aspect = ${names.aspect},
      cover_from = ${kind}, updated_at = now() where id = ${bookId}::uuid`;
    return true;
  })) as boolean;
}

export async function writeCovers(
  app: AppCtx,
  bookFolderAbs: string,
  cover: NonNullable<Parsed['cover']>,
): Promise<{ lg: string; sm: string; aspect: number | null } | null> {
  await mkdir(bookFolderAbs, { recursive: true });
  const ext = ['jpg', 'jpeg', 'png', 'webp', 'gif'].includes(cover.ext)
    ? cover.ext === 'jpeg'
      ? 'jpg'
      : cover.ext
    : 'jpg';
  const orig = path.join(bookFolderAbs, `cover-original.${ext}`);
  if (cover.data) await writeFile(orig, cover.data);
  else if (cover.file) await copyFile(cover.file, orig);
  else if (cover.embeddedFrom) {
    if (!(await extractCover(cover.embeddedFrom.file, cover.embeddedFrom.stream, orig)))
      return null;
  } else return null;
  const lg = path.join(bookFolderAbs, 'cover.jpg');
  const sm = path.join(bookFolderAbs, 'cover-sm.jpg');
  await rm(path.join(bookFolderAbs, SMALLEST_COVER), { force: true });
  const both = await resizeImagePair(orig, { file: lg, width: 1200 }, { file: sm, width: 320 });
  // When the two can't be made together, the large one alone will do for both.
  if (!both) await rm(sm, { force: true });
  const okLg = both || (await resizeImage(orig, lg, 1200));
  await rm(orig, { force: true });
  // An image that can't be made smaller isn't one that every screen with this book should open.
  if (!okLg) return null;
  return {
    lg: 'cover.jpg',
    sm: both ? 'cover-sm.jpg' : 'cover.jpg',
    aspect: (await jpegAspect(lg)) ?? (await imageAspect(lg)),
  };
}

export async function insertSegments(sql: postgres.Sql, editionId: string, segs: EpubSegment[]) {
  const BATCH = 1000;
  for (let i = 0; i < segs.length; i += BATCH) {
    const rows = segs.slice(i, i + BATCH).map((s) => ({
      edition_id: editionId,
      spine_index: s.spineIndex,
      spine_href: s.spineHref,
      para: s.para,
      chapter_label: s.chapterLabel.slice(0, 500),
      text: s.text,
    }));
    await sql`insert into text_segments ${sql(rows, 'edition_id', 'spine_index', 'spine_href', 'para', 'chapter_label', 'text')}`;
  }
}

async function addNeedsLook(
  ctx: PersonCtx,
  n: {
    kind: 'duplicate' | 'uncertain_match' | 'unreadable' | 'missing_details';
    title: string;
    reason: string;
    sourceLabel: string;
    caption?: string;
    bookId?: string;
    candidateBookId?: string;
    editionId?: string;
    action?: 'merge' | 'find_details' | 'dismiss';
    sourcePath?: string;
  },
) {
  const { sql } = ctx;
  // Don't repeat an open item for the same file and kind.
  if (n.sourcePath) {
    const [dup] =
      await sql`select 1 from needs_look n where n.source_path = ${n.sourcePath} and n.kind = ${n.kind} and n.status = 'open'
        and ${ownNeedsLook(ctx, 'n')}`;
    if (dup) return;
  }
  await sql`
    insert into needs_look (user_id, book_id, candidate_book_id, edition_id, kind, title, reason, caption, source_label, source_path, action)
    values (${ctx.viewer.userId}::uuid, ${n.bookId ?? null}, ${n.candidateBookId ?? null}, ${n.editionId ?? null}, ${n.kind}, ${n.title}, ${n.reason},
      ${n.caption ?? null}, ${n.sourceLabel}, ${n.sourcePath ?? null}, ${n.action ?? null})`;
}

async function recordSourceFiles(
  sql: postgres.Sql,
  unit: Unit,
  sourceId: string,
  status: string,
  shas: (string | null)[],
  editionId: string | null,
) {
  for (let i = 0; i < unit.files.length; i++) {
    const f = unit.files[i]!;
    await sql`
      insert into source_files (path, source_id, size_bytes, mtime_ms, sha256, status, edition_id, updated_at)
      values (${f.path}, ${sourceId}::uuid, ${f.size}, ${f.mtimeMs}, ${shas[i] ?? null}, ${status}, ${editionId}, now())
      on conflict (path) do update set source_id = excluded.source_id, size_bytes = excluded.size_bytes, mtime_ms = excluded.mtime_ms,
        sha256 = excluded.sha256, status = excluded.status, edition_id = excluded.edition_id, updated_at = now()`;
  }
}

interface KnownFile {
  path: string;
  size_bytes: number;
  mtime_ms: number;
  sha256: string | null;
  status: string;
  /** The edition it was added to */
  edition_id: string | null;
  /** The book it was added to has no cover, and this file may give it one */
  lacks_cover: boolean;
}

/** What earlier scans noted of these files, as far as it counts for this person. */
async function knownFiles(sql: postgres.Sql, userId: string, paths: string[]) {
  const rows = await sql<KnownFile[]>`
    select f.path, f.size_bytes, f.mtime_ms, f.sha256, f.status, f.edition_id,
      exists (select 1 from editions e join books b on b.id = e.book_id
              where e.id = f.edition_id and b.cover_path is null and b.deleted_at is null
                and ${fillsBook({ sql }, 'e')}) as lacks_cover
    from source_files f where f.path = any(${paths})
      and (f.status <> 'removed'
        or coalesce(f.removed_for, (select id from users where role = 'owner')) = ${userId}::uuid)`;
  return new Map(rows.map((r) => [r.path, r]));
}

/** Every file of it was seen before, with the same size and time. */
const sameAsSeen = (unit: Unit, known: Map<string, KnownFile>) =>
  unit.files.every((f) => {
    const k = known.get(f.path);
    return k && Number(k.size_bytes) === f.size && Math.abs(Number(k.mtime_ms) - f.mtimeMs) < 1;
  });

/**
 * Those of a source's units that `importUnit` would only skip, found with one question for them all: seen
 * before and unchanged, no try left unfinished, and no cover to add.
 */
export async function nothingNewIn(
  sql: postgres.Sql,
  userId: string,
  units: Unit[],
): Promise<Set<Unit>> {
  if (!units.length) return new Set();
  const known = await knownFiles(
    sql,
    userId,
    units.flatMap((u) => u.files.map((f) => f.path)),
  );
  return new Set(
    units.filter(
      (u) =>
        sameAsSeen(u, known) &&
        !u.files.some((f) => known.get(f.path)!.status.startsWith('trying')) &&
        !(u.folderCover && known.get(u.files[0]!.path)!.lacks_cover),
    ),
  );
}

/** Import a file, or a folder of audio, from a source into the viewer's library: the source's person. */
export async function importUnit(
  ctx: PersonCtx,
  unit: Unit,
  source: SourceInfo,
): Promise<ImportResult> {
  const { sql } = ctx;
  const caption = `${FORMAT_LABEL[unit.format] ?? 'File'}, from ${source.label}`;
  const displayName = path.basename(unit.path);

  // 1. Quick skip: every file already seen with the same size and mtime.
  const knownMap = await knownFiles(
    sql,
    ctx.viewer.userId,
    unit.files.map((f) => f.path),
  );
  const known = [...knownMap.values()];
  const triedOnce = known.some((k) => k.status === 'trying');
  const triedTwice = known.some((k) => k.status === 'trying_again');
  const unchanged = sameAsSeen(unit, knownMap);
  if (unchanged && !triedOnce && !triedTwice) {
    await addMissingCover(ctx, unit);
    return { outcome: 'skipped' };
  }

  // 2. Hash.
  const shas: string[] = [];
  for (const f of unit.files) shas.push(await sha256File(f.path));
  const contentHash =
    shas.length === 1 ? shas[0]! : createHash('sha256').update(shas.join('\n')).digest('hex');

  // 3. Same content already among the viewer's own books? That someone else has it too is no reason to leave
  // it out, nor something to tell.
  // A copy of a book in the trash isn't imported again (restore it from the trash instead).
  const [existing] = await sql<
    { id: string; book_id: string; title: string; trashed: boolean; unclaimed: boolean }[]
  >`
    select e.id, e.book_id, b.title, b.deleted_at is not null as trashed,
      coalesce(e.provenance->>'madeBy', 'import') = 'import'
        and not exists (select 1 from source_files s where s.edition_id = e.id) as unclaimed
    from editions e join books b on b.id = e.book_id where e.content_hash = ${contentHash}
      and ${ownBook(ctx, 'b')} and ${followsBook(ctx, 'e')}
    order by (b.deleted_at is null) desc limit 1`;
  if (existing) {
    // Imported before, from a source that isn't one any more: this is where it came from, or is now.
    if (existing.unclaimed)
      await sql`update editions set source_id = ${source.id}::uuid where id = ${existing.id}::uuid`;
    const samePath =
      existing.unclaimed || unit.files.every((f, i) => knownMap.get(f.path)?.sha256 === shas[i]);
    if (!samePath && !existing.trashed) {
      await addNeedsLook(ctx, {
        kind: 'duplicate',
        title: existing.title,
        reason: `Two copies of this ${unit.kind === 'ebook' ? 'ebook' : 'audiobook'}`,
        sourceLabel: source.label,
        caption,
        bookId: existing.book_id,
        action: 'dismiss',
        sourcePath: unit.path,
      });
    }
    await recordSourceFiles(
      sql,
      unit,
      source.id,
      samePath ? 'imported' : 'duplicate',
      shas,
      samePath ? existing.id : null,
    );
    return { outcome: samePath ? 'skipped' : 'duplicate' };
  }

  const giveUp = async (reason: string): Promise<ImportResult> => {
    await addNeedsLook(ctx, {
      kind: 'unreadable',
      title: displayName,
      reason,
      sourceLabel: source.label,
      caption,
      action: 'dismiss',
      sourcePath: unit.path,
    });
    await recordSourceFiles(sql, unit, source.id, 'unreadable', shas, null);
    return { outcome: 'unreadable' };
  };

  // 4. Note the try before reading the file. When the worker dies on it, the next scan finds the note:
  // it tries once more, since something else may have stopped the worker, and then leaves the file alone.
  if (unchanged && triedTwice) {
    log.warn('left out a file that stopped the worker twice', { path: unit.path });
    return giveUp('Couldn’t open this file');
  }
  await recordSourceFiles(
    sql,
    unit,
    source.id,
    unchanged && triedOnce ? 'trying_again' : 'trying',
    shas,
    null,
  );

  // 5. Parse.
  try {
    let parsed: Parsed;
    try {
      parsed = await parseUnit(unit);
    } catch (e) {
      log.warn('could not read file', { path: unit.path, error: String(e) });
      return await giveUp(
        e instanceof TooBigError ? 'Too big for Carrel to open' : 'Couldn’t open this file',
      );
    }

    const added = await addUnit(ctx, {
      unit,
      parsed,
      shas,
      contentHash,
      sourceId: source.id,
      label: source.label,
      sourcePath: unit.path,
      name: displayName,
      provenance: { madeBy: 'import' },
    });
    await recordSourceFiles(sql, unit, source.id, 'imported', shas, added.editionId);
    return { outcome: 'imported', added };
  } catch (e) {
    // The worker is fine (a full disk, say), so this try doesn't count.
    await forgetTries(ctx, unit.files);
    throw e;
  }
}

/** Forget that these files were being tried (default: any), so the next scan starts again with them. */
export async function forgetTries(app: AppCtx, files?: { path: string }[]): Promise<void> {
  const { sql } = app;
  await sql`
    delete from source_files where status in ('trying', 'trying_again')
      ${files ? sql`and path = any(${files.map((f) => f.path)})` : sql``}`;
}

export interface NewUnit {
  unit: Unit;
  parsed: Parsed;
  shas: string[];
  contentHash: string;
  /** The source folder it was found in, if any */
  sourceId?: string;
  /** Where it came from, for Needs a look: a source's name, or who added it */
  label: string;
  sourcePath?: string;
  /** The file's own name, shown when it has no title */
  name: string;
  provenance: StoredProvenance;
  editionId?: string;
}

/**
 * Put a parsed file (or folder of audio) in the viewer's library: join the book it belongs to or make a new
 * one, copy the files, and list anything doubtful under Needs a look. The originals stay as they are.
 */
export async function addUnit(ctx: PersonCtx, n: NewUnit): Promise<AddedUnit> {
  const { sql, config } = ctx;
  const { unit, parsed, shas, contentHash } = n;
  const caption = `${FORMAT_LABEL[unit.format] ?? 'File'}, from ${n.label}`;
  const look = {
    sourceLabel: n.label,
    caption,
    ...(n.sourcePath ? { sourcePath: n.sourcePath } : {}),
  };

  // 6. Link.
  const firstAuthor = parsed.authors[0];
  let decision: LinkDecision = { type: 'new' };
  let primary: LinkDecision | undefined;
  for (const t of parsed.titles) {
    const key = bookKey(t, firstAuthor);
    // A file's own title often lacks the subtitle ("Volume 2") that its catalog entry has.
    const best = normalizeTitle(parsed.titles[0]!) === key.normTitle ? parsed.titles[0]! : t;
    const d = decideLink(key, await linkCandidates(ctx, key.normTitle), {
      title: best,
      format: unit.format,
    });
    if (d.type === 'same') {
      decision = d;
      break;
    }
    primary ??= d;
  }
  if (decision.type !== 'same' && primary) decision = primary;
  if (parsed.titleMissing && decision.type === 'uncertain') decision = { type: 'new' };

  const title = parsed.titles[0]!;
  let bookId: string;
  let folderRel: string;
  let isNewBook = false;
  if (decision.type === 'same') {
    bookId = decision.bookId;
    const [b] = await sql<
      { folder: string }[]
    >`select folder from books where id = ${bookId}::uuid`;
    folderRel = b!.folder;
  } else {
    bookId = randomUUID();
    folderRel = bookFolderFor(firstAuthor, title, bookId);
    isNewBook = true;
  }
  const folderAbs = absInLibrary(config.libraryDir, folderRel);

  // 7. Copy files into the library (originals untouched).
  await mkdir(folderAbs, { recursive: true });
  const copied: {
    abs: string;
    rel: string;
    src: (typeof unit.files)[number];
    sha: string;
    index: number;
  }[] = [];
  const undo = async () => {
    for (const c of copied) await rm(c.abs, { force: true }).catch(() => {});
    // (Only when it's empty.)
    if (isNewBook) await rmdir(folderAbs).catch(() => {});
  };
  try {
    if (unit.files.length === 1) {
      const src = unit.files[0]!;
      const ext = path.extname(src.path).toLowerCase();
      const dest = await uniquePath(path.join(folderAbs, `${safeSegment(title, 80)}${ext}`));
      await copyFile(src.path, dest, fsc.COPYFILE_FICLONE | fsc.COPYFILE_EXCL);
      copied.push({ abs: dest, rel: path.relative(folderAbs, dest), src, sha: shas[0]!, index: 0 });
    } else {
      let dirAbs = path.join(folderAbs, 'audio');
      for (
        let i = 2;
        await stat(dirAbs).then(
          () => true,
          () => false,
        );
        i++
      )
        dirAbs = path.join(folderAbs, `audio-${i}`);
      await mkdir(dirAbs);
      for (let i = 0; i < unit.files.length; i++) {
        const src = unit.files[i]!;
        const dest = path.join(dirAbs, path.basename(src.path));
        await copyFile(src.path, dest, fsc.COPYFILE_FICLONE | fsc.COPYFILE_EXCL);
        copied.push({
          abs: dest,
          rel: path.relative(folderAbs, dest),
          src,
          sha: shas[i]!,
          index: i,
        });
      }
    }
  } catch (e) {
    await undo();
    throw e;
  }

  // 8. Database rows.
  const editionId = n.editionId ?? randomUUID();
  const sizeBytes = unit.files.reduce((n, f) => n + f.size, 0);
  const meta = parsed.meta;
  const colors = coverColors(title);
  try {
    await sql.begin(async (tx) => {
      const q = tx as unknown as postgres.Sql;
      if (isNewBook) {
        await q`
          insert into books (id, owner_id, title, sort_title, norm_title, norm_author, year, description, series_name, series_index, language,
            identifiers, tags, folder, cover_color, cover_ink)
          values (${bookId}::uuid, ${ctx.viewer.userId}::uuid, ${title}, ${sortTitle(title)}, ${normalizeTitle(title)}, ${authorSurname(firstAuthor)},
            ${meta.year ?? null}, ${meta.description ?? null}, ${meta.series?.name ?? null}, ${meta.series?.index ?? null},
            ${meta.language ?? null}, ${q.json((meta.identifiers ?? {}) as never)}, ${meta.tags ?? []}, ${folderRel},
            ${colors.color}, ${colors.ink})`;
        await setBookAuthors(tx, bookId, parsed.authors);
      } else {
        // (The files were copied to where it was a moment ago. The next scan tries again.)
        const [now] = await q`
          select 1 from books where id = ${bookId}::uuid and folder = ${folderRel} and deleted_at is null for key share`;
        if (!now) throw new Error('The book this file belongs to was moved or removed.');
      }
      await q`
        insert into editions (id, book_id, kind, format, title, narrators, duration_ms, size_bytes, page_count, toc, chapters, spine,
          source_id, content_hash, provenance, hidden_at)
        values (${editionId}::uuid, ${bookId}::uuid, ${unit.kind}, ${unit.format}, ${parsed.editionTitle}, ${parsed.narrators},
          ${parsed.durationMs ?? null}, ${sizeBytes}, ${parsed.pageCount ?? null}, ${q.json(parsed.toc as never)},
          ${q.json(parsed.chapters as never)}, ${q.json(parsed.spine as never)}, ${n.sourceId ?? null}, ${contentHash},
          ${q.json(n.provenance as never)}, ${hiddenAtFirst({ ...ctx, sql: q }, bookId, false)})`;
      // Fill gaps on the book it joins from this edition, unless others don't see it.
      if (!isNewBook)
        await q`update books set
          year = coalesce(year, ${meta.year ?? null}),
          description = coalesce(description, ${meta.description ?? null}),
          language = coalesce(language, ${meta.language ?? null}),
          identifiers = ${q.json((meta.identifiers ?? {}) as never)}::jsonb || identifiers,
          updated_at = now()
        where id = ${bookId}::uuid
          and exists (select 1 from editions e where e.id = ${editionId}::uuid and ${fillsBook({ sql: q }, 'e')})`;
      for (const c of copied) {
        const ext = path.extname(c.src.path).toLowerCase();
        const track = parsed.tracks[c.index];
        await q`
          insert into files (edition_id, name, rel_path, size_bytes, mime, sha256, track_index, duration_ms, start_ms, title)
          values (${editionId}::uuid, ${path.basename(c.src.path)}, ${c.rel}, ${c.src.size}, ${MIME[ext] ?? 'application/octet-stream'},
            ${c.sha}, ${c.index}, ${track?.durationMs ?? null}, ${track?.startMs ?? null}, ${track?.title ?? null})`;
      }
    });
  } catch (e) {
    await undo();
    throw e;
  }

  // 9. Text for search, cover, book.json, deck.
  if (parsed.segments.length) await insertSegments(sql, editionId, parsed.segments);
  if (parsed.cover)
    await coverFromEdition(ctx, bookId, editionId, parsed.cover, unit.kind, true).catch((e) =>
      log.warn('cover extraction failed', { bookId, error: String(e) }),
    );
  await ensureDeck(ctx, bookId);
  await writeBookJson(ctx, bookId).catch((e) =>
    log.warn('book.json write failed', { error: String(e) }),
  );

  // 10. Needs a look.
  let secondCopy = false;
  if (decision.type === 'same') {
    const [twin] =
      await sql`select 1 from editions e where e.book_id = ${bookId}::uuid and e.kind = ${unit.kind} and e.format = ${unit.format}
        and e.extent = 'full' and e.id <> ${editionId}::uuid and ${followsBook(ctx, 'e')}`;
    if (twin) {
      secondCopy = true;
      await addNeedsLook(ctx, {
        ...look,
        kind: 'duplicate',
        title,
        reason: 'Looks like a second copy',
        bookId,
        editionId,
        action: 'merge',
      });
    }
  } else if (decision.type === 'uncertain') {
    const [cand] = await sql<
      { title: string }[]
    >`select title from books where id = ${decision.candidateBookId}::uuid`;
    await addNeedsLook(ctx, {
      ...look,
      kind: 'uncertain_match',
      title,
      reason: `Might be the same book as “${inQuotes(cand?.title ?? 'another book')}”`,
      bookId,
      candidateBookId: decision.candidateBookId,
      action: 'merge',
    });
  }
  if (parsed.titleMissing) {
    await addNeedsLook(ctx, {
      ...look,
      kind: 'missing_details',
      title: n.name,
      reason: 'No details found',
      bookId,
      action: 'find_details',
    });
  }

  log.info('imported', {
    title,
    kind: unit.kind,
    format: unit.format,
    link: decision.type,
    bookId,
  });
  void publish(
    sql,
    { type: 'library', data: { reason: 'imported', bookId } },
    audienceOfEdition(ctx, editionId),
  );
  return {
    bookId,
    editionId,
    newBook: isNewBook,
    secondCopy,
    ...(parsed.titleMissing ? { noTitle: true } : {}),
    ...(decision.type === 'uncertain' ? { maybeSameAs: decision.candidateBookId } : {}),
  };
}
