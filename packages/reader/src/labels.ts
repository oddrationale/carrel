const ROMAN = /^[ivxlcdm]+$/i;
const SMALL = new Set([
  'a',
  'an',
  'and',
  'as',
  'at',
  'but',
  'by',
  'for',
  'in',
  'of',
  'on',
  'or',
  'the',
  'to',
  'with',
]);

const titleCase = (s: string) =>
  s
    .toLowerCase()
    .split(/(\s+|-)/)
    .map((w, i) =>
      i > 0 && SMALL.has(w)
        ? w
        : ROMAN.test(w) && w.length > 1
          ? w.toUpperCase()
          : w.charAt(0).toUpperCase() + w.slice(1),
    )
    .join('');

const isShouting = (s: string) => /[A-Z]/.test(s) && s === s.toUpperCase();

/**
 * Make a TOC label calm and display-ready:
 * "CHAPTER 1. Loomings." → "Chapter 1 · Loomings", "ETYMOLOGY." → "Etymology".
 */
export function prettyLabel(raw: string | undefined | null): string {
  if (!raw) return '';
  let s = raw
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[.:;,]+$/, '')
    .trim();
  const m = s.match(
    /^(chapter|part|book|section|letter|canto|act|volume|vol)\s+([0-9]+|[ivxlcdm]+|[a-z-]+)\s*[.:—–-]?\s+(.+)$/i,
  );
  if (m) {
    const kind = m[1]!.charAt(0).toUpperCase() + m[1]!.slice(1).toLowerCase();
    const num = ROMAN.test(m[2]!)
      ? m[2]!.toUpperCase()
      : isShouting(m[2]!)
        ? titleCase(m[2]!)
        : m[2]!;
    let rest = m[3]!.replace(/[.:;,]+$/, '');
    if (isShouting(rest)) rest = titleCase(rest);
    return `${kind} ${num} · ${rest}`;
  }
  if (isShouting(s)) s = titleCase(s);
  return s;
}
