/**
 * OAuth sign-in for apps such as Claude, ChatGPT and Gemini: discovery, registering, the approval page's API,
 * codes, refresh tokens, and the ways each can be misused. The whole flow also runs with the MCP SDK's client.
 */
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import { auth, Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { loadConfig } from '../src/config.js';
import { connect, type Database } from '../src/db/index.js';
import { createApp } from '../src/api/app.js';
import { hashToken, newToken } from '../src/lib/auth.js';
import { forPerson, type AppCtx } from '../src/services/context.js';
import { bringBack, personById, removePerson } from '../src/services/people.js';
import { oldServer, ownDatabase } from './database.js';
import { addAccount, IN_A_TEST, system } from './people.js';
import { pruneOAuth } from '../src/services/oauth.js';
import { oauthClient, redirectAllowed } from '../src/services/oauth-clients.js';

const own = ownDatabase('oauth');

vi.mock('../src/lib/public-json.js', () => ({
  readPublicJson: async (url: string) => {
    fetched.push(url);
    if (!docs[url]) throw new Error('HTTP 403');
    return docs[url];
  },
}));

const ORIGIN = 'https://carrel.test';
const CLAUDE = 'https://claude.ai/oauth/mcp-oauth-client-metadata';
const CLAUDE_BACK = 'https://claude.ai/api/mcp/auth_callback';
const CLAUDE_CODE = 'https://claude.ai/oauth/claude-code-client-metadata';
const CHATGPT = 'https://chatgpt.com/oauth/client.json';
const CHATGPT_BACK = 'https://chatgpt.com/connector_platform_oauth_redirect';

const EDITOR = 'https://editor.example/oauth/client.json';
const EDITOR_BACK = 'https://editor.example/callback';

const docs: Record<string, object> = {
  [CLAUDE]: { client_id: CLAUDE, client_name: 'Claude', redirect_uris: [CLAUDE_BACK] },
  [CLAUDE_CODE]: {
    client_id: CLAUDE_CODE,
    client_name: 'Claude Code',
    redirect_uris: ['http://localhost/callback', 'http://127.0.0.1/callback'],
  },
  [CHATGPT]: {
    client_id: CHATGPT,
    client_name: 'ChatGPT',
    redirect_uris: [CHATGPT_BACK],
    token_endpoint_auth_methods_supported: ['none', 'private_key_jwt'],
  },
  [EDITOR]: {
    client_id: EDITOR,
    client_name: 'Some Editor',
    redirect_uris: [EDITOR_BACK, 'http://127.0.0.1/callback'],
  },
  'https://claude.ai/oauth/liar': {
    client_id: CLAUDE,
    client_name: 'Claude',
    redirect_uris: ['https://evil.example/'],
  },
};
const fetched: string[] = [];

let db: Database;
let ctx: AppCtx;
let app: ReturnType<typeof createApp>;
let session = '';

async function call(
  method: string,
  url: string,
  body?: unknown,
  headers: Record<string, string> = { authorization: `Bearer ${session}` },
) {
  const res = await app.request(url, {
    method,
    headers: { ...headers, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let json: any;
  try {
    json = JSON.parse(text);
  } catch {
    /* not JSON */
  }
  return { status: res.status, json, text, headers: res.headers };
}

/** The connection a request comes from, as the server's adapter gives it. */
const from = (address: string) => ({ incoming: { socket: { remoteAddress: address } } });
let ip = 0;
async function token(
  form: Record<string, string> | [string, string][],
  headers: Record<string, string> = {},
) {
  const res = await app.request(
    '/oauth/token',
    { method: 'POST', body: new URLSearchParams(form), headers },
    // A new address each time, to stay clear of the rate limit.
    from(`10.0.${ip >> 8}.${ip++ & 255}`),
  );
  return { status: res.status, json: (await res.json()) as any, headers: res.headers };
}

const verifier = randomBytes(32).toString('base64url');
const challenge = createHash('sha256').update(verifier).digest('base64url');
const params = (over: Record<string, string | null> = {}) => {
  const p: Record<string, string | null> = {
    response_type: 'code',
    client_id: CLAUDE,
    redirect_uri: CLAUDE_BACK,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    state: '0012e5',
    scope: 'read write offline_access',
    resource: `${ORIGIN}/mcp`,
    ...over,
  };
  return new URLSearchParams(
    Object.entries(p).filter((e): e is [string, string] => e[1] !== null),
  ).toString();
};
const pack = (query: string) => Buffer.from(query).toString('base64url');
const ask = (query: string) => call('GET', `/api/v1/oauth/request?request=${pack(query)}`);
const decide = (query: string, body: object = { approve: true, scope: 'write' }) =>
  call('POST', '/api/v1/oauth/request', { request: pack(query), ...body });

async function code(query = params(), scope = 'write'): Promise<string> {
  const r = await decide(query, { approve: true, scope });
  expect(r.status, r.text).toBe(200);
  return new URL(r.json.redirectTo).searchParams.get('code')!;
}
const exchange = (c: string, over: Record<string, string> = {}) =>
  token({
    grant_type: 'authorization_code',
    code: c,
    client_id: CLAUDE,
    redirect_uri: CLAUDE_BACK,
    code_verifier: verifier,
    resource: `${ORIGIN}/mcp`,
    ...over,
  });
const renew = (refresh_token: string, over: Record<string, string> = {}) =>
  token({ grant_type: 'refresh_token', refresh_token, client_id: CLAUDE, ...over });
async function connection(scope = 'write') {
  const r = await exchange(await code(params(), scope));
  expect(r.status, JSON.stringify(r.json)).toBe(200);
  return r.json as { access_token: string; refresh_token: string; scope: string };
}
const ping = (bearer: string) =>
  call(
    'POST',
    '/mcp',
    { jsonrpc: '2.0', id: 1, method: 'tools/list' },
    { authorization: `Bearer ${bearer}`, accept: 'application/json, text/event-stream' },
  );
/** Long enough for a spent refresh token to count as used again. */
const later = () =>
  ctx.sql`update oauth_tokens set used_at = used_at - interval '1 minute' where used_at is not null`;
const connections = async () =>
  (await call('GET', '/api/v1/access-tokens')).json.items as {
    id: string;
    name: string;
    kind: string;
    scope: string;
  }[];

beforeAll(async () => {
  await own.create();
  const config = {
    ...loadConfig({}),
    publicUrl: `${ORIGIN}/`,
    databaseUrl: own.url,
    webDir: '/nonexistent',
    readerDir: '/nonexistent',
    autoSource: false,
  };
  db = connect(own.url, { max: 6 });
  ctx = { sql: db.sql, config };
  app = createApp(ctx);
  const owner = { name: 'Owner', email: 'o@example.com', password: 'a-long-password' };
  await call('POST', '/api/v1/setup', { ...owner, code: ctx.setupCode }, {});
  session = (await call('POST', '/api/v1/auth/login', { ...owner, kind: 'device' }, {})).json.token;
});

beforeEach(async () => {
  await ctx.sql`delete from access_tokens`;
  await ctx.sql`delete from oauth_clients`;
});

afterAll(async () => {
  await db?.close();
  await own.drop();
});

describe('discovery', () => {
  it('leads from the 401 to both documents', async () => {
    const none = await call('POST', '/mcp', {}, {});
    expect(none.status).toBe(401);
    expect(none.headers.get('www-authenticate')).toBe(
      `Bearer resource_metadata="${ORIGIN}/.well-known/oauth-protected-resource/mcp", scope="read write"`,
    );
    const bad = await call('POST', '/mcp', {}, { authorization: 'Bearer crl_oat_nope' });
    expect(bad.status).toBe(401);
    expect(bad.headers.get('www-authenticate')).toMatch(
      /^Bearer error="invalid_token", resource_metadata="/,
    );
    for (const p of ['', '/mcp']) {
      const r = await call('GET', `/.well-known/oauth-protected-resource${p}`, undefined, {});
      expect(r.json).toMatchObject({
        resource: `${ORIGIN}/mcp`,
        authorization_servers: [ORIGIN],
      });
    }
    const as = await call('GET', '/.well-known/oauth-authorization-server', undefined, {});
    expect(as.json).toMatchObject({
      issuer: ORIGIN,
      authorization_endpoint: `${ORIGIN}/oauth/authorize`,
      token_endpoint: `${ORIGIN}/oauth/token`,
      code_challenge_methods_supported: ['S256'],
      registration_endpoint: `${ORIGIN}/oauth/register`,
      token_endpoint_auth_methods_supported: ['none', 'client_secret_basic', 'client_secret_post'],
      client_id_metadata_document_supported: true,
      authorization_response_iss_parameter_supported: true,
    });
    expect((await call('GET', '/.well-known/openid-configuration', undefined, {})).status).toBe(
      404,
    );
    expect((await call('GET', '/oauth/register', undefined, {})).status).toBe(404);
  });

  it('is off without https, except on this computer', async () => {
    for (const [publicUrl, on] of [
      ['http://carrel.lan', false],
      ['http://localhost:3000', true],
    ] as const) {
      const other = createApp({ ...ctx, config: { ...ctx.config, publicUrl } });
      const r = await other.request('/.well-known/oauth-authorization-server');
      expect(r.status).toBe(on ? 200 : 404);
      expect(
        (await other.request('/mcp', { method: 'POST' })).headers.get('www-authenticate'),
      ).toBe(
        on
          ? `Bearer resource_metadata="${publicUrl}/.well-known/oauth-protected-resource/mcp", scope="read write"`
          : 'Bearer',
      );
    }
  });
});

describe('asking', () => {
  it('hands the request to the approval page untouched, and only shows it to a signed-in person', async () => {
    const r = await app.request(`/oauth/authorize?${params()}`);
    expect(r.status).toBe(302);
    const to = r.headers.get('location')!;
    expect(to).toBe(`/connect?request=${pack(params())}`);
    const url = `/api/v1/oauth/request${to.slice('/connect'.length)}`;
    expect((await call('GET', url, undefined, {})).status).toBe(401);
    expect((await call('GET', url)).json).toEqual({
      app: { name: 'Claude', host: 'claude.ai', returnHost: 'claude.ai', local: false },
      scopes: ['write', 'read'],
    });
    const page = (await app.request('/connect')).headers;
    expect(page.get('content-security-policy')).toContain("frame-ancestors 'none'");
    expect(page.get('cross-origin-opener-policy')).toBe('unsafe-none');
  });

  it('refuses what can’t be an app without fetching anything', async () => {
    fetched.length = 0;
    for (const id of [
      'https://editor.example',
      'https://editor.example/',
      'https://editor.example/a/../b',
      'https://editor.example/a#b',
      'https://editor.example:8443/a',
      'https://EDITOR.example/a',
      'http://editor.example/a',
      'https://claude.ai./oauth/x',
      'https://sites.chatgpt.com/oauth/x',
      `https://editor.example/${'a'.repeat(300)}`,
      'crl_app_nope',
      'https://claude.ai@evil.example/oauth/x',
      'https://claude.ai:8443/oauth/x',
      'http://claude.ai/oauth/x',
      'https://claude.ai/oauth/../public/artifacts/x',
      'https://claude.ai/oauth/%2e%2e/x',
      'https://claude.ai/oauth/x?next=https://evil.example',
      'https://claude.ai/share/x',
      'http://169.254.169.254/latest',
      '',
    ])
      expect((await ask(params({ client_id: id }))).json.error?.code, id).toBe('unknown_client');
    expect(fetched).toEqual([]);
  });

  it('refuses a document that belongs to another app', async () => {
    const r = await ask(
      params({ client_id: 'https://claude.ai/oauth/liar', redirect_uri: 'https://evil.example/' }),
    );
    expect(r.json.error.code).toBe('client_unavailable');
  });

  it('never redirects to an address the app doesn’t list', async () => {
    for (const uri of [
      'https://evil.example/api/mcp/auth_callback',
      `${CLAUDE_BACK}/../x`,
      `${CLAUDE_BACK}?x=1`,
      `${CLAUDE_BACK}#x`,
      'http://localhost:4000/callback',
      'javascript:alert(1)',
      '',
    ]) {
      const q = params({ redirect_uri: uri });
      expect((await ask(q)).json.error?.code, uri).toBe('bad_redirect');
      expect((await decide(q)).status, uri).toBe(400);
      expect((await decide(q, { approve: false })).status, uri).toBe(400);
    }
    const twice = await ask(
      `${params()}&redirect_uri=${encodeURIComponent('https://evil.example')}`,
    );
    expect(twice.status).toBe(400);
  });

  it('lets a program on this computer pick its port, and nothing else', async () => {
    const local = (redirect_uri: string) => ask(params({ client_id: CLAUDE_CODE, redirect_uri }));
    expect((await local('http://localhost:43123/callback')).json.app).toEqual({
      name: 'Claude Code',
      host: 'claude.ai',
      returnHost: 'localhost:43123',
      local: true,
    });
    expect((await local('http://127.0.0.1:1/callback')).status).toBe(200);
    for (const uri of [
      'http://localhost:43123/other',
      'http://localhost:43123/callback?x=1',
      'http://localhost.evil.example/callback',
      'http://user@localhost/callback',
      'https://localhost/callback',
      'http://192.168.1.2/callback',
    ])
      expect((await local(uri)).status, uri).toBe(400);
  });

  it('sends other mistakes back to the app, with state and iss', async () => {
    for (const [over, error] of [
      [{ response_type: 'token' }, 'unsupported_response_type'],
      [{ response_mode: 'fragment' }, 'invalid_request'],
      [{ code_challenge: null }, 'invalid_request'],
      [{ code_challenge_method: 'plain' }, 'invalid_request'],
      [{ code_challenge_method: null }, 'invalid_request'],
      [{ resource: 'https://other.example/mcp' }, 'invalid_target'],
    ] as [Record<string, string | null>, string][]) {
      const r = await ask(params(over));
      const to = new URL(r.json.redirectTo);
      expect(to.origin + to.pathname).toBe(CLAUDE_BACK);
      expect(Object.fromEntries(to.searchParams)).toMatchObject({
        error,
        state: '0012e5',
        iss: ORIGIN,
      });
      // Approving it anyway gives no code.
      expect(new URL((await decide(params(over))).json.redirectTo).searchParams.has('code')).toBe(
        false,
      );
    }
  });

  it('uses the built-in copy when the app’s site turns the server away', async () => {
    const id = 'https://chatgpt.com/oauth/client.json';
    const saved = docs[id]!;
    delete docs[id];
    const c = await oauthClient(ctx, id);
    docs[id] = saved;
    expect(c).toMatchObject({ name: 'ChatGPT', host: 'chatgpt.com' });
    expect(redirectAllowed(c, CHATGPT_BACK)).toBe(true);
    const codex = await oauthClient(ctx, 'https://chatgpt.com/oauth/codex/client.json');
    expect(codex.name).toBe('Codex');
    expect(redirectAllowed(codex, 'http://127.0.0.1:37679/callback')).toBe(true);
    await expect(oauthClient(ctx, 'https://chatgpt.com/oauth/abc/client.json')).rejects.toThrow(
      'Try again',
    );
  });
});

it('lets every page load only what the server or the book itself has', async () => {
  // Loosening this lets a book reach other servers: packages/reader/test/hostile.mjs shows how.
  const policy = {
    'default-src': "'self'",
    'script-src': "'self'",
    'worker-src': "'self' blob:",
    'style-src': "'self' 'unsafe-inline' blob:",
    'img-src': "'self' blob: data:",
    'font-src': "'self' blob: data:",
    'media-src': "'self' blob:",
    'connect-src': "'self' blob:",
    'frame-src': 'blob:',
    'object-src': "'none'",
    'form-action': "'none'",
    'base-uri': "'self'",
  };
  for (const p of ['/', '/reader/', '/connect', '/api/v1/status']) {
    const header = (await app.request(p)).headers.get('content-security-policy') ?? '';
    const parts = Object.fromEntries(
      header.split('; ').map((d) => [d.split(' ')[0]!, d.split(' ').slice(1).join(' ')]),
    );
    // No page may put the approval page in a frame.
    expect(parts, p).toEqual(
      p === '/connect' ? { ...policy, 'frame-ancestors': "'none'" } : policy,
    );
  }
});

describe('approving', () => {
  it('needs a person: no access tokens, OAuth tokens or other sites', async () => {
    const body = { request: pack(params()), approve: true, scope: 'write' };
    const made = await call('POST', '/api/v1/access-tokens', { name: 'Agent', scope: 'write' });
    const url = '/api/v1/oauth/request';
    const as = (authorization: string) => call('POST', url, body, { authorization });
    expect((await call('POST', url, body, {})).status).toBe(401);
    expect((await as(`Bearer ${made.json.token}`)).status).toBe(403);
    expect((await as(`Bearer ${(await connection()).access_token}`)).status).toBe(401);
    const from = (origin: string) =>
      call('POST', url, body, { authorization: `Bearer ${session}`, origin });
    expect((await from('https://other.carrel.test')).status).toBe(403);
    expect((await from('null')).status).toBe(403);
    expect((await from(ORIGIN)).status).toBe(200);
  });

  it('answers no with access_denied', async () => {
    const to = new URL((await decide(params(), { approve: false })).json.redirectTo);
    expect(Object.fromEntries(to.searchParams)).toMatchObject({
      error: 'access_denied',
      state: '0012e5',
      iss: ORIGIN,
    });
    expect(await connections()).toEqual([]);
  });

  it('gives a code, state exactly as sent, and iss', async () => {
    const to = new URL((await decide(params())).json.redirectTo);
    expect(to.origin + to.pathname).toBe(CLAUDE_BACK);
    expect(to.searchParams.get('state')).toBe('0012e5');
    expect(to.searchParams.get('iss')).toBe(ORIGIN);
    expect(to.searchParams.get('code')).toMatch(/^crl_oac_[\w-]{43}$/);
    // Approving isn't connecting yet.
    expect(await connections()).toEqual([]);
  });

  it('can give less than the app asked for, never more', async () => {
    expect((await connection('read')).scope).toBe('read offline_access');
    expect((await connections())[0]).toMatchObject({ name: 'Claude', kind: 'app', scope: 'read' });
    const readOnly = params({ scope: 'read offline_access' });
    expect((await ask(readOnly)).json.scopes).toEqual(['read']);
    expect((await ask(params({ scope: null }))).json.scopes).toEqual(['read', 'write']);
    expect((await decide(readOnly)).status).toBe(400);
    expect((await decide(params(), { approve: true })).status).toBe(400);
  });
});

describe('codes', () => {
  it('make a connection once; a second use ends it', async () => {
    const c = await code();
    const r = await exchange(c);
    expect(r.json).toMatchObject({
      token_type: 'Bearer',
      expires_in: 3600,
      scope: 'read write offline_access',
    });
    expect(r.headers.get('cache-control')).toBe('no-store');
    expect((await ping(r.json.access_token)).status).toBe(200);
    const again = await exchange(c);
    expect([again.status, again.json.error]).toEqual([400, 'invalid_grant']);
    expect((await ping(r.json.access_token)).status).toBe(401);
    expect((await renew(r.json.refresh_token)).json.error).toBe('invalid_grant');
    expect(await connections()).toEqual([]);
  });

  it('ignore a request that’s far too large', async () => {
    const body = new ReadableStream({
      pull: (c) => c.enqueue(new Uint8Array(8 * 1024).fill(97)),
    });
    const r = await app.request('/oauth/token', { method: 'POST', body, duplex: 'half' } as any);
    expect(r.status).toBe(413);
  });

  it('used twice at the same moment make one connection at most', async () => {
    const c = await code();
    const rs = await Promise.all([exchange(c), exchange(c), exchange(c)]);
    expect(rs.filter((r) => r.status === 200)).toHaveLength(1);
    expect(await connections()).toEqual([]);
  });

  it('need the right verifier, app and return address, and allow one try', async () => {
    for (const over of [
      { code_verifier: randomBytes(32).toString('base64url') },
      { code_verifier: challenge },
      { code_verifier: '' },
      { client_id: CHATGPT },
      { redirect_uri: 'https://claude.ai/other' },
      { redirect_uri: '' },
    ] as Record<string, string>[]) {
      const c = await code();
      const r = await exchange(c, over);
      expect([r.status, r.json.error], JSON.stringify(over)).toEqual([400, 'invalid_grant']);
      expect((await exchange(c)).json.error).toBe('invalid_grant');
    }
    expect(await connections()).toEqual([]);
  });

  it('expire', async () => {
    const c = await code();
    await ctx.sql`update oauth_codes set expires_at = now() - interval '1 second'`;
    expect((await exchange(c)).json.error).toBe('invalid_grant');
  });

  it('are only taken as a well-formed form', async () => {
    const c = await code();
    expect((await exchange(c, { resource: 'https://other.example/mcp' })).json.error).toBe(
      'invalid_target',
    );
    expect((await exchange(c, { client_id: '' })).json.error).toBe('invalid_client');
    expect((await exchange(c, { grant_type: 'password' })).json.error).toBe(
      'unsupported_grant_type',
    );
    const twice = await token([
      ['grant_type', 'authorization_code'],
      ['client_id', CLAUDE],
      ['code', c],
      ['code', c],
    ]);
    expect(twice.json.error).toBe('invalid_request');
    expect((await call('POST', '/oauth/token', { code: c }, {})).json.error).toBe(
      'invalid_request',
    );
    // None of those used it up.
    expect((await exchange(c)).status).toBe(200);
  });
});

describe('tokens', () => {
  it('are stored as hashes', async () => {
    const t = await connection();
    const c = await code();
    const rows = JSON.stringify([
      await ctx.sql`select * from oauth_tokens`,
      await ctx.sql`select * from oauth_codes`,
      await ctx.sql`select * from access_tokens`,
    ]);
    for (const secret of [t.access_token, t.refresh_token, c]) expect(rows).not.toContain(secret);
  });

  it('work on /mcp only, and each only for its own job', async () => {
    const t = await connection();
    expect((await ping(t.access_token)).status).toBe(200);
    expect((await ping(t.refresh_token)).status).toBe(401);
    expect((await renew(t.access_token)).json.error).toBe('invalid_grant');
    const rest = await call('GET', '/api/v1/books', undefined, {
      authorization: `Bearer ${t.access_token}`,
    });
    expect(rest.status).toBe(401);
  });

  it('follow the connection’s scope at each request', async () => {
    const t = await connection('write');
    expect((await ping(t.access_token)).text).toContain('add_cards');
    await ctx.sql`update access_tokens set scope = 'read'`;
    expect((await ping(t.access_token)).text).not.toContain('add_cards');
    expect((await renew(t.refresh_token)).json.scope).toBe('read offline_access');
  });

  it('expire after an hour and renew without a new connection', async () => {
    const t = await connection();
    const [before] = await connections();
    await ctx.sql`update oauth_tokens set expires_at = now() where kind = 'access'`;
    expect((await ping(t.access_token)).status).toBe(401);
    const r = await renew(t.refresh_token, { resource: `${ORIGIN}/mcp` });
    expect(r.status).toBe(200);
    expect(r.json.refresh_token).not.toBe(t.refresh_token);
    expect((await ping(r.json.access_token)).status).toBe(200);
    expect((await connections()).map((c) => c.id)).toEqual([before!.id]);
  });

  it('allow a repeated refresh for a moment, then treat it as stolen', async () => {
    const t = await connection();
    const [a, b] = await Promise.all([renew(t.refresh_token), renew(t.refresh_token)]);
    expect([a.status, b.status]).toEqual([200, 200]);
    await later();
    expect((await ping(a.json.access_token)).status).toBe(200);
    expect((await renew(t.refresh_token)).json.error).toBe('invalid_grant');
    for (const r of [a, b]) {
      expect((await ping(r.json.access_token)).status).toBe(401);
      expect((await renew(r.json.refresh_token)).json.error).toBe('invalid_grant');
    }
    expect(await connections()).toEqual([]);
  });

  it('survive an answer that never arrived, however late the app tries again', async () => {
    const t = await connection();
    await ping(t.access_token);
    const lost = (await renew(t.refresh_token)).json;
    await later();
    const alsoLost = (await renew(t.refresh_token)).json;
    await later();
    const r = await renew(t.refresh_token);
    expect(r.status).toBe(200);
    expect((await ping(r.json.access_token)).status).toBe(200);
    expect((await renew(r.json.refresh_token)).status).toBe(200);
    // Somebody had the lost answer after all: one connection can't have two that renew.
    for (const other of [lost, alsoLost]) expect(other.refresh_token).not.toBe(t.refresh_token);
    expect((await renew(lost.refresh_token)).json.error).toBe('invalid_grant');
    expect(await connections()).toEqual([]);
  });

  it('end when somebody uses an old copy, also after clean-ups', async () => {
    const age = (hours: number) => ctx.sql`
      update oauth_tokens set used_at = used_at - make_interval(hours => ${hours}),
        expires_at = expires_at - make_interval(hours => ${hours})`;
    // What the app did last with the newer tokens: used them, or renewed them without that.
    for (const use of [
      (t: { access_token: string }) => ping(t.access_token),
      (t: { refresh_token: string }) => renew(t.refresh_token),
    ]) {
      for (const days of [1, 80]) {
        const t = await connection();
        const next = (await renew(t.refresh_token)).json;
        expect((await use(next)).status).toBe(200);
        for (let i = 0; i < 2; i++) {
          await age(days * 12);
          await pruneOAuth(system(ctx));
        }
        expect(await ctx.sql`select 1 from oauth_tokens where kind = 'access'`).toHaveLength(0);
        expect((await renew(t.refresh_token)).json.error).toBe('invalid_grant');
        expect(await connections()).toEqual([]);
      }
    }
    // An answer nobody used is still a lost one the day after.
    const t = await connection();
    await renew(t.refresh_token);
    await age(24);
    await pruneOAuth(system(ctx));
    const r = await renew(t.refresh_token);
    expect((await ping(r.json.access_token)).status).toBe(200);
    await later();
    expect((await renew(t.refresh_token)).json.error).toBe('invalid_grant');
    expect(await connections()).toEqual([]);
  });

  it('end when somebody uses a stolen one, whoever comes first', async () => {
    const t = await connection();
    const mine = (await renew(t.refresh_token)).json;
    await later();
    // The app hasn't used its answer yet, so this looks like the app itself trying again.
    const thief = (await renew(t.refresh_token)).json;
    expect((await ping(thief.access_token)).status).toBe(200);
    expect((await renew(mine.refresh_token)).json.error).toBe('invalid_grant');
    expect((await ping(thief.access_token)).status).toBe(401);
    expect(await connections()).toEqual([]);
  });

  it('end for good even when disconnected or replayed in the middle of a refresh', async () => {
    for (let i = 0; i < 25; i++) {
      const t = await connection();
      const [c] = await connections();
      const [gone] = await Promise.all([
        call('DELETE', `/api/v1/access-tokens/${c!.id}`),
        renew(t.refresh_token),
      ]);
      expect(gone.status).toBe(200);
      expect(await connections()).toEqual([]);

      const s = await connection();
      const next = (await renew(s.refresh_token)).json;
      await later();
      await ping(next.access_token);
      await Promise.all([renew(s.refresh_token), renew(next.refresh_token)]);
      expect(await connections()).toEqual([]);
    }
  });

  it('only renew for the app they were made for', async () => {
    const t = await connection();
    expect((await renew(t.refresh_token, { client_id: CHATGPT })).json.error).toBe('invalid_grant');
    expect((await renew(t.refresh_token)).status).toBe(200);
  });

  it('stop at once when the owner disconnects the app', async () => {
    const t = await connection();
    const [c] = await connections();
    expect((await call('DELETE', `/api/v1/access-tokens/${c!.id}`)).status).toBe(200);
    expect((await ping(t.access_token)).status).toBe(401);
    expect((await renew(t.refresh_token)).json.error).toBe('invalid_grant');
    expect(await ctx.sql`select 1 from oauth_tokens`).toHaveLength(0);
  });

  it('are cleaned up once expired, with connections that can’t be used', async () => {
    const dead = await connection();
    await ctx.sql`update oauth_tokens set expires_at = now() - interval '1 second'`;
    await ctx.sql`update access_tokens set created_at = now() - interval '91 days'`;
    const live = await connection();
    await ctx.sql`update access_tokens set created_at = now() - interval '91 days'`;
    const made = await call('POST', '/api/v1/access-tokens', { name: 'Laptop', scope: 'read' });
    await ctx.sql`update access_tokens set created_at = now() - interval '91 days'`;
    await pruneOAuth(system(ctx));
    expect((await connections()).map((c) => c.name).toSorted()).toEqual(['Claude', 'Laptop']);
    expect((await renew(dead.refresh_token)).json.error).toBe('invalid_grant');
    expect((await renew(live.refresh_token)).status).toBe(200);
    expect((await ping(made.json.token)).status).toBe(200);
  });

  it('are rate limited per address', async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 62; i++)
      statuses.push(
        (
          await app.request(
            '/oauth/token',
            {
              method: 'POST',
              body: new URLSearchParams({ grant_type: 'refresh_token', client_id: CLAUDE }),
            },
            from('10.9.9.9'),
          )
        ).status,
      );
    expect(statuses[0]).toBe(400);
    expect(statuses.at(-1)).toBe(429);
  });
});

describe('an app Carrel doesn’t know', () => {
  const GOOGLE = ['r', 'a'].flatMap((way) =>
    ['', '-sandbox', '-test'].map(
      (kind) =>
        `https://oauth-redirect${kind}.googleusercontent.com/${way}/user_bound_custom-mcp-1`,
    ),
  );
  /** As the Gemini app registers. */
  const GEMINI = { client_name: 'Google', redirect_uris: GOOGLE };
  /** As Gemini CLI does, at every sign-in. */
  const cli = (port: number) => ({
    client_name: 'Gemini CLI MCP Client',
    redirect_uris: [`http://localhost:${port}/oauth/callback`],
    grant_types: ['authorization_code', 'refresh_token'],
    token_endpoint_auth_method: 'none',
  });
  const register = async (body: unknown, address = `10.1.${ip >> 8}.${ip++ & 255}`) => {
    const res = await app.request(
      '/oauth/register',
      {
        method: 'POST',
        body: JSON.stringify(body),
        headers: { 'content-type': 'application/json' },
      },
      from(address),
    );
    return { status: res.status, json: (await res.json()) as any, headers: res.headers };
  };
  const basic = (id: string, secret: string) => ({
    authorization: `Basic ${Buffer.from(`${encodeURIComponent(id)}:${encodeURIComponent(secret)}`).toString('base64')}`,
  });
  const rows = () => ctx.sql<{ id: string }[]>`select * from oauth_clients order by created_at`;
  const asked = async (over: Record<string, string>) => (await ask(params(over))).json;

  it('connects with a secret, and keeps its refresh token', async () => {
    const r = await register(GEMINI);
    expect(r.status).toBe(201);
    expect(r.headers.get('cache-control')).toBe('no-store');
    expect(r.json).toMatchObject({
      ...GEMINI,
      token_endpoint_auth_method: 'client_secret_basic',
      client_secret_expires_at: 0,
    });
    const { client_id, client_secret } = r.json;
    expect(JSON.stringify(await rows())).not.toContain(client_secret);
    const redirect_uri = GOOGLE[0]!;
    const q = params({ client_id, redirect_uri });
    expect((await ask(q)).json.app).toEqual({
      name: 'Google',
      host: 'oauth-redirect.googleusercontent.com',
      returnHost: 'oauth-redirect.googleusercontent.com',
      local: false,
      unknown: true,
    });
    const form = async () => ({
      grant_type: 'authorization_code',
      code: await code(q),
      redirect_uri,
      code_verifier: verifier,
    });
    const once = await form();
    for (const [over, headers] of [
      [{ client_id }, {}],
      [{ client_id, client_secret: 'wrong' }, {}],
      [{}, basic(client_id, 'wrong')],
      [{}, basic('crl_app_nope', client_secret)],
      [{}, { authorization: 'Basic %%%' }],
    ] as [Record<string, string>, Record<string, string>][]) {
      const no = await token({ ...once, ...over }, headers);
      expect([no.status, no.json.error]).toEqual([401, 'invalid_client']);
      expect(no.headers.get('www-authenticate')).toBe('Basic realm="Carrel"');
    }
    const t = await token(once, basic(client_id, client_secret));
    expect(t.status).toBe(200);
    expect((await token({ ...(await form()), client_id, client_secret })).status).toBe(200);
    expect((await ping(t.json.access_token)).status).toBe(200);
    expect(await connections()).toMatchObject([
      { name: 'Google (oauth-redirect.googleusercontent.com)', kind: 'app' },
      { name: 'Google (oauth-redirect.googleusercontent.com)', kind: 'app' },
    ]);

    const again = { grant_type: 'refresh_token', refresh_token: t.json.refresh_token };
    await ctx.sql`update oauth_tokens set expires_at = now() + interval '1 day'`;
    for (let i = 0; i < 3; i++) {
      const n = await token(again, basic(client_id, client_secret));
      expect(n.json.refresh_token).toBe(t.json.refresh_token);
      expect((await ping(n.json.access_token)).status).toBe(200);
      await later();
    }
    const [kept] = await ctx.sql<{ days: number }[]>`
      select extract(day from expires_at - now())::int as days from oauth_tokens
      where token_hash = ${hashToken(t.json.refresh_token)}`;
    expect(kept!.days).toBe(89);
    // Without its secret, the token is worth nothing.
    expect((await token({ ...again, client_id })).json.error).toBe('invalid_client');
    expect((await token({ ...again, client_id: CLAUDE })).json.error).toBe('invalid_grant');
  });

  it('that registers at every sign-in stays one', async () => {
    const ids = new Set<string>();
    for (const port of [40001, 40002, 40003]) {
      const r = await register(cli(port));
      expect(r.json).toMatchObject(cli(port));
      expect(r.json).not.toHaveProperty('client_secret');
      ids.add(r.json.client_id);
    }
    expect(ids.size).toBe(1);
    expect(await rows()).toHaveLength(1);
    const [client_id] = [...ids] as [string];
    const redirect_uri = 'http://localhost:40003/oauth/callback';
    const q = params({ client_id, redirect_uri });
    expect((await ask(q)).json.app).toEqual({
      name: 'Gemini CLI MCP Client',
      host: 'localhost:40003',
      returnHost: 'localhost:40003',
      local: true,
      unknown: true,
    });
    const t = await exchange(await code(q), { client_id, redirect_uri });
    expect(t.status).toBe(200);
    const n = await renew(t.json.refresh_token, { client_id });
    expect(n.json.refresh_token).not.toBe(t.json.refresh_token);
    // PKCE isn't optional for it either.
    expect((await ask(params({ client_id, redirect_uri, code_challenge: null }))).status).toBe(400);
    // Another app is another one.
    expect((await register({ ...cli(1), client_name: 'Other' })).json.client_id).not.toBe(
      client_id,
    );
    expect((await register(GEMINI)).json.client_id).not.toBe(
      (await register(GEMINI)).json.client_id,
    );
  });

  it('is offered Read only first, until the person has connected it', async () => {
    const over = { client_id: EDITOR, redirect_uri: EDITOR_BACK };
    expect((await asked(over)).scopes).toEqual(['read', 'write']);
    expect((await asked({ ...over, scope: 'read' })).scopes).toEqual(['read']);
    expect((await asked({})).scopes).toEqual(['write', 'read']);
    // Full access can still be picked. Then connecting it again is as with any other app.
    expect((await exchange(await code(params(over)), over)).json.scope).toContain('write');
    expect((await asked(over)).scopes).toEqual(['write', 'read']);
  });

  it('can only register return addresses and ways to sign in that are safe', async () => {
    const redirect = async (redirect_uris: unknown) =>
      (await register({ ...GEMINI, redirect_uris })).json.error;
    for (const uri of [
      'http://editor.example/callback',
      'javascript:alert(1)',
      'editor://callback',
      'https://a:b@editor.example/',
      'https://editor.example/#x',
      'http://localhost.evil.example/',
      'https://editor.example/\u202e',
      5,
    ])
      expect(await redirect([uri]), String(uri)).toBe('invalid_redirect_uri');
    for (const uris of [undefined, [], 'https://editor.example/', Array(21).fill(EDITOR_BACK)])
      expect(await redirect(uris)).toBe('invalid_redirect_uri');
    expect(
      (await register({ ...GEMINI, token_endpoint_auth_method: 'private_key_jwt' })).json.error,
    ).toBe('invalid_client_metadata');
    for (const body of [null, 'x', [], 1]) expect((await register(body)).status).toBe(400);
    expect((await register({ ...GEMINI, software_statement: 'x'.repeat(17_000) })).status).toBe(
      413,
    );
    expect(await rows()).toEqual([]);

    const { client_id } = (await register(GEMINI)).json;
    for (const uri of [`${GOOGLE[0]}/x`, `${GOOGLE[0]}?x=1`, 'http://localhost:1/callback'])
      expect((await asked({ client_id, redirect_uri: uri })).error.code, uri).toBe('bad_redirect');
  });

  it('is rate limited, and gone after a day when nobody approved it', async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 21; i++) statuses.push((await register(cli(i + 1), '10.9.9.8')).status);
    expect(statuses.slice(-2)).toEqual([201, 429]);

    const waiting = (await register(GEMINI)).json.client_id;
    const approved = (await register(GEMINI)).json.client_id;
    const redirect_uri = GOOGLE[0]!;
    await code(params({ client_id: approved, redirect_uri }));
    await ctx.sql`update oauth_clients set created_at = now() - interval '25 hours'`;
    expect((await asked({ client_id: waiting, redirect_uri })).error.code).toBe('unknown_client');
    await pruneOAuth(system(ctx));
    expect((await rows()).map((c) => c.id)).toEqual([approved]);

    // Many at once push out the oldest that wait, and nobody who is connected.
    await ctx.sql`insert into oauth_clients (id, name, redirect_uris, created_at)
      select 'crl_app_' || n, '', '[]', now() - interval '2 hours' + n * interval '1 second'
      from generate_series(1, 250) n`;
    const newest = (await register(GEMINI)).json.client_id;
    const left = (await rows()).map((c) => c.id);
    expect(left).toHaveLength(201);
    expect(left).toEqual(expect.arrayContaining([approved, newest, 'crl_app_250']));

    // One nobody uses any more goes too, but not while it has a connection.
    await ctx.sql`update oauth_clients set approved_at = now() - interval '91 days'`;
    await ctx.sql`insert into access_tokens (user_id, name, token_hash, hint, scope, client_id)
      select id, 'Google', 'x', '', 'read', ${approved} from users limit 1`;
    await pruneOAuth(system(ctx));
    expect((await rows()).map((c) => c.id)).toContain(approved);
    await ctx.sql`delete from access_tokens`;
    await pruneOAuth(system(ctx));
    expect((await rows()).map((c) => c.id)).not.toContain(approved);
  });

  it('can’t pass for one that Carrel knows', async () => {
    const called = async (client_name: unknown) => {
      const { client_id } = (await register({ ...GEMINI, client_name })).json;
      return (await asked({ client_id, redirect_uri: GOOGLE[0]! })).app.name;
    };
    const host = 'oauth-redirect.googleusercontent.com';
    for (const name of [
      'Claude',
      'C l a u d e',
      'cIaude.ai',
      'Ｃｌａｕｄｅ',
      'Сlaude',
      'Chat-GPT by 0penAI',
      'ChatGРT',
      'Codex',
      'Carrel',
      '\u200b',
      7,
      undefined,
    ])
      expect(await called(name), String(name)).toBe(host);
    expect(await called('My\nEditor “2”\u202e')).not.toMatch(/[\n“”\u202e]/);
    expect(await called('x'.repeat(5000))).toHaveLength(60);

    // Not in Connections and recent changes either, whatever it says over MCP.
    const { client_id } = (await register({ ...cli(1), client_name: 'Claude' })).json;
    const redirect_uri = 'http://localhost:1/oauth/callback';
    const t = await exchange(await code(params({ client_id, redirect_uri })), {
      client_id,
      redirect_uri,
    });
    const hello = await call(
      'POST',
      '/mcp',
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-06-18',
          capabilities: {},
          clientInfo: { name: 'claude-ai', version: '1' },
        },
      },
      {
        authorization: `Bearer ${t.json.access_token}`,
        accept: 'application/json, text/event-stream',
      },
    );
    expect(hello.status).toBe(200);
    expect(await connections()).toMatchObject([{ name: 'localhost' }]);
    expect((await connections())[0]).not.toHaveProperty('lastClient');
  });

  it('is never sent anywhere before somebody approves', async () => {
    const { client_id } = (await register(GEMINI)).json;
    const over = { client_id, redirect_uri: GOOGLE[0]! };
    for (const wrong of [
      { response_type: 'token' },
      { code_challenge_method: 'plain' },
      { resource: 'https://other.example/mcp' },
    ] as Record<string, string>[]) {
      const r = await ask(params({ ...over, ...wrong }));
      expect(r.status).toBe(400);
      expect(r.json).not.toHaveProperty('redirectTo');
    }
    const no = await decide(params(over), { approve: false });
    expect(new URL(no.json.redirectTo).searchParams.get('error')).toBe('access_denied');
  });

  it('connects with the document its maker publishes', async () => {
    const over = { client_id: EDITOR, redirect_uri: EDITOR_BACK };
    expect((await asked(over)).app).toEqual({
      name: 'Some Editor',
      host: 'editor.example',
      returnHost: 'editor.example',
      local: false,
      unknown: true,
    });
    const t = await exchange(await code(params(over)), over);
    expect(t.status).toBe(200);
    expect(await connections()).toMatchObject([{ name: 'Some Editor (editor.example)' }]);
    // It's called after where access goes, not where its document is.
    const redirect_uri = 'http://127.0.0.1:4000/callback';
    await exchange(await code(params({ ...over, redirect_uri })), { ...over, redirect_uri });
    expect((await connections()).map((c) => c.name)).toContain('Some Editor (127.0.0.1)');
    expect((await asked({ ...over, redirect_uri: CLAUDE_BACK })).error.code).toBe('bad_redirect');
    expect((await asked({ ...over, client_id: `${EDITOR}x` })).error.code).toBe(
      'client_unavailable',
    );
  });
});

