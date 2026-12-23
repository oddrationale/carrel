import { OpenAPIHono, z } from '@hono/zod-openapi';
import { ApiErrorBody } from '@carrel/shared';
import type { Context } from 'hono';
import type { PersonCtx } from '../services/context.js';
import type { TokenIdentity } from '../services/tokens.js';

export interface AuthUser {
  id: string;
  name: string;
  email: string;
}

export type AppEnv = {
  Variables: {
    user: AuthUser;
    /** The process, working for whoever made the request. Read it with `ctxOf`. */
    ctx: PersonCtx;
    sessionId: string;
    token: string;
    /** Set when the request came with an access token or a file link instead of a session. */
    accessToken?: TokenIdentity;
  };
};

export const json = <T extends z.ZodType>(schema: T, description = 'OK') => ({
  content: { 'application/json': { schema } },
  description,
});

export const errors = {
  400: json(ApiErrorBody, 'Invalid request'),
  401: json(ApiErrorBody, 'Not signed in'),
  404: json(ApiErrorBody, 'Not found'),
} as const;

export const bodyOf = <T extends z.ZodType>(schema: T) => ({
  body: { content: { 'application/json': { schema } }, required: true },
});

export const optionalBodyOf = <T extends z.ZodType>(schema: T) => ({
  body: { content: { 'application/json': { schema } }, required: false },
});

export const IdParam = z.object({ id: z.string().uuid() });

export function newRouter() {
  return new OpenAPIHono<AppEnv>({
    defaultHook: (result, c) => {
      if (!result.success) {
        const issues = result.error.issues
          .slice(0, 5)
          .map((i) => `${i.path.join('.') || 'body'}: ${i.message}`)
          .join('; ');
        return c.json(
          { error: { code: 'invalid_request', message: issues || 'Invalid request.' } },
          400,
        );
      }
    },
  });
}

/** For whom a request is answered. Every route that isn't for anyone has this. */
export function ctxOf(c: Context<AppEnv>): PersonCtx {
  const ctx = c.get('ctx') as PersonCtx | undefined;
  if (!ctx) throw new Error(`${c.req.path} is open to anyone, so it has no viewer.`);
  return ctx;
}
