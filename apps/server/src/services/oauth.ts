/**
 * OAuth 2.1 sign-in for apps that connect to the MCP server, such as Claude and ChatGPT: a one-time
 * code from the approval page (PKCE), swapped for an hour-long access token and a refresh token.
 * The refresh token changes with every use, except for an app that has a secret and so shows each time
 * who it is: Google wants that one to stay the same, and only the other kind has to change it.
 *
 * It sits on top of access tokens (tokens.ts): each connection is an `access_tokens` row, so it's
 * listed and revoked in Connections, and what it did shows in recent changes. Tokens say whose
 * connection it is and nothing more; what it may do is read from the database on every request.
 * How somebody signs in to Carrel isn't this file's business: it's given a user id.
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { OAuthRequestResponse, TokenScope } from '@carrel/shared';
import type { AppCtx, PersonCtx, SystemCtx } from './context.js';
import { hashToken } from '../lib/auth.js';
import { badRequest, conflict } from '../lib/http.js';
import { isHere } from './people.js';
import {
  askingClient,
  isKnownApp,
  isLoopback,
  keepClient,
  oauthClient,
  OAuthProblem,
  pruneClients,
  redirectAllowed,
  type OAuthClient,
} from './oauth-clients.js';
import {
  identity,
  MAX_TOKENS,
  TOKEN_PREFIX,
  touch,
  type IdentityRow,
  type TokenIdentity,
} from './tokens.js';

const CODE_TTL_S = 5 * 60;
export const ACCESS_TTL_S = 60 * 60;
/** Unused for this long, a connection ends. */
const REFRESH_TTL_S = 90 * 24 * 60 * 60;
/**
 * An app that sent two refreshes at once can use the old token again this soon after. (A copy used within the window
 * goes unnoticed; the owner can still disconnect it.) Later, it depends: when nothing that came after it was ever
 * used (`replaced`), the app lost the answer and gets another. Otherwise it's a copy, and that ends the connection.
 */
const REUSE_GRACE_S = 30;

const ACCESS_PREFIX = `${TOKEN_PREFIX}oat_`;
const newSecret = (prefix: string) => prefix + randomBytes(32).toString('base64url');

/** The server's public address without a trailing slash; also the OAuth issuer. */
export const issuerOf = (app: AppCtx) => app.config.publicUrl.replace(/\/+$/, '');
export const mcpUrlOf = (app: AppCtx) => `${issuerOf(app)}/mcp`;

/** Codes and tokens mustn't cross a network in the clear: https, or this computer in development. */
export function oauthAvailable(app: AppCtx): boolean {
  return URL.canParse(app.config.publicUrl)
    ? app.config.publicUrl.startsWith('https://') || isLoopback(app.config.publicUrl)
    : false;
}

// ---------------------------------------------------------------------------- asking and approving

interface AuthRequest {
  client: OAuthClient;
  redirectUri: string;
  state: string | null;
  codeChallenge: string;
  /** What the app may be given; the first is suggested */
  scopes: TokenScope[];
}

/** Where to send the browser with an answer. `iss` says which server answered (RFC 9207). */
function answer(app: AppCtx, redirectUri: string, state: string | null, params: object): string {
  const u = new URL(redirectUri);
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, String(v));
  if (state !== null) u.searchParams.set('state', state);
  u.searchParams.set('iss', issuerOf(app));
  return u.href;
}

const sameResource = (app: AppCtx, resource: string) =>
  resource.replace(/\/+$/, '') === mcpUrlOf(app);

/**
 * Check an authorization request (the raw query string, base64url). A wrong app or return address is
 * an error to show here, never a redirect; anything else wrong goes back to the app as `redirectTo`. (Not to
 * one Carrel doesn't know: a link to this server could then send people anywhere without asking them.)
 */
