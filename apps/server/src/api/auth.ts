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
import { forPerson, type AppCtx, type Role } from '../services/context.js';
import { roleOf } from '../services/people.js';
import { ANYONE, IN_APP, neededFor, route } from './needs.js';
import { hashPassword, hashToken, newToken, RateLimiter, verifyPassword } from '../lib/auth.js';
import { addressKey, clientAddress } from '../lib/client-address.js';
import { knownBrowser, newBrowserKey } from '../lib/known-browser.js';
import { fromOwnPages } from '../lib/origin.js';
import { forbidden, HttpError, unauthorized } from '../lib/http.js';
import { STARTED_AT, VERSION } from '../config.js';
import { bodyOf, errors, json, newRouter, type AppEnv, type AuthUser } from './common.js';
import { checkAccessToken, checkLink, TOKEN_PREFIX } from '../services/tokens.js';
import { addSource, requestScan } from '../services/sources.js';
import { log } from '../lib/log.js';
import { existsSync } from 'node:fs';

export const COOKIE_NAME = 'carrel_session';
const BROWSER_COOKIE = 'carrel_browser';
const LOGIN_PATH = '/api/v1/auth/login';

/** What a `?k=` link must have been made for: the `:id` in the route's path, or "*" where there is none. */
function linkResource(pattern: string, path: string): string {
  const i = pattern.split('/').indexOf(':id');
  return i < 0 ? '*' : (path.split('/')[i] ?? '');
}

/** What the limits on tries count by. */
export const callerKey = (app: AppCtx, c: Context) =>
  addressKey(clientAddress(c, app.config.trustedProxies));

export function authMiddleware(app: AppCtx): MiddlewareHandler<AppEnv> {
  const touched = new Map<string, number>();
  const badTokens = new RateLimiter(30, 60_000);
  return async (c, next) => {
    const { needs, pattern } = neededFor(c);
    if (needs.who === 'anyone') return next();
    const go = (user: AuthUser & { role: Role }) => {
      if (needs.who === 'owner' && user.role !== 'owner')
        throw forbidden('Only the person who runs this server can do this.');
      c.set('user', { id: user.id, name: user.name, email: user.email });
      c.set('ctx', forPerson(app, user));
      return next();
    };
    let token: string | undefined;

    // A signed file link stands on its own.
    const linkKey = c.req.query('k');
    if (linkKey) {
      const who =
        needs.link &&
        (await checkLink(app, linkKey, needs.link, linkResource(pattern, c.req.path)));
      if (!who)
        throw new HttpError(
          401,
          'bad_link',
          'This link has expired or isn’t valid. Get a new one.',
        );
      c.set('accessToken', who);
      return go(who.user);
    }

    const authz = c.req.header('authorization');
    if (authz?.toLowerCase().startsWith('bearer ')) token = authz.slice(7).trim();
    const fromHeader = !!token;
    if (!token) {
      token = getCookie(c, COOKIE_NAME);
      const changes = !['GET', 'HEAD', 'OPTIONS'].includes(c.req.method);
      if (token && changes && !fromOwnPages(c.req.raw.headers, app.config))
        throw new HttpError(
          403,
          'other_site',
          'This came from another website, so Carrel didn’t do it.',
        );
    }
    if (!token && needs.sessionInUrl) token = c.req.query('t') ?? undefined;
    if (!token) throw unauthorized();
    if (token.startsWith(TOKEN_PREFIX)) {
      // Never in a URL or cookie: file links (?k=) are for that.
      if (!fromHeader) throw unauthorized('Send the access token in the Authorization header.');
      const who = await checkAccessToken(app, token);
      if (!who) {
        if (!badTokens.hit(callerKey(app, c)))
          throw new HttpError(429, 'rate_limited', 'Too many attempts. Wait a minute.');
        throw unauthorized('This access token isn’t valid. It may have been revoked.');
      }
      if (needs.token === 'never')
        throw forbidden('Access tokens can’t do this. Use the Carrel app.');
      if (needs.token === 'write' && who.scope !== 'write')
        throw forbidden('This access token can only read. Make one that can also change things.');
      c.set('accessToken', who);
      return go(who.user);
    }
    const rows = await app.sql<(AuthUser & { session_id: string; role: Role })[]>`
      select s.id as session_id, u.id, u.name, u.email, ${roleOf(app.sql)} as role from sessions s join users u on u.id = s.user_id
      where s.token_hash = ${hashToken(token)}`;
    const row = rows[0];
    if (!row) throw unauthorized('Your session has ended. Sign in again.');
    const now = Date.now();
    if ((touched.get(row.session_id) ?? 0) < now - 60_000) {
      touched.set(row.session_id, now);
      void app.sql`update sessions set last_seen_at = now() where id = ${row.session_id}::uuid`.catch(
        () => {},
      );
    }
    c.set('sessionId', row.session_id);
    c.set('token', token);
    await go(row);
  };
}

