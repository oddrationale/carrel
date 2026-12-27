import { OpenAPIHono } from '@hono/zod-openapi';
import { bodyLimit } from 'hono/body-limit';
import { compress } from 'hono/compress';
import { secureHeaders } from 'hono/secure-headers';
import { cors } from 'hono/cors';
import { HTTPException } from 'hono/http-exception';
import {
  API_LEVEL,
  API_LEVEL_HEADER,
  SERVER_TIME_HEADER,
  APP_TOO_OLD,
  MIN_APP_API_LEVEL,
  parseApiLevel,
} from '@carrel/shared';
import type { AppCtx } from '../services/context.js';
import { Mailer } from '../services/mail.js';
import { OpenStreams } from '../services/open-streams.js';
import { HttpError } from '../lib/http.js';
import { newCode } from '../lib/one-time-code.js';
import { RecentAddresses } from '../lib/recent-addresses.js';
import { log } from '../lib/log.js';
import { VERSION } from '../config.js';
import { ANYONE, needs, READ } from './needs.js';
import { authMiddleware, authRoutes } from './auth.js';
import { apiRoutes } from './routes.js';
import { dataRoutes } from './data-routes.js';
import { libraryRoutes } from './library-routes.js';
import { connectionRoutes } from './connection-routes.js';
import { ownAgentRoutes } from './own-agent-routes.js';
import { oauthApiRoutes, oauthRoutes } from './oauth-routes.js';
import { mcpEndpoint } from '../mcp/index.js';
import { mediaRoutes } from './media.js';
import { paidAudio } from './paid-audio.js';
import { CSP, cspFor } from './csp.js';
import { serveStaticDir } from './static.js';
import type { AppEnv } from './common.js';
import { registerSecurity } from './openapi.js';

