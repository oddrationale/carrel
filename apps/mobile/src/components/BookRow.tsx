import { sharedLine, type BookSummary } from '@carrel/client';
import { memo } from 'react';
import { Pressable, View } from 'react-native';

import { useCoverSource } from '@/api/queries';
import { authorLine } from '@/lib/format';
import { useTheme } from '@/theme/ThemeProvider';

import { useBookPress } from './BookSelection';
import { hereLine } from './BookTile';
import { CheckBox } from './CheckBox';
import { Cover } from './Cover';
import { Text } from './Text';

/** Book list row: 40dp typographic thumb, title, author (prototype search "Books" rows). */
export const BookRow = memo(function BookRow({
  book,
  caption,
  onPress,
  selectable = false,
}: {
  book: BookSummary;
  caption?: string;
  onPress?: () => void;
  selectable?: boolean;
}) {
  const cover = useCoverSource();
  const { colors } = useTheme();
  const { active, checked, here, props } = useBookPress(book, selectable, onPress);
  // (With a line of its own it is about something else.)
  const line =
    caption ??
    [hereLine(here), authorLine(book.authors), sharedLine(book)].filter(Boolean).join(' · ');
  return (
    <Pressable
      {...props}
      accessibilityLabel={[book.title, line].filter(Boolean).join(', ')}
      android_ripple={{ color: colors['surface-2'] }}
      className="min-h-18 flex-row items-center gap-4 px-4 py-2"
    >
      {active && <CheckBox on={checked} />}
      <View style={{ opacity: here === false ? 0.45 : 1 }}>
        <Cover
          title={book.title}
          color={book.coverColor}
          ink={book.coverInk}
          source={cover(book.coverUrl ? `${book.coverUrl}&size=sm` : null)}
          aspect={book.coverAspect}
          width={40}
          fit="center"
          variant="thumb"
        />
      </View>
      <View className="min-w-0 flex-1">
        <Text variant="body-strong" muted={here === false} numberOfLines={2}>
          {book.title}
        </Text>
        <Text variant="caption" muted numberOfLines={1}>
          {line}
        </Text>
      </View>
    </Pressable>
  );
});
