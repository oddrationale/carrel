import { booksForShelf, shelvesFor, type BookSummary, type Shelf } from '@carrel/client';
import { useState } from 'react';
import { ScrollView, View, useWindowDimensions } from 'react-native';
import { useAllBooks, useInvalidateLibrary, useShelves } from '@/api/queries';
import { plural } from '@/lib/format';
import { useSession } from '@/session/SessionProvider';
import { useSnackbar } from '@/ui/Snackbar';
import { Button } from './Button';
import { Sheet } from './Sheet';
import { SheetAction } from './SheetAction';
import { Text } from './Text';

export function ShelfSelectionSheet({
  books,
  removeFrom,
  onClose,
  onDone,
}: {
  books: BookSummary[];
  removeFrom?: Shelf;
  onClose: () => void;
  onDone: () => void;
}) {
  const [shelf, setShelf] = useState(removeFrom);
  const [done, setDone] = useState(new Set<string>());
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string>();
  const { client } = useSession();
  const snack = useSnackbar();
  const invalidate = useInvalidateLibrary();
  const { height } = useWindowDimensions();
  const shelves = useShelves();
  const fitting = shelvesFor(shelves.data, books);
  const members = useAllBooks({ shelf: shelf?.id }, !!shelf);
  const adding = !removeFrom;
  const applicable = booksForShelf(books, members, adding);
  const remaining = applicable?.filter((book) => !done.has(book.id)) ?? [];

  async function apply() {
    if (!shelf || !remaining.length) return;
    setRunning(true);
    setError(undefined);
    const changed = new Set(done);
    try {
      for (const book of remaining) {
        if (adding) await client.addToShelf(shelf.id, book.id);
        else await client.removeFromShelf(shelf.id, book.id);
        changed.add(book.id);
        setDone(new Set(changed));
      }
      snack.show(
        adding
          ? `Added ${plural(changed.size, 'book')} to ${shelf.name}.`
          : `Took ${plural(changed.size, 'book')} off ${shelf.name}.`,
      );
      onDone();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Couldn’t change the shelf. Try again.');
    } finally {
      if (changed.size) void invalidate();
      setRunning(false);
    }
  }

  return (
    <Sheet
      visible
      title={
        shelf ? (adding ? `Add to ${shelf.name}?` : `Take off ${shelf.name}?`) : 'Add to a shelf'
      }
      onClose={() => !running && onClose()}
      footer={
        <View className="flex-1 flex-row flex-wrap justify-end gap-2">
          {adding && shelf && !done.size ? (
            <Button
              size="sm"
              label="Other shelves"
              onPress={() => setShelf(undefined)}
              disabled={running}
            />
          ) : null}
          <Button size="sm" label="Close" onPress={onClose} disabled={running} />
          {shelf && remaining.length > 0 ? (
            <Button
              size="sm"
              variant="primary"
              label={
                running
                  ? `${done.size} changed…`
                  : `${adding ? 'Add' : 'Take off'} ${plural(remaining.length, 'book')}`
              }
              onPress={() => void apply()}
              loading={running}
            />
          ) : null}
        </View>
      }
    >
      {!shelf ? (
        shelves.isPending ? (
          <Text className="px-6">Loading shelves…</Text>
        ) : shelves.isError ? (
          <Text className="px-6" tone="danger">
            Couldn’t load your shelves.
          </Text>
        ) : fitting.length ? (
          <ScrollView style={{ maxHeight: height * 0.45 }}>
            {fitting.map((item) => (
              <SheetAction
                key={item.id}
                icon={item.shared ? 'people' : 'library'}
                label={item.name}
                caption={item.shared ? 'Shared' : undefined}
                onPress={() => setShelf(item)}
              />
            ))}
            {shelves.data.shared?.length && !fitting.some((s) => s.shared) ? (
              <Text variant="caption" muted className="px-6 pt-2">
                A shared shelf takes only shared books, and some of these aren’t.
              </Text>
            ) : null}
          </ScrollView>
        ) : (
          <Text className="px-6">Make a shelf from Shelves first.</Text>
        )
      ) : (
        <View className="gap-2 px-6">
          <Text>
            {members.isError
              ? 'Couldn’t check this shelf.'
              : !applicable
                ? 'Checking this shelf…'
                : done.size > 0
                  ? `${done.size} of ${done.size + remaining.length} changed.`
                  : `${applicable.length} of ${books.length} selected. ${adding ? 'Books already on this shelf stay there.' : 'The books stay in your library.'}${shelf.shared ? ' The shelf changes for everyone here.' : ''}`}
          </Text>
          {error ? (
            <Text tone="danger" accessibilityRole="alert">
              {error}
            </Text>
          ) : null}
        </View>
      )}
    </Sheet>
  );
}
