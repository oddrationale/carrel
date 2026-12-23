/**
 * Puts a published release on the owner's server and phones, or goes back to the version before:
 *
 *   mise run release:live                     the release this checkout is at (git switch --detach v0.5.0)
 *   mise run release:live -- --dry-run        what it would do; changes nothing
 *   mise run release:live -- --back           the version that ran before (or --back=0.4.0)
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
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { Backup, BackupsResponse, Job, StatusResponse } from '@carrel/client';
import { run as runAdmin } from '../admin.js';
import { ConfigError, loadConfig, type AdminConfig } from '../config.js';
import { formatDuration } from '../deploy.js';
import { changesBetween, git, versionAt, type Changes, type Git } from './changes.js';
import { compareBackups, judge, type Comparison } from './compare.js';
import { REPO } from './github.js';
import { APP_BEFORE, type ReleaseFacts } from './publish.js';
import { waitFor } from './timing.js';

const MINUTE = 60_000;
const BRANCH = 'live';
const root = process.env.CARREL_ROOT ?? resolve(fileURLToPath(import.meta.url), '../../../../..');

/** Something isn't as it should be. The message says what to do. */
export class Stop extends Error {}

export interface Options {
  dryRun: boolean;
  /** Go back: to this version, or '' for the one before */
  back?: string;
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
  /** Going back only: the commit it goes to */
  to?: string;
  /** The backup from just before */
  backup?: string;
  rehearsed?: boolean;
  compared?: boolean;
  looked?: boolean;
  /** What phones got before */
  update?: ServedUpdate | null;
  done?: boolean;
}

export interface LiveDeps {
  /** An admin command's answer as data. Throws Stop with its message when it fails. */
  admin: <T>(...args: string[]) => Promise<T>;
  git: Git;
  /** Runs a command with its output shown; whether it succeeded. */
  command: (bin: string, ...args: string[]) => Promise<boolean>;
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
    const version = /^--back=v?(\d+\.\d+\.\d+)$/.exec(a)?.[1];
    if (a === '--') continue;
    else if (a === '--dry-run') options.dryRun = true;
    else if (a === '--back') options.back = '';
    else if (version) options.back = version;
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
  const part = /name="manifest"[^]*?\r?\n\r?\n(\{.*\})\r?\n/.exec(await res.text())?.[1];
  if (!part) return null; // Told to go back to what the app came with.
  const manifest = JSON.parse(part) as {
    metadata: { updateGroup: string };
    extra: { expoClient: { version: string } };
  };
  return { version: manifest.extra.expoClient.version, group: manifest.metadata.updateGroup };
}

