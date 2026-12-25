/**
 * A route that only passes on to a service. It says what every route says (who may use it, whether it only
 * reads, what it takes and answers), and `run` gets what the request holds, already checked. It answers 200.
 * It's for someone signed in. A route for anyone, or one that does more, like setting a header or writing to
 * the log, is written out with `route` (needs.ts).
 */
import type { RouteConfig, z } from '@hono/zod-openapi';
import type { Context } from 'hono';
import type { PersonCtx } from '../services/context.js';
import { ctxOf, type AppEnv, type newRouter } from './common.js';
import { route, type Needs } from './needs.js';
import type { OperationDetails } from './openapi.js';

type Method = 'get' | 'post' | 'put' | 'patch' | 'delete';
type Json<S> = { content: { 'application/json': { schema: S } } };
type Of<S> = S extends z.ZodType ? z.output<S> : undefined;

/** The path, query and body of a request, as the schemas in `request` have checked them. */
interface Input<R> {
  param: R extends { params: infer S } ? Of<S> : undefined;
  query: R extends { query: infer S } ? Of<S> : undefined;
  json: R extends { body: Json<infer S> } ? Of<S> : undefined;
}

/** What `createRoute` takes, without the method and path, and what to do. All that a route says is in here. */
interface Config<R, A> {
  operationId: string;
  summary: string;
  'x-carrel': OperationDetails;
  tags: string[];
  description?: string;
  request?: R;
  responses: RouteConfig['responses'] & { 200: Json<A> };
  run: (ctx: PersonCtx, input: Input<R>, c: Context<AppEnv>) => Promise<NoInfer<Of<A>>>;
}

export function thin<R extends RouteConfig['request'], A extends z.ZodType>(
  router: ReturnType<typeof newRouter>,
  needs: Needs,
  at: `${Method} /${string}`,
  { run, ...config }: Config<R, A>,
) {
  const [method, path] = at.split(' ') as [Method, string];
  const spec: RouteConfig = route(needs, { method, path, ...config });
  router.openapi(spec, async (c: Context<AppEnv>) => {
    const input = {
      param: c.req.valid('param' as never),
      query: c.req.valid('query' as never),
      json: c.req.valid('json' as never),
    } as Input<R>;
    const answer = await run(ctxOf(c), input, c);
    return c.json(answer as object | null, 200);
  });
}

/** For a service that has nothing to say when it's done. */
export async function okAfter(work: Promise<unknown>) {
  await work;
  return { ok: true as const };
}
