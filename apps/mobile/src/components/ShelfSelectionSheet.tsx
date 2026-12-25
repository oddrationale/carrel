import { allShelves, booksForShelf, type BookSummary, type Shelf } from '@carrel/client';
import { useState } from 'react';
import { ScrollView, View, useWindowDimensions } from 'react-native';
import { useAllBooks, useInvalidateLibrary, useShelves } from '@/api/queries';
import { plural } from '@/lib/format';
import { useSession } from '@/session/SessionProvider';
import { useSnackbar } from '@/ui/Snackbar';
import { Button } from './Button';
import { Sheet } from './Sheet';
import { SheetAction } from './SheetAction';
import { ShelveSheet } from './ShelveSheet';
import { Text } from './Text';

/** For the selected books: pick a shelf and put them on it, or take them off the one they're shown on. */
export function ShelfSelectionSheet({
  books,
  removeFrom,
  onClose,
  onDone,
  onGone,
}: {
  books: BookSummary[];
  removeFrom?: Shelf;
  onClose: () => void;
  onDone: () => void;
  onGone: (ids: string[]) => void;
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
  const choices = allShelves(shelves.data);
  const members = useAllBooks({ shelf: shelf?.id }, !!shelf);
  const adding = !removeFrom;
  const applicable = booksForShelf(books, members, adding);
  const remaining = applicable?.filter((book) => !done.has(book.id)) ?? [];

  async function takeOff() {
    if (!shelf || !remaining.length) return;
    setRunning(true);
    setError(undefined);
    const changed = new Set(done);
    try {
      for (const book of remaining) {
        await client.removeFromShelf(shelf.id, book.id);
        changed.add(book.id);
        setDone(new Set(changed));
      }
      snack.show(`Took ${plural(changed.size, 'book')} off ${shelf.name}.`);
      onDone();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Couldn’t change the shelf. Try again.');
    } finally {
      if (changed.size) void invalidate();
      setRunning(false);
    }
  }

  if (adding && shelf && applicable)
    return (
      <ShelveSheet
        shelf={shelf}
        books={applicable}
        onClose={onClose}
        onBack={() => setShelf(undefined)}
        onDone={onDone}
        onGone={onGone}
      />
    );

  return (
    <Sheet
      visible
      title={
        shelf ? (adding ? `Add to ${shelf.name}?` : `Take off ${shelf.name}?`) : 'Add to shelf'
      }
      onClose={() => !running && onClose()}
      footer={
        <View className="flex-1 flex-row flex-wrap justify-end gap-2">
          {adding && shelf ? (
            <Button size="sm" label="Other shelves" onPress={() => setShelf(undefined)} />
          ) : null}
          <Button size="sm" label="Close" onPress={onClose} disabled={running} />
          {!adding && remaining.length > 0 ? (
            <Button
              size="sm"
              variant="primary"
              label={
                running ? `${done.size} changed…` : `Take off ${plural(remaining.length, 'book')}`
              }
              onPress={() => void takeOff()}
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
        ) : choices.length ? (
          <ScrollView style={{ maxHeight: height * 0.45 }}>
            {choices.map((item) => (
              <SheetAction
                key={item.id}
                icon={item.shared ? 'people' : 'library'}
                label={item.name}
                caption={item.shared ? 'Shared' : undefined}
                onPress={() => setShelf(item)}
              />
            ))}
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
                  : `${applicable.length} of ${books.length} selected. The books stay in your library.${shelf.shared ? ' The shelf changes for everyone here.' : ''}`}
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
