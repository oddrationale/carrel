/** GitHub enforces CI and resolved threads. Agents share one account, so the owner
 * records the outcome of the focused review on the current commit. */
import { pathToFileURL } from 'node:url';
import { sleep } from './again.ts';
import { gitHub, GitHubError, REPO, type GitHub } from './github.ts';
import { titleProblem } from './title.ts';

const CODEX = /^chatgpt-codex-connector(\[bot\])?$/;
/** How long to wait for Codex before going on without it. */
const PATIENCE_HOURS = 2;
export const LATER = 'review: later';
export const REQUIRED = ['check', 'test', 'image', 'android', 'title'];
export const RED = 'main: red';

/** Who gets in, who sees what, files that move, the database, and what runs with our keys. */
export const SENSITIVE: { why: string; paths: string[] }[] = [
  {
    why: 'signing in',
    paths: [
      'apps/server/src/api/auth.ts',
      'apps/server/src/api/people-routes.ts',
      'apps/server/src/api/send-mail.ts',
      'apps/server/src/services/invitations.ts',
      'apps/server/src/services/leaving.ts',
      'apps/server/src/api/email-routes.ts',
      'apps/server/src/api/oauth-routes.ts',
      'apps/server/src/api/connection-routes.ts',
      'apps/server/src/lib/auth.ts',
      'apps/server/src/lib/client-address.ts',
      'apps/server/src/lib/known-browser.ts',
      'apps/server/src/lib/one-time-code.ts',
      'apps/server/src/lib/origin.ts',
      'apps/server/src/lib/public-json.ts',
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
      'apps/server/src/services/sources.ts',
      'apps/server/src/services/editions.ts',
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
      '.github/workflows/',
      '.github/actions/',
      '.github/rulesets/',
      'Dockerfile',
      'docker-compose.yml',
      'apps/admin/src/deploy.ts',
      'apps/admin/src/release/',
      'apps/admin/src/updates/',
      'apps/mobile/scripts/',
      'apps/mobile/plugins/',
      'apps/admin/src/config.ts',
      'apps/admin/src/live/',
      'apps/server/test/rehearsal/',
      '.release-please-manifest.json',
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
  threads: { resolved: boolean; authors: string[]; url: string }[];
  checks: { name: string; state: 'passed' | 'failed' | 'running' }[];
}

export type Codex = 'done' | 'failed' | 'waiting';

const owner = REPO.split('/')[0]!;
const request = (sha: string) => `@codex review\n\n<!-- for ${sha} -->`;

const isRequest = (pr: PullFacts, c: PullFacts['comments'][number]) =>
  c.author === owner && c.body.trim() === request(pr.headSha);

/** Whether `askCodex` was used for this commit. */
export const askedCodex = (pr: PullFacts) => pr.comments.some((c) => isRequest(pr, c));

export async function askCodex(gh: GitHub, n: number, sha: string) {
  await gh.api('POST', `/issues/${n}/comments`, { body: request(sha) });
}

/** Only a review tied to this commit counts. Reactions can survive a push. */
export function codexState(pr: PullFacts): Codex {
  if (pr.reviewers.some((r) => CODEX.test(r))) return 'done';
  let asked = false;
  for (const c of pr.comments.toReversed()) {
    asked ||= isRequest(pr, c);
    if (!CODEX.test(c.author)) continue;
    const review = /codex-review-state:v1 .*?"code_review":(\{[^}]*\})/.exec(c.body)?.[1];
    if (review?.includes(`"commit_sha":"${pr.headSha}"`)) {
      if (review.includes('"status":"completed"')) return 'done';
      if (review.includes('"status":"failed"')) return 'failed';
    }
    // From before it was asked about this commit: that was about another one. (Its summary, above, is one
    // comment that it keeps changing, so that may well be older.)
    if (!asked && /usage limits/i.test(c.body)) return 'failed';
  }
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
  for (const name of REQUIRED)
    if (
      pr.checks.filter((c) => c.name === name).length !== 1 ||
      !pr.checks.some((c) => c.name === name && c.state === 'passed')
    )
      missing.push(`Waiting for "${name}" to pass.`);
  // Only unattended updates require a stable fingerprint (updates/policy.ts).
  for (const c of pr.checks.filter(
    (c) => c.name !== 'fingerprint' && !REQUIRED.includes(c.name) && c.state !== 'passed',
  ))
    missing.push(`The check "${c.name}" is ${c.state}.`);
  const open = pr.threads.filter((t) => !t.resolved);
  if (open.length)
    missing.push(
      `Fix or answer, then resolve: ${open.map((t) => t.url).join(', ')}. Say why when you don't follow it.`,
    );
  const silent = pr.threads.filter(
    (t) => t.resolved && t.authors[0] !== owner && !t.authors.slice(1).includes(owner),
  );
  if (silent.length)
    missing.push(
      `Resolved without a word: ${silent.map((t) => t.url).join(', ')}. Say what you did, or why not.`,
    );

  const sensitive = sensitiveIn(pr.files);
  const deep = pr.comments.some((c) => {
    const sha = /^Focused review of `?([0-9a-f]{40})`?:\s+\S/.exec(c.body)?.[1];
    return c.author === owner && sha === pr.headSha;
  });
  if (sensitive.length && !deep)
    missing.push(
      `It touches ${sensitive.join('; ')}: ask another agent for one short review of the risky part at this commit. Put what came of it in a comment that starts with "Focused review of ${pr.headSha}:".`,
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
      baseRefName: string;
      changedFiles: number;
      comments: { nodes: { author: { login: string } | null; body: string }[] };
      reviews: {
        nodes: {
          author: { login: string } | null;
          commit: { oid: string } | null;
          state: string;
        }[];
      };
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
    baseRefName changedFiles
    comments(last: 100) { nodes { author { login } body } }
    reviews(last: 100) { nodes { author { login } commit { oid } state } }
    timelineItems(last: 1, itemTypes: READY_FOR_REVIEW_EVENT) { nodes { ... on ReadyForReviewEvent { createdAt } } }
    reviewThreads(first: 100) { totalCount nodes { isResolved comments(first: 50) { nodes { author { login } url } } } }
  } }
}`;

interface FileChange {
  filename: string;
  previous_filename?: string;
  patch?: string;
}

/** The release bot can change version numbers and notes without changing how anything runs. */
export function versionOnly(file: FileChange, version: string): boolean {
  if (file.previous_filename) return false;
  if (file.filename === 'CHANGELOG.md') return true;
  if (
    !/^(?:Dockerfile|docker-compose\.yml|\.release-please-manifest\.json|(?:apps\/(?:admin|server|web|mobile)\/)?package\.json)$/.test(
      file.filename,
    )
  )
    return false;
  const lines = file.patch?.split('\n').filter((l) => /^[+-]/.test(l)) ?? [];
  const [before, after] = lines;
  return (
    lines.length === 2 &&
    before!.startsWith('-') &&
    after!.startsWith('+') &&
    after!.includes(version) &&
    before!.slice(1).replace(/\d+\.\d+\.\d+/, version) === after!.slice(1)
  );
}

export async function readPull(gh: GitHub, n: number, releaseVersion?: string): Promise<PullFacts> {
  const name = REPO.split('/')[1];
  const pr = (await gh.graphql<Answer>(QUERY, { owner, name, n })).repository.pullRequest;
  if (!pr) throw new Error(`There is no pull request #${n}.`);
  if (pr.state !== 'OPEN') throw new Error(`#${n} is ${pr.state.toLowerCase()} already.`);
  if (pr.reviewThreads.totalCount > 100)
    throw new Error('More than 100 threads: too many to read.');
  if (!pr.changedFiles) throw new Error('No changed files to review.');
  if (pr.baseRefName !== 'main') throw new Error('This pull request is not for main.');
  const files: string[] = [];
  for (let page = 1, count = 0; count < pr.changedFiles; page++) {
    const more = await gh.api<FileChange[]>('GET', `/pulls/${n}/files?per_page=100&page=${page}`);
    if (!more.length) throw new Error('GitHub doesn’t list all the files of this pull request.');
    for (const f of more) {
      if (releaseVersion) {
        if (!versionOnly(f, releaseVersion))
          throw new Error(`Check the release change to ${f.filename} by hand.`);
      } else files.push(f.filename, ...(f.previous_filename ? [f.previous_filename] : []));
    }
    count += more.length;
  }
  const { check_runs: all, total_count } = await gh.api<{
    total_count: number;
    check_runs: {
      id: number;
      name: string;
      status: string;
      conclusion: string | null;
      started_at: string | null;
      app: { id: number };
    }[];
  }>('GET', `/commits/${pr.headRefOid}/check-runs?filter=latest&per_page=100`);
  if (total_count > all.length) throw new Error('Too many checks to verify.');
  // Editing the title or reopening the pull request runs a required check again on the same commit. Like
  // on GitHub, the newest run counts, also while it is still going.
  const runs = all.filter(
    (r) =>
      !REQUIRED.includes(r.name) ||
      !all.some((n) => n.name === r.name && n.app.id === r.app.id && n.id > r.id),
  );
  const started = all
    .filter((r) => r.app.id === 15368 && REQUIRED.includes(r.name) && r.started_at)
    .map((r) => Date.parse(r.started_at!));
  const ready = Date.parse(pr.timelineItems.nodes[0]?.createdAt ?? pr.createdAt);
  const login = (a: { login: string } | null) => a?.login ?? '';
  return {
    title: pr.title,
    draft: pr.isDraft,
    headSha: pr.headRefOid,
    openSince: new Date(Math.max(ready, started.length ? Math.min(...started) : ready)),
    files,
    comments: pr.comments.nodes.map((c) => ({ author: login(c.author), body: c.body })),
    reviewers: pr.reviews.nodes
      .filter(
        (r) =>
          r.commit?.oid === pr.headRefOid &&
          ['APPROVED', 'COMMENTED', 'CHANGES_REQUESTED'].includes(r.state),
      )
      .map((r) => login(r.author)),
    threads: pr.reviewThreads.nodes.map((t) => ({
      resolved: t.isResolved,
      authors: t.comments.nodes.map((c) => login(c.author)),
      url: t.comments.nodes[0]?.url ?? '',
    })),
    checks: runs
      .filter((r) => !REQUIRED.includes(r.name) || r.app.id === 15368)
      .map((r) => ({
        name: r.name,
        state:
          r.status !== 'completed' || r.conclusion === 'action_required'
            ? 'running'
            : r.conclusion === 'success' ||
                (!REQUIRED.includes(r.name) && ['skipped', 'neutral'].includes(r.conclusion ?? ''))
              ? 'passed'
              : 'failed',
      })),
  };
}

