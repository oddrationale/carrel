import type { Context, MiddlewareHandler } from 'hono';
import { getCookie, setCookie, deleteCookie } from 'hono/cookie';
import {
  API_LEVEL,
  API_LEVEL_HEADER,
  MIN_APP_API_LEVEL,
  ApiErrorBody,
  AuthResponse,
  ChangePasswordRequest,
  CodeSignInRequest,
  DevicesResponse,
  LoginRequest,
  MeResponse,
  OkResponse,
  OneTimeCode,
  parseApiLevel,
  SetupRequest,
  SignOutOthersRequest,
  StatusResponse,
} from '@carrel/shared';
import { timingSafeEqual } from 'node:crypto';
import { forPerson, type AppCtx, type PersonCtx } from '../services/context.js';
import { ANYONE, IN_APP, neededFor, route, type Needs } from './needs.js';
import { hashPassword, hashToken, RateLimiter, verifyPassword } from '../lib/auth.js';
import { addressKey, clientAddress } from '../lib/client-address.js';
import { knownBrowser, newBrowserKey } from '../lib/known-browser.js';
import { newCode, readCode } from '../lib/one-time-code.js';
import type { RecentAddresses } from '../lib/recent-addresses.js';
import { fromOwnPages } from '../lib/origin.js';
import { forbidden, HttpError, unauthorized } from '../lib/http.js';
import { STARTED_AT, VERSION } from '../config.js';
import {
  bodyOf,
  ctxOf,
  errors,
  IdParam,
  json,
  COOKIE_NAME,
  LINK_HEADER,
  newRouter,
  optionalBodyOf,
  type AppEnv,
  type AuthUser,
} from './common.js';
import {
  checkAccessToken,
  checkLink,
  TOKEN_PREFIX,
  type TokenIdentity,
} from '../services/tokens.js';
import {
  changePassword,
  checkSession,
  createSession,
  helpSeen,
  helpToTell,
  listDevices,
  makeDeviceCode,
  needPasswords,
  passwordsWork,
  redeemCode,
  signOutDevice,
  signOutOthers,
  type NewDevice,
} from '../services/sign-in.js';
import { anyoneByEmail } from '../services/email-codes.js';
import { emailRoutes } from './email-routes.js';
import { peopleRoutes } from './people-routes.js';
import type { Credential } from '../services/open-streams.js';
import { isHere, type Person } from '../services/people.js';
import { addSource, requestScan } from '../services/sources.js';
import { log } from '../lib/log.js';
import { existsSync } from 'node:fs';

export const BROWSER_COOKIE = 'carrel_browser';
const LOGIN_PATH = '/api/v1/auth/login';

/** What a `?k=` link must have been made for: the `:id` in the route's path, or "*" where there is none. */
function linkResource(pattern: string, path: string): string {
  const i = pattern.split('/').indexOf(':id');
  return i < 0 ? '*' : (path.split('/')[i] ?? '');
}

function sameCode(typed: string | undefined, code: string | undefined): boolean {
  if (!typed || !code) return false;
  const [a, b] = [typed, code].map((x) => Buffer.from(hashToken(readCode(x))));
  return timingSafeEqual(a!, b!);
}

/** What the limits on tries count by. */
export const callerKey = (app: AppCtx, c: Context) =>
  addressKey(clientAddress(c, app.config.trustedProxies));

/** Refuse what another website made this browser send. */
export function onlyOwnPages(app: AppCtx, c: Context) {
  if (!fromOwnPages(c.req.raw.headers, app.config))
    throw new HttpError(
      403,
      'other_site',
      'This came from another website, so Carrel didn’t do it.',
    );
}

function checkRole(needs: Needs, user: Pick<Person, 'role'>) {
  if (needs.who === 'owner' && user.role !== 'owner')
    throw forbidden('Only the person who runs this server can do this.');
}

function checkToken(needs: Needs, who: TokenIdentity) {
  if (needs.token === 'never') throw forbidden('Access tokens can’t do this. Use the Carrel app.');
  if (needs.token === 'write' && who.scope !== 'write')
    throw forbidden('This access token can only read. Make one that can also change things.');
}

/**
 * The same for an agent that is connected already and runs an operation through a tool (mcp/api-reads): who it is
 * comes with the request inside this process, never from its headers.
 */
