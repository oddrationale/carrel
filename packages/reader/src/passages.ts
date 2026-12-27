/** Finding the text of a highlight again in another file of the same book. */
import type { Passage } from './types.js';

/** How many letters have to be the same, around it too, before a short passage counts as found. */
const ENOUGH = 20;
const NO_LETTER = /[^\p{L}\p{N}]/gu;
const SIGN = /[^\p{L}\p{N}\s]/u;

/**
 * Only the letters and digits, which are the same in every file: quotes, dashes, spaces, hyphens at the end of a line
 * and ligatures aren't. `at`: where each of them is in the text.
 */
function lettersOf(text: string) {
  const at: number[] = [];
  let letters = '';
  let i = 0;
  for (const char of text) {
    const kept = char.normalize('NFKD').toLowerCase().replace(NO_LETTER, '');
    for (let n = 0; n < kept.length; n++) at.push(i);
    letters += kept;
    i += char.length;
  }
  return { letters, at };
}

/** How many letters are the same, from one end of `b` on. */
function same(a: string, i: number, b: string, step: 1 | -1) {
  let n = 0;
  while (n < b.length && a[i + n * step] === b.at(step > 0 ? n : -1 - n)) n++;
  return n;
}

export interface FoundPassage {
  part: number;
  from: number;
  to: number;
}

/**
 * Where these passages are, by their ID. The book comes in parts (sections or pages), and each passage is inside one.
 * Between equal passages, the words around them decide, and then how far through the book they are.
 */
export async function findPassages(
  wanted: Passage[],
  parts: number,
  textOf: (part: number) => Promise<string>,
  fractionAt: (part: number, through: number) => number,
): Promise<Map<string, FoundPassage>> {
  const found = new Map<string, FoundPassage>();
  let open = wanted.map(({ id, text, before, after, fraction }) => ({
    id,
    fraction,
    text: text ?? '',
    letters: lettersOf(text ?? '').letters,
    before: lettersOf(before ?? '').letters,
    after: lettersOf(after ?? '').letters,
    around: -1,
    off: 0,
  }));
  open = open.filter((p) => p.letters);
  for (let part = 0; part < parts && open.length; part++) {
    const text = await textOf(part);
    const { letters, at } = lettersOf(text);
    for (const p of open) {
      const { length } = p.letters;
      const most = p.before.length + p.after.length;
      for (let i = letters.indexOf(p.letters); i >= 0; i = letters.indexOf(p.letters, i + 1)) {
        const around = same(letters, i - 1, p.before, -1) + same(letters, i + length, p.after, 1);
        if (length + around < Math.min(ENOUGH, length + most)) continue;
        const off = Math.abs(fractionAt(part, at[i]! / text.length) - p.fraction);
        if (around < p.around || (around === p.around && off >= p.off)) continue;
        Object.assign(p, { around, off });
        found.set(p.id, { part, ...withSigns(text, at[i]!, at[i + length - 1]! + 1, p.text) });
      }
    }
    // (Until nothing that follows can be more alike, or nearer to where it was.)
    open = open.filter(
      (p) =>
        p.around < p.before.length + p.after.length || fractionAt(part, 1) < p.fraction + p.off,
    );
  }
  return found;
}

/** With the quotes or the full stop that the passage began or ended with, whatever they look like here. */
function withSigns(text: string, from: number, to: number, passage: string) {
  let ahead = /^[^\p{L}\p{N}\s]*/u.exec(passage)![0].length;
  let behind = /[^\p{L}\p{N}\s]*$/u.exec(passage)![0].length;
  while (ahead-- > 0 && from > 0 && SIGN.test(text[from - 1]!)) from--;
  while (behind-- > 0 && to < text.length && SIGN.test(text[to]!)) to++;
  return { from, to };
}
