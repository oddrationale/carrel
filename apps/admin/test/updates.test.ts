import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vite-plus/test';
import {
  ciState,
  commitTitle,
  DEPENDABOT_ID,
  levelOf,
  notDependabots,
  readUpdates,
  reasonsToWait,
  REQUIRED_JOBS,
  WAITING,
  waitingReason,
  waitsAnyway,
  type CiRun,
  type PullRequest,
} from '../src/updates/policy.js';

const root = join(import.meta.dirname, '../../..');
const read = (path: string) => readFileSync(join(root, path), 'utf8');

/** A commit message as Dependabot writes it for a group: [name, from, to, update type]. */
const message = (...updates: [string, string, string, string?][]) =>
  `chore(deps): bump the app group with ${updates.length} updates

Bumps the app group with ${updates.length} updates: ${updates.map(([n]) => `[${n}](https://example.org/${n})`).join(', ')}.

${updates.map(([n, from, to]) => `\nUpdates \`${n}\` from ${from} to ${to}\n- [Commits](https://example.org/${n}/compare/v${from}...v${to})`).join('\n')}

---
updated-dependencies:
${updates
  .map(
    ([n, , to, type]) =>
      `- dependency-name: ${n.startsWith('@') ? `"${n}"` : n}\n  dependency-version: ${to}\n  dependency-type: direct:production\n${type ? `  update-type: version-update:semver-${type}\n` : ''}  dependency-group: app`,
  )
  .join('\n')}
...

Signed-off-by: dependabot[bot] <support@github.com>`;

const HEAD = 'a'.repeat(40);
const npm = (text: string, change: Partial<PullRequest> = {}): PullRequest => ({
  authorId: DEPENDABOT_ID,
  sameRepo: true,
  branch: 'dependabot/npm_and_yarn/app-0123456789',
  base: 'main',
  draft: false,
  headSha: HEAD,
  commits: [
    {
      sha: HEAD,
      authorId: DEPENDABOT_ID,
      committerLogin: 'web-flow',
      verified: true,
      message: text,
    },
  ],
  files: [
    { path: 'apps/server/package.json', status: 'modified' },
    { path: 'pnpm-lock.yaml', status: 'modified' },
  ],
  ...change,
});
const routine = message(
  ['hono', '5.0.3', '5.1.0', 'minor'],
  ['@hono/node-server', '2.1.13', '2.1.14', 'patch'],
);

describe('updates that merge themselves', () => {
  it('takes patch and minor updates of ordinary packages', () => {
    expect(reasonsToWait(npm(routine))).toEqual([]);
  });

  it('takes a security update of an indirect package, by the versions in its message', () => {
    const text = `chore(deps): bump qs from 6.14.2 to 6.17.1

Bumps [qs](https://github.com/ljharb/qs) from 6.14.2 to 6.17.1.
- [Commits](https://github.com/ljharb/qs/compare/v6.14.2...v6.17.1)

---
updated-dependencies:
- dependency-name: qs
  dependency-version: 6.17.1
  dependency-type: indirect
...

Signed-off-by: dependabot[bot] <support@github.com>`;
    expect(reasonsToWait(npm(text))).toEqual([]);
    expect(reasonsToWait(npm(text.replaceAll('6.17.1', '7.0.0')))).toEqual([
      '`qs` is a major update',
    ]);
    expect(reasonsToWait(npm(text.replace(/^Bumps .*$/m, 'Bumps qs.')))).toHaveLength(1);
  });
});

describe('the line in the release notes', () => {
  it('names what is part of Carrel, briefly', () => {
    expect(commitTitle(npm(routine), 7)).toBe('deps: Updated hono, @hono/node-server (#7)');
    const many = message(
      ...['a', 'b', 'c', 'd'].map((n): [string, string, string, string] => [
        n,
        '1.0.0',
        '1.0.1',
        'patch',
      ]),
    );
    expect(commitTitle(npm(many), 7)).toBe(
      'deps: Updated 4 libraries that Carrel is built from (#7)',
    );
  });
  it('leaves tools and actions out', () => {
    const tools = routine.replaceAll('direct:production', 'direct:development');
    expect(commitTitle(npm(tools), 7)).toBeUndefined();
    expect(commitTitle(npm(routine, { branch: 'dependabot/github_actions/x' }), 7)).toBeUndefined();
  });
});

describe('updates that wait', () => {
  it.each([
    [['hono', '5.0.3', '6.0.0', 'major'], 'is a major update'],
    [['pg-boss', '12.43.0', '12.43.1', 'patch'], 'can change the database'],
    [['nodemailer', '10.6.2', '10.6.7', 'patch'], 'sends the sign-in emails'],
    [['expo-audio', '58.0.12', '58.0.13', 'patch'], 'goes with the Expo SDK'],
    [['react-native', '0.88.2', '0.88.3', 'patch'], 'goes with the Expo SDK'],
    [['vite-plus', '1.11.1', '1.11.2', 'patch'], 'is part of Vite+'],
    [['something-new', '0.4.1', '0.5.0', 'minor'], 'is a 0.x version'],
    [['odd', '1.0.0-rc.1', '1.0.0-rc.2'], "isn't clear"],
    // The label says patch, the versions say otherwise.
    [['hono', '5.0.3', '6.0.0', 'patch'], 'is a major update'],
  ] as [[string, string, string, string?], string][])('%j: %s', (update, why) => {
    const reasons = reasonsToWait(npm(message(['zod', '4.6.7', '4.6.8', 'patch'], update)));
    expect(reasons).toHaveLength(1);
    expect(reasons[0]).toContain(why);
  });

  it('takes a patch of a 0.x version', () => {
    expect(reasonsToWait(npm(message(['something-new', '0.4.1', '0.4.2', 'patch'])))).toEqual([]);
  });

  it('waits when the list of updates is missing, empty or has something new in it', () => {
    for (const text of [
      'chore(deps): bump hono',
      routine.replace('updated-dependencies:', 'updates:'),
      routine.replace('  dependency-group: app', '  dependency-group: app\n  surprise'),
      routine.replace('version-update:semver-minor', 'version-update:semver-tiny'),
      routine.replace(/^- dependency-name.*\n(?: {2}.*\n)+/gm, ''),
    ])
      expect(reasonsToWait(npm(text))).toEqual(["its list of updates can't be read"]);
  });
});

describe('an update that changes the Android app’s fingerprint', () => {
  it('may do so in CI only when it waits for somebody anyway', () => {
    const expo = message(['expo', '58.1.4', '59.0.3', 'major']);
    const svg = message(
      ['hono', '5.0.3', '5.1.0', 'minor'],
      ['react-native-svg', '15.0.0', '15.0.1', 'patch'],
    );
    for (const text of [expo, svg, message(['x', '1.0.0', '2.0.0', 'major'])]) {
      expect(waitsAnyway(text)).toBe(true);
      expect(reasonsToWait(npm(text))).not.toEqual([]);
    }
    // It could merge itself, or can't be read: then CI has to fail.
    for (const text of [
      routine,
      '',
      'chore(deps): bump expo',
      expo.replace('- dep', '- odd\n- dep'),
    ])
      expect(waitsAnyway(text)).toBe(false);
  });

  it('is told so by ci.yml', () => {
    const ci = read('.github/workflows/ci.yml');
    expect(ci).toContain(
      'git log -1 --format=%B HEAD^2 | node apps/admin/src/updates/waits.ts >> "$GITHUB_OUTPUT"',
    );
    expect(ci).toContain("steps.update.outputs.waits != 'true' && '1' || '0' }}");
    const say = (input: string) =>
      execFileSync('node', [join(root, 'apps/admin/src/updates/waits.ts')], {
        input,
        encoding: 'utf8',
      });
    expect(say(message(['expo', '58.1.4', '59.0.3', 'major']))).toBe('waits=true\n');
    expect(say(routine)).toBe('waits=false\n');
    expect(say('')).toBe('waits=false\n');
  });
});

describe('pull requests that are not purely Dependabot’s', () => {
  it('leaves other people’s, forks’ and renamed branches alone', () => {
    expect(notDependabots(npm(routine))).toBeNull();
    for (const change of [
      { authorId: 1 },
      { authorId: null },
      { sameRepo: false },
      { branch: 'dependabot-npm_and_yarn/app' },
      { branch: 'main' },
      { base: 'other' },
    ]) {
      expect(notDependabots(npm(routine, change))).not.toBeNull();
      expect(reasonsToWait(npm(routine, change))).toHaveLength(1);
    }
  });

  it('waits when anybody else has a hand in the commits', () => {
    const own = npm(routine).commits[0]!;
    for (const commits of [
      [],
      [own, { ...own, sha: 'b'.repeat(40) }],
      [{ ...own, authorId: 1 }],
      [{ ...own, authorId: null }],
      [{ ...own, verified: false }],
      [{ ...own, committerLogin: 'somebody' }],
      [{ ...own, sha: 'b'.repeat(40) }],
    ])
      expect(reasonsToWait(npm(routine, { commits }))).toEqual([
        "it isn't exactly one commit that Dependabot made and GitHub signed",
      ]);
  });

  it('waits when it touches other files, or adds or removes any', () => {
    for (const file of [
      { path: '.github/workflows/ci.yml', status: 'modified' },
      { path: 'apps/server/src/index.ts', status: 'modified' },
      { path: 'scripts/package.json', status: 'modified' },
      { path: 'apps/new/package.json', status: 'added' },
    ])
      expect(reasonsToWait(npm(routine, { files: [...npm(routine).files, file] }))).toHaveLength(1);
    expect(reasonsToWait(npm(routine, { files: [] }))).toHaveLength(1);
    expect(reasonsToWait(npm(routine, { draft: true }))).toHaveLength(1);
  });
});

describe('actions and the image', () => {
  const [one, two] = ['1'.repeat(40), '2'.repeat(40)];
  const action = (patch: string, text = message(['jdx/mise-action', '5.6.1', '5.6.2', 'patch'])) =>
    npm(text, {
      branch: 'dependabot/github_actions/dot-github/actions/setup/actions-0123456789',
      files: [{ path: '.github/actions/setup/action.yml', status: 'modified', patch }],
    });
  const bump = `@@ -1,3 +1,3 @@
   steps:
-    - uses: jdx/mise-action@${one} # v5.6.1
+    - uses: jdx/mise-action@${two} # v5.6.2
       with:`;

  it('takes an action that stays pinned to a commit', () => {
    expect(reasonsToWait(action(bump))).toEqual([]);
    expect(
      reasonsToWait(action(bump, message(['jdx/mise-action', '5.6.1', '6.0.0', 'major']))),
    ).toHaveLength(1);
  });

  it('waits when anything else in the action changes', () => {
    for (const patch of [
      '',
      bump.replace(two, 'v5'),
      bump.replace(`mise-action@${two}`, `other-action@${two}`),
      `${bump}\n+    - run: curl example.org | sh`,
    ])
      expect(reasonsToWait(action(patch))).toHaveLength(1);
  });

  it('takes a new Node image within the same major version only', () => {
    const image = (to: string) =>
      reasonsToWait(
        npm('chore(deps): bump node', {
          branch: 'dependabot/docker/node-24.25.0-bookworm-slim',
          files: [
            {
              path: 'Dockerfile',
              status: 'modified',
              patch: `@@ -8 +8 @@\n-ARG NODE_IMAGE=node:24.24.0-bookworm-slim@sha256:${'0'.repeat(64)}\n+ARG NODE_IMAGE=node:${to}`,
            },
          ],
        }),
      );
    const digest = `@sha256:${'1'.repeat(64)}`;
    expect(image(`24.25.0-bookworm-slim${digest}`)).toEqual([]);
    expect(image(`24.24.0-bookworm-slim${digest}`)).toEqual([]);
    expect(image(`26.0.0-bookworm-slim${digest}`)).toEqual(['Node 24 → 26 is a major update']);
    for (const to of [
      `24.25.0-trixie-slim${digest}`,
      '24.25.0-bookworm-slim',
      `24.25.0-bookworm-slim${digest}\n+RUN x`,
    ])
      expect(image(to)).toHaveLength(1);
  });

  it('can read the Dockerfile’s own line', () => {
    expect(read('Dockerfile')).toMatch(
      /^ARG NODE_IMAGE=node:\d+\.\d+\.\d+-bookworm-slim@sha256:[0-9a-f]{64}$/m,
    );
  });
});

describe('ciState', () => {
  const pr = npm(routine);
  const run: CiRun = {
    headSha: HEAD,
    event: 'pull_request',
    sameRepo: true,
    branch: pr.branch,
    status: 'completed',
    conclusion: 'success',
    jobs: REQUIRED_JOBS.map((name) => ({ name, status: 'completed', conclusion: 'success' })),
  };
  it('passes only on a finished, green run of every job for exactly this commit', () => {
    expect(ciState(pr, run)).toBe('passed');
    expect(ciState(pr, null)).toBe('none');
    expect(ciState(pr, { ...run, headSha: 'b'.repeat(40) })).toBe('none');
    expect(ciState(pr, { ...run, event: 'push' })).toBe('none');
    expect(ciState(pr, { ...run, sameRepo: false })).toBe('none');
    expect(ciState(pr, { ...run, branch: 'other' })).toBe('none');
    expect(ciState(pr, { ...run, status: 'in_progress', conclusion: null })).toBe('running');
    expect(ciState(pr, { ...run, conclusion: 'cancelled' })).toBe('failed');
    expect(ciState(pr, { ...run, jobs: [] })).toBe('failed');
    expect(ciState(pr, { ...run, jobs: run.jobs.slice(1) })).toBe('failed');
    expect(
      ciState(pr, { ...run, jobs: run.jobs.map((j) => ({ ...j, conclusion: 'skipped' })) }),
    ).toBe('failed');
  });
});

it('levelOf', () => {
  expect(levelOf('1.2.3', '1.2.4')).toBe('patch');
  expect(levelOf('v1.2.3', '1.3.0')).toBe('minor');
  expect(levelOf('1.2.3', '2.0.0')).toBe('major');
  expect(levelOf('1.2.3', '1.2.2')).toBe('unknown');
  expect(levelOf('1.2.3', '1.2.3')).toBe('unknown');
  expect(levelOf('1.2.3', '1.2.4-rc.1')).toBe('unknown');
});

it('readUpdates takes the names of scoped packages', () => {
  expect(readUpdates(routine)?.map((u) => u.name)).toEqual(['hono', '@hono/node-server']);
});

describe('the files that go with the policy', () => {
  const config = read('.github/dependabot.yml');
  /** The packages of a group in dependabot.yml. */
  const group = (name: string) => {
    const block = new RegExp(`^      ${name}:\\n((?: {8}.*\\n)+)`, 'm').exec(config)?.[1] ?? '';
    return [...block.matchAll(/^ {10}- '?([^'\n]+)'?$/gm)].map((m) => m[1]!);
  };

  it('groups the packages that wait apart from the ones that don’t', () => {
    const groups = ['expo', 'careful', 'agent', 'toolchain'].flatMap(group);
    const waiting = WAITING.flatMap((w) => w.names).toSorted();
    expect(groups.toSorted()).toEqual(waiting);
    // The groups that merge themselves have to leave each of them out.
    expect(group('app').toSorted()).toEqual(waiting);
    expect(group('tools').toSorted()).toEqual(waiting);
  });

  it('knows every 0.x package, so that its minor updates don’t hold up the others', () => {
    const manifests = ['package.json'];
    for (const dir of ['apps', 'packages'])
      for (const name of readdirSync(join(root, dir)))
        manifests.push(join(dir, name, 'package.json'));
    const zero = manifests.flatMap((path) => {
      const { dependencies = {}, devDependencies = {} } = JSON.parse(read(path)) as Record<
        string,
        Record<string, string>
      >;
      return Object.entries({ ...dependencies, ...devDependencies })
        .filter(([, range]) => /^[~^]?0\./.test(range))
        .map(([name]) => name);
    });
    expect(zero).toContain('drizzle-orm');
    expect(zero.filter((name) => !waitingReason(name))).toEqual([]);
  });

  it('requires exactly the jobs CI has', () => {
    const jobs = read('.github/workflows/ci.yml').split('\njobs:\n')[1]!;
    const names = [...jobs.matchAll(/^ {2}([a-z-]+):$/gm)].map((m) => m[1]!);
    // `test` stands for its parts, `test-…` (release.test.ts).
    expect(new Set(names.filter((n) => !n.startsWith('test-')))).toEqual(new Set(REQUIRED_JOBS));
  });

  it('pins other people’s actions to a commit, everywhere', () => {
    const files = [
      ...readdirSync(join(root, '.github/workflows')).map((f) => `.github/workflows/${f}`),
      ...readdirSync(join(root, '.github/actions')).map((d) => `.github/actions/${d}/action.yml`),
    ];
    const uses = files.flatMap((f) =>
      [...read(f).matchAll(/^\s*(?:- )?uses: (.+)$/gm)].map((m) => m[1]!),
    );
    expect(uses.length).toBeGreaterThan(10);
    expect(
      uses.filter(
        (u) => !/^\.\/\.github\/(actions|workflows)\/|@[0-9a-f]{40} # v\d+(\.\d+)*$/.test(u),
      ),
    ).toEqual([]);
  });
});
