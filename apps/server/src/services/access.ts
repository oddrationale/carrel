/**
 * Who may see and change what: the one place with the rules. Everything else asks here, in one of three ways.
 *
 * - **Conditions** (`inLibrary`, `showsEdition`, `ownShelf`, …) are SQL for lists, counts and search. They
 *   take the table's alias in that query. Every query on people's rows needs one.
 * - **Checks** (`seeBook`, `changeEdition`, …) are for one thing by its id. What someone can't see answers
 *   exactly like something that doesn't exist. What they can see but not change answers 403.
 * - **Audiences** (`audienceOfBook`, …) say who a live update goes to.
 *
 * Every book belongs to someone (`books.owner_id`), and so do places, shelves, settings, sources and what
 * needs a look. A book is private until it's shared with everyone on the server (`shared_at`, which only
 * sharing.ts sets, and only for someone in the app). Whoever sees a book can add files, notes and cards of their
 * own to it. A file added to a shared book is private until whoever added it shares it with everyone who sees the
 * book: the owner's own too, which they can also hide again (`hidden_at`), as long as the book keeps something for
 * others to open. The book's owner can hide a file that someone else shared. Summaries and notes work the same way:
 * their maker's until they share them on a shared book, where the book's owner can hide another's. Flashcards, and how
 * the cards go, are always private. A transcript
 * or read-along goes with the editions it's for. That someone runs the server (`role`) says nothing about whose
 * books they see.
 *
 * A shelf is someone's own, and then only they see it, or the shared library's (without `user_id`). Everyone sees
 * those and can put shared books on them or take them off; whoever made one, and whoever runs the server, can rename
 * and delete it. Only books that are shared show and count on them.
 */
import type postgres from 'postgres';
import type { Ctx, PersonCtx, Viewer } from './context.js';
import type { Audience } from '../lib/events.js';
import { forbidden, notFound } from '../lib/http.js';
import {
  books,
  cardReviews,
  cardStates,
  decks,
  derivedItems,
  editions,
  needsLook,
  progress,
  READ_ALONG,
  shelves,
  TRANSCRIPT,
  userBooks,
  userSettings,
  type StoredChapter,
  type StoredProvenance,
} from '../db/schema.js';

export type Condition = postgres.PendingQuery<postgres.Row[]>;

// ---------------------------------------------------------------------------- the rules

/** Whether a row of a table, by its alias in the query, is what the rule says. */
type Rule = (ctx: Ctx, row: string) => Condition;

/**
 * The person in this column is the viewer. Work for nobody in particular counts everything as its own.
 *
 * A rule is always true or false, never unknown: `not` of an unknown is unknown too, so that a row without anyone in
 * the column would slip past whatever asks for the rule not to hold.
 */
const isViewer =
  (column: { name: string; notNull: boolean }): Rule =>
  ({ sql, viewer }, row) => {
    if (viewer.kind === 'system') return sql`true`;
    const is = sql`${sql(row)}.${sql(column.name)} = ${viewer.userId}::uuid`;
    return column.notNull
      ? sql`(${is})`
      : sql`(${sql(row)}.${sql(column.name)} is not null and ${is})`;
  };

/** Whose a row is, table by table. */
const mine = {
  book: isViewer(books.ownerId),
  /** Only of editions that someone added to another's book: see `followsBook`. */
  edition: isViewer(editions.addedBy),
  shelf: isViewer(shelves.userId),
  /** Of the shared library's shelves. */
  madeShelf: isViewer(shelves.madeBy),
  place: isViewer(progress.userId),
  setting: isViewer(userSettings.userId),
  choice: isViewer(userBooks.userId),
  needsLook: isViewer(needsLook.userId),
  deck: isViewer(decks.ownerId),
  schedule: isViewer(cardStates.userId),
  review: isViewer(cardReviews.userId),
  /** Not of transcripts and read-along: see `showsDerived`. */
  derived: isViewer(derivedItems.ownerId),
} satisfies Record<string, Rule>;

