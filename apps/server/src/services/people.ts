/**
 * The people on this server, and what they are to it: who they are, removing someone, and bringing them back.
 *
 * A person who is removed is signed out at once, with their agents and links, and can't sign in. Nothing else
 * changes: their books, places and cards stay as they are for `KEPT_DAYS`, so they can be brought back, and after
 * that leaving.ts deletes them. Every query that turns a sign-in, a token or an address into a person asks
 * `isHere`, so that one who is removed counts as nobody.
 */
import type postgres from 'postgres';
import type { PersonOnServer } from '@carrel/shared';
import type { AppCtx, PersonCtx, Role, SystemCtx } from './context.js';
import { checkRunsServer, whoRunsServer } from './access.js';
import { publish } from '../lib/events.js';
import { conflict, notFound } from '../lib/http.js';
import { log } from '../lib/log.js';

export interface Person {
  id: string;
  name: string;
  email: string;
  role: Role;
}

/** How long everything of someone who was removed is kept. */
export const KEPT_DAYS = 30;
const DAY_MS = 86_400_000;
/** Elapsed hours, also across a daylight saving change. */
export const retention = (sql: postgres.Sql | postgres.TransactionSql) =>
  sql`make_interval(hours => ${KEPT_DAYS * 24})`;

/** Accounts `u` that aren't removed. */
export const isHere = (app: AppCtx, u: string) => app.sql`${app.sql(u)}.removed_at is null`;

// Called with the users row as u. The server setting also gates already-issued tokens and their file links.
export const canAsk = (app: AppCtx) =>
  app.sql`(u.role = 'owner' or (${!!app.config.agent?.members} and u.ask_carrel_allowed))`;

/** Who a job or a task runs for; null when they're gone, or removed. */
export async function personById(app: AppCtx, id: string): Promise<Person | null> {
  const [u] = await app.sql<Person[]>`
    select u.id, u.name, u.email, u.role from users u where u.id = ${id}::uuid and ${isHere(app, 'u')}`;
  return u ?? null;
}

/** By email, or whoever runs the server. For the command line. */
export async function findPerson(ctx: SystemCtx, email?: string): Promise<Person | null> {
  const { sql } = ctx;
  const [u] = await sql<Person[]>`
    select id, name, email, role from users u
    where ${email ? sql`lower(email) = ${email.trim().toLowerCase()}` : sql`role = 'owner'`} and ${isHere(ctx, 'u')}`;
  return u ?? null;
}

/** Everyone with an account, whoever runs the server first and the removed ones last. */
export async function listPeople(ctx: PersonCtx): Promise<PersonOnServer[]> {
  checkRunsServer(ctx);
  const rows = await ctx.sql<
    (Person & {
      ask_carrel_allowed: boolean;
      confirmed: boolean;
      seen: Date | null;
      size: number;
      only_files: number;
      only_size: number;
      removed_at: Date | null;
    })[]
  >`
    select u.id, u.name, u.email, u.role, u.ask_carrel_allowed, u.removed_at, u.email_confirmed_at is not null as confirmed,
      (select max(s.last_seen_at) from sessions s where s.user_id = u.id) as seen,
      (select coalesce(sum(f.size_bytes), 0)::float8 from files f join editions e on e.id = f.edition_id
        join books b on b.id = e.book_id where coalesce(e.added_by, b.owner_id) = u.id) as size,
      alone.files as only_files, alone.size as only_size
    from users u cross join lateral (
      -- Files in books that stay which nobody else can open: kept to themselves on someone else's book, or hidden
      -- on their own shared one. They're deleted with the account (leaving.ts). Only how many and how big: whoever
      -- runs the server mustn't learn what they are.
      select count(distinct e.id)::int as files, coalesce(sum(f.size_bytes), 0)::float8 as size
      from editions e join books b on b.id = e.book_id left join files f on f.edition_id = e.id
      where (e.added_by = u.id and e.shared_at is null)
        or (b.owner_id = u.id and b.shared_at is not null and b.deleted_at is null
          and e.added_by is null and e.hidden_at is not null and not e.handed_down)
    ) alone order by u.removed_at is not null, u.role <> 'owner', u.created_at`;
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    email: r.email,
    role: r.role,
    emailConfirmed: r.confirmed,
    ...(ctx.config.agent?.members && r.role === 'member' && !r.removed_at
      ? { askCarrelAllowed: r.ask_carrel_allowed }
      : {}),
    ...(r.seen ? { lastSeenAt: r.seen.toISOString() } : {}),
    sizeBytes: r.size,
    ...(r.only_files ? { onlyTheirs: { files: r.only_files, sizeBytes: r.only_size } } : {}),
    ...(r.removed_at
      ? {
          removedAt: r.removed_at.toISOString(),
          keptUntil: new Date(r.removed_at.getTime() + KEPT_DAYS * DAY_MS).toISOString(),
        }
      : {}),
  }));
}

