import { describe, expect, it } from 'vite-plus/test';
import { readEdition } from '../../mobile/src/lib/read-edition';

const ebook = (id: string, format: string) => ({ id, kind: 'ebook', format, title: id, files: [] });
const book = (editions: object[], preferred?: { ebook: string }) =>
  ({ id: 'b', editions, preferred }) as unknown as Parameters<typeof readEdition>[0];

describe('what Read opens on Android', () => {
  it('opens a PDF, but an EPUB first', () => {
    expect(readEdition(book([ebook('scan', 'pdf')]))?.id).toBe('scan');
    expect(readEdition(book([ebook('scan', 'pdf'), ebook('text', 'epub')]))?.id).toBe('text');
    expect(readEdition(book([ebook('old', 'mobi')]))).toBeUndefined();
  });

  it('opens what the server says, if this app can', () => {
    const both = [ebook('text', 'epub'), ebook('scan', 'pdf'), ebook('old', 'mobi')];
    expect(readEdition(book(both, { ebook: 'scan' }))?.id).toBe('scan');
    expect(readEdition(book(both, { ebook: 'old' }))?.id).toBe('text');
  });
});
