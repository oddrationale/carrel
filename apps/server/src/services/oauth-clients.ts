/**
 * Which apps can sign in with OAuth. An app says who it is in one of two ways:
 *
 * - Its client ID is the https address of a metadata document its maker publishes (Client ID Metadata Documents).
 *   Those of the makers below are known. Any other is read with care: lib/public-json.ts.
 * - It registers itself (RFC 7591), for apps that can't do that yet, such as Gemini. Anyone can, with any name.
 *
 * Carrel can't tell who made an app that isn't known. Whatever such an app calls itself is shown as its own words,
 * never as a fact, and always with where it is.
 */
import { createHash, randomBytes } from 'node:crypto';
import type { AppCtx, SystemCtx } from './context.js';
import { hashToken } from '../lib/auth.js';
import { badRequest } from '../lib/http.js';
import { log } from '../lib/log.js';
import { inQuotes, plain } from '../lib/names.js';
import { readPublicJson } from '../lib/public-json.js';
import { TOKEN_PREFIX } from './tokens.js';

const KNOWN_ID =
  /^https:\/\/(claude\.ai|chatgpt\.com)\/oauth\/[A-Za-z0-9_-]+(\/[A-Za-z0-9_-]+)*(\.json)?$/;
const KNOWN_HOST = /(^|\.)(claude\.ai|chatgpt\.com)$/;
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);
const FRESH_MS = 60 * 60 * 1000;

const APP_PREFIX = `${TOKEN_PREFIX}app_`;
/** (Gemini registers six.) */
const MAX_REDIRECTS = 20;
/** Registrations nobody approved: how many are kept, the newest first, and for how long. */
const MAX_WAITING = 200;
const WAITING_S = 24 * 60 * 60;
/** An approved one stays this long without a connection: the app may use it for the next person. */
const UNUSED_S = 90 * 24 * 60 * 60;
/** `none`: PKCE alone. Without a word about it, RFC 7591 means the second. */
export const AUTH_METHODS = ['none', 'client_secret_basic', 'client_secret_post'];

export interface OAuthClient {
  id: string;
  /** For an app that isn't known, only what it calls itself; '' when that would mislead */
  name: string;
  /** Where its document is, e.g. "claude.ai"; '' for an app that registered itself */
  host: string;
  known: boolean;
  redirectUris: string[];
}

/** An OAuth protocol error, answered as `{ error, error_description }`. */
export class OAuthProblem extends Error {
  constructor(
    public code: string,
    message: string,
  ) {
    super(message);
  }
}

/** What the documents said in December 2026, for when a maker's site turns the server away. */
const KNOWN: Record<string, { client_name: string; redirect_uris: string[] }> = {
  'https://claude.ai/oauth/mcp-oauth-client-metadata': {
    client_name: 'Claude',
    redirect_uris: ['https://claude.ai/api/mcp/auth_callback'],
  },
  'https://claude.ai/oauth/claude-code-client-metadata': {
    client_name: 'Claude Code',
    redirect_uris: ['http://localhost/callback', 'http://127.0.0.1/callback'],
  },
  'https://chatgpt.com/oauth/client.json': {
    client_name: 'ChatGPT',
    redirect_uris: ['https://chatgpt.com/connector_platform_oauth_redirect'],
  },
  'https://chatgpt.com/oauth/codex/client.json': {
    client_name: 'Codex',
    redirect_uris: ['http://127.0.0.1/callback', 'http://localhost/callback'],
  },
};

/** Whether this is an app of a maker Carrel knows, and not one that only says so. */
export const isKnownApp = (id: string) => KNOWN_ID.test(id);

const cache = new Map<string, { at: number; client: OAuthClient }>();

/** The app behind a client ID, or a 400 to show the user. */
export async function oauthClient(app: AppCtx, id: string): Promise<OAuthClient> {
  if (id.startsWith(APP_PREFIX)) {
    const r = await registered(app, id);
    if (r) return { id, name: r.name, host: '', known: false, redirectUris: r.redirect_uris };
  }
  if (id.length > 300 || !(isKnownApp(id) || isDocumentAddress(id)))
    throw badRequest(
      'Carrel doesn’t know this app. Connect it again from the app, or create an access token in Settings → Connections.',
      'unknown_client',
    );
  const hit = cache.get(id);
  if (hit && Date.now() - hit.at < FRESH_MS) return hit.client;
  let client: OAuthClient;
  try {
    client = parse(id, await readPublicJson(id));
  } catch (e) {
    log.warn('could not read an app’s OAuth metadata', { client: id, error: String(e) });
    if (hit?.client.known) return hit.client;
    const known = Object.hasOwn(KNOWN, id) ? KNOWN[id] : undefined;
    if (!known) throw badRequest('Can’t check which app this is. Try again.', 'client_unavailable');
    return parse(id, { client_id: id, ...known });
  }
  if (cache.size >= 100) cache.clear();
  cache.set(id, { at: Date.now(), client });
  return client;
}

