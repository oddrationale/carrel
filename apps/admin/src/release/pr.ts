/**
 * Whether a pull request may merge itself, and turning that on:
 *
 *   mise run pr:check -- 123            what is still missing
 *   mise run pr:check -- 123 --merge    …and when nothing is, let GitHub merge it as soon as CI is green
 *
 * GitHub itself insists on green CI, a good title and answered comments. This adds what GitHub can't know:
 * whether Codex has looked, and whether somebody looked closely at what is sensitive. It takes the author's
 * word for the deep review: everybody here works with the same account.
 */
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { gitHub, REPO, type GitHub } from './github.ts';
import { titleProblem } from './title.ts';

const CODEX = /^chatgpt-codex-connector(\[bot\])?$/;
/** How long to wait for Codex before going on without it. */
const PATIENCE_HOURS = 2;
export const LATER = 'review: later';
export const RED = 'main: red';

/** Who gets in, who sees what, files that move, the database, and what runs with our keys. */
export const SENSITIVE: { why: string; paths: string[] }[] = [
  {
    why: 'signing in',
    paths: [
      'apps/server/src/api/auth.ts',
      'apps/server/src/api/email-routes.ts',
      'apps/server/src/api/oauth-routes.ts',
      'apps/server/src/api/connection-routes.ts',
      'apps/server/src/lib/auth.ts',
      'apps/server/src/lib/client-address.ts',
      'apps/server/src/lib/known-browser.ts',
      'apps/server/src/lib/one-time-code.ts',
      'apps/server/src/lib/origin.ts',
      'apps/server/src/services/email-codes.ts',
      'apps/server/src/services/mail.ts',
      'apps/server/src/services/oauth-clients.ts',
      'apps/server/src/services/oauth.ts',
      'apps/server/src/services/sign-in.ts',
      'apps/server/src/services/tokens.ts',
    ],
  },
  {
    why: 'who may see and do what',
    paths: [
      'apps/server/src/api/needs.ts',
      'apps/server/src/mcp/env.ts',
      'apps/server/src/services/access.ts',
      'apps/server/src/services/keep-own.ts',
      'apps/server/src/services/people.ts',
      'apps/server/src/services/sharing.ts',
      'apps/server/src/services/system-viewer.ts',
    ],
  },
  {
    why: 'moving and deleting files',
    paths: [
      'apps/server/src/services/backups.ts',
      'apps/server/src/services/file-moves.ts',
      'apps/server/src/services/move-editions.ts',
      'apps/server/src/services/storage.ts',
      'apps/server/src/services/trash.ts',
      'apps/server/src/services/uploads.ts',
    ],
  },
  { why: 'the database', paths: ['apps/server/drizzle/', 'apps/server/src/db/'] },
  {
    why: 'building, merging and releasing',
    paths: [
      '.github/',
      'Dockerfile',
      'docker-compose.yml',
      'apps/admin/src/deploy.ts',
      'apps/admin/src/release/',
      'apps/admin/src/updates/',
      'apps/mobile/scripts/',
      'mise.toml',
      'release-please-config.json',
      'scripts/ci/',
    ],
  },
];

export const sensitiveIn = (files: string[]) =>
  SENSITIVE.filter((s) =>
    files.some((f) => s.paths.some((p) => (p.endsWith('/') ? f.startsWith(p) : f === p))),
  ).map((s) => s.why);

export interface PullFacts {
  title: string;
  draft: boolean;
  headSha: string;
  /** Since when it could be reviewed */
  openSince: Date;
  files: string[];
  comments: { author: string; body: string }[];
  /** Who has left a review */
  reviewers: string[];
  /** Who has given it a thumbs-up */
  thumbs: string[];
  threads: { resolved: boolean; authors: string[]; url: string }[];
  checks: { name: string; state: 'passed' | 'failed' | 'running' }[];
}

export type Codex = 'done' | 'failed' | 'waiting';

/** Codex keeps a comment with the state of its review; failing that, a review or a thumbs-up will do. */
export function codexState(pr: Pick<PullFacts, 'comments' | 'reviewers' | 'thumbs'>): Codex {
  const comments = pr.comments.filter((c) => CODEX.test(c.author)).map((c) => c.body);
  const states = comments.flatMap(
    (b) => /codex-review-state:v1 .*?"code_review":\{[^}]*"status":"(\w+)"/.exec(b)?.[1] ?? [],
  );
  if (
    states.includes('completed') ||
    pr.reviewers.some((r) => CODEX.test(r)) ||
    pr.thumbs.some((r) => CODEX.test(r))
  )
    return 'done';
  if (states.at(-1) === 'failed' || comments.some((b) => /usage limits/i.test(b))) return 'failed';
  return 'waiting';
}

