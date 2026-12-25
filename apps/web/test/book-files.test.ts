import {
  copyWords,
  fileGroups,
  fileLabel,
  fileMoves,
  readEdition,
  type BookDetail,
} from '@carrel/shared';
import { describe, expect, it } from 'vite-plus/test';

const file = (id: string, format: string, over: object = {}) => ({
  id,
  kind: format === 'm4b' ? 'audiobook' : 'ebook',
  format,
  title: id,
  narrators: [],
  files: [{ name: `${id}.${format}` }],
  ...over,
});
const book = (editions: object[], over: object = {}) =>
  ({ id: 'b', editions, ...over }) as unknown as BookDetail;

describe('what Read opens', () => {
  const all = [file('scan', 'pdf'), file('text', 'epub'), file('old', 'mobi'), file('a', 'm4b')];

  it('is an EPUB before a PDF, and nothing that can’t be opened', () => {
    expect(readEdition(book(all))?.id).toBe('text');
    expect(readEdition(book([file('scan', 'pdf')]))?.id).toBe('scan');
    expect(readEdition(book([file('old', 'mobi')]))).toBeUndefined();
  });

  it('is the chosen one, if it can be opened here', () => {
    expect(readEdition(book(all, { preferred: { ebook: 'scan' } }))?.id).toBe('scan');
    expect(readEdition(book(all, { preferred: { ebook: 'old' } }))?.id).toBe('text');
  });
});

describe('the files of a book', () => {
  const workbook = file('workbook', 'pdf', { extent: 'companion' });

  it('are listed by what they are, with a choice only where two can be opened', () => {
    const { editions } = book([file('text', 'epub'), file('old', 'mobi'), workbook]);
    expect(fileGroups(editions).map((g) => [g.title, g.files.length, g.choice])).toEqual([
      ['Ebook', 2, false],
      ['Study', 1, false],
    ]);
    const two = book([file('text', 'epub'), file('scan', 'pdf')]);
    expect(fileGroups(two.editions)[0]!.choice).toBe(true);
    expect(fileLabel(two.editions[0]!, two.editions)).toBe('EPUB');
    const twins = book([file('one', 'epub'), file('two', 'epub')]).editions;
    expect(fileLabel(twins[1]!, twins)).toBe('EPUB · two.epub');
  });

  it('can go where they fit, by whoever may change them', () => {
    const to = (b: BookDetail, i: number) => fileMoves(b, b.editions[i]!).map((m) => m.to);
    // The last file of the book itself stays with it.
    const one = book([file('text', 'epub'), workbook]);
    expect(to(one, 0)).toEqual(['new']);
    expect(to(one, 1)).toEqual(['book', 'new']);
    expect(to(book([file('text', 'epub'), file('a', 'm4b')]), 1)).toEqual(['study', 'new']);
    expect(to(book([file('text', 'epub')]), 0)).toEqual([]);
    expect(to(book(one.editions, { sharedBy: { name: 'Sam' } }), 1)).toEqual([]);
  });

  it('names the second copy that goes and those that stay, or says why there is nothing to delete', () => {
    const size = { sizeBytes: 2 * 1024 * 1024 };
    const copies = [file('one', 'epub', size), file('two', 'epub', size)];
    const others = [file('scan', 'pdf', size), file('hers', 'epub', { ...size, addedBy: {} })];
    expect(copyWords(book([...copies, ...others]), 'two')).toEqual({
      lines: ['Delete: two.epub (2 MB).', 'Keep: one.epub (2 MB).'],
    });
    expect(copyWords(book([copies[1]!, ...others]), 'two')).toHaveProperty('unavailable');
    expect(copyWords(book([copies[0]!]), 'two')).toEqual({
      unavailable: 'This copy is no longer in this book.',
    });
  });
});
