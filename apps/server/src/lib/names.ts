/**
 * What someone called something, on one line and not too long: it may come from a file or another person, and could
 * otherwise look like the server's own words. Without control characters, line breaks, and marks that turn or hide text.
 */
export const plain = (s: string, most = 200): string => {
  const one = s
    .replace(/[\p{Cc}\p{Zl}\p{Zp}\s]+/gu, ' ')
    .replace(/[\u200B\u200E\u200F\u202A-\u202E\u2060-\u2069\uFEFF\u{E0000}-\u{E007F}]/gu, '')
    .trim();
  // (Not through the middle of an emoji.)
  return one.length > most ? `${one.slice(0, most - 1).replace(/[\uD800-\uDBFF]$/, '')}…` : one;
};
/** The same, for between quotes: none of its own can end them early. For every name in a message too. */
export const inQuotes = (s: string): string => plain(s).replace(/[“”„‟"]/g, "'");
/** The same, however long: for what somebody wrote to be read. */
export const wholeInQuotes = (s: string): string => plain(s, Infinity).replace(/[“”„‟"]/g, "'");
/** The same for all that is written in some facts, before words are made from them. (Ids and such stay as they are.) */
export const cleanNames = <T>(facts: T): T =>
  (typeof facts === 'string'
    ? inQuotes(facts)
    : Array.isArray(facts)
      ? facts.map(cleanNames)
      : facts && typeof facts === 'object'
        ? Object.fromEntries(Object.entries(facts).map(([k, v]) => [k, cleanNames(v)]))
        : facts) as T;
