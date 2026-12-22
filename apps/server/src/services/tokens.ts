/**
 * Access tokens: how outside agents (Claude Code, Codex) and scripts connect. Apps that sign in with
 * OAuth instead (services/oauth.ts) are rows here too, so they're listed and revoked the same way. The owner makes one in
 * Settings, Connections; it is shown once and only its hash is stored. A token reads the library, or
 * reads and changes it, but never reaches settings, other tokens, backups' contents or removals.
 *
 * File links are short-lived signed URLs made through a token (`?k=`), so an agent's shell can
 * download or upload a file without ever seeing the token.
 */
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type {
  AccessToken,
  CreateAccessTokenRequest,
  CreateAccessTokenResponse,
  TokenActivityItem,
  TokenScope,
} from '@carrel/shared';
import type { Ctx } from './context.js';
import { hashToken } from '../lib/auth.js';
import { conflict, notFound } from '../lib/http.js';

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

export async function listAccessTokens(ctx: Ctx, userId: string): Promise<AccessToken[]> {
  const rows = await ctx.sql<TokenRow[]>`
    select * from access_tokens where user_id = ${userId}::uuid order by created_at desc`;
  return rows.map(tokenFromRow);
}

export async function createAccessToken(
  ctx: Ctx,
  userId: string,
  req: CreateAccessTokenRequest,
): Promise<CreateAccessTokenResponse> {
  const [n] = await ctx.sql<{ n: number }[]>`
    select count(*)::int as n from access_tokens where user_id = ${userId}::uuid`;
  if ((n?.n ?? 0) >= MAX_TOKENS)
    throw conflict('You have too many connections. Revoke one you don’t use first.', 'too_many');
  const token = TOKEN_PREFIX + randomBytes(32).toString('base64url');
  const [row] = await ctx.sql<TokenRow[]>`
    insert into access_tokens (user_id, name, token_hash, hint, scope)
    values (${userId}::uuid, ${req.name}, ${hashToken(token)}, ${token.slice(-4)}, ${req.scope}) returning *`;
  return { item: tokenFromRow(row!), token };
}

/** Revoke: the row goes, and with it every link made through the token. */
export async function revokeAccessToken(ctx: Ctx, userId: string, id: string): Promise<void> {
  const res = await ctx.sql`
    delete from access_tokens where id = ${id}::uuid and user_id = ${userId}::uuid`;
  if (res.count === 0) throw notFound('That token wasn’t found.');
}

// ---------------------------------------------------------------------------- checking a token

export interface TokenIdentity {
  tokenId: string;
  tokenName: string;
  scope: TokenScope;
  lastClient: string | null;
  user: { id: string; name: string; email: string };
  /** Set for the built-in librarian (services/librarian/run-tokens.ts), with the model it runs on */
  librarian?: { model: string };
}

export interface IdentityRow {
  token_id: string;
  token_name: string;
  scope: TokenScope;
  last_client: string | null;
  id: string;
  name: string;
  email: string;
}

export const identity = (r: IdentityRow): TokenIdentity => ({
  tokenId: r.token_id,
  tokenName: r.token_name,
  scope: r.scope,
  lastClient: r.last_client,
  user: { id: r.id, name: r.name, email: r.email },
});

const touched = new Map<string, number>();
export function touch(ctx: Ctx, tokenId: string) {
  const now = Date.now();
  if ((touched.get(tokenId) ?? 0) > now - 60_000) return;
  touched.set(tokenId, now);
  void ctx.sql`update access_tokens set last_used_at = now() where id = ${tokenId}::uuid`.catch(
    () => {},
  );
}

/** Who a token belongs to, or null when it's unknown or revoked. */
export async function checkAccessToken(ctx: Ctx, token: string): Promise<TokenIdentity | null> {
  if (!token.startsWith(TOKEN_PREFIX)) return null;
  const [r] = await ctx.sql<IdentityRow[]>`
    select t.id as token_id, t.name as token_name, t.scope, t.last_client, u.id, u.name, u.email
    from access_tokens t join users u on u.id = t.user_id where t.token_hash = ${hashToken(token)}`;
  if (!r) return null;
  touch(ctx, r.token_id);
  return identity(r);
}

/** Remember which app uses a token (shown in Connections, and used for provenance). */
export async function rememberClient(ctx: Ctx, tokenId: string, client: string): Promise<void> {
  await ctx.sql`
    update access_tokens set last_client = ${client.slice(0, 100)}
    where id = ${tokenId}::uuid and last_client is distinct from ${client.slice(0, 100)}`;
}

/**
 * The part of the REST API a token can use, so scripts can call it directly. Everything else
 * (settings, tokens, sign-in, sources, backups' files, trash, removing anything) answers 403.
 */
