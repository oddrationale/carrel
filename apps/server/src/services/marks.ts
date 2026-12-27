import type postgres from 'postgres';
import type {
  Bookmark,
  Highlight,
  PlaceHighlightRequest,
  PutBookmarkRequest,
  PutHighlightRequest,
} from '@carrel/shared';
import type { HighlightSync } from '../db/schema.js';
import { badRequest, conflict, HttpError, notFound } from '../lib/http.js';
import { publish } from '../lib/events.js';
import {
  canSeeEdition,
  editionInLibrary,
  onlyMe,
  openable,
  openEdition,
  ownMark,
} from './access.js';
import { forPerson, type PersonCtx } from './context.js';

type Kind = 'bookmark' | 'highlight';

interface Row {
  id: string;
  kind: Kind;
  edition_id: string;
  locator: Bookmark['locator'] | Highlight['locator'];
  fraction: number;
  label: string;
  name: string | null;
  text: string | null;
  before: string | null;
  after: string | null;
  color: Highlight['color'];
  note: string | null;
  highlight_sync: HighlightSync | null;
  created_at: Date;
  changed_at: Date;
  client_changed_at: Date | null;
  deleted_at: Date | null;
}

const markOf = (r: Row) => ({
  id: r.id,
  editionId: r.edition_id,
  fraction: r.fraction,
  label: r.label,
  createdAt: r.created_at.toISOString(),
  changedAt: r.changed_at.toISOString(),
});

const bookmarkOf = (r: Row): Bookmark => ({
  ...markOf(r),
  locator: r.locator as Bookmark['locator'],
  name: r.name,
});

const highlightOf = (r: Row): Highlight => ({
  ...markOf(r),
  locator: r.locator as Highlight['locator'],
  text: r.text,
  before: r.before,
  after: r.after,
  color: r.color,
  note: r.note,
  version: r.highlight_sync!.version,
  ...(r.highlight_sync!.moved ? { moved: r.highlight_sync!.moved } : {}),
});

async function listMarks(ctx: PersonCtx, kind: Kind) {
  return ctx.sql<Row[]>`
    select m.* from marks m join editions e on e.id = m.edition_id
    where ${ownMark(ctx, 'm')} and ${editionInLibrary(ctx, 'e')}
      and m.kind = ${kind} and m.deleted_at is null order by m.id`;
}

export const listBookmarks = async (ctx: PersonCtx) => ({
  items: (await listMarks(ctx, 'bookmark')).map(bookmarkOf),
});
export const listHighlights = async (ctx: PersonCtx) => ({
  items: (await listMarks(ctx, 'highlight')).map(highlightOf),
});

export async function countMarks(ctx: PersonCtx, kind: Kind, editionId: string) {
  const [row] = await ctx.sql<{ n: number }[]>`
    select count(*)::int n from marks m
    where ${ownMark(ctx, 'm')} and m.edition_id = ${editionId}::uuid
      and m.kind = ${kind} and m.deleted_at is null`;
  return row!.n;
}

/**
 * The ebook that the viewer's highlights move to when this one is deleted: another one of the book that they can open,
 * the same format first.
 */
export async function nextHomeOf(ctx: PersonCtx, editionId: string) {
  const [to] = await ctx.sql<{ id: string }[]>`
    select e.id from editions e join editions gone on gone.book_id = e.book_id
    where gone.id = ${editionId}::uuid and e.id <> gone.id and e.kind = 'ebook'
      and ${openable(ctx, 'e')} and ${canSeeEdition(ctx, 'e')}
    order by e.format <> gone.format, e.extent <> 'full', e.created_at, e.id limit 1`;
  return to?.id;
}

/**
 * Before an ebook is deleted, in the same transaction: everyone's highlights in it move to where that person can open
 * them. Those of someone without such an ebook go with it. The first app that opens the new one looks for the places.
 */
export async function moveHighlights(now: PersonCtx, editionId: string): Promise<void> {
  const { sql } = now;
  // (So that nobody adds one until this is over.)
  await sql`select 1 from editions where id = ${editionId}::uuid for update`;
  const people = await sql<{ id: string }[]>`
    select distinct user_id as id from marks
    where edition_id = ${editionId}::uuid and kind = 'highlight' and deleted_at is null order by 1`;
  for (const { id } of people) {
    const theirs = forPerson(now, { id, role: 'member' }, now.viewer.by);
    const to = await nextHomeOf(theirs, editionId);
    if (!to) continue;
    await sql`
      update marks m set edition_id = ${to}::uuid,
        highlight_sync = m.highlight_sync || '{"moved": "unchecked"}'
      where m.edition_id = ${editionId}::uuid and ${ownMark(theirs, 'm')}
        and m.kind = 'highlight' and m.deleted_at is null`;
    await announce(theirs, 'highlight');
  }
}

