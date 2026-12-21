import type { BookSummary, CarrelClient, Passage } from '@carrel/client';
import { useQueryClient } from '@tanstack/react-query';
import { router } from 'expo-router';
import { useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  TextInput,
  View,
  useWindowDimensions,
} from 'react-native';

import { useCoverSource, useLibraryHome, useQueryKey, useSearch } from '@/api/queries';
import { BookRow } from '@/components/BookRow';
import { Button } from '@/components/Button';
import { Chip } from '@/components/Chip';
import { Cover } from '@/components/Cover';
import { Icon } from '@/components/Icon';
import { GroupLabel } from '@/components/ListRow';
import { ProgressBar } from '@/components/ProgressBar';
import { LargeTitleScreen } from '@/components/Screen';
import { Snippet } from '@/components/Snippet';
import { FONT_FAMILY, Text } from '@/components/Text';
import { playBook } from '@/audio/nowPlaying';
import { authorLine, clock } from '@/lib/format';
import { useSession } from '@/session/SessionProvider';
import { useSnackbar } from '@/ui/Snackbar';
import { useTheme } from '@/theme/ThemeProvider';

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
        placeholder="Search books, authors and text"
        placeholderTextColor={colors['text-muted']}
        selectionColor={colors.primary}
        cursorColor={colors.primary}
        returnKeyType="search"
        autoCorrect={false}
        accessibilityLabel="Search books, authors and text"
        style={{
          flex: 1,
          height: 48,
          fontFamily: FONT_FAMILY,
          fontSize: 16,
          color: colors.text,
          paddingVertical: 0,
          paddingHorizontal: 0,
        }}
      />
      {value ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Clear search"
          onPress={() => onChange('')}
          className="h-12 w-12 items-center justify-center"
        >
          <Icon name="close" size={20} color={colors['text-muted']} />
        </Pressable>
      ) : null}
    </View>
  );
}

