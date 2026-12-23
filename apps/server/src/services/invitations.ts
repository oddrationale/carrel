/**
 * Invitations: how someone gets an account here. Whoever runs the server makes one, which is a one-time code to type
 * and a link with it, and sends it however they like, or lets Carrel mail it.
 *
 * An invitation only ever makes a new account, and never an owner's. It says nothing about who else is here, or
 * what. Its address is the one its maker wrote, or one that a code from an email shows to be the person's own: so
 * only whoever reads an address's email can find out that it has an account already.
 */
import type postgres from 'postgres';
import type {
  AcceptInvitationRequest,
  Invitation,
  InvitationDetails,
  InviteRequest,
  OneTimeCode,
} from '@carrel/shared';
import type { AppCtx, PersonCtx } from './context.js';
import { checkRunsServer } from './access.js';
import { provesAddress } from './email-codes.js';
import type { Person } from './people.js';
import {
  createSession,
  holdPasswords,
  invitationLink,
  needPasswords,
  passwordsWork,
  typedCode,
  type NewDevice,
} from './sign-in.js';
import { hashPassword, hashToken, newToken } from '../lib/auth.js';
import { badRequest, conflict, notFound } from '../lib/http.js';
import { newCode, readCode } from '../lib/one-time-code.js';

export const INVITATION_DAYS = 7;
/** At once. More than a family needs. */
const MOST_INVITATIONS = 20;

interface InvitationRow {
  id: string;
  name: string;
  email: string | null;
  mailed: boolean;
  created_at: Date;
  expires_at: Date;
}

const invitationFromRow = (r: InvitationRow): Invitation => ({
  id: r.id,
  name: r.name,
  ...(r.email ? { email: r.email } : {}),
  mailed: r.mailed,
  invitedAt: r.created_at.toISOString(),
  expiresAt: r.expires_at.toISOString(),
});

// ---------------------------------------------------------------------------- for whoever runs the server

export async function listInvitations(ctx: PersonCtx): Promise<Invitation[]> {
  checkRunsServer(ctx);
  const rows = await ctx.sql<InvitationRow[]>`
    select id, name, email, mailed, created_at, expires_at from sign_in_codes
    where kind = 'invitation' and expires_at > clock_timestamp() order by created_at`;
  return rows.map(invitationFromRow);
}

/**
 * Invite someone. The code is for them alone: when Carrel mails it, whoever invites them must not get to see it, or
 * the address it went to wouldn't be confirmed by using it.
 */
export async function invite(
  ctx: PersonCtx,
  req: InviteRequest,
): Promise<{ invitation: Invitation; code: OneTimeCode }> {
  checkRunsServer(ctx);
  const { email = null } = req;
  if (req.send && !email) throw badRequest('Enter the address to send it to.', 'email_needed');
  if (!email && !ctx.config.mail)
    throw badRequest(
      'Enter an email address too. They sign in with it, also though this server can’t send email.',
      'email_needed',
    );
  const code = newCode();
  const row = await ctx.sql.begin(async (tx) => {
    // (One at a time, so that two at once don't both find the address free.)
    await tx`select pg_advisory_xact_lock(727004)`;
    await tx`delete from sign_in_codes where expires_at < now()`;
    const [has] = await tx<{ name: string; removed: boolean }[]>`
      select name, removed_at is not null as removed from users where lower(email) = ${email}`;
    if (has)
      throw conflict(
        has.removed
          ? `That address is ${has.name}’s, who was removed. You can bring them back below.`
          : `${has.name} already has an account with that address.`,
        'email_taken',
      );
    const open = await tx<{ email: string | null }[]>`
      select email from sign_in_codes where kind = 'invitation'`;
    if (email && open.some((o) => o.email === email))
      throw conflict(
        'That address already has an invitation. Take it back first to make another.',
        'already_invited',
      );
    if (open.length >= MOST_INVITATIONS)
      throw conflict(
        `${MOST_INVITATIONS} invitations are waiting. Take one back first.`,
        'too_many',
      );
    const [r] = await tx<InvitationRow[]>`
      insert into sign_in_codes (kind, name, email, mailed, code_hash, expires_at)
      values ('invitation', ${req.name}, ${email}, ${!!req.send}, ${hashToken(readCode(code))},
        now() + make_interval(days => ${INVITATION_DAYS}))
      returning id, name, email, mailed, created_at, expires_at`;
    return r!;
  });
  return {
    invitation: invitationFromRow(row),
    code: {
      code,
      link: invitationLink(ctx.config.publicUrl, code),
      expiresAt: row.expires_at.toISOString(),
    },
  };
}