const title = { bookmark: 'Bookmark', highlight: 'Highlight' };

function checkPerson(ctx: PersonCtx, kind: Kind, userId: string) {
  if (userId !== ctx.viewer.userId)
    throw conflict(`This ${kind} belongs to another account.`, 'other_person');
}

/** Serialize changes for this id, including when it has not been added yet. */
const holding = <T>(ctx: PersonCtx, id: string, work: (now: PersonCtx) => Promise<T>) =>
  ctx.sql.begin(async (tx) => {
    await tx`select pg_advisory_xact_lock(727008, hashtext(${ctx.viewer.userId + ':' + id}))`;
    return work({ ...ctx, sql: tx as unknown as postgres.Sql });
  }) as Promise<T>;

const announce = (ctx: PersonCtx, kind: Kind) =>
  publish(ctx.sql, { type: 'library', data: { reason: `${kind}s` } }, onlyMe(ctx));

function highlightEdit(existing: Row, req: PutHighlightRequest, at: Date) {
  const sync = existing.highlight_sync!;
  if (sync.changes.includes(req.changeId)) return;
  if (req.baseVersion === null || req.baseVersion > sync.version)
    throw conflict('Get the latest highlight before changing it.', 'highlight_version');

  let note = existing.note;
  if (req.note !== undefined && req.note !== note) {
    note = req.note;
    if (req.baseVersion < sync.noteVersion)
      note = [existing.note, req.note].filter(Boolean).join('\n\n---\n\n') || null;
  }
  const colorWins =
    req.color !== undefined && (sync.colorAt === null || at.getTime() > sync.colorAt);
  const color = colorWins ? req.color : existing.color;
  const changed = color !== existing.color || note !== existing.note;
  const version = sync.version + Number(changed);
  return {
    changed,
    color: color ?? null,
    note,
    sync: {
      ...sync,
      version,
      noteVersion: note !== existing.note ? version : sync.noteVersion,
      colorAt: colorWins ? at.getTime() : sync.colorAt,
      changes: [...sync.changes, req.changeId],
    },
  };
}

async function putMark(
  ctx: PersonCtx,
  kind: Kind,
  id: string,
  req: PutBookmarkRequest | PutHighlightRequest,
) {
  checkPerson(ctx, kind, req.userId);
  const clientAt = new Date(req.changedAt);
  const highlight = 'changeId' in req ? req : undefined;
  const result = await holding(ctx, id, async (locked) => {
    const { sql } = locked;
    const [existing] = await sql<Row[]>`
      select * from marks m where m.id = ${id} and ${ownMark(locked, 'm')} for update`;
    if (existing && existing.kind !== kind) throw notFound(`${title[kind]} not found.`);
    if (existing?.deleted_at) throw new HttpError(410, 'deleted', `${title[kind]} deleted.`);
    if (!existing && highlight && highlight.baseVersion !== null)
      throw notFound('Highlight not found.');
    // Like places, an app may finish a write to its own book in the trash.
    const edition = await openEdition(locked, existing?.edition_id ?? req.editionId);
    const at = new Date(Math.min(clientAt.getTime(), Date.now()));
    const name = 'name' in req ? req.name : null;
    if (!existing) {
      // (One that had moved can come back by Undo. Its place is looked for like before.)
      if (
        highlight &&
        !highlight.moved &&
        edition.format !== ('cfi' in highlight.locator ? 'epub' : 'pdf')
      )
        throw badRequest('The highlight does not match this ebook.');
      const sync: HighlightSync | null = highlight
        ? {
            version: 1,
            noteVersion: 1,
            colorAt: highlight.color === undefined ? null : at.getTime(),
            changes: [highlight.changeId],
            ...(highlight.moved ? { moved: highlight.moved } : {}),
          }
        : null;
      const [row] = await sql<Row[]>`
        insert into marks (user_id, id, edition_id, kind, locator, fraction, label, name,
          created_at, changed_at, client_changed_at, text, before, after, color, note, highlight_sync)
        values (${ctx.viewer.userId}, ${id}, ${edition.id}, ${kind},
          ${sql.json(highlight ? highlight.locator : { ...req.locator, editionId: edition.id })},
          ${req.fraction}, ${req.label}, ${name}, ${new Date(Math.min(Date.parse(req.createdAt), at.getTime()))},
          ${at}, ${clientAt}, ${highlight?.text ?? null}, ${highlight?.before ?? null},
          ${highlight?.after ?? null}, ${highlight?.color ?? null}, ${highlight?.note ?? null},
          ${sync ? sql.json(sync) : null})
        returning *`;
      return { row: row!, changed: true };
    }
    if (highlight) {
      const edit = highlightEdit(existing, highlight, at);
      if (!edit) return { row: existing, changed: false };
      const [row] = await sql<Row[]>`
        update marks m set color = ${edit.color}, note = ${edit.note},
          highlight_sync = ${sql.json(edit.sync)},
          changed_at = ${edit.changed && at > existing.changed_at ? at : existing.changed_at}
        where m.id = ${id} and ${ownMark(locked, 'm')} returning *`;
      return { row: row!, changed: edit.changed };
    }
    if (at <= existing.changed_at || clientAt.getTime() === existing.client_changed_at?.getTime())
      return { row: existing, changed: false };
    const [row] = await sql<Row[]>`
      update marks m set name = ${name}, changed_at = ${at}, client_changed_at = ${clientAt}
      where m.id = ${id} and ${ownMark(locked, 'm')} returning *`;
    return { row: row!, changed: true };
  }).catch((err: { code?: string; constraint_name?: string }) => {
    if (err.code === '23503' && err.constraint_name === 'marks_edition_id_editions_id_fk')
      throw notFound('Edition not found.');
    throw err;
  });
  if (result.changed) void announce(ctx, kind);
  return result.row;
}

