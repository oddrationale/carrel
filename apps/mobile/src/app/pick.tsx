import { matchesBook } from '@carrel/client';
import { router, useLocalSearchParams } from 'expo-router';
import { useMemo, useState } from 'react';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Pressable,
  SectionList,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useAllBooks, useBook, useCoverSource } from '@/api/queries';
import { Button } from '@/components/Button';
import { Cover } from '@/components/Cover';
import { MergeSheet } from '@/components/MergeSheet';
import { TopBar } from '@/components/Screen';
import { SearchField } from '@/components/SearchField';
import { Text } from '@/components/Text';
import { authorLine } from '@/lib/format';
import { useTheme } from '@/theme/ThemeProvider';

/** Pick the book that the book `id` belongs in. */
export default function PickScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const insets = useSafeAreaInsets();
  const { colors } = useTheme();
  const cover = useCoverSource();
  const book = useBook(id).data;
  // Nobody can move other people's books.
  const all = useAllBooks({ sort: 'title', whose: 'mine' });
  const [q, setQ] = useState('');
  const [target, setTarget] = useState<string | null>(null);
  const sections = useMemo(() => {
    const found = (all.data ?? []).filter((b) => b.id !== id && matchesBook(b, q));
    // A workbook is most often by the same author.
    const by = new Set(book?.authors.map((a) => a.id));
    const same = found.filter((b) => b.authors.some((a) => by.has(a.id)));
    const rest = same.length ? found.filter((b) => !same.includes(b)) : found;
    return [
      ...(same.length ? [{ title: 'By the same author', data: same }] : []),
      ...(rest.length ? [{ title: same.length ? 'Other books' : '', data: rest }] : []),
    ];
  }, [all.data, book, id, q]);

  return (
    <View className="flex-1 bg-bg">
      <TopBar title="Merge into another book" onBack={() => router.back()} />
      <KeyboardAvoidingView behavior="padding" style={{ flex: 1 }}>
        <SearchField value={q} onChange={setQ} placeholder="Find a book or author" />
        {all.isError && !all.data ? (
          <View className="flex-1 gap-3 px-4 pt-6">
            <Text variant="heading">Can’t load your books</Text>
            <Button label="Try again" onPress={() => all.refetch()} />
          </View>
        ) : !all.data ? (
          <ActivityIndicator className="flex-1 pt-10" />
        ) : (
          <SectionList
            sections={sections}
            keyExtractor={(b) => b.id}
            keyboardShouldPersistTaps="handled"
            stickySectionHeadersEnabled={false}
            contentContainerStyle={{ paddingTop: 8, paddingBottom: 24 + insets.bottom }}
            renderSectionHeader={({ section }) =>
              section.title ? (
                <Text variant="group-label" muted className="px-4 pb-1 pt-4">
                  {section.title}
                </Text>
              ) : null
            }
            renderItem={({ item: b }) => (
              <Pressable
                accessibilityRole="button"
                onPress={() => setTarget(b.id)}
                android_ripple={{ color: colors['surface-2'] }}
                className="min-h-18 flex-row items-center gap-4 px-4 py-2"
              >
                <Cover
                  title={b.title}
                  color={b.coverColor}
                  ink={b.coverInk}
                  source={cover(b.coverUrl ? `${b.coverUrl}&size=sm` : null)}
                  aspect={b.coverAspect}
                  width={40}
                  fit="center"
                  variant="thumb"
                />
                <View className="min-w-0 flex-1">
                  <Text variant="body-strong" numberOfLines={2}>
                    {b.title}
                  </Text>
                  <Text variant="caption" muted numberOfLines={1}>
                    {[
                      authorLine(b.authors),
                      b.hasEbook && b.hasAudiobook
                        ? 'Ebook and audiobook'
                        : b.hasAudiobook
                          ? 'Audiobook'
                          : 'Ebook',
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </Text>
                </View>
              </Pressable>
            )}
            ListEmptyComponent={
              <Text muted className="px-4 pt-6">
                {q ? 'No books match.' : 'No other books.'}
              </Text>
            }
          />
        )}
      </KeyboardAvoidingView>

      {target ? (
        <MergeSheet
          fromId={id}
          intoId={target}
          as="companion"
          onMerged={() => {
            // The page underneath is of a book that isn't one any more.
            router.dismiss(1);
            router.replace({ pathname: '/book/[id]', params: { id: target } });
          }}
          onClose={() => setTarget(null)}
        />
      ) : null}
    </View>
  );
}
