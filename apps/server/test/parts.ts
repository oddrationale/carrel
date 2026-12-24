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
  'access-added-bucket': 45,
  'access-added': 44,
  'access-added-files': 41,
  leaving: 32,
  'leaving-files': 29,
  sharing: 28,
  'access-three': 27,
  access: 24,
  effects: 22,
  'access-own': 21,
  'agent-hidden': 20,
  'email-sign-in': 20,
  'access-own-member': 19,
  'agent-told': 19,
  'sign-in': 18,
  'narrate-skill': 16,
  'share-guides': 13,
  'library-catalog': 12,
  'library-lists': 11,
  'agent-names': 10,
  'agent-books': 9,
  invitations: 9,
  'phone-continue': 9,
  'short-ids': 9,
  'study-day': 9,
  'adding-books': 8,
  'ebook-limits': 8,
  mcp: 8,
  'moves-at-once': 8,
  people: 8,
  'seen-by': 8,
  'access-shelves': 7,
  'audio-skills': 7,
  'private-files': 7,
  'api-reads': 6,
  'sign-in-migration': 6,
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
