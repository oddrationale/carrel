import {
  allShelves,
  ApiError,
  bookListLetter,
  deleteShelfText,
  loadBookPages,
  shelfSharedLine,
  type BookSort,
  type BooksQuery,
  type BookSummary,
  type Shelf,
} from '@carrel/client';
import { router, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  FlatList,
  ScrollView,
  View,
  useWindowDimensions,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import {
  BOOKS_PAGE_SIZE,
  useAllBooks,
  useBookLetters,
  useBookPages,
  useInvalidateLibrary,
  useSharing,
  useShelves,
} from '@/api/queries';
import { useBookSelection, useBookSelectionBack } from '@/components/BookSelection';
import { BookSelectionBar } from '@/components/BookSelectionBar';
import { BookRow } from '@/components/BookRow';
import { BookTile, tileHeight } from '@/components/BookTile';
import { Button, IconButton } from '@/components/Button';
import { Chip } from '@/components/Chip';
import { LETTER_STRIP_WIDTH, LetterStrip } from '@/components/LetterStrip';
import { TopBar } from '@/components/Screen';
import { ChoiceSheet, Sheet } from '@/components/Sheet';
import { SheetAction } from '@/components/SheetAction';
import { ShelfNameSheet } from '@/components/ShelfSheets';
import { Text } from '@/components/Text';
import { plural } from '@/lib/format';
import { KEYS, storage } from '@/lib/storage';
import { useSession } from '@/session/SessionProvider';
import { useSnackbar } from '@/ui/Snackbar';

type Layout = 'gallery' | 'list';

const SORTS: { value: BookSort; label: string; chip: string }[] = [
  { value: 'title', label: 'Title', chip: 'By title' },
  { value: 'author', label: 'Author', chip: 'By author' },
  { value: 'added', label: 'Recently added', chip: 'Recently added' },
  { value: 'opened', label: 'Recently opened', chip: 'Recently opened' },
];

/** Gallery or list, and the order; the phone remembers both. */
function useBooksPrefs() {
  const [view, setView] = useState<Layout>('gallery');
  const [sort, setSort] = useState<BookSort>('title');
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    void Promise.all([storage.get(KEYS.booksView), storage.get(KEYS.booksSort)])
      .then(([v, s]) => {
        if (v === 'gallery' || v === 'list') setView(v);
        const known = SORTS.find((o) => o.value === s);
        if (known) setSort(known.value);
      })
      .catch(() => {})
      .finally(() => setLoaded(true));
  }, []);
  return {
    loaded,
    view,
    sort,
    setView: (v: Layout) => {
      setView(v);
      storage.set(KEYS.booksView, v).catch(() => {});
    },
    setSort: (s: BookSort) => {
      setSort(s);
      storage.set(KEYS.booksSort, s).catch(() => {});
    },
  };
}

const FIRST_PAGE = [0];
const VIEWABILITY = { itemVisiblePercentThreshold: 15, minimumViewTime: 80 };

