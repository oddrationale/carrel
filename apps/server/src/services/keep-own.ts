/**
 * What people added to someone else's book is theirs. When that book is no longer there for them (its owner stops
 * sharing it, joins it into a book that isn't shared, or deletes it for good), it goes on in a book of their own.
 * Sharing the old book again doesn't bring the two together.
 *
 * Everything here runs inside `movingFiles`, with the books it touches locked (`lockBooks`), and works for people
 * who aren't the one asking. So it takes only whose things they are, never who is asking.
 */
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import type postgres from 'postgres';
import { READ_ALONG, TRANSCRIPT } from '../db/schema.js';
import { log } from '../lib/log.js';
import { madeFrom } from './derived.js';
import { moveDerivedFiles, moveEditionFiles, type FileMoves } from './file-moves.js';
import { bookFolderFor, type LockedBook } from './library.js';

/** The other book, and whose it is. */
interface NewHome {
  id: string;
  folder: string;
  owner: string;
}

/** A person whose things went on in a book of their own. */
export interface Kept {
  person: string;
  bookId: string;
}

type Tx = postgres.Sql;

const withFiles = (tx: Tx) => tx`i.kind in (${TRANSCRIPT}, ${READ_ALONG})`;

/** Of what notes `i` are made from, only these editions (`stay`), or all but these. */
function leaveOut(tx: Tx, editionIds: string[], stay: boolean) {
  const { sources, scope } = madeFrom(tx, (id) =>
    stay ? tx`(${id} = any(${editionIds}::text[]))` : tx`(not ${id} = any(${editionIds}::text[]))`,
  );
  return tx`sources = ${sources}, scope = ${scope}`;
}

/** Notes of a person that go to another book with these editions, and are made from nothing else from now on. */
export async function takeNotes(
  tx: Tx,
  moves: FileMoves,
  itemIds: string[],
  editionIds: string[],
  from: Pick<LockedBook, 'folder'>,
  to: NewHome,
): Promise<void> {
  await moveItems(tx, moves, itemIds, from, to);
  // (The new book isn't shared, so they aren't.)
  await tx`
    update derived_items i set shared_at = null, ${leaveOut(tx, editionIds, true)}
    where i.id = any(${itemIds}::uuid[])`;
}

/** A person's notes in the book that these editions went out of aren't made from them any more. */
export const leaveNotes = (tx: Tx, bookId: string, person: string, editionIds: string[]) => tx`
  update derived_items i set ${leaveOut(tx, editionIds, false)}
  where i.book_id = ${bookId}::uuid and i.owner_id = ${person}::uuid`;

/**
 * Take editions out of a book into another one of `to.owner`'s, with their files and what was made for them. A
 * read-along with an edition that stays goes. Nothing of anyone else's leads to these editions any more: not their
 * notes, cards or choices. (Their places stay in the files they are in, and show to nobody who can't open those.)
 */
export async function takeEditions(
  tx: Tx,
  moves: FileMoves,
  editionIds: string[],
  from: Pick<LockedBook, 'id' | 'folder'>,
  to: NewHome,
): Promise<void> {
  if (!editionIds.length) return;
  const ids = tx`${editionIds}::uuid[]`;
  await moveEditionFiles(tx, moves, editionIds, from.folder, to.folder);
  await tx`
    delete from derived_items i where i.book_id = ${from.id}::uuid and ${withFiles(tx)}
      and i.sources && ${ids} and not i.sources <@ ${ids}`;
  const made = await tx<{ id: string }[]>`
    select i.id from derived_items i where i.book_id = ${from.id}::uuid and ${withFiles(tx)} and i.sources && ${ids}`;
  await moveItems(
    tx,
    moves,
    made.map((i) => i.id),
    from,
    to,
  );
  await tx`
    update editions set source_edition_id = null where source_edition_id = any(${ids}) and not id = any(${ids})`;
  await tx`
    update editions set book_id = ${to.id}::uuid, added_by = null, shared_at = null, hidden_at = null, was_book = null,
      source_edition_id = case when source_edition_id = any(${ids}) then source_edition_id end
    where id = any(${ids})`;

  await tx`
    update user_books set
      preferred_ebook_id = case when preferred_ebook_id = any(${ids}) then null else preferred_ebook_id end,
      preferred_audiobook_id = case when preferred_audiobook_id = any(${ids}) then null else preferred_audiobook_id end
    where book_id = ${from.id}::uuid`;
  await tx`
    update derived_items i set ${leaveOut(tx, editionIds, false)}
    where i.book_id = ${from.id}::uuid and i.owner_id <> ${to.owner}::uuid`;
  await tx`
    update cards c set source = c.source - 'locator' from decks d
    where d.id = c.deck_id and c.book_id = ${from.id}::uuid and d.owner_id <> ${to.owner}::uuid
      and c.source->'locator'->>'editionId' = any(${editionIds}::text[])`;
}

