import { sharedLine, type BookSummary } from '@carrel/client';
import { Pressable, View } from 'react-native';

import { useCoverSource } from '@/api/queries';
import { authorLine } from '@/lib/format';

import { useTheme } from '@/theme/ThemeProvider';

import { useBookPress } from './BookSelection';
import { CheckBox } from './CheckBox';
import { Cover } from './Cover';
import { Icon } from './Icon';
import { ProgressBar } from './ProgressBar';
import { Text } from './Text';

/** A cover with its title and author under it: the Library's shelves and the All books gallery. */
export function BookTile({
  book,
  width,
  showProgress,
  selectable = false,
}: {
  book: BookSummary;
  width: number;
  showProgress?: boolean;
  selectable?: boolean;
}) {
  const cover = useCoverSource();
  const { active, checked, props } = useBookPress(book, selectable);
  return (
    <Pressable
      {...props}
      accessibilityLabel={[book.title, authorLine(book.authors), sharedLine(book)]
        .filter(Boolean)
        .join(', ')}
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
      {active && (
        <View pointerEvents="none" className="absolute right-1 top-1 z-10 rounded-md bg-surface">
          <CheckBox on={checked} />
        </View>
      )}
      {showProgress ? <ProgressBar value={book.progress?.fraction ?? 0} className="mt-1" /> : null}
      <View>
        <Text variant="caption" style={{ fontSize: 15, lineHeight: 20 }} numberOfLines={2}>
          {book.title}
        </Text>
        <View className="flex-row items-center gap-1.5">
          <Text
            variant="caption"
            muted
            numberOfLines={1}
            className="shrink"
            style={{ fontSize: 13, lineHeight: 18 }}
          >
            {authorLine(book.authors)}
          </Text>
          {/* One's own only have the sign, since they can be many. */}
          {book.shared && !book.sharedBy ? <SharedSign /> : null}
        </View>
        {book.sharedBy ? (
          <View className="flex-row items-center gap-1">
            <SharedSign />
            <Text
              variant="caption"
              muted
              numberOfLines={1}
              className="shrink"
              style={{ fontSize: 13, lineHeight: 18 }}
            >
              {book.sharedBy.name}
            </Text>
          </View>
        ) : null}
      </View>
    </Pressable>
  );
}

function SharedSign() {
  const { colors } = useTheme();
  return <Icon name="people" size={13} color={colors['text-muted']} />;
}

/**
 * The most room a tile takes (a two-line title, and who shared it where others' books are), so a gallery can work
 * out where each row is.
 */
export const tileHeight = (width: number, fontScale: number, others: boolean) =>
  Math.round(width * 1.5) + 8 + Math.ceil((others ? 76 : 58) * fontScale);
