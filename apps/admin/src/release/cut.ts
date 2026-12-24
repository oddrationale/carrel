/**
 * Makes the release that release-please has ready:
 *
 *   mise run release [-- --dry-run] [--new-app]
 *
 * It starts CI on the release pull request (GitHub leaves that to somebody, because a workflow made the pull
 * request), asks Codex to review it if it hasn't, waits for both, merges, and waits until the image, the APK
 * and the notes are published. It can be run again at any point. Nothing reaches the server or a phone:
 * that is `mise run release:live`.
 *
 * With --new-app the Android app is built again even if nothing native changed (see reuse.ts).
 */
import { pathToFileURL } from 'node:url';
import { gitHub, GitHubError, REPO, type GitHub } from './github.ts';
import {
  askCodex,
  askedCodex,
  codexState,
  mainRed,
  RED,
  REQUIRED,
  readPull,
  readiness,
  labelLater,
} from './pr.ts';
import { NEW_APP } from './reuse.ts';

const PENDING = 'autorelease: pending';
/** What release-please calls its branch, with the package-name of release-please-config.json. */
export const RELEASE_BRANCH = 'release-please--branches--main--components--carrel';
export class Stop extends Error {}

export interface CutDeps {
  gh: GitHub;
  say: (line: string) => void;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
}

interface Pull {
  number: number;
  title: string;
  html_url: string;
  user: { login: string } | null;
  head: { sha: string; ref: string; repo: { full_name: string } | null };
  labels: { name: string }[];
}
interface Run {
  id: number;
  name: string;
  event: string;
  head_branch: string;
  head_repository: { full_name: string } | null;
  status: string;
  conclusion: string | null;
  html_url: string;
  head_sha: string;
}
interface Release {
  draft: boolean;
  html_url: string;
}

const MINUTE = 60_000;
/** How long to wait for the review Codex was asked for, before stopping. */
const CODEX_MINUTES = 20;

async function until<T>(
  deps: CutDeps,
  minutes: number,
  what: string,
  look: () => Promise<T | undefined>,
): Promise<T> {
  const end = deps.now() + minutes * MINUTE;
  for (;;) {
    const found = await look();
    if (found !== undefined) return found;
    if (deps.now() > end)
      throw new Stop(`Gave up waiting for ${what} after ${minutes} minutes. Run this again later.`);
    await deps.sleep(10_000);
  }
}

/** Whether a run of the "Release PR" workflow has got as far as building the release. */
async function buildsRelease(gh: GitHub, run: Run): Promise<boolean> {
  const { jobs } = await gh.api<{ jobs: { name: string }[] }>(
    'GET',
    `/actions/runs/${run.id}/jobs?per_page=50`,
  );
  return jobs.some((j) => j.name.startsWith('release / '));
}

const runsOf = async (gh: GitHub, query: string) =>
  (await gh.api<{ workflow_runs: Run[] }>('GET', `/actions/${query}`)).workflow_runs;

/** The release pull request, once release-please has seen everything that is on main. */
async function releasePull(deps: CutDeps, dryRun = false): Promise<Pull | undefined> {
  const since = deps.now();
  let asked = false;
  await until(deps, 10, 'the "Release PR" workflow', async () => {
    const { sha } = await deps.gh.api<{ sha: string }>('GET', '/commits/main');
    const runs = await runsOf(deps.gh, 'workflows/release-please.yml/runs?branch=main&per_page=10');
    // A run that is still building a release was started by a release that isn't out yet: see below.
    const run = runs.find((r) => r.head_sha === sha);
    if (run?.status === 'completed' && run.conclusion !== 'success')
      throw new Stop(`Release PR failed on main: ${run.html_url}`);
    if (dryRun && !run) throw new Stop('Release PR has not run on main yet.');
    if (run) return run.status === 'completed' || (await buildsRelease(deps.gh, run)) || undefined;
    if (!asked && deps.now() - since > MINUTE) {
      asked = true;
      await deps.gh.api('POST', '/actions/workflows/release-please.yml/dispatches', {
        ref: 'main',
      });
    }
    return undefined;
  });
  const pulls = await deps.gh.api<Pull[]>('GET', '/pulls?state=open&base=main&per_page=100');
  const oddities = (p: Pull) => [
    ...(p.user?.login === 'github-actions[bot]' ? [] : [`it is by ${p.user?.login ?? 'nobody'}`]),
    ...(p.head.ref === RELEASE_BRANCH ? [] : [`its branch is "${p.head.ref}"`]),
    ...(p.labels.some((l) => l.name === PENDING) ? [] : [`it has no label "${PENDING}"`]),
  ];
  // Anybody can open a pull request from a fork: those never count.
  const ours = pulls.filter((p) => p.head.repo?.full_name === REPO);
  const pull = ours.find((p) => !oddities(p).length);
  if (pull) return pull;
  // Not "nothing to release" when there is one that looks different from what this expects.
  const odd = ours.find(
    (p) =>
      p.head.ref.startsWith('release-please--') ||
      p.labels.some((l) => l.name === PENDING) ||
      p.title.startsWith('chore(main): release '),
  );
  if (odd)
    throw new Stop(
      `A release pull request is open, but not as expected: ${oddities(odd).join(', ')}. Nothing was merged. Look at ${odd.html_url}. If release-please made it, apps/admin/src/release/cut.ts has to learn what it looks like now.`,
    );
  return undefined;
}

