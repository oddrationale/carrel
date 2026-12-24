import type { OpenAPIHono, RouteConfig } from '@hono/zod-openapi';
import { AGREED_HEADER, ApiErrorBody } from '@carrel/shared';
import { COOKIE_NAME, LINK_HEADER, errors, json, type AppEnv } from './common.js';
import type { Needs } from './needs.js';

export interface OperationDetails {
  effect: 'read' | 'add' | 'change' | 'delete';
  idempotent: boolean;
  /** Give a reason when this is reserved for people by policy. */
  peopleOnly?: string;
}

export type OperationConfig<P extends string> = Omit<RouteConfig, 'path' | 'security'> & {
  path: P;
  operationId: string;
  summary: string;
  'x-carrel': OperationDetails;
  security?: never;
};

export function registerSecurity(app: OpenAPIHono<AppEnv>) {
  const registry = app.openAPIRegistry;
  registry.registerComponent('securitySchemes', 'sessionCookie', {
    type: 'apiKey',
    in: 'cookie',
    name: COOKIE_NAME,
  });
  registry.registerComponent('securitySchemes', 'sessionBearer', {
    type: 'http',
    scheme: 'bearer',
    description: 'A session from signing in to Carrel.',
  });
  registry.registerComponent('securitySchemes', 'accessToken', {
    type: 'http',
    scheme: 'bearer',
    bearerFormat: 'crl_…',
    description:
      'An access token made in Carrel. See `x-carrel.access.token` for the scope. OAuth tokens work on MCP only.',
  });
  registry.registerComponent('securitySchemes', 'signedLinkQuery', {
    type: 'apiKey',
    in: 'query',
    name: 'k',
    description: 'A key for the purpose in `x-carrel.access.link` and the resource in the URL.',
  });
  registry.registerComponent('securitySchemes', 'signedLinkHeader', {
    type: 'apiKey',
    in: 'header',
    name: LINK_HEADER,
    description: 'The same key as in the signed link’s query.',
  });
  registry.registerComponent('securitySchemes', 'legacySessionQuery', {
    type: 'apiKey',
    in: 'query',
    name: 't',
    description: 'A session in the URL for apps from before API level 2.',
  });
}

const appTooOld = json(
  ApiErrorBody,
  'The app’s API level is below the server’s minimum (`app_too_old`). Update the app.',
);
const badLink = json(
  ApiErrorBody,
  'Sign in again, or get a new signed link if it expired or is invalid (`bad_link`).',
);
const forbidden = json(
  ApiErrorBody,
  'Your role, token or browser origin does not allow this request.',
);

const agreedHeader: NonNullable<RouteConfig['parameters']>[number] = {
  name: AGREED_HEADER,
  in: 'header',
  required: false,
  schema: { type: 'string' },
  description:
    'The `mark` of the preview the person agreed to. An access token needs it when the preview says `ask`. When it’s sent it’s always checked.',
};

/** Generate the contract at registration from the same access declaration as the middleware. */
export function operationDoc(n: Needs, config: OperationConfig<string>) {
  const security: NonNullable<RouteConfig['security']> = [];
  const responses = { ...config.responses };
  if (n.who !== 'anyone') {
    security.push({ sessionCookie: [] }, { sessionBearer: [] });
    if (n.token !== 'never') security.push({ accessToken: [] });
    if (n.link) security.push({ signedLinkQuery: [] }, { signedLinkHeader: [] });
    if (n.sessionInUrl) security.push({ legacySessionQuery: [] });
    if (n.link && responses[401] === errors[401]) responses[401] = badLink;
    responses[401] ??= n.link ? badLink : errors[401];
    if (n.who === 'owner' || n.token !== 'read' || config.method !== 'get')
      responses[403] ??= forbidden;
  }
  if (config.path !== '/status') responses[426] ??= appTooOld;
  return {
    security,
    ...(n.mark ? { parameters: [...(config.parameters ?? []), agreedHeader] } : {}),
    'x-carrel': { peopleOnly: false, ...config['x-carrel'], access: n },
    responses,
  };
}
