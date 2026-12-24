import {
  allShelves,
  deleteShelfText,
  shelfSharedLine,
  type BookSort,
  type BooksQuery,
  type BookSummary,
  type Shelf,
} from '@carrel/client';
import { router, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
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
  useAway,
  useLibraryLists,
  useBookList,
  useHome,
  useShelfLists,
  type BookList,
} from '@/api/library';
import { useInvalidateLibrary } from '@/api/queries';
import { useBookSelection, useBookSelectionBack } from '@/components/BookSelection';
import { BookSelectionBar } from '@/components/BookSelectionBar';
import { BookRow } from '@/components/BookRow';
import { BookTile, tileHeight } from '@/components/BookTile';
import { Button, IconButton } from '@/components/Button';
import { Chip } from '@/components/Chip';
import { LibraryFoot, NEEDS_CONNECTION, useAwayLine } from '@/components/LibraryNote';
import { LETTER_STRIP_WIDTH, LetterStrip } from '@/components/LetterStrip';
import { TopBar } from '@/components/Screen';
import { ChoiceSheet, Sheet } from '@/components/Sheet';
import { SheetAction } from '@/components/SheetAction';
import { ShelfNameSheet } from '@/components/ShelfSheets';
import { Text } from '@/components/Text';
import { plural } from '@/lib/format';
import { KEYS, storage } from '@/lib/storage';
import { offsetAfter } from '@/offline/library';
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

/** What is new waits while a finger or its swing moves the list. Another list doesn't. */
function useStill(list: BookList) {
  const [moving, setMoving] = useState(false);
  const [shown, setShown] = useState(list);
  const holds = moving && list.fromPhone && shown.fromPhone && shown.scope === list.scope;
  if (list.fromPhone && shown !== list && !holds) setShown(list);
  return { list: holds ? shown : list, setMoving };
}