async function passCi(deps: CutDeps, pull: Pull, version: string) {
  const started = new Set<number>();
  let reopened = false;
  let looked = false;
  let told = false;
  const since = deps.now();
  await until(deps, 40, 'CI on the release pull request', async () => {
    const pr = await readPull(deps.gh, pull.number, version);
    if (pr.headSha !== pull.head.sha) throw new Stop('The release changed. Run this again.');
    // Codex doesn't look at a bot's pull request by itself. Once for each commit, also when run again.
    const ask = !looked && codexState(pr) !== 'done' && !askedCodex(pr);
    looked = true;
    if (ask) {
      await askCodex(deps.gh, pull.number, pr.headSha);
      deps.say('Asked Codex to review the release pull request.');
      // What was read before the question can't be judged any more: an older "usage limits" would count.
      return undefined;
    }
    const runs = await runsOf(deps.gh, `runs?head_sha=${pull.head.sha}&per_page=100`);
    for (const run of runs.filter(
      (r) =>
        r.conclusion === 'action_required' &&
        r.event === 'pull_request' &&
        r.head_repository?.full_name === REPO &&
        r.head_branch === pull.head.ref &&
        r.head_sha === pull.head.sha,
    )) {
      if (started.has(run.id)) continue;
      started.add(run.id);
      await deps.gh.api('POST', `/actions/runs/${run.id}/approve`).then(
        () => deps.say(`Started "${run.name}" on the release pull request.`),
        (e: unknown) => {
          if (!(e instanceof GitHubError)) throw e;
          deps.say(`GitHub doesn't let "${run.name}" be started (${e.status}).`);
        },
      );
    }
    const wanted = pr.checks.filter((c) => REQUIRED.includes(c.name));
    const failed = wanted.find((c) => c.state === 'failed');
    if (failed)
      throw new Stop(`"${failed.name}" fails on the release pull request: ${pull.html_url}`);
    if (
      !pr.checks.some((c) => c.state === 'running') &&
      REQUIRED.every((name) => wanted.some((c) => c.name === name && c.state === 'passed'))
    ) {
      const { missing, later } = readiness(pr, new Date(deps.now()), await mainRed(deps.gh));
      if (!later && codexState(pr) === 'waiting' && deps.now() - since < CODEX_MINUTES * MINUTE) {
        if (!told) deps.say('CI passed. Waiting for Codex…');
        told = true;
        return undefined;
      }
      if (missing.length) throw new Stop(missing.join('\n'));
      if (later) await labelLater(deps.gh, pull.number);
      return true;
    }
    // Nothing started: closing and opening it again does, since that is then done by a person.
    if (
      (!wanted.length || runs.some((r) => r.conclusion === 'action_required')) &&
      !reopened &&
      deps.now() - since > 2 * MINUTE
    ) {
      reopened = true;
      deps.say('CI hasn’t started: closing and opening the pull request to start it.');
      await deps.gh.api('PATCH', `/pulls/${pull.number}`, { state: 'closed' });
      await deps.gh.api('PATCH', `/pulls/${pull.number}`, { state: 'open' });
    }
    return undefined;
  });
}