/** What whoever it belongs to has shared with everyone who sees the book. */
const shared = {
  book: ({ sql }, b) => sql`${sql(b)}.shared_at is not null`,
  /** The book's owner can hide one, which leaves it to whoever added it. */
  edition: ({ sql }, e) => sql`(${sql(e)}.shared_at is not null and ${sql(e)}.hidden_at is null)`,
  /** Summaries and notes. The book's owner can hide one, which leaves it to its maker and them. */
  derived: ({ sql }, i) => sql`(${sql(i)}.shared_at is not null and ${sql(i)}.hidden_at is null)`,
  /** Nobody's own. */
  shelf: ({ sql }, s) => sql`(${sql(s)}.user_id is null)`,
} satisfies Record<string, Rule>;

/** Editions the book owns (the owner's own), hidden from others or not. */
export const followsBook: Rule = ({ sql }, e) => sql`${sql(e)}.added_by is null`;

/**
 * For `editions.added_by` of a new edition: the viewer, on someone else's book. What someone adds to their own book
 * comes with it. The one place that says so.
 */
export const addedBy = (ctx: PersonCtx, bookId: string): Condition => ctx.sql`
  (select nullif(${ctx.viewer.userId}::uuid, ab.owner_id) from books ab where ab.id = ${bookId}::uuid)`;

/**
 * For `editions.hidden_at` of a new edition: on a book the viewer shares it's hidden from others until they show it,
 * unless they said to share it (`share`). Also a newer version that a scan brings of a file others see: they keep the
 * one they have. Ask with the book held: it may have been shared a moment ago.
 */
export const hiddenAtFirst = (ctx: PersonCtx, bookId: string, share: boolean): Condition => ctx.sql`
  (select case when ${!share} and ${mine.book(ctx, 'hb')} and ${shared.book(ctx, 'hb')} then now() end
    from books hb where hb.id = ${bookId}::uuid)`;

/**
 * Editions `e` whose cover and details may go on their book: the book's own, that nothing keeps from others. Every
 * road that fills in a book from one of its files asks this.
 */
export const fillsBook = ({ sql }: Pick<Ctx, 'sql'>, e: string): Condition =>
  sql`(${sql(e)}.added_by is null and ${sql(e)}.hidden_at is null)`;

// ---------------------------------------------------------------------------- what can be opened

/** The ebooks the apps can open. An audiobook can be opened when it has audio. */
const OPENABLE_EBOOKS = ['epub', 'pdf'];

/** Whether the apps can open a loaded edition: what Read and Listen offer. `openable` is the same rule for queries. */
export const canBeOpened = (e: { kind: string; format: string; files: unknown[] }): boolean =>
  e.kind === 'ebook' ? OPENABLE_EBOOKS.includes(e.format) : e.files.length > 0;

/** Editions `e` the apps can open. */
export const openable = ({ sql }: Pick<Ctx, 'sql'>, e: string): Condition => sql`
  (case when ${sql(e)}.kind = 'ebook' then ${sql(e)}.format = any(${OPENABLE_EBOOKS})
    else exists (select 1 from files of_it where of_it.edition_id = ${sql(e)}.id and of_it.replaced_at is null) end)`;

/** Runs the server: sources, scans, storage and backups. It says nothing about whose books someone sees. */
const runsServer = (v: Viewer) => v.kind === 'system' || v.role === 'owner';

/** Sources, scans, storage and backups are about the whole server. */
export function checkRunsServer(ctx: Ctx): void {
  if (!runsServer(ctx.viewer)) throw forbidden('Only the person who runs this server can do this.');
}

/** What a person gets who changes something they can see but didn't add. */
const notYours = (what: string) =>
  forbidden(`Only the person who added this ${what} can change it.`);

// ---------------------------------------------------------------------------- conditions: books and editions

/** Books `b` the viewer added, in the trash or not. */
export const ownBook = (ctx: Ctx, b: string): Condition => mine.book(ctx, b);

/** Books `b` that everyone on the server sees, the viewer's own too. (Not in the trash: ask `inLibrary` as well.) */
export const sharedBook = (ctx: Ctx, b: string): Condition => shared.book(ctx, b);

/**
 * Books `b` that this person shares. Of someone who shares nothing it finds what it finds of nobody: that they have
 * books of their own isn't said.
 */
export const sharedByPerson = (ctx: Ctx, b: string, person: string): Condition =>
  ctx.sql`(${shared.book(ctx, b)} and ${ctx.sql(b)}.owner_id = ${person}::uuid)`;

