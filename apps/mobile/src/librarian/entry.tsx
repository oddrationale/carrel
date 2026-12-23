import { router } from 'expo-router';
import { Pressable, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useSettings } from '@/api/queries';
import { IconButton } from '@/components/Button';
import { Icon } from '@/components/Icon';
import { Text } from '@/components/Text';
import { useTheme } from '@/theme/ThemeProvider';
import { useSnackbarShowing } from '@/ui/Snackbar';

/** Whether the librarian is on, and what the owner calls it. Older servers have none. */
export function useLibrarian() {
  const settings = useSettings();
  return {
    on: settings.data?.librarian?.on ?? false,
    name: settings.data?.librarianName ?? 'Carrel',
  };
}

/** Open the librarian: about a book, or about the library. It goes on with the last chat. */
export function askLibrarian(book?: { id: string; title: string }) {
  router.push({
    pathname: '/librarian',
    params: book ? { bookId: book.id, bookTitle: book.title } : {},
  });
}

/** The sparkle at the end of the Library and Study top bars. */
export function LibrarianButton({ name }: { name: string }) {
  return <IconButton icon="sparkle" label={`Ask ${name}`} onPress={() => askLibrarian()} />;
}

/** "Ask Carrel" floating over the book page: just the sparkle once scrolled, gone behind a snackbar. */
export function AskFab({
  name,
  book,
  collapsed,
  lift = 0,
}: {
  name: string;
  book: { id: string; title: string };
  collapsed: boolean;
  /** Room for what is under it (the mini player). */
  lift?: number;
}) {
  const insets = useSafeAreaInsets();
  const { colors } = useTheme();
  if (useSnackbarShowing()) return null;
  return (
    <View
      style={{
        position: 'absolute',
        right: 16,
        bottom: insets.bottom + 16 + lift,
        borderRadius: 16,
        overflow: 'hidden',
        backgroundColor: colors.fab,
        elevation: 3,
      }}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Ask ${name}`}
        onPress={() => askLibrarian(book)}
        android_ripple={{ color: colors.tonal }}
        className="h-14 min-w-14 flex-row items-center justify-center gap-3"
        style={{ paddingHorizontal: collapsed ? 16 : 20 }}
      >
        <Icon name="sparkle" size={24} color={colors['on-fab']} />
        {collapsed ? null : (
          <Text variant="body-strong" tone="none" style={{ color: colors['on-fab'] }}>
            {`Ask ${name}`}
          </Text>
        )}
      </Pressable>
    </View>
  );
}
