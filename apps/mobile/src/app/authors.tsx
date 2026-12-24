import { router } from 'expo-router';
import { ActivityIndicator, FlatList, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useAuthorList } from '@/api/library';
import { Button } from '@/components/Button';
import { LibraryFoot } from '@/components/LibraryNote';
import { ListRow } from '@/components/ListRow';
import { TopBar } from '@/components/Screen';
import { Text } from '@/components/Text';
import { plural } from '@/lib/format';

export default function AuthorsScreen() {
  const insets = useSafeAreaInsets();
  const authors = useAuthorList();
  return (
    <View className="flex-1 bg-bg">
      <TopBar title="Authors" onBack={() => router.back()} />
      {authors.isLoading ? (
        <ActivityIndicator className="pt-10" />
      ) : authors.isError && !authors.data ? (
        <View className="gap-3 px-4 pt-6">
          <Text variant="heading">Couldn’t load the authors</Text>
          <Button label="Try again" onPress={() => void authors.refetch()} />
        </View>
      ) : (
        <FlatList
          data={authors.data?.items}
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
      <LibraryFoot />
    </View>
  );
}