/** Books `b` the viewer can open: their own, also from the trash, and shared ones until they go there. */
export const canSeeBook = (ctx: Ctx, b: string): Condition =>
  ctx.sql`(${mine.book(ctx, b)} or (${shared.book(ctx, b)} and ${ctx.sql(b)}.deleted_at is null))`;

/** Books `b` in the viewer's library or the shared one, without the trash. For every list, count and search. */
export const inLibrary = (ctx: Ctx, b: string): Condition =>
  ctx.sql`(${ctx.sql(b)}.deleted_at is null and ${canSeeBook(ctx, b)})`;

/**
 * Editions `e` that make up a book for the viewer, **once they can see the book**: what opens by itself, what search
 * finds, and what counts as their place in it. `showsEdition` is wider.
 *
 * Where the query has the edition's book at hand, `book` names it: without it the book is looked up for every edition,
 * which a long list feels.
 */
export const partOfBook = (ctx: Ctx, e: string, book?: string): Condition =>
  ctx.sql`(${fillsBook(ctx, e)} or ${mine.edition(ctx, e)} or ${shared.edition(ctx, e)} or ${ownHidden(ctx, e, book)})`;

/** Editions `e` of the viewer's own book that they keep from others: part of the book for them like any other. */
export const ownHidden = (ctx: Ctx, e: string, book?: string): Condition => ctx.sql`
  (${ctx.sql(e)}.hidden_at is not null and ${followsBook(ctx, e)} and ${
    book
      ? mine.book(ctx, book)
      : ctx.sql`exists (select 1 from books kb where kb.id = ${ctx.sql(e)}.book_id and ${mine.book(ctx, 'kb')})`
  })`;

/**
 * Editions `e` the viewer sees **of a book they can see**. Only for a query that has checked the book;
 * otherwise use `canSeeEdition` or `editionInLibrary`.
 */
export const showsEdition = (ctx: Ctx, e: string): Condition =>
  ctx.sql`(${partOfBook(ctx, e)} or ${hidByViewer(ctx, e)})`;

/**
 * Editions `e` that someone shared and the viewer hid, because it's their book. They still see them, to change their
 * mind.
 */
export const hidByViewer = (ctx: Ctx, e: string): Condition => ctx.sql`
  (${ctx.sql(e)}.hidden_at is not null and (${ctx.sql(e)}.shared_at is not null or ${followsBook(ctx, e)})
    and exists (select 1 from books hb where hb.id = ${ctx.sql(e)}.book_id and ${mine.book(ctx, 'hb')}))`;

/**
 * Editions `e` the viewer added to someone else's book, which its owner hid from everyone else. They keep it, and see
 * that it's so.
 */
export const hidByOwner = (ctx: Ctx, e: string): Condition =>
  ctx.sql`(${ctx.sql(e)}.hidden_at is not null and ${addedByViewer(ctx, e)})`;

/** Editions `e` the viewer added to someone else's book. */
export const addedByViewer = (ctx: Ctx, e: string): Condition =>
  ctx.sql`(not ${followsBook(ctx, e)} and ${mine.edition(ctx, e)})`;

/** Editions `e` that were added to someone else's book and offered to everyone who sees it, hidden there or not. */
export const offeredByAdder = (ctx: Ctx, e: string): Condition =>
  ctx.sql`(not ${followsBook(ctx, e)} and ${ctx.sql(e)}.shared_at is not null)`;

/**
 * Editions `e` that everyone who sees their book can open, the viewer or not. What was made from another one says
 * something about it, so whoever shares that is told.
 */
export const openToAll = (ctx: Ctx, e: string): Condition =>
  ctx.sql`(${fillsBook(ctx, e)} or ${shared.edition(ctx, e)})`;

/**
 * Files `f` of editions `e`, of a book `b`. Audio that newer chapter audio replaced is kept until it's removed, and is
 * only for whoever may do that.
 */
export const showsFile = (ctx: Ctx, f: string, e: string, b: string): Condition =>
  ctx.sql`(${ctx.sql(f)}.replaced_at is null or ${ownEdition(ctx, e, b)})`;

