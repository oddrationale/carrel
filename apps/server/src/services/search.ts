import {
  PASSAGE_BOOK_PAGE_SIZE,
  type BooksQuery,
  type BookSummary,
  type SearchBooksQuery,
  type SearchResult,
  type Series,
} from '@carrel/shared';
import type { PersonCtx } from './context.js';
import { editionInLibrary, inLibrary, partOfBook } from './access.js';
import { isPagesLabel, pageOf } from '../lib/pdf-pages.js';
import {
  listBooks,
  narrowedTo,
  seriesKey,
  summariesByIds,
  summaryFromRow,
  summaryQuery,
  type Narrowing,
  type SummaryRow,
} from './books.js';

const START = '\u0001';
const STOP = '\u0002';

const seriesMatch = (ctx: PersonCtx, query: string, like: string) =>
  ctx.sql`(b.series_name ilike ${like} or b.series_name % ${query} or ${query} <% b.series_name)`;

function bookMatch(ctx: PersonCtx, query: string, like: string) {
  return ctx.sql`${inLibrary(ctx, 'b')} and (b.title ilike ${like}
    or b.title % ${query} or ${query} <% b.title
    or ${seriesMatch(ctx, query, like)}
    or exists (select 1 from book_authors ba join authors a on a.id = ba.author_id
               where ba.book_id = b.id and (a.name ilike ${like} or a.name % ${query} or ${query} <% a.name)))`;
}

/**
 * For a search of part of the library, such as a shelf or the PDFs: those books, found once. Text and transcripts are
 * matched among them, so that hits, totals and pages are all counted after narrowing.
 */
function scopeOf(ctx: PersonCtx, q: Narrowing) {
  const { sql } = ctx;
  const narrowed = narrowedTo(ctx, q);
  if (!narrowed) return { books: sql``, book: sql``, edition: sql`` };
  return {
    books: sql`scope as materialized (select b.id from books b where ${inLibrary(ctx, 'b')} and ${narrowed}),`,
    book: sql`and b.id in (select id from scope)`,
    edition: sql`and e.book_id in (select id from scope)`,
  };
}

/** How well they match, 1 at best. */
function bookScore({ sql }: PersonCtx, query: string, like: string) {
  return sql`greatest(
    similarity(b.title, ${query}), word_similarity(${query}, b.title),
    coalesce((select max(greatest(similarity(a.name, ${query}), word_similarity(${query}, a.name)))
              from book_authors ba join authors a on a.id = ba.author_id where ba.book_id = b.id), 0),
    case when b.title ilike ${like} or b.series_name ilike ${like} then 1 else 0 end)`;
}

const likeQuery = (query: string) => `%${query.replace(/[\\%_]/g, (m) => '\\' + m)}%`;

/** Where a passage is, for people: its chapter, and in a PDF its page. */
function whereIs(chapter: string, href: string) {
  const page = pageOf(href);
  if (!page) return chapter;
  return isPagesLabel(chapter) ? `Page ${page}` : `${chapter} · Page ${page}`;
}

/** Visibility for text and transcript hits, including the editions this viewer has hidden. */
function passageVisible(ctx: PersonCtx, transcripts: boolean) {
  return ctx.sql`${editionInLibrary(ctx, 'e')} and ${partOfBook(ctx, 'e')}
    ${transcripts ? ctx.sql`` : ctx.sql`and s.start_ms is null`}`;
}

/** Every book matched by search, with no snippets and one summary per book. */
export async function searchBooks(
  ctx: PersonCtx,
  options: SearchBooksQuery,
): Promise<{ items: BookSummary[]; total: number }> {
  const { sql } = ctx;
  const q = options.q.trim();
  if (!q) return { items: [], total: 0 };
  const summaries = summaryQuery(
    ctx,
    sql`b.id in (select id from matches)`,
    sql`lower(b.sort_title), b.id`,
    Number(options.limit ?? 60),
    Number(options.offset ?? 0),
  );
  const scope = scopeOf(ctx, options);
  const [result] = await sql<{ items: SummaryRow[]; total: number }[]>`
    with ${scope.books} matches as materialized (
      select b.id from books b where ${bookMatch(ctx, q, likeQuery(q))} ${scope.book}
      union
      select e.book_id from text_segments s join editions e on e.id = s.edition_id
      where s.tsv @@ websearch_to_tsquery('english', ${q})
        and ${passageVisible(ctx, options.transcripts === 'true')} ${scope.edition}
    )
    select (select count(*)::int from matches) as total,
      coalesce((select json_agg(s order by lower(s.sort_title), s.id) from (${summaries}) s), '[]'::json) as items`;
  return { items: result!.items.map(summaryFromRow), total: result!.total };
}

