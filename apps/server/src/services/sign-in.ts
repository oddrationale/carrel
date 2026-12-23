/**
 * Being signed in: sessions (one for each device), the password, and one-time codes.
 *
 * A session ends 90 days after its last use, when it's signed out, or when the password changes on another
 * device. A one-time code signs someone in without the password, once. It comes from the server's command
 * line (`sign-in-link`), as a code to type and as a link with the same code in it, or in an email
 * (email-codes.ts). Of every secret only a hash is kept.
 *
 * Passwords can be turned off for the whole server, when signing in by email works. That only counts while the
 * server has settings for email: without them passwords work again, so nobody is locked out.
 */
import type postgres from 'postgres';
import type { Device, SessionKind } from '@carrel/shared';
import { hashPassword, hashToken, newToken, verifyPassword } from '../lib/auth.js';
import { badRequest, conflict, HttpError, notFound } from '../lib/http.js';
import { newCode, readCode } from '../lib/one-time-code.js';
import type { AppCtx, PersonCtx, SystemCtx } from './context.js';
import type { Person } from './people.js';

export const SESSION_IDLE_DAYS = 90;
export const RECOVERY_MINUTES = 15;

// ---------------------------------------------------------------------------- sessions

/** Which rows of `sessions` haven't expired. */
export const unexpired = (app: AppCtx) =>
  app.sql`last_seen_at > now() - make_interval(days => ${SESSION_IDLE_DAYS})`;

const touched = new Map<string, number>();

/** Whose session this is, or null when it has ended. Using it is what keeps it. */
export async function checkSession(
  app: AppCtx,
  token: string,
): Promise<{ sessionId: string; user: Person } | null> {
  const [r] = await app.sql<(Person & { session_id: string })[]>`
    select s.id as session_id, u.id, u.name, u.email, u.role
    from (select * from sessions where token_hash = ${hashToken(token)} and ${unexpired(app)}) s
    join users u on u.id = s.user_id`;
  if (!r) return null;
  const { session_id: sessionId, ...user } = r;
  const now = Date.now();
  if ((touched.get(sessionId) ?? 0) < now - 60_000) {
    touched.set(sessionId, now);
    void app.sql`update sessions set last_seen_at = now() where id = ${sessionId}::uuid`.catch(
      () => {},
    );
  }
  return { sessionId, user };
}

export interface NewDevice {
  kind: SessionKind;
  name?: string | undefined;
}

/**
 * Sign a device in; the token is only known here. With the hash of the password that was given: null when the
 * password has changed since it was checked, so nobody gets in with the old one while it's being changed.
 */
export async function createSession(
  sql: postgres.Sql,
  userId: string,
  device: NewDevice,
  passwordHash?: string,
): Promise<string | null> {
  const token = newToken();
  const made = await sql`
    insert into sessions (user_id, token_hash, kind, device_name)
    select id, ${hashToken(token)}, ${device.kind}, ${device.name?.slice(0, 200) ?? null} from users
    where id = ${userId}::uuid and password_hash = coalesce(${passwordHash ?? null}, password_hash) for share`;
  return made.count ? token : null;
}

/** Where someone is signed in: this device first, then the last used. */
export async function listDevices(ctx: PersonCtx, current: string): Promise<Device[]> {
  const rows = await ctx.sql<
    {
      id: string;
      device_name: string | null;
      kind: SessionKind;
      created_at: Date;
      last_seen_at: Date;
    }[]
  >`
    select id, device_name, kind, created_at, last_seen_at from sessions
    where user_id = ${ctx.viewer.userId}::uuid and ${unexpired(ctx)}
    order by id = ${current}::uuid desc, last_seen_at desc`;
  return rows.map((r) => ({
    id: r.id,
    name: r.device_name || (r.kind === 'web' ? 'A browser' : 'A phone'),
    kind: r.kind,
    current: r.id === current,
    signedInAt: r.created_at.toISOString(),
    lastUsedAt: r.last_seen_at.toISOString(),
  }));
}

