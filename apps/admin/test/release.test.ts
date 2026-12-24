import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vite-plus/test';
import { changesBetween, versionAt, type Git } from '../src/release/changes.js';
import { judge, type Comparison } from '../src/release/compare.js';
import { cut, RELEASE_BRANCH, type CutDeps } from '../src/release/cut.js';
import { GitHubError, type GitHub } from '../src/release/github.js';
import {
  codexState,
  REQUIRED,
  versionOnly,
  readiness,
  readPull,
  SENSITIVE,
  sensitiveIn,
  type PullFacts,
} from '../src/release/pr.js';
import { readableNotes, type ReleaseFacts } from '../src/release/publish.js';
import { titleProblem } from '../src/release/title.js';

const root = join(import.meta.dirname, '../../..');
const read = (path: string) => readFileSync(join(root, path), 'utf8');

describe('titles', () => {
  it.each([
    'feat: Shelves can be sorted by hand',
    'fix(android): The player keeps its place after a call',
    'feat!: Apps from before 0.3 have to be updated',
    'deps: Updated hono and zod (#12)',
    'chore(deps): bump the tools group across 1 directory with 12 updates and a long, long, long, long title.',
    'chore(main): release 0.4.0',
  ])('takes %s', (title) => expect(titleProblem(title)).toBeNull());
  it.each([
    'Shelves can be sorted by hand',
    'Feat: Shelves',
    'feature: Shelves',
    'feat:Shelves',
    'feat: Shelves.',
    `fix: ${'long '.repeat(20)}`,
  ])('refuses %s', (title) => expect(titleProblem(title)).not.toBeNull());
});

describe('what differs between two versions', () => {
  const fake =
    (files: string[], manifest = ''): Git =>
    (...args) =>
      args[0] === 'show'
        ? args[1]!.startsWith('new')
          ? '# LOG_LEVEL=info\nPUBLIC_URL=x\n#NEW_THING=1'
          : '# LOG_LEVEL=info\nPUBLIC_URL=x'
        : args.includes('--name-only')
          ? files.join('\n')
          : manifest;
  it('finds migrations, settings and changes to the app', () => {
    expect(
      changesBetween(
        'old',
        'new',
        fake(['apps/server/drizzle/0018_x.sql', 'apps/server/drizzle/undo/0018.sql', 'README.md']),
      ),
    ).toEqual({ migrations: ['0018'], app: false, settings: ['NEW_THING'] });
    expect(changesBetween('old', 'new', fake(['packages/client/src/index.ts'])).app).toBe(true);
    expect(changesBetween('old', 'new', fake(['packages/reader/src/x.ts'])).app).toBe(false);
  });
  it('doesn’t take the new version number for a change of the app', () => {
    const file = ['apps/mobile/package.json'];
    const version = '--- a/x\n+++ b/x\n@@ -3 +3 @@\n-  "version": "0.3.0",\n+  "version": "0.4.0",';
    expect(changesBetween('old', 'new', fake(file, version)).app).toBe(false);
    expect(changesBetween('old', 'new', fake(file, `${version}\n+  "expo": "1"`)).app).toBe(true);
  });
});

it('every place that names the version has the same one, and release-please knows it', () => {
  const version = (JSON.parse(read('.release-please-manifest.json')) as { '.': string })['.'];
  for (const app of ['', 'apps/mobile/', 'apps/server/', 'apps/web/', 'apps/admin/'])
    expect((JSON.parse(read(`${app}package.json`)) as { version: string }).version).toBe(version);
  expect(versionAt('HEAD', (_, ref) => read(ref!.split(':')[1]!))).toBe(version);
  expect(read('docker-compose.yml')).toMatch(
    new RegExp(`ghcr\\.io/oddrationale/carrel:${version}\\} # x-release-please-version`),
  );
  const config = read('release-please-config.json');
  for (const file of [
    'apps/mobile/package.json',
    'apps/server/package.json',
    'apps/web/package.json',
    'apps/admin/package.json',
    'Dockerfile',
    'docker-compose.yml',
  ])
    expect(config).toContain(`"path": "${file}"`);
});