/** Every book, one's own, the shared ones, or an author's or a shelf's: as a gallery of covers or a list. */
export default function BooksScreen() {
  const params = useLocalSearchParams<{
    title?: string;
    author?: string;
    shelf?: string;
    whose?: BooksQuery['whose'];
  }>();
  const { title, author, whose } = params;
  // (A link may have it in capitals, and the server's ids, which it's compared with, have none. Or twice: a list.)
  const shelf = typeof params.shelf === 'string' ? params.shelf.toLowerCase() : undefined;
  const insets = useSafeAreaInsets();
  const { width, fontScale } = useWindowDimensions();
  const prefs = useBooksPrefs();
  const { view, sort } = prefs;
  const { client, session } = useSession();
  const sharing = useSharing();
  const selection = useBookSelection();
  useBookSelectionBack();
  // Of the shared books: everyone's, or one person's, when several people share.
  const [by, setBy] = useState<string>();
  const me = session?.user.id;
  const sharers = whose === 'shared' ? (sharing?.sharing ?? []) : [];
  const people = [
    ...sharers.filter((p) => p.id !== me),
    ...sharers.filter((p) => p.id === me).map((p) => ({ ...p, name: 'You' })),
  ];
  const one = people.find((p) => p.id === by)?.id;
  const query = { sort, author, shelf, ...(one ? { sharedBy: one } : { whose }) };
  const scope = JSON.stringify(query);
  const index = useBookLetters(query, prefs.loaded);
  const olderServer = index.error instanceof ApiError && index.error.code === 'server_too_old';
  const allBooks = useAllBooks(query, prefs.loaded && olderServer);
  const [wanted, setWanted] = useState<{ scope: string; offsets: number[] }>();
  const offsets = wanted?.scope === scope ? wanted.offsets : FIRST_PAGE;
  const pages = useBookPages(query, offsets, prefs.loaded && !olderServer);
  const first = pages[0]!;
  const loadError = olderServer ? allBooks.isError : first.isError;
  const total = olderServer ? allBooks.data?.length : first.data?.total;
  const onViewableItemsChanged = useCallback(
    ({ viewableItems }: { viewableItems: { index?: number | null }[] }) => {
      const visible = viewableItems.flatMap(({ index }) =>
        index == null ? [] : [Math.floor(index / BOOKS_PAGE_SIZE) * BOOKS_PAGE_SIZE],
      );
      setWanted((previous) => {
        const current = previous?.scope === scope ? previous.offsets : FIRST_PAGE;
        const next = [...new Set([...current, ...visible])];
        return next.length === current.length ? previous : { scope, offsets: next };
      });
    },
    [scope],
  );
  const [sorting, setSorting] = useState(false);
  const snack = useSnackbar();
  const invalidate = useInvalidateLibrary();
  const [shelfSheet, setShelfSheet] = useState<null | 'menu' | 'rename'>(null);
  const select = () => {
    setShelfSheet(null);
    selection?.dispatch({ type: 'start' });
  };
  const shelves = useShelves().data;
  const thisShelf = shelf ? allShelves(shelves).find((s) => s.id === shelf) : undefined;
  const addBooks = () =>
    router.push({
      pathname: '/pick',
      params: {
        for: 'shelf',
        id: shelf!,
        name: title,
        ...(thisShelf?.shared ? { whose: 'shared' } : {}),
      },
    });
  // Only once it's known whose it is, and so what the words are.
  const changeable = thisShelf && thisShelf.canChange !== false ? thisShelf : undefined;
  const deleteShelf = ({ id, name, shared }: Shelf) => {
    setShelfSheet(null);
    Alert.alert(`Delete the shelf “${name}”?`, deleteShelfText({ shared }), [
      { text: 'Keep it', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: async () => {
          try {
            await client.deleteShelf(id);
            router.back();
            snack.show(`Deleted the shelf “${name}”.`);
            await invalidate();
          } catch (e) {
            snack.show(e instanceof Error ? e.message : 'Couldn’t delete the shelf.');
          }
        },
      },
    ]);
  };
  const list = useRef<FlatList<BookSummary | undefined>>(null);
  const items = useMemo(() => {
    if (olderServer) return allBooks.data ?? [];
    // Unloaded rows keep their places, so a letter can jump straight to its page.
    const slots = Array.from({ length: total ?? 0 }, (): BookSummary | undefined => undefined);
    pages.forEach((page, n) =>
      page.data?.items.forEach((book, i) => {
        const at = offsets[n]! + i;
        if (at < slots.length) slots[at] = book;
      }),
    );
    return slots;
  }, [olderServer, allBooks.data, total, pages, offsets]);

  /** Where each letter starts. Only for the sorts that go by letter, and only for a long list. */
  const letters = useMemo(() => {
    const at = new Map<string, number>();
    if ((total ?? 0) < 30 || (sort !== 'title' && sort !== 'author')) return at;
    if (!olderServer) return new Map(index.data?.letters.map((l) => [l.letter, l.offset]));
    items.forEach((b, i) => {
      if (!b) return;
      const l = bookListLetter(sort, b.sortTitle, b.authors[0]?.name);
      if (!at.has(l)) at.set(l, i);
    });
    return at;
  }, [items, total, sort, olderServer, index.data]);
  const missedPages = olderServer
    ? []
    : pages.slice(1).filter((page) => page.isError && !page.data);
  const indexFailed = !olderServer && index.isError && (sort === 'title' || sort === 'author');

  const right = letters.size ? LETTER_STRIP_WIDTH + 4 : 16;
  const columns = view === 'list' ? 1 : Math.max(3, Math.floor((width - 16 - right) / 150));
  const tile = Math.floor((width - 16 - right - 12 * (columns - 1)) / columns);
  // Every row is as tall as the tallest can be, so a letter can be jumped to without drawing what's above.
  const row =
    view === 'list'
      ? Math.max(76, 16 + Math.ceil(68 * fontScale))
      : tileHeight(tile, fontScale, index.data?.hasSharedBy ?? items.some((b) => b?.sharedBy)) + 16;

  useEffect(() => {
    list.current?.scrollToOffset({ offset: 0, animated: false });
  }, [sort, view, one]);

  return (
    <View className="flex-1 bg-bg">
      <TopBar
        title={title ?? 'All books'}
        onBack={() => (selection?.state.active ? selection.end() : router.back())}
        actions={
          <>
            <IconButton
              icon={view === 'gallery' ? 'list' : 'grid'}
              label={view === 'gallery' ? 'Show as a list' : 'Show as a gallery'}
              onPress={() => prefs.setView(view === 'gallery' ? 'list' : 'gallery')}
            />
            <IconButton
              icon="more"
              label={shelf ? 'More for this shelf' : 'More for these books'}
              onPress={() => setShelfSheet('menu')}
            />
          </>
        }
      />
      <View className="flex-row items-center justify-between px-4 pb-3">
        <Text variant="caption" muted>
          {[total == null ? ' ' : plural(total, 'book'), thisShelf?.shared && 'Shared']
            .filter(Boolean)
            .join(' · ')}
        </Text>
        <Chip
          label={SORTS.find((s) => s.value === sort)!.chip}
          icon="sort"
          onPress={() => setSorting(true)}
        />
      </View>
      {people.length > 1 ? (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          style={{ flexGrow: 0 }}
          contentContainerClassName="gap-2 px-4 pb-3"
        >
          {[{ id: undefined, name: 'Everyone' }, ...people].map((p) => (
            <Chip
              key={p.id ?? ''}
              label={p.name}
              selected={one === p.id}
              onPress={() => setBy(p.id)}
            />
          ))}
        </ScrollView>
      ) : null}
      {loadError && total == null ? (
        <View className="gap-3 px-4 pt-6">
          <Text variant="heading">Couldn’t load your books</Text>
          <Text muted>Check that your server is reachable, then try again.</Text>
          <Button
            label="Try again"
            onPress={() => void (olderServer ? allBooks.refetch() : first.refetch())}
          />
        </View>
      ) : total == null ? (
        <ActivityIndicator className="pt-10" />
      ) : (
        <View className="flex-1">
          <FlatList
            extraData={selection?.state}
            ref={list}
            // The number of columns can't change on a mounted list.
            key={`${scope}-${view}-${columns}`}
            data={items}
            numColumns={columns}
            keyExtractor={(b, i) => `${i}:${b?.id ?? ''}`}
            getItemLayout={(_d, index) => ({ length: row, offset: row * index, index })}
            onViewableItemsChanged={onViewableItemsChanged}
            viewabilityConfig={VIEWABILITY}
            renderItem={({ item }) => (
              <View style={{ height: row }}>
                {item ? (
                  view === 'list' ? (
                    <BookRow book={item} selectable />
                  ) : (
                    <BookTile book={item} width={tile} selectable />
                  )
                ) : (
                  <View
                    accessible={false}
                    className="rounded-md bg-surface-2"
                    style={{ width: view === 'list' ? undefined : tile, height: row - 16 }}
                  />
                )}
              </View>
            )}
            columnWrapperStyle={columns > 1 ? { gap: 12, paddingLeft: 16 } : undefined}
            contentContainerStyle={{
              paddingBottom: insets.bottom + 24,
              paddingRight: view === 'list' && letters.size ? LETTER_STRIP_WIDTH - 8 : 0,
            }}
            showsVerticalScrollIndicator={!letters.size}
            initialNumToRender={8}
            ListEmptyComponent={
              <View className="gap-4 px-4 pt-6">
                <Text muted>
                  {whose === 'mine'
                    ? 'No books of your own yet. Only you see the books that you add, until you share them.'
                    : whose === 'shared'
                      ? 'Nothing is shared here now.'
                      : 'No books here yet.'}
                </Text>
                {shelf || whose === 'mine' ? (
                  <Button
                    label="Add books"
                    icon="plus"
                    onPress={shelf ? addBooks : () => router.push('/sources')}
                  />
                ) : null}
              </View>
            }
          />
          {letters.size ? (
            <LetterStrip
              letters={[...letters.keys()]}
              onLetter={(l) => {
                const at = letters.get(l);
                if (at == null || at >= total) return;
                list.current?.scrollToOffset({
                  offset: Math.floor(at / columns) * row,
                  animated: false,
                });
              }}
            />
          ) : null}
          {indexFailed || missedPages.length ? (
            <View className="flex-row items-center gap-3 px-4 py-2">
              <Text muted>
                {missedPages.length
                  ? 'Some books couldn’t be loaded.'
                  : 'The letter strip couldn’t be loaded.'}
              </Text>
              <Button
                label="Try again"
                variant="text"
                onPress={() => {
                  if (indexFailed) void index.refetch();
                  for (const page of missedPages) void page.refetch();
                }}
              />
            </View>
          ) : null}
        </View>
      )}
      <BookSelectionBar
        total={olderServer && allBooks.isPlaceholderData ? 0 : total}
        shelf={thisShelf}
        bottom={insets.bottom}
        all={(current) =>
          olderServer && allBooks.data && !allBooks.isPlaceholderData
            ? Promise.resolve(allBooks.data)
            : loadBookPages((offset, limit) => client.books({ ...query, offset, limit }), current)
        }
      />
      <ChoiceSheet
        visible={sorting}
        onClose={() => setSorting(false)}
        title="Sort by"
        options={SORTS.filter((s) => !(author && s.value === 'author'))}
        value={sort}
        onChange={prefs.setSort}
      />
      {shelf ? null : (
        <Sheet
          visible={shelfSheet === 'menu'}
          onClose={() => setShelfSheet(null)}
          title={title ?? 'All books'}
        >
          <SheetAction icon="check" label="Select" onPress={select} />
        </Sheet>
      )}
      {shelf ? (
        <>
          <Sheet
            visible={shelfSheet === 'menu'}
            onClose={() => setShelfSheet(null)}
            title={title ?? 'Shelf'}
            note={thisShelf && shelfSharedLine(thisShelf)}
          >
            <SheetAction
              icon="plus"
              label="Add books"
              onPress={() => {
                setShelfSheet(null);
                addBooks();
              }}
            />
            {changeable ? (
              <SheetAction icon="pencil" label="Rename" onPress={() => setShelfSheet('rename')} />
            ) : null}
            <SheetAction icon="check" label="Select" onPress={select} />
            {changeable ? (
              <>
                <View className="mx-6 border-t border-border" />
                <SheetAction
                  icon="trash"
                  label="Delete shelf"
                  danger
                  onPress={() => deleteShelf(changeable)}
                />
              </>
            ) : null}
          </Sheet>
          <ShelfNameSheet
            shelf={{ id: shelf, name: thisShelf?.name ?? title ?? '' }}
            visible={shelfSheet === 'rename' && !!changeable}
            onClose={() => setShelfSheet(null)}
            onSaved={(s) => router.setParams({ title: s.name })}
          />
        </>
      ) : null}
    </View>
  );
}