export const connectedAgent: MiddlewareHandler<
  AppEnv & { Bindings: { agent: ConnectedAgent } }
> = async (c, next) => {
  const { ctx, who } = c.env.agent;
  const { needs } = neededFor(c);
  // (Whatever the list of operations says. The others have tools that ask first, or are for people.)
  if (c.req.method !== 'GET' || needs.who !== 'person' || needs.token !== 'read')
    throw forbidden('Agents can only run what reads the library.');
  checkToken(needs, who);
  checkRole(needs, who.user);
  const { id, name, email, role } = who.user;
  c.set('user', { id, name, email, role });
  c.set('accessToken', who);
  c.set('ctx', ctx);
  c.set('credential', { kind: 'token', id: who.tokenId });
  await next();
};
export interface ConnectedAgent {
  ctx: PersonCtx;
  who: TokenIdentity;
}

/** `inUse` learns where signed-in devices are. */
export function authMiddleware(app: AppCtx, inUse: RecentAddresses): MiddlewareHandler<AppEnv> {
  const badTokens = new RateLimiter(30, 60_000);
  return async (c, next) => {
    const { needs, pattern } = neededFor(c);
    if (needs.who === 'anyone') return next();
    const go = (user: Person, credential: Credential) => {
      checkRole(needs, user);
      c.set('user', { id: user.id, name: user.name, email: user.email, role: user.role });
      const agent = c.get('accessToken');
      c.set(
        'ctx',
        forPerson(
          app,
          user,
          agent
            ? { kind: 'token', token: agent, client: agent.lastClient ?? undefined }
            : { kind: 'app', session: credential.id },
        ),
      );
      c.set('credential', credential);
      return next();
    };
    let token: string | undefined;

    // A signed file link stands on its own.
    const linkKey = c.req.query('k') ?? c.req.header(LINK_HEADER);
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
      if (who.token) {
        c.set('accessToken', who.token);
        return go(who.user, { kind: 'token', id: who.token.tokenId });
      }
      return go(who.user, { kind: 'session', id: who.sessionId! });
    }

    const authz = c.req.header('authorization');
    if (authz?.toLowerCase().startsWith('bearer ')) token = authz.slice(7).trim();
    const fromHeader = !!token;
    if (!token) {
      token = getCookie(c, COOKIE_NAME);
      const changes = !['GET', 'HEAD', 'OPTIONS'].includes(c.req.method);
      if (token && changes) onlyOwnPages(app, c);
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
      checkToken(needs, who);
      c.set('accessToken', who);
      return go(who.user, { kind: 'token', id: who.tokenId });
    }
    const session = await checkSession(app, token);
    if (!session) throw unauthorized('Your session has ended. Sign in again.');
    inUse.saw(callerKey(app, c));
    c.set('sessionId', session.sessionId);
    c.set('token', token);
    await go(session.user, { kind: 'session', id: session.sessionId });
  };
}

const deviceOf = (
  c: Context,
  body: { deviceName?: string | undefined; kind?: NewDevice['kind'] | undefined },
): NewDevice => ({
  kind: body.kind ?? 'web',
  name: body.deviceName ?? c.req.header('user-agent'),
});

