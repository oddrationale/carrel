import { bookSeenBy, inWords, type Answer, type BookSummary, type SeenBy } from '@carrel/client';
import { View } from 'react-native';

import { useHome } from '@/api/library';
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

interface Seen {
  book: Book & Answer;
  seen: SeenBy;
  /** What says so together with the book, if that is another answer: on a page of its own, which always says it. */
  by?: Answer;
  /** It can't be seen by others, whatever is changed. */
  always?: boolean;
}

/** Who sees it and how sure that is, or nothing where the book says the same above it. */
export function useSeenLine({ book, seen, by, always }: Seen) {
  const says = useSaysWhoSees();
  const known = useHowSure()(book.id, by ? [book, by] : [book]);
  if (!says(book) || (!by && known !== 'unknown' && seen.who === bookSeenBy(book).who)) return null;
  const sure = always ? 'now' : known;
  return { label: inWords(seen.label, sure), alone: seen.who === 'you' && sure !== 'unknown' };
}

/** Who sees one file, or one thing made from a book: "Everyone", "Only you", "You and Sam". */
export function WhoSees(props: Seen) {
  const { colors } = useTheme();
  const line = useSeenLine(props);
  if (!line) return null;
  return (
    <View
      accessible
      accessibilityLabel={`Seen by: ${line.label}`}
      className="flex-row items-center gap-1.5 pt-0.5"
    >
      <Icon name={line.alone ? 'lock' : 'people'} size={15} color={colors['text-muted']} />
      <Text variant="caption" muted>
        {line.label}
      </Text>
    </View>
  );
}