async function createSession(
  app: AppCtx,
  userId: string,
  kind: 'web' | 'device',
  deviceName?: string,
) {
  const token = newToken();
  await app.sql`insert into sessions (user_id, token_hash, kind, device_name)
    values (${userId}::uuid, ${hashToken(token)}, ${kind}, ${deviceName ?? null})`;
  return token;
}

export function authRoutes(app: AppCtx) {
  const r = newRouter();
  const loginLimiter = new RateLimiter(5, 60_000);
  // Failed sign-ins of one account, from anywhere: whoever has many addresses still gets few tries.
  // A stranger can use these up, but that only affects browsers the account hasn't signed in with
  // before. Those that it has are counted one by one.
  const failures = new RateLimiter(10, 15 * 60_000);
  const cookie = (c: Context, name: string, value: string, path: string) =>
    setCookie(c, name, value, {
      httpOnly: true,
      secure: app.config.cookieSecure,
      sameSite: 'Lax',
      path,
      maxAge: 400 * 24 * 3600,
    });
  const setCookieFor = (c: Context, token: string) => cookie(c, COOKIE_NAME, token, '/');
  const rememberBrowser = (c: Context, userId: string) =>
    cookie(c, BROWSER_COOKIE, newBrowserKey(app.config.sessionSecret, userId), LOGIN_PATH);

  const setupNeeded = async () => {
    const [row] = await app.sql<{ n: number }[]>`select count(*)::int as n from users`;
    return (row?.n ?? 0) === 0;
  };

  r.openapi(
    route(ANYONE, {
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
          serverName: app.config.serverName,
          startedAt: STARTED_AT,
          apiLevel: API_LEVEL,
          minAppApiLevel: MIN_APP_API_LEVEL,
        },
        200,
      ),
  );

  r.openapi(
    route(ANYONE, {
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
      await app.sql.begin(async (tx) => {
        await tx`select pg_advisory_xact_lock(727002)`;
        const [n] = await tx<{ n: number }[]>`select count(*)::int as n from users`;
        if ((n?.n ?? 0) > 0)
          throw new HttpError(409, 'already_set_up', 'This server already has an owner.');
        const [u] = await tx<AuthUser[]>`insert into users (name, email, password_hash)
          values (${body.name}, ${body.email.toLowerCase()}, ${hash}) returning id, name, email`;
        user = u;
      });
      const token = await createSession(app, user!.id, 'web', 'Setup');
      setCookieFor(c, token);
      rememberBrowser(c, user!.id);
      // First run: watch the whole sources folder so a mounted library imports right away.
      if (app.config.autoSource && existsSync(app.config.sourcesDir)) {
        try {
          const [s] = await app.sql<{ n: number }[]>`select count(*)::int as n from sources`;
          if ((s?.n ?? 0) === 0) {
            const ctx = forPerson(app, { id: user!.id, role: 'owner' });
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
    route(ANYONE, {
      method: 'post',
      path: '/auth/login',
      tags: ['auth'],
      request: bodyOf(LoginRequest),
      responses: { 200: json(AuthResponse), 400: errors[400], 401: errors[401], 429: errors[400] },
    }),
    async (c) => {
      const address = clientAddress(c, app.config.trustedProxies);
      if (!loginLimiter.hit(addressKey(address))) {
        throw new HttpError(
          429,
          'rate_limited',
          'Too many sign-in attempts. Wait a minute and try again.',
        );
      }
      const body = c.req.valid('json');
      const email = body.email.toLowerCase();
      const [u] = await app.sql<(AuthUser & { password_hash: string })[]>`
        select id, name, email, password_hash from users where lower(email) = ${email}`;
      const browser =
        u && knownBrowser(app.config.sessionSecret, u.id, getCookie(c, BROWSER_COOKIE));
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
        app,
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
    route(IN_APP, {
      method: 'post',
      path: '/auth/logout',
      tags: ['auth'],
      responses: { 200: json(OkResponse), 401: errors[401] },
    }),
    async (c) => {
      await app.sql`delete from sessions where id = ${c.get('sessionId')}::uuid`;
      deleteCookie(c, COOKIE_NAME, { path: '/' });
      return c.json({ ok: true as const }, 200);
    },
  );

  r.openapi(
    route(IN_APP, {
      method: 'get',
      path: '/me',
      tags: ['auth'],
      responses: { 200: json(MeResponse), 401: errors[401] },
    }),
    async (c) => c.json({ user: c.get('user') }, 200),
  );

  return r;
}
