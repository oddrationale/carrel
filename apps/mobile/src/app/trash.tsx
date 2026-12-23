import { othersKeep, type TrashItem } from '@carrel/client';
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
  return days <= 1 ? ' · Deleted for good within a day' : ` · Deleted for good in ${days} days`;
}

export default function TrashScreen() {
  const insets = useSafeAreaInsets();
  const { client } = useSession();
  const trash = useTrash();
  const invalidate = useInvalidateLibrary();
  const snack = useSnackbar();
  const items = trash.data?.items ?? [];
  const shared = items.filter((b) => b.shared).length;
  const days = trash.data?.days ?? 0;

  const act = async (fn: () => Promise<unknown>, done: string) => {
    try {
      await fn();
      await invalidate();
      snack.show(done);
    } catch (e) {
      snack.show(e instanceof Error ? e.message : 'Something went wrong.');
    }
  };

  const open = (b: TrashItem) =>
    Alert.alert(b.title, 'Put it back in your library, or delete it for good?', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete for good',
        style: 'destructive',
        onPress: () =>
          Alert.alert(
            'Delete for good?',
            `“${b.title}” and its places and flashcards are deleted, with Carrel’s copy on your server. This can’t be undone.${b.shared ? `\n\nYou shared it. ${othersKeep(1)}` : ''}`,
            [
              { text: 'Keep it', style: 'cancel' },
              {
                text: 'Delete for good',
                style: 'destructive',
                onPress: () =>
                  void act(() => client.deleteFromTrash(b.id), `Deleted “${b.title}” for good.`),
              },
            ],
          ),
      },
      {
        text: 'Restore',
        onPress: () =>
          void act(() => client.restoreBook(b.id), `Put “${b.title}” back in your library.`),
      },
    ]);

  const emptyAll = () =>
    Alert.alert(
      'Empty the trash?',
      `${plural(items.length, 'book')} and their places and flashcards are deleted for good. This can’t be undone.${
        shared
          ? `\n\n${shared === items.length ? 'You shared' : `You shared ${shared} of`} them. ${othersKeep(2)}`
          : ''
      }`,
      [
        { text: 'Keep them', style: 'cancel' },
        {
          text: 'Empty trash',
          style: 'destructive',
          onPress: () => void act(() => client.emptyTrash(), 'The trash is empty.'),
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
          ListHeaderComponent={
            <Text variant="caption" muted className="px-4 pt-2 pb-3">
              {days > 0
                ? `Books you delete stay here for ${days} days with their places, cards and shelves. Tap one to restore it.`
                : 'Books you delete stay here until you empty the trash. Tap one to restore it.'}
            </Text>
          }
          renderItem={({ item }) => (
            <BookRow
              book={item}
              caption={`${authorLine(item.authors)}${daysLeft(item.deleteAfter)}`}
              onPress={() => open(item)}
            />
          )}
          ListEmptyComponent={
            <View className="gap-1 px-4 pt-6">
              <Text variant="heading">The trash is empty</Text>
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