/** Editions `e` the viewer can open, by themselves: book and all. */
export const canSeeEdition = (ctx: Ctx, e: string): Condition => ctx.sql`
  (exists (select 1 from books seen where seen.id = ${ctx.sql(e)}.book_id and ${canSeeBook(ctx, 'seen')})
    and ${showsEdition(ctx, e)})`;

/** The same without the editions of books in the trash. */
export const editionInLibrary = (ctx: Ctx, e: string): Condition => ctx.sql`
  (exists (select 1 from books seen where seen.id = ${ctx.sql(e)}.book_id and ${inLibrary(ctx, 'seen')})
    and ${showsEdition(ctx, e)})`;

/** Editions `e`, of a book `b`, that the viewer may change: what they added, and what came with their own book. */
const ownEdition = (ctx: Ctx, e: string, b: string): Condition =>
  ctx.sql`((${followsBook(ctx, e)} and ${mine.book(ctx, b)}) or (not ${followsBook(ctx, e)} and ${mine.edition(ctx, e)}))`;

// ---------------------------------------------------------------------------- conditions: study material

const goesWithEditions = ({ sql }: Ctx, i: string): Condition =>
  sql`${sql(i)}.kind in (${TRANSCRIPT}, ${READ_ALONG})`;

/**
 * Summaries, notes, transcripts and read-along `i` the viewer sees **of a book they can see**. Summaries and notes
 * are their maker's, and others' once shared (`sharedByOthers`). A transcript or read-along is seen by whoever sees
 * every edition it's for, and only by them: someone's private narration of a shared book would show in its
 * read-along too.
 */
export const showsDerived = (ctx: Ctx, i: string): Condition => ctx.sql`
  (case when ${goesWithEditions(ctx, i)} then cardinality(${ctx.sql(i)}.sources) > 0 and not exists (
      select 1 from unnest(${ctx.sql(i)}.sources) as source (id) where not exists (
        select 1 from editions de where de.id = source.id and de.book_id = ${ctx.sql(i)}.book_id
          and ${showsEdition(ctx, 'de')}))
    else (${mine.derived(ctx, i)} or ${sharedByOthers(ctx, i)}) end)`;

/**
 * Summaries and notes `i` that someone else shared, as far as the viewer sees them: on a book that is shared, and
 * those its owner hid only if that's the viewer.
 */
export const sharedByOthers = (ctx: Ctx, i: string): Condition => ctx.sql`
  (not ${goesWithEditions(ctx, i)} and not ${mine.derived(ctx, i)} and ${ctx.sql(i)}.shared_at is not null
    and exists (select 1 from books sb where sb.id = ${ctx.sql(i)}.book_id and ${shared.book(ctx, 'sb')}
      and (${shared.derived(ctx, i)} or ${mine.book(ctx, 'sb')})))`;

/** Whether the viewer made it. Summaries and notes `i`. */
export const ownDerived = (ctx: Ctx, i: string): Condition => mine.derived(ctx, i);

// ---------------------------------------------------------------------------- conditions: shelves

/** Shelves `s` of the viewer's own, which nobody else sees. */
export const ownShelf = (ctx: Ctx, s: string): Condition =>
  ctx.sql`(not ${sharedShelf(ctx, s)} and ${mine.shelf(ctx, s)})`;
/** Shelves `s` of the shared library, whoever made them. */
export const sharedShelf = (ctx: Ctx, s: string): Condition => shared.shelf(ctx, s);
/** Shelves `s` the viewer sees, and can put books on. */
export const canSeeShelf = (ctx: Ctx, s: string): Condition =>
  ctx.sql`(${ownShelf(ctx, s)} or ${sharedShelf(ctx, s)})`;
/** Shelves `s` the viewer can rename and delete. */
export const canChangeShelf = (ctx: Ctx, s: string): Condition => ctx.sql`
  (${ownShelf(ctx, s)} or (${sharedShelf(ctx, s)} and (${runsServer(ctx.viewer)} or ${mine.madeShelf(ctx, s)})))`;
/** Shelves `s` that someone other than the viewer made. */
export const madeByAnother = (ctx: Ctx, s: string): Condition =>
  ctx.sql`(${ctx.sql(s)}.made_by is not null and not ${mine.madeShelf(ctx, s)})`;
/**
 * Books `b` that show on a shelf `s` **the viewer sees**. For everything that lists or counts what is on a shelf: a
 * private book is never on a shared one, whatever the table says.
 */
