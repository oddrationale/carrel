import { describe, expect, it } from 'vite-plus/test';
import { pickEbook } from '../src/lib/editions';

const edition = (id: string, kind: string, format: string) => ({ id, kind, format, files: [{}] });
const book = (preferred?: { ebook: string }) =>
  ({
    editions: [
      edition('scan', 'ebook', 'pdf'),
      edition('text', 'ebook', 'epub'),
      edition('old', 'ebook', 'mobi'),
      edition('audio', 'audiobook', 'm4b'),
    ],
    preferred,
  }) as unknown as Parameters<typeof pickEbook>[0];

// The book page and the audiobook player both ask this.
describe('the ebook that opens', () => {
  it('is the chosen one, if it can be read here', () => {
    expect(pickEbook(book({ ebook: 'scan' }))?.id).toBe('scan');
    expect(pickEbook(book({ ebook: 'old' }))?.id).toBe('text');
  });

  it('is an EPUB before a PDF', () => {
    expect(pickEbook(book())?.id).toBe('text');
  });
});
