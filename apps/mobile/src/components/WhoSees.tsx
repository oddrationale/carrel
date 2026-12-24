import {
  derivedSeenBy,
  editionAddedLine,
  editionSeenBy,
  isUnsure,
  type BookSummary,
  type DerivedItem,
  type Edition,
  type SeenBy,
} from '@carrel/client';
import { View } from 'react-native';

import { useHome } from '@/api/library';
import { useLibraryView } from '@/offline/hooks';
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

/** A change was sent, and no answer came. It is never said then that only they see it. */
const NOT_KNOWN = { who: 'unsure', label: 'Not known until your server answers' } as const;
type Seen = SeenBy | typeof NOT_KNOWN;

export const fileSeenBy = (book: Book, file: Edition): Seen =>
  isUnsure(file) ? NOT_KNOWN : editionSeenBy(book, file);
export const itemSeenBy = (book: Book, item: DerivedItem): Seen =>
  isUnsure(item) ? NOT_KNOWN : derivedSeenBy(book, item);

/** How a file got onto a book. (Who sees it stands under that. And whether it's hidden may not be known.) */
export const addedLine = (book: Book, file: Edition): string | undefined =>
  isUnsure(file)
    ? file.addedBy && `Added by ${file.addedBy.name}`
    : file.hidden && !file.addedBy
      ? undefined
      : editionAddedLine(book, file);

/** Who sees one file, or one thing made from a book: "Everyone", "Only you", "You and Sam". */
export function WhoSees({ book, seen }: { book: Book; seen: Seen }) {
  const { colors } = useTheme();
  const says = useSaysWhoSees();
  if (!says(book)) return null;
  return (
    <View
      accessible
      accessibilityLabel={`Seen by: ${seen.label}`}
      className="flex-row items-center gap-1.5 pt-0.5"
    >
      <Icon name={seen.who === 'you' ? 'lock' : 'people'} size={15} color={colors['text-muted']} />
      <Text variant="caption" muted>
        {seen.label}
      </Text>
    </View>
  );
}
