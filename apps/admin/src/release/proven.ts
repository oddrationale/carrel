/**
 * Whether CI already passed on exactly the files of a release, so that release.yml needn't run it again:
 *
 *   node apps/admin/src/release/proven.ts <commit>
 *
 * Writes `passed=true` to $GITHUB_OUTPUT only when all of this holds. Anything else, also an error or an
 * answer it doesn't understand, leaves it out, and all of CI runs:
 *
 *  - The commit is what GitHub made of one merged pull request, and has one parent.
 *  - Its git tree is the tree of the pull request's last commit, byte for byte.
 *  - That last commit contains the parent. CI on a pull request tests the merge with main of that moment. main
 *    only ever grows, so everything it can have been merged with was in the branch already, and the files that
 *    CI tested were these files too.
 *  - Every check that main asks for passed on that last commit: the newest of its name, by GitHub Actions'
 *    own app. All but `title` belong to the newest run of ci.yml for this pull request, which passed as a
 *    whole. (Which ci.yml? The one in the tree, and so the released one.)
 *
 * Runs as it is with Node, from the released commit.
 */
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { gitHub, REPO, type GitHub } from './github.ts';
import { REQUIRED } from './pr.ts';

/** GitHub's own Actions app; any other could report a check under the same name. */
const ACTIONS = 15368;
const SHA = /^[0-9a-f]{40}$/;

interface Commit {
  sha: string;
  tree: { sha: string };
  parents: { sha: string }[];
}
interface Pull {
  number: number;
  merged_at: string | null;
  merge_commit_sha: string | null;
  head: { sha: string; repo: { full_name: string } | null };
  base: { ref: string; repo: { full_name: string } };
}
interface CheckRun {
  id: number;
  name: string;
  status: string;
  conclusion: string | null;
  details_url: string | null;
  app: { id: number } | null;
}
interface Run {
  id: number;
  path: string;
  event: string;
  head_sha: string;
  status: string;
  conclusion: string | null;
}

/** The number of the pull request that CI passed on. Throws with the reason when that isn't certain. */
export async function proven(gh: Pick<GitHub, 'api'>, commit: string): Promise<number> {
  const get = <T>(path: string) => gh.api<T>('GET', path);
  const must = (ok: boolean, why: string) => {
    if (!ok) throw new Error(why);
  };
  must(SHA.test(commit), 'not a full commit ID');

  const released = await get<Commit>(`/git/commits/${commit}`);
  must(released.sha === commit && SHA.test(released.tree.sha), 'GitHub answers another commit');
  must(released.parents.length === 1, 'the commit is a merge of its own');
  const parent = released.parents[0]!.sha;

  const pulls = (await get<Pull[]>(`/commits/${commit}/pulls?per_page=100`)).filter(
    (p) => p.merge_commit_sha === commit,
  );
  must(pulls.length === 1, `${pulls.length} pull requests became this commit`);
  const pull = pulls[0]!;
  must(
    !!pull.merged_at && pull.base.ref === 'main' && pull.base.repo.full_name === REPO,
    'its pull request was not merged into main',
  );
  must(pull.head.repo?.full_name === REPO, 'its pull request is from a fork');
  const head = pull.head.sha;
  must(SHA.test(head), 'its pull request has no last commit');

  const tested = await get<Commit>(`/git/commits/${head}`);
  must(
    tested.sha === head && tested.tree.sha === released.tree.sha,
    `its files differ from those of pull request #${pull.number}`,
  );
  const { merge_base_commit: base } = await get<{ merge_base_commit: { sha: string } }>(
    `/compare/${parent}...${head}`,
  );
  must(base.sha === parent, `pull request #${pull.number} was behind main`);

  const { workflow_runs: runs } = await get<{ workflow_runs: Run[] }>(
    `/actions/workflows/ci.yml/runs?event=pull_request&head_sha=${head}&per_page=100`,
  );
  // By number, not by place in the list: only the newest counts, whatever it says.
  const ci = runs.toSorted((a, b) => b.id - a.id)[0];
  must(
    ci?.head_sha === head &&
      ci.event === 'pull_request' &&
      ci.path === '.github/workflows/ci.yml' &&
      ci.status === 'completed' &&
      ci.conclusion === 'success',
    `CI did not pass on pull request #${pull.number}`,
  );

  const { total_count: total, check_runs: checks } = await get<{
    total_count: number;
    check_runs: CheckRun[];
  }>(`/commits/${head}/check-runs?filter=latest&per_page=100`);
  must(total === checks.length, 'too many checks to read');
  for (const name of REQUIRED) {
    const check = checks
      .filter((c) => c.name === name && c.app?.id === ACTIONS)
      .toSorted((a, b) => b.id - a.id)[0];
    must(
      check?.status === 'completed' && check.conclusion === 'success',
      `"${name}" did not pass on pull request #${pull.number}`,
    );
    must(
      name === 'title' ||
        !!check!.details_url?.startsWith(`https://github.com/${REPO}/actions/runs/${ci!.id}/job/`),
      `"${name}" is not from the newest run of CI`,
    );
  }
  return pull.number;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  try {
    const number = await proven(gitHub(), process.argv[2] ?? '');
    if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, 'passed=true\n');
    console.log(
      `CI passed on exactly these files, on pull request #${number}. It needn't run again.`,
    );
  } catch (e) {
    console.log(`All of CI runs: ${e instanceof Error ? e.message : String(e)}.`);
  }
}
