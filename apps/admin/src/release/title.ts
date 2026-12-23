/**
 * What the title of a pull request must look like: it becomes the commit on main, a line in the release
 * notes, and decides the next version. `.github/workflows/title.yml` runs this as it is with Node.
 *
 *   feat: Shelves can be sorted by hand
 *   fix(android): The player keeps its place after a call
 */
import { pathToFileURL } from 'node:url';

/** These become lines in the release notes, so whoever runs Carrel reads them. */
export const SHOWN = ['feat', 'fix', 'perf', 'revert', 'deps'];
/** These don't, and by themselves make no release. */
export const HIDDEN = ['docs', 'refactor', 'test', 'build', 'ci', 'chore'];
const MAX = 100;

/** What is wrong with a title, if anything. */
export function titleProblem(title: string): string | null {
  const m = /^([a-z]+)(\([a-z0-9 ,./-]+\))?!?: (\S.*)$/.exec(title);
  const type = m?.[1] ?? '';
  if (!m || ![...SHOWN, ...HIDDEN].includes(type))
    return `Start with what kind of change it is, for example "feat: Shelves can be sorted by hand".
  In the release notes: feat (something new), fix, perf (faster), deps, revert.
  Not in them: ${HIDDEN.join(', ')}.`;
  if (!SHOWN.includes(type)) return null;
  if (m[3]!.endsWith('.')) return 'Leave out the full stop at the end: it is a line in a list.';
  if (title.length > MAX)
    return `It is ${title.length} characters; keep a line of the release notes under ${MAX}.`;
  return null;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const title = process.env.TITLE ?? '';
  const problem = titleProblem(title);
  if (problem) {
    console.error(`The title "${title}" doesn't work.\n${problem}`);
    process.exitCode = 1;
  } else console.log('The title is fine.');
}