export const putBookmark = async (ctx: PersonCtx, id: string, req: PutBookmarkRequest) =>
  bookmarkOf(
    await putMark(ctx, 'bookmark', id, { ...req, name: req.name?.replaceAll('\0', '') ?? null }),
  );
export const putHighlight = async (ctx: PersonCtx, id: string, req: PutHighlightRequest) =>
  highlightOf(
    await putMark(ctx, 'highlight', id, {
      ...req,
      text: req.text?.replaceAll('\0', '') ?? req.text,
      before: req.before?.replaceAll('\0', '') ?? req.before,
      after: req.after?.replaceAll('\0', '') ?? req.after,
      note: req.note?.replaceAll('\0', '') ?? req.note,
    }),
  );

/**
 * An app looked for a highlight that moved. A place that was found stays, so it doesn't matter which app is first, or
 * whether another one says it isn't there.
 */
export async function placeHighlight(ctx: PersonCtx, id: string, req: PlaceHighlightRequest) {
  checkPerson(ctx, 'highlight', req.userId);
  const { sql } = ctx;
  const edition = await openEdition(ctx, req.editionId);
  const { place } = req;
  if (place && edition.format !== ('cfi' in place.locator ? 'epub' : 'pdf'))
    throw badRequest('The place does not match this ebook.');
  const mine = sql`m.id = ${id} and ${ownMark(ctx, 'm')} and m.kind = 'highlight'`;
  const looked = sql`${mine} and m.deleted_at is null and m.edition_id = ${edition.id}::uuid`;
  const [saved] = place
    ? await sql<Row[]>`
        update marks m set locator = ${sql.json(place.locator)}, fraction = ${place.fraction},
          label = ${place.label}, highlight_sync = m.highlight_sync - 'moved'
        where ${looked} and m.highlight_sync->>'moved' is not null returning *`
    : await sql<Row[]>`
        update marks m set highlight_sync = m.highlight_sync || '{"moved": "not_found"}'
        where ${looked} and m.highlight_sync->>'moved' = 'unchecked' returning *`;
  if (saved) {
    void announce(ctx, 'highlight');
    return highlightOf(saved);
  }
  const [as] = await sql<Row[]>`select m.* from marks m where ${mine}`;
  if (!as) throw notFound('Highlight not found.');
  if (as.deleted_at) throw new HttpError(410, 'deleted', 'Highlight deleted.');
  return highlightOf(as);
}

export async function deleteMark(ctx: PersonCtx, kind: Kind, id: string, userId: string) {
  checkPerson(ctx, kind, userId);
  const changed = await holding(ctx, id, async (locked) => {
    const rows = await locked.sql`
      update marks m set deleted_at = now(), locator = '{}'::jsonb, fraction = 0, label = '',
        name = null, client_changed_at = null, text = null, before = null, after = null,
        color = null, note = null, highlight_sync = null
      where m.id = ${id} and ${ownMark(locked, 'm')} and m.kind = ${kind} and m.deleted_at is null
      returning m.id`;
    return rows.count > 0;
  });
  if (changed) void announce(ctx, kind);
}