const NO_LETTERS: BookList['letters'] = new Map();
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
  const sharing = useHome().data?.sharing;
  const away = useAway();
  const awayLine = useAwayLine();
  const { late } = useLibraryLists().state;
  const selection = useBookSelection();
  useBookSelectionBack();
  // Of the shared books: everyone's, or one person's, when several people share.
  const [by, setBy] = useState<string>();
  const me = session?.user.id;
  const sharers = whose === 'shared' ? (sharing ?? []) : [];
  const people = [
    ...sharers.filter((p) => p.id !== me),
    ...sharers.filter((p) => p.id === me).map((p) => ({ ...p, name: 'You' })),
  ];
  const one = people.find((p) => p.id === by)?.id;
  const query = { sort, author, shelf, ...(one ? { sharedBy: one } : { whose }) };
  const asked = useBookList(query, prefs.loaded);
  const { list: books, setMoving } = useStill(asked);
  const { scope, items, total } = books;
  // (The list keeps the function it was made with.)
  const onShown = useRef(asked.onShown);
  useEffect(() => {
    onShown.current = asked.onShown;
  });
  const onViewableItemsChanged = useCallback(
    ({ viewableItems }: { viewableItems: { index?: number | null }[] }) =>
      onShown.current(viewableItems.flatMap(({ index }) => index ?? [])),
    [],
  );
  const [sorting, setSorting] = useState(false);
  const snack = useSnackbar();
  const invalidate = useInvalidateLibrary();
  const [shelfSheet, setShelfSheet] = useState<null | 'menu' | 'rename'>(null);
  const select = () => {
    setShelfSheet(null);
    selection?.dispatch({ type: 'start' });
  };
  const shelves = useShelfLists().data;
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
  // Only for a long list.
  const letters = (total ?? 0) < 30 ? NO_LETTERS : books.letters;

  const right = letters.size ? LETTER_STRIP_WIDTH + 4 : 16;
  const columns = view === 'list' ? 1 : Math.max(3, Math.floor((width - 16 - right) / 150));
  const tile = Math.floor((width - 16 - right - 12 * (columns - 1)) / columns);
  // Every row is as tall as the tallest can be, so a letter can be jumped to without drawing what's above.
  const row =
    view === 'list'
      ? Math.max(76, 16 + Math.ceil(68 * fontScale))
      : tileHeight(tile, fontScale, books.hasSharedBy) + 16;

  useEffect(() => {
    list.current?.scrollToOffset({ offset: 0, animated: false });
  }, [sort, view, one]);

  // Books that come or go above don't move what is on screen.
  const offset = useRef(0);
  const before = useRef({ scope, items, row, columns });
  useLayoutEffect(() => {
    const was = before.current;
    before.current = { scope, items, row, columns };
    if (was.scope !== scope || was.columns !== columns) {
      offset.current = 0;
      return;
    }
    if (was.items === items || was.row !== row) return;
    const next = offsetAfter(was.items, items, { offset: offset.current, row, columns });
    if (next === offset.current) return;
    offset.current = next;
    list.current?.scrollToOffset({ offset: next, animated: false });
  }, [scope, items, row, columns]);

  const renderItem = useCallback(
    ({ item }: { item: BookSummary | undefined }) => (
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
    ),
    [row, tile, view],
  );
  const foot = awayLine ? 0 : insets.bottom;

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
        <Text variant="caption" muted className="shrink">
          {[
            total == null ? ' ' : plural(total, 'book'),
            thisShelf?.shared && 'Shared',
            late && 'Updating your library…',
          ]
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
      {books.failed ? (
        <View className="gap-3 px-4 pt-6">
          <Text variant="heading">Couldn’t load your books</Text>
          <Text muted>Check that your server is reachable, then try again.</Text>
          <Button label="Try again" onPress={books.tryAgain} />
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
            onScroll={(e) => {
              offset.current = e.nativeEvent.contentOffset.y;
            }}
            scrollEventThrottle={16}
            onScrollBeginDrag={() => setMoving(true)}
            onScrollEndDrag={(e) => {
              if (!e.nativeEvent.velocity?.y) setMoving(false);
            }}
            onMomentumScrollEnd={() => setMoving(false)}
            onViewableItemsChanged={onViewableItemsChanged}
            viewabilityConfig={VIEWABILITY}
            renderItem={renderItem}
            columnWrapperStyle={columns > 1 ? { gap: 12, paddingLeft: 16 } : undefined}
            contentContainerStyle={{
              paddingBottom: foot + 24,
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
                    disabled={away}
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
          {books.missing ? (
            <View className="flex-row items-center gap-3 px-4 py-2">
              <Text muted>
                {books.missing === 'books'
                  ? 'Some books couldn’t be loaded.'
                  : 'The letter strip couldn’t be loaded.'}
              </Text>
              <Button label="Try again" variant="text" onPress={books.tryAgain} />
            </View>
          ) : null}
        </View>
      )}
      <LibraryFoot />
      <BookSelectionBar
        total={books.waiting ? 0 : total}
        shelf={thisShelf}
        bottom={foot}
        all={books.all}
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
          note={away ? NEEDS_CONNECTION : undefined}
        >
          <SheetAction icon="check" label="Select" disabled={away} onPress={select} />
        </Sheet>
      )}
      {shelf ? (
        <>
          <Sheet
            visible={shelfSheet === 'menu'}
            onClose={() => setShelfSheet(null)}
            title={title ?? 'Shelf'}
            note={away ? NEEDS_CONNECTION : thisShelf && shelfSharedLine(thisShelf)}
          >
            <SheetAction
              icon="plus"
              label="Add books"
              disabled={away}
              onPress={() => {
                setShelfSheet(null);
                addBooks();
              }}
            />
            {changeable ? (
              <SheetAction
                icon="pencil"
                label="Rename"
                disabled={away}
                onPress={() => setShelfSheet('rename')}
              />
            ) : null}
            <SheetAction icon="check" label="Select" disabled={away} onPress={select} />
            {changeable ? (
              <>
                <View className="mx-6 border-t border-border" />
                <SheetAction
                  icon="trash"
                  label="Delete shelf"
                  danger
                  disabled={away}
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
