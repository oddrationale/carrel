import { describe, expect, it } from 'vite-plus/test';
import { byPrefix, parseArgs, run, type Io } from '../src/admin.js';
import { memorySessionStore } from '../src/session.js';

const config = () => ({
  url: 'https://carrel.example.com',
  email: 'owner@example.com',
  password: 'fake-password',
  configDir: '/cfg',
});

/** A fake server: records each request and answers from `routes` ("GET /settings" → body). */
function fakeServer(routes: Record<string, unknown>, validTokens = new Set(['fake-token'])) {
  const calls: { method: string; path: string; auth: string | null; body: unknown }[] = [];
  const fakeFetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    const method = init?.method ?? 'GET';
    const path = url.pathname.replace('/api/v1', '') + url.search;
    const headers = new Headers(init?.headers);
    calls.push({
      method,
      path,
      auth: headers.get('authorization'),
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
    });
    if (method === 'POST' && path === '/auth/login') {
      return Response.json({
        token: 'fake-token',
        user: { id: 'u', name: 'Owner', email: 'o@example.com' },
      });
    }
    if (
      headers.get('authorization') !== null &&
      !validTokens.has(headers.get('authorization')!.slice(7))
    ) {
      return Response.json(
        { error: { code: 'unauthorized', message: 'Sign in again' } },
        { status: 401 },
      );
    }
    if (method === 'POST' && path === '/auth/logout') return Response.json({ ok: true });
    const key = `${method} ${path}`;
    if (!(key in routes)) {
      return Response.json({ error: { code: 'not_found', message: 'Not found' } }, { status: 404 });
    }
    return Response.json(routes[key]);
  }) as typeof globalThis.fetch;
  return { fetch: fakeFetch, calls };
}

function io(fetch: typeof globalThis.fetch, extra: Partial<Io> = {}, store = memorySessionStore()) {
  const out: string[] = [];
  const err: string[] = [];
  return {
    out,
    err,
    store,
    io: {
      env: {},
      out: (t: string) => out.push(t),
      err: (t: string) => err.push(t),
      fetch,
      config,
      session: () => store,
      ...extra,
    } satisfies Io,
  };
}

const settings = {
  librarianName: 'Carrel',
  aiEnabled: true,
  newCardsPerDay: 20,
  theme: 'system',
  monthlyLimitUsd: 1000,
  openrouterKeySet: true,
  openrouterKeyHint: 'sk-or-…a1b2',
};

describe('parseArgs', () => {
  it('splits the command, positionals and flags', () => {
    expect(parseArgs(['books', 'thousand', 'worlds', '--json'])).toEqual({
      command: 'books',
      positionals: ['thousand', 'worlds'],
      json: true,
      all: false,
      force: false,
      wait: true,
      help: false,
    });
    expect(parseArgs(['deploy', '--force', '--no-wait'])).toMatchObject({
      force: true,
      wait: false,
    });
    expect(() => parseArgs(['jobs', '--bogus'])).toThrow('Unknown option --bogus');
  });
});

describe('byPrefix', () => {
  const items = [{ id: 'abc123' }, { id: 'abd456' }];
  it('needs exactly one match', () => {
    expect(byPrefix(items, 'ABC', 'job').id).toBe('abc123');
    expect(() => byPrefix(items, 'ab', 'job')).toThrow('matches 2 jobs');
    expect(() => byPrefix(items, 'zz', 'job')).toThrow('No job "zz"');
  });
});

