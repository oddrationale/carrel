import type postgres from 'postgres';
import {
  BookFormat,
  bookListLetter,
  editionName,
  editionsThatCount,
  inViewersBook,
} from '@carrel/shared';
import type {
  BookDetail,
  BookSummary,
  Edition,
  EditionExtent,
  LibraryHome,
  LibraryPlace,
  Progress,
  Sharer,
  TocResponse,
  BooksQuery,
  BookLettersQuery,
  BookLettersResponse,
  SeenFile,
} from '@carrel/shared';
import type { Ctx, PersonCtx } from './context.js';
import {
  addedByViewer,
  canBeOpened,
  fillsBook,
  openToAll,
  showsFile,
  canSeeBook,
  canSeeShelf,
  editionInLibrary,
  hidByOwner,
  hidByViewer,
  ownHidden,
  followsBook,
  inLibrary,
  offeredByAdder,
  openEdition,
  ownBook,
  ownChoice,
  ownNeedsLook,
  ownPlace,
  partOfBook,
  sharedBook,
  sharedByPerson,
  sharedShelf,
  showsOnShelf,
  showsDerived,
  showsEdition,
  type Condition,
} from './access.js';
import { notFound } from '../lib/http.js';
import { isHere } from './people.js';
import {
  computeJump,
  paragraphAt,
  textBefore,
  type SpineEntry,
  type AudioChapter,
} from '../lib/progress.js';
import { activeJobsForBook } from './sources.js';
import { deckCounts, ownDeckOf } from './study.js';
import { apartShared, derivedForBook, readAlongsForBook } from './derived.js';
import { READ_ALONG, TRANSCRIPT, type StoredChapter, type StoredProvenance } from '../db/schema.js';

const API = '/api/v1';

export interface SummaryRow {
  id: string;
  title: string;
  sort_title: string;
  year: number | null;
  cover_path: string | null;
  cover_aspect: number | null;
  cover_color: string;
  cover_ink: string;
  series_name: string | null;
  series_index: number | null;
  added_at: Date;
  updated_at: Date;
  shared: boolean;
  shared_by: Sharer | null;
  deleted_at: Date | null;
  authors: { id: string; name: string }[];
  /** Which of ebook, pdf and audiobook it has files of */
  files: BookFormat[];
  read_along: boolean;
  only_you: number;
  needs_look: boolean;
  progress: {
    kind: 'ebook' | 'audiobook';
    fraction: number;
    label: string;
    updated_at: string;
  } | null;
}

const iso = (d: Date | string) => (d instanceof Date ? d : new Date(d)).toISOString();

export function summaryFromRow(r: SummaryRow): BookSummary {
  const s: BookSummary = {
    id: r.id,
    title: r.title,
    sortTitle: r.sort_title,
    authors: r.authors ?? [],
    coverColor: r.cover_color,
    coverInk: r.cover_ink,
    hasEbook: r.files.includes('ebook') || r.files.includes('pdf'),
    hasAudiobook: r.files.includes('audiobook'),
    formats: BookFormat.options.filter((f) =>
      f === 'readalong' ? r.read_along : r.files.includes(f),
    ),
    addedAt: iso(r.added_at),
    needsLook: r.needs_look,
  };
  if (r.year != null) s.year = r.year;
  if (r.series_name?.trim()) {
    s.series = { name: r.series_name.trim() };
    if (r.series_index != null) s.series.index = Number(r.series_index);
  }
  if (r.cover_path) s.coverUrl = `${API}/books/${r.id}/cover?v=${new Date(r.updated_at).getTime()}`;
  if (r.cover_path && r.cover_aspect) s.coverAspect = Number(r.cover_aspect);
  if (r.shared) s.shared = true;
  if (r.shared_by) s.sharedBy = r.shared_by;
  if (r.only_you) s.onlyYou = r.only_you;
  if (r.progress) {
    s.progress = {
      kind: r.progress.kind,
      fraction: Number(r.progress.fraction),
      label: r.progress.label,
      updatedAt: iso(r.progress.updated_at),
    };
  }
  return s;
}

/**
 * For editions (alias e): whether a place in it is a place in the book. Excerpts, adaptations and
 * companions don't count, unless the book has nothing else (that the viewer sees).
 */
export const countsAsBook = (ctx: Ctx, book?: string): Condition => ctx.sql`(e.extent = 'full'
  or not exists (select 1 from editions fe where fe.book_id = e.book_id and fe.extent = 'full'
    and ${partOfBook(ctx, 'fe', book)}))`;

// (For a book's loaded editions, with the same meaning: the apps go by these too.)
export { editionsThatCount, inViewersBook };

/** For editions (alias e): which format each is. A PDF is told apart from other ebooks. */
const formatOf = ({ sql }: Ctx): Condition => sql`(case when e.kind = 'audiobook' then 'audiobook'
  when e.format = 'pdf' then 'pdf' else 'ebook' end)`;

/**
 * For editions (alias e): those that give a book (`b`) its formats, which are the files that make up the book for
 * the viewer. So a file that only one person sees is a format of theirs alone.
 */
const givesFormat = (ctx: Ctx): Condition =>
  ctx.sql`e.book_id = b.id and ${partOfBook(ctx, 'e', 'b')} and ${countsAsBook(ctx, 'b')}`;

