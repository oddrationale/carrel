/**
 * Access tokens: how outside agents (Claude Code, Codex) and scripts connect. Apps that sign in with
 * OAuth instead (services/oauth.ts) are rows here too, so they're listed and revoked the same way. The owner makes one in
 * Settings, Connections; it is shown once and only its hash is stored. A token reads the library (Read only), or
 * also changes it (Full access: scope `write`). REST routes say which they take (api/needs.ts). What the person has to
 * agree to first takes the mark of a preview (services/effects.ts); most removing, and sharing, is only in the agent
 * tools yet (mcp/), which ask first. Nothing with a token makes or
 * changes tokens, invites people, reaches the contents of a backup, or changes how someone signs in.
 *
 * File links are short-lived signed URLs (`?k=`) for one file, so an agent's shell can download or upload it
 * without ever seeing the token. The Android app uses them too, for what can't send its session.
 */
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type {
  AccessToken,
  CreateAccessTokenRequest,
  CreateAccessTokenResponse,
  TokenActivityItem,
  TokenScope,
} from '@carrel/shared';
import type { AppCtx, PersonCtx, Role, SystemCtx } from './context.js';
import { canSeeBook, inLibrary } from './access.js';
import { canAsk, isHere, type Person } from './people.js';
import { unexpired } from './sign-in.js';
import { hashToken } from '../lib/auth.js';
import { conflict, notFound, unauthorized } from '../lib/http.js';

export const TOKEN_PREFIX = 'crl_';
/** How long a file link works. */
export const LINK_TTL_MS = 60 * 60 * 1000;
export const MAX_TOKENS = 50;
const ACTIVITY_DAYS = 90;

interface TokenRow {
  id: string;
  user_id: string;
  name: string;
  hint: string;
  client_id: string | null;
  scope: TokenScope;
  created_at: Date;
  last_used_at: Date | null;
  last_client: string | null;
}

function tokenFromRow(r: TokenRow): AccessToken {
  const t: AccessToken = {
    id: r.id,
    name: r.name,
    scope: r.scope,
    hint: r.hint,
    createdAt: r.created_at.toISOString(),
    kind: r.client_id ? 'app' : 'token',
  };
  if (r.last_used_at) t.lastUsedAt = r.last_used_at.toISOString();
  if (r.last_client) t.lastClient = r.last_client;
  return t;
}

export async function listAccessTokens(ctx: PersonCtx): Promise<AccessToken[]> {
  const rows = await ctx.sql<TokenRow[]>`
    select * from access_tokens where user_id = ${ctx.viewer.userId}::uuid order by created_at desc`;
  return rows.map(tokenFromRow);
}

export const newAccessToken = () => TOKEN_PREFIX + randomBytes(32).toString('base64url');

export async function createAccessToken(
  ctx: PersonCtx,
  req: CreateAccessTokenRequest,
  { token = newAccessToken(), ownAgent = false } = {},
): Promise<CreateAccessTokenResponse> {
  const [n] = await ctx.sql<{ n: number }[]>`
    select count(*)::int as n from access_tokens where user_id = ${ctx.viewer.userId}::uuid`;
  if ((n?.n ?? 0) >= MAX_TOKENS)
    throw conflict('Too many connections. Revoke one first.', 'too_many');
  const [row] = await ctx.sql<TokenRow[]>`
    insert into access_tokens (user_id, name, token_hash, hint, scope, own_agent)
    select id, ${req.name}, ${hashToken(token)}, ${token.slice(-4)}, ${req.scope}, ${ownAgent} from users u
    where id = ${ctx.viewer.userId}::uuid and ${isHere(ctx, 'u')} and (not ${ownAgent} or ${canAsk(ctx)}) for share returning *`;
  if (!row) throw unauthorized();
  return { item: tokenFromRow(row), token };
}

/** Revoke: the row goes, and with it every link made through the token. */
export async function revokeAccessToken(ctx: PersonCtx, id: string): Promise<void> {
  const res = await ctx.sql`
    delete from access_tokens where id = ${id}::uuid and user_id = ${ctx.viewer.userId}::uuid`;
  if (res.count === 0) throw notFound('Token not found.');
}

// ---------------------------------------------------------------------------- checking a token

