import { describe, expect, it } from 'vite-plus/test';
import { ownPath } from '../src/lib/redirect';

const ORIGIN = 'https://books.example.com';

describe('ownPath', () => {
  it('keeps pages of ours, with their search and anchor', () => {
    for (const to of ['/', '/books/1', '/connect?request=a%2Fb', '/read/1?cfi=x#y'])
      expect(ownPath(to, ORIGIN)).toBe(to);
  });
  it('goes to the library instead of anywhere else', () => {
    for (const to of [
      undefined,
      '',
      'https://other.test/',
      '//other.test',
      '/\\other.test',
      '/\t/other.test',
      '/.//other.test',
      '/x/..//other.test',
      'javascript:alert(1)',
      ' //other.test',
      'books',
    ])
      expect(ownPath(to, ORIGIN), String(to)).toBe('/');
  });
});