export async function cut(deps: CutDeps, dryRun: boolean, newApp = false): Promise<void> {
  const { gh, say } = deps;
  if (await mainRed(gh))
    throw new Stop(`Something fails on main (see the issue labelled "${RED}"). Fix that first.`);
  const pull = await releasePull(deps, dryRun);
  let commit: string | undefined;
  let version: string | undefined;
  if (pull) {
    version = /(\d+\.\d+\.\d+)$/.exec(pull.title)?.[1];
    if (!version) throw new Stop(`"${pull.title}" names no version: ${pull.html_url}`);
    say(`Carrel ${version} is ready: ${pull.html_url}`);
    if (dryRun) {
      say('This was a dry run: without it, CI is started on it, and it is merged and built.');
      return;
    }
    if (newApp) await gh.api('POST', `/issues/${pull.number}/labels`, { labels: [NEW_APP] });
    await passCi(deps, pull, version);
    // Whatever was merged meanwhile belongs in the notes.
    if ((await releasePull(deps))?.head.sha !== pull.head.sha || (await mainRed(gh)))
      throw new Stop(
        'Something else was merged meanwhile, so the release changed. Run this again.',
      );
    try {
      const merged = await gh.api<{ sha: string }>('PUT', `/pulls/${pull.number}/merge`, {
        sha: pull.head.sha,
        merge_method: 'squash',
      });
      commit = merged.sha;
    } catch (e) {
      if (!(e instanceof GitHubError) || (e.status !== 405 && e.status !== 409)) throw e;
      throw new Stop(
        `GitHub didn't merge it: ${e.message}\nLook at ${pull.html_url}, and run this again.`,
      );
    }
    say(
      'Merged. GitHub now builds it: a few minutes, or about 20 when the Android app has to be built too.',
    );
  } else {
    if (newApp && !dryRun)
      throw new Stop('It is merged already, so --new-app comes too late. Run this without it.');
    // Merged already, by this command before it was interrupted?
    const manifest = await gh.api<{ content: string }>(
      'GET',
      '/contents/.release-please-manifest.json?ref=main',
    );
    version = (JSON.parse(Buffer.from(manifest.content, 'base64').toString()) as { '.': string })[
      '.'
    ];
  }
  const published = () =>
    gh
      .api<Release>('GET', `/releases/tags/v${version}`)
      .then((r) => (r.draft ? undefined : r))
      .catch((e: unknown) => {
        // A draft is "not found" here.
        if (e instanceof GitHubError && e.status === 404) return undefined;
        throw e;
      });
  if (!pull && (await published())) {
    say(
      `Nothing to release: Carrel ${version} is the newest, and nothing since then is for its notes.`,
    );
    return;
  }
  if (dryRun) {
    say(`Carrel ${version} is merged, but not published yet.`);
    return;
  }
  const release = await until(deps, 60, `Carrel ${version} to be published`, async () => {
    const done = await published();
    if (done) return done;
    const runs = await runsOf(gh, 'workflows/release-please.yml/runs?branch=main&per_page=10');
    const run = commit ? runs.find((r) => r.head_sha === commit) : runs[0];
    if (run?.status === 'completed' && run.conclusion !== 'success')
      throw new Stop(
        `Building Carrel ${version} failed: ${run.html_url}\nIt stays a draft, and nobody gets it. If it failed by chance, run the failed jobs again there (\`gh run rerun ${run.id} --failed\`) and then this command. Otherwise fix it on main: the fix becomes the next version.`,
      );
    return undefined;
  });
  say(`Published: ${release.html_url}`);
  say(
    `Now it can go live: git fetch --tags && git switch --detach v${version} && mise run release:live`,
  );
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const args = process.argv.slice(2).filter((a) => a !== '--');
  if (args.some((a) => a !== '--dry-run' && a !== '--new-app')) {
    console.error('Usage: mise run release [-- --dry-run] [--new-app]');
    process.exitCode = 2;
  } else
    await cut(
      {
        gh: gitHub(),
        say: (l) => console.log(l),
        sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
        now: Date.now,
      },
      args.includes('--dry-run'),
      args.includes('--new-app'),
    ).catch((e: unknown) => {
      console.error(e instanceof Error ? e.message : String(e));
      process.exitCode = 1;
    });
}
