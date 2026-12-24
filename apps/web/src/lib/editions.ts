import { splitEditions, type BookDetail, type Edition } from '@carrel/shared';

export const readable = (e: Edition) =>
  e.kind === 'ebook' && (e.format === 'epub' || e.format === 'pdf');

/** The ebook that Read opens: the chosen one, else the first EPUB, else the first PDF. */
export function pickEbook(book: BookDetail): Edition | undefined {
  const all = splitEditions(book.editions).book.filter(readable);
  return (
    all.find((e) => e.id === book.preferred?.ebook) ??
    all.find((e) => e.format === 'epub') ??
    all[0]
  );
}
