import { readable, readEdition, type BookDetail } from '@carrel/client';
import { router } from 'expo-router';

/**
 * Open a book's EPUB or PDF in the reader. `start` is a JSON locator; `href` + `q` open a search hit;
 * `readAlong` starts reading along (from the reading place, or following the audio). `editionId`
 * opens a particular ebook instead of the one Read opens.
 */
export function openReader(
  book: Pick<BookDetail, 'id' | 'editions'> & Partial<Pick<BookDetail, 'preferred'>>,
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
    ? book.editions.find((e) => e.id === editionId && readable(e))
    : readEdition(book);
  if (!ed) return false;
  router.push({
    pathname: '/reader/[editionId]',
    params: { editionId: ed.id, bookId: book.id, ...params },
  });
  return true;
}
