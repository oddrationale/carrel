import path from 'node:path';
import type {
  BookDetail,
  CoverSize,
  NeedsLook,
  PatchBookRequest,
  Series,
  Sharer,
  Shelf,
  ShelvesResponse,
} from '@carrel/shared';
import type { AppCtx, Check, Ctx, PersonCtx } from './context.js';
import {
  audienceOfBook,
  audienceOfShelf,
  canChangeShelf,
  canSeeBook,
  canSeeShelf,
  editionInLibrary,
  changeBook,
  changeShelf,
  holdBook,
  holdShelf,
  inLibrary,
  madeByAnother,
  onlyMe,
  ownNeedsLook,
  ownShelf,
  sharedShelf,
  showsOnShelf,
  staysOnShelf,
  type ChangeShelf,
  type ShelfRef,
} from './access.js';
import { badRequest, conflict, notFound } from '../lib/http.js';
import {
  authorSortName,
  authorSurname,
  displayAuthorName,
  normalizeAuthorName,
  normalizeTitle,
  sortTitle,
} from '../lib/normalize.js';
import { bookDetail, notAboutTrashed, seriesKey } from './books.js';
import { removeEdition } from './editions.js';
import { movingFiles } from './file-moves.js';
import { keepOwn } from './keep-own.js';
import {
  absInLibrary,
  clearRemovedFolder,
  lockBooks,
  lockLooks,
  moveBookFolder,
  writeBookJson,
} from './library.js';
import { smallestCover } from './smallest-cover.js';
import { publish } from '../lib/events.js';
import { errorKind, log } from '../lib/log.js';
import { inQuotes } from '../lib/names.js';
import { joinBooks } from './move-editions.js';
import type postgres from 'postgres';

type Sql = postgres.Sql | postgres.TransactionSql;

/** Find or create an author by display name; returns id. */
export async function upsertAuthor(sql: Sql, rawName: string): Promise<string> {
  const name = displayAuthorName(rawName);
  const norm = normalizeAuthorName(name) || name.toLowerCase();
  const q = sql as postgres.Sql;
  const [row] = await q<{ id: string }[]>`
    insert into authors (name, sort_name, norm_name) values (${name}, ${authorSortName(name)}, ${norm})
    on conflict (norm_name) do update set norm_name = excluded.norm_name returning id`;
  return row!.id;
}

export async function setBookAuthors(sql: Sql, bookId: string, names: string[]): Promise<void> {
  const q = sql as postgres.Sql;
  await q`delete from book_authors where book_id = ${bookId}::uuid`;
  let pos = 0;
  const seen = new Set<string>();
  for (const n of names) {
    if (!n.trim()) continue;
    const id = await upsertAuthor(sql, n);
    if (seen.has(id)) continue;
    seen.add(id);
    await q`insert into book_authors (book_id, author_id, position) values (${bookId}::uuid, ${id}::uuid, ${pos++})`;
  }
  await forgetAuthors(q);
}

/** Authors who have no book any more. */
export const forgetAuthors = (q: postgres.Sql) =>
  q`delete from authors a where not exists (select 1 from book_authors ba where ba.author_id = a.id)`;

export async function patchBook(
  ctx: PersonCtx,
  id: string,
  req: PatchBookRequest,
): Promise<BookDetail> {
  await updateBook(ctx, id, req);
  return bookDetail(ctx, id);
}

export async function updateBook(ctx: Ctx, id: string, req: PatchBookRequest): Promise<void> {
  const { sql } = ctx;
  await changeBook(ctx, id);
  await sql.begin(async (tx) => {
    await lockBooks(tx, id);
    // (Again: it may be gone by now.)
    await changeBook({ ...ctx, sql: tx as unknown as postgres.Sql }, id);
    if (req.title !== undefined) {
      await tx`update books set title = ${req.title}, sort_title = ${sortTitle(req.title)}, norm_title = ${normalizeTitle(req.title)}
        where id = ${id}::uuid`;
    }
    if (req.authors !== undefined) {
      await setBookAuthors(tx, id, req.authors);
      await tx`update books set norm_author = ${authorSurname(req.authors[0] ?? '')} where id = ${id}::uuid`;
    }
    if (req.year !== undefined)
      await tx`update books set year = ${req.year} where id = ${id}::uuid`;
    if (req.description !== undefined)
      await tx`update books set description = ${req.description} where id = ${id}::uuid`;
    await tx`update books set updated_at = now() where id = ${id}::uuid`;
  });
  if (req.title !== undefined || req.authors !== undefined) await moveBookFolder(ctx, id);
  await writeBookJson(ctx, id).catch(() => {});
  void publish(
    sql,
    { type: 'library', data: { reason: 'book_updated', bookId: id } },
    audienceOfBook(ctx, id),
  );
}

