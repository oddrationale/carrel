/**
 * What each route needs: who may call it, and what an access token may do there. A route says so itself,
 * next to its path, and `authMiddleware` checks it before the route runs. A route that doesn't say fails
 * test/access-declared.test.ts, and until then only takes someone signed in, never a token.
 *
 * This is about the route. Whether someone may see or change a certain book is decided in services/access.ts.
 */
import { createRoute, type OpenAPIHono } from '@hono/zod-openapi';
import type { Context, Handler, MiddlewareHandler } from 'hono';
import { matchedRoutes } from 'hono/route';
import type { LinkPurpose } from '../services/tokens.js';
import type { AppEnv } from './common.js';
import { operationDoc, type OperationConfig } from './openapi.js';

export interface Needs {
  /** anyone: no sign-in. person: someone signed in. owner: the person who runs the server. */
  who: 'anyone' | 'person' | 'owner';
  /** The access token it takes: any (`read`), only one that may also change things (`write`), or none. */
  token: 'read' | 'write' | 'never';
  /**
   * With a token it also takes the mark of what the person agreed to, when there is something to ask them: from
   * `POST /preview`, or from the answer without it. The service checks that (`mustBeAgreed` in services/effects.ts).
   */
  mark?: true;
  /** Takes a signed link (`?k=`) made for this. */
  link?: LinkPurpose;
  /**
   * Takes a session as `?t=`, for media and live updates in Android apps from before API level 2. Newer ones
   * send a header or use a link; this goes when MIN_APP_API_LEVEL is 2.
   */
  sessionInUrl?: true;
}

export const ANYONE: Needs = { who: 'anyone', token: 'never' };
/** Reads the library: apps, and agents with any token. */
export const READ: Needs = { who: 'person', token: 'read' };
/** The same for what a media element opens. */
export const READ_MEDIA: Needs = { ...READ, sessionInUrl: true };
/** Adds to or corrects the library: apps, and agents whose token may change things. */
export const WRITE: Needs = { who: 'person', token: 'write' };
/** The same for what the person has to agree to first. */
export const WRITE_AGREED: Needs = { ...WRITE, mark: true };
/** Only someone in the app: removing, settings, tokens, reviews. (Agents with Full access have tools for some of it.) */
export const IN_APP: Needs = { who: 'person', token: 'never' };
/** Only the person who runs the server, in the app. */
export const OWNER: Needs = { who: 'owner', token: 'never' };
/** The person who runs the server, also through an agent. */
export const OWNER_WRITE: Needs = { who: 'owner', token: 'write' };
/**
 * Reading what other people wrote to whoever runs the server. Through a token only with Full access, like the trash:
 * Read only was approved for one's own books. The one read that `connectedAgent` runs beyond a person's own.
 */
export const OWNER_READS_OTHERS: Needs = { who: 'owner', token: 'write' };

const declared = new WeakMap<object, Needs>();

/** Declares what a route needs: `r.get('/files/:id', needs(READ), handler)`. */
export function needs(n: Needs): MiddlewareHandler {
  const mark: MiddlewareHandler = (_c, next) => next();
  declared.set(mark, n);
  return mark;
}

/** `createRoute` with what the route needs. */
export function route<P extends string, R extends OperationConfig<P>>(n: Needs, config: R) {
  return createRoute<P, R>({ ...config, ...operationDoc(n, config), middleware: needs(n) });
}

/** Documents a stream or file without installing the OpenAPI request validators. */
export function rawGet<P extends string, R extends OperationConfig<P> & { method: 'get' }>(
  router: OpenAPIHono<AppEnv>,
  n: Needs,
  config: R,
  handler: Handler<AppEnv, ReturnType<ReturnType<typeof createRoute<P, R>>['getRoutingPath']>>,
) {
  const spec = createRoute<P, R>(config);
  router.openAPIRegistry.registerPath({ ...config, ...operationDoc(n, config) });
  router.get(spec.getRoutingPath(), needs(n), handler);
}

export const needsOf = (handler: object): Needs | undefined => declared.get(handler);

export const API = '/api/v1/';

/** What the route that will answer this request needs, and its pattern. */
export function neededFor(c: Context): { needs: Needs; pattern: string } {
  for (const r of matchedRoutes(c)) {
    // (Not the catch-alls that answer 404 or the web app's page.)
    const n = r.path.startsWith(API) ? needsOf(r.handler) : undefined;
    if (n) return { needs: n, pattern: r.path };
  }
  return { needs: IN_APP, pattern: c.req.path };
}
