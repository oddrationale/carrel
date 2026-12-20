import { router } from 'expo-router';
import { ActivityIndicator, FlatList, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useAuthors } from '@/api/queries';
import { ListRow } from '@/components/ListRow';
import { TopBar } from '@/components/Screen';
import { Text } from '@/components/Text';
import { plural } from '@/lib/format';

export default function AuthorsScreen() {
  const insets = useSafeAreaInsets();
  const authors = useAuthors();
  const items = [...(authors.data?.items ?? [])].sort((a, b) => a.name.localeCompare(b.name));
  return (
    <View className="flex-1 bg-bg">
      <TopBar title="Authors" onBack={() => router.back()} />
      {authors.isLoading ? (
        <ActivityIndicator className="pt-10" />
      ) : (
        <FlatList
          data={items}
          keyExtractor={(a) => a.id}
          contentContainerStyle={{ paddingBottom: insets.bottom + 24 }}
          renderItem={({ item }) => (
            <ListRow
              title={item.name}
              caption={plural(item.bookCount, 'book')}
              chevron
              onPress={() =>
                router.push({ pathname: '/books', params: { title: item.name, author: item.id } })
              }
            />
          )}
          ListEmptyComponent={
            <Text muted className="px-4 pt-6">
              No authors yet.
            </Text>
          }
        />
      )}
    </View>
  );
}
