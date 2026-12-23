import type { SearchResult } from '@carrel/shared';
import type { PersonCtx } from './context.js';
import { editionInLibrary, inLibrary, partOfBook } from './access.js';
import { summariesByIds } from './books.js';

const START = '\u0001';
const STOP = '\u0002';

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

export async function search(
  ctx: PersonCtx,
  q: string,
  opts: { bookId?: string; limit?: number; offset?: number; transcripts?: boolean } = {},
): Promise<SearchResult> {
  const { sql } = ctx;
  const query = q.trim();
  const limit = opts.limit ?? 20;
  const offset = opts.offset ?? 0;
  if (!query) return { books: [], passages: [], passageTotalsByBook: [] };

  // Books by title/author: substring or trigram similarity.
  let books: SearchResult['books'] = [];
  if (!opts.bookId) {
    const like = `%${query.replace(/[\\%_]/g, (m) => '\\' + m)}%`;
    const ids = await sql<{ id: string }[]>`
      select b.id, greatest(
          similarity(b.title, ${query}), word_similarity(${query}, b.title),
          coalesce((select max(greatest(similarity(a.name, ${query}), word_similarity(${query}, a.name)))
                    from book_authors ba join authors a on a.id = ba.author_id where ba.book_id = b.id), 0),
          case when b.title ilike ${like} then 1 else 0 end) as score
      from books b
      where ${inLibrary(ctx, 'b')} and (b.title ilike ${like}
         or b.title % ${query} or ${query} <% b.title
         or exists (select 1 from book_authors ba join authors a on a.id = ba.author_id
                    where ba.book_id = b.id and (a.name ilike ${like} or a.name % ${query} or ${query} <% a.name)))
      order by score desc, b.sort_title
      limit 20`;
    books = await summariesByIds(
      ctx,
      ids.map((r) => r.id),
    );
  }

  const bookFilter = opts.bookId ? sql`and e.book_id = ${opts.bookId}::uuid` : sql``;
  // Only passages the viewer can open, and none of a file they hid.
  const visible = sql`and ${editionInLibrary(ctx, 'e')} and ${partOfBook(ctx, 'e')}
    ${opts.transcripts ? sql`` : sql`and s.start_ms is null`}`;
  const passages = await sql<
    {
      book_id: string;
      book_title: string;
      edition_id: string;
      chapter_label: string;
      spine_href: string;
      para: number;
      start_ms: number | null;
      snippet: string;
    }[]
  >`
    with q as (select websearch_to_tsquery('english', ${query}) as tsq),
    hits as (
      select s.id, s.edition_id, s.spine_index, s.spine_href, s.para, s.chapter_label, s.text, s.start_ms, e.book_id,
             ts_rank_cd(s.tsv, q.tsq) as rank
      from text_segments s join editions e on e.id = s.edition_id, q
      where s.tsv @@ q.tsq ${bookFilter} ${visible}
      order by ${opts.bookId ? sql`s.spine_index, s.para` : sql`rank desc, s.edition_id, s.spine_index, s.para`}
      limit ${limit} offset ${offset}
    )
    select h.book_id, b.title as book_title, h.edition_id, h.chapter_label, h.spine_href, h.para, h.start_ms,
      ts_headline('english', h.text, q.tsq,
        ${`StartSel=${START}, StopSel=${STOP}, MaxWords=35, MinWords=15, ShortWord=2, MaxFragments=1, FragmentDelimiter=" … "`}) as snippet
    from hits h join books b on b.id = h.book_id, q
    order by ${opts.bookId ? sql`h.spine_index, h.para` : sql`h.rank desc, h.edition_id, h.spine_index, h.para`}`;

  const totals = await sql<{ book_id: string; total: number }[]>`
    select e.book_id, count(*)::int as total
    from text_segments s join editions e on e.id = s.edition_id
    where s.tsv @@ websearch_to_tsquery('english', ${query}) ${bookFilter} ${visible}
    group by e.book_id order by total desc`;

  return {
    books,
    passages: passages.map((p) => ({
      bookId: p.book_id,
      bookTitle: p.book_title,
      editionId: p.edition_id,
      chapterLabel: p.chapter_label,
      href: p.spine_href,
      snippet: markSnippet(p.snippet),
      para: p.para,
      ...(p.start_ms != null ? { audioMs: Number(p.start_ms) } : {}),
    })),
    passageTotalsByBook: totals.map((t) => ({ bookId: t.book_id, total: t.total })),
  };
}
