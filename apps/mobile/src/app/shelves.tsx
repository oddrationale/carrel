import { router } from 'expo-router';
import { useState } from 'react';
import { ActivityIndicator, FlatList, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useShelves } from '@/api/queries';
import { Button, IconButton } from '@/components/Button';
import { ListRow } from '@/components/ListRow';
import { TopBar } from '@/components/Screen';
import { ShelfNameSheet } from '@/components/ShelfSheets';
import { Text } from '@/components/Text';
import { plural } from '@/lib/format';

export default function ShelvesScreen() {
  const insets = useSafeAreaInsets();
  const shelves = useShelves();
  const [naming, setNaming] = useState(false);
  return (
    <View className="flex-1 bg-bg">
      <TopBar
        title="Shelves"
        onBack={() => router.back()}
        actions={<IconButton icon="plus" label="New shelf" onPress={() => setNaming(true)} />}
      />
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
              <Text muted>A shelf is a list of books you put together yourself.</Text>
              <View className="pt-3">
                <Button label="New shelf" icon="plus" onPress={() => setNaming(true)} />
              </View>
            </View>
          }
        />
      )}
      <ShelfNameSheet
        visible={naming}
        onClose={() => setNaming(false)}
        onSaved={(s) => router.push({ pathname: '/books', params: { title: s.name, shelf: s.id } })}
      />
    </View>
  );
}