/** All the books that `search` finds by title or author, in its order unless another is asked for, and page by page. */
export function listFound(ctx: PersonCtx, { q = '', ...rest }: BooksQuery) {
  const query = q.trim();
  if (!query) return listBooks(ctx, rest);
  const like = likeQuery(query);
  return listBooks(ctx, rest, {
    among: bookMatch(ctx, query, like),
    first: ctx.sql`${bookScore(ctx, query, like)} desc, b.sort_title, b.id`,
  });
}

/** How many books `booksByTitle` answers for a title. */
const NEAR = 5;

/**
 * For each title, the books with it in theirs, or else some that come near: also when what was asked for has more in
 * it than the title, such as the author.
 */
export async function booksByTitle(
  ctx: PersonCtx,
  titles: string[],
  only: Narrowing = {},
): Promise<{ title: string; found: boolean; books: BookSummary[] }[]> {
  const narrowed = narrowedTo(ctx, only);
  const rows = await ctx.sql<{ n: number; id: string; found: boolean }[]>`
    select t.n::int, m.id, m.found
    from unnest(${titles}::text[], ${titles.map(likeQuery)}::text[]) with ordinality as t(title, has, n)
    cross join lateral (
      select b.id, b.title ilike t.has as found, similarity(b.title, t.title) as score
      from books b
      where ${inLibrary(ctx, 'b')} ${narrowed ? ctx.sql`and ${narrowed}` : ctx.sql``}
        and (b.title ilike t.has or b.title % t.title or b.title <% t.title)
      order by found desc, score desc, b.sort_title, b.id limit ${NEAR}
    ) m
    order by t.n, m.found desc, m.score desc`;
  const books = new Map(
    (await summariesByIds(ctx, [...new Set(rows.map((r) => r.id))])).map((b) => [b.id, b]),
  );
  return titles.map((title, i) => {
    const its = rows.filter((r) => r.n === i + 1);
    const found = its.some((r) => r.found);
    return {
      title,
      found,
      books: its.filter((r) => r.found === found).flatMap((r) => books.get(r.id) ?? []),
    };
  });
}

