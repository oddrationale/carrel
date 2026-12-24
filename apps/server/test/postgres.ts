/**
 * A throwaway Postgres (pgvector/pgvector:pg17) in docker or podman, for tests and rehearsals.
 */
import { execFileSync } from 'node:child_process';
import postgres from 'postgres';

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
  throw new Error(
    'Set TEST_DATABASE_URL (for tests) or make docker/podman available to test with.',
  );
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

export interface ThrowawayPostgres {
  /** Of the database `carrel_test`; the user may make more */
  url: string;
  /** docker or podman, and the container's name, to run psql or pg_restore in it */
  bin: string;
  name: string;
  stop: () => void;
}

/** It ends itself after a while, in case this process is killed before it can remove it. */
export async function startPostgres(
  name: string,
  opts: { minutes?: number; settings?: string[]; inMemory?: boolean } = {},
): Promise<ThrowawayPostgres> {
  const bin = runtime();
  const args = ['run', '-d', '--rm', '--name', name];
  // For small throwaway data only: it must fit in memory.
  if (opts.inMemory) args.push('--tmpfs', '/var/lib/postgresql/data:rw,size=1g');
  args.push('-e', 'POSTGRES_USER=carrel', '-e', 'POSTGRES_PASSWORD=carrel');
  args.push('-e', 'POSTGRES_DB=carrel_test');
  // The runtime picks a free port, so test runs in several worktrees never race for one.
  args.push('-p', '127.0.0.1::5432');
  args.push('--entrypoint', 'timeout', 'docker.io/pgvector/pgvector:pg17');
  args.push(`${opts.minutes ?? 30}m`, 'docker-entrypoint.sh', 'postgres');
  // Nobody needs this data after a crash, so don't wait for the disk.
  args.push('-c', 'fsync=off', '-c', 'synchronous_commit=off', '-c', 'full_page_writes=off');
  // Keep the write-ahead log well inside that memory.
  if (opts.inMemory) args.push('-c', 'max_wal_size=256MB');
  for (const s of opts.settings ?? []) args.push('-c', s);
  // -v: the image keeps its data in a volume of its own, which `rm` otherwise leaves behind.
  const stop = () => {
    try {
      execFileSync(bin, ['rm', '-f', '-v', name], { stdio: 'ignore', timeout: 60_000 });
    } catch {
      /* ignore */
    }
  };
  let url: string;
  try {
    execFileSync(bin, args, { stdio: ['ignore', 'ignore', 'inherit'], timeout: 300_000 });
    const port = execFileSync(bin, ['port', name, '5432/tcp'], { encoding: 'utf8' })
      .split('\n')[0]!
      .split(':')
      .at(-1)!;
    url = `postgres://carrel:carrel@127.0.0.1:${port}/carrel_test`;
    await waitReady(url);
  } catch (e) {
    stop();
    throw e;
  }
  return { url, bin, name, stop };
}