/**
 * Delete a book in the trash for good: its database rows and its folder in the library. What others added to it goes
 * on in books of their own. The caller has checked whose it is.
 */
export async function deleteBook(
  app: AppCtx,
  id: string,
  expected?: {
    ownerId: string;
    before?: Date;
    first?: (tx: postgres.Sql) => Promise<void>;
    /** Once nothing else can change the book, and before anything goes. Fails when it may not. */
    check?: (tx: postgres.Sql) => Promise<void>;
    /** When it's gone, and before that is saved */
    last?: (tx: postgres.Sql) => Promise<void>;
  },
): Promise<void> {
  const { sql } = app;
  const [book, kept] = await movingFiles(app, async (tx, moves) => {
    await expected?.first?.(tx);
    const book = (await lockBooks(tx, id)).get(id);
    // (It may have been restored just now.)
    if (!book?.deleted_at) throw notFound('This book is not in the trash.');
    if (expected) {
      if (
        expected.ownerId !== book.owner_id ||
        (expected.before && book.deleted_at >= expected.before)
      )
        throw notFound('This book is not in the trash.');
      if (expected.before) {
        const [here] =
          await tx`select 1 from users where id = ${book.owner_id}::uuid and removed_at is null for share`;
        if (!here) throw notFound('This book is not in the trash.');
      }
      await expected.check?.(tx);
    }
    await lockLooks(tx, [id]);
    const kept = await keepOwn(tx, moves, book);
    // Keep the source-file records so the next scan doesn't import the book again.
    await tx`update source_files set status = 'removed', edition_id = null, removed_for = ${book.owner_id}::uuid
      where edition_id in (select id from editions where book_id = ${id}::uuid)`;
    await tx`insert into removed_folders (folder) values (${book.folder}) on conflict do nothing`;
    await tx`delete from books where id = ${id}::uuid`;
    await forgetAuthors(tx);
    await expected?.last?.(tx);
    return [book, kept] as const;
  });
  // (What can't be cleared now is tried again each day: leaving.ts.)
  await clearRemovedFolder(app, book.folder).catch((e) =>
    log.warn('could not clear the folder of a deleted book', { bookId: id, error: errorKind(e) }),
  );
  for (const k of kept) await writeBookJson(app, k.bookId).catch(() => {});
  void publish(
    sql,
    { type: 'library', data: { reason: 'book_deleted', bookId: id } },
    { people: [book.owner_id, ...kept.map((k) => k.person)] },
  );
}

/** The authors of the books the viewer sees. */
export async function listAuthors(ctx: PersonCtx) {
  return ctx.sql<{ id: string; name: string; bookCount: number }[]>`
    select a.id, a.name, count(ba.book_id)::int as "bookCount"
    from authors a join book_authors ba on ba.author_id = a.id
      join books b on b.id = ba.book_id and ${inLibrary(ctx, 'b')}
    group by a.id order by a.sort_name`;
}

/** The series of the books the viewer sees, by name, without a leading "The". */
export async function listSeries(ctx: PersonCtx): Promise<Series[]> {
  const rows = await ctx.sql<Series[]>`
    select min(btrim(b.series_name)) as name, count(*)::int as "bookCount" from books b
    where ${inLibrary(ctx, 'b')} and btrim(b.series_name) <> ''
    group by ${seriesKey(ctx, ctx.sql`b.series_name`)}
    order by regexp_replace(${seriesKey(ctx, ctx.sql`min(b.series_name)`)}, '^(the|a|an) ', ''), 1`;
  return [...rows];
}

