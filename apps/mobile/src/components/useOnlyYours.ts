import { useLibraryLists } from '@/api/library';
import { isOnlyYours } from '@/lib/in-lists';
import { useHowSure } from '@/offline/hooks';

/** Whether a list can say of a book that only they see it, by the newest that is known of it. */
export function useOnlyYours(): (bookId: string) => boolean {
  const { state } = useLibraryLists();
  const howSure = useHowSure();
  return (id) => isOnlyYours(state, howSure, id);
}
