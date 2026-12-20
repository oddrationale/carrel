import { OpenAPIHono, z } from '@hono/zod-openapi';
import { ApiErrorBody } from '@carrel/shared';
import type { Ctx } from '../services/context.js';

export interface AuthUser {
  id: string;
  name: string;
  email: string;
}

export type AppEnv = {
  Variables: {
    user: AuthUser;
    sessionId: string;
    token: string;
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

export type RouterFactory = (ctx: Ctx) => OpenAPIHono<AppEnv>;
