/**
 * Which apps can sign in with OAuth. An app is identified by the https address of a metadata document
 * its maker publishes (Client ID Metadata Documents), so there's no registration endpoint. Only
 * documents of the makers below are read, which also means the server never fetches an address
 * somebody else chose.
 */
import { badRequest } from '../lib/http.js';
import { log } from '../lib/log.js';

const CLIENT_ID =
  /^https:\/\/(claude\.ai|chatgpt\.com)\/oauth\/[A-Za-z0-9_-]+(\/[A-Za-z0-9_-]+)*(\.json)?$/;
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);
const FRESH_MS = 60 * 60 * 1000;
const MAX_DOC = 64 * 1024;

export interface OAuthClient {
  id: string;
  name: string;
  /** The maker's host, e.g. "claude.ai" */
  host: string;
  redirectUris: string[];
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

const cache = new Map<string, { at: number; client: OAuthClient }>();

/** The app behind a client ID, or a 400 to show the user. */
export async function oauthClient(id: string): Promise<OAuthClient> {
  if (id.length > 300 || !CLIENT_ID.test(id))
    throw badRequest(
      'Carrel doesn’t know this app. Claude, ChatGPT, Claude Code and Codex can sign in; other agents can use an access token (Settings, Connections).',
      'unknown_client',
    );
  const hit = cache.get(id);
  if (hit && Date.now() - hit.at < FRESH_MS) return hit.client;
  let client: OAuthClient;
  try {
    client = parse(id, await fetchDoc(id));
  } catch (e) {
    log.warn('could not read an app’s OAuth metadata', { client: id, error: String(e) });
    if (hit) return hit.client;
    const known = Object.hasOwn(KNOWN, id) ? KNOWN[id] : undefined;
    if (!known)
      throw badRequest('Carrel couldn’t check who this app is. Try again.', 'client_unavailable');
    return parse(id, { client_id: id, ...known });
  }
  if (cache.size >= 100) cache.clear();
  cache.set(id, { at: Date.now(), client });
  return client;
}

async function fetchDoc(id: string): Promise<unknown> {
  const res = await fetch(id, {
    redirect: 'error',
    signal: AbortSignal.timeout(5_000),
    headers: { accept: 'application/json' },
  });
  if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of res.body) {
    size += chunk.length;
    if (size > MAX_DOC) throw new Error('too large');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

function parse(id: string, doc: unknown): OAuthClient {
  const d = (doc ?? {}) as Record<string, unknown>;
  if (d.client_id !== id) throw new Error('the document is for another client');
  const uris = Array.isArray(d.redirect_uris)
    ? d.redirect_uris.filter((u): u is string => typeof u === 'string' && usable(u))
    : [];
  if (!uris.length) throw new Error('no usable redirect_uris');
  const host = new URL(id).host;
  const name = typeof d.client_name === 'string' ? d.client_name.trim().slice(0, 60) : '';
  return { id, name: name || host, host, redirectUris: uris };
}

/** https, or http to the user's own computer; no fragment or credentials. */
function usable(uri: string): boolean {
  if (!URL.canParse(uri)) return false;
  const u = new URL(uri);
  if (u.hash || u.username || u.password) return false;
  return u.protocol === 'https:' || isLoopback(uri);
}

export function isLoopback(uri: string): boolean {
  const u = new URL(uri);
  return u.protocol === 'http:' && LOOPBACK.has(u.hostname);
}

/** Exact match, except that a program on the user's computer can pick any port (RFC 8252). */
export function redirectAllowed(client: OAuthClient, uri: string): boolean {
  if (client.redirectUris.includes(uri)) return true;
  if (!usable(uri) || !isLoopback(uri)) return false;
  const u = new URL(uri);
  return client.redirectUris.some((r) => {
    if (!isLoopback(r)) return false;
    const want = new URL(r);
    return u.hostname === want.hostname && u.pathname === want.pathname && u.search === want.search;
  });
}
