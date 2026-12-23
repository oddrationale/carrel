/**
 * Starts a throwaway Postgres (pgvector/pgvector:pg17) with docker or podman for the API smoke test,
 * unless TEST_DATABASE_URL is set. The container is removed afterwards.
 */
import { execFileSync } from 'node:child_process';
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

async function waitReady(url: string) {
  const deadline = Date.now() + 120_000;
  let okCount = 0;
  while (Date.now() < deadline) {
    const sql = postgres(url, { max: 1, connect_timeout: 3, onnotice: () => {} });
    try {
      await sql`select 1`;
      okCount++;
      // two in a row, a moment apart, in case the image is still restarting after initdb
      if (okCount >= 2) return;
    } catch {
      okCount = 0;
    } finally {
      await sql.end({ timeout: 1 }).catch(() => {});
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error('Test Postgres did not become ready');
}

export default async function setup(project: TestProject) {
  if (process.env.TEST_DATABASE_URL) {
    project.provide('dbUrl', process.env.TEST_DATABASE_URL);
    return;
  }
  const bin = runtime();
  const name = `carrel-dev-test-pg-${process.pid}`;
  const args = ['run', '-d', '--rm', '--name', name];
  args.push('-e', 'POSTGRES_USER=carrel', '-e', 'POSTGRES_PASSWORD=carrel');
  args.push('-e', 'POSTGRES_DB=carrel_test');
  // The runtime picks a free port, so test runs in several worktrees never race for one.
  args.push('-p', '127.0.0.1::5432');
  // Ends itself after half an hour, in case this process is killed before it can remove it.
  args.push('--entrypoint', 'timeout', 'docker.io/pgvector/pgvector:pg17');
  args.push('30m', 'docker-entrypoint.sh', 'postgres');
  // Nobody needs this data after a crash, so don't wait for the disk.
  args.push('-c', 'fsync=off', '-c', 'synchronous_commit=off', '-c', 'full_page_writes=off');
  execFileSync(bin, args, { stdio: ['ignore', 'ignore', 'inherit'], timeout: 300_000 });
  const port = execFileSync(bin, ['port', name, '5432/tcp'], { encoding: 'utf8' })
    .split('\n')[0]!
    .split(':')
    .at(-1)!;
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
