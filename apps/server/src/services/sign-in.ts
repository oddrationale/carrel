/**
 * Being signed in: sessions (one for each device), the password, and one-time codes.
 *
 * A session ends 90 days after its last use, when it's signed out, or when the password changes on another
 * device. A one-time code signs someone in without the password, once: a code to type, and a link with the same code
 * in it. It comes from the server's command line (`sign-in-link`), from whoever runs the server (Settings, People),
 * from another device of one's own, or in an email (email-codes.ts). Of every secret only a hash is kept.
 *
 * Passwords can be turned off for the whole server, when signing in by email works. That only counts while the
 * server has settings for email: without them passwords work again, so nobody is locked out.
 */
import type postgres from 'postgres';
import type { Device, OneTimeCode, SessionKind } from '@carrel/shared';
import { hashPassword, hashToken, newToken, verifyPassword } from '../lib/auth.js';
import { publish } from '../lib/events.js';
import { badRequest, conflict, HttpError, notFound } from '../lib/http.js';
import { newCode, readCode } from '../lib/one-time-code.js';
import type { AppCtx, PersonCtx, SystemCtx } from './context.js';
import { isHere, type Person } from './people.js';
import { checkRunsServer, onlyThem } from './access.js';

export const SESSION_IDLE_DAYS = 90;
export const RECOVERY_MINUTES = 15;
export const DEVICE_CODE_MINUTES = 15;
/** One from whoever runs the server is sent by chat, say, so it may wait a while. */
export const HELP_HOURS = 24;
/** How long someone is told that they were made one. */
export const HELP_TOLD_DAYS = 30;

// ---------------------------------------------------------------------------- sessions

/** Which rows of `sessions` haven't expired. */
export const unexpired = (app: AppCtx) =>
  app.sql`last_seen_at > clock_timestamp() - make_interval(days => ${SESSION_IDLE_DAYS})`;

const touched = new Map<string, number>();

