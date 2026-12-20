/**
 * Starts a throwaway Postgres (pgvector/pgvector:pg17) with docker or podman for the API smoke test,
 * unless TEST_DATABASE_URL is set. The container is removed afterwards.
 */
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:net';
import postgres from 'postgres';
import type { TestProject } from 'vite-plus/test/node';

declare module 'vitest' {
  export interface ProvidedContext {
    dbUrl: string;
  }
}

function runtime(): string {
  for (const bin of [process.env.CONTAINER_RUNTIME, 'docker', 'podman'].filter(
    Boolean,
  ) as string[]) {
    try {
      execFileSync(bin, ['info'], { stdio: 'ignore', timeout: 20_000 });
      return bin;
    } catch {
      /* try next */
    }
  }
  throw new Error('Set TEST_DATABASE_URL or make docker/podman available for the API smoke test.');
}

function portFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const s = createServer();
    s.once('error', () => resolve(false));
    s.listen(port, '127.0.0.1', () => s.close(() => resolve(true)));
  });
}

async function waitReady(url: string) {
  const deadline = Date.now() + 120_000;
  let okCount = 0;
  while (Date.now() < deadline) {
    const sql = postgres(url, { max: 1, connect_timeout: 3, onnotice: () => {} });
    try {
      await sql`select 1`;
      okCount++;
      // the image restarts once after initdb; require two successes a moment apart
      if (okCount >= 2) return;
    } catch {
      okCount = 0;
    } finally {
      await sql.end({ timeout: 1 }).catch(() => {});
    }
    await new Promise((r) => setTimeout(r, 1500));
  }
  throw new Error('Test Postgres did not become ready');
}

export default async function setup(project: TestProject) {
  if (process.env.TEST_DATABASE_URL) {
    project.provide('dbUrl', process.env.TEST_DATABASE_URL);
    return;
  }
  const bin = runtime();
  let port = 55433;
  while (!(await portFree(port)) && port < 55499) port++;
  const name = `carrel-dev-test-pg-${process.pid}`;
  execFileSync(
    bin,
    [
      'run',
      '-d',
      '--rm',
      '--name',
      name,
      '-e',
      'POSTGRES_USER=carrel',
      '-e',
      'POSTGRES_PASSWORD=carrel',
      '-e',
      'POSTGRES_DB=carrel_test',
      '-p',
      `127.0.0.1:${port}:5432`,
      'docker.io/pgvector/pgvector:pg17',
    ],
    { stdio: 'ignore', timeout: 300_000 },
  );
  const url = `postgres://carrel:carrel@127.0.0.1:${port}/carrel_test`;
  try {
    await waitReady(url);
  } catch (e) {
    execFileSync(bin, ['rm', '-f', name], { stdio: 'ignore' });
    throw e;
  }
  project.provide('dbUrl', url);
  return () => {
    try {
      execFileSync(bin, ['rm', '-f', name], { stdio: 'ignore', timeout: 60_000 });
    } catch {
      /* ignore */
    }
  };
}
