/** The whole id behind a short one in what an agent was told, for a test to look the thing up by. */
import type postgres from 'postgres';

const TABLES = { book: 'books', edition: 'editions', shelf: 'shelves', item: 'derived_items' };

/** The first id of this kind that the text gives. */
export async function idIn(sql: postgres.Sql, kind: keyof typeof TABLES, text: string) {
  // (Books have it in front.)
  const short =
    new RegExp(`\\b${kind}_id: ([0-9a-f-]+)`).exec(text)?.[1] ??
    (kind === 'book' ? /^\[([0-9a-f-]+)\] /m.exec(text)?.[1] : undefined);
  if (!short) throw new Error(`No ${kind}_id in: ${text}`);
  const rows = await sql<{ id: string }[]>`
    select id from ${sql(TABLES[kind])} where id::text like ${`${short}%`}`;
  if (rows.length !== 1) throw new Error(`${rows.length} have the id ${short}`);
  return rows[0]!.id;
}