export async function signOutDevice(ctx: PersonCtx, id: string): Promise<void> {
  const gone = await ctx.sql`
    delete from sessions where id = ${id}::uuid and user_id = ${ctx.viewer.userId}::uuid`;
  if (!gone.count) throw notFound('That device is already signed out.');
}

/** Sign out everywhere but here. */
export async function signOutOthers(
  ctx: PersonCtx,
  current: string,
  agentsToo = false,
): Promise<void> {
  const { userId } = ctx.viewer;
  await ctx.sql.begin(async (tx) => {
    await tx`delete from sessions where user_id = ${userId}::uuid and id <> ${current}::uuid`;
    if (agentsToo) await disconnectAgents(tx, userId);
  });
}

/** Within a transaction: end every connection of agents and scripts, and those being made. */
async function disconnectAgents(tx: postgres.TransactionSql, userId: string) {
  await tx`delete from oauth_codes where user_id = ${userId}::uuid`;
  await tx`delete from access_tokens where user_id = ${userId}::uuid`;
}

/** Did whoever uses this device sign in in the last hour? For what a borrowed device shouldn't be enough for. */
export async function signedInLately(ctx: PersonCtx, current: string): Promise<boolean> {
  const [s] = await ctx.sql`
    select 1 from sessions where id = ${current}::uuid and created_at > now() - interval '1 hour'`;
  return !!s;
}

/** Drop what has expired. */
export async function pruneSignIn(ctx: SystemCtx): Promise<void> {
  await ctx.sql`delete from sessions where not (${unexpired(ctx)})`;
  await ctx.sql`delete from sign_in_codes where expires_at < now()`;
}

// ---------------------------------------------------------------------------- passwords on or off

/** Set to off, whether or not that counts now. */
export async function passwordsSetOff(app: AppCtx): Promise<boolean> {
  const [r] = await app.sql<
    { value: unknown }[]
  >`select value from settings where key = 'passwords'`;
  return r?.value === 'off';
}

export const passwordsWork = async (app: AppCtx): Promise<boolean> =>
  !app.config.mail || !(await passwordsSetOff(app));

/** Refuse a password. (Android apps from before level 4 show this message only with a 403.) */
export async function needPasswords(app: AppCtx, oldApp = false): Promise<void> {
  if (await passwordsWork(app)) return;
  throw new HttpError(
    403,
    'passwords_off',
    oldApp
      ? 'Passwords are turned off on this server. Close Carrel and open it again, twice if needed, to get the version that signs in by email. Or use a one-time code.'
      : 'Passwords are turned off on this server. Get a code by email instead.',
  );
}

export async function passwordsOn(app: AppCtx): Promise<void> {
  await app.sql`delete from settings where key = 'passwords'`;
}

/** Only for someone who has just seen that signing in by email works, or everyone would be locked out. */
export async function turnPasswordsOff(ctx: PersonCtx): Promise<void> {
  if (!ctx.config.mail) throw conflict('This server can’t send email.', 'no_email');
  const done = await ctx.sql`
    insert into settings (key, value) select 'passwords', '"off"'::jsonb from users
    where id = ${ctx.viewer.userId}::uuid and email_confirmed_at is not null and email_used_at is not null
    on conflict (key) do update set value = excluded.value, updated_at = now()`;
  if (!done.count)
    throw conflict('Sign in by email once first, so you know that it works.', 'email_not_tried');
}

// ---------------------------------------------------------------------------- the password

/** Within a transaction: a new password, which ends the other sessions and the codes not used yet. */
async function setPassword(
  tx: postgres.TransactionSql,
  userId: string,
  hash: string,
  keep: string | null,
) {
  await tx`update users set password_hash = ${hash} where id = ${userId}::uuid`;
  await tx`delete from sessions where user_id = ${userId}::uuid and id is distinct from ${keep}::uuid`;
  await tx`delete from sign_in_codes where user_id = ${userId}::uuid`;
}

