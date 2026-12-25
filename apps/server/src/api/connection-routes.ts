import { z } from '@hono/zod-openapi';
import {
  AccessTokensResponse,
  ApiErrorBody,
  ConnectionsResponse,
  CreateAccessTokenRequest,
  CreateAccessTokenResponse,
  OkResponse,
  TokenActivityResponse,
} from '@carrel/shared';
import type { AppCtx } from '../services/context.js';
import { IN_APP, rawGet, READ, route } from './needs.js';
import { bodyOf, errors, IdParam, json, newRouter, ctxOf } from './common.js';
import {
  createAccessToken,
  listAccessTokens,
  listActivity,
  revokeAccessToken,
} from '../services/tokens.js';
import { mcpUrlOf, oauthAvailable } from '../services/oauth.js';
import { listSkills, skillsZip } from '../services/skills.js';

/** Connections: access tokens for outside agents, what they did, and the skills they can use. */
export function connectionRoutes(app: AppCtx) {
  const r = newRouter();

  r.openapi(
    route(READ, {
      method: 'get',
      path: '/connections',
      operationId: 'getConnectionInfo',
      summary: 'Get the MCP address, sign-in options and available skills',
      'x-carrel': { effect: 'read', idempotent: true },
      tags: ['connections'],
      description: 'The MCP address and the skills this server offers.',
      responses: { 200: json(ConnectionsResponse), 401: errors[401] },
    }),
    async (c) =>
      c.json(
        {
          mcpUrl: mcpUrlOf(app),
          skills: await listSkills(app),
          skillsUrl: '/api/v1/skills.zip',
          signIn: oauthAvailable(app),
        },
        200,
      ),
  );

  r.openapi(
    route(IN_APP, {
      method: 'get',
      path: '/access-tokens',
      operationId: 'listAccessTokens',
      summary: 'List access tokens and connected apps',
      'x-carrel': { effect: 'read', idempotent: true },
      tags: ['connections'],
      responses: { 200: json(AccessTokensResponse), 401: errors[401] },
    }),
    async (c) => c.json({ items: await listAccessTokens(ctxOf(c)) }, 200),
  );

  r.openapi(
    route(IN_APP, {
      method: 'post',
      path: '/access-tokens',
      operationId: 'createAccessToken',
      summary: 'Make an access token for an agent or script',
      'x-carrel': {
        effect: 'add',
        idempotent: false,
        peopleOnly: 'Gives an agent or script access.',
      },
      tags: ['connections'],
      description: 'Make a token for an agent or a script. The token is only returned here, once.',
      request: bodyOf(CreateAccessTokenRequest),
      responses: {
        201: json(CreateAccessTokenResponse, 'Made'),
        409: json(ApiErrorBody, 'Revoke an unused connection before adding another (`too_many`).'),
        ...errors,
      },
    }),
    async (c) => {
      c.header('Cache-Control', 'no-store');
      return c.json(await createAccessToken(ctxOf(c), c.req.valid('json')), 201);
    },
  );

  r.openapi(
    route(IN_APP, {
      method: 'get',
      path: '/access-tokens/activity',
      operationId: 'listAgentActivity',
      summary: 'List recent changes made by agents',
      'x-carrel': { effect: 'read', idempotent: true },
      tags: ['connections'],
      description: 'What agents changed with a token, newest first (kept for 90 days).',
      responses: { 200: json(TokenActivityResponse), 401: errors[401] },
    }),
    async (c) => c.json({ items: await listActivity(ctxOf(c)) }, 200),
  );

  r.openapi(
    route(IN_APP, {
      method: 'delete',
      path: '/access-tokens/{id}',
      operationId: 'revokeAccessToken',
      summary: 'Revoke an access token or disconnect an app',
      'x-carrel': {
        effect: 'delete',
        idempotent: true,
        peopleOnly: 'Ends access for an agent or app.',
      },
      tags: ['connections'],
      description:
        'Revoke a token or an app’s connection. It and every file link made with it stop working at once.',
      request: { params: IdParam },
      responses: { 200: json(OkResponse), ...errors },
    }),
    async (c) => {
      await revokeAccessToken(ctxOf(c), c.req.valid('param').id);
      return c.json({ ok: true as const }, 200);
    },
  );

  rawGet(
    r,
    { ...READ, link: 'skills' },
    {
      method: 'get',
      path: '/skills.zip',
      operationId: 'downloadSkills',
      summary: 'Download the server’s agent skills as a zip file',
      'x-carrel': { effect: 'read', idempotent: true },
      tags: ['connections'],
      description:
        'The skill folders as a zip, for agents that load skills from disk. get_download_links (MCP) gives a link to it that needs no token.',
      request: { query: z.object({ k: z.string().optional() }) },
      responses: {
        200: { description: 'Zip', content: { 'application/zip': { schema: z.string() } } },
        401: errors[401],
      },
    },
    async (c) => {
      c.header('Content-Type', 'application/zip');
      c.header('Content-Disposition', 'attachment; filename="carrel-skills.zip"');
      c.header('Cache-Control', 'private, no-cache');
      return c.body(await skillsZip(app));
    },
  );

  return r;
}