export interface Readiness {
  /** What has to happen first */
  missing: string[];
  /** Codex hasn't looked, and won't be waited for: label it, so that it is caught up on */
  later: boolean;
}

export function readiness(pr: PullFacts, now: Date, mainIsRed: boolean): Readiness {
  const missing: string[] = [];
  if (pr.draft) missing.push('It is a draft: `gh pr ready` when it is finished.');
  const title = titleProblem(pr.title);
  if (title) missing.push(title);
  if (mainIsRed)
    missing.push(
      `Something fails on main (see the issue labelled "${RED}"). If this fixes it, add --fixes-main; otherwise wait.`,
    );
  for (const c of pr.checks.filter((c) => c.state === 'failed'))
    missing.push(`The check "${c.name}" failed.`);
  const open = pr.threads.filter((t) => !t.resolved);
  if (open.length)
    missing.push(
      `Fix or answer, then resolve: ${open.map((t) => t.url).join(', ')}. Say why when you don't follow it.`,
    );
  const silent = pr.threads.filter((t) => t.resolved && t.authors.every((a) => CODEX.test(a)));
  if (silent.length)
    missing.push(
      `Resolved without a word: ${silent.map((t) => t.url).join(', ')}. Say what you did, or why not.`,
    );

  const sensitive = sensitiveIn(pr.files);
  const deep = pr.comments.some((c) => {
    const sha = /^Deep review of `?([0-9a-f]{7,40})`?:/m.exec(c.body)?.[1];
    return !CODEX.test(c.author) && sha !== undefined && pr.headSha.startsWith(sha);
  });
  if (sensitive.length && !deep)
    missing.push(
      `It touches ${sensitive.join('; ')}: another agent has to review exactly this commit closely. Put what came of it in a comment that starts with "Deep review of ${pr.headSha.slice(0, 7)}:".`,
    );

  const codex = codexState(pr);
  const until = new Date(pr.openSince.getTime() + PATIENCE_HOURS * 3_600_000);
  const waited = now >= until;
  if (codex !== 'done' && !waited)
    missing.push(
      codex === 'failed'
        ? `Codex couldn't review it (out of allowance?). Write "@codex review" in a comment to ask again, or go on without it after ${until.toISOString().slice(11, 16)} UTC.`
        : `Codex hasn't finished. It usually takes some minutes; go on without it after ${until.toISOString().slice(11, 16)} UTC.`,
    );
  return { missing, later: codex !== 'done' && waited };
}

interface Answer {
  repository: {
    pullRequest: {
      title: string;
      isDraft: boolean;
      createdAt: string;
      headRefOid: string;
      state: string;
      files: { totalCount: number; nodes: { path: string }[] };
      comments: { nodes: { author: { login: string } | null; body: string }[] };
      reviews: { nodes: { author: { login: string } | null }[] };
      reactions: { nodes: { user: { login: string } | null }[] };
      timelineItems: { nodes: { createdAt: string }[] };
      reviewThreads: {
        totalCount: number;
        nodes: {
          isResolved: boolean;
          comments: { nodes: { author: { login: string } | null; url: string }[] };
        }[];
      };
    } | null;
  };
}

const QUERY = `query($owner: String!, $name: String!, $n: Int!) {
  repository(owner: $owner, name: $name) { pullRequest(number: $n) {
    title isDraft createdAt headRefOid state
    files(first: 100) { totalCount nodes { path } }
    comments(last: 100) { nodes { author { login } body } }
    reviews(last: 100) { nodes { author { login } } }
    reactions(first: 50, content: THUMBS_UP) { nodes { user { login } } }
    timelineItems(last: 1, itemTypes: READY_FOR_REVIEW_EVENT) { nodes { ... on ReadyForReviewEvent { createdAt } } }
    reviewThreads(first: 100) { totalCount nodes { isResolved comments(first: 50) { nodes { author { login } url } } } }
  } }
}`;

