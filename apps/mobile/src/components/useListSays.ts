import type { BookSummary } from '@carrel/client';

import { useLibraryLists } from '@/api/library';
import { useHowSure } from '@/offline/hooks';

/** Whether a list can say who sees a book. It has no room for how sure that is, so otherwise it says nothing. */
export function useListSays(): (book: Pick<BookSummary, 'id'>) => boolean {
  const { heard } = useLibraryLists().state;
  const howSure = useHowSure();
  return ({ id }) => howSure(id, [{ id: 'library', heard }]) === 'now';
}