/** A client ID as the draft wants it, on a site that doesn't belong to a maker Carrel knows. */
function isDocumentAddress(id: string): boolean {
  if (!URL.canParse(id)) return false;
  const u = new URL(id);
  return (
    u.href === id &&
    u.protocol === 'https:' &&
    u.pathname !== '/' &&
    !(id.includes('#') || u.username || u.password || u.port) &&
    // (What people put on those sites isn't their makers' word. A dot at the end makes the same name look new.)
    !(u.hostname.endsWith('.') || KNOWN_HOST.test(u.hostname))
  );
}

function parse(id: string, doc: unknown): OAuthClient {
  const d = (doc ?? {}) as Record<string, unknown>;
  if (d.client_id !== id) throw new Error('the document is for another client');
  const redirectUris = usableUris(d.redirect_uris);
  if (!redirectUris.length) throw new Error('no usable redirect_uris');
  const host = new URL(id).host;
  if (!isKnownApp(id)) {
    return { id, name: ownWords(d.client_name), host, known: false, redirectUris };
  }
  const name = typeof d.client_name === 'string' ? d.client_name.trim().slice(0, 60) : '';
  return { id, name: name || host, host, known: true, redirectUris };
}

// ---------------------------------------------------------------------------- names

/** Letters that look alike become the same one, and all else goes. */
const lookOf = (s: string) =>
  s
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[i1|!]/g, 'l')
    .replace(/0/g, 'o')
    .replace(/[^a-z]/g, '');
const TAKEN = ['Claude', 'Anthropic', 'ChatGPT', 'OpenAI', 'Codex', 'Carrel'].map(lookOf);

/** What an app that isn't known calls itself, on one line. '' for a name that could pass for one Carrel knows. */
function ownWords(name: unknown): string {
  const s = typeof name === 'string' ? plain(inQuotes(name), 60) : '';
  const look = lookOf(s);
  const mixed =
    /\p{Script=Latin}/u.test(s) &&
    /[\p{Script=Cyrillic}\p{Script=Greek}\p{Script=Armenian}\p{Script=Cherokee}]/u.test(s);
  return mixed || TAKEN.some((t) => look.includes(t)) ? '' : s;
}

// ---------------------------------------------------------------------------- return addresses

const usableUris = (uris: unknown): string[] =>
  Array.isArray(uris) ? uris.filter((u): u is string => typeof u === 'string' && usable(u)) : [];

/** https, or http to the user's own computer; no fragment or credentials. */
function usable(uri: string): boolean {
  if (!/^[\x21-\x7e]+$/.test(uri) || !URL.canParse(uri)) return false;
  const u = new URL(uri);
  if (u.hash || u.username || u.password) return false;
  return u.protocol === 'https:' || isLoopback(uri);
}

export function isLoopback(uri: string): boolean {
  const u = new URL(uri);
  return u.protocol === 'http:' && LOOPBACK.has(u.hostname);
}

/** Exact match, except that a program on the user's computer can pick any port (RFC 8252). */
export function redirectAllowed(client: Pick<OAuthClient, 'redirectUris'>, uri: string): boolean {
  if (client.redirectUris.includes(uri)) return true;
  if (!usable(uri) || !isLoopback(uri)) return false;
  const u = new URL(uri);
  return client.redirectUris.some((r) => {
    if (!isLoopback(r)) return false;
    const want = new URL(r);
    return u.hostname === want.hostname && u.pathname === want.pathname && u.search === want.search;
  });
}

// ---------------------------------------------------------------------------- registering

interface Registration {
  name: string;
  redirect_uris: string[];
  secret_hash: string | null;
}

async function registered(app: AppCtx, id: string): Promise<Registration | undefined> {
  const [r] = await app.sql<Registration[]>`
    select name, redirect_uris, secret_hash from oauth_clients where id = ${id}
      and (approved_at is not null or created_at > now() - make_interval(secs => ${WAITING_S}))`;
  return r;
}

