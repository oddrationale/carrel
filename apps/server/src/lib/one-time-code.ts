/**
 * Codes people type or open as a link: 12 characters (60 bits), so they can't be guessed. Without I, L, O
 * and U, which are easily taken for others; typed anyway, they count as what they look like.
 */
import { randomBytes } from 'node:crypto';

const LETTERS = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const LENGTH = 12;

/** ABCD-EFGH-JKMN */
export function newCode(): string {
  const plain = Array.from(randomBytes(LENGTH), (b) => LETTERS[b % 32]).join('');
  return plain.match(/.{4}/g)!.join('-');
}

/** A code as it was made, from how someone typed it. */
export const readCode = (typed: string): string =>
  typed
    .toUpperCase()
    .replace(/[^0-9A-Z]/g, '')
    .replace(/O/g, '0')
    .replace(/[IL]/g, '1');
