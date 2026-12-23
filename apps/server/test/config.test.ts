import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vite-plus/test';
import { loadConfig, secretProblem } from '../src/config.js';

const server = path.resolve(import.meta.dirname, '..');

describe('SESSION_SECRET', () => {
  const example = /^SESSION_SECRET=(.*)$/m.exec(
    readFileSync(path.join(server, '../../.env.example'), 'utf8'),
  )![1]!;

  it('may not be the one from .env.example, except in development', () => {
    expect(secretProblem({ SESSION_SECRET: example })?.refuse).toBe(true);
    expect(secretProblem({ SESSION_SECRET: example, NODE_ENV: 'production' })?.refuse).toBe(true);
    expect(secretProblem({ SESSION_SECRET: example, NODE_ENV: 'development' })?.refuse).toBe(false);
  });

  it('is only warned about when it is short', () => {
    expect(secretProblem({ SESSION_SECRET: 'hunter2' })).toMatchObject({ refuse: false });
    expect(secretProblem({ SESSION_SECRET: 'a'.repeat(32) })).toBeNull();
    expect(secretProblem({})).toBeNull();
    // An empty one is no secret, so it counts as not set.
    expect(loadConfig({ SESSION_SECRET: '' }).sessionSecret).toHaveLength(64);
  });

  it('stops the server from starting, and says how to make one', async () => {
    const { code, stderr } = await new Promise<{ code: unknown; stderr: string }>((resolve) =>
      execFile(
        process.execPath,
        ['--import', 'vite-plus/register', 'src/index.ts', 'server'],
        {
          cwd: server,
          // Nothing listens there: it has to stop before it looks for the database.
          env: {
            ...process.env,
            NODE_ENV: '',
            SESSION_SECRET: example,
            DATABASE_URL: 'postgres://127.0.0.1:1/x',
          },
          timeout: 20_000,
        },
        (e, _out, stderr) => resolve({ code: e?.code, stderr }),
      ),
    );
    expect(code).toBe(1);
    expect(stderr).toContain('openssl rand -hex 32');
  });
});