function ShelfItem({
  book,
  width,
  showProgress,
}: {
  book: BookSummary;
  width: number;
  showProgress?: boolean;
}) {
  const cover = useCoverSource();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${book.title}, ${authorLine(book.authors)}`}
      onPress={() => router.push({ pathname: '/book/[id]', params: { id: book.id } })}
      style={{ width }}
      className="gap-2"
    >
      <Cover
        title={book.title}
        color={book.coverColor}
        ink={book.coverInk}
        source={cover(book.coverUrl ? `${book.coverUrl}&size=sm` : null)}
        width={width}
        variant="shelf"
      />
      {showProgress ? <ProgressBar value={book.progress?.fraction ?? 0} className="mt-1" /> : null}
      <View>
        <Text variant="caption" style={{ fontSize: 15, lineHeight: 20 }} numberOfLines={2}>
          {book.title}
        </Text>
        <Text variant="caption" muted numberOfLines={1} style={{ fontSize: 13, lineHeight: 18 }}>
          {authorLine(book.authors)}
        </Text>
      </View>
    </Pressable>
  );
}

function Shelf({
  books,
  width,
  showProgress,
}: {
  books: BookSummary[];
  width: number;
  showProgress?: boolean;
}) {
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      contentContainerClassName="gap-3 px-4"
    >
      {books.map((b) => (
        <ShelfItem key={b.id} book={b} width={width} showProgress={showProgress} />
      ))}
    </ScrollView>
  );
}

function SectionHeader({
  title,
  action,
  onAction,
}: {
  title: string;
  action?: string;
  onAction?: () => void;
}) {
  const { colors } = useTheme();
  return (
    <View className="min-h-12 flex-row items-center justify-between pl-4 pr-2 pt-5">
      <Text variant="heading" accessibilityRole="header">
        {title}
      </Text>
      {action ? (
        <Pressable
          accessibilityRole="button"
          onPress={onAction}
          className="min-h-12 flex-row items-center gap-1 px-2"
        >
          <Text variant="body" tone="primary">
            {action}
          </Text>
          <Icon name="chevronRight" size={18} color={colors.primary} />
        </Pressable>
      ) : null}
    </View>
  );
}

/** A transcript hit: play the audiobook from a few seconds before the words. */
async function playPassage(client: CarrelClient, p: Passage) {
  const book = await client.book(p.bookId);
  await playBook(client, book, {
    editionId: p.editionId,
    startAtMs: Math.max(0, (p.audioMs ?? 0) - 3000),
    autoplay: true,
  });
  router.push('/player');
}

function PassageRow({ p, q }: { p: Passage; q: string }) {
  const { colors } = useTheme();
  const { client } = useSession();
  const snack = useSnackbar();
  const audio = p.audioMs !== undefined;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityHint={audio ? 'Plays the audiobook from here' : undefined}
      onPress={() =>
        audio
          ? void playPassage(client, p).catch((e: unknown) =>
              snack.show(e instanceof Error ? e.message : 'Couldn’t start the audiobook.'),
            )
          : router.push({
              pathname: '/reader/[editionId]',
              params: {
                editionId: p.editionId,
                bookId: p.bookId,
                href: p.href,
                q: p.snippet,
                query: q,
              },
            })
      }
      android_ripple={{ color: colors['surface-2'] }}
      className="flex-row gap-4 px-4 py-3"
    >
      <View className="w-6 items-center pt-0.5">
        <Icon name={audio ? 'headphones' : 'quote'} size={18} color={colors['text-muted']} />
      </View>
      <View className="min-w-0 flex-1">
        <Snippet html={p.snippet} numberOfLines={3} />
        <Text variant="caption" muted numberOfLines={1}>
          {audio
            ? ['Audiobook', p.chapterLabel, clock(p.audioMs!)].filter(Boolean).join(' · ')
            : p.chapterLabel}
        </Text>
      </View>
    </Pressable>
  );
}

function BookPassages({
  bookId,
  title,
  coverColor,
  coverInk,
  coverUrl,
  passages,
  total,
  q,
}: {
  bookId: string;
  title: string;
  coverColor?: string;
  coverInk?: string;
  coverUrl?: string;
  passages: Passage[];
  total: number;
  q: string;
}) {
  const cover = useCoverSource();
  const [all, setAll] = useState(false);
  const more = useSearch(all ? q : '', bookId, 100, true);
  const list = all && more.data ? more.data.passages : passages;
  return (
    <View className="pb-2">
      <View className="flex-row items-center gap-3 px-4 pb-1 pt-3">
        <Cover
          title={title}
          color={coverColor}
          ink={coverInk}
          source={cover(coverUrl ? `${coverUrl}&size=sm` : null)}
          width={24}
          variant="thumb"
        />
        <Text variant="body-strong" numberOfLines={1} className="flex-1">
          {title}
        </Text>
      </View>
      {list.map((p) => (
        <PassageRow key={`${p.editionId}:${p.href}#${p.para}`} p={p} q={q} />
      ))}
      {all && more.isFetching ? <ActivityIndicator className="py-2" /> : null}
      {!all && total > passages.length ? (
        <View className="pl-14">
          <Button
            variant="text"
            size="sm"
            label={`Show all ${total} passages`}
            onPress={() => setAll(true)}
          />
        </View>
      ) : null}
    </View>
  );
}