async function readRequest(
  app: AppCtx,
  request: string,
): Promise<AuthRequest | { redirectTo: string }> {
  if (!oauthAvailable(app)) throw badRequest('To connect apps, the server needs an https address.');
  const q = new URLSearchParams(Buffer.from(request, 'base64url').toString('utf8'));
  const names = [...q.keys()];
  const repeated = names.find((k, i) => k !== 'resource' && names.indexOf(k) !== i);
  if (repeated) throw badRequest('This request is invalid. Start again from the app.');

  const client = await oauthClient(app, q.get('client_id') ?? '');
  const redirectUri = q.get('redirect_uri') ?? '';
  if (!redirectAllowed(client, redirectUri))
    throw badRequest(
      `Carrel blocked this request. ${client.known ? client.name : 'The app'} used an unknown return address.`,
      'bad_redirect',
    );

  const state = q.get('state');
  const refuse = (error: string, error_description: string) => {
    if (!client.known) throw badRequest(`Carrel blocked this request. ${error_description}`, error);
    return { redirectTo: answer(app, redirectUri, state, { error, error_description }) };
  };
  if (q.get('response_type') !== 'code')
    return refuse('unsupported_response_type', 'Only response_type=code is supported.');
  if ((q.get('response_mode') ?? 'query') !== 'query')
    return refuse('invalid_request', 'Only response_mode=query is supported.');
  const codeChallenge = q.get('code_challenge') ?? '';
  if (q.get('code_challenge_method') !== 'S256' || !/^[\w-]{43}$/.test(codeChallenge))
    return refuse('invalid_request', 'PKCE with S256 is required.');
  if (!q.getAll('resource').every((r) => sameResource(app, r)))
    return refuse('invalid_target', `The only resource here is ${mcpUrlOf(app)}.`);

  const asked = (q.get('scope') ?? '').split(' ');
  return {
    client,
    redirectUri,
    state,
    codeChallenge,
    scopes: asked.includes('write')
      ? ['write', 'read']
      : asked.includes('read')
        ? ['read']
        : ['read', 'write'],
  };
}

/** What the approval page shows. For an app that is unknown and new to this person, Read only is picked at first. */
export async function describeRequest(
  ctx: PersonCtx,
  request: string,
): Promise<OAuthRequestResponse> {
  const r = await readRequest(ctx, request);
  if ('redirectTo' in r) return { scopes: [], redirectTo: r.redirectTo };
  const familiar =
    r.client.known ||
    (
      await ctx.sql`select 1 from access_tokens
        where client_id = ${r.client.id} and user_id = ${ctx.viewer.userId}::uuid limit 1`
    ).length > 0;
  const returnHost = new URL(r.redirectUri).host;
  const host = r.client.host || returnHost;
  return {
    app: {
      name: r.client.name || host,
      host,
      returnHost,
      local: isLoopback(r.redirectUri),
      ...(r.client.known ? {} : { unknown: true }),
    },
    scopes: familiar ? r.scopes : r.scopes.toSorted() /* read, write */,
  };
}

/** What the connection is called from then on. For an app that isn't known, never without where access went. */
function connectionName({ client, redirectUri }: AuthRequest): string {
  if (client.known) return client.name;
  const where = new URL(redirectUri).hostname;
  return client.name ? `${client.name} (${where})` : where;
}

/** The user's answer on the approval page. Everything in the request is checked again. */
export async function decideRequest(
  ctx: PersonCtx,
  d: { request: string; approve: boolean; scope?: TokenScope | undefined },
): Promise<{ redirectTo: string }> {
  const r = await readRequest(ctx, d.request);
  if ('redirectTo' in r) return r;
  if (!d.approve)
    return {
      redirectTo: answer(ctx, r.redirectUri, r.state, {
        error: 'access_denied',
        error_description: 'The user said no.',
      }),
    };
  if (!d.scope || !r.scopes.includes(d.scope)) throw badRequest('Choose Read only or Full access.');
  const [n] = await ctx.sql<{ n: number }[]>`
    select count(*)::int as n from access_tokens where user_id = ${ctx.viewer.userId}::uuid`;
  if ((n?.n ?? 0) >= MAX_TOKENS)
    throw conflict('You have too many connections. Revoke one you don’t use first.', 'too_many');
  const code = newSecret(`${TOKEN_PREFIX}oac_`);
  await ctx.sql`
    insert into oauth_codes (code_hash, user_id, client_id, client_name, redirect_uri, code_challenge, scope, expires_at)
    select ${hashToken(code)}, id, ${r.client.id}, ${connectionName(r)}, ${r.redirectUri},
      ${r.codeChallenge}, ${d.scope}, now() + make_interval(secs => ${CODE_TTL_S})
    from users u where id = ${ctx.viewer.userId}::uuid and ${isHere(ctx, 'u')} for share`;
  await keepClient(ctx, r.client.id);
  return { redirectTo: answer(ctx, r.redirectUri, r.state, { code }) };
}

// ---------------------------------------------------------------------------- tokens

export interface TokenAnswer {
  access_token: string;
  token_type: 'Bearer';
  expires_in: number;
  refresh_token: string;
  scope: string;
}

type Tx = Parameters<Parameters<AppCtx['sql']['begin']>[1]>[0];

