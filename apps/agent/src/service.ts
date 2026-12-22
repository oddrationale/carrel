/**
 * The agent service: a small HTTP server that only Carrel's own server talks to. A run is a POST
 * that answers with one JSON event per line; closing the request stops the run.
 */
import { timingSafeEqual } from 'node:crypto';
import { serve } from '@hono/node-server';
import { Hono } from 'hono';
import { stream } from 'hono/streaming';
import { StoreBackend } from 'deepagents';
import { memoryNamespace } from './agent.js';
import { RunRequest, serviceKey } from './protocol.js';
import type { RuntimeProfile } from './profile.js';
import { runLibrarian } from './run.js';

/** An empty line now and then, so nothing between the two gives up on a model that thinks for long. */
const KEEP_ALIVE_MS = 15_000;

const same = (a: string, b: string) => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

export function agentApp(profile: RuntimeProfile, key: string) {
  const app = new Hono();
  app.get('/healthz', (c) => c.json({ ok: true, profile: profile.name }));
  app.use('*', async (c, next) => {
    if (!same(c.req.header('authorization') ?? '', `Bearer ${key}`))
      return c.json({ error: 'unauthorized' }, 401);
    await next();
  });

  app.post('/runs', async (c) => {
    const body = RunRequest.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: body.error.message }, 400);
    const stop = new AbortController();
    c.header('content-type', 'application/x-ndjson');
    return stream(c, async (out) => {
      out.onAbort(() => stop.abort());
      const alive = setInterval(() => void out.write('\n').catch(() => {}), KEEP_ALIVE_MS);
      try {
        for await (const event of runLibrarian(body.data, profile, stop.signal))
          if (!stop.signal.aborted) await out.write(`${JSON.stringify(event)}\n`);
      } finally {
        clearInterval(alive);
      }
    });
  });

  app.delete('/threads/:id', async (c) => {
    await profile.deleteThread(c.req.param('id'));
    return c.json({ ok: true });
  });

  const memory = (userId: string) =>
    new StoreBackend({ store: profile.store, namespace: memoryNamespace(userId) });
  app.get('/memory/:user', async (c) => {
    const kept = await memory(c.req.param('user')).read('/AGENTS.md');
    return c.json({ text: !kept.error && typeof kept.content === 'string' ? kept.content : '' });
  });
  app.delete('/memory/:user', async (c) => {
    const ns = memoryNamespace(c.req.param('user'));
    for (const item of await profile.store.search(ns, { limit: 1000 }))
      await profile.store.delete(item.namespace, item.key);
    return c.json({ ok: true });
  });
  return app;
}

export function startService(opts: {
  profile: RuntimeProfile;
  sessionSecret: string;
  port: number;
  hostname?: string;
}): Promise<{ port: number; close(): Promise<void> }> {
  const app = agentApp(opts.profile, serviceKey(opts.sessionSecret));
  return new Promise((resolve) => {
    const server = serve(
      { fetch: app.fetch, port: opts.port, hostname: opts.hostname ?? '0.0.0.0' },
      (info) =>
        resolve({
          port: info.port,
          close: () =>
            new Promise<void>((done) => {
              server.close(() => done());
              setTimeout(done, 3000).unref();
            }),
        }),
    );
  });
}