export const showsOnShelf = (ctx: Ctx, s: string, b: string): Condition =>
  ctx.sql`(${inLibrary(ctx, b)} and ${fitsShelf(ctx, s, b)})`;
/** The same with the viewer's own books in the trash, which are back on it once they are restored. */
export const staysOnShelf = (ctx: Ctx, s: string, b: string): Condition =>
  ctx.sql`(${canSeeBook(ctx, b)} and ${fitsShelf(ctx, s, b)})`;
const fitsShelf = (ctx: Ctx, s: string, b: string): Condition =>
  ctx.sql`(not ${sharedShelf(ctx, s)} or ${sharedBook(ctx, b)})`;

// ---------------------------------------------------------------------------- conditions: always private

/** Places `p`. */
export const ownPlace = (ctx: Ctx, p: string): Condition => mine.place(ctx, p);
/** Decks `d`. Everyone has their own of a book, with the cards they made. */
export const ownDeck = (ctx: Ctx, d: string): Condition => mine.deck(ctx, d);
/** Cards `c`: those of one's own deck. It says nothing about whether they still see its book. */
export const ownCard = (ctx: Ctx, c: string): Condition =>
  ctx.sql`exists (select 1 from decks od where od.id = ${ctx.sql(c)}.deck_id and ${ownDeck(ctx, 'od')})`;
/** Schedules `cs` (card_states): when a card comes up for the viewer, and whether they put it aside. */
export const ownSchedule = (ctx: Ctx, cs: string): Condition => mine.schedule(ctx, cs);
/** Reviews `r` of cards. */
export const ownReview = (ctx: Ctx, r: string): Condition => mine.review(ctx, r);
/** Settings `st` (user_settings). */
export const ownSetting = (ctx: Ctx, st: string): Condition => mine.setting(ctx, st);
/** Choices `ub` for a book (user_books): which of its editions open. */
export const ownChoice = (ctx: Ctx, ub: string): Condition => mine.choice(ctx, ub);

/** Needs a look `n`: about the viewer's own files. */
export const ownNeedsLook = (ctx: Ctx, n: string): Condition => mine.needsLook(ctx, n);

/** Jobs `j` the viewer started. The server's own (a scheduled scan) are for whoever runs it. */
export function ownJob(ctx: Ctx, j: string): Condition {
  const { sql, viewer } = ctx;
  if (viewer.kind === 'system') return sql`true`;
  return sql`(${sql(j)}.user_id = ${viewer.userId}::uuid
    ${viewer.role === 'owner' ? sql`or ${sql(j)}.user_id is null` : sql``})`;
}

/** Whether a file someone sent (uploads.ts) is the viewer's. Older ones don't say whose they are. */
export function ownUpload(ctx: Ctx, userId: string | undefined): boolean {
  const { viewer } = ctx;
  if (viewer.kind === 'system') return true;
  return userId ? userId === viewer.userId : viewer.role === 'owner';
}

// ---------------------------------------------------------------------------- checks

export interface BookRef {
  id: string;
  title: string;
  folder: string;
  /** Whether the viewer added it. Adding a file to someone else's book leaves the book as it is. */
  own: boolean;
  /** Whether everyone sees it */
  shared: boolean;
}

async function bookRef(ctx: Ctx, id: string, hold = false): Promise<BookRef> {
  const [b] = await ctx.sql<BookRef[]>`
    select b.id, b.title, b.folder, ${ownBook(ctx, 'b')} as own, ${sharedBook(ctx, 'b')} as shared from books b
    where b.id = ${id}::uuid and ${inLibrary(ctx, 'b')} ${hold ? ctx.sql`for key share` : ctx.sql``}`;
  if (!b) throw notFound('Book not found.');
  return b;
}

/** A book in the library, to read or to add something of one's own to. */
export const seeBook = (ctx: Ctx, id: string): Promise<BookRef> => bookRef(ctx, id);

/**
 * The same inside a transaction that adds something to the book: until that is over it can't be moved, deleted or
 * kept from the viewer (`lockBooks` in library.ts waits for this, and this for that).
 */
export const holdBook = (ctx: Ctx, id: string): Promise<BookRef> => bookRef(ctx, id, true);

