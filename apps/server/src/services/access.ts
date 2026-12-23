/**
 * Who may see and change what: the one place with the rules. Everything else asks here, in one of three ways.
 *
 * - **Conditions** (`inLibrary`, `showsEdition`, `ownShelf`, …) are SQL for lists, counts and search. They
 *   take the table's alias in that query. Every query on people's rows needs one.
 * - **Checks** (`seeBook`, `changeEdition`, …) are for one thing by its id. What someone can't see answers
 *   exactly like something that doesn't exist. What they can see but not change answers 403.
 * - **Audiences** (`audienceOfBook`, …) say who a live update goes to.
 *
 * Today nothing in the library has an owner yet: all of it belongs to the first account, who also runs the
 * server, and anyone else has an empty library they can't add to. When rows get owners and can be shared, `mine`,
 * `shared`, `followsBook`, `checkCanAdd` and the audiences change, and what uses them stays as it is.
 */
import type postgres from 'postgres';
import type { Ctx, PersonCtx, Viewer } from './context.js';
import type { Audience } from '../lib/events.js';
import { forbidden, notFound } from '../lib/http.js';
import type { StoredChapter, StoredProvenance } from '../db/schema.js';

export type Condition = postgres.PendingQuery<postgres.Row[]>;

// ---------------------------------------------------------------------------- the rules

/** Whether a row of a table, by its alias in the query, is what the rule says. */
type Rule = (ctx: Ctx, row: string) => Condition;

/**
 * Nothing in the library says whose it is yet: all of it belongs to the first account. That they also run
 * the server has nothing to do with it, so nothing here asks for the role.
 */
const firstAccounts: Rule = ({ sql, viewer }) =>
  viewer.kind === 'system'
    ? sql`true`
    : sql`((select u.id from users u order by u.created_at, u.id limit 1) = ${viewer.userId}::uuid)`;

/** Whose a row is, table by table. */
const mine = {
  book: firstAccounts,
  edition: firstAccounts,
  shelf: firstAccounts,
  place: firstAccounts,
  setting: firstAccounts,
  needsLook: firstAccounts,
  deck: firstAccounts,
  card: firstAccounts,
  review: firstAccounts,
  derived: firstAccounts,
} satisfies Record<string, Rule>;

const nothing: Rule = ({ sql }) => sql`false`;

/** What whoever it belongs to has shared: for now, nothing. */
const shared = {
  book: nothing,
  edition: nothing,
  deck: nothing,
  derived: nothing,
} satisfies Record<string, Rule>;

/** Editions, and what goes with one, that came with their book rather than from someone else: for now, all. */
const followsBook: Rule = ({ sql }) => sql`true`;

/** Runs the server: sources, scans, storage and backups. It says nothing about whose books someone sees. */
const runsServer = (v: Viewer) => v.kind === 'system' || v.role === 'owner';

/**
 * New books, cards, shelves and settings belong to the viewer. Until rows can say so they'd become the
 * server owner's, so nobody else can add any.
 */
export function checkCanAdd(ctx: Ctx): void {
  if (!runsServer(ctx.viewer))
    throw forbidden('This server can’t keep a library for more than one person yet.');
}

/** Sources, scans, storage and backups are about the whole server. */
export function checkRunsServer(ctx: Ctx): void {
  if (!runsServer(ctx.viewer)) throw forbidden('Only the person who runs this server can do this.');
}

/**
 * Work for nobody in particular isn't stopped by who added what. A person who changes something they can
 * see but didn't add gets this.
 */
const notYours = (what: string) =>
  forbidden(`Only the person who added this ${what} can change it.`);

// ---------------------------------------------------------------------------- conditions: books and editions

/** Books `b` the viewer added, in the trash or not. */
export const ownBook = (ctx: Ctx, b: string): Condition => mine.book(ctx, b);

/** Books `b` the viewer can open: their own, also from the trash, and shared ones until they go there. */
export const canSeeBook = (ctx: Ctx, b: string): Condition =>
  ctx.sql`(${mine.book(ctx, b)} or (${shared.book(ctx, b)} and ${ctx.sql(b)}.deleted_at is null))`;

/** Books `b` in the viewer's library or the shared one, without the trash. For every list, count and search. */
export const inLibrary = (ctx: Ctx, b: string): Condition =>
  ctx.sql`(${ctx.sql(b)}.deleted_at is null and ${canSeeBook(ctx, b)})`;

/**
 * Editions `e` the viewer sees **of a book they can see**. Only for a query that has checked the book;
 * otherwise use `canSeeEdition` or `editionInLibrary`.
 */
