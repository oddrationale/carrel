import { shelfGroups, type Shelf } from '@carrel/client';
import { router } from 'expo-router';
import { useState } from 'react';
import { ActivityIndicator, SectionList, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useAway, useShelfLists } from '@/api/library';
import { useLibraryHome } from '@/api/queries';
import { Button, IconButton } from '@/components/Button';
import { Chip } from '@/components/Chip';
import { Icon } from '@/components/Icon';
import { LibraryFoot } from '@/components/LibraryNote';
import { GroupLabel, ListRow } from '@/components/ListRow';
import { TopBar } from '@/components/Screen';
import { ShelfNameSheet } from '@/components/ShelfSheets';
import { Text } from '@/components/Text';
import { plural } from '@/lib/format';
import { useTheme } from '@/theme/ThemeProvider';

/** One's own shelves and the shared library's, told apart. Mine and Shared show only one kind. */
export default function ShelvesScreen() {
  const insets = useSafeAreaInsets();
  const { colors } = useTheme();
  const shelves = useShelfLists();
  const away = useAway();
  const others = useLibraryHome().data?.hasOtherPeople;
  const [naming, setNaming] = useState(false);
  const [whose, setWhose] = useState<'mine' | 'shared'>();
  const chips = !!shelves.data?.shared && (!!others || !!shelves.data.shared.length);
  const groups = shelves.data ? shelfGroups(shelves.data, chips ? whose : undefined) : [];
  const sections = groups
    .filter((g) => g.shelves.length)
    .map((g) => ({ title: groups.length > 1 || whose ? g.title : '', data: g.shelves }));
  return (
    <View className="flex-1 bg-bg">
      <TopBar
        title="Shelves"
        onBack={() => router.back()}
        actions={
          <IconButton
            icon="plus"
            label="New shelf"
            disabled={away}
            onPress={() => setNaming(true)}
          />
        }
      />
      {chips ? (
        <View className="flex-row gap-2 px-4 pb-2">
          {(['mine', 'shared'] as const).map((w) => (
            <Chip
              key={w}
              label={w === 'mine' ? 'Mine' : 'Shared'}
              selected={whose === w}
              onPress={() => setWhose(whose === w ? undefined : w)}
            />
          ))}
        </View>
      ) : null}
      {shelves.isLoading ? (
        <ActivityIndicator className="pt-10" />
      ) : shelves.isError && !shelves.data ? (
        <View className="gap-3 px-4 pt-6">
          <Text variant="heading">Couldn’t load your shelves</Text>
          <Button label="Try again" onPress={() => void shelves.refetch()} />
        </View>
      ) : (
        <SectionList<Shelf, { title: string }>
          sections={sections}
          keyExtractor={(s) => s.id}
          stickySectionHeadersEnabled={false}
          contentContainerStyle={{ paddingBottom: insets.bottom + 24 }}
          renderSectionHeader={({ section }) =>
            section.title ? <GroupLabel>{section.title}</GroupLabel> : null
          }
          renderItem={({ item }) => (
            <ListRow
              title={item.name}
              caption={[
                plural(item.bookCount, 'book'),
                item.madeBy && `Made by ${item.madeBy.name}`,
              ]
                .filter(Boolean)
                .join(' · ')}
              trailing={
                item.shared ? <Icon name="people" size={20} color={colors['text-muted']} /> : null
              }
              chevron
              onPress={() =>
                router.push({ pathname: '/books', params: { title: item.name, shelf: item.id } })
              }
            />
          )}
          ListEmptyComponent={
            <View className="gap-1 px-4 pt-6">
              <Text variant="heading">
                {whose === 'shared' ? 'No shared shelves yet' : 'No shelves yet'}
              </Text>
              <Text muted>
                {whose === 'shared'
                  ? 'Everyone here sees a shared shelf, and can put shared books on it.'
                  : 'A shelf is a list of books you put together yourself.'}
              </Text>
              <View className="pt-3">
                <Button
                  label="New shelf"
                  icon="plus"
                  disabled={away}
                  onPress={() => setNaming(true)}
                />
              </View>
            </View>
          }
        />
      )}
      <LibraryFoot />
      <ShelfNameSheet
        visible={naming}
        library={whose}
        onClose={() => setNaming(false)}
        onSaved={(s) => router.push({ pathname: '/books', params: { title: s.name, shelf: s.id } })}
      />
    </View>
  );
}
