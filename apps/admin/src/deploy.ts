/**
 * `admin deploy`: start a deploy through the hosting platform's deploy webhook and wait until the
 * server has restarted. The webhook URL (CARREL_DEPLOY_WEBHOOK) only starts a deploy of this app,
 * so it is the one deploy credential kept on the developer's machine. It is never printed.
 *
 * The request looks like a GitHub push to the deploy branch, which is what Dokploy's webhook
 * expects (it checks the branch and shows the commit message in its deployment list).
 */
import { execFileSync } from 'node:child_process';
import type { Job, StatusResponse } from '@carrel/client';

export interface Commit {
  sha: string;
  subject: string;
  /** Local commits on the current branch that aren't on the remote branch (not deployed). */
  unpushed: number;
}

export interface DeployDeps {
  status: () => Promise<StatusResponse>;
  activeJobs: () => Promise<Job[]>;
  commit: (branch: string) => Commit | null;
  fetch: typeof fetch;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
  progress: (line: string) => void;
}

export interface DeployOptions {
  webhook: string;
  branch: string;
  force: boolean;
  wait: boolean;
  /** How long to wait for the restart (default 20 minutes). */
  timeoutMs?: number;
  pollMs?: number;
}

export interface DeployResult {
  commit: Commit | null;
  started: string;
  status: StatusResponse | null;
  waitedMs: number;
}

export class DeployError extends Error {}

/** The webhook's host, for messages (the path holds the token). */
export function webhookHost(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return 'the deploy webhook';
  }
}

/** The tip of origin/<branch> after a fetch, and how many local commits aren't pushed. */
export function gitCommit(branch: string): Commit | null {
  const git = (...args: string[]) =>
    execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  try {
    git('fetch', '--quiet', 'origin', branch);
    const [sha, subject] = git('log', '-1', '--format=%H%x00%s', `origin/${branch}`).split('\0');
    const unpushed = Number(git('rev-list', '--count', `origin/${branch}..HEAD`)) || 0;
    return sha ? { sha, subject: subject ?? '', unpushed } : null;
  } catch {
    return null;
  }
}

export function formatDuration(ms: number): string {
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${s % 60} s`;
}

export async function deploy(opts: DeployOptions, deps: DeployDeps): Promise<DeployResult> {
  const host = webhookHost(opts.webhook);
  const commit = deps.commit(opts.branch);
  if (commit) {
    deps.progress(`Deploying ${opts.branch} at ${commit.sha.slice(0, 7)} "${commit.subject}"`);
    if (commit.unpushed)
      deps.progress(
        `Note: ${commit.unpushed} local commit${commit.unpushed === 1 ? ' is' : 's are'} not on GitHub and won't be deployed.`,
      );
  } else {
    deps.progress(`Deploying ${opts.branch} as it is on GitHub (couldn't read it with git).`);
  }

  const jobs = await deps.activeJobs();
  if (jobs.length && !opts.force) {
    throw new DeployError(
      `${jobs.length} job${jobs.length === 1 ? ' is' : 's are'} running (${jobs
        .map((j) => `${j.id.slice(0, 8)} ${j.kind}`)
        .join(
          ', ',
        )}). A deploy restarts the worker; narrations resume from their last checkpoint, ` +
        `scans start again. Wait, or run again with --force.`,
    );
  }

  const before = await deps.status().catch(() => null);
  const body: Record<string, unknown> = { ref: `refs/heads/${opts.branch}` };
  if (commit) {
    body.after = commit.sha;
    body.head_commit = { id: commit.sha, message: commit.subject };
  }
  let res: Response;
  try {
    res = await deps.fetch(opts.webhook, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-github-event': 'push' },
      body: JSON.stringify(body),
    });
  } catch (e) {
    throw new DeployError(`Can't reach ${host}: ${(e as Error).message}`);
  }
  const text = await res.text();
  let message = text.trim();
  try {
    const parsed = (JSON.parse(text) as { message?: unknown }).message;
    if (typeof parsed === 'string') message = parsed;
  } catch {
    /* plain text */
  }
  if (!res.ok) {
    const hint = /disabled/i.test(message)
      ? ' Turn on automatic deployments for the app in the hosting platform; the webhook only works then.'
      : '';
    throw new DeployError(`${host} refused the deploy (${res.status}): ${message}.${hint}`);
  }
  deps.progress(`Deploy started: ${message || 'ok'}.`);
  if (!opts.wait) return { commit, started: message, status: null, waitedMs: 0 };

  // Wait for the server to come back as a new process: its startedAt changes. Servers that don't
  // report startedAt yet count as restarted once they've gone away and answered again.
  const start = deps.now();
  const deadline = start + (opts.timeoutMs ?? 20 * 60_000);
  const poll = opts.pollMs ?? 3000;
  deps.progress('Waiting for the server to restart…');
  let wentDown = false;
  while (deps.now() < deadline) {
    await deps.sleep(poll);
    let s: StatusResponse;
    try {
      s = await deps.status();
    } catch {
      if (!wentDown) deps.progress('The server is restarting…');
      wentDown = true;
      continue;
    }
    const restarted = before?.startedAt
      ? s.startedAt !== undefined && s.startedAt !== before.startedAt
      : wentDown || s.startedAt !== undefined;
    if (restarted) return { commit, started: message, status: s, waitedMs: deps.now() - start };
  }
  throw new DeployError(
    `The deploy started, but the server hadn't restarted after ${formatDuration(deps.now() - start)}. ` +
      `Check the deployment log in the hosting platform.`,
  );
}