describe('run', () => {
  it('signs in once as a device and reuses the saved session', async () => {
    const server = fakeServer({ 'GET /settings': settings });
    const t = io(server.fetch);
    expect(await run(['settings'], t.io)).toBe(0);
    expect(await run(['settings'], t.io)).toBe(0);
    expect(server.calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      'POST /auth/login',
      'GET /settings',
      'GET /settings',
    ]);
    expect(t.store.token).toBe('fake-token');
    expect(server.calls[0]!.body).toMatchObject({
      email: 'owner@example.com',
      password: 'fake-password',
      kind: 'device',
    });
    expect(server.calls[1]!.auth).toBe('Bearer fake-token');
    expect(t.out[0]).toContain('AI features:     on');
    expect(t.out[0]).toContain('sk-or-…a1b2');
  });

  it('prints raw JSON with --json', async () => {
    const server = fakeServer({ 'GET /jobs?active=1': { items: [] } });
    const t = io(server.fetch);
    expect(await run(['jobs', '--json'], t.io)).toBe(0);
    expect(JSON.parse(t.out[0]!)).toEqual([]);
  });

  it('finds a job by id prefix among recent jobs', async () => {
    const job = {
      id: 'd827e7ea-0000-4000-8000-000000000001',
      kind: 'narration',
      status: 'done',
      label: 'Narrating',
      createdAt: '2026-12-20T20:17:00.000Z',
      finishedAt: '2026-12-21T03:00:00.000Z',
    };
    const server = fakeServer({ 'GET /jobs': { items: [job] } });
    const t = io(server.fetch);
    expect(await run(['job', 'd827'], t.io)).toBe(0);
    expect(t.out[0]).toContain('d827e7ea  narration  done');
  });

  it('uploads a key without printing it, then tests it', async () => {
    const server = fakeServer({
      'PUT /ai/key': { ok: true },
      'POST /ai/key/test': { ok: true, label: 'carrel' },
      'GET /settings': settings,
    });
    const read: string[] = [];
    const t = io(server.fetch, {
      readFile: (p) => (read.push(p), ' sk-or-fake-key-for-tests-only \n'),
    });
    expect(await run(['save-key'], t.io)).toBe(0);
    expect(read).toEqual(['/cfg/openrouter.key']);
    expect(server.calls.find((c) => c.path === '/ai/key')!.body).toEqual({
      key: 'sk-or-fake-key-for-tests-only',
    });
    expect(t.out.join('\n')).not.toContain('sk-or-fake');
    expect(t.out[0]).toContain('Key saved and working (carrel).');
  });

  it('signs in again when the saved session has ended', async () => {
    const server = fakeServer({ 'GET /settings': settings });
    const t = io(server.fetch, {}, memorySessionStore('old-token'));
    expect(await run(['settings'], t.io)).toBe(0);
    expect(server.calls.map((c) => `${c.method} ${c.path} ${c.auth}`)).toEqual([
      'GET /settings Bearer old-token',
      'POST /auth/login null',
      'GET /settings Bearer fake-token',
    ]);
    expect(t.store.token).toBe('fake-token');
  });

  it('logout ends the session and forgets the token', async () => {
    const server = fakeServer({});
    const t = io(server.fetch, {}, memorySessionStore('fake-token'));
    expect(await run(['logout'], t.io)).toBe(0);
    expect(server.calls.map((c) => `${c.method} ${c.path}`)).toEqual(['POST /auth/logout']);
    expect(t.store.token).toBeNull();
    expect(t.out[0]).toBe('Signed out.');
  });

  it('deploy says where the webhook goes when it is missing, without calling anything', async () => {
    const server = fakeServer({});
    const t = io(server.fetch);
    expect(await run(['deploy'], t.io)).toBe(2);
    expect(t.err.join('\n')).toMatch(/CARREL_DEPLOY_WEBHOOK.*\/cfg\/dokploy\.env/);
    expect(server.calls).toHaveLength(0);
  });

  it('reports API errors with the status', async () => {
    const server = fakeServer({});
    const t = io(server.fetch);
    expect(await run(['spending'], t.io)).toBe(1);
    expect(t.err[0]).toBe('https://carrel.example.com answered 404 (not_found): Not found');
  });

  it('explains usage mistakes without signing in', async () => {
    const server = fakeServer({});
    const t = io(server.fetch);
    expect(await run(['frobnicate'], t.io)).toBe(2);
    expect(await run(['toString'], t.io)).toBe(2);
    expect(t.err[0]).toContain('Unknown command "frobnicate"');
    expect(await run([], t.io)).toBe(2);
    expect(await run(['--help'], t.io)).toBe(0);
    expect(server.calls).toEqual([]);
  });

  it('reports missing login settings', async () => {
    const server = fakeServer({});
    const t = io(server.fetch, {
      config: undefined,
      env: { CARREL_CONFIG_DIR: '/nonexistent-carrel-config' },
    });
    expect(await run(['settings'], t.io)).toBe(2);
    expect(t.err[0]).toContain('Missing CARREL_URL, CARREL_EMAIL, CARREL_PASSWORD');
  });
});