/** `keep`: the refresh token that stays, for longer from now on. */
async function issue(
  tx: Tx,
  connectionId: string,
  scope: TokenScope,
  keep?: string,
): Promise<TokenAnswer> {
  const access = newSecret(ACCESS_PREFIX);
  const refresh = keep ?? newSecret(`${TOKEN_PREFIX}ort_`);
  await tx`
    insert into oauth_tokens (token_hash, connection_id, kind, expires_at) values
      (${hashToken(access)}, ${connectionId}::uuid, 'access', now() + make_interval(secs => ${ACCESS_TTL_S})),
      (${hashToken(refresh)}, ${connectionId}::uuid, 'refresh', now() + make_interval(secs => ${REFRESH_TTL_S}))
    on conflict (token_hash) do update set expires_at = excluded.expires_at`;
  return {
    access_token: access,
    token_type: 'Bearer',
    expires_in: ACCESS_TTL_S,
    refresh_token: refresh,
    scope: scope === 'write' ? 'read write offline_access' : 'read offline_access',
  };
}

function pkceMatches(verifier: string, challenge: string): boolean {
  if (!/^[A-Za-z0-9\-._~]{43,128}$/.test(verifier)) return false;
  const given = createHash('sha256').update(verifier).digest();
  const want = Buffer.from(challenge, 'base64url');
  return given.length === want.length && timingSafeEqual(given, want);
}

/** Swap a one-time code for tokens. This is what makes the connection. */
async function exchangeCode(
  app: AppCtx,
  f: URLSearchParams,
  clientId: string,
): Promise<TokenAnswer> {
  let copied: string | null = null;
  const made = await app.sql.begin(async (tx) => {
    // The person first, then their code: the order removing someone takes.
    await tx`select 1 from users
      where id = (select user_id from oauth_codes where code_hash = ${hashToken(f.get('code') ?? '')}) for share`;
    const [c] = await tx<
      {
        code_hash: string;
        user_id: string;
        client_id: string;
        client_name: string;
        redirect_uri: string;
        code_challenge: string;
        scope: TokenScope;
        used_at: Date | null;
        connection_id: string | null;
      }[]
    >`select * from oauth_codes where code_hash = ${hashToken(f.get('code') ?? '')}
      and expires_at > now() for update`;
    if (!c) return null;
    if (c.used_at) {
      copied = c.connection_id;
      return null;
    }
    // One try, right or wrong.
    await tx`update oauth_codes set used_at = now() where code_hash = ${c.code_hash}`;
    if (
      clientId !== c.client_id ||
      f.get('redirect_uri') !== c.redirect_uri ||
      !pkceMatches(f.get('code_verifier') ?? '', c.code_challenge)
    )
      return null;
    const [row] = await tx<{ id: string }[]>`
      insert into access_tokens (user_id, name, client_id, hint, scope)
      select id, ${c.client_name}, ${c.client_id}, '', ${c.scope} from users
      where id = ${c.user_id}::uuid and removed_at is null for share returning id`;
    if (!row) return null;
    await tx`update oauth_codes set connection_id = ${row.id}::uuid where code_hash = ${c.code_hash}`;
    return issue(tx, row.id, c.scope);
  });
  // Used twice: somebody else has it, so whatever it made ends too. (Outside the transaction, which
  // holds the code's row: revoking locks the two the other way round.)
  if (copied) await app.sql`delete from access_tokens where id = ${copied}::uuid`;
  if (!made) throw new OAuthProblem('invalid_grant', 'This code is invalid. Connect again.');
  return made;
}

/**
 * The app has used something newer, so the answers to its spent refresh tokens arrived. This is kept with those
 * tokens: what was used can be cleaned up before they expire.
 */
async function replaceSpent(tx: Tx, connectionId: string): Promise<void> {
  await tx`update oauth_tokens set replaced = true
    where connection_id = ${connectionId}::uuid and kind = 'refresh' and used_at is not null`;
}

