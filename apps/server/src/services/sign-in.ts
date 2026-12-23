/**
 * Being signed in: sessions (one for each device), the password, and one-time codes.
 *
 * A session ends 90 days after its last use, when it's signed out, or when the password changes on another
 * device. A one-time code signs someone in without the password, once. It comes from the server's command
 * line (`sign-in-link`), as a code to type and as a link with the same code in it. Of both kinds of secret
 * only a hash is kept.
 */
import type postgres from 'postgres';
import type { Device, SessionKind } from '@carrel/shared';
import { hashPassword, hashToken, newToken, verifyPassword } from '../lib/auth.js';
import { badRequest, notFound } from '../lib/http.js';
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
export async function signOutOthers(ctx: PersonCtx, current: string): Promise<number> {
  const gone = await ctx.sql`
    delete from sessions where user_id = ${ctx.viewer.userId}::uuid and id <> ${current}::uuid`;
  return gone.count;
}

/** Drop what has expired. */
export async function pruneSignIn(ctx: SystemCtx): Promise<void> {
  await ctx.sql`delete from sessions where not (${unexpired(ctx)})`;
  await ctx.sql`delete from sign_in_codes where expires_at < now()`;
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

/** Change the password. Other devices are signed out; agents stay connected. */
export async function changePassword(
  ctx: PersonCtx,
  current: string,
  req: { currentPassword: string; newPassword: string },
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

/** Sign in with a code, and with a new password if one is given. */
export async function redeemCode(
  app: AppCtx,
  req: { code: string; newPassword?: string | undefined },
  device: NewDevice,
): Promise<{ token: string; user: Person }> {
  const codeHash = hashToken(readCode(req.code));
  const useless = () =>
    badRequest('That code doesn’t work. It may be mistyped, used or expired.', 'bad_code');
  const [found] = await app.sql<{ user_id: string }[]>`
    select user_id from sign_in_codes where code_hash = ${codeHash} and expires_at > now()`;
  if (!found) throw useless();
  const hash = req.newPassword ? await hashPassword(req.newPassword) : null;
  return app.sql.begin(async (tx) => {
    // The person first, then the code, as when changing the password: whichever comes second sees the first.
    const [user] = await tx<Person[]>`
      select id, name, email, role from users where id = ${found.user_id}::uuid for update`;
    const used = await tx`
      delete from sign_in_codes where code_hash = ${codeHash} and expires_at > now()`;
    if (!user || !used.count) throw useless();
    if (hash) await setPassword(tx, user.id, hash, null);
    const token = await createSession(tx as unknown as postgres.Sql, user.id, device);
    return { token: token!, user };
  });
}