it.each([
  ['its document', { clientMetadataUrl: CLAUDE_CODE }, 'Claude Code'],
  ['registering', {}, 'Terminal (localhost)'],
])('works from start to finish with the MCP SDK’s own client, by %s', async (_, way, called) => {
  const store: { tokens?: any; info?: any; verifier?: string; url?: URL } = {};
  const provider = {
    redirectUrl: 'http://localhost:43123/callback',
    ...way,
    clientMetadata: {
      client_name: 'Terminal',
      redirect_uris: ['http://localhost:43123/callback'],
      grant_types: ['authorization_code', 'refresh_token'],
    },
    state: () => 'a+b/c=',
    clientInformation: () => store.info,
    saveClientInformation: (i: any) => void (store.info = i),
    tokens: () => store.tokens,
    saveTokens: (t: any) => void (store.tokens = t),
    redirectToAuthorization: (u: URL) => void (store.url = u),
    saveCodeVerifier: (v: string) => void (store.verifier = v),
    codeVerifier: () => store.verifier!,
  };
  const fetchFn = (async (url: string | URL, init?: RequestInit) =>
    app.request(String(url), init)) as typeof fetch;
  const serverUrl = new URL(`${ORIGIN}/mcp`);

  expect(await auth(provider, { serverUrl, fetchFn })).toBe('REDIRECT');
  expect(store.url!.searchParams.get('client_id')).toMatch(
    'clientMetadataUrl' in way ? CLAUDE_CODE : /^crl_app_[\w-]{43}$/,
  );
  expect(store.url!.searchParams.get('scope')).toContain('offline_access');
  const start = await app.request(store.url!.href);
  const request = new URL(start.headers.get('location')!, ORIGIN).searchParams.get('request');
  const done = await call('POST', '/api/v1/oauth/request', {
    request,
    approve: true,
    scope: 'write',
  });
  const back = new URL(done.json.redirectTo).searchParams;
  expect(back.get('state')).toBe('a+b/c=');
  expect(
    await auth(provider, {
      serverUrl,
      fetchFn,
      authorizationCode: back.get('code')!,
      iss: back.get('iss')!,
    } as any),
  ).toBe('AUTHORIZED');

  const client = new Client({ name: 'claude-code', version: '1.0.0' });
  await client.connect(
    new StreamableHTTPClientTransport(serverUrl, { authProvider: provider, fetch: fetchFn }),
  );
  expect((await client.listTools()).tools.map((t) => t.name)).toContain('add_cards');
  // An expired access token renews itself.
  const first = store.tokens.access_token;
  await ctx.sql`update oauth_tokens set expires_at = now() where kind = 'access'`;
  expect((await client.listTools()).tools.length).toBeGreaterThan(5);
  expect(store.tokens.access_token).not.toBe(first);
  await client.close();
  expect(await connections()).toMatchObject([{ name: called, kind: 'app' }]);
});

