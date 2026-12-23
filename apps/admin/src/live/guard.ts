/**
 * The guard: a small proxy on this computer that a browser goes through to look at a live server
 * without changing it. It stands outside the page, so it doesn't matter how a page sends something:
 * a request made while its tab closes, a beacon or a worker's all come through here or go nowhere.
 *
 * - GET and HEAD go to the server, without a body.
 * - So do the exact requests to sign in and to sign out.
 * - Everything else is refused with 423, WebSockets and other addresses (CONNECT) included.
 *
 * The browser is started with the guard as its proxy for every address, this computer's too (see
 * `browserOptions`), so there is no way around it. The guard also keeps the session to itself: it adds
 * the cookie on the way to the server, and the browser never gets a cookie or a token it could use.
 *
 * What a check still changes on the server: its own session, which signing in makes and signing out
 * removes. On a server without passwords it borrows the admin CLI's session instead (`borrow`), and then signing
 * in and out are refused too. And GET /books/:id gives a book an empty deck if it has none, but adding a book already does.
 */
import {
  Agent as HttpAgent,
  createServer,
  request as httpRequest,
  type IncomingHttpHeaders,
  type IncomingMessage,
  type ServerResponse,
} from 'node:http';
import { Agent as HttpsAgent, request as httpsRequest } from 'node:https';
import type { AddressInfo, Socket } from 'node:net';

/** Distinctive, so that what the guard refused can be told from what the server did. */
export const REFUSED = 423;
export const LOGIN = '/api/v1/auth/login';
export const LOGOUT = '/api/v1/auth/logout';
export const DEVICE_NAME = 'Carrel live check';
const SESSION_COOKIE = 'carrel_session';
const MAX_BODY = 4096;

/** The only request headers that are passed on. */
const PASSED = [
  'accept',
  'accept-encoding',
  'accept-language',
  'carrel-api-level',
  'if-modified-since',
  'if-none-match',
  'if-range',
  'range',
  'user-agent',
];
const NOT_RETURNED = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'set-cookie',
  'strict-transport-security',
  'trailer',
  'transfer-encoding',
  'upgrade',
]);

/** What may pass. `path` is exactly what was asked for, with its query. */
export function allowed(method: string, path: string): boolean {
  if (!path.startsWith('/')) return false;
  if (method === 'GET' || method === 'HEAD') return true;
  return method === 'POST' && (path === LOGIN || path === LOGOUT);
}

/** "PUT /api/v1/progress/:id": says what was asked without saying which book. */
export function shapeOf(method: string, path: string): string {
  const plain = path
    .split('?')[0]!
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, ':id');
  return `${method} ${plain}`;
}

export interface Guard {
  /** Where the browser finds the server. */
  url: string;
  /** Playwright launch options that leave the browser no other way out. */
  browserOptions: { proxy: { server: string; bypass: string }; args: string[] };
  /** What was refused, and how often. */
  refused: Map<string, number>;
  /** Everything passed on that wasn't GET or HEAD. */
  changes: string[];
  /** Use this session, which isn't the check's own: from now on only GET and HEAD pass. */
  borrow(token: string): void;
  /** Whether a sign-in went through, so that there is a session to end. */
  signedIn(): boolean;
  /** Waits until nothing has come in for `ms` and no sign-in is under way. */
  quiet(ms?: number): Promise<void>;
  close(): Promise<void>;
}

