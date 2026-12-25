/** For the tests of the skills: a server that their scripts can reach, with its owner signed in. */
import { rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { serve } from '@hono/node-server';
import { createApp } from '../src/api/app.js';
import { loadConfig } from '../src/config.js';
import { connect } from '../src/db/index.js';
import type { AppCtx } from '../src/services/context.js';
import { runScan } from '../src/worker/index.js';
import type { ownDatabase } from './database.js';
import { system } from './people.js';

/** What is in `root/sources` is imported. `call` takes a path under `/api/v1`. */
export async function startSkillServer(own: ReturnType<typeof ownDatabase>, root: string) {
  await own.create();
  const config = {
    ...loadConfig({}),
    databaseUrl: own.url,
    libraryDir: path.join(root, 'library'),
    sourcesDir: path.join(root, 'sources'),
    webDir: path.join(root, 'no-web'),
    readerDir: path.join(root, 'no-reader'),
    backupDir: path.join(root, 'backups'),
    uploadDir: path.join(root, 'uploads'),
    autoSource: true,
  };
  const db = connect(own.url, { max: 4 });
  const ctx: AppCtx = { sql: db.sql, config, enqueue: async () => 'id' };
  const app = createApp(ctx);
  let server!: ReturnType<typeof serve>;
  await new Promise<void>((r) => {
    server = serve({ fetch: app.fetch, port: 0, hostname: '127.0.0.1' }, () => r());
  });
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  config.publicUrl = origin;

  let session = '';
  const call = async (method: string, url: string, body?: unknown) => {
    const res = await fetch(`${origin}/api/v1${url}`, {
      method,
      headers: {
        ...(session ? { authorization: `Bearer ${session}` } : {}),
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    return { status: res.status, json: (await res.json().catch(() => null)) as any };
  };
  const owner = { email: 'o@example.com', password: 'a-long-password' };
  await call('POST', '/setup', { name: 'Owner', code: ctx.setupCode, ...owner });
  session = (await call('POST', '/auth/login', { ...owner, kind: 'device' })).json.token;
  await runScan(system(ctx), null, (await call('GET', '/sources')).json[0].id);

  return {
    ctx,
    origin,
    call,
    async close() {
      server.close();
      await db.close();
      await own.drop();
      rmSync(root, { recursive: true, force: true });
    },
  };
}
