/**
 * Derived content: things made from a book (summaries, chapter notes, study guides, transcripts,
 * read-along data, …). One table of items, each with versions; making an item again adds a version
 * and keeps the old ones until removed. Read-along and transcripts are kinds with their own
 * endpoints, because the apps read them in a known shape.
 */
import path from 'node:path';
import type postgres from 'postgres';
import type {
  AlignmentResponse,
  ChangeDerivedEffects,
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
  SeenItem,
  SharedDerivedItem,
  TranscriptResponse,
  TranscriptSegment,
} from '@carrel/shared';
import type { AppCtx, PersonCtx } from './context.js';
import {
  audienceOfDerived,
  canSeeEdition,
  either,
  changeDerived,
  changeEdition,
  holdBook,
  inLibrary,
  openToAll,
  ownDerived,
  seeBook,
  seeEdition,
  sharedByOthers,
  showsDerived,
  showsEdition,
  type Condition,
} from './access.js';
import { stateOfBooks, summariesByIds } from './books.js';
import { begins, holdAsker, mustBeAgreed, namedBook, noteDone, type How } from './effects.js';
import { movingFiles, type FileMoves } from './file-moves.js';
import { absInLibrary, holdBookOf, writeBookJson } from './library.js';
import { discardUpload, getUpload } from './uploads.js';
import { badRequest, conflict, notFound } from '../lib/http.js';
import { publish, type Audience } from '../lib/events.js';
import { READ_ALONG, TRANSCRIPT, type StoredChapter, type StoredProvenance } from '../db/schema.js';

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
  /** The viewer's own */
  own: boolean;
  /** Someone else shared it */
  from_other: boolean;
  by: { id: string; name: string };
  book_owner: string;
  owner_id: string;
  shared_at: Date | null;
  hidden_at: Date | null;
}

/** Tell the apps of whoever sees the item, and keep book.json's list of derived content current. */
function changed(app: AppCtx, bookId: string, audience: Audience | Promise<Audience>) {
  void publish(app.sql, { type: 'library', data: { reason: 'derived_changed', bookId } }, audience);
  void writeBookJson(app, bookId).catch(() => {});
}

const iso = (d: Date | string) => (d instanceof Date ? d : new Date(d)).toISOString();

/** A scope with its ids as the database writes them. */
const tidy = (s: DerivedScope): DerivedScope => ({
  ...s,
  ...(s.editionId ? { editionId: s.editionId.toLowerCase() } : {}),
  ...(s.start ? { start: { ...s.start, editionId: s.start.editionId.toLowerCase() } } : {}),
  ...(s.end ? { end: { ...s.end, editionId: s.end.editionId.toLowerCase() } } : {}),
});