/** A book in the library, to change or remove. */
export async function changeBook(ctx: Ctx, id: string): Promise<BookRef> {
  const b = await bookRef(ctx, id);
  if (!b.own) throw notYours('book');
  return b;
}

export interface EditionRef {
  id: string;
  book_id: string;
  kind: 'ebook' | 'audiobook';
  folder: string;
  version: number;
  provenance: StoredProvenance | null;
  chapters: StoredChapter[];
  duration_ms: number | null;
}

async function editionRef(ctx: Ctx, id: string, where: Condition) {
  const [e] = await ctx.sql<(EditionRef & { own: boolean })[]>`
    select e.id, e.book_id, e.kind, b.folder, e.version, e.provenance, e.chapters, e.duration_ms,
      ${ownEdition(ctx, 'e', 'b')} as own
    from editions e join books b on b.id = e.book_id where e.id = ${id}::uuid and ${where}`;
  if (!e) throw notFound('Edition not found.');
  return e;
}

/** An edition of a book in the library. */
export const seeEdition = (ctx: Ctx, id: string): Promise<EditionRef> =>
  editionRef(ctx, id, editionInLibrary(ctx, 'e'));

/** An edition, also of one's own book in the trash: an app that has it open can finish what it does. */
export const openEdition = (ctx: Ctx, id: string): Promise<EditionRef> =>
  editionRef(ctx, id, canSeeEdition(ctx, 'e'));

/** An edition of a book in the library, to change, add to or remove. */
export async function changeEdition(ctx: Ctx, id: string): Promise<EditionRef> {
  const e = await editionRef(ctx, id, editionInLibrary(ctx, 'e'));
  if (!e.own) throw notYours('edition');
  return e;
}

/**
 * What is about to happen to an edition: it leaves its book, gets hidden, or gets another extent. With `hidden_again`
 * it is hidden after being shown, to know whether showing it could be taken back.
 */
export type Change = 'gone' | 'hidden' | 'hidden_again' | { extent: string };

/**
 * Whether a change to an edition would take from others what they have of a shared book: the last of its own files
 * they can open, or the last in full while the book still has one that is kept from them. Excerpts, adaptations and
 * companions are what they have only where they see nothing in full. What others added doesn't count, since they can
 * take that away again. A book that has nothing for them already stays as it is. Ask with the book held.
 */
export async function takesFromOthers(
  ctx: Ctx,
  editionId: string,
  change: Change,
): Promise<boolean> {
  const { sql } = ctx;
  const changed = sql`e.id = ${editionId}::uuid`;
  const stays = change === 'gone' ? sql`not (${changed})` : sql`true`;
  const hides = change === 'hidden' || change === 'hidden_again';
  const before =
    change === 'hidden_again'
      ? sql`(e.hidden_at is null or ${changed})`
      : sql`(e.hidden_at is null)`;
  const shown = hides
    ? sql`(e.hidden_at is null and not (${changed}))`
    : sql`(e.hidden_at is null)`;
  const extent =
    typeof change === 'object'
      ? sql`(case when ${changed} then ${change.extent} else e.extent end)`
      : sql`e.extent`;
  const [b] = await sql<{ takes: boolean }[]>`
    with own as (
      select ${openable(ctx, 'e')} as can, ${before} as was_shown, e.extent = 'full' as was_full,
        ${stays} as stays, ${shown} as shown, ${extent} = 'full' as is_full
      from editions x join books b on b.id = x.book_id and ${shared.book(ctx, 'b')}
      join editions e on e.book_id = x.book_id and ${followsBook(ctx, 'e')}
      where x.id = ${editionId}::uuid)
    select coalesce(
      (bool_or(can and was_shown) and not coalesce(bool_or(can and stays and shown), false))
      or (bool_or(can and was_shown and was_full) and not coalesce(bool_or(can and stays and shown and is_full), false)
        and bool_or(can and stays and is_full)), false) as takes
    from own`;
  return b!.takes;
}

/**
 * Why a book can't be shared: others would find nothing of its own to open in it. Null when they would find something.
 */