/** Change the password. Other devices are signed out; agents stay connected unless asked otherwise. */
export async function changePassword(
  ctx: PersonCtx,
  current: string,
  req: {
    currentPassword: string;
    newPassword: string;
    disconnectAgents?: boolean | undefined;
  },
): Promise<void> {
  const { userId } = ctx.viewer;
  const wrong = () => badRequest('That isn’t your current password.', 'wrong_password');
  const [u] = await ctx.sql<{ password_hash: string }[]>`
    select password_hash from users where id = ${userId}::uuid`;
  if (!u || !(await verifyPassword(req.currentPassword, u.password_hash))) throw wrong();
  const hash = await hashPassword(req.newPassword);
  await ctx.sql.begin(async (tx) => {
    // Unless it was changed in the meantime.
    const same = await tx`
      select 1 from users where id = ${userId}::uuid and password_hash = ${u.password_hash} for update`;
    if (!same.count) throw wrong();
    await setPassword(tx, userId, hash, current);
    if (req.disconnectAgents) await disconnectAgents(tx, userId);
  });
}

// ---------------------------------------------------------------------------- one-time codes

/** A code that signs this person in, for a while and once. It replaces the one made before. */
export async function makeRecoveryCode(ctx: SystemCtx, userId: string): Promise<string> {
  const code = newCode();
  await ctx.sql.begin(async (tx) => {
    // (In the same order as when a code is used.)
    await tx`select 1 from users where id = ${userId}::uuid for update`;
    await tx`delete from sign_in_codes where user_id = ${userId}::uuid and kind = 'recovery'`;
    await tx`insert into sign_in_codes (kind, user_id, code_hash, expires_at)
      values ('recovery', ${userId}::uuid, ${hashToken(readCode(code))},
        now() + make_interval(mins => ${RECOVERY_MINUTES}))`;
  });
  return code;
}

/** The page that takes the code. What comes after # stays in the browser: no server or log sees it. */
export const codeLink = (publicUrl: string, code: string) =>
  `${publicUrl.replace(/\/+$/, '')}/code#${code}`;

/** Sign in with a code, or a link pasted for one, and with a new password if one is given. */
export async function redeemCode(
  app: AppCtx,
  req: { code: string; newPassword?: string | undefined },
  device: NewDevice,
): Promise<{ token: string; user: Person }> {
  const typed = req.code.slice(req.code.indexOf('#') + 1).trim();
  const useless = () =>
    badRequest(
      /^\d{3}\s?\d{3}$/.test(typed)
        ? 'A 6-digit code only works on the screen where you asked for the email. Go back there, or open the link in the email.'
        : 'That code doesn’t work. It may be mistyped, used or expired.',
      'bad_code',
    );
  const [found] = await app.sql<{ id: string; user_id: string }[]>`
    select id, user_id from sign_in_codes where code_hash = ${hashToken(readCode(typed))}
      and kind in ('recovery', 'email') and user_id is not null and expires_at > now()`;
  if (!found) throw useless();
  const done = await useCode(app, found, req.newPassword ?? null, device);
  if (!done) throw useless();
  return done;
}

/** Use a code up and sign its person in. Null when it was used meanwhile, or their address isn't that any more. */
export async function useCode(
  app: AppCtx,
  found: { id: string; user_id: string },
  newPassword: string | null,
  device: NewDevice,
): Promise<{ token: string; user: Person } | null> {
  const hash = newPassword ? await hashPassword(newPassword) : null;
  return app.sql.begin(async (tx) => {
    // The person first, then the code, as when changing the password: whichever comes second sees the first.
    const [user] = await tx<Person[]>`
      select id, name, email, role from users where id = ${found.user_id}::uuid for update`;
    const [code] = await tx<{ kind: string }[]>`
      delete from sign_in_codes c using users u
      where c.id = ${found.id}::uuid and c.user_id = u.id and c.expires_at > now()
        and (c.kind = 'recovery' or (c.email = lower(u.email) and u.email_confirmed_at is not null))
      returning c.kind`;
    if (!user || !code) return null;
    if (hash) await setPassword(tx, user.id, hash, null);
    if (code.kind === 'email')
      await tx`update users set email_used_at = now() where id = ${user.id}::uuid`;
    const token = await createSession(tx as unknown as postgres.Sql, user.id, device);
    return { token: token!, user };
  });
}
