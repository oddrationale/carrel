/**
 * Puts a published release on the owner's server and phones, or goes back to the version before:
 *
 *   mise run release:live                     the release this checkout is at (git switch --detach v0.5.0)
 *   mise run release:live -- --dry-run        what it would do; changes nothing
 *   mise run release:live -- --back           the version that ran before
 *   mise run release:live -- --accept=<what>  go on after a stop, when you have looked at what it named
 *
 * The hosting platform follows the branch `live`. This moves that branch to the release's commit, where
 * docker-compose.yml names exactly that release's image, and calls the deploy webhook. So `live` always says
 * what the server runs. Around that it looks and makes backups; it stops at the first thing that isn't as it
 * should be, says what to do, and can be run again: what is done isn't done twice.
 *
 * Server, login and webhook come from the config folder (config.ts). Everything printed goes through `hide`.
 */
import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, renameSync, rmdirSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { Backup, BackupsResponse, Job, StatusResponse } from '@carrel/client';
import { run as runAdmin } from '../admin.js';
import { ConfigError, loadConfig, type AdminConfig } from '../config.js';
import { backupRunning, formatDuration } from '../deploy.js';
import { MINUTES, MOMENT, patient } from './again.js';
import { changesBetween, git, versionAt, type Changes, type Git } from './changes.js';
import { compareBackups, judge, type Comparison } from './compare.js';
import { REPO } from './github.js';
import { whatFailed } from '../live/report.js';
import { APP_BEFORE, type ReleaseFacts } from './publish.js';

const MINUTE = 60_000;
const BRANCH = 'live';
const root = process.env.CARREL_ROOT ?? resolve(fileURLToPath(import.meta.url), '../../../../..');

/** Something isn't as it should be. The message says what to do. */
export class Stop extends Error {}

export interface Options {
  dryRun: boolean;
  back?: boolean;
  accept: string[];
}

export interface ServedUpdate {
  version: string;
  group: string;
}

/** What is known about a release going live, kept so that it can be taken up again. */
export interface State {
  /** The commit that ran before */
  from: string;
  back?: 'started' | 'done';
  runtime?: string;
  publishing?: boolean;
  /** The backup from just before, and when it was made (the server's clock) */
  backup?: string;
  backupAt?: string;
  compared?: boolean;
  /** What phones got before */
  update?: ServedUpdate | null;
  done?: boolean;
}

export interface LiveDeps {
  /** An admin command's answer as data. Throws Stop with its message when it fails. */
  admin: <T>(...args: string[]) => Promise<T>;
  git: Git;
  /** Runs a command without showing its output; whether it succeeded. */
  command: (bin: string, ...args: string[]) => Promise<boolean>;
  /** `mise run check:live`, and what it says about the checks that failed. */
  look: () => Promise<{ ok: boolean; failed: string[] }>;
  fetch: typeof fetch;
  compare: (before: string, after: string) => Comparison;
  state: { read: (version: string) => State | null; write: (version: string, s: State) => void };
  say: (text: string) => void;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
}

const short = (sha: string) => sha.slice(0, 7);

export function parseOptions(argv: string[]): Options | null {
  const options: Options = { dryRun: false, accept: [] };
  for (const a of argv) {
    if (a === '--') continue;
    else if (a === '--dry-run') options.dryRun = true;
    else if (a === '--back') options.back = true;
    else if (/^--accept=[a-z_]+(,[a-z_]+)*$/.test(a)) options.accept.push(...a.slice(9).split(','));
    else return null;
  }
  return options;
}

// ------------------------------------------------------------------------------ reading what is out there

