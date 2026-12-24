import { useQuery } from '@tanstack/react-query';
import { inWords, type Answer } from '@carrel/client';
import { Lock, Users } from 'lucide-react';
import type { BookSummary, SeenBy } from '@carrel/shared';
import { useHowSure } from '../lib/how-sure';
import { libraryHomeOptions } from '../lib/library-queries';

/**
 * Who sees one file or one thing made from a book, and how sure that is. Nothing on a server with nobody else, where
 * there is nothing to tell apart.
 */
export function WhoSees({
  book,
  seen,
  by,
  always,
}: {
  book: Pick<BookSummary, 'shared'> & Answer;
  seen: SeenBy;
  /** What says so together with the book, if that is another answer. */
  by?: Answer;
  /** It can't be seen by others, whatever is changed. */
  always?: boolean;
}) {
  const home = useQuery(libraryHomeOptions).data;
  const howSure = useHowSure();
  if (!home || (home.hasOtherPeople === false && !book.shared)) return null;
  const sure = always ? 'now' : howSure(book.id, by ? [book, by] : [book]);
  const Icon = seen.who === 'you' && sure !== 'unknown' ? Lock : Users;
  return (
    <span
      className="inline-flex items-center gap-1.5 text-caption text-text-muted"
      data-testid="seen-by"
    >
      <Icon size={16} strokeWidth={1.75} className="flex-none" aria-hidden />
      <span className="sr-only">Seen by: </span>
      {inWords(seen.label, sure)}
    </span>
  );
}