/** Let someone choose whether to turn on Ask Carrel. Taking it away ends its token too. */
export async function setAskCarrelAccess(ctx: PersonCtx, id: string, allowed: boolean) {
  checkRunsServer(ctx);
  if (!ctx.config.agent?.members) throw notFound();
  await ctx.sql.begin(async (tx) => {
    const person = await lockPerson(tx, id);
    if (person.role !== 'member' || person.removed_at) throw notFound('Person not found.');
    await tx`update users set ask_carrel_allowed = ${allowed} where id = ${id}::uuid`;
    if (!allowed) await tx`delete from access_tokens where user_id = ${id}::uuid and own_agent`;
  });
  if (!allowed) await ctx.streams?.check();
}

/** Within a transaction: end every way in that someone has now, and those being made. */
async function signOutEverywhere(tx: postgres.TransactionSql, id: string) {
  await tx`delete from sign_in_codes where user_id = ${id}::uuid`;
  await tx`delete from oauth_codes where user_id = ${id}::uuid`;
  await tx`delete from access_tokens where user_id = ${id}::uuid`;
  await tx`delete from sessions where user_id = ${id}::uuid`;
}

/** Their row, kept to this transaction: nobody signs in as them, or brings them back, until it's over. */
async function lockPerson(tx: postgres.TransactionSql, id: string) {
  const [u] = await tx<{ role: Role; removed_at: Date | null }[]>`
    select role, removed_at
    from users where id = ${id}::uuid for update`;
  if (!u) throw notFound('Person not found.');
  return u;
}

export async function removePerson(ctx: PersonCtx, id: string): Promise<void> {
  checkRunsServer(ctx);
  await remove(ctx, id);
}

/** The same as being removed, for oneself. */
export const deleteOwnAccount = (ctx: PersonCtx): Promise<void> => remove(ctx, ctx.viewer.userId);

async function remove(ctx: PersonCtx, id: string): Promise<void> {
  await ctx.sql.begin(async (tx) => {
    const u = await lockPerson(tx, id);
    if (u.role === 'owner') throw conflict('The admin can’t be removed.', 'runs_server');
    if (u.removed_at) return;
    await tx`update users set ask_carrel_allowed = false, removed_at = clock_timestamp() where id = ${id}::uuid`;
    await signOutEverywhere(tx, id);
    // What hasn't started doesn't. A job that is running ends as it would have.
    await tx`update jobs set status = 'cancelled', finished_at = now()
      where user_id = ${id}::uuid and status = 'queued'`;
  });
  // What is being sent or received ends now, rather than at the next look.
  await ctx.streams?.check();
  log.info('a person was removed', { person: id });
  await publish(ctx.sql, { type: 'library', data: { reason: 'sources' } }, whoRunsServer);
}

/** As if they had never been removed, except that they sign in again and connect their agents again. */
export async function bringBack(ctx: PersonCtx, id: string): Promise<void> {
  checkRunsServer(ctx);
  await ctx.sql.begin(async (tx) => {
    const u = await lockPerson(tx, id);
    if (!u.removed_at) return;
    // A SELECT's expressions may run before FOR UPDATE has finished waiting.
    const [kept] = await tx`select 1 from users where id=${id}::uuid and deleting_at is null
      and removed_at > clock_timestamp() - ${retention(tx)}`;
    if (!kept)
      throw conflict(
        `They were removed more than ${KEPT_DAYS} days ago and can’t be restored.`,
        'too_late',
      );
    // (Nothing can have been added since. If something was, it doesn't come to life now.)
    await signOutEverywhere(tx, id);
    // The trash didn't get older meanwhile: its books have as many days left as they had.
    await tx`update books b set deleted_at = b.deleted_at + (clock_timestamp() - u.removed_at)
      from users u where u.id = ${id}::uuid and b.owner_id = u.id and b.deleted_at is not null`;
    await tx`update users set removed_at = null where id = ${id}::uuid`;
  });
  log.info('a person was brought back', { person: id });
  await publish(ctx.sql, { type: 'library', data: { reason: 'sources' } }, whoRunsServer);
}
