/**
 * Whether a release can offer the Android app of the release before it again, instead of building the same one:
 *
 *   node apps/admin/src/release/reuse.ts <this commit's fingerprint> [<version it has to come from>]
 *
 * It gets the app from the latest published release into dist-apk/ with an android.json, and writes
 * `from=<that release>` to $GITHUB_OUTPUT, when all of this holds:
 *
 *  - The app has this commit's fingerprint: nothing native changed, and it takes this release's over-the-air
 *    updates. That is also how a new phone gets what changed since the file was built.
 *  - The file is the one that release was published with, by its sha256, and signed with Carrel's key.
 *  - It isn't too old for this server (MIN_APP_API_LEVEL), nor older than 0.5.1.
 *  - Nobody asked for a new one, with the label `build: new app` on the release pull request.
 *
 * Anything else, also an error, leaves `from` out, and a new app is built. With a second argument it fails
 * instead: release.yml's last job looks at the same file once more, of that same release, even if another one was
 * published meanwhile.
 * Runs as it is with Node, from the released commit, and never sees the signing key.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { git, type Git } from './changes.ts';
import { gitHub, REPO, type GitHub } from './github.ts';
import type { ReleaseFacts } from './publish.ts';

/** On a release pull request: build a new Android app, whatever the fingerprint says. */
export const NEW_APP = 'build: new app';
/** The app of 0.3.0 asks an old address first. */
const OLDEST = '0.5.1';
/** SHA-256 of the certificate that every APK of Carrel is signed with. (Every APK contains it.) */
export const CERTIFICATE = 'de6b8b8c120f4ecc88767427f1d2fd2f5549dc22baf3094c7421c133a67f159c';

/** What release.yml's jobs hand on about the app in dist-apk/. */
export type Android = Omit<ReleaseFacts['android'], 'apk' | 'sha256'>;

export interface ReuseDeps {
  gh: Pick<GitHub, 'api'>;
  /** A file of a published release. */
  asset: (tag: string, name: string) => Promise<Buffer>;
  git: Git;
  /** What is in an APK, read with the Android SDK. */
  look: (apk: Buffer) => { fingerprint: string; versionCode: number; certificates: string[] };
}

const VERSION = /^\d+\.\d+\.\d+$/;
const older = (a: string, b: string) => {
  const [x, y] = [a, b].map((v) => v.split('.').map(Number));
  const i = x!.findIndex((n, at) => n !== y![at]);
  return i >= 0 && x![i]! < y![i]!;
};