/** Take notes, or what was made for editions, to another book with their files. */
export async function moveItems(
  tx: Tx,
  moves: FileMoves,
  itemIds: string[],
  from: Pick<LockedBook, 'folder'>,
  to: Pick<NewHome, 'id' | 'folder'>,
): Promise<void> {
  await moveDerivedFiles(tx, moves, itemIds, from.folder, to.folder);
  await tx`update derived_items set book_id = ${to.id}::uuid where id = any(${itemIds}::uuid[])`;
}

/** Point jobs and recent changes at another book; also what a job that isn't done yet is about to do. */
export async function moveJobs(
  tx: Tx,
  from: string,
  to: string,
  /** Only this person's */
  person?: string,
): Promise<void> {
  const whose = person ? tx`and user_id = ${person}::uuid` : tx``;
  await tx`
    update jobs set book_id = ${to}::uuid,
      payload = case when payload->'work'->>'bookId' = ${from} and status in ('queued', 'running')
        then jsonb_set(payload, '{work,bookId}', to_jsonb(${to}::text)) else payload end
    where book_id = ${from}::uuid ${whose}`;
  await tx`update token_activity set book_id = ${to}::uuid where book_id = ${from}::uuid ${whose}`;
}

/** Whoever has something of their own on someone else's book, or is just adding a file to it. */
const whoAdded = (tx: Tx, book: LockedBook) => tx<{ id: string }[]>`
  select u.id from users u where u.id <> ${book.owner_id}::uuid and (
    exists (select 1 from editions e where e.book_id = ${book.id}::uuid and e.added_by = u.id)
    or exists (select 1 from derived_items i where i.book_id = ${book.id}::uuid and i.owner_id = u.id
      and not ${withFiles(tx)})
    or exists (select 1 from decks d join cards c on c.deck_id = d.id
      where d.book_id = ${book.id}::uuid and d.owner_id = u.id)
    or exists (select 1 from jobs j where j.book_id = ${book.id}::uuid and j.user_id = u.id
      and j.status in ('queued', 'running') and j.payload->'work'->>'op' = 'add_edition'))
  order by u.id`;

/** The same book again, for someone else: what it is and how it looks, but nothing in it yet. */
async function sameBookFor(
  tx: Tx,
  moves: FileMoves,
  book: LockedBook,
  owner: string,
): Promise<NewHome> {
  const id = randomUUID();
  const [b] = await tx<
    {
      title: string;
      author: string | null;
      cover_path: string | null;
      cover_sm_path: string | null;
    }[]
  >`
    select b.title, b.cover_path, b.cover_sm_path, (select a.name from book_authors ba join authors a on a.id = ba.author_id
      where ba.book_id = b.id order by ba.position limit 1) as author
    from books b where b.id = ${book.id}::uuid`;
  const folder = bookFolderFor(b!.author ?? undefined, b!.title, id);
  const copy = (rel: string | null) =>
    rel ? moves.copy(book.folder, folder, rel, path.basename(rel)) : null;
  const lg = await copy(b!.cover_path);
  const sm = lg && ((await copy(b!.cover_sm_path)) ?? lg);
  await tx`
    insert into books (id, owner_id, title, sort_title, norm_title, norm_author, year, description, series_name, series_index,
      language, identifiers, tags, folder, cover_color, cover_ink, cover_path, cover_sm_path, cover_aspect, cover_from)
    select ${id}::uuid, ${owner}::uuid, title, sort_title, norm_title, norm_author, year, description, series_name, series_index,
      language, identifiers, tags, ${folder}, cover_color, cover_ink, ${lg}, ${sm},
      ${lg ? tx`cover_aspect` : null}, ${lg ? tx`cover_from` : null}
    from books where id = ${book.id}::uuid`;
  await tx`
    insert into book_authors (book_id, author_id, position)
    select ${id}::uuid, author_id, position from book_authors where book_id = ${book.id}::uuid`;
  return { id, folder, owner };
}