/** An app registers itself. This gives it nothing yet but an ID to ask with. */
export async function registerClient(app: AppCtx, metadata: unknown): Promise<object> {
  const d = (metadata ?? {}) as Record<string, unknown>;
  const uris = usableUris(d.redirect_uris);
  if (!uris.length || uris.length > MAX_REDIRECTS)
    throw new OAuthProblem(
      'invalid_redirect_uri',
      `Send 1 to ${MAX_REDIRECTS} redirect_uris: https, or http to localhost.`,
    );
  const method = d.token_endpoint_auth_method ?? 'client_secret_basic';
  if (typeof method !== 'string' || !AUTH_METHODS.includes(method))
    throw new OAuthProblem(
      'invalid_client_metadata',
      `Use token_endpoint_auth_method ${AUTH_METHODS.join(', ')}.`,
    );
  const name = ownWords(d.client_name);
  const secret =
    method === 'none' ? null : `${TOKEN_PREFIX}ocs_${randomBytes(32).toString('base64url')}`;
  // The same app without a secret gets the same ID each time, so one that registers at every sign-in
  // (Gemini CLI, on another port each time) stays one row. With a secret, each is somebody else's.
  const same = JSON.stringify([name, [...new Set(uris.map(withoutPort))].sort()]);
  const id =
    APP_PREFIX +
    (secret ? randomBytes(32) : createHash('sha256').update(same).digest()).toString('base64url');
  await app.sql`
    insert into oauth_clients (id, name, redirect_uris, secret_hash)
    values (${id}, ${name}, ${app.sql.json(uris)}, ${secret && hashToken(secret)})
    on conflict (id) do update set created_at = now()`;
  // Many at once push out the oldest that are waiting, so nobody can fill this up or keep others out.
  await app.sql`
    delete from oauth_clients where approved_at is null and id in (
      select id from oauth_clients where approved_at is null order by created_at desc offset ${MAX_WAITING})`;
  return {
    client_id: id,
    client_id_issued_at: Math.floor(Date.now() / 1000),
    ...(secret ? { client_secret: secret, client_secret_expires_at: 0 } : {}),
    ...(name ? { client_name: name } : {}),
    redirect_uris: uris,
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    token_endpoint_auth_method: method,
  };
}

function withoutPort(uri: string): string {
  if (!isLoopback(uri)) return uri;
  const u = new URL(uri);
  u.port = '';
  return u.href;
}

/**
 * Which app is asking at the token endpoint. One that was given a secret has to send it, in the header or the form.
 * `secret`: it did.
 */
export async function askingClient(
  app: AppCtx,
  f: URLSearchParams,
  authorization: string | undefined,
): Promise<{ id: string; secret: boolean }> {
  let id = f.get('client_id');
  let secret = f.get('client_secret');
  const basic = /^basic +(\S+)$/i.exec(authorization ?? '')?.[1];
  if (basic) {
    const [, basicId = '', basicSecret = ''] =
      /^([^:]*):(.*)$/s.exec(Buffer.from(basic, 'base64').toString('utf8')) ?? [];
    const decoded = (s: string) => new URLSearchParams(`v=${s}`).get('v');
    id = decoded(basicId);
    secret = decoded(basicSecret);
  }
  if (!id) throw new OAuthProblem('invalid_client', 'client_id is missing.');
  // (An app with a document has no secret, and shows that it's the one that asked with PKCE.)
  if (!id.startsWith(APP_PREFIX)) return { id, secret: false };
  const r = await registered(app, id);
  // (registerClient made the secret, of 256 random bits. Nobody chooses one, so it needs no slow hash.)
  if (!r || (r.secret_hash && r.secret_hash !== hashToken(secret ?? '')))
    throw new OAuthProblem('invalid_client', 'Unknown client_id or wrong client_secret.');
  return { id, secret: !!r.secret_hash };
}

/** Somebody approved it, so it stays. */
export async function keepClient(app: AppCtx, id: string): Promise<void> {
  await app.sql`update oauth_clients set approved_at = now() where id = ${id}`;
}

export async function pruneClients(ctx: SystemCtx): Promise<void> {
  await ctx.sql`
    delete from oauth_clients c
    where (approved_at is null and created_at < now() - make_interval(secs => ${WAITING_S}))
      or (approved_at < now() - make_interval(secs => ${UNUSED_S})
        and not exists (select 1 from access_tokens t where t.client_id = c.id))`;
}
