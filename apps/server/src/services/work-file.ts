/**
 * What a script needs to work on an edition, in one download. Skills run where the agent runs and
 * can't call MCP tools themselves, so this saves them from splitting the EPUB into paragraphs or
 * adding up track lengths on their own and getting a different answer than the server's.
 */
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { AudioResponse, AudioTrack, EditionWorkFile } from '@carrel/shared';
import type { Ctx } from './context.js';
import { notFound } from '../lib/http.js';
import { log } from '../lib/log.js';
import type { StoredChapter } from '../db/schema.js';
import { getEdition } from './books.js';
import { getTranscript } from './derived.js';
import { absInLibrary } from './library.js';
import { epubStructure } from '../worker/epub.js';
import { signLink } from './tokens.js';

/** An audiobook's tracks and chapters on its whole-book timeline. */
export async function audioManifest(ctx: Ctx, id: string): Promise<AudioResponse> {
  const [e] = await ctx.sql<{ duration_ms: number | null; chapters: StoredChapter[] }[]>`
    select duration_ms, chapters from editions where id = ${id}::uuid`;
  if (!e) throw notFound('Edition not found.');
  const files = await ctx.sql<
    { id: string; duration_ms: number | null; start_ms: number | null; title: string | null }[]
  >`
    select id, duration_ms, start_ms, title from files where edition_id = ${id}::uuid and replaced_at is null
    order by track_index, name`;
  return {
    tracks: files.map((f, index): AudioTrack => ({
      index,
      fileId: f.id,
      url: `/api/v1/files/${f.id}`,
      durationMs: Number(f.duration_ms ?? 0),
      startMs: Number(f.start_ms ?? 0),
      ...(f.title ? { title: f.title } : {}),
    })),
    chapters: e.chapters ?? [],
    durationMs: Number(e.duration_ms ?? 0),
  };
}

type Paragraphs = NonNullable<EditionWorkFile['paragraphs']>;

/** What reading aloud needs beyond the text: headings, footnotes, tables, front matter, image descriptions. */
async function addStructure(ctx: Ctx, id: string, out: EditionWorkFile, paragraphs: Paragraphs) {
  const [f] = await ctx.sql<{ rel_path: string; folder: string }[]>`
    select f.rel_path, b.folder from files f join editions e on e.id = f.edition_id
    join books b on b.id = e.book_id where e.id = ${id}::uuid order by f.track_index limit 1`;
  if (!f) return;
  let docs: ReturnType<typeof epubStructure>;
  try {
    const file = absInLibrary(ctx.config.libraryDir, path.join(f.folder, f.rel_path));
    docs = epubStructure(new Uint8Array(await readFile(file)));
  } catch (e) {
    log.warn('could not read the EPUB’s structure', { editionId: id, error: String(e) });
    return;
  }
  for (const p of paragraphs) {
    const d = docs.get(p.href);
    // Only when it's the same paragraph as when the book was added.
    if (d?.paras[p.para] !== p.text) continue;
    if (d.skipParas.has(p.para)) p.role = 'note';
    else if (d.headingParas.has(p.para)) p.role = 'heading';
    else if (d.tableParas.has(p.para)) p.role = 'table';
    const refs = d.noterefs.get(p.para);
    if (refs) p.noterefs = refs;
  }
  out.documents = [...docs]
    .filter(([, d]) => d.types.length)
    .map(([href, d]) => ({ href, types: d.types }));
  out.images = [...docs].flatMap(([href, d]) => d.images.map((i) => ({ href, ...i })));
}

/** `linkTokenId`: the access token whose file link asked, so the tracks get links that work too. */
export async function workFile(
  ctx: Ctx,
  id: string,
  linkTokenId?: string,
): Promise<EditionWorkFile> {
  const e = await getEdition(ctx, id);
  const [b] = await ctx.sql<{ title: string; language: string | null; authors: string[] }[]>`
    select b.title, b.language,
      array(select a.name from book_authors ba join authors a on a.id = ba.author_id
            where ba.book_id = b.id order by ba.position) as authors
    from books b where b.id = ${e.bookId!}::uuid and b.deleted_at is null`;
  if (!b) throw notFound('Book not found.');
  const out: EditionWorkFile = {
    editionId: e.id,
    bookId: e.bookId!,
    kind: e.kind,
    format: e.format,
    title: e.title,
    bookTitle: b.title,
    authors: b.authors,
    narrators: e.narrators,
    ...(b.language ? { language: b.language } : {}),
    ...(e.extent ? { extent: e.extent } : {}),
  };
  if (e.kind === 'ebook') {
    const rows = await ctx.sql<Paragraphs>`
      select spine_href as href, para, chapter_label as chapter, text
      from text_segments where edition_id = ${id}::uuid order by spine_index, para`;
    out.paragraphs = rows.map((r) => ({ ...r }));
    if (e.format === 'epub') await addStructure(ctx, id, out, out.paragraphs);
    return out;
  }
  const audio = await audioManifest(ctx, id);
  const files = new Map(e.files.map((f) => [f.id, f]));
  const root = ctx.config.publicUrl.replace(/\/+$/, '');
  out.durationMs = audio.durationMs;
  out.chapters = audio.chapters;
  out.tracks = audio.tracks.map((t) => ({
    ...t,
    url: linkTokenId
      ? `${root}${t.url}?k=${signLink(ctx, linkTokenId, 'file', t.fileId).key}`
      : t.url,
    name: files.get(t.fileId)?.name ?? `track-${t.index + 1}`,
    sizeBytes: files.get(t.fileId)?.sizeBytes ?? 0,
  }));
  if (e.hasTranscript) {
    const t = await getTranscript(ctx, id, true);
    out.transcript = {
      version: t.version,
      ...(t.language ? { language: t.language } : {}),
      segments: t.segments,
    };
  }
  return out;
}
