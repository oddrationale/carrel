/** Finding words in the text of a page: what people type is rarely what the file has, letter for letter. */
import type { SearchHit } from '../types.js';

/** A hyphen (with the end of its line), white space, or one letter or sign. */
const PIECES = /[-\u00ad\u2010-\u2013](?:\s*\n\s*)?|\s+|./gsu;

/**
 * The text as it is compared: no capitals, accents or hyphens, the parts of joined letters, straight quotes, and a
 * space for the end of a line. `from` and `to`: where each of its letters is in `raw`.
 */
export function fold(raw: string) {
  let text = '';
  const from: number[] = [];
  const to: number[] = [];
  for (const { 0: piece, index } of raw.matchAll(PIECES)) {
    const end = index + piece.length;
    let kept = '';
    if (!piece.trim()) kept = text.endsWith(' ') ? '' : ' ';
    else if (!/^[-\u00ad\u2010-\u2013]/.test(piece)) {
      kept = piece.normalize('NFKD').toLowerCase().replace(/\p{M}/gu, '');
      kept = kept.replace(/[‘’]/, "'").replace(/[“”]/, '"');
      // (An accent of its own belongs to the letter before it.)
      if (!kept && to.length) to[to.length - 1] = end;
    }
    for (let n = 0; n < kept.length; n++) {
      from.push(index);
      to.push(end);
    }
    text += kept;
  }
  return { text, from, to };
}

const AROUND = 50;
/** Enough of the text for that, with white space. Not all of it: a page can have thousands of matches. */
const NEAR = 4 * AROUND;

/** As one would write it on one line. */
const oneLine = (raw: string) => raw.replace(/[-\u00ad\u2010]\n/g, '').replace(/\s+/g, ' ');

/** Where `wanted` (folded) is in the text of a page, with the words around it. */
export function* findIn(raw: string, wanted: string) {
  const { text, from, to } = fold(raw);
  for (let i = text.indexOf(wanted); i >= 0; i = text.indexOf(wanted, i + wanted.length)) {
    const [start, end] = [from[i]!, to[i + wanted.length - 1]!];
    const pre = oneLine(raw.slice(Math.max(0, start - NEAR), start)).trimStart();
    const match = oneLine(raw.slice(start, end));
    const post = oneLine(raw.slice(end, end + NEAR)).trimEnd();
    const words: Pick<SearchHit, 'pre' | 'match' | 'post'> = {
      pre: start > NEAR || pre.length > AROUND ? `…${pre.slice(-AROUND)}` : pre,
      match,
      post: raw.length > end + NEAR || post.length > AROUND ? `${post.slice(0, AROUND)}…` : post,
    };
    yield { start, end, ...words };
  }
}