/** Swap a refresh token for new tokens. The old one is spent, unless the app has a secret. */
async function refresh(
  app: AppCtx,
  f: URLSearchParams,
  client: { id: string; secret: boolean },
): Promise<TokenAnswer> {
  const given = f.get('refresh_token') ?? '';
  const hash = hashToken(given);
  const made = await app.sql.begin(async (tx) => {
    // The connection first, then its tokens: the order revoking takes, so the two can't deadlock.
    await tx`select 1 from access_tokens
      where id = (select connection_id from oauth_tokens where token_hash = ${hash}) for update`;
    const [r] = await tx<
      {
        connection_id: string;
        client_id: string;
        scope: TokenScope;
        spent: boolean;
        reused: boolean;
        replaced: boolean;
      }[]
    >`
      select o.connection_id, t.client_id, t.scope, o.replaced, o.used_at is not null as spent,
        coalesce(o.used_at < now() - make_interval(secs => ${REUSE_GRACE_S}), false) as reused
      from oauth_tokens o join access_tokens t on t.id = o.connection_id
      where o.token_hash = ${hash} and o.kind = 'refresh'
        and o.expires_at > now() for update of o`;
    if (!r || r.client_id !== client.id) return null;
    if (client.secret) return issue(tx, r.connection_id, r.scope, given);
    if (r.reused && r.replaced) {
      await tx`delete from access_tokens where id = ${r.connection_id}::uuid`;
      return null;
    }
    // The answer that got lost is spent too. If somebody does have it, one of the two shows up as a copy.
    if (r.reused)
      await tx`update oauth_tokens n set used_at = o.used_at from oauth_tokens o
        where o.token_hash = ${hash} and n.connection_id = o.connection_id
          and n.kind = 'refresh' and n.used_at is null`;
    if (!r.spent) await replaceSpent(tx, r.connection_id);
    await tx`update oauth_tokens set used_at = coalesce(used_at, now())
      where token_hash = ${hash}`;
    return issue(tx, r.connection_id, r.scope);
  });
  if (!made) throw new OAuthProblem('invalid_grant', 'This connection has ended. Connect again.');
  return made;
}

/** The token endpoint, given its form fields and the Authorization header. */
export async function tokenRequest(
  app: AppCtx,
  f: URLSearchParams,
  authorization?: string,
): Promise<TokenAnswer> {
  const names = [...f.keys()];
  if (names.some((k, i) => k !== 'resource' && names.indexOf(k) !== i))
    throw new OAuthProblem('invalid_request', 'A parameter was sent twice.');
  const client = await askingClient(app, f, authorization);
  if (!f.getAll('resource').every((r) => sameResource(app, r)))
    throw new OAuthProblem('invalid_target', `The only resource here is ${mcpUrlOf(app)}.`);
  switch (f.get('grant_type')) {
    case 'authorization_code':
      return exchangeCode(app, f, client.id);
    case 'refresh_token':
      return refresh(app, f, client);
    default:
      throw new OAuthProblem(
        'unsupported_grant_type',
        'Use grant_type authorization_code or refresh_token.',
      );
  }
}

/**
 * Whose OAuth access token this is, or null when it's unknown, expired or its connection was revoked.
 * Only the MCP endpoint asks: these tokens are issued for it, so the REST API doesn't take them.
 */
export async function checkOAuthToken(app: AppCtx, token: string): Promise<TokenIdentity | null> {
  if (!token.startsWith(ACCESS_PREFIX)) return null;
  const [r] = await app.sql<(IdentityRow & { client_id: string; fresh: boolean })[]>`
    select t.id as token_id, t.name as token_name, t.scope, t.last_client, u.id, u.name, u.email, u.role,
      t.client_id, o.used_at is null as fresh
    from oauth_tokens o join access_tokens t on t.id = o.connection_id join users u on u.id = t.user_id
    where o.token_hash = ${hashToken(token)} and o.kind = 'access' and o.expires_at > now()
      and ${isHere(app, 'u')}`;
  if (!r) return null;
  if (r.fresh)
    await app.sql.begin(async (tx) => {
      // (The connection first, as in `refresh`.)
      await tx`select 1 from access_tokens where id = ${r.token_id}::uuid for update`;
      await replaceSpent(tx, r.token_id);
      await tx`update oauth_tokens set used_at = now() where token_hash = ${hashToken(token)}`;
    });
  touch(app, r.token_id);
  return { ...identity(r), unknownApp: !isKnownApp(r.client_id) };
}

/** Drop expired codes and tokens, and connections nothing can use any more. */
export async function pruneOAuth(ctx: SystemCtx): Promise<void> {
  await ctx.sql`delete from oauth_codes where expires_at < now()`;
  await ctx.sql`delete from oauth_tokens where expires_at < now()`;
  await ctx.sql`
    delete from access_tokens t where t.client_id is not null and t.created_at < now() - interval '1 day'
      and not exists (select 1 from oauth_tokens o where o.connection_id = t.id and o.used_at is null)`;
  await pruneClients(ctx);
}
