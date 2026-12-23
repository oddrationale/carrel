import { describe, expect, it } from 'vite-plus/test';
import type { Backup, Job, StatusResponse } from '@carrel/client';
import { DeployError, deploy, webhookHost, type DeployDeps } from '../src/deploy.js';

const WEBHOOK = 'https://host.example/api/deploy/compose/fake-secret-token';

const status = (startedAt?: string): StatusResponse => ({
  setupNeeded: false,
  version: '0.1.0',
  serverName: 'Carrel',
  ...(startedAt ? { startedAt } : {}),
});

/**
 * Fake platform and server. `timeline` is what GET /status returns on each poll after the webhook
 * was called ('down' throws, like a proxy answering 502 while the containers restart).
 */
function fakes(opts: {
  before?: StatusResponse;
  timeline?: (StatusResponse | 'down')[];
  jobs?: Job[];
  backups?: Backup[];
  offsite?: boolean;
  webhook?: { status: number; body: string };
}) {
  const lines: string[] = [];
  const posts: { url: string; headers: Headers; body: unknown }[] = [];
  let clock = 0;
  let called = false;
  let poll = 0;
  const deps: DeployDeps = {
    status: async () => {
      if (!called) return opts.before ?? status('2026-12-20T10:00:00.000Z');
      const next = opts.timeline?.[Math.min(poll++, (opts.timeline?.length ?? 1) - 1)];
      if (!next || next === 'down') throw new Error('502 Bad Gateway');
      return next;
    },
    activeJobs: async () => opts.jobs ?? [],
    backups: async () => ({ items: opts.backups ?? [], offsite: opts.offsite ?? false }),
    commit: () => ({ sha: 'abc1234def5678', subject: 'Fix the player' }),
    fetch: (async (input: string | URL | Request, init?: RequestInit) => {
      called = true;
      posts.push({
        url: input instanceof Request ? input.url : input.toString(),
        headers: new Headers(init?.headers),
        body: JSON.parse(typeof init?.body === 'string' ? init.body : '{}'),
      });
      const w = opts.webhook ?? { status: 200, body: '{"message":"Deployment queued"}' };
      return new Response(w.body, { status: w.status });
    }) as typeof fetch,
    sleep: async (ms) => {
      clock += ms;
    },
    now: () => clock,
    progress: (l) => lines.push(l),
  };
  return { deps, lines, posts };
}

const options = { webhook: WEBHOOK, branch: 'main', force: false, wait: true, pollMs: 1000 };

describe('deploy', () => {
  it('posts a push to the branch and waits until the server reports a new start', async () => {
    const f = fakes({
      timeline: [
        status('2026-12-20T10:00:00.000Z'), // still building
        'down',
        status('2026-12-20T10:03:00.000Z'),
      ],
    });
    const r = await deploy(options, f.deps);
    expect(f.posts).toHaveLength(1);
    expect(f.posts[0]!.url).toBe(WEBHOOK);
    expect(f.posts[0]!.headers.get('x-github-event')).toBe('push');
    expect(f.posts[0]!.body).toEqual({
      ref: 'refs/heads/main',
      after: 'abc1234def5678',
      head_commit: { id: 'abc1234def5678', message: 'Fix the player' },
    });
    expect(r.status?.startedAt).toBe('2026-12-20T10:03:00.000Z');
    expect(r.waitedMs).toBe(3000);
    expect(f.lines).toEqual([
      'Deploying main at abc1234 "Fix the player"',
      'Deploy started: Deployment queued.',
      'Waiting for the server to restart…',
      'The server is restarting…',
    ]);
  });

  it('counts a server without startedAt as restarted once it went away and came back', async () => {
    const f = fakes({ before: status(), timeline: [status(), 'down', 'down', status()] });
    const r = await deploy(options, f.deps);
    expect(r.waitedMs).toBe(4000);
  });

  it('refuses while a backup is being made, but not because of one that was cut off long ago', async () => {
    const backup = (status: string, at: number) =>
      ({ status, createdAt: new Date(at).toISOString() }) as Backup;
    const f = fakes({ backups: [backup('running', 0)] });
    await expect(deploy({ ...options, wait: false }, f.deps)).rejects.toThrow('A backup is being');
    expect(f.posts).toHaveLength(0);
    await deploy({ ...options, wait: false, force: true }, f.deps);
    expect(f.posts).toHaveLength(1);
    const old = fakes({ backups: [backup('running', -7 * 3_600_000), backup('done', 0)] });
    await deploy({ ...options, wait: false }, old.deps);
    expect(old.posts).toHaveLength(1);
  });

  it('refuses until the copy of a backup is in the bucket, or it is clear that it won’t be', async () => {
    const made = (minutesAgo: number, change: Partial<Backup> = {}) => {
      const at = new Date(-minutesAgo * 60_000).toISOString();
      return {
        status: 'done',
        createdAt: at,
        finishedAt: at,
        uploaded: false,
        ...change,
      } as Backup;
    };
    const posts = async (backup: Backup, offsite = true) => {
      const f = fakes({ backups: [backup], offsite });
      await deploy({ ...options, wait: false }, f.deps).catch(() => {});
      return f.posts.length;
    };
    expect(await posts(made(1))).toBe(0);
    expect(await posts(made(1), false)).toBe(1);
    expect(await posts(made(1, { uploaded: true }))).toBe(1);
    expect(await posts(made(1, { uploadError: 'no' }))).toBe(1);
    expect(await posts(made(11))).toBe(1);
  });

  it('refuses while jobs are running, before calling the webhook, unless forced', async () => {
    const job = { id: 'd827e7ea-0000', kind: 'import', status: 'running' } as Job;
    const f = fakes({ jobs: [job], timeline: [status('2026-12-20T11:00:00.000Z')] });
    await expect(deploy(options, f.deps)).rejects.toThrow(/1 job is running \(d827e7ea import\)/);
    expect(f.posts).toHaveLength(0);
    await deploy({ ...options, force: true }, f.deps);
    expect(f.posts).toHaveLength(1);
  });

  it('explains a refusal without printing the webhook token', async () => {
    const f = fakes({
      webhook: {
        status: 400,
        body: '{"message":"Automatic deployments are disabled for this compose"}',
      },
    });
    const err = await deploy(options, f.deps).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(DeployError);
    const msg = (err as Error).message;
    expect(msg).toMatch(/host\.example refused the deploy \(400\)/);
    expect(msg).toMatch(/Turn on automatic deployments/);
    expect(msg + f.lines.join('\n')).not.toContain('fake-secret-token');
  });

  it('stops on a branch mismatch even when the webhook returns 200', async () => {
    const f = fakes({ webhook: { status: 200, body: 'Branch Not Match' } });
    await expect(deploy({ ...options, wait: false }, f.deps)).rejects.toThrow('another branch');
  });

  it('gives up with a pointer to the platform when the server never restarts', async () => {
    const f = fakes({ timeline: [status('2026-12-20T10:00:00.000Z')] });
    await expect(deploy({ ...options, timeoutMs: 10_000 }, f.deps)).rejects.toThrow(
      /hadn't restarted after 10 s\. Check the deployment log/,
    );
  });

  it('returns once the deploy has started with --no-wait', async () => {
    const f = fakes({});
    const r = await deploy({ ...options, wait: false }, f.deps);
    expect(r.status).toBeNull();
    expect(f.lines.at(-1)).toBe('Deploy started: Deployment queued.');
  });

  it('shows only the host of the webhook', () => {
    expect(webhookHost(WEBHOOK)).toBe('host.example');
    expect(webhookHost('not a url')).toBe('the deploy webhook');
  });
});
