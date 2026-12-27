/**
 * Which of Dependabot's pull requests may merge themselves: a decision made from facts alone, without
 * the network, so that the tests can try every refusal. merge.ts collects the facts and acts on it.
 *
 * Anything this doesn't recognise waits for somebody.
 *
 * These files run as they are with the Node of GitHub's runner, before anything is installed: no
 * packages, and only TypeScript that Node can strip.
 */

/** Dependabot's account. The number is what counts: a name can be imitated. */
export const DEPENDABOT_ID = 49699333;

/** The jobs in ci.yml that must have run and passed. */
export const REQUIRED_JOBS = ['check', 'test', 'image', 'android', 'fingerprint'];

/** Packages that always wait, by name (`*` stands for anything), and why. */
export const WAITING: { why: string; names: string[] }[] = [
  {
    why: 'goes with the Expo SDK, and may need a new Android app',
    names: [
      'expo',
      'expo-*',
      '@expo/*',
      'react',
      'react-dom',
      '@types/react',
      '@types/react-dom',
      'react-native',
      'react-native-*',
      '@react-native/*',
      'nativewind',
    ],
  },
  {
    why: 'can change the database',
    names: ['pg-boss', 'drizzle-orm', 'drizzle-kit', 'postgres'],
  },
  { why: 'sends the sign-in emails', names: ['nodemailer'] },
  { why: 'is a 0.x version, where a minor update may break things', names: ['fflate'] },
  {
    why: 'is part of Ask Carrel (apps/agent or its chat), which somebody has to try with a real agent',
    names: ['managed-deepagents', 'deepagents', 'langchain', '@langchain/*', 'langsmith'],
  },
  {
    why: 'is part of Vite+, whose versions go together (also `vp` in mise.toml)',
    names: ['vite', 'vitest', 'vite-plus', '@voidzero-dev/*'],
  },
];

export interface Commit {
  sha: string;
  authorId: number | null;
  committerLogin: string | null;
  verified: boolean;
  message: string;
}

export interface ChangedFile {
  path: string;
  status: string;
  /** The diff, as GitHub gives it; missing for big files. */
  patch?: string;
}

export interface PullRequest {
  authorId: number | null;
  /** Whether its branch is in this repository, not in a fork. */
  sameRepo: boolean;
  branch: string;
  base: string;
  draft: boolean;
  headSha: string;
  commits: Commit[];
  files: ChangedFile[];
}

export interface CiRun {
  headSha: string;
  event: string;
  sameRepo: boolean;
  branch: string;
  status: string;
  conclusion: string | null;
  jobs: { name: string; status: string; conclusion: string | null }[];
}

export interface Update {
  name: string;
  /** The version it goes to, if Dependabot says. */
  version: string;
  level: 'major' | 'minor' | 'patch' | 'unknown';
  /** Whether it is only a tool for working on Carrel, and not part of what people run. */
  tool: boolean;
}

const matches = (pattern: string, name: string) =>
  pattern.endsWith('*') ? name.startsWith(pattern.slice(0, -1)) : name === pattern;

export const waitingReason = (name: string) =>
  WAITING.find((w) => w.names.some((p) => matches(p, name)))?.why;

const LEVELS = ['patch', 'minor', 'major', 'unknown'] as const;
const higher = (a: Update['level'], b: Update['level']) =>
  LEVELS[Math.max(LEVELS.indexOf(a), LEVELS.indexOf(b))]!;

/** How big a step from one version to another is; going back, or anything but plain numbers, is unknown. */
export function levelOf(from: string, to: string): Update['level'] {
  const parse = (v: string) => /^v?(\d+)\.(\d+)\.(\d+)$/.exec(v)?.slice(1).map(Number);
  const a = parse(from);
  const b = parse(to);
  if (!a || !b) return 'unknown';
  const at = a.findIndex((n, i) => n !== b[i]);
  if (at < 0 || b[at]! < a[at]!) return 'unknown';
  return (['major', 'minor', 'patch'] as const)[at]!;
}

/**
 * The updates Dependabot lists in its commit message. Null when the list isn't there or has something
 * this doesn't know.
 */