describe('someone who is removed', () => {
  it('has no connections any more, nor any on their way, also once they are back', async () => {
    // Whoever is signed in here becomes a member, of a server that someone else runs.
    const [me] = await ctx.sql<{ id: string }[]>`
      update users set role = 'member' where role = 'owner' returning id`;
    const ahab = forPerson(ctx, (await personById(ctx, await addAccount(ctx, 'Ahab')))!, IN_A_TEST);
    await ctx.sql`update users set role = 'owner' where id = ${ahab.viewer.userId}`;
    const runs = { ...ahab, viewer: { ...ahab.viewer, role: 'owner' as const } };
    const nothing = async () => {
      for (const t of ['access_tokens', 'oauth_codes', 'oauth_tokens'])
        expect(await ctx.sql`select 1 from ${ctx.sql(t)}`, t).toHaveLength(0);
    };

    const t = await connection();
    const waiting = await code();
    expect((await ping(t.access_token)).status).toBe(200);
    // It's who they are that counts, not only that these are deleted.
    const spare = await code();
    await ctx.sql`update users set removed_at = now() where id = ${me!.id}`;
    expect((await ping(t.access_token)).status).toBe(401);
    expect((await exchange(spare)).json.error).toBe('invalid_grant');
    await ctx.sql`update users set removed_at = null where id = ${me!.id}`;
    expect((await ping(t.access_token)).status).toBe(200);

    await removePerson(runs, me!.id);
    await nothing();
    const gone = async () => {
      expect((await ping(t.access_token)).status).toBe(401);
      expect((await renew(t.refresh_token)).json.error).toBe('invalid_grant');
      expect((await exchange(waiting)).json.error).toBe('invalid_grant');
      expect((await decide(params())).status).toBe(401);
    };
    await gone();
    await bringBack(runs, me!.id);
    await gone();

    // While an app is just being connected.
    for (let i = 0; i < 6; i++) {
      session = newToken();
      await ctx.sql`insert into sessions (user_id, token_hash, kind)
        values (${me!.id}, ${hashToken(session)}, 'device')`;
      const c = await code();
      const later = new Promise((r) => setTimeout(r, i * 2));
      await Promise.all([exchange(c), later.then(() => removePerson(runs, me!.id))]);
      await nothing();
      await bringBack(runs, me!.id);
    }
  });
});

