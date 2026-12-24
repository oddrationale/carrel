import { splitEditions, type BookDetail, type Edition } from '@carrel/client';

export type ReadableBook = Pick<BookDetail, 'id' | 'editions'> &
  Partial<Pick<BookDetail, 'preferred'>>;

/** The ebooks this app can open. */
export const readable = (e: Edition) =>
  e.kind === 'ebook' && (e.format === 'epub' || e.format === 'pdf');

/** What Read opens: the one the server says opens (the reader's pick), else the first EPUB, else the first PDF. */
export function readEdition(book: ReadableBook) {
  const all = splitEditions(book.editions).book.filter(readable);
  return (
    all.find((e) => e.id === book.preferred?.ebook) ??
    all.find((e) => e.format === 'epub') ??
    all[0]
  );
}