export async function startGuard(target: string): Promise<Guard> {
  const { protocol, hostname, port: targetPort, host, origin } = new URL(target);
  const secure = protocol === 'https:';
  const agent = new (secure ? HttpsAgent : HttpAgent)({ keepAlive: true, maxSockets: 32 });
  const refused = new Map<string, number>();
  const changes: string[] = [];
  let session: string | null = null;
  let borrowed = false;
  let own: string[] = [];
  let lastSeen = Date.now();
  let signingIn = 0;

  const count = (what: string) => {
    lastSeen = Date.now();
    refused.set(what, (refused.get(what) ?? 0) + 1);
  };
  const refuse = (res: ServerResponse, what: string) => {
    count(what);
    const body = JSON.stringify({
      error: { code: 'refused_by_check', message: 'The live check doesn’t change anything.' },
    });
    // The body of the request isn't read, so the connection can't be used again.
    res.writeHead(REFUSED, { 'content-type': 'application/json', connection: 'close' }).end(body);
  };

  /** The path asked for, or null when it is for another address. */
  const pathOf = (req: IncomingMessage): string | null => {
    const raw = req.url ?? '';
    if (raw.startsWith('/')) return own.includes(req.headers.host ?? '') ? raw : null;
    const m = /^http:\/\/([^/?#]+)(\/.*)?$/i.exec(raw);
    return m && own.includes(m[1]!.toLowerCase()) ? (m[2] ?? '/') : null;
  };

  const forward = (
    req: IncomingMessage,
    res: ServerResponse,
    path: string,
    body?: { type: string; data: Buffer },
  ) => {
    const headers: Record<string, string> = { host };
    for (const name of PASSED) {
      const value = req.headers[name];
      if (typeof value === 'string') headers[name] = value;
    }
    if (session) headers.cookie = `${SESSION_COOKIE}=${session}`;
    if (req.method === 'POST') {
      headers.origin = origin;
      headers['content-length'] = String(body?.data.length ?? 0);
      if (body) headers['content-type'] = body.type;
      changes.push(`POST ${path}`);
    }
    // The answer to a sign-in has the token in it, so it is read here first.
    if (path === LOGIN) headers['accept-encoding'] = 'identity';
    const up = (secure ? httpsRequest : httpRequest)(
      {
        agent,
        hostname,
        port: targetPort || undefined,
        method: req.method,
        path,
        headers,
        // Event streams have something to say every 25 seconds.
        timeout: 60_000,
      },
      (answer) => {
        const back = returned(answer.headers, origin);
        if (path !== LOGIN) {
          res.writeHead(answer.statusCode ?? 502, back);
          answer.pipe(res);
          answer.on('error', () => res.destroy());
          return;
        }
        void readAll(answer, 1024 * 1024).then(
          (data) => {
            const { text, token } = withoutToken(data.toString('utf8'));
            if (token) session = token;
            delete back['content-length'];
            res.writeHead(answer.statusCode ?? 502, back).end(text);
          },
          () => res.destroy(),
        );
      },
    );
    if (path === LOGIN) {
      signingIn++;
      up.on('close', () => signingIn--);
    }
    up.on('error', () => {
      if (res.headersSent) res.destroy();
      else
        res
          .writeHead(502, { 'content-type': 'application/json' })
          .end('{"error":{"code":"unreachable","message":"The server didn’t answer."}}');
    });
    // A closed tab ends its event stream and downloads on the server too. Not a sign-in: the session it
    // makes has to be known here to be ended.
    if (path !== LOGIN) res.on('close', () => up.destroy());
    up.on('timeout', () => up.destroy(new Error('timeout')));
    up.end(body?.data);
  };

  const server = createServer((req, res) => {
    lastSeen = Date.now();
    const method = req.method ?? '';
    const path = pathOf(req);
    if (path === null) return refuse(res, `${method} another address`);
    if (!allowed(method, path) || (borrowed && method === 'POST'))
      return refuse(res, shapeOf(method, path));
    if (method !== 'POST' || path === LOGOUT) return forward(req, res, path);
    void readAll(req, MAX_BODY).then(
      (data) => {
        const login = loginBody(data);
        if (!login) return refuse(res, `${shapeOf(method, path)} (not a sign-in)`);
        forward(req, res, path, { type: 'application/json', data: login });
      },
      () => refuse(res, `${shapeOf(method, path)} (too large)`),
    );
  });
  const drop = (what: string) => (_req: IncomingMessage, socket: Socket) => {
    count(what);
    socket.on('error', () => {});
    socket.end(`HTTP/1.1 ${REFUSED} Locked\r\nconnection: close\r\ncontent-length: 0\r\n\r\n`);
  };
  // https:// addresses and WebSockets, which a browser asks its proxy for with CONNECT.
  server.on('connect', drop('CONNECT (another address or a WebSocket)'));
  server.on('upgrade', drop('WebSocket'));
  server.on('clientError', (_e, socket) => socket.destroy());

  await new Promise<void>((done, fail) => {
    server.once('error', fail).listen(0, '127.0.0.1', done);
  });
  const { port } = server.address() as AddressInfo;
  own = [`localhost:${port}`, `127.0.0.1:${port}`];

  return {
    // localhost, because browsers trust it like https:// (some features need that).
    url: `http://localhost:${port}`,
    browserOptions: {
      // Without `<-loopback>` a browser goes straight to addresses on this computer.
      proxy: { server: `http://127.0.0.1:${port}`, bypass: '<-loopback>' },
      args: ['--force-webrtc-ip-handling-policy=disable_non_proxied_udp', '--disable-quic'],
    },
    refused,
    changes,
    borrow(token) {
      session = token;
      borrowed = true;
    },
    signedIn: () => session !== null && !borrowed,
    async quiet(ms = 500) {
      while (signingIn > 0 || Date.now() - lastSeen < ms)
        await new Promise((r) => setTimeout(r, 50));
    },
    close: () =>
      new Promise((done) => {
        server.close(() => done());
        server.closeAllConnections();
        agent.destroy();
      }),
  };
}

function returned(headers: IncomingHttpHeaders, origin: string) {
  const back: Record<string, string | string[]> = {};
  for (const [name, value] of Object.entries(headers))
    if (value !== undefined && !NOT_RETURNED.has(name)) back[name] = value;
  // A redirect within the server stays behind the guard.
  if (typeof back.location === 'string' && back.location.startsWith(`${origin}/`))
    back.location = back.location.slice(origin.length);
  return back;
}

async function readAll(from: IncomingMessage, max: number): Promise<Buffer> {
  const parts: Buffer[] = [];
  let size = 0;
  for await (const part of from as AsyncIterable<Buffer>) {
    size += part.length;
    if (size > max) throw new Error('too large');
    parts.push(part);
  }
  return Buffer.concat(parts);
}

/** A sign-in with nothing else in it, under a name the owner recognises in their list of devices. */
function loginBody(data: Buffer): Buffer | null {
  try {
    const { email, password } = JSON.parse(data.toString('utf8')) as Record<string, unknown>;
    if (typeof email !== 'string' || typeof password !== 'string') return null;
    return Buffer.from(JSON.stringify({ email, password, kind: 'web', deviceName: DEVICE_NAME }));
  } catch {
    return null;
  }
}

function withoutToken(text: string): { text: string; token: string | null } {
  try {
    const body = JSON.parse(text) as Record<string, unknown>;
    if (typeof body.token !== 'string') return { text, token: null };
    return { text: JSON.stringify({ ...body, token: '' }), token: body.token };
  } catch {
    return { text, token: null };
  }
}
