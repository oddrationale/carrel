import { describe, expect, it } from 'vite-plus/test';
import {
  bookFactsLine,
  FORMAT_ORDER,
  volumeLabel,
  type BookFormat,
  type BookSummary,
} from '@carrel/shared';
import { rowLines } from '../../mobile/src/lib/book-row';

const book = (formats: BookFormat[] | undefined, more: Partial<BookSummary> = {}): BookSummary => ({
  id: 'b',
  title: 'Currents',
  sortTitle: 'Currents',
  authors: [],
  coverColor: '#1f3a4d',
  hasEbook: true,
  hasAudiobook: false,
  addedAt: '2026-01-01T00:00:00.000Z',
  needsLook: false,
  ...(formats ? { formats } : {}),
  ...more,
});
const all = { formats: FORMAT_ORDER, audience: true };

describe('the short line of a book in a list', () => {
  it('says what it has, always in the same order, and who sees it', () => {
    expect(bookFactsLine(book(['audiobook', 'ebook'], { shared: true }), all)).toBe(
      'Ebook · Audiobook · Everyone',
    );
    expect(bookFactsLine(book(['readalong', 'pdf']), all)).toBe('PDF · Read along · Only you');
    const from = { shared: true, sharedBy: { id: 's', name: 'Sam' } };
    expect(bookFactsLine(book(['ebook'], from), all)).toBe('Ebook · From Sam');
  });

  it('never says of a shared book that everyone sees all of it when they don’t', () => {
    expect(bookFactsLine(book(['ebook'], { shared: true, onlyYou: 2 }), all)).toBe(
      'Ebook · Everyone · 2 files: only you see them',
    );
  });

  it('says how far they are, and never 0 once they have begun', () => {
    const line = (fraction?: number) =>
      bookFactsLine(book(['ebook'], { shared: true, onlyYou: 1 }), all, fraction);
    expect(line(0.424)).toBe('Ebook · Everyone · 42% · 1 file: only you see it');
    expect(line(0.001)).toContain(' · 1% · ');
    expect(line(0)).toContain(' · 0% · ');
    expect(line()).toBe('Ebook · Everyone · 1 file: only you see it');
  });

  it('leaves out who sees it where nobody else is, and what isn’t known', () => {
    expect(bookFactsLine(book(['ebook']), { formats: ['ebook'], audience: false })).toBe('Ebook');
    expect(bookFactsLine(book(undefined), { formats: undefined, audience: false })).toBe('');
  });

  it('names the volume of a series', () => {
    expect(volumeLabel({ series: { index: 2 } })).toBe('Book 2');
    expect(volumeLabel({ series: { index: 1.5 } })).toBe('Book 1.5');
    expect(volumeLabel({ series: {} })).toBeUndefined();
    expect(volumeLabel({})).toBeUndefined();
  });
});

describe('the lines of a book in the Android app’s lists', () => {
  const shared = book(['ebook'], {
    authors: [{ id: 'a', name: 'R. Example' }],
    shared: true,
    sharedBy: { id: 's', name: 'Sam' },
    series: { name: 'Tides', index: 2 },
  });

  it('says who shares a book, whatever else is said of it', () => {
    expect(rowLines(shared, {})).toEqual(['R. Example · Shared by Sam']);
    expect(rowLines(shared, { series: true })).toEqual([
      'R. Example · Shared by Sam',
      'Tides · Book 2',
    ]);
    const facts = bookFactsLine(shared, all);
    expect(rowLines(shared, { facts, volume: true })).toEqual([
      'Book 2 · R. Example',
      'Ebook · From Sam',
    ]);
  });

  it('leaves no empty line for a book without an author', () => {
    expect(rowLines(book(['ebook']), { facts: 'Ebook' })).toEqual(['Ebook']);
    expect(rowLines(book(['ebook']), {})).toEqual([]);
  });

  it('says only the caption where there is one', () => {
    expect(rowLines(shared, { caption: 'On this phone', facts: 'Ebook' })).toEqual([
      'On this phone',
    ]);
  });
});
