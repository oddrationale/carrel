import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vite-plus/test';
import { changesBetween, versionAt, type Git } from '../src/release/changes.js';
import { judge, type Comparison } from '../src/release/compare.js';
import { cut, parseOptions, RELEASE_BRANCH, type CutDeps } from '../src/release/cut.js';
import { MOMENT, patient } from '../src/release/again.js';
import { gitHub, GitHubError, Unreachable, type GitHub } from '../src/release/github.js';
import {
  codexState,
  mergePull,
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
import { REQUIRED_JOBS } from '../src/updates/policy.js';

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
      args[1]!.endsWith('package.json')
        ? read(args[1]!.split(':')[1]!)
        : args[0] === 'show'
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
  });
  it.each([
    ['apps/mobile/src/a.tsx', true],
    ['packages/client/src/index.ts', true],
    // (Only the client names it.)
    ['packages/shared/src/index.ts', true],
    ['packages/ui-tokens/src/index.ts', true],
    // (The app has its own copy of the reader page.)
    ['packages/reader/src/index.ts', true],
    ['pnpm-lock.yaml', true],
    ['apps/web/src/a.tsx', false],
    ['apps/server/src/index.ts', false],
  ])('%s is in the app: %s', (file, app) =>
    expect(changesBetween('old', 'new', fake([file])).app).toBe(app),
  );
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
  it('say what to do when the app has a new name', () => {
    const none = { migrations: [], app: true, settings: [] };
    const notes = readableNotes(body, facts, none, 'other', true);
    expect(notes).toContain('Delete the old app last.');
    expect(notes).not.toContain('over the one you have');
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

describe('merging a pull request', () => {
  const HEAD = 'a'.repeat(40);
  const result = (status: string, message = status, more = {}) => ({
    status,
    details: { message, ...more },
  });
  const pending = result('pending', 'Merge request enqueued.', { uuid: 'u-1' });
  /** GitHub that answers the merge with the first of these, and each look at it with the next. */
  function world(answers: unknown[], { base = 'main', head = HEAD } = {}) {
    const calls: string[] = [];
    const bodies: unknown[] = [];
    const waits: number[] = [];
    const gh = {
      api: async (method: string, path: string, body?: unknown) => {
        calls.push(`${method} ${path}`);
        if (path === '/pulls/5') return { base: { ref: base }, head: { sha: head } };
        if (body) bodies.push(body);
        const next = answers.length > 1 ? answers.shift() : answers[0];
        if (next instanceof Error) throw next;
        return next;
      },
    } as unknown as GitHub;
    const run = () => mergePull(gh, 5, HEAD, async (ms) => void waits.push(ms));
    return { run, calls, bodies, waits };
  }
  const PUT = 'PUT /pulls/5/merge-async';
  const LOOK = 'GET /pulls/5/merge-async/u-1';

  it('asks for exactly the commit that was checked, and waits until it is merged', async () => {
    const w = world([pending, pending, result('merged')]);
    await w.run();
    expect(w.calls).toEqual(['GET /pulls/5', PUT, LOOK, LOOK]);
    // Above all without bypass_rules.
    expect(w.bodies).toEqual([
      { sha: HEAD, merge_method: 'squash', merge_action: 'direct_merge', commit_message: '' },
    ]);
  });
  it('takes it when GitHub says at once that it is merged', async () => {
    const w = world([result('merged')]);
    await w.run();
    expect(w.calls).toEqual(['GET /pulls/5', PUT]);
  });
  it('asks for nothing when it is on top of another one, or has another commit by now', async () => {
    const stacked = world([pending], { base: 'feat/below' });
    await expect(stacked.run()).rejects.toThrow('is for feat/below, not for main');
    const pushed = world([pending], { head: 'b'.repeat(40) });
    await expect(pushed.run()).rejects.toThrow('another commit');
    for (const w of [stacked, pushed]) expect(w.calls).toEqual(['GET /pulls/5']);
  });
  it('says why it failed, and never that it is merged when it is only in line', async () => {
    const conflict = 'Merge conflict: the pull request could not be merged.';
    await expect(world([pending, result('failed', conflict)]).run()).rejects.toThrow(
      `Not merged. GitHub says: ${conflict}`,
    );
    for (const answers of [[result('enqueued')], [pending, result('enqueued')]])
      await expect(world(answers).run()).rejects.toThrow('Not merged yet (enqueued)');
    // Without the id there is nothing to look at.
    await expect(world([result('pending')]).run()).rejects.toThrow('Not merged yet (pending)');
  });
  it('stops looking after some minutes', async () => {
    const w = world([pending]);
    await expect(w.run()).rejects.toThrow('Not merged yet (pending)');
    expect(w.waits.reduce((a, b) => a + b)).toBeGreaterThan(2 * 60_000);
    expect(w.waits.reduce((a, b) => a + b)).toBeLessThan(5 * 60_000);
  });
  it('asks only once, and says that it may have arrived when there is no answer', async () => {
    for (const e of [new Unreachable('no answer'), new GitHubError(502, 'answered 502')]) {
      const w = world([e]);
      await expect(w.run()).rejects.toThrow('may be merged all the same');
      expect(w.calls).toEqual(['GET /pulls/5', PUT]);
      await expect(world([pending, e]).run()).rejects.toThrow('may be merged all the same');
    }
    const refused = world([new GitHubError(403, 'Resource not accessible')]);
    await expect(refused.run()).rejects.toThrow(/^Resource not accessible$/);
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
      /** 0.3.0 was merged before and is being built, or that failed; it is out after some looks */
      unfinished?: 'building' | 'failed';
      /** What the branch `live` is at (0.3.0), and what this computer knows about going live */
      live?: string;
      wentLive?: boolean;
      /** This request gets no answer the first time. `arrives`: it was carried out all the same */
      silent?: string;
      arrives?: boolean;
    } = {},
  ) {
    const calls: string[] = [];
    let [started, merged, built, clock] = [!!options.tested, false, 0, 0];
    const comments = [...(options.said ?? [])];
    let reviewed = !options.noReview && !options.reviewsWhenAsked;
    const lines: string[] = [];
    let [silent, before] = [options.silent, 0];
    const api = async (method: string, path: string, body?: unknown): Promise<unknown> => {
      if (silent !== `${method} ${path}`) return answer(method, path, body);
      silent = undefined;
      if (options.arrives) await answer(method, path, body);
      throw new Unreachable('no answer');
    };
    const answer = async (method: string, path: string, body?: unknown): Promise<unknown> => {
      if (method !== 'GET') calls.push(`${method} ${path}`);
      if (path.endsWith('/dispatches') || path === '/issues/5/labels') return undefined;
      if (path === '/issues/5/comments') {
        comments.push({ author: { login: 'oddrationale' }, ...(body as { body: string }) });
        reviewed ||= !!options.reviewsWhenAsked;
        return undefined;
      }
      if (path.startsWith('/issues?')) return options.red ? [{}] : [];
      if (path === '/commits/main') return { sha: merged ? 'm' : 'tip' };
      if (path === '/releases/latest') return { tag_name: 'v0.3.0' };
      if (path === '/commits/live') return { sha: options.live ?? 'three' };
      if (path === '/commits/v0.3.0') return { sha: 'three' };
      if (path.startsWith('/commits?') || path === '/commits/m') {
        const commit = { commit: { committer: { date: '2026-01-01T00:00:00Z' } } };
        return path === '/commits/m' ? commit : [commit];
      }
      if (path.startsWith('/actions/runs/7/jobs')) return { jobs: [{ name: 'release / apk' }] };
      if (path.endsWith('/jobs?per_page=50')) return { jobs: [] };
      if (
        options.unfinished &&
        !merged &&
        path.includes('release-please.yml/runs') &&
        path.includes('created=')
      )
        return {
          workflow_runs: [
            // Something else was merged while it was built.
            { id: 8, head_sha: 'tip', status: 'completed', conclusion: 'cancelled' },
            {
              id: 7,
              head_sha: 'three',
              html_url: 'run-7',
              ...(options.unfinished === 'failed'
                ? { status: 'completed', conclusion: 'failure' }
                : { status: 'in_progress', conclusion: null }),
            },
          ],
        };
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
      if (path === '/pulls/5' && method === 'GET') return { merged, merge_commit_sha: 'm' };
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
        if (
          path.endsWith('v0.3.0') &&
          options.unfinished &&
          (before++ < 3 || options.unfinished === 'failed')
        )
          throw new GitHubError(404, 'draft');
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
      wentLive: () => options.wentLive,
    };
    return { deps, calls, lines };
  }

  it('starts CI, merges the tested commit and waits until it is published', async () => {
    const { deps, calls, lines } = github();
    await cut(deps);
    expect(calls).toEqual(['POST /actions/runs/1/approve', 'PUT /pulls/5/merge']);
    expect(lines.at(-1)).toContain('v0.4.0');
  });
  it('has a new Android app built when it is asked to', async () => {
    const { deps, calls } = github();
    await cut(deps, { newApp: true });
    expect(calls[0]).toBe('POST /issues/5/labels');
    expect(calls.at(-1)).toBe('PUT /pulls/5/merge');
    const late = github({ unfinished: 'building' });
    await expect(cut(late.deps, { newApp: true })).rejects.toThrow('too late');
    const dry = github();
    await cut(dry.deps, { dryRun: true, newApp: true });
    expect(dry.calls).toEqual([]);
  });
  it('never approves another repository’s runs', async () => {
    const w = github({ foreignRun: true });
    await cut(w.deps);
    expect(w.calls).not.toContain('POST /actions/runs/1/approve');
  });
  it.each([{ noReview: true }, { moved: true }, { skipped: true }])(
    'keeps the release open for %j',
    async (options) => {
      const w = github(options);
      await expect(cut(w.deps)).rejects.toThrow(/Codex|release changed|fails/);
      expect(w.calls).not.toContain('PUT /pulls/5/merge');
    },
  );
  it('closes and opens the pull request when CI can’t be started otherwise', async () => {
    const { deps, calls } = github({ approve: false });
    await cut(deps);
    expect(calls.slice(1)).toEqual(['PATCH /pulls/5', 'PATCH /pulls/5', 'PUT /pulls/5/merge']);
  });
  it('changes nothing in a dry run, or when there is nothing to release', async () => {
    for (const [options, dry] of [
      [{}, true],
      [{ pull: false }, false],
      [{ fork: true, stranger: true }, false],
    ] as const) {
      const { deps, calls } = github(options);
      await cut(deps, { dryRun: dry });
      expect(calls).toEqual([]);
    }
  });
  it('has the pull request made up to date when nothing did', async () => {
    const w = github({ unprepared: true });
    await cut(w.deps);
    expect(w.calls.filter((c) => c.endsWith('/dispatches'))).toHaveLength(1);
    expect(w.calls.at(-1)).toBe('PUT /pulls/5/merge');
  });
  const ASK = 'POST /issues/5/comments';
  it('asks Codex once when it hasn’t looked, and waits for it', async () => {
    const w = github({ reviewsWhenAsked: true });
    await cut(w.deps);
    expect(w.calls).toEqual([ASK, 'POST /actions/runs/1/approve', 'PUT /pulls/5/merge']);

    const silent = github({ noReview: true });
    await expect(cut(silent.deps)).rejects.toThrow('Codex hasn');
    await expect(cut(silent.deps)).rejects.toThrow('Codex hasn');
    expect(silent.calls.filter((c) => c === ASK)).toHaveLength(1);
  });
  it('goes by what Codex says about this commit, not about one before', async () => {
    const codex = (body: string) => ({ author: { login: 'chatgpt-codex-connector' }, body });
    const limits = codex('You have reached your Codex usage limits.');
    const old = github({ reviewsWhenAsked: true, said: [limits] });
    await cut(old.deps);
    expect(old.calls).toContain(ASK);
    // Also when CI has passed already, so that nothing else makes it look again.
    const tested = github({ reviewsWhenAsked: true, said: [limits], tested: true });
    await cut(tested.deps);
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
        await expect(cut(w.deps, { dryRun: dry })).rejects.toThrow(why);
        expect(w.calls).toEqual([]);
      }
  });
  it('stops when main is red, a check fails or the build does', async () => {
    const red = github({ red: true });
    await expect(cut(red.deps)).rejects.toThrow('fails on main');
    expect(red.calls).toEqual([]);
    const check = github({ fail: 'test' });
    await expect(cut(check.deps)).rejects.toThrow('"test" fails');
    expect(check.calls).not.toContain('PUT /pulls/5/merge');
    await expect(cut(github({ fail: 'build' }).deps)).rejects.toThrow('failed: run-url');
  });

  it('only waits for a release that is merged and not published yet', async () => {
    // Also while main is red: that one is made from what is merged already.
    const w = github({ unfinished: 'building', red: true });
    await cut(w.deps);
    expect(w.calls).toEqual([]);
    expect(w.lines.join()).toContain('0.3.0 is merged, but not published yet');
    expect(w.lines.at(-1)).toContain('switch --detach v0.3.0');

    const dry = github({ unfinished: 'building' });
    await cut(dry.deps, { dryRun: true });
    expect(dry.lines).toEqual(['Carrel 0.3.0 is merged, but not published yet.']);
    // It could still be published after the next one.
    const eager = github({ unfinished: 'building' });
    await cut(eager.deps, { skip: ['0.3.0'] });
    expect(eager.calls).toEqual([]);
  });
  it('goes on after a release whose build failed only when told to', async () => {
    const w = github({ unfinished: 'failed' });
    await expect(cut(w.deps)).rejects.toThrow(/failed: run-7[^]*--skip=0\.3\.0/);
    expect(w.calls).toEqual([]);
    const next = github({ unfinished: 'failed' });
    await cut(next.deps, { skip: ['0.3.0'] });
    expect(next.calls.at(-1)).toBe('PUT /pulls/5/merge');
  });
  it('makes no other release while the newest isn’t live, unless told to', async () => {
    for (const [options, why] of [
      [{ live: 'two' }, 'published, but not live'],
      // The branch moves before going live is finished.
      [{ wentLive: false }, 'finished going live'],
    ] as const) {
      const w = github(options);
      await expect(cut(w.deps)).rejects.toThrow(why);
      await expect(cut(w.deps)).rejects.toThrow('switch --detach v0.3.0 && mise run release:live');
      await expect(cut(w.deps, { skip: ['0.2.0'] })).rejects.toThrow('--skip=0.3.0');
      expect(w.calls).toEqual([]);
      await cut(w.deps, { skip: ['0.3.0'] });
      expect(w.calls.at(-1)).toBe('PUT /pulls/5/merge');
      // Nothing to make, nothing to hold back.
      await cut(github({ ...options, pull: false }).deps);
    }
  });
  it('says so when it only knows the branch', async () => {
    const said = async (wentLive?: boolean) => {
      const w = github(wentLive === undefined ? {} : { wentLive });
      await cut(w.deps);
      expect(w.calls.at(-1)).toBe('PUT /pulls/5/merge');
      return w.lines.join('\n');
    };
    expect(await said()).toContain('0.3.0 counts as live only because the branch');
    expect(await said(true)).not.toContain('the branch');
  });
  it('never merges twice when GitHub gives no answer, but looks what happened', async () => {
    const silent = 'PUT /pulls/5/merge';
    const came = github({ silent, arrives: true });
    await cut(came.deps);
    expect(came.calls.filter((c) => c === silent)).toHaveLength(1);
    expect(came.lines.at(-1)).toContain('v0.4.0');
    const lost = github({ silent });
    await expect(cut(lost.deps)).rejects.toThrow('Run this again');
    expect(lost.calls).not.toContain(silent);
  });
  it('asks for the rest once more when that didn’t arrive', async () => {
    const approve = 'POST /actions/runs/1/approve';
    const w = github({ silent: approve });
    await cut(w.deps);
    expect(w.calls).toEqual([approve, 'PUT /pulls/5/merge']);
    for (const arrives of [true, false]) {
      const asked = github({ reviewsWhenAsked: true, silent: ASK, arrives });
      await cut(asked.deps);
      expect(asked.calls.filter((c) => c === ASK)).toHaveLength(1);
      const closed = github({ approve: false, silent: 'PATCH /pulls/5', arrives });
      await cut(closed.deps);
      expect(closed.calls.filter((c) => c.startsWith('PATCH'))).toHaveLength(arrives ? 3 : 2);
    }
  });
  it('reads its options', () => {
    expect(parseOptions(['--', '--dry-run', '--skip=0.6.0'])).toEqual({
      dryRun: true,
      newApp: false,
      skip: ['0.6.0'],
    });
    for (const wrong of ['--skip', '--skip=', '--force', '0.6.0'])
      expect(parseOptions([wrong])).toBeUndefined();
  });
});

describe('asking GitHub', () => {
  /** Answers with these, one after the other. An error is a broken connection. */
  function world(...answers: (Error | number)[]) {
    const waits: number[] = [];
    let asked = 0;
    const fetcher = async () => {
      const next = answers[asked++] ?? 200;
      if (next instanceof Error) throw next;
      return new Response('{"data":1}', { status: next });
    };
    const gh = gitHub(fetcher as typeof fetch, '', async (ms) => void waits.push(ms));
    return { gh, waits, asked: () => asked };
  }
  const broken = new TypeError('fetch failed');

  it('repeats a question that got no answer', async () => {
    const w = world(broken, 502, broken);
    await expect(w.gh.api('GET', '/x')).resolves.toEqual({ data: 1 });
    expect(w.waits).toEqual([2000, 5000, 15_000]);
    await expect(world(broken).gh.graphql('query { x }', {})).resolves.toBe(1);
    const gone = world(...Array(20).fill(broken));
    await expect(gone.gh.api('GET', '/x')).rejects.toThrow(Unreachable);
    expect(gone.asked()).toBe(8);
    expect(gone.waits.reduce((a, b) => a + b)).toBeGreaterThan(3 * 60_000);
  });
  it('repeats nothing that changes something, and no clear answer', async () => {
    for (const method of ['PUT', 'POST', 'PATCH', 'DELETE']) {
      const w = world(broken);
      await expect(w.gh.api(method, '/x')).rejects.toThrow(Unreachable);
      expect(w.asked()).toBe(1);
      await expect(world(502).gh.api(method, '/x')).rejects.toThrow('answered 502');
    }
    await expect(world(broken).gh.graphql('mutation { x }', {})).rejects.toThrow(Unreachable);
    const missing = world(404);
    await expect(missing.gh.api('GET', '/x')).rejects.toThrow('answered 404');
    expect(missing.asked()).toBe(1);
  });
  it('passes on what GitHub says about an error', async () => {
    const said = async (text: string) => {
      const fetcher = async () => new Response(text, { status: 403 });
      const e: unknown = await gitHub(fetcher as typeof fetch, '')
        .api('PUT', '/x')
        .catch((e: unknown) => e);
      expect(e).toMatchObject({ status: 403 });
      return (e as Error).message.replace(/^GitHub answered 403 for PUT \S+\/x/, '');
    };
    expect(await said('{"message":"Use the asynchronous merge endpoint instead."}')).toBe(
      ': Use the asynchronous merge endpoint instead.',
    );
    expect(
      await said('{"message":"Validation Failed","errors":[{"message":"One\\nis open."},"Two."]}'),
    ).toBe(': Validation Failed One is open. Two.');
    expect(await said('{"status":"failed","details":{"message":"It is closed."}}')).toBe(
      ': It is closed.',
    );
    for (const text of ['', '<html>Bad gateway</html>', 'null', '{}'])
      expect(await said(text)).toBe('');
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

it('no other workflow has a job that could stand in for a check that is asked for', () => {
  // GitHub goes by the name alone, takes the newest, and counts a skipped one as passed. A dry run of release.yml
  // on the commit of a pull request puts its jobs beside those of CI.
  const asked = new Set([...REQUIRED, ...REQUIRED_JOBS]);
  const found = readdirSync(join(root, '.github/workflows'))
    .filter((file) => /\.ya?ml$/.test(file))
    .flatMap((file) =>
      [...jobsOf(file.replace(/\.ya?ml$/, ''))]
        .filter(([id]) => id)
        // What GitHub shows is the job's own name, or else its key.
        .map(([id, text]) => ({ name: /^ {4}name: (.+)$/m.exec(text)?.[1] ?? id, file })),
    )
    .filter(({ name }) => asked.has(name))
    .map(({ name, file }) => `${file}: ${name}`);
  expect(found.toSorted()).toEqual(
    [...asked].map((name) => `${name === 'title' ? 'title.yml' : 'ci.yml'}: ${name}`).toSorted(),
  );
});

it('the check "test" passes only when every part of the tests ran and passed', () => {
  const jobs = jobsOf('ci');
  const parts = [...jobs.keys()].filter((name) => name.startsWith('test-'));
  expect(parts).toEqual(['test-server', 'test-web', 'test-others', 'test-rehearsal']);
  const gate = jobs.get('test')!;
  // GitHub takes a required check that was skipped for one that passed.
  // So it runs whatever the parts did, unless the whole run is cancelled: then GitHub cancels it as well, and a
  // cancelled check doesn't count as passed.
  const condition = conditionOf(gate)!;
  expect(condition).toMatch(/^!cancelled\(\) && \(/);
  expect(condition).not.toMatch(/always\(\)|success\(\)|failure\(\)|needs\./);
  const pull = { github: { event_name: 'pull_request' }, inputs: {} };
  expect(decide(condition, pull)).toBe(true);
  expect(decide(condition, pull, true)).toBe(false);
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
  expect(server).toMatch(/^ {6}- run: pnpm --filter @carrel\/server test /m);
  expect(jobs.get('test-web')).toMatch(/^ {6}- run: pnpm --filter @carrel\/web test$/m);
  // (pnpm finds it no error when there is no package of that name.)
  for (const name of ['server', 'web'])
    expect(JSON.parse(read(`apps/${name}/package.json`))).toMatchObject({
      name: `@carrel/${name}`,
      scripts: { test: 'vp test run' },
    });
  // What those leave to the other job, and nothing else.
  expect(jobs.get('test-others')).toContain(
    "--filter './apps/*' --filter './packages/*' --filter '!@carrel/server' --filter '!@carrel/web' test\n",
  );
  // No step or part of these may be passed over, or its failure.
  for (const name of ['test-server', 'test-web', 'test-others'])
    expect(jobs.get(name)).not.toMatch(/continue-on-error|\|\| true/);
});

it('only a newer commit of the same pull request cancels a run of CI', () => {
  const group = /^ {2}group: ci-\$\{\{ (.+) \}\}$/m.exec(read('.github/workflows/ci.yml'))![1];
  expect(group).toBe("github.event_name == 'pull_request' && github.ref || github.run_id");
  for (const file of ['title', 'release-please']) {
    const text = read(`.github/workflows/${file}.yml`);
    expect(text).toMatch(/^ {2}queue: max( #.*)?$/m);
    expect(text).not.toContain('cancel-in-progress: true');
  }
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
  const built = { 'join-image': ok, try: ok, apk: ok };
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

  const fresh: Results = { ...all, 'app-fingerprint': ok, reuse: none, sign: ok };
  const again: Results = { ...fresh, reuse: from, apk: skipped, sign: skipped };
  for (const results of [fresh, again]) {
    expect(run('publish', results)).toBe(true);
    expect(run('publish', { ...results, proven: unsure, ci: ok })).toBe(true);
    expect(run('publish', { ...results, proven: unsure })).toBe(false);
    expect(run('publish', results, {}, true)).toBe(false);
    expect(run('publish', results, { inputs: {} })).toBe(false);
    expect(run('publish', results, { github: { ref: 'refs/heads/other' } })).toBe(false);
    for (const part of ['join-image', 'try'])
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
  expect(jobs.get('try')).toContain('needs: join-image\n');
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

describe('asking other servers while going live', () => {
  function world(...answers: (Error | Response)[]) {
    const waits: number[] = [];
    let asked = 0;
    const fetcher = async () => {
      const next = answers[asked++] ?? new Response('fine');
      if (next instanceof Error) throw next;
      return next;
    };
    const ask = patient(fetcher as typeof fetch, MOMENT, async (ms) => void waits.push(ms));
    return { ask, waits, asked: () => asked };
  }
  const broken = () => new TypeError('fetch failed');
  const cutOff = () =>
    new Response(new ReadableStream({ pull: (c) => c.error(new TypeError('terminated')) }));

  it('repeats a question, also when the answer was cut off', async () => {
    const w = world(broken(), new Response('', { status: 503 }), cutOff());
    expect(await (await w.ask('https://x')).text()).toBe('fine');
    expect(w.waits).toEqual([2000, 5000, 15_000]);
    // What it says in the end is what the server says.
    const away = world(...Array.from({ length: 9 }, () => new Response('', { status: 502 })));
    expect((await away.ask('https://x')).status).toBe(502);
    const gone = world(...Array.from({ length: 9 }, broken));
    await expect(gone.ask('https://x')).rejects.toThrow('fetch failed');
    expect([away.asked(), gone.asked()]).toEqual([4, 4]);
  });
  it('repeats nothing that changes something, and no clear answer', async () => {
    const post = world(broken());
    await expect(post.ask('https://x', { method: 'POST' })).rejects.toThrow('fetch failed');
    const refused = world(new Response('no', { status: 401 }));
    expect((await refused.ask('https://x')).status).toBe(401);
    const nothing = world(new Response(null, { status: 204 }));
    expect((await nothing.ask('https://x')).status).toBe(204);
    expect([post.asked(), refused.asked(), nothing.asked()]).toEqual([1, 1, 1]);
  });
});
