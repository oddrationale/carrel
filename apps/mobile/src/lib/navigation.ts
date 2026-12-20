import type { BookDetail } from '@carrel/client';
import { router } from 'expo-router';

/**
 * Open a book's EPUB in the reader. `start` is a JSON locator; `href` + `q` open a search hit;
 * `readAlong` starts reading along (from the reading place, or following the audio).
 */
export function openReader(
  book: Pick<BookDetail, 'id' | 'editions'>,
  extra: { start?: string; href?: string; q?: string; readAlong?: 'reading' | 'audio' } = {},
) {
  const ed = book.editions.find((e) => e.kind === 'ebook' && e.format === 'epub');
  if (!ed) return false;
  router.push({
    pathname: '/reader/[editionId]',
    params: { editionId: ed.id, bookId: book.id, ...extra },
  });
  return true;
}
