/**
 * Saved views: a place in the library and how it is narrowed, under a name. They are a person's own. Each is a
 * setting of theirs under a key of its own, so that saving, renaming and deleting one never writes over another
 * that a second device has just saved.
 */
import { randomUUID } from 'node:crypto';
import type postgres from 'postgres';
import { SavedView, VIEWS_MAX, type SaveViewRequest, type ViewsResponse } from '@carrel/shared';
import type { PersonCtx } from './context.js';
import { ownSetting } from './access.js';
import { conflict, notFound } from '../lib/http.js';
import { inQuotes } from '../lib/names.js';

const PREFIX = 'view:';
/** With the person, the lock on their views. */
const VIEWS_LOCK = 727005;

export async function listViews(ctx: PersonCtx): Promise<ViewsResponse> {
  const rows = await ctx.sql<{ key: string; value: object }[]>`
    select st.key, st.value from user_settings st
    where starts_with(st.key, ${PREFIX}) and ${ownSetting(ctx, 'st')}`;
  const items = rows.flatMap((r) => {
    const view = SavedView.safeParse({ ...r.value, id: r.key.slice(PREFIX.length) });
    return view.success ? [view.data] : [];
  });
  return { items: items.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id)) };
}

/** Holds this person's views, so that two devices can't both take the last place, or the same name. */
const holding = <T>(ctx: PersonCtx, work: (now: PersonCtx) => Promise<T>): Promise<T> =>
  ctx.sql.begin(async (tx) => {
    await tx`select pg_advisory_xact_lock(${VIEWS_LOCK}, hashtext(${ctx.viewer.userId}))`;
    return work({ ...ctx, sql: tx as unknown as postgres.Sql });
  }) as Promise<T>;

const sameName = (a: string, b: string) => a.toLocaleLowerCase() === b.toLocaleLowerCase();

const nameTaken = (name: string) =>
  conflict(`You already have a view called “${inQuotes(name)}”.`, 'name_taken');

export function saveView(ctx: PersonCtx, req: SaveViewRequest): Promise<SavedView> {
  return holding(ctx, async (now) => {
    const { items } = await listViews(now);
    const before = items.find((v) => sameName(v.name, req.name));
    if (before && !req.replace) throw nameTaken(before.name);
    if (!before && items.length >= VIEWS_MAX)
      throw conflict(
        `You have ${VIEWS_MAX} views, the maximum. Delete one first.`,
        'too_many_views',
      );
    const view: SavedView = {
      id: before?.id ?? randomUUID(),
      name: req.name,
      filters: req.filters,
      ...(req.sort ? { sort: req.sort } : {}),
    };
    const { id, ...kept } = view;
    await now.sql`
      insert into user_settings (user_id, key, value, updated_at)
      values (${now.viewer.userId}::uuid, ${PREFIX + id}, ${now.sql.json(kept as never)}, now())
      on conflict (user_id, key) do update set value = excluded.value, updated_at = now()`;
    return view;
  });
}

export function renameView(ctx: PersonCtx, id: string, name: string): Promise<SavedView> {
  return holding(ctx, async (now) => {
    const { items } = await listViews(now);
    const view = items.find((v) => v.id === id);
    if (!view) throw notFound('View not found.');
    const other = items.find((v) => v.id !== id && sameName(v.name, name));
    if (other) throw nameTaken(other.name);
    await now.sql`
      update user_settings st set value = st.value || ${now.sql.json({ name })}, updated_at = now()
      where st.key = ${PREFIX + id} and ${ownSetting(now, 'st')}`;
    return { ...view, name };
  });
}

export async function deleteView(ctx: PersonCtx, id: string): Promise<void> {
  const gone = await ctx.sql`
    delete from user_settings st where st.key = ${PREFIX + id} and ${ownSetting(ctx, 'st')}
    returning st.key`;
  if (!gone.length) throw notFound('View not found.');
}