export function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** ts_headline output uses control-char markers; escape the text, then turn markers into <mark>. */
export function markSnippet(raw: string): string {
  // oxlint-disable-next-line no-control-regex -- strips stray control chars; \u0001/\u0002 are the markers
  return escapeHtml(raw.replace(/[\u0003-\u0008]/g, ''))
    .replaceAll(START, '<mark>')
    .replaceAll(STOP, '</mark>')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * The series whose names match and that have a book where one searches. Each counts all of its books, as opening it
 * shows them all.
 */
function seriesFound(
  ctx: PersonCtx,
  opts: { bookId?: string },
  query: string,
  like: string,
  inScope: ReturnType<typeof scopeOf>['book'],
) {
  const { sql } = ctx;
  const key = seriesKey(ctx, sql`b.series_name`);
  return sql`coalesce((select json_agg(json_build_object('name', s.name, 'bookCount', s.n) order by s.score desc, lower(s.name))
    from (
      select min(btrim(b.series_name)) as name, count(*)::int as n,
        max(word_similarity(${query}, b.series_name)) as score
      from books b
      where ${!opts.bookId} and ${inLibrary(ctx, 'b')} and ${key} in (
        select ${key} from books b where ${inLibrary(ctx, 'b')} and ${seriesMatch(ctx, query, like)} ${inScope})
      group by ${key} order by score desc, 1 limit 5) s), '[]'::json)`;
}

export async function search(
  ctx: PersonCtx,
  q: string,
  opts: {
    bookId?: string;
    limit?: number;
    offset?: number;
    passageBooksOffset?: number;
    transcripts?: boolean;
  } & Narrowing = {},
): Promise<SearchResult> {
  const { sql } = ctx;
  const query = q.trim();
  const limit = opts.limit ?? 20;
  const offset = opts.offset ?? 0;
  const wantPassageBooks = opts.passageBooksOffset != null;
  if (!query)
    return {
      books: [],
      passages: [],
      passageTotalsByBook: [],
      ...(wantPassageBooks ? { passageBooks: [] } : {}),
    };

  const like = likeQuery(query);
  const bookFilter = opts.bookId ? sql`and e.book_id = ${opts.bookId}::uuid` : sql``;
  // Inside one book and without transcripts, it's the Android app that asks, for the EPUB that is open. It would show
  // a PDF's passages in it, where they lead nowhere.
  const visible = sql`${passageVisible(ctx, !!opts.transcripts)}
    ${opts.bookId && !opts.transcripts ? sql`and e.format <> 'pdf'` : sql``}`;
  const scope = scopeOf(ctx, opts);
  const passageOrder = opts.bookId
    ? sql`spine_index, para, edition_id, id`
    : sql`rank desc, edition_id, spine_index, para, id`;
  const headlineOptions = `StartSel=${START}, StopSel=${STOP}, MaxWords=35, MinWords=15, ShortWord=2, MaxFragments=1, FragmentDelimiter=" … "`;
  const summaries = summaryQuery(
    ctx,
    sql`b.id in (select id from title_hits union select book_id from passage_books)`,
    sql`b.id`,
    20 + PASSAGE_BOOK_PAGE_SIZE,
  );

  // Scan matching text once. Only the requested passages need snippets, and only the displayed
  // books need summary rows. The counts cover every visible match, even when no passages are returned.
  const [result] = await sql<
    {
      books: SummaryRow[];
      passage_books: SummaryRow[];
      passages: {
        book_id: string;
        book_title: string;
        edition_id: string;
        chapter_label: string;
        spine_href: string;
        para: number;
        start_ms: number | null;
        snippet: string;
      }[];
      totals: { book_id: string; total: number }[];
      series: Series[];
    }[]
  >`
    with ${scope.books} q as (select websearch_to_tsquery('english', ${query}) as tsq),
    title_hits as materialized (
      select b.id, b.sort_title, ${bookScore(ctx, query, like)} as score
      from books b
      where ${!opts.bookId} and ${bookMatch(ctx, query, like)} ${scope.book}
      order by score desc, b.sort_title, b.id
      limit 20
    ),
    matched as materialized (
      select s.id, s.edition_id, s.spine_index, s.para, e.book_id,
             ${opts.bookId ? sql`0::real` : sql`ts_rank_cd(s.tsv, q.tsq)`} as rank
      from text_segments s join editions e on e.id = s.edition_id, q
      where s.tsv @@ q.tsq ${bookFilter} and ${visible} ${scope.edition}
    ),
    hits as materialized (
      select h.*, row_number() over (order by ${passageOrder}) as position
      from (
        select * from matched order by ${passageOrder} limit ${limit} offset ${offset}
      ) h
    ),
    totals as materialized (
      select book_id, count(*)::int as total from matched group by book_id
    ),
    passage_books as materialized (
      select t.book_id, h.first_hit, t.total
      from totals t
      left join (select book_id, min(position) as first_hit from hits group by book_id) h using (book_id)
      where ${wantPassageBooks && !opts.bookId}
      order by h.first_hit nulls last, t.total desc, t.book_id
      limit ${PASSAGE_BOOK_PAGE_SIZE} offset ${opts.passageBooksOffset ?? 0}
    ),
    summaries as materialized (${summaries})
    select
      coalesce((select json_agg(s order by h.score desc, h.sort_title, h.id)
        from summaries s join title_hits h using (id)), '[]'::json) as books,
      coalesce((select json_agg(s order by p.first_hit nulls last, p.total desc, p.book_id)
        from summaries s join passage_books p on p.book_id = s.id), '[]'::json) as passage_books,
      coalesce((select json_agg(to_jsonb(p) - 'position' order by p.position) from (
        select h.book_id, b.title as book_title, s.edition_id, s.chapter_label, s.spine_href,
          s.para, s.start_ms, h.position, ts_headline('english', s.text, q.tsq, ${headlineOptions}) as snippet
        from hits h join text_segments s on s.id = h.id join books b on b.id = h.book_id, q
      ) p), '[]'::json) as passages,
      coalesce((select json_agg(t order by t.total desc, t.book_id) from totals t), '[]'::json) as totals,
      ${seriesFound(ctx, opts, query, like, scope.book)} as series`;
  const { books, passage_books: passageBooks, passages, totals, series } = result!;

  return {
    ...(series.length ? { series } : {}),
    books: books.map(summaryFromRow),
    ...(wantPassageBooks ? { passageBooks: passageBooks.map(summaryFromRow) } : {}),
    passages: passages.map((p) => ({
      bookId: p.book_id,
      bookTitle: p.book_title,
      editionId: p.edition_id,
      chapterLabel: whereIs(p.chapter_label, p.spine_href),
      href: p.spine_href,
      snippet: markSnippet(p.snippet),
      para: p.para,
      ...(p.start_ms != null ? { audioMs: Number(p.start_ms) } : {}),
    })),
    passageTotalsByBook: totals.map((t) => ({ bookId: t.book_id, total: t.total })),
  };
}