export interface TokenIdentity {
  tokenId: string;
  tokenName: string;
  scope: TokenScope;
  lastClient: string | null;
  /** An app Carrel doesn't know signed in with it. It goes by the token's name, whatever else it calls itself. */
  unknownApp?: boolean;
  /** Carrel's own agent (own-agent.ts), which goes by the token's name too */
  ownAgent?: boolean;
  user: Person;
}

export interface IdentityRow {
  token_id: string;
  token_name: string;
  scope: TokenScope;
  last_client: string | null;
  own_agent?: boolean;
  id: string;
  name: string;
  email: string;
  role: Role;
}

export const identity = (r: IdentityRow): TokenIdentity => ({
  tokenId: r.token_id,
  tokenName: r.token_name,
  scope: r.scope,
  lastClient: r.last_client,
  ...(r.own_agent ? { ownAgent: true } : {}),
  user: { id: r.id, name: r.name, email: r.email, role: r.role },
});

const touched = new Map<string, number>();
export function touch(app: AppCtx, tokenId: string) {
  const now = Date.now();
  if ((touched.get(tokenId) ?? 0) > now - 60_000) return;
  touched.set(tokenId, now);
  void app.sql`update access_tokens set last_used_at = now() where id = ${tokenId}::uuid`.catch(
    () => {},
  );
}

/** Who a token belongs to, or null when it's unknown or revoked. */
export async function checkAccessToken(app: AppCtx, token: string): Promise<TokenIdentity | null> {
  if (!token.startsWith(TOKEN_PREFIX)) return null;
  const [r] = await app.sql<IdentityRow[]>`
    select t.id as token_id, t.name as token_name, t.scope, t.last_client, t.own_agent,
      u.id, u.name, u.email, u.role
    from access_tokens t join users u on u.id = t.user_id
    where t.token_hash = ${hashToken(token)} and ${isHere(app, 'u')} and (not t.own_agent or ${canAsk(app)})`;
  if (!r) return null;
  touch(app, r.token_id);
  return identity(r);
}

/** Remember which app uses a token (shown in Connections, and used for provenance). */
export async function rememberClient(app: AppCtx, tokenId: string, client: string): Promise<void> {
  await app.sql`
    update access_tokens set last_client = ${client.slice(0, 100)}
    where id = ${tokenId}::uuid and last_client is distinct from ${client.slice(0, 100)}`;
}

// ---------------------------------------------------------------------------- file links

export type LinkPurpose = 'file' | 'content' | 'work' | 'upload' | 'cover' | 'skills';
interface LinkPayload {
  /** token id */
  t?: string;
  /** or session id */
  s?: string;
  p: LinkPurpose;
  /** file, derived item, edition or book id; '*' for uploads (which take any number of files) and the skills */
  r: string;
  /** expiry, epoch seconds */
  e: number;
}

/** A key only used for links, so a link's signature is useless anywhere else. */
const linkMac = (app: AppCtx, body: string) =>
  createHmac('sha256', `carrel-file-link:${app.config.sessionSecret}`).update(body).digest();

function sign(
  app: AppCtx,
  who: { t: string } | { s: string },
  purpose: LinkPurpose,
  resource: string,
  now: number,
  ttlMs = LINK_TTL_MS,
): { key: string; expiresAt: string } {
  const e = Math.floor((now + ttlMs) / 1000);
  const payload: LinkPayload = { ...who, p: purpose, r: resource, e };
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return {
    key: `${body}.${linkMac(app, body).toString('base64url')}`,
    expiresAt: new Date(e * 1000).toISOString(),
  };
}

/** A link for an agent, which works as long as its token does. */
export const signLink = (
  app: AppCtx,
  tokenId: string,
  purpose: LinkPurpose,
  resource: string,
  now = Date.now(),
) => sign(app, { t: tokenId }, purpose, resource, now);

/** A link for what an app shows but can't send its sign-in with, which works as long as the session does. */
export const signSessionLink = (
  app: AppCtx,
  sessionId: string,
  purpose: 'file' | 'cover',
  resource: string,
  now = Date.now(),
  ttlMs = LINK_TTL_MS,
) => sign(app, { s: sessionId }, purpose, resource, now, ttlMs);

export interface LinkIdentity {
  user: Person;
  /** The token it was made with, or the session */
  token?: TokenIdentity;
  sessionId?: string;
}

