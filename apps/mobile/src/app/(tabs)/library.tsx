import {
  ApiError,
  loadBookPages,
  PASSAGE_BOOK_PAGE_SIZE,
  searchBooksHeading,
  searchResultIds,
  SEARCH_SELECT_ALL_NOTE,
  type BookSummary,
  type CarrelClient,
  type Passage,
} from '@carrel/client';
import {
  keepPreviousData,
  useInfiniteQuery,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { router } from 'expo-router';
import { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, View, useWindowDimensions } from 'react-native';

import { useAway, useHome, useLibraryLists } from '@/api/library';
import { useCoverSource, useQueryKey, useRunsServer, useSearch } from '@/api/queries';
import { useBookPress, useBookSelection, useBookSelectionBack } from '@/components/BookSelection';
import { BookSelectionBar } from '@/components/BookSelectionBar';
import { CheckBox } from '@/components/CheckBox';
import { BookRow } from '@/components/BookRow';
import { BookTile } from '@/components/BookTile';
import { Button, IconButton } from '@/components/Button';
import { PhoneBooks } from '@/components/PhoneBooks';
import { Chip } from '@/components/Chip';
import { Cover } from '@/components/Cover';
import { Icon } from '@/components/Icon';
import { NEEDS_CONNECTION, useAwayLine } from '@/components/LibraryNote';
import { GroupLabel } from '@/components/ListRow';
import { LargeTitleScreen } from '@/components/Screen';
import { Sheet } from '@/components/Sheet';
import { SheetAction } from '@/components/SheetAction';
import { SearchField } from '@/components/SearchField';
import { Snippet } from '@/components/Snippet';
import { Text } from '@/components/Text';
import { playBook } from '@/audio/nowPlaying';
import { clock } from '@/lib/format';
import { useOffline } from '@/offline/hooks';
import type { Phone } from '@/offline/phone';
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
        <BookTile key={b.id} book={b} width={width} showProgress={showProgress} selectable />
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
async function playPassage(on: { client: CarrelClient; phone: Phone }, p: Passage) {
  const book = await on.client.book(p.bookId);
  await playBook(on, book, {
    editionId: p.editionId,
    startAtMs: Math.max(0, (p.audioMs ?? 0) - 3000),
    autoplay: true,
  });
  router.push('/player');
}

function PassageRow({ p, q }: { p: Passage; q: string }) {
  const { colors } = useTheme();
  const { client, phone } = useSession();
  const snack = useSnackbar();
  const audio = p.audioMs !== undefined;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityHint={audio ? 'Plays the audiobook from here' : undefined}
      onPress={() =>
        audio
          ? void playPassage({ client, phone }, p).catch((e: unknown) =>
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
  book,
  passages,
  total,
  q,
  pending,
}: {
  bookId: string;
  title: string;
  book?: BookSummary;
  passages: Passage[];
  total: number;
  q: string;
  pending: boolean;
}) {
  const cover = useCoverSource();
  const { client } = useSession();
  const key = useQueryKey();
  const detail = useQuery({
    queryKey: [key, 'book', bookId],
    queryFn: () => client.book(bookId),
    enabled: !book && !pending,
  });
  const summary = book ?? detail.data;
  const { props, active, checked } = useBookPress(summary, true);
  const [all, setAll] = useState(false);
  const more = useSearch(all ? q : '', bookId, 100, true);
  const list = all && more.data ? more.data.passages : passages;
  return (
    <View className="pb-2">
      <Pressable
        {...props}
        accessibilityLabel={title}
        className="flex-row items-center gap-3 px-4 pb-1 pt-3"
      >
        {active && <CheckBox on={checked} />}
        <Cover
          title={title}
          color={summary?.coverColor}
          ink={summary?.coverInk}
          source={cover(summary?.coverUrl ? `${summary.coverUrl}&size=sm` : null)}
          aspect={summary?.coverAspect}
          width={24}
          fit="center"
          variant="thumb"
        />
        <Text variant="body-strong" numberOfLines={1} className="flex-1">
          {title}
        </Text>
      </Pressable>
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

function useLibrarySearch(q: string) {
  const { client } = useSession();
  const key = useQueryKey();
  return useInfiniteQuery({
    queryKey: [key, 'search', q, 'pages'],
    queryFn: ({ pageParam }) =>
      client.search({ q, limit: 20, transcripts: 'true', passageBooksOffset: pageParam }),
    initialPageParam: 0,
    getNextPageParam: (_last, pages) => {
      const next = pages.length * PASSAGE_BOOK_PAGE_SIZE;
      return pages[0]?.passageBooks && next < pages[0].passageTotalsByBook.length
        ? next
        : undefined;
    },
    enabled: !!q,
    placeholderData: keepPreviousData,
  });
}

function SearchResults({
  q,
  result,
  count,
}: {
  q: string;
  result: ReturnType<typeof useLibrarySearch>;
  count: number;
}) {
  const pages = result.data?.pages;
  const data = pages?.[0];
  const groups = useMemo(() => {
    if (!data || !pages) return [];
    const byBook = new Map<string, Passage[]>();
    for (const p of data.passages) {
      const list = byBook.get(p.bookId);
      if (list) list.push(p);
      else byBook.set(p.bookId, [p]);
    }
    const totals = new Map(data.passageTotalsByBook.map((hit) => [hit.bookId, hit.total]));
    const summaries = new Map(data.books.map((book) => [book.id, book]));
    const order = new Set<string>();
    if (data.passageBooks) {
      for (const page of pages) {
        for (const book of page.passageBooks ?? []) {
          order.add(book.id);
          summaries.set(book.id, book);
        }
      }
    } else {
      for (const id of byBook.keys()) order.add(id);
    }
    return [...order].map((id) => ({
      id,
      book: summaries.get(id),
      passages: byBook.get(id) ?? [],
      total: totals.get(id) ?? 0,
    }));
  }, [data, pages]);
  if (result.isError && !data) {
    return (
      <View className="gap-3 px-4 pt-8">
        <Text variant="heading">Search didn’t work</Text>
        <Text muted>Check that your server is reachable, then try again.</Text>
        <Button label="Try again" onPress={() => result.refetch()} />
      </View>
    );
  }
  if (!data) return <ActivityIndicator className="pt-10" />;
  const textTotal = data.passageTotalsByBook.reduce((n, t) => n + t.total, 0);
  if (!data.books.length && !textTotal) {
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
    <View style={{ opacity: result.isPlaceholderData ? 0.7 : 1 }}>
      {data.books.length ? (
        <>
          <GroupLabel>{searchBooksHeading(data.books.length, count)}</GroupLabel>
          {data.books.map((b) => (
            <BookRow key={b.id} book={b} selectable />
          ))}
        </>
      ) : null}
      {groups.length ? (
        <>
          <GroupLabel>
            {`${data.passages.some((p) => p.audioMs !== undefined) ? 'In the text and audio' : 'In the text'} · ${textTotal}`}
          </GroupLabel>
          {groups.map((g) => (
            <BookPassages
              key={`${q}:${g.id}`}
              bookId={g.id}
              title={g.book?.title ?? g.passages[0]?.bookTitle ?? ''}
              book={g.book}
              passages={g.passages}
              total={g.total}
              q={q}
              pending={result.isPlaceholderData}
            />
          ))}
          {result.hasNextPage ? (
            <View className="px-4">
              <Button
                size="sm"
                variant="text"
                label="Show more books"
                loading={result.isFetchingNextPage}
                disabled={result.isPlaceholderData}
                onPress={() => void result.fetchNextPage()}
              />
            </View>
          ) : null}
        </>
      ) : null}
    </View>
  );
}

/** Without the server, or before it has answered: what is here can be opened, whatever the network does. */
function OnlyThePhone({
  ended,
  looking,
  onAgain,
}: {
  ended: boolean;
  looking: boolean;
  onAgain: () => void;
}) {
  return (
    <>
      <SectionHeader title="On this phone" />
      <PhoneBooks />
      <View className="gap-3 px-4 pt-5">
        <Text variant="caption" muted>
          {ended
            ? 'You have to sign in again to see the rest of your library. The books on this phone still open.'
            : looking
              ? 'Looking for the rest of your library…'
              : 'Your server can’t be reached now, so the rest of your library isn’t shown.'}
        </Text>
        {ended ? (
          <Button label="Sign in again" onPress={() => router.push('/sign-in')} />
        ) : (
          <Button label="Try again" loading={looking} onPress={onAgain} />
        )}
      </View>
    </>
  );
}

export default function LibraryScreen() {
  const { width } = useWindowDimensions();
  const home = useHome();
  const { lists } = useLibraryLists();
  const away = useAway();
  const awayLine = useAwayLine();
  const runsServer = useRunsServer();
  const qc = useQueryClient();
  const key = useQueryKey();
  const { client, session, phone } = useSession();
  const offline = useOffline();
  const onPhone = offline.books().length > 0;
  const selection = useBookSelection();
  useBookSelectionBack();
  const [menu, setMenu] = useState(false);
  const [query, setQuery] = useState('');
  const q = useDebounced(query.trim(), 250);
  const search = { q, transcripts: 'true' as const };
  const result = useLibrarySearch(q);
  const found = result.data?.pages[0];
  const matching = useQuery({
    queryKey: [key, 'search', q, 'selection'],
    queryFn: () => client.searchBooks({ ...search, limit: 1 }),
    enabled: !!q && !!selection?.state.active && !!found && !result.isPlaceholderData,
    retry: (count, error) =>
      count < 1 && !(error instanceof ApiError && error.code === 'server_too_old'),
  });
  const older = matching.error instanceof ApiError && matching.error.code === 'server_too_old';
  const legacyIds = older && found ? searchResultIds(found) : undefined;
  const count = q
    ? result.isPlaceholderData
      ? 0
      : (matching.data?.total ?? legacyIds?.size ?? 0)
    : (home.data?.total ?? 0);
  const shelfWidth = Math.floor((width - 32 - 24) / 3);
  const data = home.data;
  const [refreshing, setRefreshing] = useState(false);

  const refresh = async () => {
    setRefreshing(true);
    phone.catalog.refreshNow();
    await Promise.all([
      qc.invalidateQueries({ queryKey: [key, 'library-home'] }),
      qc.invalidateQueries({ queryKey: [key, 'search'] }),
    ]).finally(() => setRefreshing(false));
  };

  return (
    <View className="flex-1 bg-bg">
      <LargeTitleScreen
        title="Library"
        actions={
          <IconButton icon="more" label="More for these books" onPress={() => setMenu(true)} />
        }
        refreshing={refreshing}
        onRefresh={refresh}
        sticky={
          <View className="pb-3">
            <SearchField
              value={query}
              onChange={setQuery}
              placeholder="Search books, authors and text"
            />
          </View>
        }
      >
        <View className="flex-row flex-wrap gap-2 px-4 pb-2">
          <Chip
            label="All books"
            onPress={() => router.push({ pathname: '/books', params: { title: 'All books' } })}
          />
          {/* Once anything is shared, one can look at only that or only one's own. */}
          {data?.hasOtherPeople !== false && data?.sharing?.length ? (
            <>
              <Chip
                label="Mine"
                onPress={() =>
                  router.push({
                    pathname: '/books',
                    params: { title: 'Your books', whose: 'mine' },
                  })
                }
              />
              <Chip
                label="Shared"
                onPress={() =>
                  router.push({
                    pathname: '/books',
                    params: { title: 'Shared books', whose: 'shared' },
                  })
                }
              />
            </>
          ) : null}
          {onPhone ? (
            <Chip label="On this phone" onPress={() => router.push('/downloads')} />
          ) : null}
          <Chip label="Shelves" onPress={() => router.push('/shelves')} />
          <Chip label="Authors" onPress={() => router.push('/authors')} />
        </View>
        {q && away ? (
          <View className="gap-1 px-4 pt-8">
            <Text variant="heading">Search needs a connection</Text>
            <Text muted>Your server can’t be reached now.</Text>
          </View>
        ) : q ? (
          <>
            <SearchResults q={q} result={result} count={count} />
            {matching.isError && !older ? (
              <Button
                size="sm"
                variant="text"
                label="Try loading the result count again"
                onPress={() => void matching.refetch()}
              />
            ) : null}
          </>
        ) : onPhone && !data ? (
          <OnlyThePhone
            ended={!!session?.ended}
            looking={home.isFetching}
            onAgain={() => void home.refetch()}
          />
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
                  {data.trashCount === 1 ? '1 book is' : `${data.trashCount} books are`} in the
                  trash.
                </Text>
                <View className="pt-3">
                  <Button label="Open the trash" onPress={() => router.push('/trash')} />
                </View>
              </>
            ) : (
              <>
                <Text muted>
                  {runsServer
                    ? 'Add EPUBs, PDFs or audiobooks that you have, or put them in a watched folder on your server.'
                    : 'Add EPUBs, PDFs or audiobooks that you have.'}
                </Text>
                <View className="pt-3">
                  <Button label="Add books" onPress={() => router.push('/sources')} />
                </View>
              </>
            )}
          </View>
        ) : data ? (
          <>
            {awayLine || (home.isError && !lists && onPhone) ? (
              <Text variant="caption" muted className="px-4 pt-2" accessibilityLiveRegion="polite">
                {awayLine ??
                  'Your server can’t be reached now. What is under “On this phone” still opens.'}
              </Text>
            ) : null}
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
                  onAction={() =>
                    router.push({ pathname: '/books', params: { title: 'All books' } })
                  }
                />
                <Shelf books={data.recentlyAdded} width={shelfWidth} />
              </>
            ) : null}
            {data.ownCount === 0 ? (
              <Text variant="caption" muted className="px-4 pt-6">
                Books that people here share show up in your library. You can add your own too,
                under Settings → Add books. Only you see those, until you share them.
              </Text>
            ) : null}
          </>
        ) : null}
      </LargeTitleScreen>
      <BookSelectionBar
        total={count}
        allNote={q ? SEARCH_SELECT_ALL_NOTE : undefined}
        all={async (current) => {
          const every = () =>
            loadBookPages((offset, limit) => client.books({ offset, limit }), current);
          if (!q) return lists ? lists.list({}).items : every();
          if (legacyIds) return (await every()).filter((book) => legacyIds.has(book.id));
          return loadBookPages(
            (offset, limit) => client.searchBooks({ ...search, offset, limit }),
            current,
          );
        }}
      />
      <Sheet
        visible={menu}
        title="Library"
        note={away ? NEEDS_CONNECTION : undefined}
        onClose={() => setMenu(false)}
      >
        <SheetAction
          icon="check"
          label="Select"
          disabled={away}
          onPress={() => {
            setMenu(false);
            selection?.dispatch({ type: 'start' });
          }}
        />
      </Sheet>
    </View>
  );
}