describe('release notes', () => {
  const facts: ReleaseFacts = {
    version: '0.4.0',
    commit: 'c'.repeat(40),
    image: 'ghcr.io/oddrationale/carrel',
    digest: 'sha256:1',
    android: { runtimeVersion: 'same', versionCode: 400, apk: 'carrel-0.4.0.apk', sha256: '2' },
  };
  const body = `## [0.4.0](https://github.com/oddrationale/carrel/compare/v0.3.0...v0.4.0) (2026-12-24)


### New

* **android:** The player shows chapters ([#12](https://github.com/oddrationale/carrel/issues/12)) ([abcdef1](https://github.com/oddrationale/carrel/commit/abcdef1234))`;
  it('leave out what says nothing, and say how to update', () => {
    const notes = readableNotes(body, facts, { migrations: [], app: true, settings: [] }, 'same');
    expect(notes).toMatch(/^### New\n\n\* \*\*android:\*\* The player shows chapters \(\[#12\]/);
    expect(notes).not.toContain('/commit/');
    expect(notes).toContain('nothing changes, so you can go back');
    expect(notes).toContain('installed apps update by themselves');
    expect(notes).not.toContain('New settings');
  });
  it('say that the file is from an earlier release when nothing native changed', () => {
    const android = { ...facts.android, version: '0.3.1', apk: 'carrel-0.3.1.apk' };
    const none = { migrations: [], app: false, settings: [] };
    const notes = readableNotes(body, { ...facts, android }, none, 'same');
    expect(notes).toContain('installed apps update by themselves');
    expect(notes).toContain('It is the one from 0.3.1, and updates itself to this version too.');
    const own = { ...facts.android, version: '0.4.0' };
    expect(readableNotes(body, { ...facts, android: own }, none, 'same')).toMatch(
      /The file below is for a new phone\.\n$/,
    );
  });
  it('say so when the database, the settings or the app need something', () => {
    const notes = readableNotes(
      body,
      facts,
      { migrations: ['0018'], app: true, settings: ['NEW_THING'] },
      'other',
    );
    expect(notes).toContain('Make a backup first');
    expect(notes).toContain('`NEW_THING`');
    expect(notes).toContain('needs a new app');
  });
});

describe('comparing the backups', () => {
  const c = (...differences: Comparison['differences']): Comparison => ({
    migrations: { before: 17, after: 18 },
    tables: 27,
    rows: 1000,
    differences,
  });
  const row = (table: string, before: number, after: number | null, gone = 0, fresh = 0) => ({
    table,
    before,
    after,
    gone,
    fresh,
  });
  it('lets reading go on, and refuses losses', () => {
    expect(judge(c(row('jobs', 9, 3, 7, 1))).problems).toEqual([]);
    const changed = row('progress', 9, 9, 1, 1);
    expect(judge(c({ ...changed, missingKeys: 0 })).problems).toEqual([]);
    expect(judge(c({ ...changed, missingKeys: 1 })).problems).toHaveLength(1);
    expect(judge(c(row('cards', 9, 9, 1, 1))).problems).toHaveLength(1);
    expect(judge(c(row('progress', 9, 8, 1, 0))).problems).toHaveLength(1);
    expect(judge(c(row('books', 9, 10, 0, 1))).problems).toEqual([]);
    expect(judge(c(row('books', 9, 9, 1, 1))).problems).toHaveLength(1);
    expect(judge(c(row('jobs', 9, null, 9))).problems).toHaveLength(1);
  });
  it('takes what somebody has looked at', () => {
    expect(judge(c(row('books', 9, 9, 1, 1)), ['books'])).toMatchObject({ problems: [] });
  });
});

describe('whether a pull request may merge itself', () => {
  const HEAD = 'abcdef1234567890abcdef1234567890abcdef12';
  const CODEX = 'chatgpt-codex-connector';
  const state = (status: string) => ({
    author: CODEX,
    body: `<!-- codex-pull-request-review-summary -->\n<!-- codex-review-state:v1 {"code_review":{"commit_sha":"${HEAD}","has_any_findings":false,"status":"${status}"},"security_review":{"status":"completed"}} -->`,
  });
  const pr = (change: Partial<PullFacts> = {}): PullFacts => ({
    title: 'feat: Shelves can be sorted by hand',
    draft: false,
    headSha: HEAD,
    openSince: new Date('2026-12-23T10:00:00Z'),
    files: ['apps/web/src/shelves.tsx'],
    comments: [state('completed')],
    reviewers: [],
    threads: [],
    checks: REQUIRED.map((name) => ({ name, state: 'passed' })),
    ...change,
  });
  const soon = new Date('2026-12-23T10:20:00Z');
  const late = new Date('2026-12-23T12:00:00Z');

  it('may, once Codex has looked', () => {
    expect(readiness(pr(), soon, false)).toEqual({ missing: [], later: false });
    expect(codexState(pr({ headSha: 'b'.repeat(40) }))).toBe('waiting');
    expect(codexState(pr({ comments: [], reviewers: [CODEX] }))).toBe('done');
  });
  it('allows a reviewed fingerprint change, but still waits on other failures', () => {
    const pull = pr();
    pull.checks.push({ name: 'fingerprint', state: 'failed' });
    expect(readiness(pull, soon, false).missing).toEqual([]);
    pull.checks.push({ name: 'CodeQL', state: 'failed' });
    expect(readiness(pull, soon, false).missing).toHaveLength(1);
  });
  it('waits two hours for Codex, then goes on and says so', () => {
    for (const comments of [
      [],
      [state('failed')],
      [{ author: CODEX, body: 'You have reached your Codex usage limits for code reviews.' }],
    ]) {
      expect(readiness(pr({ comments }), soon, false).missing).toHaveLength(1);
      expect(readiness(pr({ comments }), late, false)).toEqual({ missing: [], later: true });
    }
  });
  it('wants a focused review of exactly this commit for what is sensitive', () => {
    const files = ['apps/server/src/services/access.ts'];
    const said = (body: string, author = 'oddrationale') =>
      readiness(pr({ files, comments: [state('completed'), { author, body }] }), late, false)
        .missing;
    expect(said('Focused review of abcdef1: incomplete')).toHaveLength(1);
    expect(said('Looks good')).toHaveLength(1);
    expect(said(`Focused review of ${HEAD}: nothing found.`)).toEqual([]);
    expect(said(`Focused review of ${'1'.repeat(40)}: stale.`)).toHaveLength(1);
    expect(said(`Focused review of ${HEAD}: nothing found.`, 'stranger')).toHaveLength(1);
  });
  it('wants every thread answered', () => {
    const thread = (resolved: boolean, ...authors: string[]) => ({ resolved, authors, url: 'u' });
    const missing = (t: PullFacts['threads'][number]) =>
      readiness(pr({ threads: [t] }), soon, false).missing.length;
    expect(missing(thread(false, CODEX, 'oddrationale'))).toBe(1);
    expect(missing(thread(true, CODEX, 'stranger'))).toBe(1);
    expect(missing(thread(true, CODEX))).toBe(1);
    expect(missing(thread(true, CODEX, 'oddrationale'))).toBe(0);
  });
  it('waits when it is a draft, badly named, failing, or main is red', () => {
    expect(readiness(pr({ draft: true }), soon, false).missing).toHaveLength(1);
    expect(readiness(pr({ title: 'Shelves' }), soon, false).missing).toHaveLength(1);
    expect(readiness(pr(), soon, true).missing).toHaveLength(1);
    expect(readiness(pr({ checks: [] }), soon, false).missing).toHaveLength(REQUIRED.length);
  });
  it('goes by the newest run of a check that ran again on the same commit', async () => {
    const run = (id: number, name: string, conclusion: string | null, app = 15368) => ({
      id,
      name,
      app: { id: app },
      started_at: null,
      status: conclusion ? 'completed' : 'in_progress',
      conclusion,
    });
    const missing = async (...titles: ReturnType<typeof run>[]) => {
      const check_runs = [
        ...REQUIRED.filter((n) => n !== 'title').map((n, i) => run(i + 1, n, 'success')),
        ...titles,
      ];
      const gh = {
        api: async (_: string, path: string) =>
          path.includes('/check-runs')
            ? { total_count: check_runs.length, check_runs }
            : [{ filename: 'apps/web/src/shelves.tsx' }],
        graphql: async () => ({
          repository: {
            pullRequest: {
              title: 'feat: Shelves can be sorted by hand',
              isDraft: false,
              createdAt: '2026-12-23T10:00:00Z',
              headRefOid: HEAD,
              state: 'OPEN',
              baseRefName: 'main',
              changedFiles: 1,
              comments: { nodes: [{ author: { login: CODEX }, body: state('completed').body }] },
              reviews: { nodes: [] },
              timelineItems: { nodes: [] },
              reviewThreads: { nodes: [], totalCount: 0 },
            },
          },
        }),
      } as unknown as GitHub;
      return readiness(await readPull(gh, 5), soon, false).missing;
    };
    const waits = ['Waiting for "title" to pass.'];
    expect(await missing(run(20, 'title', 'success'), run(10, 'title', 'success'))).toEqual([]);
    expect(await missing(run(10, 'title', 'failure'), run(20, 'title', 'success'))).toEqual([]);
    expect(await missing(run(20, 'title', 'failure'), run(10, 'title', 'success'))).toEqual(waits);
    expect(await missing(run(20, 'title', null), run(10, 'title', 'success'))).toEqual(waits);
    expect(await missing(run(10, 'title', 'failure'), run(20, 'title', 'success', 1))).toEqual(
      waits,
    );
  });
  it('only exempts release notes and version bumps', () => {
    const bump = (patch: string) => versionOnly({ filename: 'Dockerfile', patch }, '0.4.0');
    expect(bump('-ARG CARREL_VERSION=0.3.0\n+ARG CARREL_VERSION=0.4.0')).toBe(true);
    expect(bump('-ARG CARREL_VERSION=0.3.0\n+ARG CARREL_VERSION=0.4.0\n+RUN whoami')).toBe(false);
    expect(versionOnly({ filename: '.github/workflows/ci.yml' }, '0.4.0')).toBe(false);
  });
  it('names sensitive files that exist', () => {
    for (const path of SENSITIVE.flatMap((s) => s.paths))
      expect(existsSync(join(root, path)), path).toBe(true);
    expect(sensitiveIn(['apps/server/drizzle/0018_x.sql', '.github/workflows/ci.yml'])).toEqual([
      'the database',
      'building, merging and releasing',
    ]);
    expect(
      sensitiveIn([
        'apps/web/src/index.css',
        'apps/admin/src/admin.ts',
        'package.json',
        '.github/ISSUE_TEMPLATE/bug.yml',
      ]),
    ).toEqual([]);
    for (const name of ['invitations', 'leaving', 'people'])
      expect(sensitiveIn([`apps/server/src/services/${name}.ts`])).not.toEqual([]);
  });
});

describe('making a release', () => {
  const HEAD = 'a'.repeat(40);
  /** GitHub with a release pull request whose CI waits to be started. */
  function github(
    options: {
      red?: boolean;
      fail?: string;
      pull?: boolean;
      approve?: boolean;
      stranger?: boolean;
      noReview?: boolean;
      /** Codex reviews once it is asked */
      reviewsWhenAsked?: boolean;
      /** What was said on the pull request before */
      said?: { author: { login: string }; body: string }[];
      branch?: string;
      fork?: boolean;
      /** CI has passed already */
      tested?: boolean;
      /** The workflow that makes the pull request hasn't run for the newest commit */
      unprepared?: boolean;
      foreignRun?: boolean;
      moved?: boolean;
      skipped?: boolean;
    } = {},
  ) {
    const calls: string[] = [];
    let [started, merged, built, clock] = [!!options.tested, false, 0, 0];
    const comments = [...(options.said ?? [])];
    let reviewed = !options.noReview && !options.reviewsWhenAsked;
    const lines: string[] = [];
    const api = async (method: string, path: string, body?: unknown): Promise<unknown> => {
      if (method !== 'GET') calls.push(`${method} ${path}`);
      if (path.endsWith('/dispatches') || path === '/issues/5/labels') return undefined;
      if (path === '/issues/5/comments') {
        comments.push({ author: { login: 'oddrationale' }, ...(body as { body: string }) });
        reviewed ||= !!options.reviewsWhenAsked;
        return undefined;
      }
      if (path.startsWith('/issues?')) return options.red ? [{}] : [];
      if (path === '/commits/main') return { sha: merged ? 'm' : 'tip' };
      if (path.includes('release-please.yml/runs'))
        return {
          workflow_runs: [
            {
              id: 9,
              head_sha: 'm',
              status: 'completed',
              conclusion: options.fail === 'build' ? 'failure' : 'success',
              html_url: 'run-url',
            },
            ...(options.unprepared && !calls.some((c) => c.endsWith('/dispatches'))
              ? []
              : [{ id: 8, head_sha: 'tip', status: 'completed', conclusion: 'success' }]),
          ],
        };
      if (path.startsWith('/pulls?'))
        return options.pull === false || merged
          ? []
          : [
              {
                number: 5,
                title: 'chore(main): release 0.4.0',
                html_url: 'pr',
                user: { login: options.stranger ? 'somebody' : 'github-actions[bot]' },
                head: {
                  sha: HEAD,
                  ref: options.branch ?? RELEASE_BRANCH,
                  repo: { full_name: options.fork ? 'other/carrel' : 'oddrationale/carrel' },
                },
                labels: [{ name: 'autorelease: pending' }],
              },
            ];
      if (path.startsWith('/pulls/5/files')) return [{ filename: 'CHANGELOG.md' }];
      if (path.startsWith('/actions/runs?'))
        return {
          workflow_runs: started
            ? []
            : [
                {
                  id: 1,
                  name: 'CI',
                  event: 'pull_request',
                  head_branch: RELEASE_BRANCH,
                  head_sha: HEAD,
                  head_repository: {
                    full_name: options.foreignRun ? 'other/carrel' : 'oddrationale/carrel',
                  },
                  conclusion: 'action_required',
                },
              ],
        };
      if (path === '/actions/runs/1/approve') {
        if (options.approve === false) throw new GitHubError(403, 'no');
        started = true;
        return undefined;
      }
      if (method === 'PATCH') {
        started = true;
        return undefined;
      }
      if (path.includes('/check-runs'))
        return {
          check_runs: started
            ? REQUIRED.map((name, id) => ({
                id,
                name,
                app: { id: 15368 },
                started_at: new Date(0).toISOString(),
                status: 'completed',
                conclusion:
                  options.fail === name ? 'failure' : options.skipped ? 'skipped' : 'success',
                html_url: 'check-url',
              }))
            : [],
        };
      if (path === '/pulls/5/merge') {
        merged = true;
        return { sha: 'm' };
      }
      if (path.startsWith('/contents/'))
        return { content: Buffer.from('{".":"0.3.0"}').toString('base64') };
      if (path.startsWith('/releases/tags/')) {
        if (path.endsWith('v0.4.0') && (built++ < 2 || options.fail === 'build'))
          throw new GitHubError(404, 'draft');
        return { tag_name: 'v', html_url: 'release-url' };
      }
      throw new Error(`unexpected ${method} ${path}`);
    };
    const deps: CutDeps = {
      gh: {
        api: api as CutDeps['gh']['api'],
        graphql: async <T>() =>
          ({
            repository: {
              pullRequest: {
                title: 'chore(main): release 0.4.0',
                isDraft: false,
                createdAt: new Date(0).toISOString(),
                headRefOid: options.moved && started ? 'new' : HEAD,
                state: 'OPEN',
                baseRefName: 'main',
                changedFiles: 1,
                comments: { nodes: comments },
                timelineItems: { nodes: [] },
                reviewThreads: { nodes: [], totalCount: 0 },
                reviews: {
                  nodes: !reviewed
                    ? []
                    : [
                        {
                          author: { login: 'chatgpt-codex-connector' },
                          commit: { oid: options.moved && started ? 'new' : HEAD },
                          state: 'COMMENTED',
                        },
                      ],
                },
              },
            },
          }) as T,
      },
      say: (l) => lines.push(l),
      sleep: async (ms) => {
        clock += ms;
      },
      now: () => clock,
    };
    return { deps, calls, lines };
  }

  it('starts CI, merges the tested commit and waits until it is published', async () => {
    const { deps, calls, lines } = github();
    await cut(deps, false);
    expect(calls).toEqual(['POST /actions/runs/1/approve', 'PUT /pulls/5/merge']);
    expect(lines.at(-1)).toContain('v0.4.0');
  });
  it('has a new Android app built when it is asked to', async () => {
    const { deps, calls } = github();
    await cut(deps, false, true);
    expect(calls[0]).toBe('POST /issues/5/labels');
    expect(calls.at(-1)).toBe('PUT /pulls/5/merge');
    const late = github({ pull: false });
    await expect(cut(late.deps, false, true)).rejects.toThrow('too late');
    const dry = github();
    await cut(dry.deps, true, true);
    expect(dry.calls).toEqual([]);
  });
  it('never approves another repository’s runs', async () => {
    const w = github({ foreignRun: true });
    await cut(w.deps, false);
    expect(w.calls).not.toContain('POST /actions/runs/1/approve');
  });
  it.each([{ noReview: true }, { moved: true }, { skipped: true }])(
    'keeps the release open for %j',
    async (options) => {
      const w = github(options);
      await expect(cut(w.deps, false)).rejects.toThrow(/Codex|release changed|fails/);
      expect(w.calls).not.toContain('PUT /pulls/5/merge');
    },
  );
  it('closes and opens the pull request when CI can’t be started otherwise', async () => {
    const { deps, calls } = github({ approve: false });
    await cut(deps, false);
    expect(calls.slice(1)).toEqual(['PATCH /pulls/5', 'PATCH /pulls/5', 'PUT /pulls/5/merge']);
  });
  it('changes nothing in a dry run, or when there is nothing to release', async () => {
    for (const [options, dry] of [
      [{}, true],
      [{ pull: false }, false],
      [{ fork: true, stranger: true }, false],
    ] as const) {
      const { deps, calls } = github(options);
      await cut(deps, dry);
      expect(calls).toEqual([]);
    }
  });
  it('has the pull request made up to date when nothing did', async () => {
    const w = github({ unprepared: true });
    await cut(w.deps, false);
    expect(w.calls.filter((c) => c.endsWith('/dispatches'))).toHaveLength(1);
    expect(w.calls.at(-1)).toBe('PUT /pulls/5/merge');
  });
  const ASK = 'POST /issues/5/comments';
  it('asks Codex once when it hasn’t looked, and waits for it', async () => {
    const w = github({ reviewsWhenAsked: true });
    await cut(w.deps, false);
    expect(w.calls).toEqual([ASK, 'POST /actions/runs/1/approve', 'PUT /pulls/5/merge']);

    const silent = github({ noReview: true });
    await expect(cut(silent.deps, false)).rejects.toThrow('Codex hasn');
    await expect(cut(silent.deps, false)).rejects.toThrow('Codex hasn');
    expect(silent.calls.filter((c) => c === ASK)).toHaveLength(1);
  });
  it('goes by what Codex says about this commit, not about one before', async () => {
    const codex = (body: string) => ({ author: { login: 'chatgpt-codex-connector' }, body });
    const limits = codex('You have reached your Codex usage limits.');
    const old = github({ reviewsWhenAsked: true, said: [limits] });
    await cut(old.deps, false);
    expect(old.calls).toContain(ASK);
    // Also when CI has passed already, so that nothing else makes it look again.
    const tested = github({ reviewsWhenAsked: true, said: [limits], tested: true });
    await cut(tested.deps, false);
    expect(tested.calls).toEqual([ASK, 'PUT /pulls/5/merge']);
    // Its one summary comment is older than the question, and changes afterwards.
    const facts = { headSha: HEAD, reviewers: [] as string[] } as PullFacts;
    const asked = { author: 'oddrationale', body: `@codex review\n\n<!-- for ${HEAD} -->` };
    const summary = (sha: string) => ({
      author: 'chatgpt-codex-connector',
      body: `<!-- codex-review-state:v1 {"code_review":{"commit_sha":"${sha}","status":"completed"}} -->`,
    });
    const limited = { author: 'chatgpt-codex-connector', body: limits.body };
    expect(codexState({ ...facts, comments: [summary(HEAD), asked] })).toBe('done');
    expect(codexState({ ...facts, comments: [summary('b'), limited, asked] })).toBe('waiting');
    expect(codexState({ ...facts, comments: [summary('b'), asked, limited] })).toBe('failed');
  });
  it('says so when the release pull request looks different', async () => {
    for (const [options, why] of [
      [{ branch: 'release-please--branches--main' }, 'its branch is'],
      [{ stranger: true }, 'by somebody'],
    ] as const)
      for (const dry of [true, false]) {
        const w = github(options);
        await expect(cut(w.deps, dry)).rejects.toThrow(why);
        expect(w.calls).toEqual([]);
      }
  });
  it('stops when main is red, a check fails or the build does', async () => {
    const red = github({ red: true });
    await expect(cut(red.deps, false)).rejects.toThrow('fails on main');
    expect(red.calls).toEqual([]);
    const check = github({ fail: 'test' });
    await expect(cut(check.deps, false)).rejects.toThrow('"test" fails');
    expect(check.calls).not.toContain('PUT /pulls/5/merge');
    await expect(cut(github({ fail: 'build' }).deps, false)).rejects.toThrow('failed: run-url');
  });
});

it('the rules on GitHub ask for the jobs that exist', () => {
  const rules = JSON.parse(read('.github/rulesets/main.json')) as {
    bypass_actors: unknown[];
    rules: { type: string; parameters?: { required_status_checks?: { context: string }[] } }[];
  };
  const wanted = rules.rules
    .flatMap((r) => r.parameters?.required_status_checks ?? [])
    .map((c) => c.context);
  expect(wanted).toEqual(REQUIRED);
  const jobs = ['ci', 'title'].flatMap((w) =>
    [
      ...read(`.github/workflows/${w}.yml`)
        .split('\njobs:\n')[1]!
        .matchAll(/^ {2}([a-z-]+):$/gm),
    ].map((m) => m[1]),
  );
  for (const name of wanted) expect(jobs).toContain(name);
  expect(rules.bypass_actors).toEqual([]);
});

/** The jobs of a workflow, each as its text. */
const jobsOf = (workflow: string) =>
  new Map(
    read(`.github/workflows/${workflow}.yml`)
      .split('\njobs:\n')[1]!
      .split(/^(?= {2}[a-z0-9-]+:$)/m)
      .map((text) => [/^ {2}([a-z0-9-]+):$/m.exec(text)?.[1] ?? '', text] as const),
  );
/** A job's own `if`, on one line. */
const conditionOf = (job: string) =>
  /^ {4}if: (?:&\S+ )?(?:>-\n((?: {6}.*\n)+)|(?:\$\{\{ )?(.*?)(?: \}\})?\n)/m
    .exec(job)
    ?.slice(1)
    .find(Boolean)!
    .trim()
    .replace(/\s+/g, ' ');

/**
 * Works out a condition of GitHub’s. What the conditions here use means the same in JavaScript, except that
 * a name can have a `-` in it and what is missing is empty.
 */
function decide(condition: string, facts: Record<string, unknown>, cancelled = false): boolean {
  const lookUp = (path: string) =>
    path.split('.').reduce<unknown>((o, key) => (o as Record<string, unknown>)?.[key], facts) ?? '';
  const js = condition
    .replaceAll(/'[^']*'|\b(?:github|inputs|needs)(?:\.[\w-]+)+/g, (m) =>
      m.startsWith("'") ? m : JSON.stringify(lookUp(m)),
    )
    .replaceAll('cancelled()', String(cancelled))
    .replaceAll('always()', 'true');
  // eslint-disable-next-line typescript/no-implied-eval
  return !!new Function('startsWith', `return (${js})`)((text: string, start: string) =>
    text.startsWith(start),
  );
}