/** The app to offer again and the release it comes from. Throws with the reason when there is none. */
export async function reusable(
  deps: ReuseDeps,
  release: { version: string; commit: string },
  fingerprint: string,
  picked?: string,
): Promise<{ from: string; name: string; apk: Buffer; android: Android }> {
  const must = (ok: boolean, why: string) => {
    if (!ok) throw new Error(why);
  };
  must(/^[0-9a-f]{40}$/.test(fingerprint), 'this commit has no fingerprint');

  const latest = await deps.gh.api<{ tag_name: string; draft: boolean; prerelease: boolean }>(
    'GET',
    picked ? `/releases/tags/v${picked}` : '/releases/latest',
  );
  const from = latest.tag_name.replace(/^v/, '');
  must(
    !latest.draft && !latest.prerelease && VERSION.test(from),
    'the latest release is no version',
  );
  must(!picked || from === picked, `GitHub gave ${from} for ${picked}`);
  must(older(from, release.version), `the latest release, ${from}, isn't before this one`);

  const facts = JSON.parse(
    (await deps.asset(`v${from}`, 'release.json')).toString(),
  ) as ReleaseFacts;
  must(facts.version === from, `release.json of ${from} is for ${facts.version}`);
  const { android } = facts;
  must(
    android.runtimeVersion === fingerprint,
    `the native part changed: ${android.runtimeVersion} in ${from}, now ${fingerprint}`,
  );
  // Which version the file was built as; releases from before it could be another one don't say.
  const built = android.version ?? from;
  must(
    VERSION.test(built) && android.apk === `carrel-${built}.apk`,
    `${from} has no app that says which version it is`,
  );
  must(!older(built, OLDEST), `the app of ${built} is too old to give to new people`);
  must(!older(from, built), `the app of ${from} says it is from ${built}`);

  const level = (ref: string, name: string) => {
    const file = deps.git('show', `${ref}:packages/shared/src/version.ts`);
    const n = new RegExp(`^export const ${name} = (\\d+);$`, 'm').exec(file)?.[1];
    must(!!n, `no ${name} in ${ref}`);
    return Number(n);
  };
  const [has, wants] = [
    level(`v${built}`, 'API_LEVEL'),
    level(release.commit, 'MIN_APP_API_LEVEL'),
  ];
  must(has >= wants, `the server wants API level ${wants}, and the app of ${built} has ${has}`);

  const apk = await deps.asset(`v${from}`, android.apk);
  const sha256 = createHash('sha256').update(apk).digest('hex');
  must(sha256 === android.sha256, `${android.apk} isn't the file that ${from} was published with`);
  const inside = deps.look(apk);
  must(inside.fingerprint === fingerprint, `${android.apk} has another fingerprint inside`);
  must(inside.versionCode === android.versionCode, `${android.apk} has another version code`);
  must(
    inside.certificates.length === 1 && inside.certificates[0] === CERTIFICATE,
    `${android.apk} isn't signed with Carrel's key`,
  );

  // Last, so that a dry run, which has no release pull request, gets this far and shows that the rest holds.
  const pulls = await deps.gh.api<{ merge_commit_sha: string; labels: { name: string }[] }[]>(
    'GET',
    `/commits/${release.commit}/pulls?per_page=100`,
  );
  const merged = pulls.filter((p) => p.merge_commit_sha === release.commit);
  must(
    merged.length === 1,
    `${android.apk} would do, but ${merged.length} release pull requests became this commit`,
  );
  const labels = merged[0]!.labels.map((l) => l.name);
  must(!labels.includes(NEW_APP), `somebody asked for a new app, with the label "${NEW_APP}"`);
  return {
    from,
    name: android.apk,
    apk,
    android: { version: built, runtimeVersion: fingerprint, versionCode: android.versionCode },
  };
}

const TEMPORARY = 'dist-apk/unchecked.apk';
function look(apk: Buffer) {
  const sdk = process.env.ANDROID_HOME;
  if (!sdk) throw new Error('ANDROID_HOME is missing');
  const newest = readdirSync(join(sdk, 'build-tools'))
    .toSorted((a, b) => a.localeCompare(b, 'en', { numeric: true }))
    .at(-1)!;
  const run = (tool: string, ...args: string[]) =>
    execFileSync(tool, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  const tools = join(sdk, 'build-tools', newest);
  writeFileSync(TEMPORARY, apk);
  try {
    return {
      fingerprint: run('unzip', '-p', TEMPORARY, 'assets/fingerprint').trim(),
      versionCode: Number(
        / versionCode='(\d+)'/.exec(run(join(tools, 'aapt2'), 'dump', 'badging', TEMPORARY))?.[1],
      ),
      // Fails when the signature doesn't fit the file.
      certificates: [
        ...run(join(tools, 'apksigner'), 'verify', '--print-certs', TEMPORARY).matchAll(
          /certificate SHA-256 digest: ([0-9a-f]{64})$/gm,
        ),
      ].map((m) => m[1]!),
    };
  } finally {
    rmSync(TEMPORARY);
  }
}

async function asset(tag: string, name: string) {
  const res = await fetch(`https://github.com/${REPO}/releases/download/${tag}/${name}`);
  if (!res.ok) throw new Error(`GitHub answered ${res.status} for ${name} of ${tag}`);
  return Buffer.from(await res.arrayBuffer());
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const [fingerprint = '', wanted] = process.argv.slice(2);
  const { COMMIT: commit = '', VERSION: version = '', GITHUB_OUTPUT: output } = process.env;
  try {
    mkdirSync('dist-apk', { recursive: true });
    const deps = { gh: gitHub(), asset, git, look };
    const app = await reusable(deps, { version, commit }, fingerprint, wanted);
    writeFileSync(`dist-apk/${app.name}`, app.apk);
    writeFileSync('dist-apk/android.json', `${JSON.stringify(app.android)}\n`);
    if (output) appendFileSync(output, `from=${app.from}\n`);
    console.log(`Nothing native changed since ${app.from}: ${app.name} is offered again.`);
  } catch (e) {
    const why = e instanceof Error ? e.message : String(e);
    if (wanted) throw e;
    console.log(`A new Android app is built: ${why}.`);
  }
}
