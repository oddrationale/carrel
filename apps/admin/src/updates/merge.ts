/**
 * Goes through Dependabot's open pull requests: merges the ones that may merge themselves and whose exact
 * commit passed CI, and labels the ones that wait for somebody, with the reasons in a comment.
 * Run by .github/workflows/updates.yml, always as main has it. By hand, to see what it would do:
 *   GH_TOKEN=$(gh auth token) node apps/admin/src/updates/merge.ts --dry-run
 */
import { appendFileSync } from 'node:fs';
import {
  ciState,
  commitTitle,
  notDependabots,
  reasonsToWait,
  type CiRun,
  type PullRequest,
} from './policy.ts';

const REPO = process.env.GITHUB_REPOSITORY || 'oddrationale/carrel';
const LABEL = 'updates: waiting';
const MARK = '<!-- carrel-updates -->';
const RETRY_AFTER_HOURS = 20;
const MAX_ATTEMPTS = 10;
const dryRun = process.argv.includes('--dry-run');

class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function api<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`https://api.github.com/repos/${REPO}${path}`, {
    method,
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${process.env.GH_TOKEN}`,
      'X-GitHub-Api-Version': '2022-11-28',
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await res.text();
  if (!res.ok)
    throw new HttpError(res.status, `${method} ${path}: ${res.status} ${text.slice(0, 300)}`);
  return (text ? JSON.parse(text) : undefined) as T;
}

/** Every page of a list. `key` is where the list is, when the answer is an object. */
async function all<T>(path: string, key?: string): Promise<T[]> {
  const out: T[] = [];
  for (let page = 1; ; page++) {
    const answer = await api<unknown>(
      'GET',
      `${path}${path.includes('?') ? '&' : '?'}per_page=100&page=${page}`,
    );
    const items = (key ? (answer as Record<string, unknown>)[key] : answer) as T[];
    out.push(...items);
    if (items.length < 100) return out;
  }
}

interface ApiPull {
  number: number;
  title: string;
  draft: boolean;
  user: { id: number } | null;
  head: { sha: string; ref: string; repo: { id: number } | null };
  base: { ref: string; repo: { id: number } };
  labels: { name: string }[];
}
interface ApiCommit {
  sha: string;
  author: { id: number } | null;
  committer: { login: string } | null;
  commit: { message: string; verification: { verified: boolean } };
}
interface ApiRun {
  id: number;
  head_sha: string;
  head_branch: string;
  head_repository: { id: number } | null;
  event: string;
  status: string;
  conclusion: string | null;
  run_attempt: number;
  updated_at: string;
}

const summary: string[] = [];
const say = (line: string) => {
  console.log(line);
  summary.push(`- ${line}`);
};

const facts = async (p: ApiPull): Promise<PullRequest> => ({
  authorId: p.user?.id ?? null,
  sameRepo: p.head.repo?.id === p.base.repo.id,
  branch: p.head.ref,
  base: p.base.ref,
  draft: p.draft,
  headSha: p.head.sha,
  commits: (await all<ApiCommit>(`/pulls/${p.number}/commits`)).map((c) => ({
    sha: c.sha,
    authorId: c.author?.id ?? null,
    committerLogin: c.committer?.login ?? null,
    verified: c.commit.verification.verified,
    message: c.commit.message,
  })),
  files: (
    await all<{ filename: string; status: string; patch?: string }>(`/pulls/${p.number}/files`)
  ).map((f) => ({ path: f.filename, status: f.status, ...(f.patch ? { patch: f.patch } : {}) })),
});

/** The newest CI run for this commit. ci.yml is named by its file, so another workflow called CI doesn't count. */
async function newestRun(p: ApiPull): Promise<{ run: ApiRun; facts: CiRun } | null> {
  const { workflow_runs: runs } = await api<{ workflow_runs: ApiRun[] }>(
    'GET',
    `/actions/workflows/ci.yml/runs?event=pull_request&head_sha=${p.head.sha}&per_page=1`,
  );
  const run = runs[0];
  if (!run) return null;
  const jobs = await all<CiRun['jobs'][number]>(
    `/actions/runs/${run.id}/jobs?filter=latest`,
    'jobs',
  );
  return {
    run,
    facts: {
      headSha: run.head_sha,
      event: run.event,
      sameRepo: run.head_repository?.id === p.base.repo.id,
      branch: run.head_branch,
      status: run.status,
      conclusion: run.conclusion,
      jobs,
    },
  };
}

/** Label it, and keep one comment with the reasons up to date. */
async function wait(p: ApiPull, reasons: string[]) {
  if (dryRun) return;
  if (!p.labels.some((l) => l.name === LABEL))
    await api('POST', `/issues/${p.number}/labels`, { labels: [LABEL] });
  const body = [
    MARK,
    'This update waits for somebody:',
    '',
    ...reasons.map((r) => `- ${r}`),
    '',
    'How to take it on: [Development → Dependency updates](https://github.com/oddrationale/carrel/wiki/Development#dependency-updates).',
  ].join('\n');
  const comments = await all<{ id: number; body: string; user: { login: string } | null }>(
    `/issues/${p.number}/comments`,
  );
  const mine = comments.find(
    (c) => c.user?.login === 'github-actions[bot]' && c.body.startsWith(MARK),
  );
  if (!mine) await api('POST', `/issues/${p.number}/comments`, { body });
  else if (mine.body !== body) await api('PATCH', `/issues/comments/${mine.id}`, { body });
}

async function handle(p: ApiPull): Promise<boolean> {
  const name = `#${p.number} ${p.title}`;
  const pr = await facts(p);
  const reasons = reasonsToWait(pr);
  if (reasons.length) {
    say(`${name}: waits: ${reasons.join('; ')}`);
    await wait(p, reasons);
    return false;
  }
  const newest = await newestRun(p);
  const ci = ciState(pr, newest?.facts ?? null);
  if (ci === 'none' || ci === 'running') {
    say(`${name}: may merge itself, once CI has passed`);
    return false;
  }
  if (ci === 'failed') {
    const run = newest!.run;
    // A security fix that is younger than the release-age week fails to install until it is old enough,
    // and a test may fail by chance: try again once a day.
    const hours = (Date.now() - Date.parse(run.updated_at)) / 3_600_000;
    const retry = hours > RETRY_AFTER_HOURS && run.run_attempt < MAX_ATTEMPTS;
    say(`${name}: CI didn't pass${retry ? ', trying it again' : ''}`);
    await wait(p, [
      `CI didn't pass. It is tried again once a day, and the update merges itself when it passes: a security fix is taken when it has been out for a week.`,
    ]);
    if (retry && !dryRun) await api('POST', `/actions/runs/${run.id}/rerun-failed-jobs`);
    return false;
  }
  if (dryRun) {
    say(`${name}: would merge ${p.head.sha}`);
    return false;
  }
  try {
    // `sha`: GitHub refuses if the branch has moved on from the commit that was tested.
    await api('PUT', `/pulls/${p.number}/merge`, {
      sha: p.head.sha,
      merge_method: 'squash',
      commit_title: commitTitle(pr, p.number),
    });
  } catch (e) {
    // 405: it conflicts with main now (Dependabot rebases it, and CI runs again). 409: the branch moved.
    if (!(e instanceof HttpError) || (e.status !== 405 && e.status !== 409)) throw e;
    say(`${name}: not merged this time: ${e.message}`);
    return false;
  }
  say(`${name}: merged ${p.head.sha}`);
  if (p.labels.some((l) => l.name === LABEL))
    await api('DELETE', `/issues/${p.number}/labels/${encodeURIComponent(LABEL)}`);
  await api('DELETE', `/git/refs/heads/${p.head.ref}`).catch((e: unknown) =>
    console.log(String(e)),
  );
  return true;
}

let merged = false;
let failed = false;
for (const p of await all<ApiPull>('/pulls?state=open&base=main&sort=created&direction=asc')) {
  const foreign = notDependabots({
    authorId: p.user?.id ?? null,
    sameRepo: p.head.repo?.id === p.base.repo.id,
    branch: p.head.ref,
    base: p.base.ref,
    draft: p.draft,
    headSha: p.head.sha,
    commits: [],
    files: [],
  });
  if (foreign) {
    console.log(`#${p.number}: left alone: ${foreign}`);
    continue;
  }
  try {
    merged = (await handle(p)) || merged;
  } catch (e) {
    failed = true;
    say(`#${p.number}: ${e instanceof Error ? e.message : String(e)}`);
  }
}
// A merge with a workflow's own token starts no workflows, so ask for CI on main and for the release notes.
if (merged)
  for (const workflow of ['ci.yml', 'release-please.yml'])
    await api('POST', `/actions/workflows/${workflow}/dispatches`, { ref: 'main' });
if (!summary.length) say('No open updates.');
if (process.env.GITHUB_STEP_SUMMARY)
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${summary.join('\n')}\n`);
if (failed) process.exitCode = 1;