export async function nothingToShare(
  ctx: Ctx,
  bookId: string,
): Promise<'no_files' | 'all_hidden' | 'cannot_open' | null> {
  const [b] = await ctx.sql<{ files: number; hidden: boolean; shown: boolean }[]>`
    select count(*)::int as files,
      coalesce(bool_or(e.hidden_at is not null and ${openable(ctx, 'e')}), false) as hidden,
      coalesce(bool_or(e.hidden_at is null and ${openable(ctx, 'e')}), false) as shown
    from editions e where e.book_id = ${bookId}::uuid and ${followsBook(ctx, 'e')}`;
  if (b!.shown) return null;
  return !b!.files ? 'no_files' : b!.hidden ? 'all_hidden' : 'cannot_open';
}

/**
 * A summary, notes, transcript or read-along (already seen by the viewer), to change or remove. A transcript or
 * read-along belongs to its audiobook, the first of its editions, so it takes being able to change that.
 */
export async function changeDerived(ctx: Ctx, id: string): Promise<void> {
  const [i] = await ctx.sql`
    select 1 from derived_items i where i.id = ${id}::uuid and case when ${goesWithEditions(ctx, 'i')}
      then exists (select 1 from editions e join books b on b.id = e.book_id
        where e.id = i.sources[1] and ${ownEdition(ctx, 'e', 'b')})
      else ${mine.derived(ctx, 'i')} end`;
  if (!i) throw forbidden('Only the person who made this can change it.');
}

/** A card of the viewer's, on a book they see; also of their own book in the trash (`openEdition` says why). */
export async function seeCard(ctx: Ctx, id: string): Promise<void> {
  const [c] = await ctx.sql`
    select 1 from cards c join books b on b.id = c.book_id
    where c.id = ${id}::uuid and ${canSeeBook(ctx, 'b')} and ${ownCard(ctx, 'c')}`;
  if (!c) throw notFound('Card not found.');
}

export interface ShelfRef {
  id: string;
  name: string;
  /** Of the shared library */
  shared: boolean;
}

async function shelfRef(ctx: PersonCtx, id: string, lock: Condition) {
  const [s] = await ctx.sql<(ShelfRef & { changeable: boolean })[]>`
    select s.id, s.name, ${sharedShelf(ctx, 's')} as shared, ${canChangeShelf(ctx, 's')} as changeable
    from shelves s where s.id = ${id}::uuid and ${canSeeShelf(ctx, 's')} ${lock}`;
  if (!s) throw notFound('Shelf not found.');
  return s;
}

/** A shelf to put books on, inside the transaction that does it: until that is over it can't be deleted. */
export const holdShelf = (ctx: PersonCtx, id: string): Promise<ShelfRef> =>
  shelfRef(ctx, id, ctx.sql`for key share`);

/** For an app from before shared shelves, which would say that a shelf is only the person's own: not those. */
export interface ChangeShelf {
  onlyOwn?: boolean;
}

/** A shelf to rename or delete, inside the transaction that does it: nothing else is done to it meanwhile. */
export async function changeShelf(
  ctx: PersonCtx,
  id: string,
  { onlyOwn }: ChangeShelf = {},
): Promise<ShelfRef> {
  const s = await shelfRef(ctx, id, ctx.sql`for update`);
  if (!s.changeable)
    throw forbidden(
      'Only the person who made this shelf, or who runs this server, can rename or delete it.',
    );
  if (onlyOwn && s.shared)
    throw forbidden('Everyone here sees this shelf. Update Carrel to rename or delete it.');
  return s;
}

// ---------------------------------------------------------------------------- audiences

const SERVER_OWNER: Audience = { role: 'owner' };
const EVERYONE: Audience = { everyone: true };

/**
 * Everyone who can see any of these books. Ask before removing one or hiding it from someone, so they still
 * hear that it's gone.
 */
export async function audienceOfBook(ctx: Ctx, ...bookIds: string[]): Promise<Audience> {
  const rows = await ctx.sql<{ owner_id: string; everyone: boolean }[]>`
    select b.owner_id, ${shared.book(ctx, 'b')} and b.deleted_at is null as everyone
    from books b where b.id = any(${bookIds}::uuid[])`;
  if (rows.some((b) => b.everyone)) return EVERYONE;
  return { people: [...new Set(rows.map((b) => b.owner_id))] };
}