/** Whether the viewer can read a book (`b`) along: it was made for two files that are both part of it for them. */
const readsAlong = (ctx: Ctx): Condition => ctx.sql`
  exists(select 1 from derived_items i where i.book_id = b.id and i.kind = ${READ_ALONG}
    and cardinality(i.sources) >= 2 and ${showsDerived(ctx, 'i')}
    and not exists(select 1 from editions e where e.id = any(i.sources) and not ${partOfBook(ctx, 'e', 'b')}))`;

/** Whether a book (`b`) has a format: the one rule for what a list says of a book and for what it is filtered by. */
const hasFormat = (ctx: Ctx, format: BookFormat): Condition =>
  format === 'readalong'
    ? readsAlong(ctx)
    : ctx.sql`exists(select 1 from editions e where ${givesFormat(ctx)} and ${formatOf(ctx)} = ${format})`;

/** When a book `b` came to the viewer's library: when they added it, or when someone else shared it. */
const addedAt = (ctx: PersonCtx): Condition =>
  ctx.sql`(case when ${ownBook(ctx, 'b')} then b.created_at else greatest(b.created_at, b.shared_at) end)`;

/** The name of the person `whose` points at. */
const nameOf = ({ sql }: PersonCtx, whose: Condition): Condition =>
  sql`(select json_build_object('id', u.id, 'name', u.name) from users u where u.id = ${whose})`;

/**
 * A series is known by its name, however it is capitalized. For a column or value that holds one.
 */
export const seriesKey = ({ sql }: Ctx, name: Condition): Condition => sql`lower(btrim(${name}))`;

/**
 * Shared SELECT for BookSummary rows: the books the viewer sees, as they see them. `where`/`order` are sql
 * fragments. Books in the trash are left out unless `trashed` is set, which lists only the viewer's.
 */
export function summaryQuery(
  ctx: PersonCtx,
  where: Condition | null,
  order: Condition,
  /** null for all of them */
  limit: number | null,
  offset = 0,
  trashed = false,
) {
  const { sql } = ctx;
  const which = trashed
    ? sql`b.deleted_at is not null and ${ownBook(ctx, 'b')}`
    : inLibrary(ctx, 'b');
  const counts = sql`${partOfBook(ctx, 'e', 'b')} and ${countsAsBook(ctx, 'b')}`;
  return sql<SummaryRow[]>`
    select b.id, b.title, b.sort_title, b.year, b.cover_path, b.cover_aspect, b.cover_color, b.cover_ink, b.updated_at, b.deleted_at,
      b.series_name, b.series_index,
      ${addedAt(ctx)} as added_at, ${sharedBook(ctx, 'b')} as shared,
      case when not ${ownBook(ctx, 'b')} then ${nameOf(ctx, sql`b.owner_id`)} end as shared_by,
      coalesce((select json_agg(json_build_object('id', a.id, 'name', a.name) order by ba.position, a.id)
                from book_authors ba join authors a on a.id = ba.author_id where ba.book_id = b.id), '[]'::json) as authors,
      array(select distinct ${formatOf(ctx)} from editions e where ${givesFormat(ctx)}) as files,
      ${readsAlong(ctx)} as read_along,
      (select count(*) from editions e where e.book_id = b.id and ${sharedBook(ctx, 'b')} and ${ownHidden(ctx, 'e', 'b')})::int as only_you,
      exists(select 1 from needs_look n where (n.book_id = b.id or n.candidate_book_id = b.id) and n.status = 'open'
        and ${ownNeedsLook(ctx, 'n')}) as needs_look,
      (select row_to_json(x) from (
         select e.kind, p.fraction, p.label, p.updated_at from progress p join editions e on e.id = p.edition_id
         where e.book_id = b.id and ${ownPlace(ctx, 'p')} and ${counts} order by p.updated_at desc limit 1) x) as progress
    from books b
    where ${which} ${where ? sql`and ${where}` : sql``}
    order by ${order}
    limit ${limit} offset ${offset}`;
}

export async function booksWithPdfPageCover(ctx: PersonCtx, ids: string[]): Promise<Set<string>> {
  const rows = await ctx.sql<{ id: string }[]>`
    select b.id from books b where b.id = any(${ids}::uuid[]) and ${ownBook(ctx, 'b')}
      and b.cover_from = 'pdf_page'`;
  return new Set(rows.map((b) => b.id));
}

export async function summariesByIds(ctx: PersonCtx, ids: string[]): Promise<BookSummary[]> {
  if (!ids.length) return [];
  const rows = await summaryQuery(
    ctx,
    ctx.sql`b.id = any(${ids}::uuid[])`,
    ctx.sql`b.sort_title`,
    ids.length,
  );
  const map = new Map(rows.map((r) => [r.id, summaryFromRow(r)]));
  return ids.map((id) => map.get(id)).filter((x): x is BookSummary => !!x);
}

/** What a list and a search can both be narrowed by. */
export type Narrowing = Pick<
  BooksQuery,
  'author' | 'shelf' | 'whose' | 'sharedBy' | 'has' | 'lacks' | 'audience'
>;

/** A part of the address such as `pdf,audiobook`, as the formats it names. */
const formats = (list: string | undefined): BookFormat[] =>
  list ? [...new Set(list.split(',') as BookFormat[])] : [];

/**
 * What narrows books (`b`) to one author, to one shelf, to one's own or the shared ones, to one person's, to those with
 * or without a format, or to those that only the viewer or everyone sees. All that is asked for must hold. It only ever
 * narrows what the person can see: a shelf they can't see has no books, like one that doesn't exist.
 */