export function authRoutes(app: AppCtx, inUse: RecentAddresses) {
  const r = newRouter();
  const loginLimiter = new RateLimiter(5, 60_000);
  // Failed sign-ins of one account, from anywhere: whoever has many addresses still gets few tries.
  // A stranger can use these up, but that only affects new devices in new places. Browsers the account has
  // signed in with before are counted one by one, and so are addresses where Carrel is in use.
  const failures = new RateLimiter(10, 15 * 60_000);
  // Wrong setup and one-time codes, by address. They are too long to guess; this keeps the noise down.
  const wrongCodes = new RateLimiter(10, 60_000);
  const wrongPasswords = new RateLimiter(10, 15 * 60_000);
  const tryCode = (c: Context) => {
    const key = callerKey(app, c);
    if (!wrongCodes.hit(key))
      throw new HttpError(429, 'rate_limited', 'Too many tries. Wait a minute and try again.');
    return { right: () => wrongCodes.undo(key) };
  };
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
  const signedIn = (c: Context, device: NewDevice, token: string, user: AuthUser) => {
    if (device.kind === 'web') setCookieFor(c, token);
    rememberBrowser(c, user.id);
    const { id, name, email, role } = user;
    return { token, user: { id, name, email, role } };
  };
  r.route('/', emailRoutes(app, inUse, { tryCode, deviceOf, signedIn }));
  r.route('/', peopleRoutes(app, { tryCode, deviceOf, signedIn }));

  const setupNeeded = async () => {
    const [row] = await app.sql<{ n: number }[]>`select count(*)::int as n from users`;
    return (row?.n ?? 0) === 0;
  };

  r.openapi(
    route(ANYONE, {
      method: 'get',
      path: '/status',
      operationId: 'getServerStatus',
      summary: 'Get the server version, API level and sign-in options',
      'x-carrel': { effect: 'read', idempotent: true },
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
          signIn: {
            password: await passwordsWork(app),
            email: !!app.config.mail && (await anyoneByEmail(app)),
          },
        },
        200,
      ),
  );

  r.openapi(
    route(ANYONE, {
      method: 'post',
      path: '/setup',
      operationId: 'setUpServer',
      summary: 'Set up the server and sign in as its first owner',
      'x-carrel': {
        effect: 'add',
        idempotent: true,
        peopleOnly: 'Creates the account that runs the server.',
      },
      tags: ['auth'],
      request: bodyOf(SetupRequest),
      responses: { 200: json(AuthResponse), 400: errors[400], 409: errors[400], 429: errors[400] },
    }),
    async (c) => {
      onlyOwnPages(app, c);
      const tried = tryCode(c);
      const alreadySetUp = () =>
        new HttpError(409, 'already_set_up', 'This server already has an owner.');
      if (!(await setupNeeded())) throw alreadySetUp();
      const body = c.req.valid('json');
      if (!sameCode(body.code, app.setupCode))
        throw new HttpError(
          400,
          'bad_setup_code',
          'That isn’t the setup code. It’s in the server’s log, and starting the server again prints a new one.',
        );
      tried.right();
      const hash = await hashPassword(body.password);
      let user: AuthUser | undefined;
      await app.sql.begin(async (tx) => {
        await tx`select pg_advisory_xact_lock(727002)`;
        const [n] = await tx<{ n: number }[]>`select count(*)::int as n from users`;
        if ((n?.n ?? 0) > 0) throw alreadySetUp();
        const [u] = await tx<AuthUser[]>`insert into users (name, email, password_hash, role)
          values (${body.name}, ${body.email.toLowerCase()}, ${hash}, 'owner')
          returning id, name, email, role`;
        user = u;
      });
      app.setupCode = newCode();
      const token = (await createSession(
        app.sql,
        user!.id,
        deviceOf(c, { ...body, kind: 'web' }),
      ))!;
      setCookieFor(c, token);
      rememberBrowser(c, user!.id);
      // First run: watch the whole sources folder so a mounted library imports right away.
      if (app.config.autoSource && existsSync(app.config.sourcesDir)) {
        try {
          const [s] = await app.sql<{ n: number }[]>`select count(*)::int as n from sources`;
          if ((s?.n ?? 0) === 0) {
            const ctx = forPerson(
              app,
              { id: user!.id, role: 'owner' },
              { kind: 'server', task: 'setup' },
            );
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
      operationId: 'signInWithPassword',
      summary: 'Sign in with an email address and password',
      'x-carrel': { effect: 'add', idempotent: false, peopleOnly: 'Signs in a device.' },
      tags: ['auth'],
      request: bodyOf(LoginRequest),
      responses: {
        200: json(AuthResponse),
        400: errors[400],
        401: errors[401],
        403: json(ApiErrorBody, 'Passwords are turned off'),
        429: errors[400],
      },
    }),
    async (c) => {
      onlyOwnPages(app, c);
      const address = clientAddress(c, app.config.trustedProxies);
      const place = addressKey(address);
      const body = c.req.valid('json');
      const level = parseApiLevel(c.req.header(API_LEVEL_HEADER)) ?? 0;
      await needPasswords(app, body.kind === 'device' && level < 4);
      const email = body.email.toLowerCase();
      const [u] = await app.sql<(AuthUser & { password_hash: string })[]>`
        select id, name, email, role, password_hash from users u
        where lower(email) = ${email} and ${isHere(app, 'u')}`;
      const browser =
        u && knownBrowser(app.config.sessionSecret, u.id, getCookie(c, BROWSER_COOKIE));
      // A family may all have the same network address. A signed browser cookie
      // gives the owner's returning browser its own limit, still five tries a minute.
      if (!loginLimiter.hit(browser && u.role === 'owner' ? `browser:${browser}` : place)) {
        throw new HttpError(
          429,
          'rate_limited',
          'Too many sign-in attempts. Wait a minute and try again.',
        );
      }
      // The same for an email without an account, so the answer doesn't tell which ones have one.
      const counter = browser
        ? `browser:${browser}`
        : `email:${hashToken(email)}${inUse.has(place) ? ` from ${place}` : ''}`;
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
      const device = deviceOf(c, body);
      // (No session when the password was changed while it was being checked.)
      const token = u && ok ? await createSession(app.sql, u.id, device, u.password_hash) : null;
      if (!u || !token) {
        // Not the email: people type their password there by mistake.
        log.warn('failed sign-in', { address });
        throw new HttpError(401, 'invalid_credentials', 'That email and password don’t match.');
      }
      failures.undo(counter);
      return c.json(signedIn(c, device, token, u), 200);
    },
  );

  r.openapi(
    route(ANYONE, {
      method: 'post',
      path: '/auth/code',
      operationId: 'signInWithCode',
      summary: 'Sign in with a one-time code, with the option to set a new password',
      'x-carrel': {
        effect: 'delete',
        idempotent: true,
        peopleOnly: 'Signs in a device and can end other sign-ins.',
      },
      tags: ['auth'],
      description:
        'Sign in with a one-time code (from the `sign-in-link` command, or the link in an email). With `newPassword` it also sets that, ' +
        'and signs out the other devices. The code works once; opening the link with it doesn’t use it.',
      request: bodyOf(CodeSignInRequest),
      responses: {
        200: json(AuthResponse),
        400: errors[400],
        403: json(ApiErrorBody, 'Passwords are turned off, so there is none to choose'),
        429: errors[400],
      },
    }),
    async (c) => {
      onlyOwnPages(app, c);
      const tried = tryCode(c);
      const body = c.req.valid('json');
      if (body.newPassword) await needPasswords(app);
      const device = deviceOf(c, body);
      const { token, user } = await redeemCode(app, body, device);
      tried.right();
      log.info('signed in with a one-time code', {
        address: clientAddress(c, app.config.trustedProxies),
      });
      return c.json(signedIn(c, device, token, user), 200);
    },
  );

  r.openapi(
    route(IN_APP, {
      method: 'get',
      path: '/auth/devices',
      operationId: 'listDevices',
      summary: 'List the devices signed in to the person’s account',
      'x-carrel': { effect: 'read', idempotent: true },
      tags: ['auth'],
      description: 'Where you are signed in: this device first, then the last used.',
      responses: { 200: json(DevicesResponse), 401: errors[401] },
    }),
    async (c) => c.json({ items: await listDevices(ctxOf(c), c.get('sessionId')) }, 200),
  );

  r.openapi(
    route(IN_APP, {
      method: 'delete',
      path: '/auth/devices/{id}',
      operationId: 'signOutDevice',
      summary: 'Sign a device out',
      'x-carrel': { effect: 'delete', idempotent: true, peopleOnly: 'Ends a device’s sign-in.' },
      tags: ['auth'],
      description: 'Sign a device out.',
      request: { params: IdParam },
      responses: { 200: json(OkResponse), 401: errors[401], 404: errors[404] },
    }),
    async (c) => {
      await signOutDevice(ctxOf(c), c.req.valid('param').id);
      return c.json({ ok: true as const }, 200);
    },
  );

  r.openapi(
    route(IN_APP, {
      method: 'post',
      path: '/auth/device-code',
      operationId: 'createDeviceCode',
      summary: 'Make a one-time code for signing in on another device',
      'x-carrel': {
        effect: 'add',
        idempotent: false,
        peopleOnly: 'Makes a code that lets another device sign in.',
      },
      tags: ['auth'],
      description:
        'A one-time code for signing in on another device of your own (POST /auth/code). It works for 15 minutes, ' +
        'as long as this device is signed in, and replaces the one before.',
      responses: { 200: json(OneTimeCode), 401: errors[401] },
    }),
    async (c) => c.json(await makeDeviceCode(ctxOf(c), c.get('sessionId')), 200),
  );

  r.openapi(
    route(IN_APP, {
      method: 'post',
      path: '/auth/help-seen',
      operationId: 'dismissSignInNotice',
      summary: 'Dismiss the sign-in link notice on this device',
      'x-carrel': {
        effect: 'change',
        idempotent: true,
        peopleOnly: 'Changes a notice about the device’s sign-in.',
      },
      tags: ['auth'],
      description:
        'Stop telling on this device that a sign-in link was made (`helpedAt` in GET /me).',
      responses: { 200: json(OkResponse), 401: errors[401] },
    }),
    async (c) => {
      await helpSeen(ctxOf(c), c.get('sessionId'));
      return c.json({ ok: true as const }, 200);
    },
  );

  r.openapi(
    route(IN_APP, {
      method: 'post',
      path: '/auth/sign-out-others',
      operationId: 'signOutOtherDevices',
      summary: 'Sign out other devices and optionally disconnect agents',
      'x-carrel': {
        effect: 'delete',
        idempotent: false,
        peopleOnly: 'Ends sign-ins and can disconnect agents.',
      },
      tags: ['auth'],
      description:
        'Sign out every device but this one. Agents stay connected, unless `disconnectAgents` is true.',
      request: optionalBodyOf(SignOutOthersRequest),
      responses: { 200: json(OkResponse), 401: errors[401] },
    }),
    async (c) => {
      const { disconnectAgents } = c.req.valid('json') ?? {};
      await signOutOthers(ctxOf(c), c.get('sessionId'), disconnectAgents);
      return c.json({ ok: true as const }, 200);
    },
  );

  r.openapi(
    route(IN_APP, {
      method: 'post',
      path: '/auth/password',
      operationId: 'changePassword',
      summary: 'Change the password and sign out other devices',
      'x-carrel': {
        effect: 'delete',
        idempotent: true,
        peopleOnly: 'Changes how the person signs in and ends other sign-ins.',
      },
      tags: ['auth'],
      description:
        'Change the password. Signs out every other device; agents stay connected, unless `disconnectAgents` is true.',
      request: bodyOf(ChangePasswordRequest),
      responses: {
        200: json(OkResponse),
        400: errors[400],
        401: errors[401],
        403: json(ApiErrorBody, 'Passwords are turned off'),
        429: errors[400],
      },
    }),
    async (c) => {
      const session = c.get('sessionId');
      await needPasswords(app);
      if (!wrongPasswords.hit(session))
        throw new HttpError(
          429,
          'too_many_failures',
          'Too many wrong passwords. Wait 15 minutes and try again.',
        );
      await changePassword(ctxOf(c), session, c.req.valid('json'));
      wrongPasswords.undo(session);
      log.info('password changed', { address: clientAddress(c, app.config.trustedProxies) });
      return c.json({ ok: true as const }, 200);
    },
  );

  r.openapi(
    route(IN_APP, {
      method: 'post',
      path: '/auth/logout',
      operationId: 'signOut',
      summary: 'Sign out the current device',
      'x-carrel': { effect: 'delete', idempotent: true, peopleOnly: 'Ends the current sign-in.' },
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
      operationId: 'getCurrentSession',
      summary: 'Get the signed-in person and any sign-in notice for this device',
      'x-carrel': {
        effect: 'read',
        idempotent: true,
        peopleOnly: 'Shows details of the current sign-in.',
      },
      tags: ['auth'],
      responses: { 200: json(MeResponse), 401: errors[401] },
    }),
    async (c) => {
      // Browsers drop a cookie after 400 days at most. The web app asks this each time it opens.
      if (getCookie(c, COOKIE_NAME) === c.get('token')) setCookieFor(c, c.get('token'));
      const helpedAt = await helpToTell(ctxOf(c), c.get('sessionId'));
      return c.json({ user: c.get('user'), ...(helpedAt ? { helpedAt } : {}) }, 200);
    },
  );

  return r;
}
