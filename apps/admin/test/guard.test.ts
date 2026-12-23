import { createServer, request, type Server } from 'node:http';
import { connect, type AddressInfo } from 'node:net';
import { chromium, type Browser } from 'playwright-core';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vite-plus/test';
import {
  allowed,
  LOGIN,
  LOGOUT,
  REFUSED,
  shapeOf,
  startGuard,
  type Guard,
} from '../src/live/guard.js';
import { isRefusal } from '../src/live/walk.js';

const ID = '11111111-2222-3333-4444-555555555555';
const PLACE = `/api/v1/progress/${ID}`;

// The full browser, like the reader's tests: CI doesn't install the smaller headless one.
const CHROMIUM = process.env.CHROMIUM || chromium.executablePath();

/** Saves in every way a page has, when its tab closes and when told to. */
const PAGE = `<!doctype html><title>t</title><script>
const save = (how) => {
  fetch('${PLACE}?' + how, { method: 'PUT', keepalive: true, body: '{}' }).catch(() => {});
  navigator.sendBeacon('/api/v1/beacon?' + how, 'x');
};
addEventListener('pagehide', () => save('pagehide'));
</script>`;

interface Seen {
  method: string;
  url: string;
  headers: Record<string, unknown>;
  body: string;
}

let seen: Seen[];
let upstream: Server;
let server: string;
let guard: Guard;

