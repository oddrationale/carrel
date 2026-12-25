import {
  PASSAGE_BOOK_PAGE_SIZE,
  sameSeries,
  searchBooksHeading,
  type BookSummary,
  type CarrelClient,
  type LibraryLists,
  type LibrarySearch,
  type Passage,
  type SearchedPart,
  type Series,
} from '@carrel/client';
import { keepPreviousData, useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { router } from 'expo-router';
import { useMemo, useState } from 'react';
import { ActivityIndicator, Pressable, View } from 'react-native';

import { useCoverSource, useQueryKey, useSearch } from '@/api/queries';
import { playBook } from '@/audio/nowPlaying';
import { clock, plural } from '@/lib/format';
import { openSeries } from '@/lib/open-series';
import type { Phone } from '@/offline/phone';
import { useSession } from '@/session/SessionProvider';
import { useTheme } from '@/theme/ThemeProvider';
import { useSnackbar } from '@/ui/Snackbar';

import { BookRow } from './BookRow';
import { SelectButton } from './BooksToolbar';
import { useBookPress } from './BookSelection';
import { Button } from './Button';
import { CheckBox } from './CheckBox';
import { Cover } from './Cover';
import { Icon } from './Icon';
import { GroupLabel, ListRow } from './ListRow';
import { Snippet } from './Snippet';
import { Text } from './Text';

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
  const { props, active, checked, not } = useBookPress(summary, true);
  const [all, setAll] = useState(false);
  const more = useSearch(all ? q : '', bookId, 100, true);
  const list = all && more.data ? more.data.passages : passages;
  return (
    <View className="pb-2">
      <Pressable
        {...props}
        accessibilityLabel={[title, not].filter(Boolean).join(', ')}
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
        <Text variant="body-strong" muted={!!not} numberOfLines={1} className="flex-1">
          {title}
        </Text>
        {not ? <Text variant="caption">{not}</Text> : null}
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

/** What of the library is searched: a shelf, a library, and what the filters leave of it. */
export type Narrow = SearchedPart;

export function useLibrarySearch(q: string, narrow: Narrow) {
  const { client } = useSession();
  const key = useQueryKey();
  return useInfiniteQuery({
    queryKey: [key, 'search', q, narrow, 'pages'],
    queryFn: ({ pageParam }) =>
      client.search({
        ...narrow,
        q,
        limit: 20,
        transcripts: 'true',
        passageBooksOffset: pageParam,
      }),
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

/** What was found by its title, authors or series. */
function FoundByName({
  series,
  books,
  count,
  search,
}: {
  series: Series[];
  books: BookSummary[];
  /** All that were found, where these are only the first. */
  count: number;
  /** Its filters go along to a series. */
  search: LibrarySearch;
}) {
  return (
    <>
      {series.length ? (
        <>
          <GroupLabel>Series</GroupLabel>
          {series.map((s) => (
            <ListRow
              key={s.name}
              title={s.name}
              caption={plural(s.bookCount, 'book')}
              chevron
              onPress={() => openSeries(s.name, search)}
            />
          ))}
        </>
      ) : null}
      {books.length ? (
        <>
          <View className="flex-row items-end pr-1">
            <View className="flex-1">
              <GroupLabel>{searchBooksHeading(books.length, count)}</GroupLabel>
            </View>
            <SelectButton />
          </View>
          {books.map((b) => (
            <BookRow
              key={b.id}
              book={b}
              // (Its series may be what was found, and nothing else about it.)
              series={series.some((s) => b.series && sameSeries(s.name, b.series.name))}
              selectable
            />
          ))}
        </>
      ) : null}
    </>
  );
}

const AT_ONCE = 20;

/** Without the server: what the copy of the library on this phone can find. (It needs another `key` for each search.) */
export function PhoneSearchResults({
  q,
  found: { books, series },
  search,
}: {
  q: string;
  found: ReturnType<LibraryLists['search']>;
  search: LibrarySearch;
}) {
  const [shown, setShown] = useState(AT_ONCE);
  return (
    <>
      <Text variant="caption" muted className="px-4 pt-2">
        Only titles, authors and series are searched now. Searching inside books needs your server.
      </Text>
      {books.length ? null : (
        <View className="gap-1 px-4 pt-6">
          <Text variant="heading">No title, author or series matches “{q}”</Text>
          <Text variant="caption" muted>
            Check the spelling, or try fewer words.
          </Text>
        </View>
      )}
      <FoundByName
        series={series.slice(0, 5)}
        books={books.slice(0, shown)}
        count={books.length}
        search={search}
      />
      {books.length > shown ? (
        <View className="px-4">
          <Button
            size="sm"
            variant="text"
            label="Show more books"
            onPress={() => setShown(shown + AT_ONCE)}
          />
        </View>
      ) : null}
    </>
  );
}

export function SearchResults({
  q,
  result,
  count,
  search,
}: {
  q: string;
  result: ReturnType<typeof useLibrarySearch>;
  count: number;
  /** Its filters go along to a series. */
  search: LibrarySearch;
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
  const series = data.series ?? [];
  if (!data.books.length && !textTotal && !series.length) {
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
      <FoundByName series={series} books={data.books} count={count} search={search} />
      {groups.length ? (
        <>
          <View className="flex-row items-end pr-1">
            <View className="flex-1">
              <GroupLabel>
                {`${data.passages.some((p) => p.audioMs !== undefined) ? 'In the text and audio' : 'In the text'} · ${textTotal}`}
              </GroupLabel>
            </View>
            {/* (Books that only have it in their text can be chosen too.) */}
            {data.books.length ? null : <SelectButton />}
          </View>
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