/** Who a link key was made for, or null when it's wrong, expired, for something else, or its sign-in is gone. */
export async function checkLink(
  app: AppCtx,
  key: string,
  purpose: LinkPurpose,
  resource: string,
  now = Date.now(),
): Promise<LinkIdentity | null> {
  const [body, mac] = key.split('.');
  if (!body || !mac) return null;
  const given = Buffer.from(mac, 'base64url');
  const want = linkMac(app, body);
  if (given.length !== want.length || !timingSafeEqual(given, want)) return null;
  let p: LinkPayload;
  try {
    p = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as LinkPayload;
  } catch {
    return null;
  }
  if (p.p !== purpose || p.r !== resource || p.e * 1000 < now) return null;
  if (p.s) {
    const [user] = await app.sql<Person[]>`
      select id, name, email, role from users u where id =
        (select user_id from sessions where id = ${p.s}::uuid and ${unexpired(app)}) and ${isHere(app, 'u')}`;
    return user ? { user, sessionId: p.s } : null;
  }
  const [r] = await app.sql<IdentityRow[]>`
    select t.id as token_id, t.name as token_name, t.scope, t.last_client, u.id, u.name, u.email, u.role
    from access_tokens t join users u on u.id = t.user_id
    where t.id = ${p.t ?? null}::uuid and ${isHere(app, 'u')} and (not t.own_agent or ${canAsk(app)})`;
  if (!r || (purpose === 'upload' && r.scope !== 'write')) return null;
  const token = identity(r);
  return { user: token.user, token };
}

// ---------------------------------------------------------------------------- activity

interface Told {
  summary: string;
  /** What it takes to undo it, on the lines after the summary. All of it is kept. */
  details?: string | undefined;
}
/** (Only the details start a new line: the apps show what comes after the first one apart.) */
const textOf = (a: Told) =>
  a.summary.replace(/\s+/g, ' ').slice(0, 500) + (a.details ? `\n${a.details}` : '');

export async function recordActivity(
  ctx: PersonCtx,
  who: TokenIdentity,
  a: Told & {
    tool: string;
    bookId?: string | undefined;
    client?: string | undefined;
  },
): Promise<number> {
  const [line] = await ctx.sql<{ id: number }[]>`
    insert into token_activity (user_id, token_id, token_name, client, tool, summary, book_id)
    select ${ctx.viewer.userId}::uuid, (select id from access_tokens where id = ${who.tokenId}::uuid), ${who.tokenName},
      ${a.client ?? null}, ${a.tool}, ${textOf(a)},
      (select b.id from books b where b.id = ${a.bookId ?? null}::uuid and ${canSeeBook(ctx, 'b')})
    returning id`;
  return Number(line!.id);
}

/** Say more in a line from before, which is about several books from then on. False when it isn't there. */
export async function extendActivity(ctx: PersonCtx, id: number, a: Told): Promise<boolean> {
  const rows = await ctx.sql`
    update token_activity set summary = ${textOf(a)}, book_id = null
    where id = ${id} and user_id = ${ctx.viewer.userId}::uuid returning id`;
  return rows.length > 0;
}

export async function listActivity(ctx: PersonCtx, limit = 50): Promise<TokenActivityItem[]> {
  const rows = await ctx.sql<
    {
      id: number;
      token_id: string | null;
      token_name: string;
      client: string | null;
      tool: string;
      summary: string;
      book_id: string | null;
      book_title: string | null;
      created_at: Date;
    }[]
  >`
    select a.*, b.title as book_title from token_activity a
    left join books b on b.id = a.book_id and ${inLibrary(ctx, 'b')}
    where a.user_id = ${ctx.viewer.userId}::uuid order by a.id desc limit ${limit}`;
  return rows.map((r) => ({
    id: Number(r.id),
    ...(r.token_id ? { tokenId: r.token_id } : {}),
    tokenName: r.token_name,
    ...(r.client ? { client: r.client } : {}),
    tool: r.tool,
    summary: r.summary,
    ...(r.book_id && r.book_title ? { bookId: r.book_id, bookTitle: r.book_title } : {}),
    createdAt: r.created_at.toISOString(),
  }));
}

export async function pruneActivity(ctx: SystemCtx): Promise<void> {
  await ctx.sql`delete from token_activity where created_at < now() - make_interval(days => ${ACTIVITY_DAYS})`;
}
