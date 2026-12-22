import { OpenAPIHono } from '@hono/zod-openapi';
import { bodyLimit } from 'hono/body-limit';
import { secureHeaders } from 'hono/secure-headers';
import { cors } from 'hono/cors';
import type { Ctx } from '../services/context.js';
import { HttpError } from '../lib/http.js';
import { log } from '../lib/log.js';
import { VERSION } from '../config.js';
import { authMiddleware, authRoutes } from './auth.js';
import { apiRoutes } from './routes.js';
import { aiRoutes } from './ai-routes.js';
import { librarianRoutes } from './librarian-routes.js';
import { dataRoutes } from './data-routes.js';
import { libraryRoutes } from './library-routes.js';
import { connectionRoutes } from './connection-routes.js';
import { oauthApiRoutes, oauthRoutes } from './oauth-routes.js';
import { mcpEndpoint } from '../mcp/index.js';
import { mediaRoutes } from './media.js';
import { serveStaticDir } from './static.js';
import type { AppEnv } from './common.js';

/**
 * Scripts only run from the server's own files. Books are other people's HTML, shown in frames that
 * share this origin and so the reader's session: without this, a script inside an EPUB could do
 * anything the owner can. (blob: is for the unzip worker, which only our own scripts can start.)
 */
const CSP = "script-src 'self'; worker-src 'self' blob:; object-src 'none'";

export function createApp(ctx: Ctx) {
  const app = new OpenAPIHono<AppEnv>();

  // Runs outside secureHeaders, so these win.
  app.use('*', async (c, next) => {
    await next();
    const signIn = /^\/(connect|oauth)(\/|$)/.test(c.req.path);
    // No page may put the approval page in a frame and collect clicks on it.
    c.header('Content-Security-Policy', signIn ? `${CSP}; frame-ancestors 'none'` : CSP);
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
    app.use('/api/*', cors({ origin: ctx.config.corsOrigins, credentials: true }));
  }

  app.get('/healthz', async (c) => {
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

  // Requests anyone can send stay small.
  const small = bodyLimit({
    maxSize: 16 * 1024,
    onError: (c) =>
      c.json({ error: { code: 'too_large', message: 'That request is too large.' } }, 413),
  });
  for (const p of ['/api/v1/setup', '/api/v1/auth/login', '/oauth/token']) app.use(p, small);

  app.use('/api/v1/*', authMiddleware(ctx));
  app.route('/api/v1', authRoutes(ctx));
  app.route('/api/v1', mediaRoutes(ctx));
  app.route('/api/v1', apiRoutes(ctx));
  app.route('/api/v1', aiRoutes(ctx));
  app.route('/api/v1', dataRoutes(ctx));
  app.route('/api/v1', libraryRoutes(ctx));
  app.route('/api/v1', connectionRoutes(ctx));
  app.route('/api/v1', oauthApiRoutes(ctx));
  app.route('/api/v1', librarianRoutes(ctx));

  // MCP for outside agents (its own bearer-token check), and OAuth for the ones that sign in. Other
  // discovery addresses answer a plain 404 instead of the web app's page.
  app.all('/mcp', mcpEndpoint(ctx));
  app.route('/', oauthRoutes(ctx));
  app.all('/oauth/*', (c) => c.json({ error: { code: 'not_found', message: 'Not found.' } }, 404));
  app.all('/.well-known/*', (c) =>
    c.json({ error: { code: 'not_found', message: 'Not found.' } }, 404),
  );

  app.doc31('/api/openapi.json', {
    openapi: '3.1.0',
    info: {
      title: 'Carrel API',
      version: VERSION,
      description:
        'Self-hosted ebook and audiobook library. Auth: `Authorization: Bearer <token>`, the `carrel_session` cookie, ' +
        'or `?t=<token>` on media and SSE URLs. Access tokens (`crl_…`) reach the parts that read and add to the library. Errors are `{ error: { code, message } }`.',
    },
    servers: [{ url: '/' }],
  });

  app.all('/api/*', (c) =>
    c.json({ error: { code: 'not_found', message: 'No such endpoint.' } }, 404),
  );

  // Reader bundle for the Android WebView.
  app.get('/reader', (c) => c.redirect(`/reader/${new URL(c.req.url).search}`, 301));
  app.get('/reader/*', (c) =>
    serveStaticDir(c, ctx.config.readerDir, c.req.path.slice('/reader'.length) || '/', {
      spa: false,
      indexNames: ['reader.html', 'index.html'],
      label: 'reader',
    }),
  );

  // Web app (SPA fallback for non-API GETs).
  app.get('*', (c) =>
    serveStaticDir(c, ctx.config.webDir, c.req.path, {
      spa: true,
      indexNames: ['index.html'],
      label: 'web app',
    }),
  );

  app.onError((err, c) => {
    if (err instanceof HttpError) {
      return c.json({ error: { code: err.code, message: err.message } }, err.status as 400);
    }
    const pgCode = (err as { code?: string }).code;
    if (pgCode === '22P02') {
      return c.json({ error: { code: 'invalid_request', message: 'Invalid id.' } }, 400);
    }
    if (err instanceof SyntaxError) {
      return c.json({ error: { code: 'invalid_json', message: 'Malformed JSON body.' } }, 400);
    }
    log.error('unhandled error', {
      path: c.req.path,
      error: err instanceof Error ? (err.stack ?? err.message) : String(err),
    });
    return c.json(
      { error: { code: 'internal', message: 'Something went wrong on the server.' } },
      500,
    );
  });

  app.notFound((c) => c.json({ error: { code: 'not_found', message: 'Not found.' } }, 404));

  return app;
}
