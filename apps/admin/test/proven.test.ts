import { describe, expect, it } from 'vite-plus/test';
import type { GitHub } from '../src/release/github.js';
import { REQUIRED } from '../src/release/pr.js';
import { proven } from '../src/release/proven.js';

const RELEASED = 'a'.repeat(40);
const HEAD = 'b'.repeat(40);
const PARENT = 'c'.repeat(40);
const TREE = 'd'.repeat(40);
const OTHER = 'e'.repeat(40);
const REPO = 'oddrationale/carrel';
const RUN = 7;

/** What GitHub says about a release that needs no more CI. */
const facts = () => ({
  released: { sha: RELEASED, tree: { sha: TREE }, parents: [{ sha: PARENT }] },
  tested: { sha: HEAD, tree: { sha: TREE }, parents: [{ sha: PARENT }] },
  pulls: [
    {
      number: 137,
      merged_at: '2026-12-23T23:46:11Z' as string | null,
      merge_commit_sha: RELEASED,
      head: { sha: HEAD, repo: { full_name: REPO } as { full_name: string } | null },
      base: { ref: 'main', repo: { full_name: REPO } },
    },
  ],
  base: PARENT,
  runs: [
    {
      id: RUN,
      path: '.github/workflows/ci.yml',
      event: 'pull_request',
      head_sha: HEAD,
      status: 'completed',
      conclusion: 'success' as string | null,
    },
  ],
  checks: REQUIRED.map((name, i) => ({
    id: i + 1,
    name,
    status: 'completed',
    conclusion: 'success' as string | null,
    details_url: `https://github.com/${REPO}/actions/runs/${name === 'title' ? 8 : RUN}/job/${i}`,
    app: { id: 15368 },
  })),
  hidden: 0,
});
type Facts = ReturnType<typeof facts>;

const ask = (change: (f: Facts) => void = () => {}, commit = RELEASED) => {
  const f = facts();
  change(f);
  const api = async (method: string, path: string) => {
    expect(method).toBe('GET');
    if (path === `/git/commits/${RELEASED}`) return f.released;
    if (path === `/git/commits/${HEAD}`) return f.tested;
    if (path.startsWith(`/commits/${RELEASED}/pulls?`)) return f.pulls;
    if (path === `/compare/${PARENT}...${HEAD}`) return { merge_base_commit: { sha: f.base } };
    if (path.startsWith('/actions/workflows/ci.yml/runs?')) {
      expect(path).toContain(`event=pull_request&head_sha=${HEAD}`);
      return { workflow_runs: f.runs };
    }
    if (path.startsWith(`/commits/${HEAD}/check-runs?`))
      return { total_count: f.checks.length + f.hidden, check_runs: f.checks };
    throw new Error(`unexpected ${path}`);
  };
  return proven({ api } as Pick<GitHub, 'api'>, commit);
};

describe('CI needn’t run again on a release', () => {
  it('when it passed on the same files', async () => expect(await ask()).toBe(137));

  it.each<[string, (f: Facts) => void]>([
    ['the files differ', (f) => (f.tested.tree.sha = OTHER)],
    ['the pull request was behind main', (f) => (f.base = OTHER)],
    ['the commit is a merge', (f) => f.released.parents.push({ sha: OTHER })],
    ['nobody knows the pull request', (f) => (f.pulls = [])],
    ['the pull request became another commit', (f) => (f.pulls[0]!.merge_commit_sha = OTHER)],
    ['two pull requests became it', (f) => f.pulls.push(f.pulls[0]!)],
    ['the pull request was not merged', (f) => (f.pulls[0]!.merged_at = null)],
    ['it was merged into another branch', (f) => (f.pulls[0]!.base.ref = 'live')],
    ['it is from a fork', (f) => (f.pulls[0]!.head.repo = { full_name: 'somebody/carrel' })],
    ['its fork is gone', (f) => (f.pulls[0]!.head.repo = null)],
    ['CI never ran', (f) => (f.runs = [])],
    ['CI failed', (f) => (f.runs[0]!.conclusion = 'failure')],
    ['CI still runs', (f) => (f.runs[0]!.status = 'in_progress')],
    ['CI waits for approval', (f) => (f.runs[0]!.conclusion = 'action_required')],
    ['a newer run failed', (f) => f.runs.push({ ...f.runs[0]!, id: 9, conclusion: 'failure' })],
    ['it was another workflow', (f) => (f.runs[0]!.path = '.github/workflows/other.yml')],
    ['it was another event', (f) => (f.runs[0]!.event = 'push')],
    ['there are more checks than were read', (f) => (f.hidden = 1)],
  ])('but does when %s', async (_, change) => expect(ask(change)).rejects.toThrow());

  it.each(REQUIRED)('but does when "%s" isn’t surely green', async (name) => {
    const at = (f: Facts) => f.checks.find((c) => c.name === name)!;
    for (const change of [
      (f: Facts) => f.checks.splice(f.checks.indexOf(at(f)), 1),
      (f: Facts) => (at(f).conclusion = 'failure'),
      (f: Facts) => (at(f).conclusion = 'skipped'),
      (f: Facts) => (at(f).conclusion = 'neutral'),
      (f: Facts) => Object.assign(at(f), { status: 'in_progress', conclusion: null }),
      // Another app's check of the same name doesn't count, and doesn't cover for a failed one.
      (f: Facts) => (at(f).app.id = 1),
      // A dry run on the same commit had a job of that name, which was left out or passed.
      ...(name === 'title' ? [] : ['skipped', 'success']).map(
        (conclusion) => (f: Facts) =>
          f.checks.push({
            ...at(f),
            id: 99,
            conclusion,
            details_url: `https://github.com/${REPO}/actions/runs/${RUN}2/job/1`,
          }),
      ),
      // The newest counts.
      (f: Facts) => f.checks.push({ ...at(f), id: 99, conclusion: 'failure' }),
      ...(name === 'title'
        ? []
        : [
            (f: Facts) =>
              (at(f).details_url = `https://github.com/${REPO}/actions/runs/${RUN}1/job/1`),
          ]),
    ])
      await expect(ask(change)).rejects.toThrow();
  });

  it('but does when GitHub doesn’t answer, or the commit isn’t one', async () => {
    await expect(
      proven({ api: () => Promise.reject(new Error('GitHub answered 502')) }, RELEASED),
    ).rejects.toThrow('502');
    await expect(proven({ api: async () => ({}) as never }, RELEASED)).rejects.toThrow();
    await expect(ask(() => {}, 'main')).rejects.toThrow();
  });
});
