/**
 * Codes sent by email: to sign in, and to confirm an address.
 *
 * An email to sign in has two secrets, for one use together. The link has a long code that works anywhere, like
 * those of `sign-in-link`. The 6-digit code could be guessed, so it only works along with the secret (`request`)
 * that the asking browser or app was given, for a quarter of an hour, and five times.
 *
 * A code is made for every address someone asks about, also one without an account: from outside nothing shows
 * which is which. Only who has an account and has confirmed the address gets the email.
 */
import { randomInt } from 'node:crypto';
import type { SignInSettings } from '@carrel/shared';
import { hashToken, newToken } from '../lib/auth.js';
import { badRequest, conflict } from '../lib/http.js';
import { newCode, readCode } from '../lib/one-time-code.js';
import type { AppCtx, PersonCtx } from './context.js';
import { passwordsSetOff, useCode, type NewDevice } from './sign-in.js';
import type { Person } from './people.js';

export const EMAIL_CODE_MINUTES = 15;
export const MOST_TRIES = 5;

type Kind = 'email' | 'address';

const shortHash = (request: string, code: string) =>
  hashToken(`${request}:${code.replace(/\D/g, '')}`);

export interface MadeCode {
  /** For whoever asked, and nobody else */
  request: string;
  /** For the email */
  short: string;
  long: string;
}

/**
 * A new code. It leaves others alone, so asking doesn't stop anyone from using one already sent. With the
 * `request` of one that still works for the same address, both can be typed on the same screen.
 */
export async function makeEmailCode(
  app: AppCtx,
  c: { kind: Kind; email: string; userId: string | null; request?: string | undefined },
): Promise<MadeCode> {
  await app.sql`delete from sign_in_codes where expires_at < now()`;
  const [asked] = c.request
    ? await app.sql`select 1 from sign_in_codes where request_hash = ${hashToken(c.request)}
        and kind = ${c.kind} and email = ${c.email} and user_id is not distinct from ${c.userId}::uuid`
    : [];
  const made = {
    request: asked ? c.request! : newToken(),
    short: String(randomInt(1_000_000)).padStart(6, '0'),
    long: newCode(),
  };
  await app.sql`
    insert into sign_in_codes (kind, user_id, email, code_hash, request_hash, short_hash, expires_at)
    values (${c.kind}, ${c.userId}::uuid, ${c.email}, ${hashToken(readCode(made.long))},
      ${hashToken(made.request)}, ${shortHash(made.request, made.short)},
      now() + make_interval(mins => ${EMAIL_CODE_MINUTES}))`;
  return made;
}

const over = () =>
  badRequest(
    'That code doesn’t work any more: it was used, is too old or was tried too often. Ask for a new email.',
    'code_over',
  );
const wrong = () =>
  badRequest('That isn’t the code from the email. Check it and try again.', 'wrong_code');

/** The address a code was asked for, for counting tries; it says nothing about whether there's an account. */
export async function askedFor(
  app: AppCtx,
  request: string,
): Promise<{ email: string; userId: string | null }> {
  const [r] = await app.sql<{ email: string; user_id: string | null }[]>`
    select email, user_id from sign_in_codes
    where request_hash = ${hashToken(request)} and kind = 'email' and expires_at > now() limit 1`;
  if (!r) throw over();
  return { email: r.email, userId: r.user_id };
}

/** Try a 6-digit code. Counted before it's compared, so many tries at once don't get more of them. */
async function tryShort(app: AppCtx, kind: Kind, request: string, code: string) {
  const rows = await app.sql<{ id: string; user_id: string | null; short_hash: string }[]>`
    update sign_in_codes set tries = tries + 1
    where request_hash = ${hashToken(request)} and kind = ${kind} and expires_at > now() and tries < ${MOST_TRIES}
    returning id, user_id, short_hash`;
  if (!rows.length) throw over();
  const found = rows.find((r) => r.short_hash === shortHash(request, code));
  if (!found?.user_id) throw wrong();
  return { id: found.id, user_id: found.user_id };
}

export async function signInWithEmailCode(
  app: AppCtx,
  req: { request: string; code: string },
  device: NewDevice,
): Promise<{ token: string; user: Person }> {
  const found = await tryShort(app, 'email', req.request, req.code);
  const done = await useCode(app, found, null, device);
  if (!done) throw over();
  return done;
}

/** Has anyone here an address that emails can go to? */
export async function anyoneByEmail(app: AppCtx): Promise<boolean> {
  const [u] = await app.sql`select 1 from users where email_confirmed_at is not null limit 1`;
  return !!u;
}

/** Whoever signs in with this address by email; null when there's nobody, or it was never confirmed. */
export async function personByEmail(
  app: AppCtx,
  email: string,
): Promise<{ id: string; email: string; confirmed: boolean } | null> {
  const [u] = await app.sql<{ id: string; email: string; confirmed: boolean }[]>`
    select id, email, email_confirmed_at is not null as confirmed from users where lower(email) = ${email}`;
  return u ?? null;
}

/**
 * The code sent to an address came back: it's confirmed, and theirs from now on. Returns the address from before
 * when it is another one.
 */
export async function confirmEmail(
  ctx: PersonCtx,
  req: { request: string; code: string },
): Promise<{ before: string | null }> {
  const { userId } = ctx.viewer;
  const found = await tryShort(ctx, 'address', req.request, req.code);
  if (found.user_id !== userId) throw wrong();
  try {
    return await ctx.sql.begin(async (tx) => {
      // The person first, then the code, as when signing in with one.
      const [user] = await tx<{ email: string }[]>`
        select email from users where id = ${userId}::uuid for update`;
      const [code] = await tx<{ email: string }[]>`
        delete from sign_in_codes where id = ${found.id}::uuid and expires_at > now() returning email`;
      if (!user || !code) throw over();
      if (code.email === user.email.toLowerCase()) {
        await tx`update users set email_confirmed_at = now() where id = ${userId}::uuid`;
        return { before: null };
      }
      await tx`update users set email = ${code.email}, email_confirmed_at = now(), email_used_at = null
        where id = ${userId}::uuid`;
      // What was sent to the old address, or asked for a third one.
      await tx`delete from sign_in_codes where user_id = ${userId}::uuid and kind in ('email', 'address')`;
      return { before: user.email };
    });
  } catch (e) {
    // (Only said to someone who gets that address's email.)
    if ((e as { code?: string }).code === '23505')
      throw conflict('Someone else on this server has that address.', 'email_taken');
    throw e;
  }
}

/** Someone's address, and how signing in works here. */
export async function signInSettings(ctx: PersonCtx): Promise<SignInSettings> {
  const [u] = await ctx.sql<{ email: string; confirmed: boolean; used: boolean }[]>`
    select email, email_confirmed_at is not null as confirmed, email_used_at is not null as used
    from users where id = ${ctx.viewer.userId}::uuid`;
  const off = await passwordsSetOff(ctx);
  const problem = ctx.config.mailProblem ?? ctx.mailer?.problem;
  return {
    email: u!.email,
    emailConfirmed: u!.confirmed,
    emailUsed: u!.used,
    owner: ctx.viewer.role === 'owner',
    canSend: !!ctx.mailer,
    ...(problem && ctx.viewer.role === 'owner' ? { problem } : {}),
    passwords: !off || !ctx.config.mail,
    passwordsOff: off,
  };
}
