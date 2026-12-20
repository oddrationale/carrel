import type { BookSummary } from '@carrel/client';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, TextInput, View, useWindowDimensions } from 'react-native';

import { useBooks, useCoverSource, useLibraryHome } from '@/api/queries';
import { Cover } from '@/components/Cover';
import { Icon } from '@/components/Icon';
import { GroupLabel } from '@/components/ListRow';
import { ProgressBar } from '@/components/ProgressBar';
import { LargeTitleScreen } from '@/components/Screen';
import { FONT_FAMILY, Text } from '@/components/Text';
import { useSession } from '@/session/SessionProvider';
import { useTheme } from '@/theme/ThemeProvider';

function authorsOf(b: BookSummary) {
  return b.authors.map((a) => a.name).join(', ');
}

function useDebounced<T>(value: T, ms: number) {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

/** Search field (prototype `.search`): 52dp pill on surface-2. */
function SearchField({ value, onChange }: { value: string; onChange: (s: string) => void }) {
  const { colors } = useTheme();
  return (
    <View className="mx-4 h-[52px] flex-row items-center gap-2 rounded-full bg-surface-2 pl-4 pr-1">
      <Icon name="search" size={22} color={colors['text-muted']} />
      <TextInput
        value={value}
        onChangeText={onChange}
        placeholder="Search books and authors"
        placeholderTextColor={colors['text-muted']}
        selectionColor={colors.primary}
        cursorColor={colors.primary}
        returnKeyType="search"
        autoCorrect={false}
        accessibilityLabel="Search books and authors"
        style={{ flex: 1, height: 48, fontFamily: FONT_FAMILY, fontSize: 16, color: colors.text, paddingVertical: 0, paddingHorizontal: 0 }}
      />
      {value ? (
        <Pressable accessibilityRole="button" accessibilityLabel="Clear search" onPress={() => onChange('')} className="h-12 w-12 items-center justify-center">
          <Icon name="close" size={20} color={colors['text-muted']} />
        </Pressable>
      ) : null}
    </View>
  );
}

function ShelfItem({ book, width, showProgress }: { book: BookSummary; width: number; showProgress?: boolean }) {
  const cover = useCoverSource();
  return (
    <View style={{ width }} className="gap-2">
      <Cover title={book.title} color={book.coverColor} ink={book.coverInk} source={cover(book.coverUrl)} width={width} variant="shelf" />
      {showProgress && book.progress ? <ProgressBar value={book.progress.fraction} className="mt-1" /> : null}
      <View style={{ minHeight: 60 }}>
        <Text numberOfLines={2}>{book.title}</Text>
        <Text variant="caption" muted numberOfLines={1}>
          {authorsOf(book)}
        </Text>
      </View>
    </View>
  );
}

function Shelf({ title, books, action, showProgress }: { title: string; books: BookSummary[]; action?: string; showProgress?: boolean }) {
  const { width: W } = useWindowDimensions();
  const { colors } = useTheme();
  const itemW = Math.floor((W - 32 - 28) / 3);
  return (
    <View className="mt-6 gap-3">
      <View className="flex-row items-center justify-between px-4">
        <Text variant="title" accessibilityRole="header">
          {title}
        </Text>
        {action ? (
          <View className="flex-row items-center gap-1">
            <Text tone="primary" variant="body">
              {action}
            </Text>
            <Icon name="chevronRight" size={18} color={colors.primary} />
          </View>
        ) : null}
      </View>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ paddingHorizontal: 16, gap: 14 }}>
        {books.map((b) => (
          <ShelfItem key={b.id} book={b} width={itemW} showProgress={showProgress} />
        ))}
      </ScrollView>
    </View>
  );
}

function BookRow({ book }: { book: BookSummary }) {
  const { colors } = useTheme();
  const cover = useCoverSource();
  return (
    <View className="min-h-18 flex-row items-center gap-4 px-4 py-2">
      <Cover title={book.title} color={book.coverColor} ink={book.coverInk} source={cover(book.coverUrl)} width={40} variant="thumb" />
      <View className="min-w-0 flex-1">
        <Text variant="body-strong" numberOfLines={2}>
          {book.title}
        </Text>
        <Text variant="caption" muted numberOfLines={1}>
          {[authorsOf(book), book.year].filter(Boolean).join(' · ')}
        </Text>
      </View>
      <View className="flex-row gap-2">
        {book.hasEbook ? <Icon name="book" size={18} color={colors['text-muted']} /> : null}
        {book.hasAudiobook ? <Icon name="headphones" size={18} color={colors['text-muted']} /> : null}
      </View>
    </View>
  );
}

export default function LibraryScreen() {
  const { session } = useSession();
  const qc = useQueryClient();
  const [q, setQ] = useState('');
  const query = useDebounced(q.trim(), 250);
  const home = useLibraryHome();
  const all = useBooks({ q: query || undefined, sort: 'title', limit: 50, offset: 0 });
  const searching = query.length > 0;

  const empty = home.isSuccess && home.data.total === 0;

  return (
    <LargeTitleScreen
      title="Library"
      refreshing={home.isRefetching}
      onRefresh={() => qc.invalidateQueries({ queryKey: [session?.serverUrl] })}
    >
      <SearchField value={q} onChange={setQ} />

      {home.isLoading ? (
        <ActivityIndicator className="mt-12" />
      ) : home.isError ? (
        <View className="mx-4 mt-8 gap-1">
          <Text variant="heading">Can’t load your library</Text>
          <Text muted>Check that the server is running, then pull down to try again.</Text>
        </View>
      ) : empty ? (
        <View className="mx-4 mt-10 gap-1">
          <Text variant="heading">Your library is empty</Text>
          <Text muted>Add a source folder in Carrel on the web, and the books in it show up here.</Text>
        </View>
      ) : searching ? (
        <View className="mt-2">
          <GroupLabel>{`Books · ${all.data?.total ?? 0}`}</GroupLabel>
          {all.data?.items.map((b) => <BookRow key={b.id} book={b} />)}
          {all.isSuccess && all.data.total === 0 ? (
            <View className="mx-4 mt-4 gap-1">
              <Text variant="heading">Nothing matches “{query}”</Text>
              <Text muted>Try a title or an author’s name.</Text>
            </View>
          ) : null}
        </View>
      ) : (
        <>
          {home.data && home.data.continue.length > 0 ? <Shelf title="Continue" books={home.data.continue} showProgress /> : null}
          {home.data && home.data.recentlyAdded.length > 0 ? (
            <Shelf title="Recently added" books={home.data.recentlyAdded} action={`All ${home.data.total}`} />
          ) : null}
          <View className="mt-4">
            <GroupLabel>{`All books · ${all.data?.total ?? home.data?.total ?? 0}`}</GroupLabel>
            {all.data?.items.map((b) => <BookRow key={b.id} book={b} />)}
          </View>
        </>
      )}
    </LargeTitleScreen>
  );
}