/**
 * Give everyone but its owner who added something to a book that goes away for them a book of their own with it:
 * their files, notes, cards (and how those go), their jobs, and the shelves it was on. What else anyone has on the
 * old book, like their places in it, stays there unseen, for when it's shared again; if it's deleted, that goes with it. Whoever
 * calls this makes the book private or deletes it in the same transaction.
 */
export async function keepOwn(tx: Tx, moves: FileMoves, book: LockedBook): Promise<Kept[]> {
  const kept: Kept[] = [];
  for (const { id: person } of await whoAdded(tx, book)) {
    const to = await sameBookFor(tx, moves, book, person);
    const editions = (
      await tx<{ id: string }[]>`
        select id from editions where book_id = ${book.id}::uuid and added_by = ${person}::uuid order by created_at`
    ).map((e) => e.id);
    const ids = tx`${editions}::uuid[]`;

    // (First: after that, nobody's choice for the old book is one of these.)
    await tx`
      insert into user_books (user_id, book_id, preferred_ebook_id, preferred_audiobook_id)
      select user_id, ${to.id}::uuid, case when preferred_ebook_id = any(${ids}) then preferred_ebook_id end,
        case when preferred_audiobook_id = any(${ids}) then preferred_audiobook_id end
      from user_books where book_id = ${book.id}::uuid and user_id = ${person}::uuid`;
    await takeEditions(tx, moves, editions, book, to);

    const notes = await tx<{ id: string }[]>`
      select i.id from derived_items i
      where i.book_id = ${book.id}::uuid and i.owner_id = ${person}::uuid and not ${withFiles(tx)}`;
    const noteIds = notes.map((n) => n.id);
    await takeNotes(tx, moves, noteIds, editions, book, to);

    await tx`
      update cards c set book_id = ${to.id}::uuid,
        source = case when c.source->'locator'->>'editionId' = any(${editions}::text[]) then c.source
          else c.source - 'locator' end
      from decks d where d.id = c.deck_id and d.book_id = ${book.id}::uuid and d.owner_id = ${person}::uuid`;
    await tx`
      update decks set book_id = ${to.id}::uuid, shared_at = null
      where book_id = ${book.id}::uuid and owner_id = ${person}::uuid`;
    await tx`
      update shelf_books sb set book_id = ${to.id}::uuid from shelves s
      where s.id = sb.shelf_id and s.user_id = ${person}::uuid and sb.book_id = ${book.id}::uuid`;
    await moveJobs(tx, book.id, to.id, person);
    kept.push({ person, bookId: to.id });
  }

  if (kept.length)
    log.info('what people added to a book went on in books of their own', {
      bookId: book.id,
      people: kept.length,
    });
  return kept;
}

/**
 * A book becomes `person`'s own, who had added files to it. Those nobody else sees go on in a book of their own: in
 * the shared one, everyone would see them now. Their notes and cards stay, since the book does.
 */
export async function keepUnshared(
  tx: Tx,
  moves: FileMoves,
  book: LockedBook,
  person: string,
): Promise<Kept | null> {
  const editions = (
    await tx<{ id: string }[]>`
      select id from editions where book_id = ${book.id}::uuid and added_by = ${person}::uuid and shared_at is null
      order by created_at`
  ).map((e) => e.id);
  if (!editions.length) return null;
  const to = await sameBookFor(tx, moves, book, person);
  await takeEditions(tx, moves, editions, book, to);
  await leaveNotes(tx, book.id, person, editions);
  await tx`
    update cards c set source = c.source - 'locator' from decks d
    where d.id = c.deck_id and c.book_id = ${book.id}::uuid and d.owner_id = ${person}::uuid
      and c.source->'locator'->>'editionId' = any(${editions}::text[])`;
  return { person, bookId: to.id };
}
