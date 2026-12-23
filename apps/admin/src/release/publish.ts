/**
 * The last step of release.yml: turns release-please's notes into the ones people read (notes.md), and
 * writes release.json, from which `mise run release:live` knows exactly what this release is.
 * Runs as it is with Node: `node publish.ts <file with release-please's notes>`.
 */
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { changesBetween, git, type Changes } from './changes.ts';

export interface ReleaseFacts {
  version: string;
  commit: string;
  image: string;
  /** Of the image for every platform together: sha256:… */
  digest: string;
  android: {
    /** The app's fingerprint: which over-the-air updates it takes */
    runtimeVersion: string;
    versionCode: number;
    apk: string;
    sha256: string;
  };
}

/** The app of the last release from before release.json existed. */
export const APP_BEFORE: Record<string, string> = {
  'v0.3.0': 'bc9aa4f4d0b9486449134957730d5af39e7d66fc',
};

const WIKI = 'https://github.com/oddrationale/carrel/wiki';

export function readableNotes(
  body: string,
  facts: ReleaseFacts,
  changes: Changes,
  previousRuntime: string | undefined,
): string {
  const kept = body
    // Its own heading repeats the title of the release; the links to commits say nothing to most people.
    .replace(/^#{1,3} \[?\d+\.\d+\.\d+.*\n+/m, '')
    .replace(/ \(\[[0-9a-f]{7,}\]\([^)]*\/commit\/[0-9a-f]+\)\)/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  const newApp = previousRuntime !== facts.android.runtimeVersion;
  const updating = [
    `- **Server:** \`git fetch --tags && git switch --detach v${facts.version}\`, then \`docker compose up -d\` ([how to update](${WIKI}/Deploying#updating)). The image is \`${facts.image}:${facts.version}\`.`,
    changes.migrations.length
      ? '- **Database:** it is updated when the server starts. Make a backup first (Settings → Backups).'
      : '- **Database:** nothing changes, so you can go back to the version before at any time.',
    ...(changes.settings.length
      ? [
          `- **New settings:** ${changes.settings.map((s) => `\`${s}\``).join(', ')}, explained in \`.env.example\`.`,
        ]
      : []),
    newApp
      ? '- **Android:** this release needs a new app. Install the file below over the one you have; it doesn’t come by itself.'
      : '- **Android:** installed apps update by themselves. The file below is for a new phone.',
  ];
  return `${kept}\n\n### Updating\n\n${updating.join('\n')}\n`;
}

async function main(notesFile: string) {
  const need = (name: string) => {
    const value = process.env[name];
    if (!value) throw new Error(`${name} is missing`);
    return value;
  };
  const apk = readdirSync('dist-apk').find((f) => f.endsWith('.apk'));
  if (!apk) throw new Error('no APK in dist-apk');
  const android = JSON.parse(readFileSync('dist-apk/android.json', 'utf8')) as {
    runtimeVersion: string;
    versionCode: number;
  };
  const facts: ReleaseFacts = {
    version: need('VERSION'),
    commit: need('COMMIT'),
    image: need('IMAGE'),
    digest: need('DIGEST'),
    android: {
      ...android,
      apk,
      sha256: createHash('sha256')
        .update(readFileSync(`dist-apk/${apk}`))
        .digest('hex'),
    },
  };
  if (apk !== `carrel-${facts.version}.apk`)
    throw new Error(`${apk} isn't version ${facts.version}`);
  const previous = git('describe', '--tags', '--abbrev=0', '--match', 'v*', `${facts.commit}^`);
  const res = await fetch(
    `https://github.com/${need('GH_REPO')}/releases/download/${previous}/release.json`,
  );
  if (!res.ok && res.status !== 404) throw new Error(`release.json of ${previous}: ${res.status}`);
  const runtime = res.ok
    ? ((await res.json()) as ReleaseFacts).android.runtimeVersion
    : APP_BEFORE[previous];
  writeFileSync('release.json', `${JSON.stringify(facts, null, 2)}\n`);
  writeFileSync(
    'notes.md',
    readableNotes(
      readFileSync(notesFile, 'utf8'),
      facts,
      changesBetween(previous, facts.commit),
      runtime,
    ),
  );
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) await main(process.argv[2]!);
