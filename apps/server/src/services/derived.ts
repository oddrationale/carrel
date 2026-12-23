/**
 * Derived content: things made from a book (summaries, chapter notes, study guides, transcripts,
 * read-along data, …). One table of items, each with versions; making an item again adds a version
 * and keeps the old ones until removed. Read-along and transcripts are kinds with their own
 * endpoints, because the apps read them in a known shape.
 */
import { mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import type postgres from 'postgres';
import type {
  AlignmentResponse,
  CreateDerivedRequest,
  DerivedItem,
  DerivedItemDetail,
  DerivedScope,
  NewDerivedVersionRequest,
  PatchDerivedRequest,
  Provenance,
  PutAlignmentRequest,
  PutTranscriptRequest,
  ReadAlong,
  TranscriptResponse,
  TranscriptSegment,
} from '@carrel/shared';
import type { AppCtx, PersonCtx } from './context.js';
import {
  audienceOfDerived,
  canSeeEdition,
  changeDerived,
  changeEdition,
  inLibrary,
  mayName,
  ownDerived,
  seeBook,
  seeEdition,
  showsDerived,
  showsEdition,
  type BookRef,
  type Condition,
  type EditionRef,
} from './access.js';
import { absInLibrary, writeBookJson } from './library.js';
import { discardUpload, getUpload } from './uploads.js';
import { badRequest, conflict, notFound } from '../lib/http.js';
import { publish, type Audience } from '../lib/events.js';
import { READ_ALONG, TRANSCRIPT, type StoredChapter, type StoredProvenance } from '../db/schema.js';
import { moveInto } from '../worker/audiobook-parts.js';

const API = '/api/v1';

type Sql = postgres.Sql | postgres.TransactionSql;
const asSql = (q: Sql) => q as unknown as postgres.Sql;

const MIME_OF: Record<string, string> = {
  markdown: 'text/markdown; charset=utf-8',
  md: 'text/markdown; charset=utf-8',
  text: 'text/plain; charset=utf-8',
  json: 'application/json',
  vtt: 'text/vtt; charset=utf-8',
  srt: 'application/x-subrip',
  html: 'text/plain; charset=utf-8',
  epub: 'application/epub+zip',
  pdf: 'application/pdf',
};
const mimeOf = (format: string) => MIME_OF[format] ?? 'application/octet-stream';

interface ItemRow {
  id: string;
  book_id: string;
  kind: string;
  title: string;
  scope: DerivedScope;
  sources: string[];
  reaches: number | null;
  created_at: Date;
  updated_at: Date;
  version: number;
  versions: number;
  provenance: StoredProvenance;
  format: string;
  size_bytes: number;
}

/** Tell the apps of whoever sees the item, and keep book.json's list of derived content current. */
function changed(app: AppCtx, bookId: string, audience: Audience | Promise<Audience>) {
  void publish(app.sql, { type: 'library', data: { reason: 'derived_changed', bookId } }, audience);
  void writeBookJson(app, bookId).catch(() => {});
}

const iso = (d: Date | string) => (d instanceof Date ? d : new Date(d)).toISOString();

function itemFromRow(r: ItemRow): DerivedItem {
  const out: DerivedItem = {
    id: r.id,
    bookId: r.book_id,
    kind: r.kind,
    title: r.title,
    scope: r.scope ?? {},
    sources: r.sources ?? [],
    version: r.version,
    versions: r.versions,
    provenance: r.provenance as Provenance,
    format: r.format,
    sizeBytes: Number(r.size_bytes),
    contentUrl: `${API}/derived/${r.id}/content`,
    createdAt: iso(r.created_at),
    updatedAt: iso(r.updated_at),
  };
  if (r.reaches != null) out.reaches = Number(r.reaches);
  return out;
}

/**
 * Items with their newest version. `where` says which, and that the viewer may see them. What others made leaves
 * out the editions the viewer can't see. (A transcript or read-along shows only with all of its editions.)
 */
function itemRows(ctx: PersonCtx, where: Condition, q: Sql = ctx.sql) {
  const sql = asSql(q);
  const whole = sql`(${ownDerived(ctx, 'i')} or i.kind in (${READ_ALONG}, ${TRANSCRIPT}))`;
  const inScope = sql`i.scope->>'editionId', i.scope->'start'->>'editionId', i.scope->'end'->>'editionId'`;
  return sql<ItemRow[]>`
    select i.id, i.book_id, i.kind, i.title, i.reaches, i.created_at, i.updated_at,
      case when ${whole} or ${mayName(ctx, 'i', inScope)} then i.scope
        else i.scope - 'editionId' - 'start' - 'end' end as scope,
      case when ${whole} then i.sources else array(select s.id from unnest(i.sources) with ordinality as s (id, n)
        where ${mayName(ctx, 'i', sql`s.id::text`)} order by s.n) end as sources,
      v.version, v.provenance, v.format, v.size_bytes,
      (select count(*) from derived_versions x where x.item_id = i.id)::int as versions
    from derived_items i
    join lateral (select * from derived_versions v where v.item_id = i.id order by v.version desc limit 1) v on true
    where ${where}
    order by i.kind, i.created_at`;
}

/** An item of a book in the library, if the viewer sees it. */
async function itemOrThrow(ctx: PersonCtx, id: string): Promise<ItemRow> {
  const [r] = await itemRows(
    ctx,
    ctx.sql`i.id = ${id}::uuid and ${showsDerived(ctx, 'i')}
      and exists (select 1 from books b where b.id = i.book_id and ${inLibrary(ctx, 'b')})`,
  );
  if (!r) throw notFound('That item wasn’t found.');
  return r;
}

/** The same, to change or remove. */
async function itemToChange(ctx: PersonCtx, id: string): Promise<ItemRow> {
  const r = await itemOrThrow(ctx, id);
  await changeDerived(ctx, id);
  return r;
}

/** The items the viewer sees of a book the caller has checked. */
export async function derivedForBook(
  ctx: PersonCtx,
  bookId: string,
  kind?: string,
): Promise<DerivedItem[]> {
  const rows = await itemRows(
    ctx,
    ctx.sql`i.book_id = ${bookId}::uuid and ${showsDerived(ctx, 'i')}
      ${kind ? ctx.sql`and i.kind = ${kind}` : ctx.sql``}`,
  );
  return rows.map(itemFromRow);
}

export async function listDerived(ctx: PersonCtx, bookId: string, kind?: string) {
  await seeBook(ctx, bookId);
  return { items: await derivedForBook(ctx, bookId, kind) };
}

interface VersionRow {
  id: string;
  version: number;
  provenance: StoredProvenance;
  format: string;
  body: string | null;
  rel_path: string | null;
  mime: string | null;
  size_bytes: number;
  meta: Record<string, unknown>;
  created_at: Date;
}

async function versionRow(app: AppCtx, itemId: string, version?: number): Promise<VersionRow> {
  const [v] = version
    ? await app.sql<VersionRow[]>`
        select * from derived_versions where item_id = ${itemId}::uuid and version = ${version}`
    : await app.sql<VersionRow[]>`
        select * from derived_versions where item_id = ${itemId}::uuid order by version desc limit 1`;
  if (!v) throw notFound('That version wasn’t found.');
  return v;
}

export async function getDerived(
  ctx: PersonCtx,
  id: string,
  version?: number,
): Promise<DerivedItemDetail> {
  const item = await itemOrThrow(ctx, id);
  const v = await versionRow(ctx, id, version);
  const history = await ctx.sql<
    {
      version: number;
      created_at: Date;
      provenance: StoredProvenance;
      format: string;
      size_bytes: number;
    }[]
  >`select version, created_at, provenance, format, size_bytes from derived_versions where item_id = ${id}::uuid order by version desc`;
  const out: DerivedItemDetail = {
    ...itemFromRow(item),
    shown: v.version,
    history: history.map((h) => ({
      version: h.version,
      createdAt: iso(h.created_at),
      provenance: h.provenance as Provenance,
      format: h.format,
      sizeBytes: Number(h.size_bytes),
    })),
  };
  if (v.body != null) out.body = v.body;
  return out;
}

/** The raw content of a version: inline text, or the file in the book folder. */
export async function derivedContent(
  ctx: PersonCtx,
  id: string,
  version?: number,
): Promise<
  { body: string; mime: string; name: string } | { file: string; mime: string; name: string }
> {
  const item = await itemOrThrow(ctx, id);
  const v = await versionRow(ctx, id, version);
  const ext = v.format === 'markdown' ? 'md' : v.format;
  // oxlint-disable-next-line no-control-regex -- control characters can't go in file names
  const name = `${item.title.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').trim() || item.kind}.${ext}`;
  if (v.body != null) return { body: v.body, mime: v.mime ?? mimeOf(v.format), name };
  const [b] = await ctx.sql<
    { folder: string }[]
  >`select folder from books where id = ${item.book_id}::uuid`;
  return {
    file: absInLibrary(ctx.config.libraryDir, path.join(b!.folder, v.rel_path!)),
    mime: v.mime ?? mimeOf(v.format),
    name,
  };
}

async function checkEditions(ctx: PersonCtx, bookId: string, ids: string[]) {
  if (!ids.length) return;
  const rows = await ctx.sql<{ id: string }[]>`
    select e.id from editions e where e.book_id = ${bookId}::uuid and e.id = any(${ids}::uuid[])
      and ${showsEdition(ctx, 'e')}`;
  if (rows.length !== new Set(ids).size)
    throw badRequest('Each source must be an edition of this book.', 'bad_source');
}

interface NewVersion {
  provenance: StoredProvenance;
  format: string;
  body?: string;
  upload?: string;
  meta?: Record<string, unknown>;
}

/** Insert version `version` of an item (inline body, or an upload moved into the book folder). */
async function insertVersion(
  ctx: PersonCtx,
  q: Sql,
  item: { id: string; folder: string },
  version: number,
  v: NewVersion,
): Promise<{ versionId: string; movedTo?: string }> {
  const sql = asSql(q);
  if ((v.body == null) === (v.upload == null))
    throw badRequest('Send the content as `body` or as an `upload`, not both.', 'bad_content');
  let relPath: string | null = null;
  let size = 0;
  let movedTo: string | undefined;
  if (v.upload) {
    const up = await getUpload(ctx, v.upload);
    const folderAbs = absInLibrary(ctx.config.libraryDir, path.join(item.folder, 'derived'));
    await mkdir(folderAbs, { recursive: true });
    const ext = path.extname(up.name).toLowerCase() || `.${v.format}`;
    movedTo = await moveInto(up.path, folderAbs, `${item.id}-v${version}${ext}`);
    await discardUpload(ctx, v.upload);
    relPath = path.relative(absInLibrary(ctx.config.libraryDir, item.folder), movedTo);
    size = up.sizeBytes;
  } else size = Buffer.byteLength(v.body!, 'utf8');
  const [row] = await sql<{ id: string }[]>`
    insert into derived_versions (item_id, version, provenance, format, body, rel_path, mime, size_bytes, meta)
    values (${item.id}::uuid, ${version}, ${sql.json(v.provenance as never)}, ${v.format}, ${v.body ?? null},
      ${relPath}, ${mimeOf(v.format)}, ${size}, ${sql.json((v.meta ?? {}) as never)})
    returning id`;
  return { versionId: row!.id, ...(movedTo ? { movedTo } : {}) };
}

function guardKind(kind: string) {
  if (kind === READ_ALONG)
    throw badRequest('Add read-along data with PUT /editions/{id}/alignment.');
  if (kind === TRANSCRIPT) throw badRequest('Add a transcript with PUT /editions/{id}/transcript.');
}

export async function createDerived(
  ctx: PersonCtx,
  bookId: string,
  req: CreateDerivedRequest,
): Promise<DerivedItemDetail> {
  guardKind(req.kind);
  const book = await seeBook(ctx, bookId);
  const sources = [...new Set(req.sources ?? [])];
  const scope = req.scope ?? {};
  await checkEditions(ctx, bookId, [...sources, ...(scope.editionId ? [scope.editionId] : [])]);
  const id = await createItem(ctx, book, {
    kind: req.kind,
    title: req.title,
    scope,
    sources,
    reaches: req.reaches ?? null,
    version: req,
  });
  changed(ctx, bookId, audienceOfDerived(ctx, id));
  return getDerived(ctx, id);
}

async function createItem(
  ctx: PersonCtx,
  book: Pick<BookRef, 'id' | 'folder'>,
  i: {
    kind: string;
    title: string;
    scope: DerivedScope;
    sources: string[];
    reaches: number | null;
    version: NewVersion;
  },
  q: Sql = ctx.sql,
): Promise<string> {
  let moved: string | undefined;
  const run = async (tx: Sql) => {
    const sql = asSql(tx);
    const [row] = await sql<{ id: string }[]>`
      insert into derived_items (book_id, owner_id, kind, title, scope, sources, reaches)
      values (${book.id}::uuid, ${ctx.viewer.userId}::uuid, ${i.kind}, ${i.title}, ${sql.json(i.scope as never)}, ${i.sources}::uuid[], ${i.reaches})
      returning id`;
    const r = await insertVersion(ctx, tx, { id: row!.id, folder: book.folder }, 1, i.version);
    moved = r.movedTo;
    return { itemId: row!.id, versionId: r.versionId };
  };
  try {
    const out = q === ctx.sql ? await ctx.sql.begin((tx) => run(tx)) : await run(q);
    return out.itemId;
  } catch (e) {
    if (moved) await rm(moved, { force: true });
    throw e;
  }
}

/** Add version n+1 of an item. Returns the new version's id. */
async function addVersion(
  ctx: PersonCtx,
  q: Sql,
  item: ItemRow,
  folder: string,
  v: NewVersion,
  extra?: { title?: string; reaches?: number | null },
) {
  const sql = asSql(q);
  const next = item.version + 1;
  const r = await insertVersion(ctx, q, { id: item.id, folder }, next, v);
  await sql`
    update derived_items set updated_at = now(),
      title = coalesce(${extra?.title ?? null}, title),
      reaches = ${extra && 'reaches' in extra ? (extra.reaches ?? null) : sql`reaches`}
    where id = ${item.id}::uuid`;
  return r;
}

export async function addDerivedVersion(
  ctx: PersonCtx,
  id: string,
  req: NewDerivedVersionRequest,
): Promise<DerivedItemDetail> {
  const item = await itemToChange(ctx, id);
  guardKind(item.kind);
  const [b] = await ctx.sql<
    { folder: string }[]
  >`select folder from books where id = ${item.book_id}::uuid`;
  let moved: string | undefined;
  try {
    await ctx.sql.begin(async (tx) => {
      const r = await addVersion(ctx, tx, item, b!.folder, req, {
        ...(req.title ? { title: req.title } : {}),
        ...(req.reaches !== undefined ? { reaches: req.reaches } : {}),
      });
      moved = r.movedTo;
    });
  } catch (e) {
    if (moved) await rm(moved, { force: true });
    throw e;
  }
  changed(ctx, item.book_id, audienceOfDerived(ctx, id));
  return getDerived(ctx, id);
}

export async function patchDerived(
  ctx: PersonCtx,
  id: string,
  req: PatchDerivedRequest,
): Promise<DerivedItemDetail> {
  const item = await itemToChange(ctx, id);
  await ctx.sql`
    update derived_items set updated_at = now(),
      title = coalesce(${req.title ?? null}, title),
      reaches = ${req.reaches !== undefined ? req.reaches : ctx.sql`reaches`}
    where id = ${id}::uuid`;
  changed(ctx, item.book_id, audienceOfDerived(ctx, id));
  return getDerived(ctx, id);
}

/** Files of the given derived versions, to delete after their rows are gone. */
async function versionFiles(q: Sql, where: Condition, libraryDir: string) {
  const sql = asSql(q);
  const rows = await sql<{ rel_path: string; folder: string }[]>`
    select v.rel_path, b.folder from derived_versions v join derived_items i on i.id = v.item_id
    join books b on b.id = i.book_id where v.rel_path is not null and (${where})`;
  return rows.map((r) => absInLibrary(libraryDir, path.join(r.folder, r.rel_path)));
}

export async function deleteDerived(ctx: PersonCtx, id: string): Promise<void> {
  const item = await itemToChange(ctx, id);
  const audience = await audienceOfDerived(ctx, id);
  const files = await versionFiles(
    ctx.sql,
    ctx.sql`v.item_id = ${id}::uuid`,
    ctx.config.libraryDir,
  );
  await ctx.sql`delete from derived_items where id = ${id}::uuid`;
  for (const f of files) await rm(f, { force: true });
  changed(ctx, item.book_id, audience);
}

export async function deleteDerivedVersion(
  ctx: PersonCtx,
  id: string,
  version: number,
): Promise<DerivedItemDetail> {
  const item = await itemToChange(ctx, id);
  await versionRow(ctx, id, version);
  if (item.versions <= 1)
    throw conflict('This is the only version. Remove the item instead.', 'only_version');
  const files = await versionFiles(
    ctx.sql,
    ctx.sql`v.item_id = ${id}::uuid and v.version = ${version}`,
    ctx.config.libraryDir,
  );
  await ctx.sql.begin(async (tx) => {
    await tx`delete from derived_versions where item_id = ${id}::uuid and version = ${version}`;
    // A transcript's search lines belong to its newest version.
    if (item.kind === TRANSCRIPT && version === item.version) await reindexTranscript(tx, id);
  });
  for (const f of files) await rm(f, { force: true });
  changed(ctx, item.book_id, audienceOfDerived(ctx, id));
  return getDerived(ctx, id);
}

/**
 * Remove what an edition's removal leaves behind: read-along and transcripts made for it, and the viewer's items
 * scoped to it, are deleted; other items just stop naming it. Returns files to delete.
 */
export async function forgetEdition(ctx: PersonCtx, q: Sql, editionId: string): Promise<string[]> {
  const sql = asSql(q);
  const scoped = sql`i.scope->>'editionId' = ${editionId}`;
  const madeFor = sql`(${editionId}::uuid = any(i.sources) or ${scoped}) and i.kind in (${READ_ALONG}, ${TRANSCRIPT})`;
  const where = sql`(${madeFor}) or (${scoped} and ${ownDerived(ctx, 'i')})`;
  const files = await versionFiles(q, where, ctx.config.libraryDir);
  await sql`delete from derived_items i where ${where}`;
  await sql`update derived_items i set scope = scope - 'editionId' - 'start' - 'end' where ${scoped}`;
  await sql`update derived_items set sources = array_remove(sources, ${editionId}::uuid)
    where ${editionId}::uuid = any(sources)`;
  return files;
}

// ---------------------------------------------------------------------------- read-along

interface AlignmentDoc {
  granularity: 'phrase' | 'paragraph';
  coverage: number;
  spans: AlignmentResponse['spans'];
}

export async function putAlignment(
  ctx: PersonCtx,
  audioId: string,
  req: PutAlignmentRequest,
): Promise<DerivedItem> {
  const audio = await changeEdition(ctx, audioId);
  if (audio.kind !== 'audiobook') throw badRequest('Read-along belongs to an audiobook edition.');
  const ebook = await seeEdition(ctx, req.ebookEditionId);
  if (ebook.kind !== 'ebook' || ebook.book_id !== audio.book_id)
    throw badRequest('Pair it with an ebook edition of the same book.', 'bad_source');
  for (const s of req.spans)
    if (s.endMs < s.startMs) throw badRequest('Each span must end after it starts.');
  const spans = [...req.spans].sort((a, b) => a.startMs - b.startMs);
  const doc: AlignmentDoc = { granularity: req.granularity, coverage: req.coverage, spans };
  const version: NewVersion = {
    provenance: req.provenance,
    format: 'json',
    body: JSON.stringify(doc),
    meta: { granularity: req.granularity, coverage: req.coverage, spans: spans.length },
  };
  const [existing] = await itemRows(
    ctx,
    ctx.sql`i.kind = ${READ_ALONG} and i.sources[1] = ${audioId}::uuid and i.sources[2] = ${ebook.id}::uuid`,
  );
  let id: string;
  if (existing) {
    await ctx.sql.begin((tx) => addVersion(ctx, tx, existing, audio.folder, version));
    id = existing.id;
  } else {
    id = await createItem(
      ctx,
      { id: audio.book_id, folder: audio.folder },
      {
        kind: READ_ALONG,
        title: 'Read-along',
        scope: { editionId: audioId },
        sources: [audioId, ebook.id],
        reaches: null,
        version,
      },
    );
  }
  changed(ctx, audio.book_id, audienceOfDerived(ctx, id));
  return itemFromRow(await itemOrThrow(ctx, id));
}

/** Every synced pair the viewer sees of a book the caller has checked, newest first. */
export async function readAlongsForBook(ctx: PersonCtx, bookId: string): Promise<ReadAlong[]> {
  const rows = await ctx.sql<
    { id: string; sources: string[]; meta: { granularity?: string; coverage?: number } }[]
  >`
    select i.id, i.sources, v.meta from derived_items i
    join lateral (select meta from derived_versions v where v.item_id = i.id order by version desc limit 1) v on true
    where i.book_id = ${bookId}::uuid and i.kind = ${READ_ALONG} and cardinality(i.sources) >= 2
      and ${showsDerived(ctx, 'i')}
    order by i.updated_at desc`;
  return rows.map((r) => ({
    id: r.id,
    audioEditionId: r.sources[0]!,
    ebookEditionId: r.sources[1]!,
    granularity: r.meta.granularity === 'phrase' ? 'phrase' : 'paragraph',
    coverage: Number(r.meta.coverage ?? 0),
  }));
}

export async function getAlignment(
  ctx: PersonCtx,
  audioEditionId: string,
  ebookEditionId?: string,
): Promise<AlignmentResponse> {
  const [row] = await ctx.sql<{ id: string; sources: string[] }[]>`
    select i.id, i.sources from derived_items i join editions e on e.id = i.sources[1]
    where ${canSeeEdition(ctx, 'e')} and ${showsDerived(ctx, 'i')} and i.kind = ${READ_ALONG} and i.sources[1] = ${audioEditionId}::uuid
      ${ebookEditionId ? ctx.sql`and i.sources[2] = ${ebookEditionId}::uuid` : ctx.sql``}
    order by i.updated_at desc limit 1`;
  if (!row) throw notFound('This audiobook isn’t synced with that ebook.');
  const v = await versionRow(ctx, row.id);
  const doc = JSON.parse(v.body ?? '{}') as AlignmentDoc;
  return {
    granularity: doc.granularity,
    audioEditionId,
    ebookEditionId: row.sources[1]!,
    coverage: Number(doc.coverage ?? 0),
    spans: doc.spans ?? [],
  };
}

// ---------------------------------------------------------------------------- transcripts

interface TranscriptDoc {
  language?: string;
  segments: TranscriptSegment[];
}

function chapterAt(chapters: StoredChapter[], ms: number): string {
  let label = '';
  for (const c of chapters) if (ms >= c.startMs) label = c.title;
  return label;
}

/** Index the newest version of a transcript item for search (text_segments rows on the audiobook). */
async function reindexTranscript(q: Sql, itemId: string) {
  const sql = asSql(q);
  const [item] = await sql<{ edition_id: string }[]>`
    select (scope->>'editionId') as edition_id from derived_items where id = ${itemId}::uuid`;
  if (!item?.edition_id) return;
  await sql`delete from text_segments where edition_id = ${item.edition_id}::uuid and derived_version_id is not null`;
  const [v] = await sql<{ id: string; body: string | null }[]>`
    select id, body from derived_versions where item_id = ${itemId}::uuid order by version desc limit 1`;
  if (!v?.body) return;
  const [e] = await sql<
    { chapters: StoredChapter[] }[]
  >`select chapters from editions where id = ${item.edition_id}::uuid`;
  const doc = JSON.parse(v.body) as TranscriptDoc;
  const rows = doc.segments
    .map((s, i) => ({
      edition_id: item.edition_id,
      spine_index: i,
      spine_href: '',
      para: i,
      chapter_label: chapterAt(e?.chapters ?? [], s.startMs).slice(0, 500),
      text: s.text.trim(),
      start_ms: Math.round(s.startMs),
      derived_version_id: v.id,
    }))
    .filter((r) => r.text);
  for (let i = 0; i < rows.length; i += 1000)
    await sql`insert into text_segments ${sql(rows.slice(i, i + 1000), 'edition_id', 'spine_index', 'spine_href', 'para', 'chapter_label', 'text', 'start_ms', 'derived_version_id')}`;
}

function transcriptVersion(req: {
  segments: TranscriptSegment[];
  language?: string;
  provenance: StoredProvenance;
}): NewVersion {
  for (const s of req.segments) {
    if (s.endMs < s.startMs) throw badRequest('Each transcript line must end after it starts.');
    if (s.wordsMs && s.wordsMs.length !== (s.text.match(/\S+/g) ?? []).length)
      throw badRequest(
        `wordsMs needs one time per word of the line. Line at ${s.startMs} ms: ${s.wordsMs.length} times for “${s.text.slice(0, 80)}”.`,
      );
  }
  const segments = [...req.segments].sort((a, b) => a.startMs - b.startMs);
  const doc: TranscriptDoc = { ...(req.language ? { language: req.language } : {}), segments };
  return {
    provenance: req.provenance,
    format: 'json',
    body: JSON.stringify(doc),
    meta: { segments: segments.length, ...(req.language ? { language: req.language } : {}) },
  };
}

export async function putTranscript(
  ctx: PersonCtx,
  audioId: string,
  req: PutTranscriptRequest,
): Promise<DerivedItem> {
  const audio: EditionRef = await changeEdition(ctx, audioId);
  if (audio.kind !== 'audiobook') throw badRequest('Transcripts belong to an audiobook edition.');
  const version = transcriptVersion(req);
  const [existing] = await itemRows(
    ctx,
    ctx.sql`i.kind = ${TRANSCRIPT} and i.scope->>'editionId' = ${audioId}`,
  );
  let id: string;
  if (existing) {
    await ctx.sql.begin(async (tx) => {
      await addVersion(ctx, tx, existing, audio.folder, version);
      await reindexTranscript(tx, existing.id);
    });
    id = existing.id;
  } else {
    id = await ctx.sql.begin(async (tx) => {
      const itemId = await createItem(
        ctx,
        { id: audio.book_id, folder: audio.folder },
        {
          kind: TRANSCRIPT,
          title: 'Transcript',
          scope: { editionId: audioId },
          sources: [audioId],
          reaches: null,
          version,
        },
        tx,
      );
      await reindexTranscript(tx, itemId);
      return itemId;
    });
  }
  changed(ctx, audio.book_id, audienceOfDerived(ctx, id));
  return itemFromRow(await itemOrThrow(ctx, id));
}

/** `words` keeps the word times, which the apps don't need. */
export async function getTranscript(
  ctx: PersonCtx,
  audioId: string,
  words = false,
): Promise<TranscriptResponse> {
  await seeEdition(ctx, audioId);
  const [item] = await itemRows(
    ctx,
    ctx.sql`i.kind = ${TRANSCRIPT} and i.scope->>'editionId' = ${audioId} and ${showsDerived(ctx, 'i')}`,
  );
  if (!item) throw notFound('This audiobook has no transcript.');
  const v = await versionRow(ctx, item.id);
  const doc = JSON.parse(v.body ?? '{"segments":[]}') as TranscriptDoc;
  return {
    id: item.id,
    editionId: audioId,
    version: v.version,
    provenance: v.provenance as Provenance,
    ...(doc.language ? { language: doc.language } : {}),
    segments: words ? doc.segments : doc.segments.map((s) => ({ ...s, wordsMs: undefined })),
  };
}

// ---------------------------------------------------------------------------- chapter audio changes

/**
 * After an audiobook's chapter audio changes, move read-along spans and transcript lines to the new
 * timeline as a new version (same provenance). `map` returns the new time, or null for audio that
 * was replaced; those spans and lines are dropped.
 */
export async function remapAudioDerived(
  ctx: PersonCtx,
  q: Sql,
  editionId: string,
  map: (ms: number) => number | null,
): Promise<void> {
  const sql = asSql(q);
  const [b] = await sql<{ folder: string }[]>`
    select b.folder from editions e join books b on b.id = e.book_id where e.id = ${editionId}::uuid`;
  if (!b) return;
  const items = await itemRows(
    ctx,
    sql`(i.kind = ${READ_ALONG} and i.sources[1] = ${editionId}::uuid) or (i.kind = ${TRANSCRIPT} and i.scope->>'editionId' = ${editionId})`,
    q,
  );
  for (const item of items) {
    const [v] = await sql<VersionRow[]>`
      select * from derived_versions where item_id = ${item.id}::uuid order by version desc limit 1`;
    if (!v?.body) continue;
    if (item.kind === READ_ALONG) {
      const doc = JSON.parse(v.body) as AlignmentDoc;
      const kept: AlignmentDoc['spans'] = [];
      for (const s of doc.spans) {
        const a = map(s.startMs);
        const z = map(s.endMs) ?? (a == null ? null : a + (s.endMs - s.startMs));
        if (a != null && z != null) kept.push({ ...s, startMs: a, endMs: Math.max(a, z) });
      }
      kept.sort((x, y) => x.startMs - y.startMs);
      const coverage = doc.spans.length ? doc.coverage * (kept.length / doc.spans.length) : 0;
      await addVersion(ctx, q, item, b.folder, {
        provenance: v.provenance,
        format: 'json',
        body: JSON.stringify({ granularity: doc.granularity, coverage, spans: kept }),
        meta: { ...v.meta, coverage, spans: kept.length, remapped: true },
      });
    } else {
      const doc = JSON.parse(v.body) as TranscriptDoc;
      const segments: TranscriptSegment[] = [];
      for (const s of doc.segments) {
        const a = map(s.startMs);
        if (a == null) continue;
        segments.push({ ...s, startMs: a, endMs: a + Math.max(0, s.endMs - s.startMs) });
      }
      await addVersion(ctx, q, item, b.folder, {
        provenance: v.provenance,
        format: 'json',
        body: JSON.stringify({ ...doc, segments }),
        meta: { ...v.meta, segments: segments.length, remapped: true },
      });
      await reindexTranscript(q, item.id);
    }
  }
}
