import { sharedLine, type BookSummary } from '@carrel/client';
import { Pressable, View } from 'react-native';
import { router } from 'expo-router';

import { useCoverSource } from '@/api/queries';
import { authorLine } from '@/lib/format';
import { useTheme } from '@/theme/ThemeProvider';

import { Cover } from './Cover';
import { Text } from './Text';

/** Book list row: 40dp typographic thumb, title, author (prototype search "Books" rows). */
export function BookRow({
  book,
  caption,
  onPress,
}: {
  book: BookSummary;
  caption?: string;
  onPress?: () => void;
}) {
  const cover = useCoverSource();
  const { colors } = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress ?? (() => router.push({ pathname: '/book/[id]', params: { id: book.id } }))}
      android_ripple={{ color: colors['surface-2'] }}
      className="min-h-18 flex-row items-center gap-4 px-4 py-2"
    >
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
      <View className="min-w-0 flex-1">
        <Text variant="body-strong" numberOfLines={2}>
          {book.title}
        </Text>
        <Text variant="caption" muted numberOfLines={1}>
          {caption ?? [authorLine(book.authors), sharedLine(book)].filter(Boolean).join(' · ')}
        </Text>
      </View>
    </Pressable>
  );
}