export const mainRed = async (gh: GitHub) =>
  (await gh.api<unknown[]>('GET', `/issues?state=open&labels=${encodeURIComponent(RED)}`)).length >
  0;

export async function labelLater(gh: GitHub, n: number) {
  await gh.api('POST', `/issues/${n}/labels`, { labels: [LATER] });
}

/** What GitHub says about a merge that it does in the background. */
interface MergeResult {
  status: 'pending' | 'merged' | 'enqueued' | 'failed';
  details: { message: string; uuid?: string };
}
/** Seconds between looks, about three minutes together. It usually takes a few seconds. */
const LOOKS = [1, 2, 3, 5, ...Array<number>(17).fill(10)];

/**
 * Merges this commit, and returns once GitHub says that it is merged. It does that in the background: the
 * only way for a pull request in a stack, and as good for any other.
 *
 * Merging one in a stack merges every open one below it as well, so only one that is for main itself may:
 * there is nothing below that. This is looked up again right before, as what was read for the checks may be
 * some time ago.
 */
export async function mergePull(gh: GitHub, n: number, sha: string, pause = sleep): Promise<void> {
  const now = await gh.api<{ base: { ref: string }; head: { sha: string } }>('GET', `/pulls/${n}`);
  if (now.base.ref !== 'main')
    throw new Error(
      `Not merged: #${n} is for ${now.base.ref}, not for main. Merging it would merge what is below it too.`,
    );
  if (now.head.sha !== sha)
    throw new Error(`Not merged: #${n} has another commit since it was checked.`);
  const path = `/pulls/${n}/merge-async`;
  /** From the moment it is asked, no answer doesn't mean no. */
  const unsure = (e: unknown) =>
    new Error(`${(e as Error).message}\nIt may be merged all the same. Look at #${n} first.`, {
      cause: e,
    });
  let result: MergeResult;
  try {
    // With `sha`, GitHub stops when there is another commit, also while it waits. A direct merge happens now
    // or not at all: nothing stays armed for a later commit which nobody reviewed.
    result = await gh.api<MergeResult>('PUT', path, {
      sha,
      merge_method: 'squash',
      merge_action: 'direct_merge',
      commit_message: '',
    });
  } catch (e) {
    throw e instanceof GitHubError && e.status < 500 ? e : unsure(e);
  }
  const { uuid } = result.details;
  for (const seconds of LOOKS) {
    if (result.status !== 'pending' || !uuid) break;
    await pause(seconds * 1000);
    result = await gh.api<MergeResult>('GET', `${path}/${uuid}`).catch((e: unknown) => {
      throw unsure(e);
    });
  }
  if (result.status === 'merged') return;
  const said = `GitHub says: ${result.details.message}`;
  if (result.status === 'failed') throw new Error(`Not merged. ${said}`);
  throw new Error(`Not merged yet (${result.status}). ${said} Look at #${n}.`);
}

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
  // Switch-over enables this setting after installing the rules.
  if (!(await gh.api<{ allow_auto_merge?: boolean }>('GET', '')).allow_auto_merge) {
    console.log('Pull requests don’t merge themselves in this repository yet.');
    return 1;
  }
  if (later) await labelLater(gh, n);
  await mergePull(gh, n, pr.headSha);
  console.log('Merged. Check CI on main.');
  return 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href)
  process.exitCode = await main(process.argv.slice(2)).catch((e: unknown) => {
    console.error(e instanceof Error ? e.message : String(e));
    return 1;
  });