beforeEach(async () => {
  seen = [];
  upstream = createServer((req, res) => {
    let body = '';
    req.on('data', (d: Buffer) => (body += d.toString()));
    req.on('end', () => {
      seen.push({ method: req.method!, url: req.url!, headers: req.headers, body });
      if (req.url === '/sw.js')
        return res
          .writeHead(200, { 'content-type': 'text/javascript' })
          .end(`oninstall = (e) => e.waitUntil(fetch('/api/v1/worker', { method: 'PUT' }))`);
      if (req.url === '/away') return res.writeHead(302, { location: `${server}/here` }).end();
      if (req.url === '/') return res.writeHead(200, { 'content-type': 'text/html' }).end(PAGE);
      if (req.url === LOGIN) {
        res.writeHead(200, {
          'content-type': 'application/json',
          'set-cookie': 'carrel_session=real-token; HttpOnly; Secure',
        });
        const answer = JSON.stringify({ token: 'real-token', user: { name: 'Owner' } });
        setTimeout(() => res.end(answer), body.includes('slow') ? 400 : 0);
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' }).end('{"ok":true}');
    });
  });
  upstream.on('upgrade', (req, socket) => {
    seen.push({ method: 'UPGRADE', url: req.url!, headers: req.headers, body: '' });
    socket.destroy();
  });
  await new Promise<void>((done) => upstream.listen(0, '127.0.0.1', done));
  server = `http://localhost:${(upstream.address() as AddressInfo).port}`;
  guard = await startGuard(server);
});
afterEach(async () => {
  await guard.close();
  upstream.closeAllConnections();
  await new Promise((done) => upstream.close(done));
});

const guardPort = () => Number(new URL(guard.url).port);

/** A request exactly as written: `path` can be a whole address, as browsers send a proxy. */
const send = (method: string, path: string, headers: Record<string, string> = {}, body?: string) =>
  new Promise<number>((done, fail) => {
    const req = request(
      {
        host: '127.0.0.1',
        port: guardPort(),
        method,
        path,
        headers: { host: `localhost:${guardPort()}`, ...headers },
      },
      (res) => {
        res.resume();
        res.on('end', () => done(res.statusCode!));
      },
    );
    req.on('error', fail);
    req.end(body);
  });

describe('what may pass', () => {
  it('is GET, HEAD, and exactly signing in and out', () => {
    expect(allowed('GET', '/api/v1/books')).toBe(true);
    expect(allowed('HEAD', '/')).toBe(true);
    expect(allowed('POST', LOGIN)).toBe(true);
    expect(allowed('POST', LOGOUT)).toBe(true);
    for (const path of [
      `${LOGIN}?x=1`,
      `${LOGIN}/`,
      `/${LOGIN}`,
      `${LOGIN}/../../progress/1`,
      '/api/v1/setup',
      '/mcp',
      PLACE,
    ])
      expect(allowed('POST', path), path).toBe(false);
    for (const method of ['PUT', 'PATCH', 'DELETE', 'OPTIONS', 'get', 'CONNECT', ''])
      expect(allowed(method, LOGIN), method).toBe(false);
  });

  it('names what was refused without ids or queries', () => {
    expect(shapeOf('PUT', `${PLACE}?q=secret`)).toBe('PUT /api/v1/progress/:id');
  });

  it('tells the guard’s refusals from other errors in the console', () => {
    const line = (s: string) =>
      `Failed to load resource: the server responded with a status of ${s}`;
    expect(isRefusal(line('423 (Locked)'))).toBe(true);
    expect(isRefusal(line('500 (Internal Server Error)'))).toBe(false);
    expect(isRefusal('TypeError: status of 423')).toBe(false);
  });
});

describe('the guard', () => {
  it('refuses everything else before it reaches the server', async () => {
    for (const method of ['PUT', 'POST', 'PATCH', 'DELETE', 'OPTIONS'])
      expect(await send(method, PLACE, {}, '{}')).toBe(REFUSED);
    expect(await send('POST', LOGIN, {}, 'not json')).toBe(REFUSED);
    expect(await send('POST', LOGIN, {}, 'x'.repeat(5000))).toBe(REFUSED);
    expect(seen).toEqual([]);
    expect(guard.refused.get('PUT /api/v1/progress/:id')).toBe(1);
    expect(guard.changes).toEqual([]);
  });

  it('passes a GET on without its body or unusual headers', async () => {
    const headers = {
      'x-http-method-override': 'PUT',
      cookie: 'a=b',
      range: 'bytes=0-1',
      'content-length': '6',
    };
    expect(await send('GET', '/api/v1/books?limit=5', headers, 'hidden')).toBe(200);
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ method: 'GET', url: '/api/v1/books?limit=5', body: '' });
    expect(seen[0]!.headers).toMatchObject({ host: new URL(server).host, range: 'bytes=0-1' });
    expect(seen[0]!.headers).not.toHaveProperty('cookie');
    expect(seen[0]!.headers).not.toHaveProperty('x-http-method-override');
  });

  it('refuses other addresses, however they are asked for', async () => {
    expect(await send('GET', `${server}/api/v1/books`)).toBe(REFUSED);
    expect(await send('GET', 'http://example.com/')).toBe(REFUSED);
    expect(await send('GET', '/', { host: 'example.com' })).toBe(REFUSED);
    expect(await send('GET', `${guard.url}/api/v1/books`)).toBe(200);
    expect(seen).toHaveLength(1);
  });

  it('refuses WebSockets and CONNECT', async () => {
    const raw = (text: string) =>
      new Promise<string>((done) => {
        let answer = '';
        const socket = connect(guardPort(), '127.0.0.1', () => socket.write(text));
        socket.on('data', (d) => (answer += d.toString()));
        socket.on('close', () => done(answer));
      });
    const host = new URL(server).host;
    expect(await raw(`CONNECT ${host} HTTP/1.1\r\nHost: ${host}\r\n\r\n`)).toMatch(
      /^HTTP\/1.1 423/,
    );
    expect(
      await raw(
        `GET / HTTP/1.1\r\nHost: localhost:${guardPort()}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n` +
          'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n',
      ),
    ).toMatch(/^HTTP\/1.1 423/);
    expect(seen).toEqual([]);
  });

  it('keeps the session to itself', async () => {
    const res = await fetch(guard.url + LOGIN, {
      method: 'POST',
      body: JSON.stringify({
        email: 'owner@example.com',
        password: 'pw',
        kind: 'device',
        extra: 1,
      }),
    });
    expect(res.headers.get('set-cookie')).toBeNull();
    expect(await res.json()).toEqual({ token: '', user: { name: 'Owner' } });
    expect(JSON.parse(seen[0]!.body)).toEqual({
      email: 'owner@example.com',
      password: 'pw',
      kind: 'web',
      deviceName: 'Carrel live check',
    });
    await fetch(`${guard.url}/api/v1/me`);
    expect(seen[1]!.headers.cookie).toBe('carrel_session=real-token');
    await fetch(guard.url + LOGOUT, { method: 'POST' });
    expect(seen[2]).toMatchObject({ method: 'POST', url: LOGOUT, body: '' });
    expect(guard.changes).toEqual([`POST ${LOGIN}`, `POST ${LOGOUT}`]);
  });

  it('still learns the session when the browser leaves during the sign-in', async () => {
    const gone = new AbortController();
    const login = fetch(guard.url + LOGIN, {
      method: 'POST',
      body: JSON.stringify({ email: 'owner@example.com', password: 'slow' }),
      signal: gone.signal,
    });
    await new Promise((r) => setTimeout(r, 100));
    gone.abort();
    await expect(login).rejects.toThrow();
    expect(guard.signedIn()).toBe(false);
    await guard.quiet(0);
    expect(guard.signedIn()).toBe(true);
  });

  it('refuses signing in and out too with a borrowed session, which stays the owner’s', async () => {
    guard.borrow('saved-token');
    await fetch(`${guard.url}/api/v1/me`);
    expect(seen[0]!.headers.cookie).toBe('carrel_session=saved-token');
    const login = JSON.stringify({ email: 'owner@example.com', password: 'pw' });
    expect(await send('POST', LOGIN, {}, login)).toBe(REFUSED);
    expect(await send('POST', LOGOUT)).toBe(REFUSED);
    expect(await send('PUT', PLACE, {}, '{}')).toBe(REFUSED);
    expect(seen).toHaveLength(1);
    // So the check doesn't end it.
    expect(guard.signedIn()).toBe(false);
    expect(guard.changes).toEqual([]);
  });

  it('keeps redirects within the server behind it', async () => {
    const res = await fetch(`${guard.url}/away`, { redirect: 'manual' });
    expect(res.headers.get('location')).toBe('/here');
  });
});