export function narrowedTo(ctx: PersonCtx, q: Narrowing): Condition | null {
  const { sql } = ctx;
  const conds: Condition[] = [];
  if (q.author)
    conds.push(
      sql`exists(select 1 from book_authors ba where ba.book_id = b.id and ba.author_id = ${q.author}::uuid)`,
    );
  if (q.shelf)
    conds.push(sql`exists(select 1 from shelf_books sb join shelves s on s.id = sb.shelf_id
      where sb.book_id = b.id and s.id = ${q.shelf}::uuid and ${canSeeShelf(ctx, 's')} and ${showsOnShelf(ctx, 's', 'b')})`);
  if (q.whose) conds.push(q.whose === 'mine' ? ownBook(ctx, 'b') : sharedBook(ctx, 'b'));
  if (q.sharedBy) conds.push(sharedByPerson(ctx, 'b', q.sharedBy));
  for (const f of formats(q.has)) conds.push(hasFormat(ctx, f));
  for (const f of formats(q.lacks)) conds.push(sql`not ${hasFormat(ctx, f)}`);
  if (q.audience === 'everyone') conds.push(sharedBook(ctx, 'b'));
  // (Someone else's book that isn't shared isn't in the list to begin with.)
  if (q.audience === 'private') conds.push(sql`not ${sharedBook(ctx, 'b')}`);
  return allOf(ctx, conds);
}

const allOf = ({ sql }: Ctx, conds: Condition[]): Condition | null => {
  let all: Condition | null = null;
  for (const c of conds) all = all ? sql`${all} and ${c}` : c;
  return all;
};

/** A list by title. The id keeps books of the same title in one order. */
export const byTitle = ({ sql }: Ctx): Condition => sql`lower(b.sort_title), b.id`;

/** A series is read in its own order, unless another is asked for. */
const inSeriesOrder = (q: BookLettersQuery) => q.series !== undefined && !q.sort;

/** `among`: only the books (alias b) for which this holds too. */
function bookList(ctx: PersonCtx, q: BookLettersQuery, among?: Condition) {
  const { sql } = ctx;
  const conds: Condition[] = among ? [among] : [];
  if (q.q && q.q.trim()) {
    const like = `%${q.q.trim().replace(/[\\%_]/g, (m) => '\\' + m)}%`;
    conds.push(sql`(b.title ilike ${like} or b.series_name ilike ${like}
      or exists(select 1 from book_authors ba join authors a on a.id = ba.author_id
        where ba.book_id = b.id and a.name ilike ${like}))`);
  }
  if (q.series !== undefined)
    conds.push(
      sql`${seriesKey(ctx, sql`b.series_name`)} = ${seriesKey(ctx, sql`${q.series}::text`)}`,
    );
  const scope = narrowedTo(ctx, q);
  if (scope) conds.push(scope);
  const where = allOf(ctx, conds);
  const sort = inSeriesOrder(q)
    ? sql`b.series_index nulls last, lower(b.sort_title)`
    : q.sort === 'added'
      ? sql`${addedAt(ctx)} desc, b.sort_title`
      : q.sort === 'author'
        ? sql`(select a.sort_name from book_authors ba join authors a on a.id = ba.author_id
               where ba.book_id = b.id order by ba.position, a.id limit 1) nulls last, lower(b.sort_title)`
        : q.sort === 'opened'
          ? sql`(select max(p.updated_at) from progress p join editions e on e.id = p.edition_id
                 where e.book_id = b.id and ${ownPlace(ctx, 'p')} and ${partOfBook(ctx, 'e', 'b')}) desc nulls last, ${addedAt(ctx)} desc, b.sort_title`
          : null;
  const order = sort ? sql`${sort}, b.id` : byTitle(ctx);
  const visible = sql`${inLibrary(ctx, 'b')} ${where ? sql`and ${where}` : sql``}`;
  return { where, order, visible };
}

/** `among`: only the books (alias b) for which this holds too. `first`: an order, when the query has none. */
export async function listBooks(
  ctx: PersonCtx,
  q: BooksQuery,
  { among, first }: { among?: Condition; first?: Condition } = {},
): Promise<{ items: BookSummary[]; total: number }> {
  const { sql } = ctx;
  const { where, order: usual, visible } = bookList(ctx, q, among);
  const order = first && !q.sort ? first : usual;
  const limit = Number(q.limit ?? 50);
  const offset = Number(q.offset ?? 0);
  const rows = await summaryQuery(ctx, where, order, limit, offset);
  const [count] = await sql<
    { n: number }[]
  >`select count(*)::int as n from books b where ${visible}`;
  return { items: rows.map(summaryFromRow), total: count?.n ?? 0 };
}

/** Find jump positions using the same order and visibility as the paged list. */
export async function bookLetters(
  ctx: PersonCtx,
  q: BookLettersQuery,
): Promise<BookLettersResponse> {
  const { sql } = ctx;
  const { order, visible } = bookList(ctx, q);
  // (No letters to jump to in a series' own order.)
  const sort = inSeriesOrder(q) ? undefined : (q.sort ?? 'title');
  const fromAnother = sql`not ${ownBook(ctx, 'b')}`;
  if (sort !== 'title' && sort !== 'author') {
    const [row] = await sql<{ total: number; shared: boolean }[]>`
      select count(*)::int as total, coalesce(bool_or(${fromAnother}), false) as shared
      from books b where ${visible}`;
    return { total: row!.total, hasSharedBy: row!.shared, letters: [] };
  }
  const author =
    sort === 'author'
      ? sql`(select a.name from book_authors ba join authors a on a.id = ba.author_id
           where ba.book_id = b.id order by ba.position, a.id limit 1)`
      : sql`null`;
  const rows = await sql<{ sort_title: string; author: string | null; shared: boolean }[]>`
    select b.sort_title, ${author} as author, ${fromAnother} as shared
    from books b where ${visible} order by ${order}`;
  const letters = new Map<string, BookLettersResponse['letters'][number]>();
  let hasSharedBy = false;
  rows.forEach((row, offset) => {
    hasSharedBy ||= row.shared;
    const letter = bookListLetter(sort, row.sort_title, row.author);
    const entry = letters.get(letter);
    if (entry) entry.count++;
    else letters.set(letter, { letter, offset, count: 1 });
  });
  return { total: rows.length, hasSharedBy, letters: [...letters.values()] };
}

