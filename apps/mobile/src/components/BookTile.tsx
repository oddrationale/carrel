import type { BookSummary } from '@carrel/client';
import { router } from 'expo-router';
import { Pressable, View } from 'react-native';

import { useCoverSource } from '@/api/queries';
import { authorLine } from '@/lib/format';

import { Cover } from './Cover';
import { ProgressBar } from './ProgressBar';
import { Text } from './Text';

/** A cover with its title and author under it: the Library's shelves and the All books gallery. */
export function BookTile({
  book,
  width,
  showProgress,
}: {
  book: BookSummary;
  width: number;
  showProgress?: boolean;
}) {
  const cover = useCoverSource();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${book.title}, ${authorLine(book.authors)}`}
      onPress={() => router.push({ pathname: '/book/[id]', params: { id: book.id } })}
      style={{ width }}
      className="gap-2"
    >
      <Cover
        title={book.title}
        color={book.coverColor}
        ink={book.coverInk}
        source={cover(book.coverUrl ? `${book.coverUrl}&size=sm` : null)}
        aspect={book.coverAspect}
        width={width}
        variant="shelf"
      />
      {showProgress ? <ProgressBar value={book.progress?.fraction ?? 0} className="mt-1" /> : null}
      <View>
        <Text variant="caption" style={{ fontSize: 15, lineHeight: 20 }} numberOfLines={2}>
          {book.title}
        </Text>
        <Text variant="caption" muted numberOfLines={1} style={{ fontSize: 13, lineHeight: 18 }}>
          {authorLine(book.authors)}
        </Text>
      </View>
    </Pressable>
  );
}

/** The most room a tile takes (a two-line title), so a gallery can work out where each row is. */
export const tileHeight = (width: number, fontScale: number) =>
  Math.round(width * 1.5) + 8 + Math.ceil(58 * fontScale);