export async function readPull(gh: GitHub, n: number): Promise<PullFacts> {
  const [owner, name] = REPO.split('/');
  const pr = (await gh.graphql<Answer>(QUERY, { owner, name, n })).repository.pullRequest;
  if (!pr) throw new Error(`There is no pull request #${n}.`);
  if (pr.state !== 'OPEN') throw new Error(`#${n} is ${pr.state.toLowerCase()} already.`);
  if (pr.reviewThreads.totalCount > 100)
    throw new Error('More than 100 threads: too many to read.');
  const files = pr.files.nodes.map((f) => f.path);
  for (let page = 2; files.length < pr.files.totalCount; page++) {
    const more = await gh.api<{ filename: string }[]>(
      'GET',
      `/pulls/${n}/files?per_page=100&page=${page}`,
    );
    if (!more.length) throw new Error('GitHub doesn’t list all the files of this pull request.');
    files.push(...more.map((f) => f.filename));
  }
  const { check_runs: runs } = await gh.api<{
    check_runs: { name: string; status: string; conclusion: string | null }[];
  }>('GET', `/commits/${pr.headRefOid}/check-runs?filter=latest&per_page=100`);
  const login = (a: { login: string } | null) => a?.login ?? '';
  return {
    title: pr.title,
    draft: pr.isDraft,
    headSha: pr.headRefOid,
    openSince: new Date(pr.timelineItems.nodes[0]?.createdAt ?? pr.createdAt),
    files,
    comments: pr.comments.nodes.map((c) => ({ author: login(c.author), body: c.body })),
    reviewers: pr.reviews.nodes.map((r) => login(r.author)),
    thumbs: pr.reactions.nodes.map((r) => login(r.user)),
    threads: pr.reviewThreads.nodes.map((t) => ({
      resolved: t.isResolved,
      authors: t.comments.nodes.map((c) => login(c.author)),
      url: t.comments.nodes[0]?.url ?? '',
    })),
    checks: runs.map((r) => ({
      name: r.name,
      state:
        r.status !== 'completed'
          ? 'running'
          : ['success', 'skipped', 'neutral'].includes(r.conclusion ?? '')
            ? 'passed'
            : 'failed',
    })),
  };
}

export const mainRed = async (gh: GitHub) =>
  (await gh.api<unknown[]>('GET', `/issues?state=open&labels=${encodeURIComponent(RED)}`)).length >
  0;

async function main(argv: string[]) {
  const n = Number(argv.find((a) => /^#?\d+$/.test(a))?.replace('#', ''));
  const known = ['--merge', '--fixes-main', '--'];
  const odd = argv.filter((a) => !/^#?\d+$/.test(a) && !known.includes(a));
  if (!n || odd.length) {
    console.error('Usage: mise run pr:check -- <number> [--merge] [--fixes-main]');
    return 2;
  }
  const gh = gitHub();
  const pr = await readPull(gh, n);
  const red = !argv.includes('--fixes-main') && (await mainRed(gh));
  const { missing, later } = readiness(pr, new Date(), red);
  console.log(`#${n} ${pr.title} (${pr.headSha.slice(0, 7)})`);
  console.log(`Checks: ${pr.checks.map((c) => `${c.name} ${c.state}`).join(', ') || 'none yet'}`);
  console.log(`Codex: ${codexState(pr)}${later ? ', going on without it' : ''}`);
  if (missing.length) {
    console.log(`Not yet:\n${missing.map((m) => `- ${m}`).join('\n')}`);
    return 1;
  }
  if (!argv.includes('--merge')) {
    console.log('It may merge: run this again with --merge.');
    return 0;
  }
  // Without this setting (and the rules that go with it) `gh pr merge --auto` would merge right away.
  if (!(await gh.api<{ allow_auto_merge?: boolean }>('GET', '')).allow_auto_merge) {
    console.log('Pull requests don’t merge themselves in this repository yet.');
    return 1;
  }
  if (later) {
    await gh
      .api('POST', '/labels', {
        name: LATER,
        color: 'fbca04',
        description: 'Merged without Codex having looked: catch up on it',
      })
      .catch(() => undefined); // It is there already.
    await gh.api('POST', `/issues/${n}/labels`, { labels: [LATER] });
  }
  execFileSync(
    'gh',
    // prettier-ignore
    ['pr', 'merge', String(n), '--repo', REPO, '--auto', '--squash', '--match-head-commit', pr.headSha],
    { stdio: 'inherit' },
  );
  console.log('It merges itself when the checks have passed. Look once more to see that it did.');
  return 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href)
  process.exitCode = await main(process.argv.slice(2)).catch((e: unknown) => {
    console.error(e instanceof Error ? e.message : String(e));
    return 1;
  });