/** A book's cover, also in the trash (which shows covers). */
export async function coverFile(
  ctx: PersonCtx,
  bookId: string,
  size: CoverSize,
): Promise<string | null> {
  const [b] = await ctx.sql<
    { folder: string; cover_path: string | null; cover_sm_path: string | null }[]
  >`
    select b.folder, b.cover_path, b.cover_sm_path from books b
    where b.id = ${bookId}::uuid and ${canSeeBook(ctx, 'b')}`;
  if (!b) return null;
  const rel = size === 'lg' ? b.cover_path : (b.cover_sm_path ?? b.cover_path);
  if (!rel) return null;
  const file = absInLibrary(ctx.config.libraryDir, path.join(b.folder, rel));
  return size === 'xs' ? smallestCover(file) : file;
}

// ---------------------------------------------------------------------------
// Shelves
// ---------------------------------------------------------------------------

/** The viewer's own shelves, and then those of the shared library. */
export async function listShelves(ctx: PersonCtx): Promise<Shelf[]> {
  const rows = await ctx.sql<
    { id: string; name: string; n: number; shared: boolean; can: boolean; by: Sharer | null }[]
  >`
    select s.id, s.name, ${sharedShelf(ctx, 's')} as shared, ${canChangeShelf(ctx, 's')} as can,
      (select count(*)::int from shelf_books sb join books b on b.id = sb.book_id
        where sb.shelf_id = s.id and ${showsOnShelf(ctx, 's', 'b')}) as n,
      (select json_build_object('id', u.id, 'name', u.name) from users u
        where u.id = s.made_by and ${madeByAnother(ctx, 's')}) as by
    from shelves s where ${canSeeShelf(ctx, 's')} order by shared, lower(s.name), s.id`;
  return rows.map((s) => ({
    id: s.id,
    name: s.name,
    bookCount: s.n,
    canChange: s.can,
    ...(s.shared ? { shared: true } : {}),
    ...(s.by ? { madeBy: s.by } : {}),
  }));
}

/** Which of the shelves the viewer sees these books are on. */
export const shelvesOf = (ctx: PersonCtx, bookIds: string[]) => ctx.sql<
  { bookId: string; name: string; shared: boolean }[]
>`
  select b.id as "bookId", s.name, ${sharedShelf(ctx, 's')} as shared
  from shelf_books sb join shelves s on s.id = sb.shelf_id join books b on b.id = sb.book_id
  where b.id = any(${bookIds}::uuid[]) and ${canSeeShelf(ctx, 's')} and ${showsOnShelf(ctx, 's', 'b')}
  order by shared, lower(s.name), s.id`;

/** The same for the apps. Those that don't know shared shelves only look at `items`. */
export async function shelvesForApp(ctx: PersonCtx): Promise<ShelvesResponse> {
  const all = await listShelves(ctx);
  return { items: all.filter((s) => !s.shared), shared: all.filter((s) => s.shared) };
}

/** Everyone hears that something about a shared shelf changed. */
const tellShelf = (ctx: PersonCtx, shelf: { shared?: boolean | undefined }) => {
  const to = audienceOfShelf(shelf);
  if (to) void publish(ctx.sql, { type: 'library', data: { reason: 'shelves_changed' } }, to);
};

/** Do something to shelves in a transaction. */
const onShelves = <T>(ctx: PersonCtx, work: (now: PersonCtx) => Promise<T>): Promise<T> =>
  ctx.sql.begin((tx) => work({ ...ctx, sql: tx as unknown as postgres.Sql })) as Promise<T>;

/**
 * A shelf of the viewer's own, or one of the shared library, which everyone sees. With books on it, or when one of
 * them can't be there: no shelf.
 */
export async function createShelf(
  ctx: PersonCtx,
  name: string,
  shared = false,
  bookIds: string[] = [],
): Promise<Shelf> {
  const me = ctx.viewer.userId;
  const shelf = await onShelves(ctx, async (now) => {
    const [row] = await now.sql<{ id: string; name: string }[]>`
      insert into shelves (user_id, made_by, name)
      values (${shared ? null : me}::uuid, ${shared ? me : null}::uuid, ${name.trim()}) returning id, name`;
    const { added } = await putOn(now, row!.id, bookIds);
    return { ...row!, bookCount: added.length, canChange: true, ...(shared ? { shared } : {}) };
  });
  tellShelf(ctx, shelf);
  return shelf;
}

