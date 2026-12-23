import { splitEditions, type BookDetail } from '@carrel/client';
import { router } from 'expo-router';

type ReadableBook = Pick<BookDetail, 'id' | 'editions'> & Partial<Pick<BookDetail, 'preferred'>>;

/** The EPUB that Read opens: the one the server says opens (the owner's pick), else the first EPUB. */
export function readEdition(book: ReadableBook) {
  const epubs = splitEditions(book.editions).book.filter(
    (e) => e.kind === 'ebook' && e.format === 'epub',
  );
  return epubs.find((e) => e.id === book.preferred?.ebook) ?? epubs[0];
}

/**
 * Open a book's EPUB in the reader. `start` is a JSON locator; `href` + `q` open a search hit;
 * `readAlong` starts reading along (from the reading place, or following the audio). `editionId`
 * opens a particular EPUB instead of the one Read opens.
 */
export function openReader(
  book: ReadableBook,
  extra: {
    start?: string;
    href?: string;
    q?: string;
    readAlong?: 'reading' | 'audio';
    editionId?: string;
  } = {},
) {
  const { editionId, ...params } = extra;
  const ed = editionId
    ? book.editions.find((e) => e.id === editionId && e.kind === 'ebook' && e.format === 'epub')
    : readEdition(book);
  if (!ed) return false;
  router.push({
    pathname: '/reader/[editionId]',
    params: { editionId: ed.id, bookId: book.id, ...params },
  });
  return true;
}