/** For needs_look rows (alias n): hide items about a book that is in the trash. */
export function notAboutTrashed(sql: postgres.Sql) {
  return sql`not exists (select 1 from books tb where tb.id in (n.book_id, n.candidate_book_id) and tb.deleted_at is not null)`;
}

/** From here on a book counts as finished. */
const FINISHED = 0.995;

/**
 * The viewer's place in each book they see and have opened, the last opened first. It's the one that `summaryQuery`
 * gives with a book, and `finished` is what keeps a book out of those to continue.
 */
export async function libraryPlaces(ctx: PersonCtx): Promise<LibraryPlace[]> {
  const { sql } = ctx;
  const rows = await sql<
    { id: string; kind: Edition['kind']; label: string; at: Date; fraction: number; f: number }[]
  >`
    select * from (
      select distinct on (b.id) b.id, e.kind, p.fraction, p.label, p.updated_at as at,
        max(p.fraction) over (partition by b.id) as f
      from progress p join editions e on e.id = p.edition_id join books b on b.id = e.book_id
      where ${ownPlace(ctx, 'p')} and ${inLibrary(ctx, 'b')} and ${partOfBook(ctx, 'e', 'b')}
        and ${countsAsBook(ctx, 'b')}
      order by b.id, p.updated_at desc) x
    order by at desc, id`;
  return rows.map((r) => ({
    bookId: r.id,
    kind: r.kind,
    fraction: Number(r.fraction),
    label: r.label,
    updatedAt: iso(r.at),
    finished: r.f >= FINISHED,
  }));
}

export async function libraryHome(ctx: PersonCtx): Promise<LibraryHome> {
  const { sql } = ctx;
  const cont = await sql<{ id: string }[]>`
    select b.id from books b
    join lateral (select max(p.updated_at) as at, max(p.fraction) as f from progress p join editions e on e.id = p.edition_id
                  where e.book_id = b.id and ${ownPlace(ctx, 'p')} and ${partOfBook(ctx, 'e', 'b')}
                    and ${countsAsBook(ctx, 'b')}) lp on lp.at is not null
    where lp.f < ${FINISHED} and ${inLibrary(ctx, 'b')}
    order by lp.at desc limit 10`;
  const continueBooks = await summariesByIds(
    ctx,
    cont.map((r) => r.id),
  );
  const recent = await summaryQuery(ctx, null, sql`${addedAt(ctx)} desc, b.sort_title`, 20);
  const [counts] = await sql<
    { total: number; own: number; trashed: number; others: boolean; series: boolean }[]
  >`
    select coalesce(bool_or(${inLibrary(ctx, 'b')} and btrim(b.series_name) <> ''), false) as series,
      count(*) filter (where ${inLibrary(ctx, 'b')})::int as total,
      count(*) filter (where ${inLibrary(ctx, 'b')} and ${ownBook(ctx, 'b')})::int as own,
      count(*) filter (where b.deleted_at is not null and ${ownBook(ctx, 'b')})::int as trashed,
      exists(select 1 from users u where u.id <> ${ctx.viewer.userId}::uuid and ${isHere(ctx, 'u')}) as others
    from books b`;
  const sharing = await sql<{ id: string; name: string; bookCount: number }[]>`
    select u.id, u.name, count(*)::int as "bookCount" from books b join users u on u.id = b.owner_id
    where ${inLibrary(ctx, 'b')} and ${sharedBook(ctx, 'b')} group by u.id order by lower(u.name), u.id`;
  const found = await sql<{ format: BookFormat }[]>`
    select distinct ${formatOf(ctx)} as format from editions e join books b on b.id = e.book_id
      where ${inLibrary(ctx, 'b')} and ${givesFormat(ctx)}
    union all
    select 'readalong' where exists(select 1 from books b where ${inLibrary(ctx, 'b')} and ${readsAlong(ctx)})`;
  // Also of finished books, which aren't among those to continue.
  const [read] = await sql<{ any: boolean }[]>`
    select exists(select 1 from progress p join editions e on e.id = p.edition_id join books b on b.id = e.book_id
      where ${ownPlace(ctx, 'p')} and ${inLibrary(ctx, 'b')} and ${partOfBook(ctx, 'e', 'b')} and ${countsAsBook(ctx, 'b')}) as any`;
  const [needs] = await sql<{ n: number }[]>`
    select count(*)::int as n from needs_look n where n.status = 'open' and ${ownNeedsLook(ctx, 'n')} and ${notAboutTrashed(sql)}`;
  return {
    continue: continueBooks,
    recentlyAdded: recent.map(summaryFromRow),
    total: counts?.total ?? 0,
    needsLookCount: needs?.n ?? 0,
    trashCount: counts?.trashed ?? 0,
    ownCount: counts?.own ?? 0,
    sharing: [...sharing],
    hasOtherPeople: counts?.others ?? false,
    formats: BookFormat.options.filter((f) => found.some((x) => x.format === f)),
    hasProgress: read?.any ?? false,
    hasSeries: counts?.series ?? false,
  };
}

