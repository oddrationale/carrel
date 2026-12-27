import { OTHERS_KEEP, type TrashItem } from '@carrel/client';
import { router } from 'expo-router';
import { ActivityIndicator, Alert, FlatList, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useInvalidateLibrary, useTrash } from '@/api/queries';
import { BookRow } from '@/components/BookRow';
import { ListRow } from '@/components/ListRow';
import { TopBar } from '@/components/Screen';
import { Text } from '@/components/Text';
import { authorLine, plural } from '@/lib/format';
import { useSession } from '@/session/SessionProvider';
import { useSnackbar } from '@/ui/Snackbar';

function daysLeft(iso: string | undefined): string {
  if (!iso) return '';
  const days = Math.ceil((new Date(iso).getTime() - Date.now()) / 86_400_000);
  if (days <= 0) return 'Pending permanent deletion';
  return days === 1 ? 'Permanently deleted in 1 day' : `Permanently deleted in ${days} days`;
}

export default function TrashScreen() {
  const insets = useSafeAreaInsets();
  const { client } = useSession();
  const trash = useTrash();
  const invalidate = useInvalidateLibrary();
  const snack = useSnackbar();
  const items = trash.data?.items ?? [];

  const act = async (fn: () => Promise<unknown>, done: string) => {
    try {
      await fn();
      await invalidate();
      snack.show(done);
    } catch (e) {
      snack.show(e instanceof Error ? e.message : 'Something went wrong. Try again.');
    }
  };

  const open = (b: TrashItem) =>
    Alert.alert(
      b.title,
      b.shared ? 'If you restore it, everyone on this server can open it again.' : undefined,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Delete permanently',
          style: 'destructive',
          onPress: () =>
            Alert.alert(
              `Permanently delete “${b.title}”?`,
              `Its files, places, notes and cards are deleted too.${b.shared ? `\n\n${OTHERS_KEEP}` : ''}`,
              [
                { text: 'Cancel', style: 'cancel' },
                {
                  text: 'Delete',
                  style: 'destructive',
                  onPress: () =>
                    void act(
                      () => client.deleteFromTrash(b.id),
                      `Permanently deleted “${b.title}”.`,
                    ),
                },
              ],
            ),
        },
        {
          text: 'Restore',
          onPress: () => void act(() => client.restoreBook(b.id), `Restored “${b.title}”.`),
        },
      ],
    );

  const emptyAll = () =>
    Alert.alert(
      `Permanently delete ${plural(items.length, 'book')}?`,
      `${items.length === 1 ? 'Its' : 'Their'} files, places, notes and cards are deleted too.${items.some((b) => b.shared) ? `\n\n${OTHERS_KEEP}` : ''}`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Empty trash',
          style: 'destructive',
          onPress: () => void act(() => client.emptyTrash(), 'Trash emptied.'),
        },
      ],
    );

  return (
    <View className="flex-1 bg-bg">
      <TopBar title="Trash" onBack={() => router.back()} />
      {trash.isLoading ? (
        <ActivityIndicator className="pt-10" />
      ) : (
        <FlatList
          data={items}
          keyExtractor={(b) => b.id}
          contentContainerStyle={{ paddingBottom: insets.bottom + 24 }}
          renderItem={({ item }) => (
            <BookRow
              book={item}
              caption={[daysLeft(item.deleteAfter), authorLine(item.authors)]
                .filter(Boolean)
                .join(' · ')}
              onPress={() => open(item)}
            />
          )}
          ListEmptyComponent={
            <View className="px-4 pt-6">
              {trash.data ? (
                <Text variant="heading">Trash is empty</Text>
              ) : (
                <Text>Can’t load the trash. Check your connection.</Text>
              )}
            </View>
          }
          ListFooterComponent={
            items.length > 0 ? (
              <View className="pt-4">
                <ListRow title="Empty trash" tone="danger" onPress={emptyAll} />
              </View>
            ) : undefined
          }
        />
      )}
    </View>
  );
}
