import { router } from 'expo-router';
import { ActivityIndicator, FlatList, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useShelves } from '@/api/queries';
import { ListRow } from '@/components/ListRow';
import { TopBar } from '@/components/Screen';
import { Text } from '@/components/Text';
import { plural } from '@/lib/format';

export default function ShelvesScreen() {
  const insets = useSafeAreaInsets();
  const shelves = useShelves();
  return (
    <View className="flex-1 bg-bg">
      <TopBar title="Shelves" onBack={() => router.back()} />
      {shelves.isLoading ? (
        <ActivityIndicator className="pt-10" />
      ) : (
        <FlatList
          data={shelves.data?.items ?? []}
          keyExtractor={(s) => s.id}
          contentContainerStyle={{ paddingBottom: insets.bottom + 24 }}
          renderItem={({ item }) => (
            <ListRow
              title={item.name}
              caption={plural(item.bookCount, 'book')}
              chevron
              onPress={() =>
                router.push({ pathname: '/books', params: { title: item.name, shelf: item.id } })
              }
            />
          )}
          ListEmptyComponent={
            <View className="gap-1 px-4 pt-6">
              <Text variant="heading">No shelves yet</Text>
              <Text muted>Shelves you make on the web show up here.</Text>
            </View>
          }
        />
      )}
    </View>
  );
}