export async function takeBackInvitation(ctx: PersonCtx, id: string): Promise<void> {
  checkRunsServer(ctx);
  const gone =
    await ctx.sql`delete from sign_in_codes where id = ${id}::uuid and kind = 'invitation'`;
  if (!gone.count) throw notFound('That invitation was used, taken back or is too old.');
}

// ---------------------------------------------------------------------------- for whoever was invited

/** The same for every invitation that doesn't work, whatever the reason. */
const useless = () =>
  badRequest(
    'That invitation doesn’t work. It may be mistyped, used, taken back or too old. Ask whoever invited you for a new one.',
    'bad_code',
  );

async function open(app: AppCtx, code: string): Promise<InvitationRow> {
  const [r] = await app.sql<InvitationRow[]>`
    select id, name, email, mailed, created_at, expires_at from sign_in_codes
    where code_hash = ${hashToken(readCode(typedCode(code)))} and kind = 'invitation' and expires_at > clock_timestamp()`;
  if (!r) throw useless();
  return r;
}

/** What to ask someone with this invitation. It stays as it is. */
export async function lookAtInvitation(
  app: AppCtx,
  code: string,
): Promise<InvitationDetails & { id: string }> {
  const i = await open(app, code);
  const password = await passwordsWork(app);
  return {
    id: i.id,
    serverName: app.config.serverName,
    name: i.name,
    ...(i.email ? { email: i.email } : {}),
    emailNeedsNoCode: !!i.email && (i.mailed || password),
    password,
    canSend: !!app.config.mail,
  };
}

/** Make the account, and sign this device in to it. The invitation is used up in the same moment. */
export async function acceptInvitation(
  app: AppCtx,
  req: AcceptInvitationRequest,
  device: NewDevice,
): Promise<{ token: string; user: Person }> {
  const i = await open(app, req.code);
  const byPassword = await passwordsWork(app);
  if (req.password) await needPasswords(app);
  else if (byPassword) throw badRequest('Choose a password.', 'password_needed');

  // Whose address it is: they came here from an email to it, or have a code from one.
  const same = req.email === i.email;
  const proof = req.emailCode ? await provesAddress(app, req.email, req.emailCode) : null;
  const confirmed = !!proof || (same && i.mailed);
  if (!confirmed && !(same && byPassword))
    throw badRequest(
      'Show that this address is yours, with the code from an email to it.',
      'email_code_needed',
    );

  // (Without passwords there is one that nobody knows: signing in with it never works.)
  const hash = await hashPassword(req.password ?? newToken());
  try {
    return await app.sql.begin(async (tx) => {
      await holdPasswords(tx);
      const [off] = await tx`select 1 from settings where key = 'passwords' and value = '"off"'`;
      // Settings may have changed while the password was being hashed.
      if (app.config.mail && !!off === byPassword)
        throw badRequest(
          'Sign-in settings changed. Open the invitation again.',
          'settings_changed',
        );
      // DELETE can evaluate its WHERE clause before waiting for a lock. Take both
      // rows first, then check their expiry against the clock when using them.
      await tx`select id from sign_in_codes where id in (${i.id}::uuid,${proof?.id ?? null}::uuid) order by id for update`;
      const used = await tx`
        delete from sign_in_codes where id = ${i.id}::uuid and kind = 'invitation' and expires_at > clock_timestamp()`;
      if (!used.count) throw useless();
      if (proof) {
        const shown = await tx`
          delete from sign_in_codes where id = ${proof.id}::uuid and expires_at > clock_timestamp()`;
        if (!shown.count)
          throw badRequest('That code is too old. Ask for a new email.', 'code_over');
      }
      const [user] = await tx<Person[]>`
        insert into users (name, email, password_hash, role, email_confirmed_at)
        values (${req.name}, ${req.email}, ${hash}, 'member', ${confirmed ? tx`now()` : null})
        returning id, name, email, role`;
      // Another one to the same address has nothing left to do.
      await tx`delete from sign_in_codes where kind = 'invitation' and email = ${req.email}`;
      const token = await createSession(tx as unknown as postgres.Sql, user!.id, device);
      return { token: token!, user: user! };
    });
  } catch (e) {
    if ((e as { code?: string }).code !== '23505') throw e;
    // Someone has that address. Only whoever gets its email is told so.
    if (!proof) throw useless();
    throw conflict(
      'That address already has an account here. Sign in with it instead, or use another one.',
      'email_taken',
    );
  }
}
