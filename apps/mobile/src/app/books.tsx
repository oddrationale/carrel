import { allShelves } from '@carrel/client';
import { router, useLocalSearchParams } from 'expo-router';
import { ActivityIndicator, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useAway, useBookList, useShelfLists } from '@/api/library';
import { BookGrid, useStill } from '@/components/BookGrid';
import { useBookSelection, useBookSelectionBack } from '@/components/BookSelection';
import { BookSelectionBar } from '@/components/BookSelectionBar';
import { BooksMissing, BooksNotLoaded, BooksToolbar } from '@/components/BooksToolbar';
import { Button } from '@/components/Button';
import { useLibraries } from '@/components/LibrariesSheet';
import { LibraryFoot, useAwayLine } from '@/components/LibraryNote';
import { TopBar } from '@/components/Screen';
import { addBooksTo, ShelfMenu, ShelfSeenBy } from '@/components/ShelfMenu';
import { Text } from '@/components/Text';
import { useLibraryView } from '@/offline/hooks';
import { SORT_ORDERS } from '@/offline/library-view';

/** An author's books, a series, or a shelf that was opened from somewhere else than the Library tab. */
export default function BooksScreen() {
  const params = useLocalSearchParams<{
    title?: string;
    author?: string;
    series?: string;
    shelf?: string;
  }>();
  const { title, author, series } = params;
  // (A link may have it in capitals, and the server's ids, which it's compared with, have none. Or twice: a list.)
  const shelf = typeof params.shelf === 'string' ? params.shelf.toLowerCase() : undefined;
  const insets = useSafeAreaInsets();
  const [{ layout, sort }] = useLibraryView();
  const away = useAway();
  const awayLine = useAwayLine();
  const { two } = useLibraries();
  const selection = useBookSelection();
  useBookSelectionBack();
  // (A series has an order of its own.)
  const query = { ...(series === undefined ? { sort } : { series }), author, shelf };
  const asked = useBookList(query, true);
  const { list: books, setMoving } = useStill(asked);
  const { total } = books;
  const shelves = useShelfLists().data;
  const thisShelf = shelf ? allShelves(shelves).find((s) => s.id === shelf) : undefined;
  const foot = awayLine ? 0 : insets.bottom;

  return (
    <View className="flex-1 bg-bg">
      <TopBar
        title={thisShelf?.name ?? title ?? 'All books'}
        onBack={() => (selection?.state.active ? selection.end() : router.back())}
        // Only once it's known whose it is, and so what the words are.
        actions={
          thisShelf ? <ShelfMenu shelf={thisShelf} onDeleted={() => router.back()} /> : undefined
        }
      />
      <BooksToolbar
        total={total}
        about={
          thisShelf && (two || thisShelf.shared) ? <ShelfSeenBy shelf={thisShelf} /> : undefined
        }
        sorts={
          series !== undefined
            ? []
            : author
              ? SORT_ORDERS.filter((s) => s !== 'author')
              : SORT_ORDERS
        }
      />
      {books.failed ? (
        <BooksNotLoaded onAgain={books.tryAgain} />
      ) : total == null ? (
        <ActivityIndicator className="pt-10" />
      ) : (
        <>
          <BookGrid
            books={books}
            onShown={asked.onShown}
            setMoving={setMoving}
            layout={layout}
            foot={foot}
            empty={
              <View className="gap-4 px-4 pt-6">
                <Text muted>
                  {thisShelf
                    ? 'No books on this shelf yet.'
                    : series !== undefined
                      ? 'No books in this series.'
                      : author
                        ? 'No books by this author.'
                        : 'No books here yet.'}
                </Text>
                {thisShelf ? (
                  <Button
                    label="Add books"
                    icon="plus"
                    disabled={away}
                    onPress={() => addBooksTo(thisShelf)}
                  />
                ) : null}
              </View>
            }
          />
          <BooksMissing books={books} />
        </>
      )}
      <LibraryFoot />
      <BookSelectionBar
        total={books.waiting ? 0 : total}
        shelf={thisShelf}
        bottom={foot}
        all={books.all}
      />
    </View>
  );
}
