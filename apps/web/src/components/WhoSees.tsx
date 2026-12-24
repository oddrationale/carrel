import { useQuery } from '@tanstack/react-query';
import { Lock, Users } from 'lucide-react';
import type { BookSummary, SeenBy } from '@carrel/shared';
import { libraryHomeOptions } from '../lib/library-queries';

/**
 * Who sees one file or one thing made from a book. Nothing on a server with nobody else, where there is nothing
 * to tell apart.
 */
export function WhoSees({ book, seen }: { book: Pick<BookSummary, 'shared'>; seen: SeenBy }) {
  const home = useQuery(libraryHomeOptions).data;
  if (!home || (home.hasOtherPeople === false && !book.shared)) return null;
  const Icon = seen.who === 'you' ? Lock : Users;
  return (
    <span
      className="inline-flex items-center gap-1.5 text-caption text-text-muted"
      data-testid="seen-by"
    >
      <Icon size={16} strokeWidth={1.75} className="flex-none" aria-hidden />
      <span className="sr-only">Seen by: </span>
      {seen.label}
    </span>
  );
}
