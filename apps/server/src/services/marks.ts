import type postgres from 'postgres';
import type { Bookmark, Highlight, PutBookmarkRequest, PutHighlightRequest } from '@carrel/shared';
import type { HighlightSync } from '../db/schema.js';
import { badRequest, conflict, HttpError, notFound } from '../lib/http.js';
import { publish } from '../lib/events.js';
import { editionInLibrary, onlyMe, openEdition, ownMark } from './access.js';
import type { PersonCtx } from './context.js';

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

export async function countHighlights(ctx: PersonCtx, editionId: string) {
  const [row] = await ctx.sql<{ n: number }[]>`
    select count(*)::int n from marks m
    where ${ownMark(ctx, 'm')} and m.edition_id = ${editionId}::uuid
      and m.kind = 'highlight' and m.deleted_at is null`;
  return row!.n;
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

function announce(ctx: PersonCtx, kind: Kind) {
  void publish(ctx.sql, { type: 'library', data: { reason: `${kind}s` } }, onlyMe(ctx));
}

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
      if (highlight && edition.format !== ('cfi' in highlight.locator ? 'epub' : 'pdf'))
        throw badRequest('The highlight does not match this ebook.');
      const sync: HighlightSync | null = highlight
        ? {
            version: 1,
            noteVersion: 1,
            colorAt: highlight.color === undefined ? null : at.getTime(),
            changes: [highlight.changeId],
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
  if (result.changed) announce(ctx, kind);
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
  if (changed) announce(ctx, kind);
}
