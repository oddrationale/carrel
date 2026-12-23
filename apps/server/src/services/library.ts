import { randomUUID } from 'node:crypto';
import { mkdir, rename, rm, rmdir, writeFile, stat } from 'node:fs/promises';
import path from 'node:path';
import type { AppCtx } from './context.js';
import { safeSegment } from '../lib/normalize.js';
import { log } from '../lib/log.js';

/** "<Author>/<Title> [<bookId>]" relative to LIBRARY_DIR */
export function bookFolderFor(author: string | undefined, title: string, bookId: string): string {
  return path.join(
    safeSegment(author || 'Unknown Author', 60),
    `${safeSegment(title, 80)} [${bookId}]`,
  );
}

export function absInLibrary(libraryDir: string, rel: string): string {
  const abs = path.resolve(libraryDir, rel);
  const root = path.resolve(libraryDir);
  if (abs !== root && !abs.startsWith(root + path.sep))
    throw new Error('Path escapes the library folder');
  return abs;
}

const writing = new Map<string, Promise<void>>();

/**
 * Rewrite book.json (metadata, editions, links) so the library could be rebuilt from files. One write
 * at a time for each book: an earlier one that finishes later would leave old details behind.
 */
export function writeBookJson(app: AppCtx, bookId: string): Promise<void> {
  const turn: Promise<void> = (writing.get(bookId) ?? Promise.resolve())
    .catch(() => {})
    .then(() => rewriteBookJson(app, bookId))
    .finally(() => {
      if (writing.get(bookId) === turn) writing.delete(bookId);
    });
  writing.set(bookId, turn);
  return turn;
}

async function rewriteBookJson(app: AppCtx, bookId: string): Promise<void> {
  const { sql, config } = app;
  const [b] = await sql<
    {
      id: string;
      title: string;
      year: number | null;
      description: string | null;
      folder: string;
      identifiers: Record<string, string>;
      series_name: string | null;
      series_index: number | null;
      language: string | null;
      tags: string[];
      cover_path: string | null;
      created_at: Date;
    }[]
  >`select * from books where id = ${bookId}::uuid`;
  if (!b) return;
  const authors = await sql<{ name: string }[]>`
    select a.name from book_authors ba join authors a on a.id = ba.author_id where ba.book_id = ${bookId}::uuid order by ba.position`;
  const eds = await sql<
    {
      id: string;
      kind: string;
      format: string;
      title: string;
      narrators: string[];
      duration_ms: number | null;
      content_hash: string;
      provenance: unknown;
      source_edition_id: string | null;
      version: number;
      extent: string;
    }[]
  >`
    select id, kind, format, title, narrators, duration_ms, content_hash, provenance, source_edition_id, version, extent
    from editions where book_id = ${bookId}::uuid order by created_at`;
  const fileRows = await sql<
    { edition_id: string; rel_path: string; sha256: string; size_bytes: number }[]
  >`
    select f.edition_id, f.rel_path, f.sha256, f.size_bytes from files f join editions e on e.id = f.edition_id
    where e.book_id = ${bookId}::uuid and f.replaced_at is null order by f.track_index, f.name`;
  const derived = await sql<
    {
      id: string;
      kind: string;
      title: string;
      version: number;
      format: string;
      rel_path: string | null;
    }[]
  >`
    select i.id, i.kind, i.title, v.version, v.format, v.rel_path from derived_items i
    join lateral (select * from derived_versions v where v.item_id = i.id order by version desc limit 1) v on true
    where i.book_id = ${bookId}::uuid order by i.created_at`;
  const doc = {
    carrel: 1,
    id: b.id,
    title: b.title,
    authors: authors.map((a) => a.name),
    year: b.year,
    description: b.description,
    series: b.series_name ? { name: b.series_name, index: b.series_index } : null,
    language: b.language,
    identifiers: b.identifiers,
    tags: b.tags,
    cover: b.cover_path,
    addedAt: b.created_at.toISOString(),
    editions: eds.map((e) => ({
      id: e.id,
      kind: e.kind,
      format: e.format,
      title: e.title,
      narrators: e.narrators,
      durationMs: e.duration_ms,
      contentHash: e.content_hash,
      provenance: e.provenance ?? undefined,
      sourceEditionId: e.source_edition_id ?? undefined,
      version: e.version,
      ...(e.extent !== 'full' ? { extent: e.extent } : {}),
      files: fileRows
        .filter((f) => f.edition_id === e.id)
        .map((f) => ({ path: f.rel_path, sha256: f.sha256, sizeBytes: f.size_bytes })),
    })),
    // Summaries, notes, transcripts and read-along live in the database; files are listed by path.
    derived: derived.map((d) => ({
      id: d.id,
      kind: d.kind,
      title: d.title,
      version: d.version,
      format: d.format,
      ...(d.rel_path ? { path: d.rel_path } : {}),
    })),
  };
  const dir = absInLibrary(config.libraryDir, b.folder);
  await mkdir(dir, { recursive: true });
  // Put in place whole, so nobody reads half of it.
  const temp = path.join(dir, `.book.json.${randomUUID()}`);
  try {
    await writeFile(temp, JSON.stringify(doc, null, 2) + '\n');
    await rename(temp, path.join(dir, 'book.json'));
  } catch (e) {
    await rm(temp, { force: true });
    throw e;
  }
}

/** Move a book's folder after a title/author change. */
export async function moveBookFolder(app: AppCtx, bookId: string): Promise<void> {
  const { sql, config } = app;
  const [b] = await sql<
    { folder: string; title: string }[]
  >`select folder, title from books where id = ${bookId}::uuid`;
  if (!b) return;
  const [a] = await sql<{ name: string }[]>`
    select a.name from book_authors ba join authors a on a.id = ba.author_id where ba.book_id = ${bookId}::uuid order by ba.position limit 1`;
  const next = bookFolderFor(a?.name, b.title, bookId);
  if (next === b.folder) return;
  const from = absInLibrary(config.libraryDir, b.folder);
  const to = absInLibrary(config.libraryDir, next);
  try {
    await stat(from);
    await mkdir(path.dirname(to), { recursive: true });
    await rename(from, to);
    await sql`update books set folder = ${next} where id = ${bookId}::uuid`;
    // remove the old author folder if it is now empty
    await rmdir(path.dirname(from)).catch(() => {});
  } catch (e) {
    log.warn('could not move book folder', { bookId, error: String(e) });
  }
}

export async function removeBookFolder(app: AppCtx, folder: string): Promise<void> {
  const dir = absInLibrary(app.config.libraryDir, folder);
  if (dir === path.resolve(app.config.libraryDir)) return;
  await rm(dir, { recursive: true, force: true });
  await rmdir(path.dirname(dir)).catch(() => {});
}