function SearchResults({ q }: { q: string }) {
  const { data, isFetching, isError, refetch } = useSearch(q, undefined, 20, true);
  const groups = useMemo(() => {
    if (!data) return [];
    const order: string[] = [];
    const by = new Map<string, Passage[]>();
    for (const p of data.passages) {
      if (!by.has(p.bookId)) {
        by.set(p.bookId, []);
        order.push(p.bookId);
      }
      by.get(p.bookId)!.push(p);
    }
    return order.map((id) => ({
      id,
      passages: by.get(id)!,
      total: data.passageTotalsByBook.find((t) => t.bookId === id)?.total ?? by.get(id)!.length,
    }));
  }, [data]);
  if (isError && !data) {
    return (
      <View className="gap-3 px-4 pt-8">
        <Text variant="heading">Search didn’t work</Text>
        <Text muted>Check that your server is reachable, then try again.</Text>
        <Button label="Try again" onPress={() => refetch()} />
      </View>
    );
  }
  if (!data) return <ActivityIndicator className="pt-10" />;
  const textTotal = data.passageTotalsByBook.reduce((n, t) => n + t.total, 0);
  if (!data.books.length && !data.passages.length) {
    return (
      <View className="gap-1 px-4 pt-8">
        <Text variant="heading">Nothing matches “{q}”</Text>
        <Text variant="caption" muted>
          Check the spelling, or try fewer words.
        </Text>
      </View>
    );
  }
  return (
    <View style={{ opacity: isFetching ? 0.7 : 1 }}>
      {data.books.length ? (
        <>
          <GroupLabel>{`Books · ${data.books.length}`}</GroupLabel>
          {data.books.map((b) => (
            <BookRow key={b.id} book={b} />
          ))}
        </>
      ) : null}
      {groups.length ? (
        <>
          <GroupLabel>
            {`${data.passages.some((p) => p.audioMs !== undefined) ? 'In the text and audio' : 'In the text'} · ${textTotal}`}
          </GroupLabel>
          {groups.map((g) => {
            const first = g.passages[0]!;
            const book = data.books.find((b) => b.id === g.id);
            return (
              <BookPassages
                key={g.id}
                bookId={g.id}
                title={first.bookTitle}
                coverColor={book?.coverColor}
                coverInk={book?.coverInk}
                coverUrl={book?.coverUrl}
                passages={g.passages}
                total={g.total}
                q={q}
              />
            );
          })}
        </>
      ) : null}
    </View>
  );
}

export default function LibraryScreen() {
  const { width } = useWindowDimensions();
  const home = useLibraryHome();
  const qc = useQueryClient();
  const key = useQueryKey();
  const [query, setQuery] = useState('');
  const q = useDebounced(query.trim(), 250);
  const shelfWidth = Math.floor((width - 32 - 24) / 3);
  const data = home.data;
  const [refreshing, setRefreshing] = useState(false);

  const refresh = async () => {
    setRefreshing(true);
    await Promise.all([
      qc.invalidateQueries({ queryKey: [key, 'library-home'] }),
      qc.invalidateQueries({ queryKey: [key, 'search'] }),
    ]).finally(() => setRefreshing(false));
  };

  return (
    <LargeTitleScreen
      title="Library"
      refreshing={refreshing}
      onRefresh={refresh}
      sticky={
        <View className="pb-3">
          <SearchField value={query} onChange={setQuery} />
        </View>
      }
    >
      <View className="flex-row flex-wrap gap-2 px-4 pb-2">
        <Chip label="Shelves" onPress={() => router.push('/shelves')} />
        <Chip label="Authors" onPress={() => router.push('/authors')} />
      </View>
      {q ? (
        <SearchResults q={q} />
      ) : home.isLoading ? (
        <ActivityIndicator className="pt-10" />
      ) : home.isError && !data ? (
        <View className="gap-3 px-4 pt-8">
          <Text variant="heading">Couldn’t load your library</Text>
          <Text muted>Check that your server is reachable, then pull to refresh.</Text>
          <Button label="Try again" onPress={() => home.refetch()} />
        </View>
      ) : data && data.total === 0 ? (
        <View className="gap-1 px-4 pt-8">
          <Text variant="heading">Your library is empty</Text>
          {data.trashCount ? (
            <>
              <Text muted>
                {data.trashCount === 1 ? '1 book is' : `${data.trashCount} books are`} in the trash.
              </Text>
              <View className="pt-3">
                <Button label="Open the trash" onPress={() => router.push('/trash')} />
              </View>
            </>
          ) : (
            <Text muted>
              Put ebooks or audiobooks in a watched folder on your server. They show up here on
              their own.
            </Text>
          )}
        </View>
      ) : data ? (
        <>
          {data.continue.length ? (
            <>
              <SectionHeader title="Continue" />
              <Shelf books={data.continue} width={shelfWidth} showProgress />
            </>
          ) : null}
          {data.recentlyAdded.length ? (
            <>
              <SectionHeader
                title="Recently added"
                action={`All ${data.total}`}
                onAction={() => router.push({ pathname: '/books', params: { title: 'All books' } })}
              />
              <Shelf books={data.recentlyAdded} width={shelfWidth} />
            </>
          ) : null}
        </>
      ) : null}
    </LargeTitleScreen>
  );
}