interface EditionRow {
  id: string;
  book_id: string;
  kind: 'ebook' | 'audiobook';
  format: Edition['format'];
  title: string;
  narrators: string[];
  duration_ms: number | null;
  size_bytes: number;
  page_count: number | null;
  spine: SpineEntry[];
  chapters: AudioChapter[];
  provenance: StoredProvenance | null;
  source_edition_id: string | null;
  version: number;
  extent: EditionExtent;
  was_book: boolean;
  preferred: boolean;
  has_transcript: boolean;
  hidden: boolean;
  hidden_by_owner: boolean;
  added_by: Sharer | null;
  yours: boolean;
  offered: boolean;
  created_at: Date;
  files: {
    id: string;
    name: string;
    size_bytes: number;
    mime: string;
    title: string | null;
    start_ms: number | null;
    duration_ms: number | null;
    provenance: StoredProvenance | null;
    chapters: StoredChapter[] | null;
    replaced: boolean;
  }[];
  progress: {
    locator: Progress['locator'];
    fraction: number;
    label: string;
    updated_at: string;
    device: string | null;
  } | null;
}

export function progressFromRow(
  editionId: string,
  p: NonNullable<EditionRow['progress']>,
): Progress {
  const out: Progress = {
    editionId,
    locator: p.locator,
    fraction: Number(p.fraction),
    label: p.label,
    updatedAt: iso(p.updated_at),
  };
  if (p.device) out.device = p.device;
  return out;
}

const NARRATION_PROVIDERS = new Set(['elevenlabs', 'fish', 'microsoft']);

export function editionFromRow(r: EditionRow): Edition {
  const fileOut = (f: EditionRow['files'][number]) => ({
    id: f.id,
    name: f.name,
    sizeBytes: Number(f.size_bytes),
    mime: f.mime,
    url: `${API}/files/${f.id}`,
  });
  const current = (r.files ?? []).filter((f) => !f.replaced);
  const replaced = (r.files ?? []).filter((f) => f.replaced);
  const e: Edition = {
    id: r.id,
    bookId: r.book_id,
    kind: r.kind,
    format: r.format,
    title: r.title,
    narrators: r.narrators ?? [],
    sizeBytes: Number(r.size_bytes),
    files: current.map(fileOut),
    version: r.version ?? 1,
  };
  if (r.duration_ms != null) e.durationMs = Number(r.duration_ms);
  if (r.page_count != null) e.pageCount = r.page_count;
  if (r.created_at) e.addedAt = iso(r.created_at);
  if (r.progress) e.progress = progressFromRow(r.id, r.progress);
  const p = r.provenance;
  if (p?.model && p.voiceName && p.provider && NARRATION_PROVIDERS.has(p.provider))
    // Apps from before provenance label AI narrations from `narration`.
    e.narration = {
      provider: p.provider as 'elevenlabs',
      model: p.model,
      voice: p.voice ?? '',
      voiceName: p.voiceName,
    };
  if (p) e.provenance = p;
  if (r.source_edition_id) e.sourceEditionId = r.source_edition_id;
  if (r.extent !== 'full') e.extent = r.extent;
  if (r.was_book) e.wasBook = true;
  if (r.preferred) e.preferred = true;
  if (r.has_transcript) e.hasTranscript = true;
  if (r.hidden) e.hidden = true;
  if (r.hidden_by_owner) e.hiddenByOwner = true;
  if (r.added_by) e.addedBy = r.added_by;
  if (r.yours) e.yours = true;
  if (r.offered) e.shared = true;
  if (replaced.length) e.replacedFiles = replaced.map(fileOut);
  if (r.kind === 'audiobook' && current.some((f) => f.provenance)) {
    e.segments = current.map((f, i) => ({
      index: i,
      fileId: f.id,
      title: f.title ?? `Part ${i + 1}`,
      startMs: Number(f.start_ms ?? 0),
      durationMs: Number(f.duration_ms ?? 0),
      ...(f.provenance ? { provenance: f.provenance } : {}),
    }));
  }
  return e;
}

/**
 * Editions with the viewer's place in each, and which they chose. `where` says which, and that the viewer may see them.
 * (Files added in one go have one time: by id then, so that the same book always has the same list.)
 */
