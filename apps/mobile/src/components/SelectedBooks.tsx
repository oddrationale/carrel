import type { BookSummary } from '@carrel/client';
import { FlatList, View } from 'react-native';

import { authorLine, plural } from '@/lib/format';

import { IconButton } from './Button';
import { Sheet } from './Sheet';
import { Text } from './Text';
import { useOnlyYours } from './useOnlyYours';

/** What is selected, by title, also what a search or a filter has put out of sight. */
export function SelectedBooks({
  books,
  visible,
  onlyMine,
  onRemove,
  onClose,
}: {
  books: BookSummary[];
  visible: boolean;
  /** Mark those that aren't shared, where that matters. */
  onlyMine?: boolean;
  onRemove: (id: string) => void;
  onClose: () => void;
}) {
  const onlyYours = useOnlyYours();
  const lineOf = (b: BookSummary) =>
    [authorLine(b.authors), onlyMine && onlyYours(b.id) && 'Only you see it']
      .filter(Boolean)
      .join(' · ');
  return (
    <Sheet visible={visible} onClose={onClose} title={`${plural(books.length, 'book')} selected`}>
      {(heading) => (
        <>
          {heading}
          <FlatList
            data={books}
            extraData={onlyYours}
            keyExtractor={(b) => b.id}
            style={{ flexGrow: 0, flexShrink: 1 }}
            renderItem={({ item: b }) => (
              <View className="min-h-14 flex-row items-center gap-2 py-1 pl-6 pr-3">
                <View className="min-w-0 flex-1">
                  <Text variant="body-strong" numberOfLines={1}>
                    {b.title}
                  </Text>
                  {lineOf(b) ? (
                    <Text variant="caption" muted numberOfLines={1}>
                      {lineOf(b)}
                    </Text>
                  ) : null}
                </View>
                <IconButton
                  icon="close"
                  size={20}
                  label={`Leave out ${b.title}`}
                  onPress={() => onRemove(b.id)}
                />
              </View>
            )}
          />
        </>
      )}
    </Sheet>
  );
}
