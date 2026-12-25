import type postgres from 'postgres';
import type { Bookmark, BookmarkList, PutBookmarkRequest } from '@carrel/shared';
import { conflict, HttpError, notFound } from '../lib/http.js';
import { publish } from '../lib/events.js';
import { editionInLibrary, onlyMe, openEdition, ownMark } from './access.js';
import type { PersonCtx } from './context.js';

interface Row {
  id: string;
  kind: string;
  edition_id: string;
  locator: Bookmark['locator'];
  fraction: number;
  label: string;
  name: string | null;
  created_at: Date;
  changed_at: Date;
  client_changed_at: Date | null;
  deleted_at: Date | null;
}

const bookmarkOf = (r: Row): Bookmark => ({
  id: r.id,
  editionId: r.edition_id,
  locator: r.locator,
  fraction: r.fraction,
  label: r.label,
  name: r.name,
  createdAt: r.created_at.toISOString(),
  changedAt: r.changed_at.toISOString(),
});

export async function listBookmarks(ctx: PersonCtx): Promise<BookmarkList> {
  const rows = await ctx.sql<Row[]>`
    select m.* from marks m join editions e on e.id = m.edition_id
    where ${ownMark(ctx, 'm')} and ${editionInLibrary(ctx, 'e')}
      and m.kind = 'bookmark' and m.deleted_at is null order by m.id`;
  return { items: rows.map(bookmarkOf) };
}

function checkPerson(ctx: PersonCtx, userId: string) {
  if (userId !== ctx.viewer.userId)
    throw conflict('This bookmark belongs to another account.', 'other_person');
}

/** Serialize changes for this id, including when the bookmark hasn't been added yet. */
const holding = <T>(ctx: PersonCtx, id: string, work: (now: PersonCtx) => Promise<T>) =>
  ctx.sql.begin(async (tx) => {
    await tx`select pg_advisory_xact_lock(727008, hashtext(${ctx.viewer.userId + ':' + id}))`;
    return work({ ...ctx, sql: tx as unknown as postgres.Sql });
  }) as Promise<T>;

function announce(ctx: PersonCtx) {
  void publish(ctx.sql, { type: 'library', data: { reason: 'bookmarks' } }, onlyMe(ctx));
}

export async function putBookmark(ctx: PersonCtx, id: string, req: PutBookmarkRequest) {
  checkPerson(ctx, req.userId);
  const clientAt = new Date(req.changedAt);
  const result = await holding(ctx, id, async (locked) => {
    const { sql } = locked;
    const [existing] = await sql<Row[]>`
      select * from marks m where m.id = ${id} and ${ownMark(locked, 'm')} for update`;
    if (existing && existing.kind !== 'bookmark') throw notFound('Bookmark not found.');
    if (existing?.deleted_at) throw new HttpError(410, 'deleted', 'Bookmark deleted.');
    // Like places, an app may finish a write to its own book in the trash.
    const edition = await openEdition(locked, existing?.edition_id ?? req.editionId);
    const at = new Date(Math.min(clientAt.getTime(), Date.now()));
    if (
      existing &&
      (at <= existing.changed_at || clientAt.getTime() === existing.client_changed_at?.getTime())
    )
      return { row: existing, changed: false };
    const [row] = existing
      ? await sql<Row[]>`
          update marks m set name = ${req.name}, changed_at = ${at}, client_changed_at = ${clientAt}
          where m.id = ${id} and ${ownMark(locked, 'm')} returning *`
      : await sql<Row[]>`
          insert into marks (user_id, id, edition_id, locator, fraction, label, name, created_at, changed_at, client_changed_at)
          values (${ctx.viewer.userId}, ${id}, ${edition.id},
            ${sql.json({ ...req.locator, editionId: edition.id })}, ${req.fraction}, ${req.label}, ${req.name},
            ${new Date(Math.min(Date.parse(req.createdAt), at.getTime()))}, ${at}, ${clientAt})
          returning *`;
    return { row: row!, changed: true };
  }).catch((err: { code?: string; constraint_name?: string }) => {
    if (err.code === '23503' && err.constraint_name === 'marks_edition_id_editions_id_fk')
      throw notFound('Edition not found.');
    throw err;
  });
  if (result.changed) announce(ctx);
  return bookmarkOf(result.row);
}

export async function deleteBookmark(ctx: PersonCtx, id: string, userId: string) {
  checkPerson(ctx, userId);
  const changed = await holding(ctx, id, async (locked) => {
    const rows = await locked.sql`
      update marks m set deleted_at = now(), locator = '{}'::jsonb, fraction = 0, label = '',
        name = null, client_changed_at = null
      where m.id = ${id} and ${ownMark(locked, 'm')} and m.kind = 'bookmark' and m.deleted_at is null
      returning m.id`;
    return rows.count > 0;
  });
  if (changed) announce(ctx);
}
