/**
 * Makes the release that release-please has ready:
 *
 *   mise run release [-- --dry-run] [--new-app] [--skip=<version>]
 *
 * It starts CI on the release pull request (GitHub leaves that to somebody, because a workflow made the pull
 * request), asks Codex to review it if it hasn't, waits for both, merges, and waits until the image, the APK
 * and the notes are published. It can be run again at any point. Nothing reaches the server or a phone:
 * that is `mise run release:live`.
 *
 * One release at a time. When one is merged but not published yet, it only waits for that one. When the newest
 * one hasn't gone live, it makes no other. --skip=<version> leaves that version behind: one whose build failed
 * for good, or one that isn't to go live.
 *
 * With --new-app the Android app is built again even if nothing native changed (see reuse.ts).
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { configDir } from '../config.ts';
import { gitHub, GitHubError, REPO, Unreachable, type GitHub } from './github.ts';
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
  /** Whether `release:live` finished with this version on this computer. Undefined: it never ran here. */
  wentLive: (version: string) => boolean | undefined;
}
export interface CutOptions {
  dryRun?: boolean;
  newApp?: boolean;
  /** Versions to leave behind */
  skip?: string[];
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
  tag_name: string;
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

/** False when GitHub gave no answer: then the next look shows whether it has to be asked once more. */
const arrived = (request: Promise<unknown>) =>
  request.then(
    () => true,
    (e: unknown) => {
      if (e instanceof Unreachable) return false;
      throw e;
    },
  );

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
    if (!asked && deps.now() - since > MINUTE)
      asked = await arrived(
        deps.gh.api('POST', '/actions/workflows/release-please.yml/dispatches', { ref: 'main' }),
      );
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
    if (ask && !(await arrived(askCodex(deps.gh, pull.number, pr.headSha)))) return undefined;
    looked = true;
    if (ask) {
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
          if (e instanceof Unreachable) return void started.delete(run.id);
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
      for (const state of ['closed', 'open'])
        // Left closed, it would look as if there were nothing to release.
        await until(
          deps,
          5,
          'GitHub',
          async () =>
            (await arrived(deps.gh.api('PATCH', `/pulls/${pull.number}`, { state }))) || undefined,
        );
    }
    return undefined;
  });
}

/** The release that is published under this version. A draft is "not found". */
const published = (gh: GitHub, version: string) =>
  gh.api<Release>('GET', `/releases/tags/v${version}`).then(
    (r) => (r.draft ? undefined : r),
    (e: unknown) => {
      if (e instanceof GitHubError && e.status === 404) return undefined;
      throw e;
    },
  );

/**
 * The run that builds this release, if it failed. It isn't always the one of the release's own commit: when that
 * one had to wait and something else was merged, GitHub cancels it, and the next one builds the release.
 */
async function failedBuild(gh: GitHub, since: string): Promise<Run | undefined> {
  const runs = await runsOf(
    gh,
    `workflows/release-please.yml/runs?branch=main&created=${encodeURIComponent(`>=${since}`)}&per_page=100`,
  );
  if (runs.some((r) => r.status !== 'completed')) return undefined;
  const failed = runs.filter((r) => r.conclusion !== 'success');
  for (const run of failed) if (await buildsRelease(gh, run)) return run;
  // It didn't even get as far as building.
  return failed.find((r) => r === runs[0]);
}

/** Waits until a merged release is published. `since`: when it was merged. */
async function waitFor(deps: CutDeps, version: string, since: string) {
  const { gh, say } = deps;
  const release = await until(deps, 60, `Carrel ${version} to be published`, async () => {
    const done = await published(gh, version);
    if (done) return done;
    const run = await failedBuild(gh, since);
    if (run)
      throw new Stop(
        `Building Carrel ${version} failed: ${run.html_url}\nIt stays a draft, and nobody gets it. If it failed by chance, run the failed jobs again there (\`gh run rerun ${run.id} --failed\`) and then this command. Otherwise fix it on main, and leave this version behind: \`mise run release -- --skip=${version}\`.`,
      );
    return undefined;
  });
  say(`Published: ${release.html_url}`);
  say(`Now it can go live: ${goLive(version)}`);
}

const goLive = (version: string) =>
  `git fetch --tags && git switch --detach v${version} && mise run release:live`;

const commitOf = (gh: GitHub, ref: string) =>
  gh.api<{ sha: string }>('GET', `/commits/${ref}`).then((c) => c.sha);

/**
 * Why the newest published release doesn't count as live, if it doesn't. The branch `live` says what the server was
 * told to run. It moves before the server is looked at and before the apps get their update, so that this computer's
 * own record of `release:live`, when there is one, has to say that it finished.
 */
async function notLive(deps: CutDeps): Promise<{ version: string; why: string } | undefined> {
  const { tag_name: tag } = await deps.gh
    .api<Release>('GET', '/releases/latest')
    .catch((e: unknown) => {
      if (e instanceof GitHubError && e.status === 404) return { tag_name: '' };
      throw e;
    });
  // The first release of all.
  if (!tag) return undefined;
  const version = tag.replace(/^v/, '');
  const live = await commitOf(deps.gh, 'live').catch((e: unknown) => {
    if (e instanceof GitHubError && (e.status === 404 || e.status === 422)) return undefined;
    throw e;
  });
  if (live !== (await commitOf(deps.gh, tag)))
    return { version, why: `Carrel ${version} is published, but not live` };
  const finished = deps.wentLive(version);
  if (finished === false) return { version, why: `Carrel ${version} hasn't finished going live` };
  if (finished === undefined)
    deps.say(
      `Carrel ${version} counts as live only because the branch "live" is at it. release:live has no record of it on this computer, so whether it finished isn't known here.`,
    );
  return undefined;
}