/** The published release, and that its image is there for everybody, unchanged. */
async function readRelease(deps: LiveDeps, version: string): Promise<ReleaseFacts> {
  const res = await deps.fetch(
    `https://github.com/${REPO}/releases/download/v${version}/release.json`,
  );
  if (res.status === 404)
    throw new Stop(
      `Carrel ${version} isn't published (or has no release.json). \`mise run release\` makes a release.`,
    );
  if (!res.ok) throw new Stop(`GitHub answered ${res.status} for release.json. Try again later.`);
  const facts = (await res.json()) as ReleaseFacts;
  if (facts.version !== version) throw new Stop(`release.json is for ${facts.version}.`);

  if (facts.image !== `ghcr.io/${REPO}` || !/^[a-f0-9]{40}$/.test(facts.android.runtimeVersion))
    throw new Stop('Unexpected image or app fingerprint in release.json.');
  const path = facts.image.replace(/^ghcr\.io\//, '');
  const auth = await deps.fetch(`https://ghcr.io/token?scope=repository:${path}:pull`);
  const { token } = (auth.ok ? await auth.json() : {}) as { token?: string };
  const index = await deps.fetch(`https://ghcr.io/v2/${path}/manifests/${version}`, {
    headers: {
      Accept: 'application/vnd.oci.image.index.v1+json',
      Authorization: `Bearer ${token ?? ''}`,
    },
  });
  if (!index.ok)
    throw new Stop(
      `The image ${facts.image}:${version} can't be fetched without signing in (${index.status}). The package has to be public: GitHub → Packages → carrel → Package settings.`,
    );
  if (index.headers.get('docker-content-digest') !== facts.digest)
    throw new Stop(
      `The image ${facts.image}:${version} isn't the one the release was made with. Don't use it: find out who replaced it.`,
    );
  const { manifests } = (await index.json()) as {
    manifests: { platform?: { architecture: string } }[];
  };
  for (const arch of ['amd64', 'arm64'])
    if (!manifests.some((m) => m.platform?.architecture === arch))
      throw new Stop(`The image ${facts.image}:${version} has no part for ${arch}.`);
  return facts;
}

/** What phones with this app are offered now; null when there is nothing for them. */
export async function servedUpdate(
  fetcher: typeof fetch,
  project: string,
  runtime: string,
): Promise<ServedUpdate | null> {
  const res = await fetcher(`https://u.expo.dev/${project}`, {
    headers: {
      accept: 'multipart/mixed',
      'expo-protocol-version': '1',
      'expo-platform': 'android',
      'expo-channel-name': 'production',
      'expo-runtime-version': runtime,
    },
  });
  if (res.status === 204) return null;
  if (!res.ok) throw new Stop(`Expo answered ${res.status}. Try again later.`);
  const body = await res.text();
  if (/name="directive"[^]*?"type"\s*:\s*"rollBackToEmbedded"/.test(body)) return null;
  const part = /name="manifest"[^]*?\r?\n\r?\n(\{.*\})\r?\n/.exec(body)?.[1];
  if (!part) throw new Stop('Expo sent no release manifest. Check the production channel.');
  const manifest = JSON.parse(part) as {
    metadata: { updateGroup: string };
    extra: { expoClient: { version: string } };
  };
  const version = manifest.extra.expoClient.version;
  if (!/^\d+\.\d+\.\d+$/.test(version) || !manifest.metadata.updateGroup)
    throw new Stop('The Expo update has no version or group.');
  return { version, group: manifest.metadata.updateGroup };
}

const settingsNeeded = (text: string) =>
  new Set([...text.matchAll(/\$\{([A-Z0-9_]+):\?/g)].map((m) => m[1]!));

// ------------------------------------------------------------------------------ the steps

/** Waits until nothing runs that the restart would cut off. */
async function quiet(deps: LiveDeps) {
  const end = deps.now() + 90 * MINUTE;
  let told = '';
  for (;;) {
    const kinds = (await deps.admin<Job[]>('jobs')).map((j) => j.kind as string);
    const backups = await deps.admin<BackupsResponse>('backups');
    if (backupRunning(backups, deps.now())) kinds.push('backup');
    if (!kinds.length) return;
    const what = `${kinds.length === 1 ? 'a job' : `${kinds.length} jobs`} to finish (${[...new Set(kinds)].join(', ')})`;
    if (deps.now() > end)
      throw new Stop(
        `Gave up after 90 minutes of waiting for ${what}. Nothing has changed. Run this again later.`,
      );
    if (told !== what) deps.say(`Waiting for ${what}…`);
    told = what;
    await deps.sleep(5000);
  }
}

/** What the server worked on since then, for example "scan". Those done before the time don't count. */
async function workSince(deps: LiveDeps, time: string): Promise<string[]> {
  const jobs = await deps.admin<Job[]>('jobs', '--all');
  const since = jobs.filter((j) => !j.finishedAt || j.finishedAt >= time);
  return [...new Set(since.map((j) => j.kind))];
}

/** The first backup may still be on its way to the bucket, or the server started one of its own. Takes seconds. */
async function backupDone(deps: LiveDeps) {
  const end = deps.now() + 10 * MINUTE;
  for (let told = false; ; told = true) {
    if (!backupRunning(await deps.admin<BackupsResponse>('backups'), deps.now())) return;
    if (deps.now() > end)
      throw new Stop(
        'The server has been busy with a backup for 10 minutes, so nothing was deployed. Look with `mise run admin -- backups`, and run this again when it is done.',
      );
    if (!told) deps.say('Waiting for the server to finish a backup…');
    await deps.sleep(2000);
  }
}

async function backUp(deps: LiveDeps): Promise<{ file: string; at: string }> {
  const { backup, file } = await deps.admin<{ backup: Backup; file: string }>('backup');
  if (backup.uploadError)
    deps.say(`Note: the backup is on this computer and the server, but not in the bucket.`);
  return { file, at: backup.createdAt };
}

/**
 * The backup that everything is compared with afterwards. When a job ran while it was made, what that job
 * did would look like something the update did: then it is made again.
 */
async function backUpQuietly(deps: LiveDeps): Promise<{ file: string; at: string }> {
  for (let tries = 1; ; tries++) {
    await quiet(deps);
    deps.say('Making a backup…');
    const made = await backUp(deps);
    const work = await workSince(deps, made.at);
    if (!work.length) return made;
    if (tries === 5)
      throw new Stop(
        `The server keeps being busy (${work.join(', ')}). Nothing has changed. Run this again later.`,
      );
    deps.say(`The server started something meanwhile (${work.join(', ')}), so once more.`);
  }
}

function requireBranch(deps: LiveDeps, commit: string) {
  deps.git('fetch', '--quiet', 'origin', BRANCH);
  if (deps.git('rev-parse', 'origin/live') !== commit)
    throw new Stop('The live branch moved. Check what is running before continuing.');
}

async function healthy(deps: LiveDeps, commit: string, version: string) {
  requireBranch(deps, commit);
  const { status } = await deps.admin<{ status: StatusResponse }>('check');
  if (status.version !== version || status.setupNeeded)
    throw new Stop(`The server isn't ready at ${version}. No app update was sent.`);
}

/** Has the platform run what `to` says, and makes sure that it does. `down`: the server doesn't answer now. */
async function moveServer(deps: LiveDeps, from: string, to: string, version: string, down = false) {
  const now = down ? null : await deps.admin<{ status: StatusResponse }>('check');
  const liveNow = deps.git('rev-parse', `origin/${BRANCH}`);
  if (liveNow === to && now?.status.version === version) {
    deps.say(`The server runs ${version} already.`);
    return;
  }
  if (!down) await backupDone(deps);
  if (liveNow !== to)
    deps.git(
      'push',
      '--quiet',
      `--force-with-lease=refs/heads/${BRANCH}:${from}`,
      'origin',
      `${to}:refs/heads/${BRANCH}`,
    );
  requireBranch(deps, to);
  deps.say(`Deploying ${version}…`);
  const started = deps.now();
  const { status } = await deps.admin<{ status: StatusResponse | null }>(
    'deploy',
    ...(down ? ['--force'] : []),
  );
  if (status?.version !== version)
    throw new Stop(
      `The server restarted, but says it is ${status?.version ?? 'unknown'}, not ${version}. Does the platform follow the branch "${BRANCH}", and is CARREL_IMAGE unset there? See the wiki, Deploying.`,
    );
  deps.say(`The server runs ${version}, after ${formatDuration(deps.now() - started)}.`);
}

/** A second backup, compared with the one from before the deploy. Throws when rows changed that shouldn't have. */
async function compareRows(deps: LiveDeps, state: State, version: string, accept: string[]) {
  const { say } = deps;
  // Made by the worker, so this also shows that the worker runs.
  say('Making a second backup, and comparing every row with the first…');
  const { file: after } = await backUp(deps);
  if (after === state.backup) throw new Stop('The two backups must be different.');
  const c = deps.compare(state.backup!, after);
  const { notes, problems } = judge(c, accept);
  for (const n of notes) say(`  ${n}`);
  // Not how many came: after going back, the database may have kept some.
  const all = deps
    .git('ls-tree', '--name-only', 'HEAD', 'apps/server/drizzle/')
    .split('\n')
    .filter((f) => f.endsWith('.sql')).length;
  if (c.migrations.after !== all)
    problems.push(`the database has had ${c.migrations.after} updates; ${version} has ${all}`);
  if (problems.length) {
    const work = state.backupAt ? await workSince(deps, state.backupAt) : [];
    throw new Stop(
      `Rows changed that shouldn't have:\n${problems.map((p) => `  ${p}`).join('\n')}\nBoth backups are kept (${basename(state.backup!)}, ${basename(after)}).${work.length ? ` The server also worked on something meanwhile (${work.join(', ')}), which may be all it is: look at what that did.` : ''} If the change is meant to be, or somebody just did that by hand, run this again with --accept=<table>.`,
    );
  }
  say(`  Compared ${c.rows.toLocaleString('en-US')} rows in ${c.tables} tables.`);
}

/** Opens the main pages in a browser, and throws with what failed. */
async function lookAtServer(deps: LiveDeps) {
  deps.say('Looking at the server in a browser…');
  const { ok, failed } = await deps.look();
  if (!ok)
    throw new Stop(
      [
        'The look at the live server failed:',
        ...(failed.length ? failed : ['it ended before it could say why']).map((l) => `  ${l}`),
        'When that can have been chance, run this again. Only what is missing is done.',
      ].join('\n'),
    );
  deps.say('  Every page works, and no saved place changed.');
}

const describe = (c: Changes) =>
  [
    c.migrations.length
      ? `The database changes (${c.migrations.join(', ')}).`
      : 'The database stays as it is.',
    c.app ? 'The Android app changes.' : 'The Android app stays as it is.',
  ].join(' ');

const HOW_BACK = (c: Changes) =>
  c.migrations.length
    ? 'The way back needs the database taken back too: see the wiki, Deploying → Going back.'
    : 'The way back: `mise run release:live -- --back`.';

const older = (a: string, b: string) => a.localeCompare(b, 'en', { numeric: true }) < 0;

/**
 * Whether installed apps need an over-the-air update, and whether they can have one. The file of the release may
 * be from an earlier one (reuse.ts), so that somebody who installs it now can need the update too.
 */
async function appPlan(
  deps: LiveDeps,
  facts: ReleaseFacts,
  served: ServedUpdate | null,
  from: string,
): Promise<{ publish: boolean; newApp: boolean }> {
  if (served?.version === facts.version) return { publish: false, newApp: false };
  const changed = (version: string) => changesBetween(`v${version}`, facts.commit, deps.git).app;
  const { version: built = facts.version } = facts.android;
  // An app leaves updates alone that are older than itself.
  const file = built !== facts.version && (!served || older(served.version, built));
  const fileNeeds = file && changed(built);
  let base = served?.version;
  if (!base) {
    // Nothing was ever published for this app: is it the one people have, or a new one?
    base = (JSON.parse(deps.git('show', `${from}:apps/mobile/package.json`)) as { version: string })
      .version;
    const res = await deps.fetch(
      `https://github.com/${REPO}/releases/download/v${base}/release.json`,
    );
    const runtime = res.ok
      ? ((await res.json()) as ReleaseFacts).android.runtimeVersion
      : APP_BEFORE[`v${base}`];
    if (runtime !== facts.android.runtimeVersion) return { publish: fileNeeds, newApp: true };
  }
  return { publish: fileNeeds || changed(base), newApp: false };
}

const project = (deps: LiveDeps) => {
  const id = /EAS_PROJECT_ID = '([0-9a-f-]{36})'/.exec(
    deps.git('show', 'HEAD:apps/mobile/app.config.ts'),
  )?.[1];
  if (!id) throw new Error('apps/mobile/app.config.ts names no EAS project.');
  return id;
};

export async function goLive(deps: LiveDeps, options: Options): Promise<void> {
  const { say } = deps;
  if (deps.git('status', '--porcelain'))
    throw new Stop('This checkout has changes of its own. Use a clean one.');
  deps.git('fetch', '--quiet', '--tags', 'origin', 'main', BRANCH);
  const commit = deps.git('rev-parse', 'HEAD');
  const version = versionAt('HEAD', deps.git);
  let tagged = '';
  try {
    tagged = deps.git('rev-parse', '--verify', '--quiet', `refs/tags/v${version}^{commit}`);
  } catch {
    /* no such tag */
  }
  if (tagged !== commit || deps.git('merge-base', commit, 'origin/main') !== commit)
    throw new Stop(
      `This checkout isn't exactly at a release. Take the newest: git switch --detach "$(git tag --list 'v*' --sort=-v:refname | head -1)"`,
    );
  const facts = await readRelease(deps, version);
  if (facts.commit !== commit) throw new Stop(`Release ${version} was made from another commit.`);
  if (
    !deps
      .git('show', 'HEAD:docker-compose.yml')
      .includes(`CARREL_IMAGE:-${facts.image}:${version}}`)
  )
    throw new Stop(`docker-compose.yml at v${version} doesn't name the image of ${version}.`);

  const live = deps.git('rev-parse', `origin/${BRANCH}`);
  const saved = deps.state.read(version);
  if (saved?.back === 'started') throw new Stop('Finish going back with --back first.');
  const state: State = (live === commit && saved) || { from: live };
  const save = (change: Partial<State>) => {
    Object.assign(state, change);
    deps.state.write(version, state);
  };
  if (state.done && live === commit) {
    await healthy(deps, commit, version);
    say(`Carrel ${version} is live already.`);
    return;
  }
  if (state.from === commit)
    throw new Stop(
      `The branch "${BRANCH}" is at ${version} already, but this computer doesn't know what ran before, so nothing can be compared. Look with \`mise run admin -- check\` and \`mise run check:live\`.`,
    );
  if (live !== commit && deps.git('merge-base', live, commit) !== live)
    throw new Stop(
      `What runs now (${short(live)}) isn't part of ${version}. To go to an older version use --back.`,
    );
  const before = versionAt(state.from, deps.git);
  const changes = changesBetween(state.from, commit, deps.git);
  say(`Carrel ${before} (${short(state.from)}) → ${version} (${short(commit)})`);
  say(describe(changes));

  const now = await deps.admin<{ status: StatusResponse }>('check').catch((e: unknown) => {
    throw live === commit ? withAdvice(e, HOW_BACK(changes)) : e;
  });
  if (live !== commit && now.status.version !== before)
    throw new Stop(
      `The server says it runs ${now.status.version}, but the branch "${BRANCH}" is at ${before}. Find out why before anything else changes.`,
    );
  const needed = (ref: string) => settingsNeeded(deps.git('show', `${ref}:docker-compose.yml`));
  const had = needed(state.from);
  const missing = [...needed('HEAD')].filter((s) => !had.has(s));
  if (missing.length && !options.accept.includes('settings'))
    throw new Stop(
      `This version doesn't start without new settings: ${missing.join(', ')}. Have them set on the server first, then add --accept=settings.`,
    );
  if (changes.settings.length)
    say(`New settings that may be set (.env.example): ${changes.settings.join(', ')}`);

  const eas = project(deps);
  const served = await servedUpdate(deps.fetch, eas, facts.android.runtimeVersion);
  if (state.update === undefined) state.update = served;
  state.runtime = facts.android.runtimeVersion;
  if (state.publishing && served?.version !== version && !options.accept.includes('retry_update'))
    throw new Stop(
      'A previous update may have been sent. Only if Expo has no such update, add --accept=retry_update.',
    );
  const app = await appPlan(deps, facts, served, state.from);
  const NEW_APP = `Installed apps can't be updated over the air: people install the new APK from the release (${facts.android.apk}).`;
  if (app.newApp) say(NEW_APP);
  if (app.publish)
    say(`${app.newApp ? 'That app gets' : 'Installed apps get'} an over-the-air update.`);
  else if (!app.newApp) say('Installed apps need no update.');
  if (options.dryRun) {
    say(
      `This was a dry run. Without it: ${changes.migrations.length ? 'rehearse the database update on the newest backup, ' : ''}wait until no job runs, back up, deploy, back up again and compare, look at the server${app.publish ? ', update the apps' : ''}.`,
    );
    return;
  }

  // Also when an earlier try got no further than moving the branch: a job was in the way, and has changed
  // rows since the backup of that time.
  if (live !== commit || now.status.version === before) {
    if (changes.migrations.length) {
      say('Rehearsing the database update on a copy of the newest backup…');
      const { file } = await deps.admin<{ file: string }>('backup', '--latest');
      if (!(await deps.command('mise', 'run', 'rehearse', '--', file, '--old', state.from)))
        throw new Stop(
          `The rehearsal failed. Nothing has changed on the server. Run the rehearsal privately to see why before releasing a fix.`,
        );
    }
    const { file, at } = await backUpQuietly(deps);
    // A deploy that took very long may have ended just now: then this isn't from before it, the other one is.
    const { status } = await deps.admin<{ status: StatusResponse }>('check');
    if (!state.backup || status.version === before) save({ backup: file, backupAt: at });
  }
  if (!state.backup) throw new Stop('The first backup is missing, so nothing can be compared.');
  try {
    await moveServer(deps, state.from, commit, version);
  } catch (e) {
    throw withAdvice(
      e,
      `If it only took long, or a job or backup was in the way, run this again. If the server is down: ${HOW_BACK(changes)}`,
    );
  }

  // Both at the same time: neither changes what the other looks at. Each is seen through whatever the other
  // finds, so that everything that is wrong is said at once; and a comparison that passed is remembered.
  const checks = [
    state.compared
      ? Promise.resolve()
      : compareRows(deps, state, version, options.accept).then(() => save({ compared: true })),
    lookAtServer(deps),
  ];
  const wrong = (await Promise.allSettled(checks)).filter((c) => c.status === 'rejected');
  if (wrong.length) {
    const reasons = wrong.map((c) => sayable(c.reason));
    throw new Stop(`${reasons.join('\n')}\nNo app update was sent. ${HOW_BACK(changes)}`);
  }
  await healthy(deps, commit, version);
  if (app.publish) {
    if (deps.git('rev-parse', 'HEAD') !== commit || deps.git('status', '--porcelain'))
      throw new Stop('The checkout changed during the release.');
    if (!(await deps.command('bash', 'apps/mobile/scripts/eas.sh', 'verify', state.runtime)))
      throw new Stop('The Android fingerprint differs from the released APK. No update was sent.');
    say('Publishing the update of the Android app…');
    save({ publishing: true });
    if (
      !(await deps.command(
        'bash',
        'apps/mobile/scripts/eas.sh',
        'release',
        state.runtime,
        `Carrel ${version}`,
      ))
    )
      throw new Stop('Check whether the update reached Expo before trying again.');
    for (let i = 0; ; i++) {
      const is = await servedUpdate(deps.fetch, eas, facts.android.runtimeVersion);
      if (is?.version === version) break;
      if (i > 30)
        throw new Stop(
          `The update was published, but phones aren't offered it. Is the app in this checkout the one in the release (runtime ${short(facts.android.runtimeVersion)})?`,
        );
      await deps.sleep(2000);
    }
    say('Phones are offered it: they load it at the next start, and use it at the one after.');
  }
  save({ done: true, publishing: false });
  say(
    `Carrel ${version} is live.${app.newApp ? ` ${NEW_APP}` : ''} The way back, should it be needed: ${changes.migrations.length ? 'see the wiki, Deploying → Going back.' : '`mise run release:live -- --back`.'}`,
  );
}

export async function goBack(deps: LiveDeps, options: Options): Promise<void> {
  const { say } = deps;
  deps.git('fetch', '--quiet', '--tags', 'origin', 'main', BRANCH);
  if (deps.git('status', '--porcelain')) throw new Stop('Use a clean release checkout.');
  const now = deps.git('rev-parse', 'origin/live');
  const live = deps.git('rev-parse', 'HEAD');
  const current = versionAt(live, deps.git);
  const state = deps.state.read(current);
  if (
    !state?.backup ||
    !state.runtime ||
    deps.git('rev-parse', `refs/tags/v${current}^{commit}`) !== live
  )
    throw new Stop('Use the release checkout and computer that put this version live.');
  const to = state.from;
  if (state.back === 'done' && now === to) {
    say('Already back at the previous release.');
    return;
  }
  if (now !== live && !(state.back === 'started' && now === to))
    throw new Stop('The live branch has moved since this release.');
  const version = versionAt(to, deps.git);
  if (to === live || deps.git('merge-base', to, live) !== to)
    throw new Stop(`${version} (${short(to)}) isn't older than what runs now (${current}).`);
  const changes = changesBetween(to, live, deps.git);
  say(`Going back: Carrel ${current} (${short(live)}) → ${version} (${short(to)})`);
  if (changes.migrations.includes('0018'))
    throw new Stop(
      'Going back across 0018 needs the old worker kept stopped while anyone is removed. Leave 0018 installed. See Deploying → Going back.',
    );
  // The last source build predates release.json. Check every published image by digest.
  const source =
    version === '0.1.0' && /^    build: \.$/m.test(deps.git('show', `${to}:docker-compose.yml`));
  const previous = source ? null : await readRelease(deps, version);
  if (previous && previous.commit !== to)
    throw new Stop('The earlier image belongs to another commit.');
  if (changes.migrations.length && !options.accept.includes('database'))
    throw new Stop(
      `The database was changed since (${changes.migrations.join(', ')}), and ${version} may not work with it as it is. Read the wiki, Deploying → Going back: it says which of these an older version can live with, and how to take the others back (apps/server/drizzle/undo) or restore the backup${state?.backup ? ` ${basename(state.backup)}` : ''}. When the database is ready, run this again with --accept=database.`,
    );
  if (options.dryRun) {
    say('This was a dry run. Without it: back up, deploy the older version, look at the server.');
    return;
  }
  // No waiting for jobs here: the deploy refuses while they run.
  const down = options.accept.includes('no_backup');
  if (!down && !state.back) {
    say('Making a backup…');
    await backUp(deps).catch((e: unknown) => {
      throw withAdvice(
        e,
        `Nothing has changed. If the server is down, go back without a new backup: add no_backup to --accept.${state?.backup ? ` The one from before the update is ${basename(state.backup)}.` : ''}`,
      );
    });
  }
  deps.state.write(current, { ...state, back: 'started' });
  await moveServer(deps, live, to, version, down);
  await lookAtServer(deps).catch((e: unknown) => {
    throw withAdvice(
      e,
      `The server runs ${version} again, but going back isn't finished: run this again.`,
    );
  });
  await healthy(deps, to, version);
  const update = state.update;
  if (changes.app) {
    const runtime = previous?.android.runtimeVersion ?? APP_BEFORE['v0.3.0'];
    const served = await servedUpdate(deps.fetch, project(deps), state.runtime);
    if (served?.version === current) {
      if (!update || update.version === current || runtime !== state.runtime)
        throw new Stop(
          'The server is back. No matching previous update is recorded. Check Expo before changing phones.',
        );
      say('Giving phones the app from before…');
      if (
        !(await deps.command(
          'bash',
          'apps/mobile/scripts/eas.sh',
          'republish',
          update.group,
          `Back to Carrel ${version}`,
        )) ||
        (await servedUpdate(deps.fetch, project(deps), state.runtime))?.version !== update.version
      )
        throw new Stop('The server is back, but the app isn’t. Run this again.');
    }
  }
  deps.state.write(current, { ...state, back: 'done' });
  say(`Back at Carrel ${version}. Fix what was wrong on main; the fix becomes the next release.`);
}

/** The message of an error of our own. Another one can have rows of the database in it, or a login. */
const sayable = (e: unknown) =>
  e instanceof Stop || e instanceof ConfigError
    ? e.message
    : 'Unexpected failure. Check the current step privately.';

const withAdvice = (e: unknown, advice: string) =>
  new Stop(`${e instanceof Error ? e.message : String(e)}\n${advice}`);

// ------------------------------------------------------------------------------ on this computer

/** Takes everything private from the config out of a text. */
export function hider(config: AdminConfig): (text: string) => string {
  const secrets: [string, string][] = [];
  const add = (secret: string | undefined, name: string) => {
    if (secret) secrets.push([secret, name]);
  };
  const address = (url: string | undefined, name: string) => {
    if (!url) return;
    const { origin, host, hostname, pathname } = new URL(url);
    if (name === '<webhook>') add(pathname.split('/').at(-1), name);
    for (const part of [url, origin, host, hostname]) add(part, name);
  };
  add(config.password, '<password>');
  add(config.email, '<email>');
  address(config.deployWebhook, '<webhook>');
  address(config.url, '<server>');
  secrets.sort((a, b) => b[0].length - a[0].length);
  return (text) => secrets.reduce((t, [secret, name]) => t.replaceAll(secret, name), text);
}

export function realDeps(config: AdminConfig): LiveDeps {
  const hide = hider(config);
  const say = (text: string) =>
    console.log(hide(`${new Date().toTimeString().slice(0, 5)}  ${text}`));
  const folder = join(config.configDir, 'releases');
  return {
    async admin<T>(...args: string[]) {
      const out: string[] = [];
      const code = await runAdmin([...args, '--json'], {
        env: process.env,
        // `deploy` waits for a server that is away by itself.
        ...(args[0] === 'deploy'
          ? {}
          : { fetch: patient(fetch, args[0] === 'check' ? MOMENT : MINUTES) }),
        out: (t) => out.push(t),
        err: () => {},
      });
      if (code)
        throw new Stop(
          `\`mise run admin -- ${args.join(' ')}\` failed. Check the command privately.`,
        );
      return JSON.parse(out.join('\n')) as T;
    },
    git: (...args) => git('-C', root, ...args),
    command: (bin, ...args) =>
      new Promise((done, fail) => {
        // A failed restore or build can print database contents or credentials.
        const child = spawn(bin, args, { cwd: root, stdio: 'ignore' });
        child.on('error', fail);
        child.on('close', (code) => done(code === 0));
      }),
    look: () =>
      new Promise((done, fail) => {
        // This one prints nothing private as long as it isn't asked for titles (live/check.ts).
        const child = spawn('mise', ['run', 'check:live'], {
          cwd: root,
          stdio: ['ignore', 'pipe', 'ignore'],
        });
        let text = '';
        child.stdout.setEncoding('utf8').on('data', (t: string) => (text += t));
        child.on('error', fail);
        child.on('close', (code) => done({ ok: code === 0, failed: whatFailed(text) }));
      }),
    fetch: patient(fetch, MINUTES),
    compare: (before, after) => compareBackups(before, after, root),
    state: {
      read(version) {
        try {
          return JSON.parse(readFileSync(join(folder, `${version}.json`), 'utf8')) as State;
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
          throw e;
        }
      },
      write(version, state) {
        mkdirSync(folder, { recursive: true, mode: 0o700 });
        const file = join(folder, `${version}.json`);
        writeFileSync(file + '.tmp', `${JSON.stringify(state, null, 2)}\n`, {
          mode: 0o600,
          flush: true,
        });
        renameSync(file + '.tmp', file);
      },
    },
    say,
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    now: Date.now,
  };
}

export async function withReleaseLock(configDir: string, run: () => Promise<void>) {
  mkdirSync(configDir, { recursive: true, mode: 0o700 });
  const lock = join(configDir, 'release.lock');
  try {
    mkdirSync(lock, { mode: 0o700 });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
    throw new Stop(
      'Another release may be running. Only after checking it stopped, remove the empty release.lock directory in the config folder.',
    );
  }
  try {
    await run();
  } finally {
    rmdirSync(lock);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const options = parseOptions(process.argv.slice(2));
  let hide = (text: string) => text;
  try {
    if (!options) {
      console.error('Usage: mise run release:live [-- --dry-run] [--back] [--accept=<what,…>]');
      process.exitCode = 2;
    } else {
      const config = loadConfig(process.env);
      hide = hider(config);
      if (!config.deployWebhook) throw new ConfigError('CARREL_DEPLOY_WEBHOOK is missing.');
      const deps = realDeps(config);
      if (config.deployBranch && config.deployBranch !== BRANCH)
        throw new Stop('The deploy branch must be live.');
      await withReleaseLock(config.configDir, () =>
        options.back ? goBack(deps, options) : goLive(deps, options),
      );
    }
  } catch (e) {
    console.error(hide(`\nSTOPPED: ${sayable(e)}`));
    process.exitCode = 1;
  }
}
