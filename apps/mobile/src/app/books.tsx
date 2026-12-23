import type { BookSort, BooksQuery, BookSummary } from '@carrel/client';
import { router, useLocalSearchParams } from 'expo-router';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  FlatList,
  ScrollView,
  View,
  useWindowDimensions,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useAllBooks, useInvalidateLibrary, useSharing } from '@/api/queries';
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

/** The letter a book is filed under: its title without the article, or its first author's last name. */
function letterOf(book: BookSummary, sort: BookSort) {
  const by = sort === 'author' ? book.authors[0]?.name.trim().split(/\s+/).pop() : book.sortTitle;
  const c = (by ?? '')
    .normalize('NFD')
    .replace(/[^\p{L}\p{N}]/gu, '')
    .charAt(0)
    .toUpperCase();
  return /[A-Z]/.test(c) ? c : '#';
}

/** Every book, one's own, the shared ones, or an author's or a shelf's: as a gallery of covers or a list. */
export default function BooksScreen() {
  const { title, author, shelf, whose } = useLocalSearchParams<{
    title?: string;
    author?: string;
    shelf?: string;
    whose?: BooksQuery['whose'];
  }>();
  const insets = useSafeAreaInsets();
  const { width, fontScale } = useWindowDimensions();
  const prefs = useBooksPrefs();
  const { view, sort } = prefs;
  const { client, session } = useSession();
  const sharing = useSharing();
  // Of the shared books: everyone's, or one person's, when several people share.
  const [by, setBy] = useState<string>();
  const me = session?.user.id;
  const sharers = whose === 'shared' ? (sharing?.sharing ?? []) : [];
  const people = [
    ...sharers.filter((p) => p.id !== me),
    ...sharers.filter((p) => p.id === me).map((p) => ({ ...p, name: 'You' })),
  ];
  const one = people.find((p) => p.id === by)?.id;
  const books = useAllBooks(
    { sort, author, shelf, ...(one ? { sharedBy: one } : { whose }) },
    prefs.loaded,
  );
  const [sorting, setSorting] = useState(false);
  const snack = useSnackbar();
  const invalidate = useInvalidateLibrary();
  const [shelfSheet, setShelfSheet] = useState<null | 'menu' | 'rename'>(null);
  // Nobody without books of their own has any to share.
  const canShare = !!sharing?.ownCount;
  const select = () => {
    setShelfSheet(null);
    router.push({ pathname: '/select', params: { author, shelf } });
  };
  const addBooks = () =>
    router.push({ pathname: '/pick', params: { for: 'shelf', id: shelf!, name: title } });
  const deleteShelf = () => {
    setShelfSheet(null);
    Alert.alert(`Delete the shelf “${title}”?`, 'The books on it stay in your library.', [
      { text: 'Keep it', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: async () => {
          try {
            await client.deleteShelf(shelf!);
            router.back();
            snack.show(`Deleted the shelf “${title}”.`);
            await invalidate();
          } catch (e) {
            snack.show(e instanceof Error ? e.message : 'Couldn’t delete the shelf.');
          }
        },
      },
    ]);
  };
  const list = useRef<FlatList<BookSummary>>(null);
  const items = useMemo(() => books.data ?? [], [books.data]);

  /** Where each letter starts. Only for the sorts that go by letter, and only for a long list. */
  const letters = useMemo(() => {
    const at = new Map<string, number>();
    if (items.length < 30 || (sort !== 'title' && sort !== 'author')) return at;
    items.forEach((b, i) => {
      const l = letterOf(b, sort);
      if (!at.has(l)) at.set(l, i);
    });
    return at;
  }, [items, sort]);

  const right = letters.size ? LETTER_STRIP_WIDTH + 4 : 16;
  const columns = view === 'list' ? 1 : Math.max(3, Math.floor((width - 16 - right) / 150));
  const tile = Math.floor((width - 16 - right - 12 * (columns - 1)) / columns);
  // Every row is as tall as the tallest can be, so a letter can be jumped to without drawing what's above.
  const row =
    view === 'list'
      ? Math.max(76, 16 + Math.ceil(68 * fontScale))
      : tileHeight(
          tile,
          fontScale,
          items.some((b) => b.sharedBy),
        ) + 16;

  useEffect(() => {
    list.current?.scrollToOffset({ offset: 0, animated: false });
  }, [sort, view, one]);

  return (
    <View className="flex-1 bg-bg">
      <TopBar
        title={title ?? 'All books'}
        onBack={() => router.back()}
        actions={
          <>
            <IconButton
              icon={view === 'gallery' ? 'list' : 'grid'}
              label={view === 'gallery' ? 'Show as a list' : 'Show as a gallery'}
              onPress={() => prefs.setView(view === 'gallery' ? 'list' : 'gallery')}
            />
            {shelf || canShare ? (
              <IconButton
                icon="more"
                label={shelf ? 'More for this shelf' : 'More for these books'}
                onPress={() => setShelfSheet('menu')}
              />
            ) : null}
          </>
        }
      />
      <View className="flex-row items-center justify-between px-4 pb-3">
        <Text variant="caption" muted>
          {books.data ? plural(items.length, 'book') : ' '}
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
      {books.isError && !books.data ? (
        <View className="gap-3 px-4 pt-6">
          <Text variant="heading">Couldn’t load your books</Text>
          <Text muted>Check that your server is reachable, then try again.</Text>
          <Button label="Try again" onPress={() => books.refetch()} />
        </View>
      ) : !books.data ? (
        <ActivityIndicator className="pt-10" />
      ) : (
        <View className="flex-1">
          <FlatList
            ref={list}
            // The number of columns can't change on a mounted list.
            key={`${view}-${columns}`}
            data={items}
            numColumns={columns}
            keyExtractor={(b) => b.id}
            getItemLayout={(_d, index) => ({ length: row, offset: row * index, index })}
            renderItem={({ item }) => (
              <View style={{ height: row }}>
                {view === 'list' ? <BookRow book={item} /> : <BookTile book={item} width={tile} />}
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
              onLetter={(l) =>
                list.current?.scrollToOffset({
                  offset: Math.floor(letters.get(l)! / columns) * row,
                  animated: false,
                })
              }
            />
          ) : null}
        </View>
      )}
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
          <SheetAction icon="people" label="Select books to share…" onPress={select} />
        </Sheet>
      )}
      {shelf ? (
        <>
          <Sheet
            visible={shelfSheet === 'menu'}
            onClose={() => setShelfSheet(null)}
            title={title ?? 'Shelf'}
          >
            <SheetAction
              icon="plus"
              label="Add books"
              onPress={() => {
                setShelfSheet(null);
                addBooks();
              }}
            />
            <SheetAction icon="pencil" label="Rename" onPress={() => setShelfSheet('rename')} />
            {canShare ? (
              <SheetAction icon="people" label="Select books to share…" onPress={select} />
            ) : null}
            <View className="mx-6 border-t border-border" />
            <SheetAction icon="trash" label="Delete shelf" danger onPress={deleteShelf} />
          </Sheet>
          <ShelfNameSheet
            shelf={{ id: shelf, name: title ?? '' }}
            visible={shelfSheet === 'rename'}
            onClose={() => setShelfSheet(null)}
            onSaved={(s) => router.setParams({ title: s.name })}
          />
        </>
      ) : null}
    </View>
  );
}
