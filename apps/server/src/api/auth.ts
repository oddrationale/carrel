import { createRoute } from '@hono/zod-openapi';
import type { Context, MiddlewareHandler } from 'hono';
import { getCookie, setCookie, deleteCookie } from 'hono/cookie';
import {
  API_LEVEL,
  MIN_APP_API_LEVEL,
  AuthResponse,
  LoginRequest,
  MeResponse,
  OkResponse,
  SetupRequest,
  StatusResponse,
} from '@carrel/shared';
import type { Ctx } from '../services/context.js';
import { hashPassword, hashToken, newToken, RateLimiter, verifyPassword } from '../lib/auth.js';
import { addressKey, clientAddress } from '../lib/client-address.js';
import { knownBrowser, newBrowserKey } from '../lib/known-browser.js';
import { fromOwnPages } from '../lib/origin.js';
import { forbidden, HttpError, unauthorized } from '../lib/http.js';
import { STARTED_AT, VERSION } from '../config.js';
import { bodyOf, errors, json, newRouter, type AppEnv, type AuthUser } from './common.js';
import {
  checkAccessToken,
  checkLink,
  TOKEN_PREFIX,
  tokenMay,
  type LinkPurpose,
} from '../services/tokens.js';
import { addSource, requestScan } from '../services/sources.js';
import { log } from '../lib/log.js';
import { existsSync } from 'node:fs';

export const COOKIE_NAME = 'carrel_session';
const BROWSER_COOKIE = 'carrel_browser';
const LOGIN_PATH = '/api/v1/auth/login';
const PUBLIC_PATHS = new Set(['/api/v1/status', '/api/v1/setup', LOGIN_PATH]);

/** GET paths where ?t=<token> is accepted (media and SSE, which can't send headers). */
function allowsQueryToken(method: string, path: string): boolean {
  if (method !== 'GET' && method !== 'HEAD') return false;
  return (
    path.startsWith('/api/v1/files/') ||
    /^\/api\/v1\/books\/[^/]+\/cover$/.test(path) ||
    path.startsWith('/api/v1/editions/') ||
    path === '/api/v1/events'
  );
}

/** What a `?k=` file link can do: open one file or one item's content or an edition's work file, or upload files. */
function linkTarget(
  method: string,
  path: string,
): { purpose: LinkPurpose; resource: string } | null {
  if (method === 'GET' || method === 'HEAD') {
    const file = /^\/api\/v1\/files\/([^/]+)$/.exec(path);
    if (file) return { purpose: 'file', resource: file[1]! };
    const item = /^\/api\/v1\/derived\/([^/]+)\/content$/.exec(path);
    if (item) return { purpose: 'content', resource: item[1]! };
    const work = /^\/api\/v1\/editions\/([^/]+)\/work-file$/.exec(path);
    if (work) return { purpose: 'work', resource: work[1]! };
  }
  if (method === 'POST' && path === '/api/v1/uploads') return { purpose: 'upload', resource: '*' };
  return null;
}

/** What the limits on tries count by. */
export const callerKey = (ctx: Ctx, c: Context) =>
  addressKey(clientAddress(c, ctx.config.trustedProxies));

