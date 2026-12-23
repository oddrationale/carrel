import { matchesBook, sharedLine, type BookSummary } from '@carrel/client';
import { router, useLocalSearchParams } from 'expo-router';
import { memo, useCallback, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  KeyboardAvoidingView,
  Pressable,
  View,
  useWindowDimensions,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useAllBooks, useCoverSource } from '@/api/queries';
import { Button } from '@/components/Button';
import { CheckBox } from '@/components/CheckBox';
import { Chip } from '@/components/Chip';
import { Cover } from '@/components/Cover';
import { TopBar } from '@/components/Screen';
import { SearchField } from '@/components/SearchField';
import { SharingSheet, type AskSharing } from '@/components/SharingSheet';
import { Text } from '@/components/Text';
import { authorLine } from '@/lib/format';
import { useTheme } from '@/theme/ThemeProvider';
import { useSnackbarInset } from '@/ui/Snackbar';

type Show = 'all' | 'private' | 'shared';
const SHOW: [Show, string][] = [
  ['all', 'All'],
  ['private', 'Not shared'],
  ['shared', 'Shared'],
];

const Row = memo(function Row({
  book,
  on,
  height,
  toggle,
}: {
  book: BookSummary;
  on: boolean;
  height: number;
  toggle: (id: string) => void;
}) {
  const cover = useCoverSource();
  const { colors } = useTheme();
  return (
    <Pressable
      accessibilityRole="checkbox"
      accessibilityState={{ checked: on }}
      accessibilityLabel={[book.title, authorLine(book.authors), sharedLine(book)]
        .filter(Boolean)
        .join(', ')}
      onPress={() => toggle(book.id)}
      android_ripple={{ color: colors['surface-2'] }}
      className="flex-row items-center gap-4 px-4"
      style={{ height }}
    >
      <CheckBox on={on} />
      <Cover
        title={book.title}
        color={book.coverColor}
        ink={book.coverInk}
        source={cover(book.coverUrl ? `${book.coverUrl}&size=sm` : null)}
        aspect={book.coverAspect}
        width={40}
        fit="center"
        variant="thumb"
      />
      <View className="min-w-0 flex-1">
        <Text variant="body-strong" numberOfLines={1}>
          {book.title}
        </Text>
        <Text variant="caption" muted numberOfLines={1}>
          {[authorLine(book.authors), sharedLine(book)].filter(Boolean).join(' · ')}
        </Text>
      </View>
    </Pressable>
  );
});

/**
 * Choose any number of one's own books (or of one's own by an author or on a shelf), to share them or to stop. What
 * is chosen stays chosen while the search field or the chips narrow the list.
 */