/** Whose session this is, or null when it has ended. Using it is what keeps it. */
export async function checkSession(
  app: AppCtx,
  token: string,
): Promise<{ sessionId: string; user: Person } | null> {
  const [r] = await app.sql<(Person & { session_id: string })[]>`
    select s.id as session_id, u.id, u.name, u.email, u.role
    from (select * from sessions where token_hash = ${hashToken(token)} and ${unexpired(app)}) s
    join users u on u.id = s.user_id where ${isHere(app, 'u')}`;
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
 * password has changed since it was checked, so nobody gets in with the old one while it's being changed. Null too
 * when the person has been removed.
 */
export async function createSession(
  sql: postgres.Sql,
  userId: string,
  device: NewDevice,
  passwordHash?: string,
  /** The device this one was signed in from */
  fromSession?: string,
): Promise<string | null> {
  const token = newToken();
  const made = await sql`
    insert into sessions (user_id, token_hash, kind, device_name, proven_at)
    select id, ${hashToken(token)}, ${device.kind}, ${device.name?.slice(0, 200) ?? null},
      (select coalesce(o.proven_at, o.created_at) from sessions o where o.id = ${fromSession ?? null}::uuid)
    from users where id = ${userId}::uuid and removed_at is null
      and password_hash = coalesce(${passwordHash ?? null}, password_hash) for share`;
  return made.count ? token : null;
}

/** Where someone is signed in: this device first (an agent has none), then the last used. */
export async function listDevices(ctx: PersonCtx, current?: string): Promise<Device[]> {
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
    order by id = ${current ?? null}::uuid desc, last_seen_at desc`;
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

/**
 * Did whoever uses this device show who they are in the last hour? For what a borrowed device shouldn't be enough for:
 * signing in from another device of theirs shows no more than that one did.
 */
export async function signedInLately(ctx: PersonCtx, current: string): Promise<boolean> {
  const [s] = await ctx.sql`
    select 1 from sessions
    where id = ${current}::uuid and user_id = ${ctx.viewer.userId}::uuid and coalesce(proven_at, created_at) > now() - interval '1 hour'`;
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
  await app.sql.begin(async (tx) => {
    await holdPasswords(tx);
    await tx`delete from settings where key = 'passwords'`;
  });
}

/**
 * Within a transaction: whether passwords work stays as it is until this is over. So nobody gets an account with only
 * a password while they are being turned off.
 */
export const holdPasswords = (tx: postgres.TransactionSql) =>
  tx`select pg_advisory_xact_lock(727003)`;

/**
 * Only for someone who has just seen that signing in by email works, or everyone would be locked out. Whoever has no
 * confirmed address can't sign in any more, so they have to be named in `leaveOut`: nobody is locked out unseen.
 */
export async function turnPasswordsOff(ctx: PersonCtx, leaveOut: string[] = []): Promise<void> {
  checkRunsServer(ctx);
  if (!ctx.config.mail) throw conflict('This server can’t send email.', 'no_email');
  await ctx.sql.begin(async (tx) => {
    await holdPasswords(tx);
    const [me] = await tx`
      select 1 from users where id = ${ctx.viewer.userId}::uuid
        and email_confirmed_at is not null and email_used_at is not null`;
    if (!me)
      throw conflict('Sign in by email once first, so you know that it works.', 'email_not_tried');
    const out = await tx<{ id: string; name: string }[]>`
      select id, name from users where removed_at is null and email_confirmed_at is null order by created_at`;
    if (out.some((u) => !leaveOut.includes(u.id)))
      throw conflict(
        `Without passwords, ${out.map((u) => u.name).join(', ')} couldn’t sign in any more: no confirmed email address. ` +
          'Ask them to confirm one first (Settings, Devices and password).',
        'people_left_out',
      );
    await tx`insert into settings (key, value) values ('passwords', '"off"'::jsonb)
      on conflict (key) do update set value = excluded.value, updated_at = now()`;
  });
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

/** Within a transaction that has locked the person: a new code of theirs. It replaces the one made before. */
async function newCodeFor(
  tx: postgres.TransactionSql,
  userId: string,
  c: { kind: 'recovery' | 'device'; minutes: number; session?: string },
): Promise<{ code: string; expiresAt: Date }> {
  const code = newCode();
  await tx`delete from sign_in_codes where user_id = ${userId}::uuid and kind = ${c.kind}`;
  const [row] = await tx<{ expires_at: Date }[]>`
    insert into sign_in_codes (kind, user_id, code_hash, session_id, expires_at)
    values (${c.kind}, ${userId}::uuid, ${hashToken(readCode(code))}, ${c.session ?? null}::uuid,
      now() + make_interval(mins => ${c.minutes})) returning expires_at`;
  return { code, expiresAt: row!.expires_at };
}

const asOneTimeCode = (app: AppCtx, c: { code: string; expiresAt: Date }): OneTimeCode => ({
  code: c.code,
  link: codeLink(app.config.publicUrl, c.code),
  expiresAt: c.expiresAt.toISOString(),
});

/** A code that signs this person in, for the command line. */
export async function makeRecoveryCode(ctx: SystemCtx, userId: string): Promise<string> {
  return ctx.sql.begin(async (tx) => {
    // (In the same order as when a code is used.)
    await tx`select 1 from users where id = ${userId}::uuid for update`;
    return (await newCodeFor(tx, userId, { kind: 'recovery', minutes: RECOVERY_MINUTES })).code;
  });
}

/** A code for signing in on another device of one's own, from this one. It ends when this one is signed out. */
export async function makeDeviceCode(ctx: PersonCtx, session: string): Promise<OneTimeCode> {
  const { userId } = ctx.viewer;
  const made = await ctx.sql.begin(async (tx) => {
    const [active] = await tx`select 1 from users u join sessions s on s.user_id = u.id
      where u.id = ${userId}::uuid and u.removed_at is null and s.id = ${session}::uuid
        and ${unexpired(ctx)} for update of u for share of s`;
    if (!active) throw new HttpError(401, 'signed_out', 'Sign in again to make a code.');
    return newCodeFor(tx, userId, { kind: 'device', minutes: DEVICE_CODE_MINUTES, session });
  });
  return asOneTimeCode(ctx, made);
}

/**
 * A way back in for someone else, from whoever runs the server. They could use it themselves, so its person is told
 * on every device, and by email if they have confirmed an address (`email` is that).
 */
export async function makeHelpCode(
  ctx: PersonCtx,
  userId: string,
): Promise<{ made: OneTimeCode; email: string | null }> {
  checkRunsServer(ctx);
  if (userId.toLowerCase() === ctx.viewer.userId)
    throw badRequest(
      'This is for someone else. Make a code for another device of your own instead.',
    );
  const { email, ...made } = await ctx.sql.begin(async (tx) => {
    const [u] = await tx<{ email: string | null }[]>`
      select case when email_confirmed_at is not null then email end as email from users
      where id = ${userId}::uuid and removed_at is null for update`;
    if (!u) throw notFound('Nobody here has that id.');
    await tx`update users set helped_at = clock_timestamp() where id = ${userId}::uuid`;
    return {
      ...(await newCodeFor(tx, userId, { kind: 'recovery', minutes: HELP_HOURS * 60 })),
      email: u.email,
    };
  });
  await publish(ctx.sql, { type: 'library', data: { reason: 'helped' } }, onlyThem(userId));
  return { made: asOneTimeCode(ctx, made), email };
}

/** When a sign-in link was made for someone, as long as this device should tell them. */
export async function helpToTell(ctx: PersonCtx, session: string): Promise<string | undefined> {
  const [r] = await ctx.sql<{ at: Date }[]>`
    select u.helped_at as at from users u join sessions s on s.user_id = u.id
    where s.id = ${session}::uuid and u.id = ${ctx.viewer.userId}::uuid
      and u.helped_at > now() - make_interval(days => ${HELP_TOLD_DAYS})
      and (s.help_seen_at is null or s.help_seen_at < u.helped_at)`;
  return r?.at.toISOString();
}

/** They have read it, here. Their other devices go on telling: this one may not be theirs. */
export async function helpSeen(ctx: PersonCtx, session: string): Promise<void> {
  await ctx.sql`update sessions set help_seen_at = now()
    where id = ${session}::uuid and user_id = ${ctx.viewer.userId}::uuid`;
}

/** The page that takes the code. What comes after # stays in the browser: no server or log sees it. */
export const codeLink = (publicUrl: string, code: string) =>
  `${publicUrl.replace(/\/+$/, '')}/code#${code}`;

/** The page that takes an invitation. */
export const invitationLink = (publicUrl: string, code?: string) =>
  `${publicUrl.replace(/\/+$/, '')}/invite${code ? `#${code}` : ''}`;

/** What someone typed or pasted for a code: also the whole link. */
export const typedCode = (s: string) => s.slice(s.indexOf('#') + 1).trim();

/** Sign in with a code, or a link pasted for one, and with a new password if one is given. */
export async function redeemCode(
  app: AppCtx,
  req: { code: string; newPassword?: string | undefined },
  device: NewDevice,
): Promise<{ token: string; user: Person }> {
  const typed = typedCode(req.code);
  const useless = () =>
    badRequest(
      /^\d{3}\s?\d{3}$/.test(typed)
        ? 'A 6-digit code only works on the screen where you asked for the email. Go back there, or open the link in the email.'
        : 'That code doesn’t work. It may be mistyped, used or expired.',
      'bad_code',
    );
  const [found] = await app.sql<{ id: string; user_id: string; kind: string }[]>`
    select id, user_id, kind from sign_in_codes where code_hash = ${hashToken(readCode(typed))}
      and (kind = 'invitation' or (kind in ('recovery', 'device', 'email') and user_id is not null))
      and expires_at > now()`;
  if (found?.kind === 'invitation')
    throw badRequest(
      `This code is an invitation. To accept it, open ${invitationLink(app.config.publicUrl)} in a browser and enter it there.`,
      'is_invitation',
    );
  if (!found) throw useless();
  // (Whoever changes the password has to know it, or have been let in by someone who may.)
  if (found.kind === 'device' && req.newPassword)
    throw badRequest(
      'With a code from another device you can’t choose a new password. Leave it empty.',
      'no_new_password',
    );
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
      select id, name, email, role from users
      where id = ${found.user_id}::uuid and removed_at is null for update`;
    await tx`select id from sign_in_codes where id=${found.id}::uuid for update`;
    const [code] = await tx<{ kind: string; session_id: string | null }[]>`
      delete from sign_in_codes c using users u
      where c.id = ${found.id}::uuid and c.user_id = u.id and c.expires_at > clock_timestamp()
        and (c.kind = 'recovery'
          or (c.kind = 'device' and exists (select 1 from sessions s where s.id = c.session_id
            and s.user_id = u.id and ${unexpired(app)} for share))
          or (c.kind = 'email' and c.email = lower(u.email) and u.email_confirmed_at is not null))
      returning c.kind, c.session_id`;
    if (!user || !code) return null;
    if (hash) await setPassword(tx, user.id, hash, null);
    if (code.kind === 'email')
      await tx`update users set email_used_at = now() where id = ${user.id}::uuid`;
    const token = await createSession(
      tx as unknown as postgres.Sql,
      user.id,
      device,
      undefined,
      code.session_id ?? undefined,
    );
    return { token: token!, user };
  });
}
