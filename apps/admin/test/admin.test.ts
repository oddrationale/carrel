import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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

const settings = { newCardsPerDay: 20, theme: 'system' };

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
      latest: false,
    });
    expect(parseArgs(['backup', '--latest', '--out=/tmp/b'])).toMatchObject({
      latest: true,
      out: '/tmp/b',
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

describe('backup', () => {
  const queued = {
    id: 'b1b1b1b1-0000-4000-8000-000000000000',
    kind: 'manual',
    status: 'queued',
    createdAt: '2026-12-20T10:00:00.000Z',
    uploaded: false,
  };
  const done = {
    ...queued,
    status: 'done',
    sizeBytes: 2048,
    finishedAt: '2026-12-20T10:00:05.000Z',
    downloadUrl: `/api/v1/backups/${queued.id}/download`,
  };
  const listOf = (b: object) => ({
    items: [b],
    schedule: '0 3 * * *',
    offsite: false,
    keepDaily: 7,
    keepWeekly: 4,
  });

  it('makes a backup, waits for it and saves the file privately', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'carrel-admin-backup-'));
    let polls = 0;
    const base = fakeServer({ 'POST /backups': queued });
    const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : input);
      if (url.pathname === '/api/v1/backups' && (init?.method ?? 'GET') === 'GET')
        return Response.json(listOf(++polls < 2 ? queued : done));
      if (url.pathname.endsWith('/download')) {
        expect(new Headers(init?.headers).get('authorization')).toBe('Bearer fake-token');
        return new Response('PGDMP-fake', {
          headers: {
            'content-disposition': 'attachment; filename="carrel-2026-12-20-manual.dump"',
          },
        });
      }
      return base.fetch(input, init);
    }) as typeof globalThis.fetch;
    const t = io(fetch, { sleep: async () => {} });
    try {
      expect(await run(['backup', `--out=${dir}`], t.io)).toBe(0);
      const file = join(dir, 'carrel-2026-12-20-manual.dump');
      expect(readFileSync(file, 'utf8')).toBe('PGDMP-fake');
      expect(statSync(file).mode & 0o777).toBe(0o600);
      expect(t.out.join('\n')).toContain(`Saved to ${file} (2.0 KB)`);
      expect(polls).toBe(2);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('reports a failed backup', async () => {
    const server = fakeServer({
      'POST /backups': queued,
      'GET /backups': listOf({ ...queued, status: 'failed', error: 'pg_dump failed' }),
    });
    const t = io(server.fetch, { sleep: async () => {} });
    expect(await run(['backup'], t.io)).toBe(1);
    expect(t.err[0]).toBe('The backup failed: pg_dump failed');
  });

  it('shows where the book files are', async () => {
    const server = fakeServer({
      'GET /storage': {
        kind: 'bucket',
        disk: { files: 1, bytes: 1.5e9, freeBytes: 70e9, totalBytes: 100e9 },
        bucket: { files: 120, bytes: 57.4e9 },
      },
    });
    const t = io(server.fetch);
    expect(await run(['storage'], t.io)).toBe(0);
    expect(t.out[0]).toBe(
      'In the bucket: 120 files, 57.4 GB\nOn disk: 1 file, 1.5 GB (waiting to move to the bucket)\nFree on disk: 70.0 GB of 100.0 GB',
    );
  });

  it('lists backups and the trash', async () => {
    const server = fakeServer({
      'GET /backups': listOf(done),
      'GET /trash': {
        days: 30,
        items: [
          {
            id: 'c2c2c2c2-0000-4000-8000-000000000000',
            title: 'Moby-Dick',
            sortTitle: 'Moby-Dick',
            authors: [{ id: 'a', name: 'Herman Melville' }],
            coverColor: '#333',
            hasEbook: true,
            hasAudiobook: false,
            addedAt: '2026-12-01T00:00:00.000Z',
            needsLook: false,
            trashedAt: '2026-12-19T08:00:00.000Z',
            deleteAfter: '2027-01-18T08:00:00.000Z',
          },
        ],
      },
    });
    const t = io(server.fetch);
    expect(await run(['backups'], t.io)).toBe(0);
    expect(t.out[0]).toContain('Off-server copies: off');
    expect(t.out[0]).toContain('b1b1b1b1  2026-12-20 10:00 UTC  manual  done  2.0 KB');
    expect(await run(['trash'], t.io)).toBe(0);
    expect(t.out[1]).toContain(
      'c2c2c2c2  Moby-Dick · Herman Melville  (trashed 2026-12-19 08:00 UTC',
    );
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
    expect(t.out[0]).toContain('New cards a day:  20');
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
      kind: 'import',
      status: 'done',
      label: 'Adding files',
      createdAt: '2026-12-20T20:17:00.000Z',
      finishedAt: '2026-12-21T03:00:00.000Z',
    };
    const server = fakeServer({ 'GET /jobs': { items: [job] } });
    const t = io(server.fetch);
    expect(await run(['job', 'd827'], t.io)).toBe(0);
    expect(t.out[0]).toContain('d827e7ea  import  done');
  });

  it('lists access tokens and what agents changed', async () => {
    const server = fakeServer({
      'GET /access-tokens': {
        items: [
          {
            id: 'a1a1a1a1-0000-4000-8000-000000000000',
            name: 'Laptop',
            scope: 'write',
            hint: 'wxyz',
            createdAt: '2026-12-21T10:00:00.000Z',
            lastUsedAt: '2026-12-21T12:30:00.000Z',
            lastClient: 'Claude Code',
          },
        ],
      },
      'GET /access-tokens/activity': {
        items: [
          {
            id: 1,
            tokenName: 'Laptop',
            client: 'Claude Code',
            tool: 'add_cards',
            summary: 'Added 5 cards',
            bookTitle: 'Alice',
            createdAt: '2026-12-21T12:31:00.000Z',
          },
        ],
      },
    });
    const t = io(server.fetch);
    expect(await run(['tokens'], t.io)).toBe(0);
    expect(t.out[0]).toContain(
      'a1a1a1a1  Laptop  read and write, last used 2026-12-21 12:30 by Claude Code',
    );
    expect(t.out[0]).toContain('2026-12-21 12:31  Claude Code: Added 5 cards (Alice)');
  });

  it('checks a server from before access tokens', async () => {
    const server = fakeServer({
      'GET /status': { serverName: 'Carrel', version: '0.1.0', setupNeeded: false },
      'GET /settings': settings,
      'GET /jobs?active=1': { items: [] },
    });
    const t = io(server.fetch);
    expect(await run(['check'], t.io)).toBe(0);
    expect(t.out[0]).toContain('No access tokens.');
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

  it('can call the recovery webhook even with no session and no login', async () => {
    const server = fakeServer({ 'POST /deploy': { message: 'queued' } });
    const t = io(server.fetch, {
      config: () => ({
        ...config(),
        password: undefined,
        deployWebhook: 'https://host.example/deploy',
      }),
      git: () => null,
    });
    expect(await run(['deploy', '--force', '--no-wait'], t.io)).toBe(0);
    expect(server.calls.some((c) => c.path === '/auth/login')).toBe(false);
    expect(server.calls.at(-1)?.path).toBe('/deploy');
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
    expect(await run(['settings'], t.io)).toBe(1);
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
    expect(t.err[0]).toContain('Missing CARREL_URL, CARREL_EMAIL.');
  });
});

