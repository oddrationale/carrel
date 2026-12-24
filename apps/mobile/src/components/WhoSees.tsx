import type { BookSummary, SeenBy } from '@carrel/client';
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
export function useSaysWhoSees(): (book: Pick<BookSummary, 'shared' | 'sharedBy'>) => boolean {
  const home = useHome().data;
  const [{ others }] = useLibraryView();
  // (Without a connection it isn't known who else is there: then as it was.)
  const people = home?.hasOtherPeople ?? others;
  return (book) => people || !!book.shared || !!book.sharedBy;
}

/** Who sees one file, or one thing made from a book: "Everyone", "Only you", "You and Sam". */
export function WhoSees({
  book,
  seen,
}: {
  book: Pick<BookSummary, 'shared' | 'sharedBy'>;
  seen: SeenBy;
}) {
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