export function authMiddleware(ctx: Ctx): MiddlewareHandler<AppEnv> {
  const touched = new Map<string, number>();
  const badTokens = new RateLimiter(30, 60_000);
  return async (c, next) => {
    const path = c.req.path;
    if (PUBLIC_PATHS.has(path)) return next();
    let token: string | undefined;

    // A signed file link stands on its own.
    const linkKey = c.req.query('k');
    if (linkKey) {
      const target = linkTarget(c.req.method, path);
      const who = target && (await checkLink(ctx, linkKey, target.purpose, target.resource));
      if (!who)
        throw new HttpError(
          401,
          'bad_link',
          'This link has expired or isn’t valid. Get a new one.',
        );
      c.set('user', who.user);
      c.set('accessToken', who);
      return next();
    }

    const authz = c.req.header('authorization');
    if (authz?.toLowerCase().startsWith('bearer ')) token = authz.slice(7).trim();
    const fromHeader = !!token;
    if (!token) {
      token = getCookie(c, COOKIE_NAME);
      const changes = !['GET', 'HEAD', 'OPTIONS'].includes(c.req.method);
      if (token && changes && !fromOwnPages(c.req.raw.headers, ctx.config))
        throw new HttpError(
          403,
          'other_site',
          'This came from another website, so Carrel didn’t do it.',
        );
    }
    if (!token && allowsQueryToken(c.req.method, path)) token = c.req.query('t') ?? undefined;
    if (!token) throw unauthorized();
    if (token.startsWith(TOKEN_PREFIX)) {
      // Never in a URL or cookie: file links (?k=) are for that.
      if (!fromHeader) throw unauthorized('Send the access token in the Authorization header.');
      const who = await checkAccessToken(ctx, token);
      if (!who) {
        if (!badTokens.hit(callerKey(ctx, c)))
          throw new HttpError(429, 'rate_limited', 'Too many attempts. Wait a minute.');
        throw unauthorized('This access token isn’t valid. It may have been revoked.');
      }
      const may = tokenMay(who.scope, c.req.method, path.slice('/api/v1'.length));
      if (may === 'scope')
        throw forbidden('This access token can only read. Make one that can also change things.');
      if (may === 'never') throw forbidden('Access tokens can’t do this. Use the Carrel app.');
      c.set('user', who.user);
      c.set('accessToken', who);
      return next();
    }
    const rows = await ctx.sql<{ session_id: string; id: string; name: string; email: string }[]>`
      select s.id as session_id, u.id, u.name, u.email from sessions s join users u on u.id = s.user_id
      where s.token_hash = ${hashToken(token)}`;
    const row = rows[0];
    if (!row) throw unauthorized('Your session has ended. Sign in again.');
    const now = Date.now();
    if ((touched.get(row.session_id) ?? 0) < now - 60_000) {
      touched.set(row.session_id, now);
      void ctx.sql`update sessions set last_seen_at = now() where id = ${row.session_id}::uuid`.catch(
        () => {},
      );
    }
    c.set('user', { id: row.id, name: row.name, email: row.email });
    c.set('sessionId', row.session_id);
    c.set('token', token);
    await next();
  };
}

async function createSession(
  ctx: Ctx,
  userId: string,
  kind: 'web' | 'device',
  deviceName?: string,
) {
  const token = newToken();
  await ctx.sql`insert into sessions (user_id, token_hash, kind, device_name)
    values (${userId}::uuid, ${hashToken(token)}, ${kind}, ${deviceName ?? null})`;
  return token;
}

