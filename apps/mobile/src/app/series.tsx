import { router } from 'expo-router';
import { FlatList, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useSeriesList } from '@/api/library';
import { LibraryFoot } from '@/components/LibraryNote';
import { ListRow } from '@/components/ListRow';
import { TopBar } from '@/components/Screen';
import { Text } from '@/components/Text';
import { plural } from '@/lib/format';

export default function SeriesScreen() {
  const insets = useSafeAreaInsets();
  return (
    <View className="flex-1 bg-bg">
      <TopBar title="Series" onBack={() => router.back()} />
      <FlatList
        data={useSeriesList()}
        keyExtractor={(s) => s.name}
        contentContainerStyle={{ paddingBottom: insets.bottom + 24 }}
        renderItem={({ item }) => (
          <ListRow
            title={item.name}
            caption={plural(item.bookCount, 'book')}
            chevron
            onPress={() =>
              router.push({
                pathname: '/books',
                params: { title: item.name, series: item.name },
              })
            }
          />
        )}
        ListEmptyComponent={
          <Text muted className="px-4 pt-6">
            No series yet.
          </Text>
        }
      />
      <LibraryFoot />
    </View>
  );
}
