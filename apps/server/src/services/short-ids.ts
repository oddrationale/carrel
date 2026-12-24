/**
 * Short ids for agents: the first characters of an id say which one it is among all that the viewer can see, and take
 * far fewer tokens than the whole of it. Every id is made at random, so eight of them nearly always do.
 *
 * A short id only finds the whole one. What may be done with it is checked by whoever uses it, as with any id.
 */
import { badRequest, notFound } from '../lib/http.js';
import {
  canSeeBook,
  canSeeEdition,
  canSeeShelf,
  inLibrary,
  ownCard,
  ownNeedsLook,
  showsDerived,
  type Condition,
} from './access.js';
import type { PersonCtx } from './context.js';

/** What agents get ids of: where it is kept, and which rows `t` the viewer sees. */
const KINDS = {
  book: { table: 'books', name: 'book', sees: canSeeBook },
  edition: { table: 'editions', name: 'edition', sees: canSeeEdition },
  author: {
    table: 'authors',
    name: 'author',
    sees: (ctx: PersonCtx, a: string) => ctx.sql`exists (
      select 1 from book_authors ba join books b on b.id = ba.book_id
      where ba.author_id = ${ctx.sql(a)}.id and ${inLibrary(ctx, 'b')})`,
  },
  shelf: { table: 'shelves', name: 'shelf', sees: canSeeShelf },
  card: { table: 'cards', name: 'card', sees: ownCard },
  note: {
    table: 'derived_items',
    name: 'item',
    sees: (ctx: PersonCtx, i: string) => ctx.sql`(${showsDerived(ctx, i)} and exists (
      select 1 from books b where b.id = ${ctx.sql(i)}.book_id and ${canSeeBook(ctx, 'b')}))`,
  },
  look: { table: 'needs_look', name: 'item', sees: ownNeedsLook },
} satisfies Record<
  string,
  { table: string; name: string; sees: (ctx: PersonCtx, t: string) => Condition }
>;
export type IdKind = keyof typeof KINDS;
export const ID_KINDS = Object.keys(KINDS) as IdKind[];

const LOWEST = '00000000-0000-0000-0000-000000000000';
const HIGHEST = 'ffffffff-ffff-ffff-ffff-ffffffffffff';
const WHOLE = LOWEST.length;
/** Where a short id ends: after a group of characters. */
const LENGTHS = [8, 13, 18, 23, WHOLE];

/** Whether it is an id, or the beginning of one that says enough. */
const isId = (s: string) =>
  s.length >= LENGTHS[0]! &&
  s.length <= WHOLE &&
  /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(s + LOWEST.slice(s.length));

/** An id as someone sent it, or an error. `whole`: no shorter one will do. */
export function readId(sent: string, whole = false): string {
  const id = sent.trim().toLowerCase();
  if (!isId(id) || (whole && id.length < WHOLE))
    throw badRequest('That id isn’t valid. Use one as a tool gave it.');
  return id;
}

/** The whole ids of these. A short one that could be two things the viewer sees is refused, never guessed. */
export async function wholeIds(ctx: PersonCtx, kind: IdKind, sent: string[]): Promise<string[]> {
  const { table, name, sees } = KINDS[kind];
  const found = new Map<string, string>();
  for (const id of new Set(sent.map((s) => readId(s)))) {
    if (id.length === WHOLE) {
      found.set(id, id);
      continue;
    }
    const rows = await ctx.sql<{ id: string }[]>`
      select t.id from ${ctx.sql(table)} t
      where t.id between ${id + LOWEST.slice(id.length)}::uuid and ${id + HIGHEST.slice(id.length)}::uuid
        and ${sees(ctx, 't')} limit 2`;
    if (!rows.length) throw notFound(`There is no ${name} with the id ${id}.`);
    if (rows.length > 1)
      throw badRequest(
        `The id ${id} fits more than one ${name}, so nothing was done. List them again: longer ids tell them apart.`,
      );
    found.set(id, rows[0]!.id);
  }
  return [...new Set(found.values())];
}

/** The shortest that tells each of these ids from all others of its kind that the viewer sees. */
export async function shortIds(
  ctx: PersonCtx,
  kind: IdKind,
  ids: string[],
): Promise<Map<string, string>> {
  const { table, sees } = KINDS[kind];
  const least = LENGTHS[0]!;
  const alike = await ctx.sql<{ id: string; other: string }[]>`
    select w.id, t.id as other from unnest(${ids}::uuid[]) as w (id)
    join ${ctx.sql(table)} t on t.id <> w.id
      and t.id between (left(w.id::text, ${least}) || ${LOWEST.slice(least)})::uuid
        and (left(w.id::text, ${least}) || ${HIGHEST.slice(least)})::uuid
    where ${sees(ctx, 't')}`;
  return new Map(
    ids.map((id) => {
      const others = alike.filter((a) => a.id === id).map((a) => a.other);
      const n = LENGTHS.find((l) => others.every((o) => !o.startsWith(id.slice(0, l))))!;
      return [id, id.slice(0, n)];
    }),
  );
}
