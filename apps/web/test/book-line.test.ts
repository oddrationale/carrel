import { describe, expect, it } from 'vite-plus/test';
import {
  bookFactsLine,
  FORMAT_ORDER,
  volumeLabel,
  type BookFormat,
  type BookSummary,
} from '@carrel/shared';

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