async function editionRows(ctx: PersonCtx, where: Condition): Promise<EditionRow[]> {
  const { sql } = ctx;
  return sql<EditionRow[]>`
    select e.id, e.book_id, e.kind, e.format, e.title, e.narrators, e.duration_ms, e.size_bytes, e.page_count, e.spine, e.chapters,
      e.provenance, e.version, e.extent,
      case when not exists (select 1 from editions se where se.id = e.source_edition_id and se.book_id = e.book_id
        and not ${showsEdition(ctx, 'se')}) then e.source_edition_id end as source_edition_id, e.was_book is not null as was_book, e.created_at,
      exists (select 1 from user_books ub where ub.book_id = b.id and ${ownChoice(ctx, 'ub')}
        and e.id in (ub.preferred_ebook_id, ub.preferred_audiobook_id)) as preferred,
      exists (select 1 from derived_items d where d.kind = 'transcript' and d.scope->>'editionId' = e.id::text) as has_transcript,
      ${hidByViewer(ctx, 'e')} as hidden, ${hidByOwner(ctx, 'e')} as hidden_by_owner,
      case when not ${followsBook(ctx, 'e')} and not ${addedByViewer(ctx, 'e')} then ${nameOf(ctx, sql`e.added_by`)} end as added_by,
      ${addedByViewer(ctx, 'e')} as yours, ${offeredByAdder(ctx, 'e')} as offered,
      coalesce((select json_agg(json_build_object('id', f.id, 'name', f.name, 'size_bytes', f.size_bytes, 'mime', f.mime,
                  'title', f.title, 'start_ms', f.start_ms, 'duration_ms', f.duration_ms, 'provenance', f.provenance,
                  'chapters', f.chapters, 'replaced', f.replaced_at is not null)
                order by f.replaced_at nulls first, f.track_index, f.name, f.id) from files f
                where f.edition_id = e.id and ${showsFile(ctx, 'f', 'e', 'b')}), '[]'::json) as files,
      (select row_to_json(x) from (select p.locator, p.fraction, p.label, p.updated_at, p.device
        from progress p where p.edition_id = e.id and ${ownPlace(ctx, 'p')}) x) as progress
    from editions e join books b on b.id = e.book_id where ${where}
    order by case e.kind when 'ebook' then 0 else 1 end, e.created_at, e.id`;
}

/** For whoever shares books: the files of their own in each that others see then, and whether the apps open them. */
export async function filesForOthers(
  ctx: PersonCtx,
  bookIds: string[],
): Promise<Map<string, SeenFile[]>> {
  const out = new Map<string, SeenFile[]>();
  if (!bookIds.length) return out;
  const rows = await editionRows(
    ctx,
    ctx.sql`e.book_id = any(${bookIds}::uuid[]) and ${inLibrary(ctx, 'b')} and ${fillsBook(ctx, 'e')}`,
  );
  for (const row of rows) {
    const e = editionFromRow(row);
    const files = out.get(row.book_id) ?? [];
    files.push({
      id: e.id,
      title: e.title,
      // (What kind of file it is, also for an excerpt, which otherwise goes by its title.)
      label: editionName({ ...e, extent: 'full' }),
      kind: e.kind,
      opens: canBeOpened(e),
    });
    out.set(row.book_id, files);
  }
  // A transcript or read-along goes with its audiobook.
  const byId = new Map([...out.values()].flat().map((f) => [f.id, f]));
  for (const { kind, sources } of await madeForFiles(ctx, bookIds, new Set(byId.keys()))) {
    const of = byId.get(sources[0]!)!;
    if (kind === TRANSCRIPT) of.transcript = true;
    else of.readAlong = true;
  }
  return out;
}

/**
 * The transcripts and read-alongs that whoever gets these files gets too: those made only from them. Each with the
 * files it's made from, the audiobook first.
 */
async function madeForFiles(ctx: PersonCtx, bookIds: string[], files: Set<string>) {
  const rows = await ctx.sql<{ kind: string; sources: string[] }[]>`
    select kind, sources from derived_items
    where book_id = any(${bookIds}::uuid[]) and kind in (${TRANSCRIPT}, ${READ_ALONG})`;
  return rows.filter((r) => r.sources.length && r.sources.every((s) => files.has(s)));
}

/**
 * What others get along with one file of a book when they get to see it: a transcript or read-along of it that needs
 * nothing else that they don't have.
 */
export async function alongWithFile(ctx: PersonCtx, bookId: string, editionId: string) {
  const rows = await ctx.sql<{ id: string }[]>`
    select e.id from editions e
    where e.book_id = ${bookId}::uuid and (e.id = ${editionId}::uuid or ${openToAll(ctx, 'e')})`;
  const made = (await madeForFiles(ctx, [bookId], new Set(rows.map((r) => r.id)))).filter((r) =>
    r.sources.includes(editionId),
  );
  return {
    ...(made.some((r) => r.kind === TRANSCRIPT) ? { transcript: true } : {}),
    ...(made.some((r) => r.kind === READ_ALONG) ? { readAlong: true } : {}),
  };
}

/** The editions of a book in the library. */
export const editionsOfBook = (ctx: PersonCtx, bookId: string): Promise<EditionRow[]> =>
  editionRows(
    ctx,
    ctx.sql`e.book_id = ${bookId}::uuid and ${inLibrary(ctx, 'b')} and ${showsEdition(ctx, 'e')}`,
  );

/** One edition, also of a book in the trash (openEdition in access.ts says why). */
export async function getEdition(ctx: PersonCtx, id: string): Promise<Edition> {
  const rows = await editionRows(
    ctx,
    ctx.sql`e.id = ${id}::uuid and ${canSeeBook(ctx, 'b')} and ${showsEdition(ctx, 'e')}`,
  );
  if (!rows[0]) throw notFound('Edition not found.');
  return editionFromRow(rows[0]);
}

/** An audiobook's own chapter list, for one that belongs to this book. */
export async function audiobookChapters(
  ctx: PersonCtx,
  bookId: string,
  editionId: string,
): Promise<{ chapters: StoredChapter[]; durationMs: number; hasText: boolean } | null> {
  const [e] = await ctx.sql<{ chapters: StoredChapter[] | null; dur: number; has_text: boolean }[]>`
    select e.chapters, coalesce(e.duration_ms, 0)::float8 as dur,
      exists (select 1 from text_segments s where s.edition_id = e.id) as has_text
    from editions e where e.id = ${editionId}::uuid and e.book_id = ${bookId}::uuid and e.kind = 'audiobook'
      and ${editionInLibrary(ctx, 'e')}`;
  return e ? { chapters: e.chapters ?? [], durationMs: e.dur, hasText: e.has_text } : null;
}