export async function cut(deps: CutDeps, options: CutOptions = {}): Promise<void> {
  const { gh, say } = deps;
  const { dryRun = false, newApp = false, skip = [] } = options;

  // First the one that is merged already, by this command before it was interrupted or by somebody else.
  const manifest = await gh.api<{ content: string }>(
    'GET',
    '/contents/.release-please-manifest.json?ref=main',
  );
  const { '.': newest } = JSON.parse(Buffer.from(manifest.content, 'base64').toString()) as {
    '.': string;
  };
  if (!(await published(gh, newest))) {
    const [merged] = await gh.api<{ commit: { committer: { date: string } } }[]>(
      'GET',
      '/commits?sha=main&path=.release-please-manifest.json&per_page=1',
    );
    if (!merged) throw new Stop('main has no .release-please-manifest.json.');
    const since = merged.commit.committer.date;
    // Only one that failed can be left behind: another could still be published, after the next one.
    if (!skip.includes(newest) || !(await failedBuild(gh, since))) {
      if (skip.includes(newest))
        say(`Carrel ${newest} is still being built, so it can't be skipped.`);
      say(`Carrel ${newest} is merged, but not published yet.`);
      if (dryRun) return;
      if (newApp)
        throw new Stop('It is merged already, so --new-app comes too late. Run this without it.');
      say('Waiting for that one. What was merged since then is for the next release.');
      await waitFor(deps, newest, since);
      return;
    }
    say(`Leaving Carrel ${newest} behind: its build failed.`);
  }

  if (await mainRed(gh))
    throw new Stop(`Something fails on main (see the issue labelled "${RED}"). Fix that first.`);
  const pull = await releasePull(deps, dryRun);
  if (!pull) {
    say(
      `Nothing to release: Carrel ${newest} is the newest, and nothing since then is for its notes.`,
    );
    return;
  }
  const version = /(\d+\.\d+\.\d+)$/.exec(pull.title)?.[1];
  if (!version) throw new Stop(`"${pull.title}" names no version: ${pull.html_url}`);
  say(`Carrel ${version} is ready: ${pull.html_url}`);
  const waiting = await notLive(deps);
  if (waiting && !skip.includes(waiting.version))
    throw new Stop(
      `${waiting.why}, so ${version} wasn't made. First: ${goLive(waiting.version)}\nIf ${waiting.version} isn't to go live, or was taken back: mise run release -- --skip=${waiting.version}`,
    );
  if (dryRun) {
    say('This was a dry run: without it, CI is started on it, and it is merged and built.');
    return;
  }
  if (newApp) await gh.api('POST', `/issues/${pull.number}/labels`, { labels: [NEW_APP] });
  await passCi(deps, pull, version);
  // Whatever was merged meanwhile belongs in the notes.
  if ((await releasePull(deps))?.head.sha !== pull.head.sha || (await mainRed(gh)))
    throw new Stop('Something else was merged meanwhile, so the release changed. Run this again.');
  const commit = await merge(gh, pull);
  say(
    'Merged. GitHub now builds it: a few minutes, or about 20 when the Android app has to be built too.',
  );
  const { commit: made } = await gh.api<{ commit: { committer: { date: string } } }>(
    'GET',
    `/commits/${commit}`,
  );
  await waitFor(deps, version, made.committer.date);
}

/** Merges it, once. Without an answer it looks whether that arrived, instead of asking again. */
async function merge(gh: GitHub, pull: Pull): Promise<string> {
  try {
    const merged = await gh.api<{ sha: string }>('PUT', `/pulls/${pull.number}/merge`, {
      sha: pull.head.sha,
      merge_method: 'squash',
    });
    return merged.sha;
  } catch (e) {
    if (e instanceof Unreachable || (e instanceof GitHubError && e.status >= 500)) {
      const now = await gh.api<{ merged: boolean; merge_commit_sha: string }>(
        'GET',
        `/pulls/${pull.number}`,
      );
      if (now.merged) return now.merge_commit_sha;
      throw new Stop(
        `${e.message}\nIt isn't merged as far as GitHub says: ${pull.html_url}. Run this again.`,
      );
    }
    if (!(e instanceof GitHubError) || (e.status !== 405 && e.status !== 409)) throw e;
    throw new Stop(
      `GitHub didn't merge it: ${e.message}\nLook at ${pull.html_url}, and run this again.`,
    );
  }
}

/** Undefined when it isn't used as it should be. */
export function parseOptions(argv: string[]): CutOptions | undefined {
  const options = { dryRun: false, newApp: false, skip: [] as string[] };
  for (const a of argv) {
    if (a === '--') continue;
    else if (a === '--dry-run') options.dryRun = true;
    else if (a === '--new-app') options.newApp = true;
    else if (/^--skip=\d+\.\d+\.\d+$/.test(a)) options.skip.push(a.slice(7));
    else return undefined;
  }
  return options;
}

/** From the record that `release:live` keeps (live.ts). */
function wentLive(version: string): boolean | undefined {
  try {
    const file = join(configDir(process.env), 'releases', `${version}.json`);
    return !!(JSON.parse(readFileSync(file, 'utf8')) as { done?: boolean }).done;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw e;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const options = parseOptions(process.argv.slice(2));
  if (!options) {
    console.error('Usage: mise run release [-- --dry-run] [--new-app] [--skip=<version>]');
    process.exitCode = 2;
  } else
    await cut(
      {
        gh: gitHub(),
        say: (l) => console.log(l),
        sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
        now: Date.now,
        wentLive,
      },
      options,
    ).catch((e: unknown) => {
      console.error(e instanceof Error ? e.message : String(e));
      if (e instanceof Unreachable) console.error('Run this again: it goes on from where it was.');
      process.exitCode = 1;
    });
}
