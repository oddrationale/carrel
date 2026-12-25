/**
 * What differs between two versions, for the release notes and for going live: read from git alone.
 * No packages here: release.yml runs this as it is with Node.
 */
import { execFileSync } from 'node:child_process';

export type Git = (...args: string[]) => string;

export const git: Git = (...args) =>
  execFileSync('git', args, {
    encoding: 'utf8',
    maxBuffer: 2 ** 28,
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();

export interface Changes {
  /** New migrations, by number: 0018 */
  migrations: string[];
  /** The Android app's own code, or packages it is built from (the reader page is in one) */
  app: boolean;
  /** Names of settings that .env.example has now and didn't have before */
  settings: string[];
}

/** Where the app's code is: its own folder and, as their package.json say, those of Carrel's packages in it. */
const foldersOf = (ref: string, run: Git, dir = 'apps/mobile'): string[] => [
  dir,
  ...[
    ...run('show', `${ref}:${dir}/package.json`).matchAll(/"@carrel\/([^"]+)": "workspace:/g),
  ].flatMap((m) => foldersOf(ref, run, `packages/${m[1]}`)),
];

const lines = (text: string) => text.split('\n').filter(Boolean);
const settingsIn = (text: string) =>
  new Set([...text.matchAll(/^#? ?([A-Z][A-Z0-9_]+)=/gm)].map((m) => m[1]!));

export function changesBetween(from: string, to: string, run: Git = git): Changes {
  const files = lines(run('diff', '--name-only', from, to));
  const migrations = files
    .map((f) => /^apps\/server\/drizzle\/(\d{4})_[^/]+\.sql$/.exec(f)?.[1])
    .filter((n) => n !== undefined);
  const folders = foldersOf(to, run);
  const inApp = files.filter(
    (f) => f === 'pnpm-lock.yaml' || folders.some((dir) => f.startsWith(`${dir}/`)),
  );
  // Every release changes the version in here; by itself that is no reason for an update.
  const manifest = 'apps/mobile/package.json';
  const onlyVersion = () =>
    lines(run('diff', '--unified=0', from, to, '--', manifest))
      .filter((l) => /^[+-](?![+-])/.test(l))
      .every((l) => /^[+-]\s*"version": "[^"]*",?$/.test(l));
  const app = inApp.some((f) => f !== manifest) || (inApp.length > 0 && !onlyVersion());
  const before = settingsIn(run('show', `${from}:.env.example`));
  const settings = [...settingsIn(run('show', `${to}:.env.example`))].filter((s) => !before.has(s));
  return { migrations, app, settings };
}

/** The version a server built from this commit says it is. */
export function versionAt(ref: string, run: Git = git): string {
  const version = /^ARG CARREL_VERSION=(\S+)$/m.exec(run('show', `${ref}:Dockerfile`))?.[1];
  if (!version) throw new Error(`The Dockerfile at ${ref} names no version.`);
  return version;
}