describe('without a password', () => {
  const noPassword = () => ({
    url: 'https://carrel.example.com',
    email: 'owner@example.com',
    configDir: '/cfg',
  });
  const signedIn = {
    token: 'fake-token',
    user: { id: 'u', name: 'Owner', email: 'o@example.com' },
  };

  it('says how to sign in, also when the server doesn’t take the one there is', async () => {
    const none = io(fakeServer({}).fetch, { config: noPassword });
    expect(await run(['settings'], none.io)).toBe(1);
    expect(none.err[0]).toContain('mise run admin -- sign-in');
    const off = io((async () =>
      Response.json(
        { error: { code: 'passwords_off', message: 'Off' } },
        { status: 403 },
      )) as typeof fetch);
    expect(await run(['settings'], off.io)).toBe(1);
    expect(off.err[0]).toMatch(/turned off.*mise run admin -- sign-in/);
  });

  it('signs in with the code from an email, once, and goes on with that session', async () => {
    const server = fakeServer({
      'GET /settings': settings,
      'POST /auth/login/email': { request: 'the-request' },
      'POST /auth/login/email/code': signedIn,
    });
    const t = io(server.fetch, { config: noPassword, ask: async () => '123 456' });
    expect(await run(['sign-in'], t.io)).toBe(0);
    expect(await run(['settings'], t.io)).toBe(0);
    expect(server.calls.map((c) => c.path)).toEqual([
      '/auth/login/email',
      '/auth/login/email/code',
      '/settings',
    ]);
    expect(server.calls[0]!.body).toEqual({ email: 'owner@example.com' });
    expect(server.calls[1]!.body).toEqual({
      request: 'the-request',
      code: '123 456',
      deviceName: 'Carrel admin CLI',
      kind: 'device',
    });
    expect(server.calls[2]!.auth).toBe('Bearer fake-token');
    expect(t.out.join()).not.toContain('fake-token');
  });

  it('signs in with a one-time code from the server, instead of an ended session', async () => {
    const server = fakeServer({ 'POST /auth/code': signedIn });
    const t = io(server.fetch, { config: noPassword }, memorySessionStore('old-token'));
    expect(await run(['sign-in', 'ABCD-EFGH-JKMN'], t.io)).toBe(0);
    expect(server.calls).toHaveLength(1);
    expect(server.calls[0]).toMatchObject({ auth: null, body: { code: 'ABCD-EFGH-JKMN' } });
    expect(t.store.token).toBe('fake-token');
  });
});
