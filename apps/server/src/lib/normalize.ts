/**
 * Title/author normalization and linking rules (wiki: First-build-plan, "Import and linking details").
 */

/**
 * The most Carrel keeps of what a file says about itself. Real titles and names are far shorter, and a file
 * from anywhere may hold megabytes: the patterns below take the square of the length, on the server's one thread.
 */
export const LONGEST = { title: 500, name: 300, people: 2000, description: 20_000, other: 500 };

/** The start of a text, never ending in half an emoji. */
export const clip = (s: string, max: number): string =>
  s.length > max
    ? s
        .slice(0, max)
        .replace(/[\ud800-\udbff]$/, '')
        .trimEnd()
    : s;

const ARTICLES = /^(the|a|an)\s+/;

export function stripDiacritics(s: string): string {
  return s.normalize('NFKD').replace(/[̀-ͯ]/g, '');
}

/**
 * Normalize a title for linking: lowercase, strip subtitles (after ":" or ";" or ", or"),
 * "(Unabridged)" and similar bracketed notes, punctuation, and leading articles.
 *   "Moby Dick; Or, The Whale" -> "moby dick"
 *   "Moby-Dick (Unabridged)"   -> "moby dick"
 *   "The Adventures of Sherlock Holmes" -> "adventures of sherlock holmes"
 *   "Great Demo! How To Create…" -> "great demo" (a "!" or "?" mid-title starts a subtitle too)
 */