export const showsEdition = (ctx: Ctx, e: string): Condition =>
  ctx.sql`(${followsBook(ctx, e)} or ${mine.edition(ctx, e)} or ${shared.edition(ctx, e)})`;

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

/**
 * Summaries, notes, transcripts and read-along `i` the viewer sees of a book they can see: what they made and
 * what was shared. A transcript or read-along goes with its editions instead.
 */
export const showsDerived = (ctx: Ctx, i: string): Condition =>
  ctx.sql`(${mine.derived(ctx, i)} or ${shared.derived(ctx, i)})`;

/** Decks `d` whose cards the viewer can read: their own and shared ones. */
export const showsDeck = (ctx: Ctx, d: string): Condition =>
  ctx.sql`(${mine.deck(ctx, d)} or ${shared.deck(ctx, d)})`;

/** Cards `c` the viewer made, so may change. */
export const ownCard = (ctx: Ctx, c: string): Condition => mine.card(ctx, c);

/** Cards `c` the viewer studies: they come up in their reviews and count as due. */
export const studiesCard = (ctx: Ctx, c: string): Condition => mine.card(ctx, c);

// ---------------------------------------------------------------------------- conditions: always private

/** Places `p`. */
export const ownPlace = (ctx: Ctx, p: string): Condition => mine.place(ctx, p);
/** Shelves `s`. */
export const ownShelf = (ctx: Ctx, s: string): Condition => mine.shelf(ctx, s);
/** Reviews `r` of cards. */
export const ownReview = (ctx: Ctx, r: string): Condition => mine.review(ctx, r);
/** Settings `st`. */
export const ownSetting = (ctx: Ctx, st: string): Condition => mine.setting(ctx, st);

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
}

async function bookRef(ctx: Ctx, id: string): Promise<BookRef> {
  const [b] = await ctx.sql<BookRef[]>`
    select b.id, b.title, b.folder, ${ownBook(ctx, 'b')} as own from books b
    where b.id = ${id}::uuid and ${inLibrary(ctx, 'b')}`;
  if (!b) throw notFound('Book not found.');
  return b;
}

/** A book in the library, to read or to add something of one's own to. */
export const seeBook = (ctx: Ctx, id: string): Promise<BookRef> => bookRef(ctx, id);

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

/** A summary, notes, transcript or read-along (already seen by the viewer), to change or remove. */
export async function changeDerived(ctx: Ctx, id: string): Promise<void> {
  const [i] = await ctx.sql`
    select 1 from derived_items i where i.id = ${id}::uuid and ${mine.derived(ctx, 'i')}`;
  if (!i) throw forbidden('Only the person who made this can change it.');
}

/** A shelf, to show or change. */
export async function seeShelf(ctx: PersonCtx, id: string): Promise<void> {
  const [s] = await ctx.sql`
    select 1 from shelves s where s.id = ${id}::uuid and ${ownShelf(ctx, 's')}`;
  if (!s) throw notFound('Shelf not found.');
}

// ---------------------------------------------------------------------------- audiences

const SERVER_OWNER: Audience = { role: 'owner' };

/**
 * Everyone who can see any of these books. Ask before removing one or hiding it from someone, so they still
 * hear that it's gone. (These will look in the database, so they already are promises.)
 */
export const audienceOfBook = async (_ctx: Ctx, ..._bookIds: string[]): Promise<Audience> =>
  SERVER_OWNER;

/** Everyone who can see an edition: fewer people than its book, when someone keeps it to themselves. */
export const audienceOfEdition = async (_ctx: Ctx, _editionId: string): Promise<Audience> =>
  SERVER_OWNER;

/** Everyone who can see a summary, notes, a transcript or read-along. */
export const audienceOfDerived = async (_ctx: Ctx, _itemId: string): Promise<Audience> =>
  SERVER_OWNER;

/** Only the viewer, on all their devices: places, cards. */
export const onlyMe = (ctx: PersonCtx): Audience => ({ people: [ctx.viewer.userId] });

/** Whoever a job runs for. */
export const audienceOfJob = (userId: string | null): Audience =>
  userId ? { people: [userId] } : SERVER_OWNER;

/** Whoever runs the server: sources and scans. */
export const whoRunsServer = SERVER_OWNER;

/** Which live updates a person's connection gets. */
export function mayHear(ctx: PersonCtx): (to: Audience) => boolean {
  const { userId, role } = ctx.viewer;
  return (to) => ('people' in to ? to.people.includes(userId) : to.role === role);
}