function itemFromRow(r: ItemRow): DerivedItem {
  const out: DerivedItem = {
    id: r.id,
    bookId: r.book_id,
    kind: r.kind,
    title: r.title,
    scope: tidy(r.scope ?? {}),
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
  if (r.from_other) return asShared(out, r);
  if (r.own && shareable(r.kind)) {
    if (r.shared_at) out.shared = true;
    // (Said also while it isn't shared: sharing it again doesn't undo the hiding.)
    if (r.hidden_at && r.owner_id !== r.book_owner) out.hiddenByOwner = true;
  }
  return out;
}

/** Summaries, notes and the like, which are shared by themselves. A transcript or read-along goes with its files. */
export const shareable = (kind: string) => kind !== READ_ALONG && kind !== TRANSCRIPT;

/**
 * Someone else's, which is theirs to read as it is now and no more: not the versions before, what it cost or which
 * agent made it.
 */
const asShared = (item: DerivedItem, r: ItemRow): SharedDerivedItem => ({
  ...item,
  versions: 1,
  provenance: whatMadeIt(item.provenance),
  by: r.by,
  ...(r.hidden_at ? { hidden: true } : {}),
});

const whatMadeIt = ({ madeBy, model }: Provenance): Provenance => ({
  madeBy,
  ...(model ? { model } : {}),
});

/** The editions that the scope of item `i` names, each with where it does. */
const namedIn = (sql: postgres.Sql, i: string) => sql`(values
  ('editionId', lower(${sql(i)}.scope->>'editionId')),
  ('start', lower(${sql(i)}.scope->'start'->>'editionId')),
  ('end', lower(${sql(i)}.scope->'end'->>'editionId'))) as named (at, id)`;

/**
 * What item `i` is made from and about, with only those editions that `stays` says yes to, each by itself. (It gets an
 * id as text.)
 */
export function madeFrom(sql: postgres.Sql, stays: (id: Condition) => Condition) {
  return {
    sources: sql`array(select s.id from unnest(i.sources) with ordinality as s (id, n)
      where ${stays(sql`s.id::text`)} order by s.n)`,
    scope: sql`(i.scope - array(select named.at from ${namedIn(sql, 'i')}
      where named.id is not null and not ${stays(sql`named.id`)}))`,
  };
}

/**
 * The same with the editions of the book it's in. The row still names one that became a book of its own, so that it's
 * there again when the two are joined. What anyone is answered has fewer still (`itemRows`).
 */
export const madeFromHere = (sql: postgres.Sql) =>
  madeFrom(
    sql,
    (id) => sql`(${id} in (select ie.id::text from editions ie where ie.book_id = i.book_id))`,
  );

/**
 * Items with their newest version. `where` says which, and that the viewer may see them: summaries and notes are their
 * maker's until shared, and a transcript or read-along shows only with all of its editions. Editions of the book are
 * named to whoever sees them, and to whoever made the item: a shared one may have been made from a file that others
 * don't see.
 */
function itemRows(ctx: PersonCtx, where: Condition, q: Sql = ctx.sql) {
  const sql = asSql(q);
  const now = { ...ctx, sql };
  const made = madeFrom(
    sql,
    (id) => sql`(${id} in (select ie.id::text from editions ie
      where ie.book_id = i.book_id and (${ownDerived(now, 'i')} or ${showsEdition(now, 'ie')})))`,
  );
  return sql<ItemRow[]>`
    select i.id, i.book_id, i.kind, i.title, i.reaches, i.created_at, i.updated_at, i.owner_id, i.shared_at, i.hidden_at,
      ${made.scope} as scope, ${made.sources} as sources,
      v.version, v.provenance, v.format, v.size_bytes,
      (select count(*) from derived_versions x where x.item_id = i.id)::int as versions,
      ${ownDerived(now, 'i')} as own, ${sharedByOthers(now, 'i')} as from_other,
      (select ob.owner_id from books ob where ob.id = i.book_id) as book_owner,
      (select json_build_object('id', u.id, 'name', u.name) from users u where u.id = i.owner_id) as by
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

/** The same inside a transaction, with the book it's in, which stays where it is until that is over. */
async function holdItem(ctx: PersonCtx, q: Sql, id: string) {
  let item: ItemRow | undefined;
  const book = await holdBookOf(q, async () => {
    item = await itemToChange({ ...ctx, sql: asSql(q) }, id);
    return item.book_id;
  });
  return [item!, book] as const;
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

/** What others shared, told apart from the rest of `derivedForBook`. */
export function apartShared(all: DerivedItem[]) {
  const items: DerivedItem[] = [];
  const shared: SharedDerivedItem[] = [];
  for (const item of all)
    if ('by' in item) shared.push(item as SharedDerivedItem);
    else items.push(item);
  return { items, shared };
}

export async function listDerived(ctx: PersonCtx, bookId: string, kind?: string) {
  await seeBook(ctx, bookId);
  const { items, shared } = apartShared(await derivedForBook(ctx, bookId, kind));
  return { items, ...(shared.length ? { shared } : {}) };
}

/**
 * What of the viewer's own others read on these books as soon as they're shared, because they said so, with whether it
 * was made from a file that others don't see. The caller has checked the books.
 */
export async function itemsForOthers(
  ctx: PersonCtx,
  bookIds: string[],
): Promise<Map<string, SeenItem[]>> {
  const rows = await ctx.sql<
    { book_id: string; id: string; title: string; kind: string; unseen: boolean }[]
  >`
    select i.book_id, i.id, i.title, i.kind, ${madeFromUnseen(ctx)} as unseen from derived_items i
    where i.book_id = any(${bookIds}::uuid[]) and i.shared_at is not null and ${ownDerived(ctx, 'i')}
      and i.kind not in (${READ_ALONG}, ${TRANSCRIPT})
    order by i.kind, i.created_at, i.id`;
  const out = new Map<string, SeenItem[]>();
  for (const { book_id, unseen, ...item } of rows)
    out.set(book_id, [
      ...(out.get(book_id) ?? []),
      { ...item, ...(unseen ? { fromUnseen: true } : {}) },
    ]);
  return out;
}

/** Whether item `i` was made from, or is about, a file of its book that others don't see. */
const madeFromUnseen = (ctx: PersonCtx): Condition => ctx.sql`
  exists (select 1 from editions ue where ue.book_id = i.book_id
    and (ue.id = any(i.sources) or ue.id::text in (select named.id from ${namedIn(ctx.sql, 'i')}))
    and not ${openToAll(ctx, 'ue')})`;

/** An item as a question about who reads it, or about changing it, calls it. */
export async function seenItem(ctx: PersonCtx, id: string): Promise<SeenItem> {
  const [r] = await ctx.sql<{ id: string; title: string; kind: string; unseen: boolean }[]>`
    select i.id, i.title, i.kind, ${madeFromUnseen(ctx)} as unseen from derived_items i where i.id = ${id}::uuid`;
  const { unseen, ...item } = r!;
  return { ...item, ...(unseen ? { fromUnseen: true } : {}) };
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

/** A version of an item the viewer sees: of someone else's, only the newest. */
function versionSeen(ctx: PersonCtx, item: ItemRow, version?: number) {
  if (item.from_other && version && version !== item.version)
    throw notFound('That version wasn’t found.');
  return versionRow(ctx, item.id, version);
}

export async function getDerived(
  ctx: PersonCtx,
  id: string,
  version?: number,
): Promise<DerivedItemDetail> {
  const item = await itemOrThrow(ctx, id);
  const v = await versionSeen(ctx, item, version);
  const history = await ctx.sql<
    {
      version: number;
      created_at: Date;
      provenance: StoredProvenance;
      format: string;
      size_bytes: number;
    }[]
  >`select version, created_at, provenance, format, size_bytes from derived_versions where item_id = ${id}::uuid
    ${item.from_other ? ctx.sql`and version = ${item.version}` : ctx.sql``} order by version desc`;
  const out: DerivedItemDetail = {
    ...itemFromRow(item),
    shown: v.version,
    history: history.map((h) => ({
      version: h.version,
      createdAt: iso(h.created_at),
      provenance: item.from_other
        ? whatMadeIt(h.provenance as Provenance)
        : (h.provenance as Provenance),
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
  const v = await versionSeen(ctx, item, version);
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
  const rows = await ctx.sql<{ id: string }[]>`
    select e.id from editions e where e.book_id = ${bookId}::uuid and e.id::text = any(${ids}::text[])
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

/** Where an upload goes. */
interface Place {
  folder: string;
  moves: FileMoves;
}

/** Insert version `version` of an item (inline body, or an upload that gets a place in the book's folder). */
async function insertVersion(
  ctx: PersonCtx,
  q: Sql,
  itemId: string,
  version: number,
  v: NewVersion,
  to: Place | null,
): Promise<string> {
  const sql = asSql(q);
  if ((v.body == null) === (v.upload == null) || (v.upload && !to))
    throw badRequest('Send the content as `body` or as an `upload`, not both.', 'bad_content');
  let relPath: string | null = null;
  let size = 0;
  if (v.upload) {
    const up = await getUpload(ctx, v.upload);
    const ext = path.extname(up.name).toLowerCase() || `.${v.format}`;
    relPath = await to!.moves.bring(up.path, to!.folder, 'derived', `${itemId}-v${version}${ext}`);
    size = up.sizeBytes;
  } else size = Buffer.byteLength(v.body!, 'utf8');
  const [row] = await sql<{ id: string }[]>`
    insert into derived_versions (item_id, version, provenance, format, body, rel_path, mime, size_bytes, meta)
    values (${itemId}::uuid, ${version}, ${sql.json(v.provenance as never)}, ${v.format}, ${v.body ?? null},
      ${relPath}, ${mimeOf(v.format)}, ${size}, ${sql.json((v.meta ?? {}) as never)})
    returning id`;
  return row!.id;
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
  await seeBook(ctx, bookId);
  const sources = [...new Set(req.sources ?? [])];
  const scope = tidy(req.scope ?? {});
  const named = [scope.editionId, scope.start?.editionId, scope.end?.editionId];
  const id = await movingFiles(ctx, async (tx, moves) => {
    const inTx = { ...ctx, sql: tx };
    const { folder } = await holdBook(inTx, bookId);
    await checkEditions(inTx, bookId, [...sources, ...named.filter((e) => e !== undefined)]);
    return createItem(ctx, tx, bookId, {
      kind: req.kind,
      title: req.title,
      scope,
      sources,
      reaches: req.reaches ?? null,
      version: req,
      to: { folder, moves },
    });
  });
  if (req.upload) await discardUpload(ctx, req.upload);
  changed(ctx, bookId, audienceOfDerived(ctx, id));
  return getDerived(ctx, id);
}

/** A new item with its first version, in a transaction that holds the book. */
async function createItem(
  ctx: PersonCtx,
  q: Sql,
  bookId: string,
  i: {
    kind: string;
    title: string;
    scope: DerivedScope;
    sources: string[];
    reaches: number | null;
    version: NewVersion;
    to?: Place;
  },
): Promise<string> {
  const sql = asSql(q);
  const [row] = await sql<{ id: string }[]>`
    insert into derived_items (book_id, owner_id, kind, title, scope, sources, reaches)
    values (${bookId}::uuid, ${ctx.viewer.userId}::uuid, ${i.kind}, ${i.title}, ${sql.json(i.scope as never)}, ${i.sources}::uuid[], ${i.reaches})
    returning id`;
  await insertVersion(ctx, q, row!.id, 1, i.version, i.to ?? null);
  return row!.id;
}

/** Add version n+1 of an item, in a transaction that holds its book. */
async function addVersion(
  ctx: PersonCtx,
  q: Sql,
  item: ItemRow,
  v: NewVersion,
  extra?: { title?: string; reaches?: number | null; to?: Place },
): Promise<void> {
  const sql = asSql(q);
  await insertVersion(ctx, q, item.id, item.version + 1, v, extra?.to ?? null);
  await sql`
    update derived_items set updated_at = now(),
      title = coalesce(${extra?.title ?? null}, title),
      reaches = ${extra && 'reaches' in extra ? (extra.reaches ?? null) : sql`reaches`}
    where id = ${item.id}::uuid`;
}

/** Changes to a summary or notes, which whoever reads them gets too. */
type Changing = ChangeDerivedEffects['operation'];

/**
 * Go on only when the person did this themselves, or agreed to it: what others read changes with it. With the item's
 * book held. Answers what it does, or nothing for what goes with its files.
 */
async function agreeToChange(
  now: PersonCtx,
  item: ItemRow,
  operation: Changing,
  how: How,
  title: string | undefined,
): Promise<ChangeDerivedEffects | null> {
  if (!shareable(item.kind)) return null;
  await holdAsker(now);
  const [book] = await summariesByIds(now, [item.book_id]);
  const effects: ChangeDerivedEffects = {
    operation,
    book: namedBook(book!),
    item: await seenItem(now, item.id),
    ...(title !== undefined && title !== item.title ? { title } : {}),
    seenByOthers: !!item.shared_at && !!book!.shared,
    undo: { how: 'none' },
  };
  mustBeAgreed(now, how, {
    effects,
    ask: effects.seenByOthers,
    input: { id: item.id },
    state: [...(await stateOfBooks(now, [item.book_id]))],
  });
  return effects;
}

/** What `addDerivedVersion` or `patchDerived` would do, for POST /preview. It stops before anything changes. */
export async function previewItemChange(
  ctx: PersonCtx,
  id: string,
  operation: Changing,
  how: How,
  title?: string,
): Promise<void> {
  await itemToChange(ctx, id);
  await ctx.sql.begin(async (tx) => {
    const now = { ...ctx, sql: asSql(tx) };
    await begins(now, how);
    const [item] = await holdItem(ctx, tx, id);
    guardKind(item.kind);
    await agreeToChange(now, item, operation, how, title);
  });
}

/** (Only what an agent did goes into Recent changes, and only where others read it: see `noteDone`.) */
const noteChanged = (now: PersonCtx, effects: ChangeDerivedEffects | null, bookId: string) =>
  effects?.seenByOthers
    ? noteDone(now, { tool: 'update_notes', effects, bookId })
    : Promise.resolve();

export async function addDerivedVersion(
  ctx: PersonCtx,
  id: string,
  req: NewDerivedVersionRequest,
  how: How = {},
): Promise<DerivedItemDetail> {
  const item = await itemToChange(ctx, id);
  guardKind(item.kind);
  const bookId = await movingFiles(ctx, async (tx, moves) => {
    const [now, book] = await holdItem(ctx, tx, id);
    const inTx = { ...ctx, sql: asSql(tx) };
    const effects = await agreeToChange(inTx, now, 'addDerivedVersion', how, req.title);
    await addVersion(ctx, tx, now, req, {
      ...(req.title ? { title: req.title } : {}),
      ...(req.reaches !== undefined ? { reaches: req.reaches } : {}),
      to: { folder: book.folder, moves },
    });
    await noteChanged(inTx, effects, book.id);
    return book.id;
  });
  if (req.upload) await discardUpload(ctx, req.upload);
  changed(ctx, bookId, audienceOfDerived(ctx, id));
  return getDerived(ctx, id);
}

export async function patchDerived(
  ctx: PersonCtx,
  id: string,
  req: PatchDerivedRequest,
  how: How = {},
): Promise<DerivedItemDetail> {
  await itemToChange(ctx, id);
  const bookId = await ctx.sql.begin(async (tx) => {
    const [item, book] = await holdItem(ctx, tx, id);
    const inTx = { ...ctx, sql: asSql(tx) };
    const effects = await agreeToChange(inTx, item, 'updateDerivedItem', how, req.title);
    await tx`
      update derived_items set updated_at = now(),
        title = coalesce(${req.title ?? null}, title),
        reaches = ${req.reaches !== undefined ? req.reaches : tx`reaches`}
      where id = ${id}::uuid`;
    await noteChanged(inTx, effects, book.id);
    return book.id;
  });
  changed(ctx, bookId as string, audienceOfDerived(ctx, id));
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
  await itemToChange(ctx, id);
  const audience = await audienceOfDerived(ctx, id);
  const bookId = await movingFiles(ctx, async (tx, moves) => {
    const [, book] = await holdItem(ctx, tx, id);
    for (const f of await versionFiles(tx, tx`v.item_id = ${id}::uuid`, ctx.config.libraryDir))
      moves.drop(f);
    await tx`delete from derived_items where id = ${id}::uuid`;
    return book.id;
  });
  changed(ctx, bookId, audience);
}

export async function deleteDerivedVersion(
  ctx: PersonCtx,
  id: string,
  version: number,
): Promise<DerivedItemDetail> {
  await itemToChange(ctx, id);
  await versionRow(ctx, id, version);
  const bookId = await movingFiles(ctx, async (tx, moves) => {
    const [item, book] = await holdItem(ctx, tx, id);
    if (item.versions <= 1)
      throw conflict('This is the only version. Remove the item instead.', 'only_version');
    const which = tx`v.item_id = ${id}::uuid and v.version = ${version}`;
    for (const f of await versionFiles(tx, which, ctx.config.libraryDir)) moves.drop(f);
    await tx`delete from derived_versions where item_id = ${id}::uuid and version = ${version}`;
    // A transcript's search lines belong to its newest version.
    if (item.kind === TRANSCRIPT && version === item.version) await reindexTranscript(tx, id);
    return book.id;
  });
  changed(ctx, bookId, audienceOfDerived(ctx, id));
  return getDerived(ctx, id);
}

/** Items `i` of the book an edition is in: nothing in another book changes with it. */
const inItsBook = ({ sql }: AppCtx, i: string, editionId: string): Condition =>
  sql`${sql(i)}.book_id = (select ib.book_id from editions ib where ib.id = ${editionId}::uuid)`;

/**
 * Items `i` that are deleted with an edition: read-along and transcripts made for it, and what the viewer made about a
 * part of it, of any kind. The one place that says so: for what they're told before, and for doing it.
 */
const goesWithEdition = (ctx: PersonCtx, i: string, editionId: string): Condition => {
  const { sql } = ctx;
  const scoped = sql`lower(${sql(i)}.scope->>'editionId') = ${editionId}`;
  return sql`(${inItsBook(ctx, i, editionId)} and (((${editionId}::uuid = any(${sql(i)}.sources) or ${scoped}) and ${sql(i)}.kind in (${READ_ALONG}, ${TRANSCRIPT}))
    or (${scoped} and ${ownDerived(ctx, i)})))`;
};

/** Who reads any of these summaries and notes now: whom to tell before they go where those people can't follow. */
export async function readersOf(ctx: PersonCtx, ids: string[]): Promise<Audience> {
  let to: Audience = { people: [] };
  for (const id of ids) to = either(to, await audienceOfDerived(ctx, id));
  return to;
}

/** The same, of the summaries and notes that are deleted with an edition. */
export async function readersOfWhatGoes(ctx: PersonCtx, editionId: string): Promise<Audience> {
  const items = await ctx.sql<{ id: string }[]>`
    select i.id from derived_items i where ${goesWithEdition(ctx, 'i', editionId)}
      and i.kind not in (${READ_ALONG}, ${TRANSCRIPT})`;
  return readersOf(
    ctx,
    items.map((i) => i.id),
  );
}

/** Those of them that the viewer sees. (Someone else's read-along of it with a file of their own is theirs to know.) */
export const itemsWithEdition = async (ctx: PersonCtx, editionId: string): Promise<DerivedItem[]> =>
  (
    await itemRows(
      ctx,
      ctx.sql`${goesWithEdition(ctx, 'i', editionId)} and ${showsDerived(ctx, 'i')}`,
    )
  ).map(itemFromRow);

/**
 * The editions that came with these books and are synced, as far as the viewer sees, with a file that someone added.
 * When that goes on in a book of its own (keep-own.ts), the read-along of the two is deleted.
 */
export const syncedWithAdded = (ctx: PersonCtx, bookIds: string[]) => ctx.sql<
  { bookId: string; id: string; title: string }[]
>`
  select e.book_id as "bookId", e.id, e.title from editions e
  where e.book_id = any(${bookIds}::uuid[]) and e.added_by is null and exists (
    select 1 from derived_items i join editions o on o.id = any(i.sources) and o.added_by is not null
    where i.book_id = e.book_id and i.kind = ${READ_ALONG} and e.id = any(i.sources) and ${showsDerived(ctx, 'i')})
  order by e.created_at, e.id`;

/**
 * Who else has something that names this file and stays when the file goes from its book. They're told that it changed,
 * and nothing of the file. (Asked before the name is taken out.)
 */
export async function othersNaming(ctx: PersonCtx, editionId: string): Promise<Audience> {
  const rows = await ctx.sql<{ owner_id: string }[]>`
    select distinct i.owner_id from derived_items i where ${inItsBook(ctx, 'i', editionId)}
      and i.kind not in (${READ_ALONG}, ${TRANSCRIPT}) and i.owner_id <> ${ctx.viewer.userId}::uuid
      and (${editionId}::uuid = any(i.sources)
        or exists (select 1 from ${namedIn(ctx.sql, 'i')} where named.id = ${editionId}))`;
  return { people: rows.map((r) => r.owner_id) };
}

/**
 * Remove what an edition's removal leaves behind, while the edition is still there; items about more than it just stop
 * naming it. Only in its book: that's the one the caller holds. (What names it in another one isn't answered:
 * `madeFromHere`.) Returns files to delete.
 */
export async function forgetEdition(ctx: PersonCtx, q: Sql, editionId: string): Promise<string[]> {
  const sql = asSql(q);
  const where = goesWithEdition({ ...ctx, sql }, 'i', editionId);
  const files = await versionFiles(q, where, ctx.config.libraryDir);
  await sql`delete from derived_items i where ${where}`;
  const { sources, scope } = madeFrom(sql, (id) => sql`(${id} <> ${editionId})`);
  await sql`update derived_items i set sources = ${sources}, scope = ${scope}
    where ${inItsBook({ ...ctx, sql }, 'i', editionId)} and (${editionId}::uuid = any(i.sources)
      or exists (select 1 from ${namedIn(sql, 'i')} where named.id = ${editionId}))`;
  return files;
}

/**
 * Cut what `from` shared on a book down to what others read of it (`asShared`): the newest version of each, with what
 * made it. For when it goes on to someone else, who would see every version and all about each as its owner. Returns
 * files to delete.
 */
export async function keepAsRead(
  q: Sql,
  libraryDir: string,
  bookId: string,
  from: string,
): Promise<string[]> {
  const sql = asSql(q);
  const theirs = sql`i.book_id = ${bookId}::uuid and i.owner_id = ${from}::uuid and i.shared_at is not null
    and i.kind not in (${READ_ALONG}, ${TRANSCRIPT})`;
  const earlier = sql`${theirs}
    and v.version < (select max(n.version) from derived_versions n where n.item_id = v.item_id)`;
  const files = await versionFiles(q, earlier, libraryDir);
  await sql`delete from derived_versions v using derived_items i where i.id = v.item_id and ${earlier}`;
  const kept = await sql<{ id: string; provenance: Provenance }[]>`
    select v.id, v.provenance from derived_versions v join derived_items i on i.id = v.item_id where ${theirs}`;
  for (const v of kept)
    await sql`update derived_versions set provenance = ${sql.json(whatMadeIt(v.provenance) as never)}
      where id = ${v.id}::uuid`;
  return files;
}

/** Delete the viewer's own notes and summaries of a book. Returns files to delete. */
export async function forgetNotes(ctx: PersonCtx, q: Sql, bookId: string): Promise<string[]> {
  const sql = asSql(q);
  const where = sql`i.book_id = ${bookId}::uuid and i.kind not in (${READ_ALONG}, ${TRANSCRIPT})
    and ${ownDerived(ctx, 'i')}`;
  const files = await versionFiles(q, where, ctx.config.libraryDir);
  await sql`delete from derived_items i where ${where}`;
  return files;
}

/** Add something for an edition the viewer may change, while the book it's in stays where it is. */
const inBookOf = (
  ctx: PersonCtx,
  editionId: string,
  work: (ctx: PersonCtx, bookId: string) => Promise<string>,
): Promise<[id: string, bookId: string]> =>
  ctx.sql.begin(async (tx) => {
    const now = { ...ctx, sql: asSql(tx) };
    const book = await holdBookOf(tx, async () => (await changeEdition(now, editionId)).book_id);
    return [await work(now, book.id), book.id];
  }) as Promise<[string, string]>;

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
  const checkEbook = async (now: PersonCtx, bookId: string) => {
    const ebook = await seeEdition(now, req.ebookEditionId);
    if (ebook.kind !== 'ebook' || ebook.book_id !== bookId)
      throw badRequest('Pair it with an ebook edition of the same book.', 'bad_source');
    return ebook.id;
  };
  await checkEbook(ctx, audio.book_id);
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
  const [id, bookId] = await inBookOf(ctx, audioId, async (now, book) => {
    const ebookId = await checkEbook(now, book);
    const [existing] = await itemRows(
      now,
      now.sql`i.kind = ${READ_ALONG} and i.sources[1] = ${audioId}::uuid and i.sources[2] = ${ebookId}::uuid`,
    );
    if (existing) {
      await addVersion(now, now.sql, existing, version);
      return existing.id;
    }
    return createItem(now, now.sql, book, {
      kind: READ_ALONG,
      title: 'Read-along',
      scope: { editionId: audioId },
      sources: [audioId, ebookId],
      reaches: null,
      version,
    });
  });
  changed(ctx, bookId, audienceOfDerived(ctx, id));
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
  const audio = await changeEdition(ctx, audioId);
  if (audio.kind !== 'audiobook') throw badRequest('Transcripts belong to an audiobook edition.');
  const version = transcriptVersion(req);
  const [id, bookId] = await inBookOf(ctx, audioId, async (now, book) => {
    const [existing] = await itemRows(
      now,
      now.sql`i.kind = ${TRANSCRIPT} and i.scope->>'editionId' = ${audioId}`,
    );
    if (existing) await addVersion(now, now.sql, existing, version);
    const itemId =
      existing?.id ??
      (await createItem(now, now.sql, book, {
        kind: TRANSCRIPT,
        title: 'Transcript',
        scope: { editionId: audioId },
        sources: [audioId],
        reaches: null,
        version,
      }));
    await reindexTranscript(now.sql, itemId);
    return itemId;
  });
  changed(ctx, bookId, audienceOfDerived(ctx, id));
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
      await addVersion(ctx, q, item, {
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
      await addVersion(ctx, q, item, {
        provenance: v.provenance,
        format: 'json',
        body: JSON.stringify({ ...doc, segments }),
        meta: { ...v.meta, segments: segments.length, remapped: true },
      });
      await reindexTranscript(q, item.id);
    }
  }
}