export function authRoutes(ctx: Ctx) {
  const r = newRouter();
  const loginLimiter = new RateLimiter(5, 60_000);
  // Failed sign-ins of one account, from anywhere: whoever has many addresses still gets few tries.
  // A stranger can use these up, but that only affects browsers the account hasn't signed in with
  // before. Those that it has are counted one by one.
  const failures = new RateLimiter(10, 15 * 60_000);
  const cookie = (c: Context, name: string, value: string, path: string) =>
    setCookie(c, name, value, {
      httpOnly: true,
      secure: ctx.config.cookieSecure,
      sameSite: 'Lax',
      path,
      maxAge: 400 * 24 * 3600,
    });
  const setCookieFor = (c: Context, token: string) => cookie(c, COOKIE_NAME, token, '/');
  const rememberBrowser = (c: Context, userId: string) =>
    cookie(c, BROWSER_COOKIE, newBrowserKey(ctx.config.sessionSecret, userId), LOGIN_PATH);

  const setupNeeded = async () => {
    const [row] = await ctx.sql<{ n: number }[]>`select count(*)::int as n from users`;
    return (row?.n ?? 0) === 0;
  };

  r.openapi(
    createRoute({
      method: 'get',
      path: '/status',
      tags: ['system'],
      responses: { 200: json(StatusResponse) },
    }),
    async (c) =>
      c.json(
        {
          setupNeeded: await setupNeeded(),
          version: VERSION,
          serverName: ctx.config.serverName,
          startedAt: STARTED_AT,
          apiLevel: API_LEVEL,
          minAppApiLevel: MIN_APP_API_LEVEL,
        },
        200,
      ),
  );

  r.openapi(
    createRoute({
      method: 'post',
      path: '/setup',
      tags: ['auth'],
      request: bodyOf(SetupRequest),
      responses: { 200: json(AuthResponse), 400: errors[400], 409: errors[400] },
    }),
    async (c) => {
      const body = c.req.valid('json');
      const hash = await hashPassword(body.password);
      let user: AuthUser | undefined;
      await ctx.sql.begin(async (tx) => {
        await tx`select pg_advisory_xact_lock(727002)`;
        const [n] = await tx<{ n: number }[]>`select count(*)::int as n from users`;
        if ((n?.n ?? 0) > 0)
          throw new HttpError(409, 'already_set_up', 'This server already has an owner.');
        const [u] = await tx<AuthUser[]>`insert into users (name, email, password_hash)
          values (${body.name}, ${body.email.toLowerCase()}, ${hash}) returning id, name, email`;
        user = u;
      });
      const token = await createSession(ctx, user!.id, 'web', 'Setup');
      setCookieFor(c, token);
      rememberBrowser(c, user!.id);
      // First run: watch the whole sources folder so a mounted library imports right away.
      if (ctx.config.autoSource && existsSync(ctx.config.sourcesDir)) {
        try {
          const [s] = await ctx.sql<{ n: number }[]>`select count(*)::int as n from sources`;
          if ((s?.n ?? 0) === 0) {
            const src = await addSource(ctx, { path: '.', label: 'Sources' });
            await requestScan(ctx, src.id);
          }
        } catch (e) {
          log.warn('could not add the default source', { error: String(e) });
        }
      }
      return c.json({ token, user: user! }, 200);
    },
  );

  r.openapi(
    createRoute({
      method: 'post',
      path: '/auth/login',
      tags: ['auth'],
      request: bodyOf(LoginRequest),
      responses: { 200: json(AuthResponse), 400: errors[400], 401: errors[401], 429: errors[400] },
    }),
    async (c) => {
      const address = clientAddress(c, ctx.config.trustedProxies);
      if (!loginLimiter.hit(addressKey(address))) {
        throw new HttpError(
          429,
          'rate_limited',
          'Too many sign-in attempts. Wait a minute and try again.',
        );
      }
      const body = c.req.valid('json');
      const email = body.email.toLowerCase();
      const [u] = await ctx.sql<(AuthUser & { password_hash: string })[]>`
        select id, name, email, password_hash from users where lower(email) = ${email}`;
      const browser =
        u && knownBrowser(ctx.config.sessionSecret, u.id, getCookie(c, BROWSER_COOKIE));
      // The same for an email without an account, so the answer doesn't tell which ones have one.
      const counter = browser ? `browser:${browser}` : `email:${hashToken(email)}`;
      // Counted before checking the password, so many tries at once don't slip through.
      if (!failures.hit(counter)) {
        log.warn('sign-in refused: too many failed ones for this account', { address });
        throw new HttpError(
          429,
          'too_many_failures',
          'Too many failed sign-ins for this account. Wait 15 minutes, or use a browser you’ve signed in with before.',
        );
      }
      const ok = u
        ? await verifyPassword(body.password, u.password_hash)
        : await verifyPassword(body.password, 'scrypt$16384$8$1$AAAA$AAAA').then(() => false);
      if (!u || !ok) {
        // Not the email: people type their password there by mistake.
        log.warn('failed sign-in', { address });
        throw new HttpError(401, 'invalid_credentials', 'That email and password don’t match.');
      }
      failures.undo(counter);
      const kind = body.kind ?? 'web';
      const token = await createSession(
        ctx,
        u.id,
        kind,
        body.deviceName ?? c.req.header('user-agent')?.slice(0, 200),
      );
      if (kind === 'web') setCookieFor(c, token);
      rememberBrowser(c, u.id);
      return c.json({ token, user: { id: u.id, name: u.name, email: u.email } }, 200);
    },
  );

  r.openapi(
    createRoute({
      method: 'post',
      path: '/auth/logout',
      tags: ['auth'],
      responses: { 200: json(OkResponse), 401: errors[401] },
    }),
    async (c) => {
      await ctx.sql`delete from sessions where id = ${c.get('sessionId')}::uuid`;
      deleteCookie(c, COOKIE_NAME, { path: '/' });
      return c.json({ ok: true as const }, 200);
    },
  );

  r.openapi(
    createRoute({
      method: 'get',
      path: '/me',
      tags: ['auth'],
      responses: { 200: json(MeResponse), 401: errors[401] },
    }),
    async (c) => c.json({ user: c.get('user') }, 200),
  );

  return r;
}
