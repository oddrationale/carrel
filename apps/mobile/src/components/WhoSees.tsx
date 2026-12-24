import { editionAddedLine, type BookSummary, type Edition, type SeenBy } from '@carrel/client';
import { View } from 'react-native';

import { useHome } from '@/api/library';
import { inWords, type Answer, type Sure } from '@/offline/heard';
import { useHowSure, useLibraryView } from '@/offline/hooks';
import { useTheme } from '@/theme/ThemeProvider';

import { Icon } from './Icon';
import { Text } from './Text';

/**
 * Whether it says something here who sees a book and what is in it. Not where nobody else is, nor on a server from
 * before level 7, which can't share.
 */
export function useSaysWhoSees(): (book: Book) => boolean {
  const home = useHome().data;
  const [{ others }] = useLibraryView();
  // (Without a connection it isn't known who else is there: then as it was.)
  const people = home?.hasOtherPeople ?? others;
  return (book) => people || !!book.shared || !!book.sharedBy;
}

type Book = Pick<BookSummary, 'shared' | 'sharedBy'>;

/**
 * How a file got onto a book. (Who sees it stands under that. Only when it is sure how it is now does this say that
 * someone hid it.)
 */
export const addedLine = (book: Book, file: Edition, sure: Sure): string | undefined =>
  sure === 'now'
    ? file.hidden && !file.addedBy
      ? undefined
      : editionAddedLine(book, file)
    : file.addedBy
      ? `Added by ${file.addedBy.name}`
      : file.yours
        ? 'You added this'
        : undefined;

/** Who sees one file, or one thing made from a book: "Everyone", "Only you", "You and Sam", and how sure that is. */
export function WhoSees({
  book,
  seen,
  by,
  always,
}: {
  book: Book & Answer;
  seen: SeenBy;
  /** What says so together with the book, if that is another answer. */
  by?: Answer;
  /** It can't be seen by others, whatever is changed. */
  always?: boolean;
}) {
  const { colors } = useTheme();
  const says = useSaysWhoSees();
  const howSure = useHowSure();
  if (!says(book)) return null;
  const sure = always ? 'now' : howSure(book.id, by ? [book, by] : [book]);
  const label = inWords(seen.label, sure);
  return (
    <View
      accessible
      accessibilityLabel={`Seen by: ${label}`}
      className="flex-row items-center gap-1.5 pt-0.5"
    >
      <Icon
        name={seen.who === 'you' && sure !== 'unknown' ? 'lock' : 'people'}
        size={15}
        color={colors['text-muted']}
      />
      <Text variant="caption" muted>
        {label}
      </Text>
    </View>
  );
}