/**
 * Of these editions, the excerpts and adaptations whose places don't line up with the reader's place
 * in the book (none when the book has nothing else).
 */
export async function apartFromBook(ctx: PersonCtx, ids: string[]): Promise<Map<string, string>> {
  const rows = await ctx.sql<{ id: string; extent: string }[]>`
    select e.id, e.extent from editions e where e.id = any(${ids}::uuid[]) and ${editionInLibrary(ctx, 'e')}
      and not ${countsAsBook(ctx)}`;
  return new Map(rows.map((r) => [r.id, r.extent]));
}

/** An edition's table of contents. */
export async function editionToc(ctx: PersonCtx, id: string): Promise<TocResponse['items']> {
  await openEdition(ctx, id);
  const [e] = await ctx.sql<
    { toc: TocResponse['items'] | null }[]
  >`select toc from editions where id = ${id}::uuid`;
  return e?.toc ?? [];
}

/**
 * The edition of each kind that Read and Listen open: the viewer's pick, else the one with the most
 * recent place, else the first. Only editions the apps can open count (EPUB and PDF ebooks, audiobooks with
 * audio). An EPUB comes before a PDF, which can't fit its text to the screen, and recorded audiobooks come
 * before AI narrations. Excerpts and adaptations open only when the viewer
 * picked one or there's nothing else of that kind.
 */
export function choosePreferred(editions: Edition[]): { ebook?: string; audiobook?: string } {
  const pick = (kind: 'ebook' | 'audiobook') => {
    const all = editions.filter((e) => e.kind === kind && inViewersBook(e) && canBeOpened(e));
    const picked = all.find((e) => e.preferred);
    if (picked) return picked.id;
    const full = all.filter((e) => !e.extent);
    const open = full.length ? full : all;
    const byPlace = [...open]
      .filter((e) => e.progress)
      .sort((a, b) => (a.progress!.updatedAt < b.progress!.updatedAt ? 1 : -1));
    return (
      byPlace[0] ??
      (kind === 'ebook'
        ? (open.find((e) => e.format === 'epub') ?? open[0])
        : (open.find((e) => !e.narration && !e.provenance?.model) ?? open[open.length - 1]))
    )?.id;
  };
  const out: { ebook?: string; audiobook?: string } = {};
  const eb = pick('ebook');
  const au = pick('audiobook');
  if (eb) out.ebook = eb;
  if (au) out.audiobook = au;
  return out;
}

/**
 * A book's summaries, notes and the rest: the viewer's own and what goes with its files, and apart from them what
 * others shared, which apps from before would take for the viewer's own.
 */
async function studyMaterial(ctx: PersonCtx, id: string) {
  const { items, shared } = apartShared(await derivedForBook(ctx, id));
  return { derived: items, ...(shared.length ? { sharedDerived: shared } : {}) };
}

export async function bookDetail(ctx: PersonCtx, id: string): Promise<BookDetail> {
  const { sql } = ctx;
  const [summary] = await summariesByIds(ctx, [id]);
  if (!summary) throw notFound('Book not found.');
  const [b] = await sql<
    {
      description: string | null;
      tags: string[];
    }[]
  >`
    select b.description, b.tags
    from books b where b.id = ${id}::uuid`;
  const eds = await editionsOfBook(ctx, id);
  const editions = eds.map(editionFromRow);
  const shelves = await sql<{ id: string; name: string; shared: boolean }[]>`
    select s.id, s.name, ${sharedShelf(ctx, 's')} as shared
    from shelf_books sb join shelves s on s.id = sb.shelf_id join books b on b.id = sb.book_id
    where b.id = ${id}::uuid and ${canSeeShelf(ctx, 's')} and ${showsOnShelf(ctx, 's', 'b')} order by s.name, s.id`;
  const shelfNames = (shared: boolean) =>
    shelves.filter((s) => s.shared === shared).map(({ id, name }) => ({ id, name }));
  // (Both apps open a deck to make a first card in. Until there is one, the book's own id stands for it: `getDeck` in
  // study.ts. Looking at a book changes nothing.)
  const deckId = (await ownDeckOf(ctx, id)) ?? id;
  const counts = (await deckCounts(ctx, [deckId])).get(deckId) ?? {
    total: 0,
    due: 0,
    new: 0,
    suspended: 0,
  };

  const preferred = choosePreferred(editions);
  const placeOf = (id?: string) => editions.find((e) => e.id === id)?.progress;
  const reading = placeOf(preferred.ebook);
  const listening = placeOf(preferred.audiobook);
  const apart = new Set(editions.filter((e) => !inViewersBook(e)).map((e) => e.id));
  const readAlongs = (await readAlongsForBook(ctx, id)).filter(
    (r) => !apart.has(r.audioEditionId) && !apart.has(r.ebookEditionId),
  );
  const readAlong =
    readAlongs.find(
      (r) => r.audioEditionId === preferred.audiobook && r.ebookEditionId === preferred.ebook,
    ) ??
    readAlongs.find((r) => r.ebookEditionId === preferred.ebook) ??
    readAlongs.find((r) => r.audioEditionId === preferred.audiobook) ??
    readAlongs[0] ??
    null;
  const furthest = Math.max(
    0,
    ...editionsThatCount(editions).map((e) => e.progress?.fraction ?? 0),
  );

  const detail: BookDetail = {
    ...summary,
    editions,
    tags: b?.tags ?? [],
    shelves: shelfNames(false),
    sharedShelves: shelfNames(true),
    deck: { id: deckId, total: counts.total, due: counts.due, new: counts.new },
    jobs: await activeJobsForBook(ctx, id),
    readAlong,
    preferred,
    readAlongs,
    ...(await studyMaterial(ctx, id)),
    furthest,
  };
  if (b?.description) detail.description = b.description;
  if (reading) detail.reading = reading;
  if (listening) detail.listening = listening;

  const ebookRow = eds.find((e) => e.id === reading?.editionId);
  const audioRow = eds.find((e) => e.id === listening?.editionId);
  // Places only line up between two editions of the full book.
  if (reading && listening && ebookRow?.extent === 'full' && audioRow?.extent === 'full') {
    const lengths = async (href: string) =>
      (
        await ctx.sql<{ n: number }[]>`
          select length(text) as n from text_segments
          where edition_id = ${ebookRow.id}::uuid and spine_href = ${href} order by para`
      ).map((r) => r.n);
    const { href, para } = reading.locator;
    const jump = computeJump({
      reading: {
        ...reading,
        updatedAt: new Date(reading.updatedAt),
        // (Older apps don't say the paragraph.)
        ...(href && para !== undefined && { within: textBefore(await lengths(href), para) }),
      },
      listening: { ...listening, updatedAt: new Date(listening.updatedAt) },
      ebook: { id: ebookRow.id, spine: ebookRow.spine ?? [] },
      audiobook: {
        id: audioRow.id,
        durationMs: Number(audioRow.duration_ms ?? 0),
        chapters: audioRow.chapters ?? [],
      },
    });
    if (jump) {
      const { at, ...hint } = jump;
      detail.jump = hint;
      if (at)
        detail.jump.place = {
          editionId: ebookRow.id,
          href: at.href,
          para: paragraphAt(await lengths(at.href), at.within),
        };
    }
  }
  return detail;
}