export function readUpdates(message: string): Update[] | null {
  const block = /^---\nupdated-dependencies:\n([\s\S]*?)\n\.\.\.$/m.exec(message)?.[1];
  if (!block) return null;
  const entries: Record<string, string>[] = [];
  for (const line of block.split('\n')) {
    const m = /^(- |  )([a-z-]+): (.+)$/.exec(line);
    if (!m) return null;
    if (m[1] === '- ') entries.push({});
    const entry = entries.at(-1);
    if (!entry) return null;
    entry[m[2]!] = m[3]!.trim().replace(/^(["'])(.*)\1$/, '$2');
  }
  // "Bumps [x](link) from 1.0.0 to 1.0.1." for one update, "Updates `x` from 1.0.0 to 1.0.1" for several.
  const steps = new Map<string, Update['level']>();
  const step = /^(?:Bumps|Updates) (?:\[([^\]]+)\]\([^)]*\)|`([^`]+)`) from (\S+) to (\S+?)\.?$/gm;
  for (const [, linked, quoted, from, to] of message
    .slice(0, message.indexOf('\n---\n'))
    .matchAll(step)) {
    const name = (linked ?? quoted)!;
    const level = levelOf(from!, to!);
    steps.set(name, steps.has(name) ? higher(steps.get(name)!, level) : level);
  }
  const updates: Update[] = [];
  for (const entry of entries) {
    const name = entry['dependency-name'];
    if (!name) return null;
    const said = /^version-update:semver-(major|minor|patch)$/.exec(
      entry['update-type'] ?? '',
    )?.[1] as 'major' | 'minor' | 'patch' | undefined;
    if (entry['update-type'] && !said) return null;
    const seen = steps.get(name);
    // The bigger of the two when both are there: `update-type` alone is enough, and so are the versions.
    const level = said
      ? seen && seen !== 'unknown'
        ? higher(said, seen)
        : said
      : (seen ?? 'unknown');
    updates.push({
      name,
      version: entry['dependency-version'] ?? '',
      level,
      tool: entry['dependency-type'] === 'direct:development',
    });
  }
  return updates.length ? updates : null;
}

type Kind = 'npm' | 'actions' | 'docker';

/** What each kind of update may touch. Workflow files are left out: a workflow's token can't change them. */
const FILES: Record<Kind, RegExp> = {
  npm: /^(?:(?:apps|packages)\/[a-z0-9-]+\/)?package\.json$|^pnpm-(?:lock|workspace)\.yaml$/,
  actions: /^\.github\/actions\/[a-z0-9-]+\/action\.yml$/,
  docker: /^Dockerfile$/,
};

const BRANCHES: [RegExp, Kind][] = [
  [/^dependabot\/npm_and_yarn\//, 'npm'],
  [/^dependabot\/github_actions\//, 'actions'],
  [/^dependabot\/docker\//, 'docker'],
];

const changedLines = (patch: string) => {
  const lines = patch.split('\n');
  const pick = (sign: string) =>
    lines.filter((l) => l.startsWith(sign)).map((l) => l.slice(1).trim());
  return { removed: pick('-'), added: pick('+') };
};

/** The image's Node may only move within its major version, pinned to an exact image. */
function dockerReasons(files: ChangedFile[]): string[] {
  const node = /^ARG NODE_IMAGE=node:(\d+)\.\d+\.\d+-bookworm-slim@sha256:[0-9a-f]{64}$/;
  const { removed, added } = changedLines(files[0]?.patch ?? '');
  const from = removed.length === 1 ? node.exec(removed[0]!)?.[1] : undefined;
  const to = added.length === 1 ? node.exec(added[0]!)?.[1] : undefined;
  if (!from || !to) return ['the Dockerfile changes in another way than its Node version'];
  return from === to ? [] : [`Node ${from} → ${to} is a major update`];
}

/** Other people's actions stay pinned to a commit, and nothing but those lines changes. */
function actionReasons(files: ChangedFile[]): string[] {
  const uses = /^(?:- )?uses: ([\w.-]+\/[\w./-]+)@[0-9a-f]{40} # v\d+(?:\.\d+)*$/;
  for (const file of files) {
    const { removed, added } = changedLines(file.patch ?? '');
    const names = (lines: string[]) => lines.map((l) => uses.exec(l)?.[1]);
    const [before, after] = [names(removed), names(added)];
    if (!after.length || after.includes(undefined) || before.join() !== after.join())
      return [`${file.path} changes in another way than the versions of its actions`];
  }
  return [];
}

/**
 * Whether a pull request is Dependabot's own work, untouched: null, or what is wrong. Anything else is
 * none of our business, so it is left alone without a word.
 */
export function notDependabots(pr: PullRequest): string | null {
  if (pr.authorId !== DEPENDABOT_ID) return "not Dependabot's pull request";
  if (!pr.sameRepo) return 'from a fork';
  if (pr.base !== 'main') return 'not for main';
  if (!BRANCHES.some(([branch]) => branch.test(pr.branch)))
    return "not one of Dependabot's branches";
  return null;
}

/** Why these updates wait for somebody, whatever CI says. */
function updateReasons(kind: Kind, updates: Update[]): string[] {
  const reasons: string[] = [];
  for (const { name, version, level } of updates) {
    const why = kind === 'npm' ? waitingReason(name) : undefined;
    if (why) reasons.push(`\`${name}\` ${why}`);
    else if (level === 'major') reasons.push(`\`${name}\` is a major update`);
    else if (level === 'unknown') reasons.push(`\`${name}\`: the size of the update isn't clear`);
    else if (level === 'minor' && /^v?0\./.test(version))
      reasons.push(`\`${name}\` is a 0.x version, where a minor update may break things`);
  }
  return reasons;
}