export function normalizeTitle(title: string): string {
  let s = stripDiacritics(clip(title, LONGEST.title)).toLowerCase().trim();
  s = s.replace(/[’‘`]/g, "'");
  // bracketed notes: (Unabridged), [Dramatized], (Version 2), {..}
  s = s.replace(/[([{][^)\]}]*[)\]}]/g, ' ');
  s = s.replace(/\b(unabridged|abridged)\b/g, ' ');
  // subtitles
  s = s.split(/\s*[:;]\s*/)[0] ?? s;
  s = s.replace(/[!?]\s+\S.*$/, '');
  s = s.replace(/,\s*or\s*,?\s+.*$/, '');
  s = s.replace(/\s+-{1,2}\s+.*$/, ''); // "Title -- Subtitle" / "Title - Subtitle"
  s = s.replace(/&/g, ' and ');
  s = s.replace(/'s\b/g, 's');
  s = s.replace(/[^a-z0-9]+/g, ' ').trim();
  s = s.replace(ARTICLES, '');
  return s.replace(/\s+/g, ' ').trim();
}

/**
 * Clean a title for display: drop the "(Unabridged)" note audiobook stores add.
 *   "A Wizard of Earthsea (Unabridged)" -> "A Wizard of Earthsea"
 */
export function cleanTitle(title: string): string {
  const start = clip(title.trimStart(), LONGEST.title);
  const s = start
    .replace(/\s*[([]\s*unabridged\s*[)\]]/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return s || start.trim();
}

const SUFFIX = /^(jr|sr|ii|iii|iv|inc|llc|ltd)\.?$/i;
const DEGREE =
  /^(m\.?d|ph\.?\s?d|psy\.?d|ed\.?d|j\.?d|d\.?o|d\.?d\.?s|m\.?b\.?a|m\.?a|m\.?s|r\.?n|r\.?d|c\.?p\.?a|esq)\.?$/i;
const PARTICLE = /^(van|von|der|den|de|del|della|di|da|dos|la|le|du|ter|ten|st\.?|al|el|bin|ibn)$/i;
/** Known by one name, so "Homer, Robert Fagles" is two people. */
const ONE_NAME =
  /^(homer|plato|sophocles|euripides|aeschylus|aristophanes|aristotle|virgil|ovid|epictetus|dante|voltaire|confucius|laozi|rumi)$/i;
const isInitials = (w: string) => /^(?:\p{Lu}\.?-?){1,3}$/u.test(w);

/**
 * Whether "a, b" is one person written "Last, First" ("Melville, Herman", "Conan Doyle, Arthur") and not
 * two people ("Anna B. Carver, Miles Pennington").
 */
function isLastFirst(a: string, b: string): boolean {
  if (SUFFIX.test(b) || DEGREE.test(b) || ONE_NAME.test(a)) return false;
  const last = a.split(/\s+/).filter((w) => !PARTICLE.test(w));
  const first = b.split(/\s+/);
  if (last.length <= 1) return first.length <= 4;
  return last.length === 2 && !last.some(isInitials) && first.slice(1).every(isInitials);
}

/** "Melville, Herman" -> "Herman Melville" (display form). */
export function displayAuthorName(name: string): string {
  const s = name.trim().replace(/\s+/g, ' ');
  const m = /^([^,]+),\s*([^,]+)$/.exec(s);
  return m && isLastFirst(m[1]!, m[2]!) ? `${m[2]} ${m[1]}` : s;
}

/** "Herman Melville" -> "melville"; "Melville, Herman" -> "melville"; "Arthur Conan Doyle" -> "doyle" */
export function authorSurname(name: string | undefined | null): string {
  if (!name) return '';
  const s = displayAuthorName(
    stripDiacritics(clip(name, LONGEST.people)).replace(/\s*\([^)]*\)\s*/g, ' '),
  )
    // What is left after a comma is a suffix or another person.
    .split(',')[0]!
    .replace(/\b(jr|sr|ii|iii|iv|phd|md)\.?$/i, '')
    .trim();
  return (s.split(/\s+/).pop() ?? s).toLowerCase().replace(/[^a-z0-9]+/g, '');
}

/** Display-name normalization used for de-duplicating authors. */
export function normalizeAuthorName(name: string): string {
  return stripDiacritics(displayAuthorName(name))
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

const NOT_A_PERSON = /^(librivox|unknown|various( artists)?|audiobook)$/i;
/** Listed as an author beside the real one. */
const PUBLISHER = /^(the )?(great courses|teaching company)$/i;
const AFFILIATION = /\b(university|college|institute)\b/i;
/** What someone did, after their name: " - translator", "(foreword)". */
const ROLE =
  /\s+[-–—]\s+([a-z][a-z /]*)$|\s*\(((?:foreword|afterword|introduction|preface|translat|edit|contribut|illustrat|narrat|essay|adapt|author)[^)]*)\)$/;
const MAIN_ROLE = /^(author|writer|narrator|reader|read by)/i;

/**
 * The people in one tag of an audio file or PDF, which holds them all as one text:
 *   "Anna B. Carver, Miles Pennington"                     -> both
 *   "Sophocles, Ivo Johnson - translator"                   -> Sophocles
 *   "Carla Mathis, The Great Courses"                    -> Carla Mathis
 *   "Melville, Herman"                                       -> Herman Melville
 * Translators and writers of forewords are left out, unless they are all there is.
 * `listed`: commas always go between people here (Audible never writes "Last, First").
 */
export function splitPeople(s: string | undefined, opts: { listed?: boolean } = {}): string[] {
  const people: { name: string; main: boolean }[] = [];
  for (const chunk of clip(s ?? '', LONGEST.people).split(/\s*(?:;|\/|&| and )\s*/i)) {
    const parts = chunk
      .split(',')
      .map((x) => x.trim().replace(/\s+/g, ' '))
      .filter(Boolean);
    if (parts.length === 2 && !opts.listed && isLastFirst(parts[0]!, parts[1]!)) {
      people.push({ name: `${parts[1]} ${parts[0]}`, main: true });
      continue;
    }
    const own: typeof people = [];
    for (const part of parts) {
      const before = own[own.length - 1];
      if (DEGREE.test(part)) continue;
      if (SUFFIX.test(part) && before) {
        before.name += ` ${part}`;
        continue;
      }
      const m = ROLE.exec(part);
      const role = m?.[1] ?? m?.[2];
      own.push({
        name: (m ? part.slice(0, m.index) : part).replace(/\s+(ph\.?d|m\.?d)\.?$/i, '').trim(),
        main: !role || MAIN_ROLE.test(role),
      });
    }
    people.push(...own);
  }
  let names = people.filter((p) => p.name && !NOT_A_PERSON.test(p.name));
  for (const keep of [
    (p: (typeof people)[number]) => p.main,
    (p: (typeof people)[number]) => !PUBLISHER.test(p.name),
    (p: (typeof people)[number]) => !AFFILIATION.test(p.name),
  ])
    if (names.some(keep)) names = names.filter(keep);
  return [...new Set(names.map((p) => p.name))];
}

/** "Herman Melville" -> "Melville, Herman" */
export function authorSortName(name: string): string {
  const parts = name.trim().split(/\s+/);
  if (parts.length < 2) return name.trim();
  const last = parts.pop()!;
  return `${last}, ${parts.join(' ')}`;
}

/** "The Odyssey" -> "Odyssey, The" style sort key (lowercase, article moved). */
export function sortTitle(title: string): string {
  const t = title.trim();
  const m = /^(the|a|an)\s+(.+)$/i.exec(t);
  return m ? `${m[2]}, ${m[1]}` : t;
}

export interface BookKey {
  normTitle: string;
  normAuthor: string;
}

export function bookKey(title: string, firstAuthor?: string | null): BookKey {
  return { normTitle: normalizeTitle(title), normAuthor: authorSurname(firstAuthor) };
}

/** A whole title for comparing, subtitle included: "The Tao of Seneca: Volume 2" -> "tao of seneca volume 2". */
function wholeTitle(title: string): string {
  return stripDiacritics(clip(title, LONGEST.title))
    .toLowerCase()
    .replace(/[([{][^)\]}]*[)\]}]/g, ' ')
    .replace(/\b(unabridged|abridged)\b/g, ' ')
    .replace(/&/g, ' and ')
    .replace(/[’‘`']s\b/g, 's')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(ARTICLES, '');
}

const NUMBER_WORDS =
  'one two three four five six seven eight nine ten first second third fourth fifth sixth seventh eighth ninth tenth ii iii iv vi vii viii ix'.split(
    ' ',
  );
/** The numbers in a title, which tell volumes, lessons and editions apart. */
const numbersIn = (s: string) =>
  s
    .split(' ')
    .flatMap(
      (w) => /\d+/.exec(w)?.[0].replace(/^0+(?=\d)/, '') ?? (NUMBER_WORDS.includes(w) ? w : []),
    )
    .sort()
    .join(' ');

/**
 * Whether two titles with the same main part have subtitles that say they are different books:
 * "Volume 1" and "Volume 2", or "Oak Edition" and "Delta Edition". A missing subtitle says nothing
 * (stores often leave it out), and small differences in wording don't count.
 */
export function subtitlesDiffer(a: string, b: string): boolean {
  const sub = (t: string) => {
    const main = normalizeTitle(t);
    const whole = wholeTitle(t);
    return whole.startsWith(main) ? whole.slice(main.length).trim() : '';
  };
  const [x, y] = [sub(a), sub(b)];
  if (!x || !y || x === y) return false;
  const [m, n] = [numbersIn(x), numbersIn(y)];
  if (m && n && m !== n) return true;
  const [p, q] = [new Set(x.split(' ')), new Set(y.split(' '))];
  const shared = [...p].filter((w) => q.has(w)).length;
  // One may only add to the other ("…: Third Edition"); otherwise most words must be the same.
  if (shared === Math.min(p.size, q.size)) return false;
  return shared / (p.size + q.size - shared) < 0.7;
}

/** Linking decision for one imported unit. */
export type LinkDecision =
  | { type: 'same'; bookId: string }
  | { type: 'uncertain'; candidateBookId: string; similarity: number }
  | { type: 'new' };

export interface LinkCandidate {
  bookId: string;
  normTitle: string;
  normAuthor: string;
  /** pg_trgm similarity between normalized titles */
  similarity: number;
  /** The book's title as shown, to compare subtitles */
  title?: string;
  /** Formats the book has (epub, pdf, m4b…) */
  formats?: string[];
}

export const FUZZY_THRESHOLD = 0.6;

/**
 * Exact normalized title + first-author surname -> same book, unless the subtitles say otherwise: then a
 * separate book, flagged as uncertain when it could still be that book's other format.
 * Title-only fuzzy match (similarity > 0.6) -> separate book, flagged as uncertain.
 * A missing author on either side still links on an exact title when the other side has no author.
 */
export function decideLink(
  key: BookKey,
  candidates: LinkCandidate[],
  unit: { title?: string; format?: string } = {},
): LinkDecision {
  if (!key.normTitle) return { type: 'new' };
  const differs = (c: LinkCandidate) =>
    !!unit.title && !!c.title && subtitlesDiffer(unit.title, c.title);
  const exact = candidates.filter(
    (c) => c.normTitle === key.normTitle && c.normAuthor === key.normAuthor && !differs(c),
  );
  const whole = unit.title ? wholeTitle(unit.title) : '';
  const same = exact.find((c) => c.title && wholeTitle(c.title) === whole) ?? exact[0];
  if (same) return { type: 'same', bookId: same.bookId };
  let best: LinkCandidate | undefined;
  for (const c of candidates) {
    // "Lesson 1" and "Lesson 2" are close in spelling only.
    if (numbersIn(c.normTitle) !== numbersIn(key.normTitle)) continue;
    // Two EPUBs with different subtitles are two books, not a match to ask about.
    if (differs(c) && unit.format && c.formats?.includes(unit.format)) continue;
    const sim = c.normTitle === key.normTitle ? 1 : c.similarity;
    if (sim > FUZZY_THRESHOLD && (!best || sim > best.similarity)) best = { ...c, similarity: sim };
  }
  if (best) return { type: 'uncertain', candidateBookId: best.bookId, similarity: best.similarity };
  return { type: 'new' };
}

/** JS port of pg_trgm similarity (used by tests and as a fallback). */
export function trigramSimilarity(a: string, b: string): number {
  const grams = (s: string) => {
    const set = new Set<string>();
    for (const word of s
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter(Boolean)) {
      const w = `  ${word} `;
      for (let i = 0; i < w.length - 2; i++) set.add(w.slice(i, i + 3));
    }
    return set;
  };
  const ga = grams(a);
  const gb = grams(b);
  if (!ga.size || !gb.size) return 0;
  let shared = 0;
  for (const g of ga) if (gb.has(g)) shared++;
  return shared / (ga.size + gb.size - shared);
}

// Placeholder palette from the prototype (background, ink).
export const COVER_PALETTE: ReadonlyArray<readonly [string, string]> = [
  ['#1f3a4d', '#f2efe6'],
  ['#b4532a', '#fff6ea'],
  ['#f1efe9', '#1d1d1b'],
  ['#c9d6cf', '#23332c'],
  ['#2d2a26', '#e9dcc4'],
  ['#e8d3c7', '#5a2a1f'],
];

function fnv1a(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

export function coverColors(title: string): { color: string; ink: string } {
  const [color, ink] = COVER_PALETTE[fnv1a(normalizeTitle(title) || title) % COVER_PALETTE.length]!;
  return { color, ink };
}

/** Bytes a file system takes for one name (255), less what Carrel puts after a title: " [<book id>]". */
const SEGMENT_BYTES = 200;

/** Safe single path segment for library folders. */
export function safeSegment(s: string, max = 80): string {
  const cleaned = stripDiacritics(clip(s, 1000))
    // oxlint-disable-next-line no-control-regex -- control characters can't go in file names
    .replace(/[/\\:*?"<>|\x00-\x1f]/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[. ]+/, '');
  let cut = clip(cleaned, max).trim();
  // Letters outside the Latin alphabet take up to four bytes each.
  while (Buffer.byteLength(cut) > SEGMENT_BYTES) cut = clip(cut, cut.length - 1);
  return cut || 'Unknown';
}

/** Natural sort compare: "2.mp3" < "10.mp3". */
export const naturalCompare = new Intl.Collator('en', { numeric: true, sensitivity: 'base' })
  .compare;