const READ_PATHS = [
  /^\/library\/home$/,
  /^\/books(\/[^/]+(\/(cover|derived))?)?$/,
  /^\/authors$/,
  /^\/shelves$/,
  /^\/editions\/[^/]+(\/(toc|audio|alignment|transcript|work-file))?$/,
  /^\/derived\/[^/]+(\/content)?$/,
  /^\/files\/[^/]+$/,
  /^\/progress\/[^/]+$/,
  /^\/search$/,
  /^\/decks(\/[^/]+)?$/,
  /^\/study\/(summary|stats)$/,
  /^\/jobs$/,
  /^\/connections$/,
  /^\/skills\.zip$/,
];
const WRITE_PATHS: [string, RegExp][] = [
  ['POST', /^\/uploads$/],
  ['POST', /^\/books\/[^/]+\/(editions|derived)$/],
  ['PATCH', /^\/editions\/[^/]+$/],
  ['POST', /^\/editions\/[^/]+\/segments$/],
  ['PUT', /^\/editions\/[^/]+\/(alignment|transcript)$/],
  ['PATCH', /^\/derived\/[^/]+$/],
  ['POST', /^\/derived\/[^/]+\/versions$/],
  ['POST', /^\/cards$/],
  ['PATCH', /^\/cards\/[^/]+$/],
  ['POST', /^\/shelves(\/[^/]+\/books)?$/],
  ['DELETE', /^\/shelves\/[^/]+\/books\/[^/]+$/],
  ['POST', /^\/sources\/scan$/],
  ['POST', /^\/backups$/],
];

/** 'ok', 'scope' (needs a read-and-change token) or 'never' (tokens can't do this). */
export function tokenMay(
  scope: TokenScope,
  method: string,
  apiPath: string,
): 'ok' | 'scope' | 'never' {
  if (method === 'GET' || method === 'HEAD')
    return READ_PATHS.some((p) => p.test(apiPath)) ? 'ok' : 'never';
  if (!WRITE_PATHS.some(([m, p]) => m === method && p.test(apiPath))) return 'never';
  return scope === 'write' ? 'ok' : 'scope';
}

// ---------------------------------------------------------------------------- file links

export type LinkPurpose = 'file' | 'content' | 'work' | 'upload';
interface LinkPayload {
  /** token id */
  t: string;
  p: LinkPurpose;
  /** file, derived item or edition id; '*' for uploads (an upload link takes any number of files) */
  r: string;
  /** expiry, epoch seconds */
  e: number;
}

/** A key only used for links, so a link's signature is useless anywhere else. */
const linkMac = (ctx: Ctx, body: string) =>
  createHmac('sha256', `carrel-file-link:${ctx.config.sessionSecret}`).update(body).digest();

export function signLink(
  ctx: Ctx,
  tokenId: string,
  purpose: LinkPurpose,
  resource: string,
  now = Date.now(),
): { key: string; expiresAt: string } {
  const e = Math.floor((now + LINK_TTL_MS) / 1000);
  const payload: LinkPayload = { t: tokenId, p: purpose, r: resource, e };
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return {
    key: `${body}.${linkMac(ctx, body).toString('base64url')}`,
    expiresAt: new Date(e * 1000).toISOString(),
  };
}

/** Who a link key was made for, or null when it's wrong, expired, for something else, or its token is gone. */
export async function checkLink(
  ctx: Ctx,
  key: string,
  purpose: LinkPurpose,
  resource: string,
  now = Date.now(),
): Promise<TokenIdentity | null> {
  const [body, mac] = key.split('.');
  if (!body || !mac) return null;
  const given = Buffer.from(mac, 'base64url');
  const want = linkMac(ctx, body);
  if (given.length !== want.length || !timingSafeEqual(given, want)) return null;
  let p: LinkPayload;
  try {
    p = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as LinkPayload;
  } catch {
    return null;
  }
  if (p.p !== purpose || p.r !== resource || p.e * 1000 < now) return null;
  const [r] = await ctx.sql<IdentityRow[]>`
    select t.id as token_id, t.name as token_name, t.scope, t.last_client, u.id, u.name, u.email
    from access_tokens t join users u on u.id = t.user_id where t.id = ${p.t}::uuid`;
  if (!r || (purpose === 'upload' && r.scope !== 'write')) return null;
  return identity(r);
}

// ---------------------------------------------------------------------------- activity

export async function recordActivity(
  ctx: Ctx,
  who: TokenIdentity,
  a: { tool: string; summary: string; bookId?: string | undefined; client?: string | undefined },
): Promise<void> {
  await ctx.sql`
    insert into token_activity (user_id, token_id, token_name, client, tool, summary, book_id)
    select ${who.user.id}::uuid, (select id from access_tokens where id = ${who.tokenId}::uuid), ${who.tokenName},
      ${a.client ?? null}, ${a.tool}, ${a.summary.slice(0, 500)},
      (select id from books where id = ${a.bookId ?? null}::uuid)`;
}

export async function listActivity(
  ctx: Ctx,
  userId: string,
  limit = 50,
): Promise<TokenActivityItem[]> {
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
    left join books b on b.id = a.book_id and b.deleted_at is null
    where a.user_id = ${userId}::uuid order by a.id desc limit ${limit}`;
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

export async function pruneActivity(ctx: Ctx): Promise<void> {
  await ctx.sql`delete from token_activity where created_at < now() - make_interval(days => ${ACTIVITY_DAYS})`;
}