export async function renameShelf(
  ctx: PersonCtx,
  id: string,
  name: string,
  how?: ChangeShelf,
): Promise<Shelf> {
  const shelf = await onShelves(ctx, async (now) => {
    await changeShelf(now, id, how);
    await now.sql`update shelves set name = ${name.trim()} where id = ${id}::uuid`;
    return (await listShelves(now)).find((s) => s.id === id)!;
  });
  tellShelf(ctx, shelf);
  return shelf;
}

export interface DeletedShelf {
  name: string;
  shared: boolean;
  /** What the viewer sees of it, their own books in the trash too */
  books: { id: string; title: string; authors: string | null; trashed: boolean }[];
}

/**
 * Delete a shelf. Its books stay. `keep` is told what was on it before it's gone, in the same transaction: when it
 * can't write that down, nothing is deleted.
 */
export async function deleteShelf(
  ctx: PersonCtx,
  id: string,
  keep?: (now: PersonCtx, was: DeletedShelf) => Promise<void>,
  how?: ChangeShelf,
): Promise<DeletedShelf> {
  const was = await onShelves(ctx, async (now) => {
    // (Nobody can put a book on it until this is over.)
    const { name, shared } = await changeShelf(now, id, how);
    const books = await now.sql<DeletedShelf['books']>`
      select b.id, b.title, b.deleted_at is not null as trashed,
        (select string_agg(a.name, ', ' order by ba.position) from book_authors ba
          join authors a on a.id = ba.author_id where ba.book_id = b.id) as authors
      from shelf_books sb join shelves s on s.id = sb.shelf_id join books b on b.id = sb.book_id
      where s.id = ${id}::uuid and ${staysOnShelf(now, 's', 'b')} order by b.sort_title, b.id`;
    const was = { name, shared, books: [...books] };
    await keep?.(now, was);
    await now.sql`delete from shelves where id = ${id}::uuid`;
    return was;
  });
  tellShelf(ctx, was);
  return was;
}

/** Put books on a shelf: all of them, or none when one can't be. `added` are those that weren't on it yet. */
export async function addToShelf(
  ctx: PersonCtx,
  shelfId: string,
  ...bookIds: string[]
): Promise<{ shelf: ShelfRef; added: string[] }> {
  const { shelf, added } = await onShelves(ctx, (now) => putOn(now, shelfId, bookIds));
  if (added.length) tellShelf(ctx, shelf);
  return { shelf, added };
}

async function putOn(now: PersonCtx, shelfId: string, bookIds: string[]) {
  const shelf = await holdShelf(now, shelfId);
  // (In the order `lockBooks` has, so the two can't wait for each other. Until this is over they stay shared.)
  const ids = [...new Set(bookIds)].sort();
  for (const id of ids) {
    const book = await holdBook(now, id);
    if (shelf.shared && !book.shared)
      throw conflict(
        `“${inQuotes(book.title)}” is not shared. Share it first, or add it to one of your own shelves.`,
        'not_shared',
      );
  }
  const rows = await now.sql<{ book_id: string }[]>`
    insert into shelf_books (shelf_id, book_id) select ${shelfId}::uuid, unnest(${ids}::uuid[])
    on conflict do nothing returning book_id`;
  return { shelf, added: rows.map((r) => r.book_id) };
}

/**
 * Take books off a shelf, and say which that were. For one that the viewer can't see nothing happens, as for one
 * that isn't on the shelf or doesn't exist.
 */
export async function removeFromShelf(
  ctx: PersonCtx,
  shelfId: string,
  ...bookIds: string[]
): Promise<string[]> {
  // (From a shared shelf only what shows there: nothing says that someone's book in the trash was on it.)
  const rows = await onShelves(ctx, async (now) => {
    // (The books first, as in `lockBooks`: one that is just being moved takes its places on shelves along.)
    await now.sql`select 1 from books where id = any(${bookIds}::uuid[]) order by id for key share`;
    return now.sql<{ book_id: string; shared: boolean }[]>`
      delete from shelf_books sb using shelves s, books b
      where s.id = sb.shelf_id and b.id = sb.book_id and s.id = ${shelfId}::uuid and b.id = any(${bookIds}::uuid[])
        and ((${ownShelf(now, 's')} and ${staysOnShelf(now, 's', 'b')}) or (${sharedShelf(now, 's')} and ${showsOnShelf(now, 's', 'b')}))
      returning sb.book_id, ${sharedShelf(now, 's')} as shared`;
  });
  if (rows[0]) tellShelf(ctx, rows[0]);
  return rows.map((r) => r.book_id);
}