const settingsNeeded = (text: string) =>
  new Set([...text.matchAll(/\$\{([A-Z0-9_]+):\?/g)].map((m) => m[1]!));

// ------------------------------------------------------------------------------ the steps

/** Waits for a moment without jobs, scans and the daily backup. */
async function quiet(deps: LiveDeps) {
  const { items } = await deps.admin<BackupsResponse>('backups');
  const daily = items.filter((b) => b.kind !== 'manual').map((b) => new Date(b.createdAt));
  const end = deps.now() + 90 * MINUTE;
  let told = '';
  for (;;) {
    const jobs = await deps.admin<Job[]>('jobs');
    const wait = waitFor(new Date(deps.now()), daily);
    if (!jobs.length && !wait) return;
    if (deps.now() > end)
      throw new Stop(
        `Gave up after 90 minutes: ${jobs.length ? `${jobs.length} jobs are running (\`mise run admin -- jobs\`)` : 'no quiet moment'}. Nothing has changed. Run this again later.`,
      );
    const why = jobs.length
      ? `Waiting for ${jobs.length === 1 ? 'a job' : `${jobs.length} jobs`} to finish (${[...new Set(jobs.map((j) => j.kind))].join(', ')})…`
      : `Waiting ${Math.ceil(wait / MINUTE)} minutes, clear of the next scan or backup…`;
    if (told !== why) deps.say(why);
    told = why;
    await deps.sleep(jobs.length ? 20_000 : Math.min(wait, MINUTE));
  }
}

async function backUp(deps: LiveDeps): Promise<string> {
  const { backup, file } = await deps.admin<{ backup: Backup; file: string }>('backup');
  if (backup.uploadError)
    deps.say(`Note: the backup is on this computer and the server, but not in the bucket.`);
  return file;
}

/** Has the platform run what `to` says, and makes sure that it does. `down`: the server doesn't answer now. */
async function moveServer(deps: LiveDeps, from: string, to: string, version: string, down = false) {
  const now = down ? null : await deps.admin<{ status: StatusResponse }>('check');
  const liveNow = deps.git('rev-parse', `origin/${BRANCH}`);
  if (liveNow === to && now?.status.version === version) {
    deps.say(`The server runs ${version} already.`);
    return;
  }
  if (liveNow !== to)
    deps.git(
      'push',
      '--quiet',
      `--force-with-lease=refs/heads/${BRANCH}:${from}`,
      'origin',
      `${to}:refs/heads/${BRANCH}`,
    );
  deps.git('fetch', '--quiet', 'origin', BRANCH);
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

/** Whether installed apps need an over-the-air update, or can't have one. */
async function appPlan(
  deps: LiveDeps,
  facts: ReleaseFacts,
  served: ServedUpdate | null,
  from: string,
): Promise<'publish' | 'nothing' | 'new app'> {
  if (served?.version === facts.version) return 'nothing';
  let base = served?.version;
  if (!base) {
    // Nothing was ever published for this app: is it the one people have, or a new one?
    base = versionAt(from, deps.git);
    const res = await deps.fetch(
      `https://github.com/${REPO}/releases/download/v${base}/release.json`,
    );
    const runtime = res.ok
      ? ((await res.json()) as ReleaseFacts).android.runtimeVersion
      : APP_BEFORE[`v${base}`];
    if (runtime !== facts.android.runtimeVersion) return 'new app';
  }
  return changesBetween(`v${base}`, facts.commit, deps.git).app ? 'publish' : 'nothing';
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
  if (tagged !== commit)
    throw new Stop(
      `This checkout isn't exactly at a release. Take the newest: git switch --detach "$(git tag --list 'v*' --sort=-v:refname | head -1)"`,
    );
  const facts = await readRelease(deps, version);
  if (facts.commit !== commit) throw new Stop(`Release ${version} was made from another commit.`);
  if (!deps.git('show', 'HEAD:docker-compose.yml').includes(`${facts.image}:${version}`))
    throw new Stop(`docker-compose.yml at v${version} doesn't name the image of ${version}.`);

  const live = deps.git('rev-parse', `origin/${BRANCH}`);
  const state: State = deps.state.read(version) ?? { from: live };
  const save = (change: Partial<State>) => {
    Object.assign(state, change);
    if (!options.dryRun) deps.state.write(version, state);
  };
  if (state.done && live === commit) {
    say(`Carrel ${version} is live already.`);
    return;
  }
  // Another version went live since this was last tried (or it was taken back): start over.
  if (live !== commit && live !== state.from)
    for (const key of Object.keys(state) as (keyof State)[]) delete state[key];
  if (live !== commit) state.from = live;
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
  const app = await appPlan(deps, facts, served, state.from);
  const APP = {
    publish: 'Installed apps get an over-the-air update.',
    nothing: 'Installed apps need no update.',
    'new app': `Installed apps can't be updated over the air: people install the new APK from the release (${facts.android.apk}).`,
  };
  say(APP[app]);
  if (options.dryRun) {
    say(
      `This was a dry run. Without it: ${changes.migrations.length ? 'rehearse the database update on the newest backup, ' : ''}wait for a quiet moment, back up, deploy, back up again and compare, look at the server${app === 'publish' ? ', update the apps' : ''}.`,
    );
    return;
  }

  if (live !== commit) {
    if (changes.migrations.length && !state.rehearsed && !options.accept.includes('rehearsal')) {
      say('Rehearsing the database update on a copy of the newest backup…');
      const { file } = await deps.admin<{ file: string }>('backup', '--latest');
      if (!(await deps.command('mise', 'run', 'rehearse', '--', file, '--old', state.from)))
        throw new Stop(
          `The rehearsal found differences (above). Nothing has changed on the server. If every one of them is meant to be, says the pull request that made the change, run this again with --accept=rehearsal. Otherwise fix it, and release that.`,
        );
      save({ rehearsed: true });
    }
    await quiet(deps);
    say('Making a backup…');
    save({ backup: await backUp(deps) });
  }
  try {
    await moveServer(deps, state.from, commit, version);
  } catch (e) {
    throw withAdvice(
      e,
      `If it only took long or a job was in the way, run this again. If the server is down: ${HOW_BACK(changes)}`,
    );
  }

  if (!state.compared) {
    // Made by the worker, so this also shows that the worker runs.
    say('Making a second backup, and comparing every row with the first…');
    const after = await backUp(deps);
    if (!state.backup) throw new Stop('The first backup is missing, so nothing can be compared.');
    const c = deps.compare(state.backup, after);
    const { notes, problems } = judge(c, options.accept);
    for (const n of notes) say(`  ${n}`);
    // Not how many came: after going back, the database may have kept some.
    const all = deps
      .git('ls-tree', '--name-only', 'HEAD', 'apps/server/drizzle/')
      .split('\n')
      .filter((f) => f.endsWith('.sql')).length;
    if (c.migrations.after !== all)
      problems.push(`the database has had ${c.migrations.after} updates; ${version} has ${all}`);
    if (problems.length)
      throw new Stop(
        `Rows changed that shouldn't have:\n${problems.map((p) => `  ${p}`).join('\n')}\nBoth backups are kept (${basename(state.backup)}, ${basename(after)}). If the change is meant to be, or somebody just did that by hand, run this again with --accept=<table>. Otherwise: ${HOW_BACK(changes)}`,
      );
    say(`  ${c.rows.toLocaleString('en-US')} rows in ${c.tables} tables: nothing is lost.`);
    save({ compared: true });
  }

  if (!state.looked) {
    if (!(await deps.command('mise', 'run', 'check:live')))
      throw new Stop(
        `The look at the live server failed (above). Once more may be enough: run this again. Otherwise: ${HOW_BACK(changes)}`,
      );
    save({ looked: true });
  }

  if (app === 'publish') {
    say('Publishing the update of the Android app…');
    if (!(await deps.command('mise', 'run', 'update', '--', `Carrel ${version}`)))
      throw new Stop('The app update wasn’t published. The server is fine. Run this again.');
    for (let i = 0; ; i++) {
      const is = await servedUpdate(deps.fetch, eas, facts.android.runtimeVersion);
      if (is?.version === version) break;
      if (i > 10)
        throw new Stop(
          `The update was published, but phones aren't offered it. Is the app in this checkout the one in the release (runtime ${short(facts.android.runtimeVersion)})?`,
        );
      await deps.sleep(6000);
    }
    say('Phones are offered it: they load it at the next start, and use it at the one after.');
  }
  save({ done: true });
  say(
    `Carrel ${version} is live.${app === 'new app' ? ` ${APP[app]}` : ''} The way back, should it be needed: ${changes.migrations.length ? 'see the wiki, Deploying → Going back.' : '`mise run release:live -- --back`.'}`,
  );
}

export async function goBack(deps: LiveDeps, options: Options): Promise<void> {
  const { say } = deps;
  deps.git('fetch', '--quiet', '--tags', 'origin', 'main', BRANCH);
  // Interrupted after the server went back? Then finish that, instead of going back one more.
  const now = deps.git('rev-parse', `origin/${BRANCH}`);
  const last = deps.state.read('back');
  const live = last && !last.done && last.to === now ? last.from : now;
  const current = versionAt(live, deps.git);
  const state = deps.state.read(current);
  if (!options.back && !state)
    throw new Stop(
      `This computer doesn't know what ran before ${current}. Say which version: --back=<version>.`,
    );
  const to = options.back
    ? deps.git('rev-parse', '--verify', `refs/tags/v${options.back}^{commit}`)
    : state!.from;
  const version = versionAt(to, deps.git);
  if (to === live || deps.git('merge-base', to, live) !== to)
    throw new Stop(`${version} (${short(to)}) isn't older than what runs now (${current}).`);
  const changes = changesBetween(to, live, deps.git);
  say(`Going back: Carrel ${current} (${short(live)}) → ${version} (${short(to)})`);
  if (changes.migrations.length && !options.accept.includes('database'))
    throw new Stop(
      `The database was changed since (${changes.migrations.join(', ')}), and ${version} may not work with it as it is. Read the wiki, Deploying → Going back: it says which of these an older version can live with, and how to take the others back (apps/server/drizzle/undo) or restore the backup${state?.backup ? ` ${basename(state.backup)}` : ''}. When the database is ready, run this again with --accept=database.`,
    );
  if (options.dryRun) {
    say('This was a dry run. Without it: back up, deploy the older version, look at the server.');
    return;
  }
  // No waiting for a quiet moment here, except for jobs: the deploy refuses while they run.
  const down = options.accept.includes('no_backup');
  if (!down) {
    say('Making a backup…');
    await backUp(deps).catch((e: unknown) => {
      throw withAdvice(
        e,
        `Nothing has changed. If the server is down, go back without a new backup: add no_backup to --accept.${state?.backup ? ` The one from before the update is ${basename(state.backup)}.` : ''}`,
      );
    });
  }
  deps.state.write('back', { from: live, to });
  await moveServer(deps, live, to, version, down);
  if (!(await deps.command('mise', 'run', 'check:live')))
    throw new Stop(`The server runs ${version}, but the look at it failed (above).`);

  const update = state?.update;
  if (changes.app && update && update.version !== current) {
    say('Giving phones the app from before…');
    if (
      !(await deps.command(
        'bash',
        'apps/mobile/scripts/eas.sh',
        'republish',
        update.group,
        `Back to Carrel ${version}`,
      ))
    )
      throw new Stop('The server is back, but the app isn’t. Run this again.');
  } else if (changes.app)
    say(
      'The Android app changed too, and which update to go back to isn’t known here: `eas update:list --branch production` shows them, `eas update:republish --group <id>` publishes one again.',
    );
  if (state) deps.state.write(current, { from: state.from });
  deps.state.write('back', { from: live, to, done: true });
  say(`Back at Carrel ${version}. Fix what was wrong on main; the fix becomes the next release.`);
}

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
    const { origin, host, hostname } = new URL(url);
    for (const part of [url, origin, host, hostname]) add(part, name);
  };
  add(config.password, '<password>');
  add(config.email, '<email>');
  address(config.deployWebhook, '<webhook>');
  address(config.url, '<server>');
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
      const errors: string[] = [];
      const code = await runAdmin([...args, '--json'], {
        env: process.env,
        out: (t) => out.push(t),
        err: (t) => errors.push(t),
      });
      if (code) throw new Stop(`\`mise run admin -- ${args.join(' ')}\`: ${errors.join('\n')}`);
      return JSON.parse(out.join('\n')) as T;
    },
    git: (...args) => git('-C', root, ...args),
    command: (bin, ...args) =>
      new Promise((done, fail) => {
        const child = spawn(bin, args, { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
        for (const stream of [child.stdout, child.stderr])
          createInterface({ input: stream }).on('line', (l) => console.log(hide(`       ${l}`)));
        child.on('error', fail);
        child.on('close', (code) => done(code === 0));
      }),
    fetch,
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
        writeFileSync(join(folder, `${version}.json`), `${JSON.stringify(state, null, 2)}\n`, {
          mode: 0o600,
        });
      },
    },
    say,
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    now: Date.now,
  };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const options = parseOptions(process.argv.slice(2));
  let hide = (text: string) => text;
  try {
    if (!options) {
      console.error(
        'Usage: mise run release:live [-- --dry-run] [--back[=<version>]] [--accept=<what,…>]',
      );
      process.exitCode = 2;
    } else {
      const config = loadConfig(process.env);
      hide = hider(config);
      if (!config.deployWebhook) throw new ConfigError('CARREL_DEPLOY_WEBHOOK is missing.');
      const deps = realDeps(config);
      await (options.back === undefined ? goLive(deps, options) : goBack(deps, options));
    }
  } catch (e) {
    const known = e instanceof Stop || e instanceof ConfigError;
    console.error(
      hide(`\nSTOPPED: ${known ? e.message : e instanceof Error ? e.stack : String(e)}`),
    );
    process.exitCode = 1;
  }
}