/** Everyone who can see an edition: fewer people than its book, when someone keeps it to themselves. */
export async function audienceOfEdition(ctx: Ctx, editionId: string): Promise<Audience> {
  const [e] = await ctx.sql<
    {
      book_id: string;
      added_by: string | null;
      owner_id: string;
      with_book: boolean;
      offered: boolean;
    }[]
  >`
    select e.book_id, e.added_by, b.owner_id, ${fillsBook(ctx, 'e')} or ${shared.edition(ctx, 'e')} as with_book,
      e.shared_at is not null as offered
    from editions e join books b on b.id = e.book_id where e.id = ${editionId}::uuid`;
  if (!e) return { people: [] };
  const book = await audienceOfBook(ctx, e.book_id);
  if (e.with_book) return book;
  if (!e.added_by) return { people: [e.owner_id] };
  // Whoever added it sees it for as long as they see the book, and the book's owner if it's them who hid it.
  return {
    people: [...('everyone' in book ? [e.added_by] : []), ...(e.offered ? [e.owner_id] : [])],
  };
}

/** Who is in one of the audiences or both: for what someone sees before a change, or after it. */
export function either(a: Audience, b: Audience): Audience {
  if ('role' in a || 'role' in b)
    throw new Error('A book’s audience is never whoever runs the server.');
  if ('everyone' in a || 'everyone' in b) return EVERYONE;
  return { people: [...new Set([...a.people, ...b.people])] };
}

/** Whether everyone in the first audience is in the second too. */
export const within = (a: Audience, b: Audience): boolean =>
  'everyone' in b ||
  ('people' in a && 'people' in b && a.people.every((p) => b.people.includes(p)));

/** Who is in both audiences. */
function both(a: Audience, b: Audience): Audience {
  if ('everyone' in a) return b;
  if ('everyone' in b) return a;
  if ('role' in a || 'role' in b)
    throw new Error('A book’s audience is never whoever runs the server.');
  return { people: a.people.filter((p) => b.people.includes(p)) };
}

/**
 * Whoever made a summary or notes, and whoever sees it besides when they share it; for a transcript or read-along,
 * whoever sees all of its editions.
 */
export async function audienceOfDerived(ctx: Ctx, itemId: string): Promise<Audience> {
  const [i] = await ctx.sql<
    {
      owner_id: string;
      sources: string[] | null;
      book_id: string;
      book_owner: string;
      offered: boolean;
      hidden: boolean;
    }[]
  >`
    select i.owner_id, case when ${goesWithEditions(ctx, 'i')} then i.sources end as sources, i.book_id,
      b.owner_id as book_owner, i.shared_at is not null and ${shared.book(ctx, 'b')} as offered,
      i.hidden_at is not null as hidden
    from derived_items i join books b on b.id = i.book_id where i.id = ${itemId}::uuid`;
  if (!i) return { people: [] };
  if (!i.sources) {
    const own: Audience = { people: [i.owner_id] };
    if (!i.offered) return own;
    return either(
      own,
      i.hidden ? { people: [i.book_owner] } : await audienceOfBook(ctx, i.book_id),
    );
  }
  let to: Audience = i.sources.length ? EVERYONE : { people: [] };
  for (const e of i.sources) to = both(to, await audienceOfEdition(ctx, e));
  return to;
}

/** Everyone, about a shelf of the shared library. Nobody hears of the others: their name says something. */
export const audienceOfShelf = (s: { shared?: boolean | undefined }): Audience | null =>
  s.shared ? EVERYONE : null;

/** Only the viewer, on all their devices: places, their schedule of a card, which edition opens. */
export const onlyMe = (ctx: PersonCtx): Audience => ({ people: [ctx.viewer.userId] });

/** Something about someone's own account. */
export const onlyThem = (userId: string): Audience => ({ people: [userId] });

/** Whoever a job runs for. */
export const audienceOfJob = (userId: string | null): Audience =>
  userId ? { people: [userId] } : SERVER_OWNER;

/** Whoever runs the server: sources and scans. */
export const whoRunsServer = SERVER_OWNER;

/** Which live updates a person's connection gets. */
export function mayHear(ctx: PersonCtx): (to: Audience) => boolean {
  const { userId, role } = ctx.viewer;
  return (to) =>
    'everyone' in to || ('people' in to ? to.people.includes(userId) : to.role === role);
}
