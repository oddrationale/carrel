import { router, useLocalSearchParams } from 'expo-router';
import { ActivityIndicator, FlatList, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useBooks } from '@/api/queries';
import { BookRow } from '@/components/BookRow';
import { TopBar } from '@/components/Screen';
import { Text } from '@/components/Text';

/** Full book list sorted by title ("All N ›"), or filtered by author / shelf. */
export default function BooksScreen() {
  const { title, author, shelf } = useLocalSearchParams<{
    title?: string;
    author?: string;
    shelf?: string;
  }>();
  const insets = useSafeAreaInsets();
  const books = useBooks({ sort: 'title', limit: 200, author, shelf });
  return (
    <View className="flex-1 bg-bg">
      <TopBar title={title ?? 'All books'} onBack={() => router.back()} />
      {books.isLoading ? (
        <ActivityIndicator className="pt-10" />
      ) : (
        <FlatList
          data={books.data?.items ?? []}
          keyExtractor={(b) => b.id}
          renderItem={({ item }) => <BookRow book={item} />}
          contentContainerStyle={{ paddingBottom: insets.bottom + 24 }}
          ListHeaderComponent={
            books.data ? (
              <Text variant="group-label" muted className="px-4 pb-2 pt-2">
                {`${books.data.total} ${books.data.total === 1 ? 'book' : 'books'} · by title`}
              </Text>
            ) : undefined
          }
          ListEmptyComponent={
            <Text muted className="px-4 pt-6">
              No books here yet.
            </Text>
          }
        />
      )}
    </View>
  );
}