export function createApp(ctx: AppCtx) {
  const app = new OpenAPIHono<AppEnv>();
  ctx.setupCode ??= newCode();
  ctx.streams ??= new OpenStreams(ctx);
  if (ctx.config.mail) ctx.mailer ??= new Mailer(ctx.config.mail);
  const inUse = new RecentAddresses();

  // Stream and media endpoints keep their original bytes and validators. On static text,
  // let the 200 and 304 carry the same Vary header, even for small assets.
  const compression = compress({
    threshold: 0,
    contentTypeFilter:
      /^(?:application\/(?:json|manifest\+json|javascript)|text\/(?:html|css|javascript))(?:;|$)/i,
  });
  app.use('*', (c, next) =>
    c.req.header('range') ||
    /^\/(?:mcp|api\/v1\/(?:events|files\/[^/]+|books\/[^/]+\/cover))$/.test(c.req.path)
      ? next()
      : compression(c, next),
  );

  // Runs outside secureHeaders, so these win.
  app.use('*', async (c, next) => {
    await next();
    const signIn = /^\/(connect|oauth)(\/|$)/.test(c.req.path);
    // No page may put the approval page in a frame and collect clicks on it.
    c.header(
      'Content-Security-Policy',
      signIn ? `${CSP}; frame-ancestors 'none'` : cspFor(c.req.path),
    );
    // An app may open the sign-in in a popup and wait for it to come back.
    if (signIn) c.header('Cross-Origin-Opener-Policy', 'unsafe-none');
  });

  app.use(
    '*',
    secureHeaders({
      crossOriginResourcePolicy: false,
      crossOriginEmbedderPolicy: false,
      crossOriginOpenerPolicy: 'same-origin',
      xFrameOptions: 'SAMEORIGIN',
      referrerPolicy: 'strict-origin-when-cross-origin',
      strictTransportSecurity: ctx.config.publicUrl.startsWith('https://')
        ? 'max-age=15552000; includeSubDomains'
        : false,
    }),
  );

  // Same-origin only by default. CORS_ORIGINS allows e.g. a Vite dev server.
  if (ctx.config.corsOrigins.length) {
    app.use(
      '/api/*',
      cors({
        origin: ctx.config.corsOrigins,
        credentials: true,
        exposeHeaders: [API_LEVEL_HEADER, SERVER_TIME_HEADER, 'ETag'],
      }),
    );
  }

  app.get('/healthz', needs(ANYONE), async (c) => {
    try {
      await ctx.sql`select 1`;
      return c.json({ ok: true as const });
    } catch {
      return c.json(
        { ok: false, error: { code: 'db_unavailable', message: 'Database unavailable' } },
        503,
      );
    }
  });

  // The version check (packages/shared/src/version.ts). An app that sends no level isn't stopped. It comes first: by
  // these headers an app knows that an answer is Carrel's, so no answer goes without them.
  app.use('/api/v1/*', async (c, next) => {
    const level = parseApiLevel(c.req.header(API_LEVEL_HEADER));
    if (level !== undefined && level < MIN_APP_API_LEVEL && c.req.path !== '/api/v1/status')
      c.res = c.json(
        {
          error: {
            code: APP_TOO_OLD,
            message: 'This app is too old. Update Carrel.',
          },
        },
        426,
      );
    else await next();
    c.header(API_LEVEL_HEADER, String(API_LEVEL));
    c.header(SERVER_TIME_HEADER, String(Date.now()));
    // Without a word about it, Android keeps an answer, and gives it again once the phone's clock was set back.
    if (!c.res.headers.has('Cache-Control')) c.header('Cache-Control', 'private, no-store');
  });

  // Requests anyone can send stay small.
  const small = bodyLimit({
    maxSize: 16 * 1024,
    onError: (c) =>
      c.json({ error: { code: 'too_large', message: 'The request is too large.' } }, 413),
  });
  for (const p of [
    '/api/v1/setup',
    '/api/v1/auth/login',
    '/api/v1/auth/login/email',
    '/api/v1/auth/login/email/code',
    '/api/v1/auth/code',
    '/api/v1/auth/invitation',
    '/api/v1/auth/invitation/email',
    '/api/v1/auth/invitation/accept',
    '/oauth/register',
    '/oauth/token',
  ])
    app.use(p, small);

  // Files, and pieces of them, are written to disk as they come. Everything else is read into memory whole.
  const inMemory = bodyLimit({
    maxSize: 64 * 1024 * 1024,
    onError: (c) =>
      c.json({ error: { code: 'too_large', message: 'The request is too large.' } }, 413),
  });
  const isFile = (method: string, p: string) =>
    p === '/api/v1/uploads' || (method === 'PUT' && /^\/api\/v1\/uploads\/[^/]+$/.test(p));
  app.use('/api/v1/*', (c, next) =>
    isFile(c.req.method, c.req.path) ? next() : inMemory(c, next),
  );

  app.use('/api/v1/*', authMiddleware(ctx, inUse));
  app.route('/api/v1', authRoutes(ctx, inUse));
  app.route('/api/v1', mediaRoutes(ctx));
  app.route('/api/v1', apiRoutes());
  app.route('/api/v1', dataRoutes());
  app.route('/api/v1', libraryRoutes());
  app.route('/api/v1', connectionRoutes(ctx));
  app.route('/api/v1', oauthApiRoutes(ctx));
  app.route('/api/v1', ownAgentRoutes());

  // MCP for outside agents (its own bearer-token check), and OAuth for the ones that sign in. Other
  // discovery addresses answer a plain 404 instead of the web app's page.
  // (Every agent tool says what it needs itself.)
  app.all('/mcp', needs(READ), mcpEndpoint(ctx));
  // (Only the proxy of Ask Carrel's computers, which proves itself. It sends up to 1 MiB of a request, as base64.)
  app.post(
    '/agent/audio',
    needs(ANYONE),
    bodyLimit({ maxSize: 2 * 1024 * 1024, onError: (c) => c.json({ error: 'too_large' }, 413) }),
    paidAudio(ctx),
  );
  app.route('/', oauthRoutes(ctx));
  app.all('/oauth/*', needs(ANYONE), (c) =>
    c.json({ error: { code: 'not_found', message: 'Not found.' } }, 404),
  );
  app.all('/.well-known/*', needs(ANYONE), (c) =>
    c.json({ error: { code: 'not_found', message: 'Not found.' } }, 404),
  );

  app.get('/api/openapi.json', needs(ANYONE));
  registerSecurity(app);
  app.doc31('/api/openapi.json', {
    openapi: '3.1.0',
    info: {
      title: 'Carrel API',
      version: VERSION,
      description:
        'Self-hosted ebook and audiobook library. The security alternatives and `x-carrel.access` give the route’s requirements. ' +
        '`who` is `anyone` (public), `person` (signed in) or `owner` (runs the server). `token` is `read` (Read only or Full access), ' +
        '`write` (Full access) or `never` (no access token). Item permissions still apply. ' +
        'With `mark`, an access token also has to send what the person agreed to: see `POST /api/v1/preview`. ' +
        '`peopleOnly` gives a reason for reserving an operation for people, or is false. ' +
        'An operation’s `effect` is `read`, `add`, `change` or `delete`. `delete` includes taking something away for good or from other people. ' +
        '`idempotent` means an identical repeat after success has the same intended effect. The response can differ. ' +
        'Errors are `{ error: { code, message } }`.',
    },
    servers: [{ url: '/' }],
  });

  app.all('/api/*', needs(ANYONE), (c) =>
    c.json({ error: { code: 'not_found', message: 'No such endpoint.' } }, 404),
  );

  // Reader bundle for the Android WebView.
  app.get('/reader', needs(ANYONE), (c) => c.redirect(`/reader/${new URL(c.req.url).search}`, 301));
  app.get('/reader/*', needs(ANYONE), (c) =>
    serveStaticDir(c, ctx.config.readerDir, c.req.path.slice('/reader'.length) || '/', {
      spa: false,
      indexNames: ['reader.html', 'index.html'],
      label: 'reader',
    }),
  );

  // Web app (SPA fallback for non-API GETs).
  app.get('*', needs(ANYONE), (c) =>
    serveStaticDir(c, ctx.config.webDir, c.req.path, {
      spa: true,
      indexNames: ['index.html'],
      label: 'web app',
    }),
  );

  app.onError((err, c) => {
    if (err instanceof HttpError) {
      const { code, message, preview } = err;
      return c.json(
        { error: { code, message, ...(preview ? { preview } : {}) } },
        err.status as 400,
      );
    }
    const pgCode = (err as { code?: string }).code;
    if (pgCode === '22P02') {
      return c.json({ error: { code: 'invalid_request', message: 'Invalid id.' } }, 400);
    }
    if (err instanceof SyntaxError || (err instanceof HTTPException && err.status === 400)) {
      return c.json({ error: { code: 'invalid_json', message: 'Malformed JSON body.' } }, 400);
    }
    log.error('unhandled error', {
      path: c.req.path,
      error: err instanceof Error ? (err.stack ?? err.message) : String(err),
    });
    return c.json(
      { error: { code: 'internal', message: 'Something went wrong. Try again.' } },
      500,
    );
  });

  app.notFound((c) => c.json({ error: { code: 'not_found', message: 'Not found.' } }, 404));

  return app;
}
