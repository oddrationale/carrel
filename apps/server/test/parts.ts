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
  leaving: 40,
  'leaving-files': 38,
  'access-added-bucket': 63,
  'access-added': 61,
  'access-added-files': 60,
  'access-three': 39,
  sharing: 35,
  effects: 32,
  access: 28,
  'sign-in': 27,
  'agent-hidden': 26,
  'access-own': 25,
  'access-own-member': 25,
  'email-sign-in': 24,
  'agent-told': 22,
  'narrate-skill': 21,
  'library-catalog': 18,
  'share-guides': 17,
  'library-lists': 17,
  'agent-books': 13,
  'agent-names': 13,
  'phone-continue': 12,
  'moves-at-once': 12,
  people: 12,
  'access-shelves': 11,
  'adding-books': 11,
  'study-day': 11,
  'ebook-limits': 10,
  'private-files': 10,
  invitations: 9,
  'sign-in-migration': 9,
  'short-ids': 8,
  'api-reads': 8,
  'seen-by': 8,
  'access-study': 8,
  mcp: 7,
  'audio-skills': 7,
  'scan-people': 7,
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
