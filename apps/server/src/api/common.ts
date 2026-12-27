import { OpenAPIHono, z } from '@hono/zod-openapi';
import { AGREED_HEADER, ApiErrorBody } from '@carrel/shared';
import type { Context } from 'hono';
import type { PersonCtx, Role } from '../services/context.js';
import type { Credential } from '../services/open-streams.js';
import type { TokenIdentity } from '../services/tokens.js';

export interface AuthUser {
  id: string;
  name: string;
  email: string;
  role: Role;
}

export type AppEnv = {
  Variables: {
    user: AuthUser;
    /** The process, working for whoever made the request. Read it with `ctxOf`. */
    ctx: PersonCtx;
    /** What the request came with, for what takes longer than checking it once: see `whileSignedIn`. */
    credential?: Credential;
    sessionId: string;
    token: string;
    /** Set when the request came with an access token or a file link instead of a session. */
    accessToken?: TokenIdentity;
  };
};

export const COOKIE_NAME = 'carrel_session';
export const LINK_HEADER = 'X-Carrel-Link';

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

/** (An id may come in capitals. The database gives them without, and they are compared.) */
export const IdParam = z.object({ id: z.string().uuid().toLowerCase() });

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

/** The mark of what the person agreed to, for a route that needs one (`WRITE_AGREED`). */
export const markOf = (c: Context<AppEnv>): string | undefined => c.req.header(AGREED_HEADER);

/** Whether an agent or a script asks, with an access token, and not the person in the app. */
export const byAgent = (c: Context<AppEnv>): boolean => !!c.get('accessToken');

/**
 * A file in the request, for as long as whoever sends it is still signed in. When the work refuses it without reading,
 * it's let go of here.
 */
export async function withFile<T>(
  c: Context<any>,
  work: (body: ReadableStream<Uint8Array> | null) => Promise<T>,
): Promise<T> {
  const body = c.req.raw.body && whileSignedIn(c, c.req.raw.body);
  try {
    return await work(body);
  } finally {
    // (Once someone reads it, it's theirs to stop.)
    if (body && !body.locked) await body.cancel().catch(() => {});
  }
}

/** What is sent or received for as long as whoever asked is still signed in (services/open-streams.ts). */
export function whileSignedIn(
  c: Context<any>,
  body: ReadableStream<Uint8Array>,
  chat = false,
): ReadableStream<Uint8Array> {
  const who = (c as Context<AppEnv>).get('credential');
  // (The web app's own files are for anyone.)
  return who ? ctxOf(c).streams!.hold(who, body, chat) : body;
}