/**
 * Whether an update of npm packages waits for somebody, going by its commit message alone. ci.yml asks this, to
 * fail an update that changes the Android app's fingerprint only when it could merge itself otherwise.
 */
export function waitsAnyway(message: string): boolean {
  const updates = readUpdates(message);
  return !!updates && updateReasons('npm', updates).length > 0;
}

/** Why a pull request of Dependabot's has to wait for somebody; empty when it may merge itself. */
export function reasonsToWait(pr: PullRequest): string[] {
  const foreign = notDependabots(pr);
  if (foreign) return [foreign];
  if (pr.draft) return ['it is a draft'];
  // One commit, written by Dependabot and signed by GitHub for it: nobody has added to or replaced it.
  const [commit, ...more] = pr.commits;
  if (
    !commit ||
    more.length ||
    commit.sha !== pr.headSha ||
    commit.authorId !== DEPENDABOT_ID ||
    commit.committerLogin !== 'web-flow' ||
    !commit.verified
  )
    return ["it isn't exactly one commit that Dependabot made and GitHub signed"];

  const kind = BRANCHES.find(([branch]) => branch.test(pr.branch))![1];
  if (!pr.files.length) return ['it changes no files'];
  const strays = pr.files.filter((f) => f.status !== 'modified' || !FILES[kind].test(f.path));
  if (strays.some((f) => f.path.startsWith('.github/workflows/')))
    return ["it changes workflow files, which a workflow can't merge and CI only partly tries"];
  if (strays.length) return [`it changes ${strays.map((f) => f.path).join(', ')}`];

  if (kind === 'docker') return dockerReasons(pr.files);
  const updates = readUpdates(commit.message);
  if (!updates) return ["its list of updates can't be read"];
  const reasons = kind === 'actions' ? actionReasons(pr.files) : [];
  return [...new Set([...reasons, ...updateReasons(kind, updates)])];
}

/**
 * The title of the commit on main. What becomes part of Carrel gets a plain line in the release notes, and so
 * a release; for tools and actions Dependabot's own title stays, which makes neither.
 */
export function commitTitle(pr: PullRequest, number: number): string | undefined {
  const kind = BRANCHES.find(([branch]) => branch.test(pr.branch))?.[1];
  if (kind === 'docker')
    return `deps: The server image has the newest Node of its version (#${number})`;
  if (kind !== 'npm') return undefined;
  const names = [
    ...new Set(
      (readUpdates(pr.commits[0]?.message ?? '') ?? []).filter((u) => !u.tool).map((u) => u.name),
    ),
  ];
  if (!names.length) return undefined;
  const what =
    names.length > 3 ? `${names.length} libraries that Carrel is built from` : names.join(', ');
  return `deps: Updated ${what} (#${number})`;
}

/** What CI says about exactly this commit, from its newest run. */
export function ciState(
  pr: PullRequest,
  run: CiRun | null,
): 'passed' | 'failed' | 'running' | 'none' {
  if (
    !run ||
    run.headSha !== pr.headSha ||
    run.event !== 'pull_request' ||
    !run.sameRepo ||
    run.branch !== pr.branch
  )
    return 'none';
  if (run.status !== 'completed') return 'running';
  const passed = (name: string) => {
    const jobs = run.jobs.filter((j) => j.name === name);
    return (
      jobs.length === 1 && jobs[0]!.status === 'completed' && jobs[0]!.conclusion === 'success'
    );
  };
  return run.conclusion === 'success' && REQUIRED_JOBS.every(passed) ? 'passed' : 'failed';
}
