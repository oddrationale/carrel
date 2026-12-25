import { allShelves, type BookSummary, type Shelf } from '@carrel/client';
import { useState } from 'react';
import { ScrollView, View, useWindowDimensions } from 'react-native';
import { useInvalidateLibrary, useShelves } from '@/api/queries';
import { plural } from '@/lib/format';
import { useSession } from '@/session/SessionProvider';
import { useSnackbar } from '@/ui/Snackbar';
import { Button } from './Button';
import { message } from './SharingSheet';
import { Sheet } from './Sheet';
import { SheetAction } from './SheetAction';
import { Text } from './Text';

/** Which shelf the selected books go on. */
export function PickShelfSheet({
  onPick,
  onClose,
}: {
  onPick: (shelf: Shelf) => void;
  onClose: () => void;
}) {
  const { height } = useWindowDimensions();
  const shelves = useShelves();
  const choices = allShelves(shelves.data);
  return (
    <Sheet
      visible
      title="Add to shelf"
      onClose={onClose}
      footer={
        <View className="flex-1 flex-row justify-end">
          <Button size="sm" label="Cancel" onPress={onClose} />
        </View>
      }
    >
      {shelves.isPending ? (
        <Text className="px-6">Loading…</Text>
      ) : shelves.isError ? (
        <Text className="px-6" tone="danger">
          Can’t load shelves.
        </Text>
      ) : choices.length ? (
        <ScrollView style={{ maxHeight: height * 0.45 }}>
          {choices.map((item) => (
            <SheetAction
              key={item.id}
              icon={item.shared ? 'people' : 'library'}
              label={item.name}
              caption={item.shared ? 'Shared' : undefined}
              onPress={() => onPick(item)}
            />
          ))}
        </ScrollView>
      ) : (
        <Text className="px-6">No shelves yet.</Text>
      )}
    </Sheet>
  );
}

/** Takes the selected books off the shelf they're shown on. */
export function TakeOffShelfSheet({
  shelf,
  books,
  onClose,
  onDone,
}: {
  shelf: Shelf;
  books: BookSummary[];
  onClose: () => void;
  onDone: () => void;
}) {
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string>();
  const { client } = useSession();
  const snack = useSnackbar();
  const invalidate = useInvalidateLibrary();

  async function takeOff() {
    setRunning(true);
    setError(undefined);
    try {
      for (const book of books) await client.removeFromShelf(shelf.id, book.id);
      snack.show(`Removed ${plural(books.length, 'book')} from ${shelf.name}.`);
      onDone();
    } catch (e) {
      setError(message(e));
      setRunning(false);
    } finally {
      void invalidate();
    }
  }

  return (
    <Sheet
      visible
      title={`Remove from ${shelf.name}?`}
      onClose={() => !running && onClose()}
      footer={
        <View className="flex-1 flex-row flex-wrap justify-end gap-2">
          <Button size="sm" label="Cancel" onPress={onClose} disabled={running} />
          <Button
            size="sm"
            variant="primary"
            label={`Remove ${plural(books.length, 'book')}`}
            onPress={() => void takeOff()}
            loading={running}
          />
        </View>
      }
    >
      <View className="gap-2 px-6">
        <Text>{`The books stay in ${shelf.shared ? 'the library. This changes the shelf for everyone.' : 'your library.'}`}</Text>
        {error ? (
          <Text tone="danger" accessibilityRole="alert">
            {error}
          </Text>
        ) : null}
      </View>
    </Sheet>
  );
}