/** The furthest place reached in a book, 0..1. Excerpts and adaptations don't count. */
export async function furthestInBook(ctx: PersonCtx, id: string): Promise<number> {
  const [r] = await ctx.sql<{ f: number | null }[]>`
    select max(p.fraction) as f from progress p join editions e on e.id = p.edition_id
    where e.book_id = ${id}::uuid and ${ownPlace(ctx, 'p')} and ${editionInLibrary(ctx, 'e')}
      and ${partOfBook(ctx, 'e')} and ${countsAsBook(ctx)}`;
  return Number(r?.f ?? 0);
}

/** What is in these books, for whoever shares them: every edition the viewer sees, and whether it's hidden from others. */
export async function whatIsHidden(
  ctx: PersonCtx,
  bookIds: string[],
): Promise<Map<string, { id: string; title: string; hidden: boolean }[]>> {
  const rows = await ctx.sql<{ book_id: string; id: string; title: string; hidden: boolean }[]>`
    select e.book_id, e.id, e.title, e.hidden_at is not null as hidden from editions e
    where e.book_id = any(${bookIds}::uuid[]) and ${showsEdition(ctx, 'e')} order by e.created_at, e.id`;
  const out = new Map<string, { id: string; title: string; hidden: boolean }[]>();
  for (const { book_id, ...e } of rows) out.set(book_id, [...(out.get(book_id) ?? []), e]);
  return out;
}

/**
 * What a question about these books was about: when any of it is different later, the answer to it doesn't count any
 * more (effects.ts, mcp/agree.ts). It has only what the viewer sees, also in their trash, so that it says nothing of the
 * rest. `access_version` goes up with every change of who sees it, so a change that was taken back counts too.
 */
export async function stateOfBooks(ctx: PersonCtx, ids: string[]): Promise<Map<string, string>> {
  const rows = await ctx.sql<{ id: string }[]>`
    select b.id, b.title, b.owner_id, b.shared_at is not null as shared, b.deleted_at::text as trashed,
      b.access_version,
      array(select concat_ws(' ', e.id, e.access_version, e.shared_at is not null, e.hidden_at is not null,
          (select md5(string_agg(concat_ws(' ', f.id, f.replaced_at is not null), ',' order by f.id))
            from files f where f.edition_id = e.id and ${showsFile(ctx, 'f', 'e', 'b')}))
        from editions e where e.book_id = b.id and ${showsEdition(ctx, 'e')} order by e.id) as editions,
      array(select concat_ws(' ', i.id, i.access_version, (select string_agg(v.id::text, ' ' order by v.version) from derived_versions v where v.item_id = i.id))
        from derived_items i where i.book_id = b.id and ${showsDerived(ctx, 'i')} order by i.id) as items
    from books b where b.id = any(${ids}::uuid[]) and ${canSeeBook(ctx, 'b')} order by b.id`;
  return new Map(rows.map((r) => [r.id, JSON.stringify(r)]));
}

/** What moves on when who sees an edition changes, or who sees the book it's in, also when that was taken back. */
export async function accessVersions({ sql }: PersonCtx, editionId: string): Promise<number[]> {
  const [r] = await sql<{ versions: number[] }[]>`
    select array[b.access_version, e.access_version] as versions
    from editions e join books b on b.id = e.book_id where e.id = ${editionId}::uuid`;
  return r!.versions;
}
