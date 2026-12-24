/**
 * Everything the lists of a person's library show, in one answer, for a copy on their phone. What isn't in it, the
 * phone takes for gone. So it's read as of one moment, and who sees what comes from the same conditions as every other
 * list (access.ts), with no filter of its own.
 */
import { createHash } from 'node:crypto';
import type { LibraryCatalog } from '@carrel/shared';
import type postgres from 'postgres';
import type { PersonCtx } from './context.js';
import { canSeeShelf, inLibrary, showsEdition, showsOnShelf } from './access.js';
import { byTitle, summaryFromRow, summaryQuery } from './books.js';
import { listShelves } from './catalog.js';

export async function libraryCatalog(ctx: PersonCtx): Promise<LibraryCatalog> {
  return (await ctx.sql.begin('isolation level repeatable read read only', (tx) =>
    readCatalog({ ...ctx, sql: tx as unknown as postgres.Sql }),
  )) as LibraryCatalog;
}

async function readCatalog(now: PersonCtx): Promise<LibraryCatalog> {
  const { sql } = now;
  // (Compiling the query, which Postgres does for one this long, takes most of a second. Running it takes a tenth of
  // that for thousands of books.)
  await sql`set local jit = off`;
  const rows = await summaryQuery(now, null, byTitle(now), null);
  const authors = await sql<{ id: string; name: string }[]>`
    select distinct on (b.id) b.id, a.sort_name as name
    from books b join book_authors ba on ba.book_id = b.id join authors a on a.id = ba.author_id
    where ${inLibrary(now, 'b')} order by b.id, ba.position, a.id`;
  const files = await sql<{ id: string; tag: string }[]>`
    select b.id, left(md5(string_agg(concat_ws(' ', e.id, e.version, f.all_of_it), ' ' order by e.id)), 8) as tag
    from books b join editions e on e.book_id = b.id
      left join (select edition_id, string_agg(id || ':' || size_bytes, ' ' order by id) as all_of_it
        from files where replaced_at is null group by edition_id) f on f.edition_id = e.id
    where ${inLibrary(now, 'b')} and ${showsEdition(now, 'e')} group by b.id`;
  const shelves = await listShelves(now);
  const places = await sql<{ shelf: string; ids: string[] }[]>`
    select s.id as shelf, array_agg(b.id order by ${byTitle(now)}) as ids
    from shelf_books sb join shelves s on s.id = sb.shelf_id join books b on b.id = sb.book_id
    where ${canSeeShelf(now, 's')} and ${showsOnShelf(now, 's', 'b')}
    group by s.id`;
  const sortNames = new Map(authors.map((a) => [a.id, a.name]));
  const filesTags = new Map(files.map((f) => [f.id, f.tag]));
  const on = new Map(places.map((p) => [p.shelf, p.ids]));
  return {
    books: rows.map((r) => {
      const book = summaryFromRow(r);
      delete book.progress;
      const authorSort = sortNames.get(r.id);
      const filesTag = filesTags.get(r.id) ?? '';
      return { ...book, ...(authorSort ? { authorSort } : {}), filesTag };
    }),
    shelves: shelves.map((s) => ({ ...s, bookIds: on.get(s.id) ?? [] })),
  };
}

/** What a catalog goes by: another one as soon as anything in it is different, also only who sees it. */
export const catalogTag = (catalog: LibraryCatalog): string =>
  `W/"${createHash('sha256').update(JSON.stringify(catalog)).digest('hex').slice(0, 32)}"`;
