/**
 * Which test files run together when CI spreads them over several runners, and which start first.
 */

/**
 * How many seconds the slowest files take on GitHub's runners, about. To measure again, take the times after
 * the files' names in the logs of a few runs: `gh run view <run> --log | grep '✓ test/'`.
 *
 * Nothing depends on these being right. A file that isn't here runs all the same, and one that isn't there any more
 * does nothing. Only the parts get less even, so it's worth a look when one of them takes much longer than the rest.
 */
export const SECONDS: Record<string, number> = {
  'access-added-bucket': 59,
  'access-added': 56,
  'access-added-files': 56,
  leaving: 46,
  'leaving-files': 43,
  sharing: 35,
  'access-three': 34,
  access: 31,
  effects: 30,
  'access-own': 28,
  'access-own-member': 26,
  'email-sign-in': 24,
  'sign-in': 24,
  'agent-hidden': 23,
  'agent-told': 23,
  'narrate-skill': 22,
  'library-lists': 17,
  'library-catalog': 16,
  'share-guides': 16,
  'short-ids': 13,
  'phone-continue': 12,
  'study-day': 12,
  'agent-books': 11,
  'agent-names': 11,
  'adding-books': 10,
  'ebook-limits': 10,
  invitations: 10,
  mcp: 10,
  'seen-by': 10,
  'access-shelves': 9,
  'moves-at-once': 9,
  people: 9,
  'private-files': 9,
  'access-study': 8,
  'audio-skills': 8,
  'sign-in-migration': 8,
  'api-reads': 7,
  'card-answers': 6,
  'library-places': 6,
  'scan-people': 6,
};
/** All others, on average */
const OTHER = 2;

const nameOf = (file: string) => /([^/]+)\.test\.ts$/.exec(file)?.[1] ?? file;
export const secondsOf = (file: string) => SECONDS[nameOf(file)] ?? OTHER;

/** The slowest first, so that none of them is left running alone at the end. */
export const slowestFirst = (a: string, b: string) => secondsOf(b) - secondsOf(a);

/**
 * The files in `count` parts that take about as long, each file in exactly one: the slowest goes first, always to the
 * part with the least to do. Every runner works this out for itself, so it depends on nothing but the files' names.
 */
export function inParts(files: string[], count: number): string[][] {
  const parts = Array.from({ length: count }, () => ({ files: [] as string[], seconds: 0 }));
  const inOrder = [...files].sort((a, b) => slowestFirst(a, b) || (a < b ? -1 : 1));
  for (const file of inOrder) {
    const least = parts.reduce((a, b) => (b.seconds < a.seconds ? b : a));
    least.files.push(file);
    least.seconds += secondsOf(file);
  }
  return parts.map((p) => p.files);
}