// ---------------------------------------------------------------------------
// Needs a look
// ---------------------------------------------------------------------------

interface NeedsRow {
  id: string;
  book_id: string | null;
  candidate_book_id: string | null;
  edition_id: string | null;
  kind: NeedsLook['kind'];
  title: string;
  reason: string;
  caption: string | null;
  source_label: string;
  action: NeedsLook['action'] | null;
  created_at: Date;
}

/** `editionId`: the second copy that merging would delete, named only if the person can open it. */
export type OpenLook = NeedsLook & { editionId?: string };

/** Why a book that looks like another one needs a look. */
export const mightBe = (title: string): string => `Might be the same book as “${inQuotes(title)}”`;

export async function listNeedsLook(ctx: PersonCtx): Promise<OpenLook[]> {
  // (Books go by their titles as they are now: they may have been renamed since. A file without details by its name.)
  const titleNow = (id: 'book_id' | 'candidate_book_id') => ctx.sql`
    (select b.title from books b where b.id = n.${ctx.sql(id)} and ${inLibrary(ctx, 'b')})`;
  const rows = await ctx.sql<
    (NeedsRow & {
      shown_edition_id: string | null;
      book_title: string | null;
      candidate_title: string | null;
    })[]
  >`
    select n.*, ${titleNow('book_id')} as book_title, ${titleNow('candidate_book_id')} as candidate_title,
      (select e.id from editions e where e.id = n.edition_id and ${editionInLibrary(ctx, 'e')}) as shown_edition_id
    from needs_look n where n.status = 'open' and ${ownNeedsLook(ctx, 'n')}
      and ${notAboutTrashed(ctx.sql)} order by n.created_at desc`;
  return rows.map((r) => {
    const n: OpenLook = {
      id: r.id,
      title: (r.kind !== 'missing_details' && r.book_title) || r.title,
      reason:
        r.kind === 'uncertain_match' && r.candidate_title ? mightBe(r.candidate_title) : r.reason,
      kind: r.kind,
      sourceLabel: r.source_label,
      createdAt: r.created_at.toISOString(),
    };
    if (r.book_id) n.bookId = r.book_id;
    if (r.shown_edition_id) n.editionId = r.shown_edition_id;
    if (r.candidate_book_id) n.candidateBookId = r.candidate_book_id;
    if (r.action) n.action = r.action;
    if (r.caption) n.caption = r.caption;
    return n;
  });
}

export async function resolveNeedsLook(
  ctx: PersonCtx,
  id: string,
  action: 'merge' | 'dismiss' | 'keep_separate',
  { check, share }: { check?: Check; share?: boolean | undefined } = {},
): Promise<void> {
  const { sql } = ctx;
  const [n] = await sql<NeedsRow[]>`
    select * from needs_look n where n.id = ${id}::uuid and ${ownNeedsLook(ctx, 'n')}`;
  if (!n) throw notFound('Item not found.');
  if (n.kind === 'unreadable' || n.kind === 'missing_details') {
    if (action === 'merge') throw badRequest('This item can’t be merged.');
  }
  if (action === 'merge') {
    if (n.kind === 'uncertain_match') {
      if (!n.book_id || !n.candidate_book_id) throw badRequest('Nothing to merge.');
      await joinBooks(ctx, n.candidate_book_id, [n.book_id], { as: 'full', share, check });
    } else if (n.kind === 'duplicate') {
      // (The item goes with the edition.)
      if (n.edition_id)
        await removeEdition(ctx, n.edition_id, {}, async (now) => {
          const [open] = await now.sql`
            select 1 from needs_look n where n.id = ${id}::uuid and n.status = 'open'
              and n.edition_id = ${n.edition_id}::uuid and ${ownNeedsLook(now, 'n')} for update`;
          if (!open) throw conflict('Already resolved.', 'settled');
        });
    }
    await sql`update needs_look set status = 'resolved', resolved_at = now() where id = ${id}::uuid`;
  } else {
    await sql`update needs_look set status = ${action === 'dismiss' ? 'dismissed' : 'resolved'}, resolved_at = now()
      where id = ${id}::uuid`;
  }
  void publish(sql, { type: 'library', data: { reason: 'needs_look' } }, onlyMe(ctx));
}