describe('a browser behind the guard', () => {
  let plain: Browser;
  beforeAll(async () => {
    plain = await chromium.launch({ executablePath: CHROMIUM });
  });
  afterAll(() => plain.close());

  /** Opens the page, saves once, closes the tab, and waits for what still comes. */
  const visit = async (browser: Browser, url: string) => {
    // The context outlives the tab, as a browser window does: closing both at once skips `pagehide`.
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.goto(url);
    await page.evaluate("save('now')");
    await page.close();
    await new Promise((r) => setTimeout(r, 1000));
    await context.close();
  };
  const saves = () => seen.filter((s) => s.method !== 'GET').map((s) => `${s.method} ${s.url}`);

  it('can’t save anything, not even while a tab closes', async () => {
    // Without the guard these saves do arrive, so the test would notice them.
    await visit(plain, server);
    expect(saves()).toContain(`PUT ${PLACE}?now`);
    expect(saves()).toContain(`PUT ${PLACE}?pagehide`);
    expect(saves()).toContain('POST /api/v1/beacon?pagehide');

    seen = [];
    const guarded = await chromium.launch({
      ...guard.browserOptions,
      executablePath: CHROMIUM,
    });
    try {
      await visit(guarded, guard.url);
      expect(seen.some((s) => s.url === '/')).toBe(true);
      expect(saves()).toEqual([]);
      expect(guard.refused.get('PUT /api/v1/progress/:id')).toBe(2);
      expect(guard.refused.get('POST /api/v1/beacon')).toBe(2);

      // Going around it: straight to the server's own address, also with a WebSocket.
      seen = [];
      const page = await guarded.newPage();
      const reached = await page.evaluate(async (to) => {
        const plainFetch = await fetch(to, { method: 'POST', mode: 'no-cors' }).then(
          () => 'answered',
          () => 'failed',
        );
        const socket = await new Promise<string>((done) => {
          const ws = new WebSocket(to.replace('http', 'ws'));
          ws.onopen = () => done('open');
          ws.onerror = () => done('failed');
        });
        return { plainFetch, socket };
      }, server);
      expect(reached.socket).toBe('failed');
      expect(seen).toEqual([]);

      // Ways that Playwright doesn't see or that aren't a script's request: a service worker, a link's
      // ping, a form, and a redirect to the server's own address.
      await page.goto(guard.url);
      await page.evaluate(async (to) => {
        await navigator.serviceWorker.register('/sw.js').catch(() => {});
        const link = document.createElement('a');
        link.href = '#';
        link.ping = `/api/v1/ping ${to}/api/v1/ping`;
        const frame = document.createElement('iframe');
        frame.name = 'frame';
        const form = document.createElement('form');
        Object.assign(form, { method: 'post', action: `${to}/api/v1/form`, target: 'frame' });
        document.body.append(link, frame, form);
        link.click();
        form.submit();
        await fetch('/away');
        await new Promise((r) => setTimeout(r, 500));
      }, server);
      expect(seen.map((s) => s.url)).toEqual(expect.arrayContaining(['/sw.js', '/away', '/here']));
      expect(saves()).toEqual([]);
      expect(guard.refused.get('PUT /api/v1/worker')).toBe(1);
      expect(guard.refused.get('POST /api/v1/ping')).toBe(1);
      expect(guard.refused.get('POST another address')).toBeGreaterThanOrEqual(3);
    } finally {
      await guarded.close();
    }
  }, 30_000);
});