export default function SelectScreen() {
  const { author, shelf } = useLocalSearchParams<{ author?: string; shelf?: string }>();
  const insets = useSafeAreaInsets();
  const { colors } = useTheme();
  const { fontScale } = useWindowDimensions();
  const books = useAllBooks({ sort: 'title', whose: 'mine', author, shelf });
  const [q, setQ] = useState('');
  const [show, setShow] = useState<Show>('all');
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
  const [ask, setAsk] = useState<AskSharing | null>(null);
  useSnackbarInset(72);
  const toggle = useCallback(
    (id: string) =>
      setChosen((was) => {
        const now = new Set(was);
        if (!now.delete(id)) now.add(id);
        return now;
      }),
    [],
  );
  const all = useMemo(() => books.data ?? [], [books.data]);
  const found = useMemo(() => all.filter((b) => matchesBook(b, q)), [all, q]);
  const listed = useMemo(
    () => found.filter((b) => show === 'all' || (show === 'shared') === !!b.shared),
    [found, show],
  );
  const picked = all.filter((b) => chosen.has(b.id));
  const toShare = picked.filter((b) => !b.shared);
  const toStop = picked.filter((b) => b.shared);
  const here = listed.filter((b) => chosen.has(b.id)).length;
  const every = here > 0 && here === listed.length;
  const some = every ? true : here > 0 ? ('mixed' as const) : false;
  const row = Math.max(72, 16 + Math.ceil(46 * fontScale));

  const chooseAll = () =>
    setChosen((was) => {
      const now = new Set(was);
      for (const b of listed)
        if (every) now.delete(b.id);
        else now.add(b.id);
      return now;
    });

  return (
    <View className="flex-1 bg-bg">
      <TopBar title="Select books" onBack={() => router.back()} />
      {books.isError && !books.data ? (
        <View className="gap-3 px-4 pt-6">
          <Text variant="heading">Couldn’t load your books</Text>
          <Text muted>Check that your server is reachable, then try again.</Text>
          <Button label="Try again" onPress={() => books.refetch()} />
        </View>
      ) : !books.data ? (
        <ActivityIndicator className="pt-10" />
      ) : !all.length ? (
        <View className="gap-1 px-4 pt-6">
          <Text variant="heading">None of these books are yours</Text>
          <Text muted>You can share the books that you added yourself.</Text>
        </View>
      ) : (
        <KeyboardAvoidingView behavior="padding" style={{ flex: 1 }}>
          <SearchField value={q} onChange={setQ} placeholder="Find your books" />
          <View className="flex-row flex-wrap gap-2 px-4 py-3">
            {SHOW.map(([value, label]) => {
              const n =
                value === 'all'
                  ? found.length
                  : found.filter((b) => (value === 'shared') === !!b.shared).length;
              return (
                <Chip
                  key={value}
                  label={`${label} · ${n}`}
                  selected={show === value}
                  onPress={() => setShow(value)}
                />
              );
            })}
          </View>
          {listed.length ? (
            <Pressable
              accessibilityRole="checkbox"
              accessibilityState={{ checked: some }}
              onPress={chooseAll}
              android_ripple={{ color: colors['surface-2'] }}
              className="min-h-14 flex-row items-center gap-4 border-b border-border px-4"
            >
              <CheckBox on={some} />
              <Text variant="body-strong" className="flex-1">
                {listed.length < all.length
                  ? `Select these ${listed.length}`
                  : `Select all ${listed.length}`}
              </Text>
            </Pressable>
          ) : null}
          <FlatList
            style={{ flex: 1 }}
            data={listed}
            extraData={chosen}
            keyExtractor={(b) => b.id}
            keyboardShouldPersistTaps="handled"
            getItemLayout={(_d, index) => ({ length: row, offset: row * index, index })}
            renderItem={({ item }) => (
              <Row book={item} on={chosen.has(item.id)} height={row} toggle={toggle} />
            )}
            ListEmptyComponent={
              <Text muted className="px-4 pt-4">
                {q ? `None of your books here match “${q}”.` : 'None.'}
              </Text>
            }
          />
          <View
            className="flex-row flex-wrap items-center justify-end gap-2 border-t border-border bg-bg px-4 pt-3"
            style={{ paddingBottom: 12 + insets.bottom }}
          >
            {/* With both buttons there's no room for more, and they say how many. */}
            {toShare.length && toStop.length ? null : (
              <Text className="flex-1" accessibilityLiveRegion="polite">
                {`${picked.length} selected`}
              </Text>
            )}
            {toStop.length ? (
              <Button
                label={`Stop sharing ${toStop.length}…`}
                onPress={() => setAsk({ share: false, books: toStop })}
              />
            ) : null}
            {toShare.length || !toStop.length ? (
              <Button
                label={toShare.length ? `Share ${toShare.length}…` : 'Share…'}
                variant="primary"
                disabled={!toShare.length}
                onPress={() => setAsk({ share: true, books: toShare })}
              />
            ) : null}
          </View>
        </KeyboardAvoidingView>
      )}
      <SharingSheet ask={ask} onClose={() => setAsk(null)} onDone={() => router.back()} />
    </View>
  );
}
