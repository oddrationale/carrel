import { OpenAPIHono } from '@hono/zod-openapi';
import type { Context } from 'hono';
import {
  ApiErrorBody,
  OAuthDecisionRequest,
  OAuthDecisionResponse,
  OAuthRequestQuery,
  OAuthRequestResponse,
} from '@carrel/shared';
import type { AppCtx } from '../services/context.js';
import { RateLimiter } from '../lib/auth.js';
import { forbidden } from '../lib/http.js';
import {
  decideRequest,
  describeRequest,
  issuerOf,
  mcpUrlOf,
  oauthAvailable,
  tokenRequest,
} from '../services/oauth.js';
import { AUTH_METHODS, OAuthProblem, registerClient } from '../services/oauth-clients.js';
import { callerKey } from './auth.js';
import { ANYONE, IN_APP, needs, route } from './needs.js';
import { bodyOf, errors, json, newRouter, ctxOf, type AppEnv } from './common.js';

const MAX_QUERY = 8 * 1024;

/**
 * What the apps talk to: discovery, registering, the start of the sign-in, and the token endpoint. The part the
 * user sees is the web app's /connect page, on top of oauthApiRoutes below.
 */
export function oauthRoutes(app: AppCtx) {
  const r = new OpenAPIHono<AppEnv>();
  const tokenLimiter = new RateLimiter(60, 60_000);
  const registerLimiter = new RateLimiter(20, 60 * 60_000);
  if (!oauthAvailable(app)) return r;
  const issuer = issuerOf(app);

  const document = (path: string, doc: object) =>
    r.get(path, needs(ANYONE), (c) => {
      c.header('Access-Control-Allow-Origin', '*');
      c.header('Cache-Control', 'public, max-age=300');
      return c.json(doc);
    });
  const resource = {
    resource: mcpUrlOf(app),
    resource_name: app.config.serverName,
    authorization_servers: [issuer],
    scopes_supported: ['read', 'write'],
    bearer_methods_supported: ['header'],
  };
  document('/.well-known/oauth-protected-resource', resource);
  document('/.well-known/oauth-protected-resource/mcp', resource);
  document('/.well-known/oauth-authorization-server', {
    issuer,
    authorization_endpoint: `${issuer}/oauth/authorize`,
    token_endpoint: `${issuer}/oauth/token`,
    registration_endpoint: `${issuer}/oauth/register`,
    response_types_supported: ['code'],
    response_modes_supported: ['query'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    token_endpoint_auth_methods_supported: AUTH_METHODS,
    code_challenge_methods_supported: ['S256'],
    scopes_supported: ['read', 'write', 'offline_access'],
    client_id_metadata_document_supported: true,
    authorization_response_iss_parameter_supported: true,
  });

  // The request travels to the web app as one opaque value: its router would otherwise re-read the
  // parameters, and `state` has to go back to the app exactly as it came.
  r.get('/oauth/authorize', needs(ANYONE), (c) => {
    const query = new URL(c.req.url).search.slice(1);
    if (query.length > MAX_QUERY) return c.text('The request is too long.', 400);
    c.header('Cache-Control', 'no-store');
    return c.redirect(`/connect?request=${Buffer.from(query).toString('base64url')}`, 302);
  });

  const tooMany = (c: Context<AppEnv>, seconds: number) => {
    c.header('Retry-After', String(seconds));
    return c.json({ error: 'temporarily_unavailable', error_description: 'Too many tries.' }, 429);
  };
  /** Answers with what went wrong, for the app. */
  const refuse = (c: Context<AppEnv>, e: unknown) => {
    if (!(e instanceof OAuthProblem)) throw e;
    const body = { error: e.code, error_description: e.message };
    if (e.code !== 'invalid_client') return c.json(body, 400);
    c.header('WWW-Authenticate', 'Basic realm="Carrel"');
    return c.json(body, 401);
  };

  r.post('/oauth/register', needs(ANYONE), async (c) => {
    c.header('Cache-Control', 'no-store');
    if (!registerLimiter.hit(callerKey(app, c))) return tooMany(c, 3600);
    const metadata: unknown = await c.req.json().catch(() => null);
    try {
      return c.json(await registerClient(app, metadata), 201);
    } catch (e) {
      return refuse(c, e);
    }
  });

  r.post('/oauth/token', needs(ANYONE), async (c) => {
    c.header('Cache-Control', 'no-store');
    if (!tokenLimiter.hit(callerKey(app, c))) return tooMany(c, 60);
    const type = (c.req.header('content-type') ?? '').split(';')[0]!.trim().toLowerCase();
    const body = type === 'application/x-www-form-urlencoded' ? await c.req.text() : null;
    try {
      if (body === null)
        throw new OAuthProblem('invalid_request', 'Send a form (x-www-form-urlencoded).');
      const form = new URLSearchParams(body);
      return c.json(await tokenRequest(app, form, c.req.header('authorization')));
    } catch (e) {
      return refuse(c, e);
    }
  });

  return r;
}

/** The approval page's API. Needs a signed-in person: access tokens can't approve connections. */
export function oauthApiRoutes(app: AppCtx) {
  const r = newRouter();

  r.openapi(
    route(IN_APP, {
      method: 'get',
      path: '/oauth/request',
      operationId: 'getConnectionRequest',
      summary: 'See which app is asking to connect and what it can be given',
      'x-carrel': {
        effect: 'read',
        idempotent: true,
        peopleOnly: 'Shows an app’s request for access before approval.',
      },
      tags: ['connections'],
      description: 'Which app is asking to connect, and what it can be given.',
      request: { query: OAuthRequestQuery },
      responses: { 200: json(OAuthRequestResponse), ...errors },
    }),
    async (c) => {
      c.header('Cache-Control', 'no-store');
      return c.json(await describeRequest(ctxOf(c), c.req.valid('query').request), 200);
    },
  );

  r.openapi(
    route(IN_APP, {
      method: 'post',
      path: '/oauth/request',
      operationId: 'decideConnectionRequest',
      summary: 'Approve or refuse an app’s request to connect',
      'x-carrel': { effect: 'add', idempotent: false, peopleOnly: 'Can give an app access.' },
      tags: ['connections'],
      description: 'Approve or refuse the app. Send the browser to `redirectTo` afterwards.',
      request: bodyOf(OAuthDecisionRequest),
      responses: {
        200: json(OAuthDecisionResponse),
        409: json(ApiErrorBody, 'Revoke an unused connection before adding another (`too_many`).'),
        ...errors,
      },
    }),
    async (c) => {
      // SameSite cookies stop other sites; this also stops other hosts on the same domain.
      const origin = c.req.header('origin');
      if (
        origin &&
        origin !== new URL(app.config.publicUrl).origin &&
        !app.config.corsOrigins.includes(origin)
      )
        throw forbidden('Open this page at your own Carrel address to approve it.');
      c.header('Cache-Control', 'no-store');
      return c.json(await decideRequest(ctxOf(c), c.req.valid('json')), 200);
    },
  );

  return r;
}