it('the check "test" passes only when every part of the tests ran and passed', () => {
  const jobs = jobsOf('ci');
  const parts = [...jobs.keys()].filter((name) => name.startsWith('test-'));
  expect(parts).toEqual(['test-server', 'test-others']);
  const gate = jobs.get('test')!;
  // GitHub takes a required check that was skipped for one that passed.
  expect(conditionOf(gate)).toMatch(/^always\(\) && \(/);
  expect(gate).toContain(`\n    needs: [${parts.join(', ')}]\n`);
  const results = [...gate.matchAll(/^ {10}([A-Z]+): \$\{\{ needs\.([a-z-]+)\.result \}\}$/gm)];
  expect(results.map((r) => r[2])).toEqual(parts);
  expect(/^ {10}(\[ .*)$/m.exec(gate)![1]).toBe(
    results.map((r) => `[ "$${r[1]}" = success ]`).join(' && '),
  );
  for (const [name, text] of jobs)
    if (REQUIRED.includes(name) && name !== 'test') expect(text).not.toMatch(/^ {4}needs:/m);

  // A part that is left out would leave its test files out without a word.
  const server = jobs.get('test-server')!;
  const numbers = /^ {8}part: \[(.+)\]$/m.exec(server)![1]!.split(', ').map(Number);
  expect(numbers).toEqual(numbers.map((_, i) => i + 1));
  expect(server).toContain('--shard="$PART/$PARTS"');
  expect(server).toContain('PARTS: ${{ strategy.job-total }}');
  // What the server's parts leave to the other job, and nothing else.
  expect(jobs.get('test-others')).toContain(
    "--filter './apps/*' --filter './packages/*' --filter '!@carrel/server' test\n",
  );
});

it('CI skips only the commit of a release on main, which release.yml looks after', () => {
  const jobs = [...jobsOf('ci')].filter(([name]) => name && name !== 'fingerprint');
  const first = conditionOf(jobs[0]![1])!;
  const commit = (message: string, username = 'github-actions[bot]') => ({
    message,
    author: { username },
  });
  const release = commit('chore(main): release 0.4.0 (#5)\n\nText');
  const push = (head_commit: unknown, inputs = {}) => ({
    github: { event_name: 'push', event: { head_commit } },
    inputs,
  });
  for (const [name, text] of jobs) {
    const own = conditionOf(text)!;
    // YAML's alias for the first job's.
    const condition = own === '*not-a-release' ? first : own;
    const runs = (facts: Record<string, unknown>) => decide(condition, facts);
    expect(runs(push(release)), name).toBe(false);
    // The same event, but release.yml or the weekly run asks for it.
    expect(runs(push(release, { ref: 'c'.repeat(40) })), name).toBe(true);
    expect(runs(push(commit('feat: Shelves'))), name).toBe(true);
    expect(runs(push(commit(release.message, 'somebody'))), name).toBe(true);
    // A skipped check counts as passed on a pull request.
    for (const event_name of ['pull_request', 'workflow_dispatch', 'schedule'])
      expect(runs({ github: { event_name, event: { head_commit: release } }, inputs: {} })).toBe(
        true,
      );
  }
});

it('a release is signed and published only when everything before it passed', () => {
  const jobs = jobsOf('release');
  const needs = (name: string) =>
    /^ {4}needs: \[?(.+?)\]?$/m.exec(jobs.get(name)!)![1]!.split(', ');
  const main = { ref: 'refs/heads/main' };
  const inputs = { version: '0.4.0', ref: 'c'.repeat(40) };
  type Results = Record<string, { result: string; outputs?: Record<string, string> }>;
  const run = (name: string, results: Results, changes = {}, cancelled = false) => {
    // GitHub only knows the results of what a job names in `needs`.
    expect(Object.keys(results).toSorted()).toEqual(needs(name).toSorted());
    const facts = { github: main, inputs, needs: results, ...changes };
    return decide(conditionOf(jobs.get(name)!)!, facts, cancelled);
  };
  const ok = { result: 'success' };
  const passed = { result: 'success', outputs: { passed: 'true' } };
  const unsure = { result: 'success', outputs: { passed: '' } };
  const bad = ['failure', 'cancelled', 'skipped'].map((result) => ({ result }));

  // All of CI runs unless it is certain that it passed, also when the job that finds out broke.
  expect(run('ci', { proven: passed })).toBe(false);
  for (const proven of [unsure, ...bad]) expect(run('ci', { proven })).toBe(true);
  expect(run('ci', { proven: unsure }, { inputs: {} })).toBe(false);

  const skipped = { result: 'skipped' };
  const built = { image: ok, try: ok, apk: ok };
  expect(run('sign', { ...built, proven: passed, ci: skipped })).toBe(true);
  for (const proven of [unsure, ...bad]) {
    expect(run('sign', { ...built, proven, ci: ok })).toBe(true);
    for (const ci of bad) expect(run('sign', { ...built, proven, ci })).toBe(false);
  }
  for (const ci of [{ result: 'failure' }, { result: 'cancelled' }])
    expect(run('sign', { ...built, proven: passed, ci })).toBe(false);
  const all: Results = { ...built, proven: passed, ci: skipped };
  for (const part of Object.keys(built))
    for (const result of bad) expect(run('sign', { ...all, [part]: result })).toBe(false);
  expect(run('sign', all, {}, true)).toBe(false);
  expect(run('sign', all, { inputs: {} })).toBe(false);
  expect(run('sign', all, { github: { ref: 'refs/heads/other' } })).toBe(false);

  // An app is built unless it is certain that the one from before will do; a dry run always builds one.
  const from = { result: 'success', outputs: { from: '0.5.1' } };
  const none = { result: 'success', outputs: { from: '' } };
  expect(run('apk', { reuse: from })).toBe(false);
  expect(run('apk', { reuse: from }, { inputs: {} })).toBe(true);
  for (const reuse of [none, ...bad]) expect(run('apk', { reuse })).toBe(true);
  expect(run('apk', { reuse: none }, {}, true)).toBe(false);

  const fresh: Results = { ...all, fingerprint: ok, reuse: none, sign: ok };
  const again: Results = { ...fresh, reuse: from, apk: skipped, sign: skipped };
  for (const results of [fresh, again]) {
    expect(run('publish', results)).toBe(true);
    expect(run('publish', { ...results, proven: unsure, ci: ok })).toBe(true);
    expect(run('publish', { ...results, proven: unsure })).toBe(false);
    expect(run('publish', results, {}, true)).toBe(false);
    expect(run('publish', results, { inputs: {} })).toBe(false);
    expect(run('publish', results, { github: { ref: 'refs/heads/other' } })).toBe(false);
    for (const part of ['image', 'try'])
      for (const result of bad) expect(run('publish', { ...results, [part]: result })).toBe(false);
    for (const ci of [{ result: 'failure' }, { result: 'cancelled' }])
      expect(run('publish', { ...results, ci })).toBe(false);
  }
  // Built or signed only halfway, also when there is an earlier one.
  for (const reuse of [from, none, ...bad])
    for (const apk of [ok, ...bad])
      for (const sign of [ok, ...bad]) {
        const signed = apk === ok && sign === ok;
        const both = apk.result === 'skipped' && sign.result === 'skipped';
        expect(
          run('publish', { ...fresh, reuse, apk, sign }),
          JSON.stringify({ reuse, apk, sign }),
        ).toBe(signed || (both && reuse === from));
      }
});

it('a release’s image is built without a cache, for both processors, and tried on both', () => {
  const jobs = jobsOf('release');
  expect(read('.github/workflows/release.yml')).not.toContain('CI_CACHE');
  expect(jobs.get('image-amd64')).toContain('runs-on: ubuntu-24.04\n');
  expect(jobs.get('image-arm64')).toContain('runs-on: ubuntu-24.04-arm\n');
  expect(jobs.get('image-arm64')).toContain('steps: *build-image\n');
  expect(jobs.get('try')).toContain('runner: [ubuntu-24.04, ubuntu-24.04-arm]\n');
  expect(jobs.get('try')).toContain('needs: image\n');
});

it('main’s health is told by every workflow that runs on it', () => {
  const health = read('.github/workflows/main-health.yml');
  const watched = /workflows: \[(.+)\]/.exec(health)![1]!.split(', ');
  const name = (file: string) => /^name: (.+)$/m.exec(read(`.github/workflows/${file}.yml`))![1];
  expect(watched).toEqual(['ci', 'release-please', 'weekly'].map(name));
});

it('looks for the release pull request under the name release-please gives it', () => {
  const { packages } = JSON.parse(read('release-please-config.json')) as {
    packages: Record<string, { 'package-name': string }>;
  };
  expect(RELEASE_BRANCH).toBe(
    `release-please--branches--main--components--${packages['.']!['package-name']}`,
  );
});

it('only publishes the verified APK from the signing job', () => {
  const release = read('.github/workflows/release.yml');
  const [build, rest] = release.split('\n  sign:\n');
  const [sign, publish] = rest!.split('\n  publish:\n');
  expect(build + publish!).not.toContain('secrets.ANDROID_');
  // A called workflow only gets the environment's secrets which its caller names.
  const keys = [...sign!.matchAll(/secrets\.(ANDROID_\w+)/g)].map((m) => m[1]!);
  expect(keys).toHaveLength(4);
  for (const key of keys) {
    expect(release).toContain(`      ${key}: { required: true }\n`);
    expect(read('.github/workflows/release-please.yml')).toContain(
      `      ${key}: \${{ secrets.${key} }}\n`,
    );
  }
  expect(sign).not.toContain('actions/checkout');
  expect(sign).toContain('environment: signing');
  const artifact = (job: string, action: string) =>
    new RegExp(`actions/${action}-artifact@[^\\n]+\\n +with:\\n +name: (\\S+)`).exec(job)?.[1];
  expect(artifact(build!, 'upload')).toBe('build');
  expect(artifact(sign!, 'download')).toBe('build');
  expect(artifact(sign!, 'upload')).toBe('apk');
  expect(artifact(publish!, 'download')).toBe('apk');
  // The app of an earlier release never meets the dependencies, and comes from that release each time.
  const jobs = jobsOf('release');
  for (const name of ['reuse', 'publish']) {
    expect(jobs.get(name)).toContain('node apps/admin/src/release/reuse.ts "$FINGERPRINT"');
    expect(jobs.get(name)).not.toMatch(/actions\/setup|pnpm/);
  }
  expect(jobs.get('reuse')).not.toMatch(/-artifact@|: write/);
});