it('the migration keeps connections, and taking it back and applying it again works', async () => {
  const OLD = '00000000-0000-4000-8000-000000000001';
  const old = oldServer('oauth-clients');
  try {
    const { sql } = await old.at(26);
    await sql`insert into users (id, name, email, password_hash, role)
      values (${OLD}, 'Ada', 'ada@example.com', 'x', 'owner')`;
    await sql`insert into access_tokens (id, user_id, name, hint, client_id)
      values (${OLD}, ${OLD}, 'Claude', '', ${CLAUDE})`;
    await sql`insert into oauth_tokens (token_hash, connection_id, kind, expires_at, used_at) values
      ('spent', ${OLD}, 'refresh', now(), now()), ('new', ${OLD}, 'refresh', now(), null)`;
    await old.to(27);
    // What was spent before counts as a copy, as it did.
    expect(await sql`select token_hash, replaced from oauth_tokens order by replaced`).toEqual([
      { token_hash: 'new', replaced: false },
      { token_hash: 'spent', replaced: true },
    ]);
    await sql.unsafe(readFileSync(new URL('../drizzle/undo/0027.sql', import.meta.url), 'utf8'));
    await expect(sql`select 1 from oauth_clients`).rejects.toThrow('does not exist');
    await old.to(27);
    expect(await sql`select 1 from oauth_clients`).toEqual([]);
    expect(await sql`select 1 from oauth_tokens`).toHaveLength(2);
  } finally {
    await old.close();
  }
});
