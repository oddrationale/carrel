import type { BookSummary } from '@carrel/client';
import { router } from 'expo-router';
import { Pressable, View } from 'react-native';

import { useListCover } from '@/api/queries';
import { useTheme } from '@/theme/ThemeProvider';

import { IconButton } from './Button';
import { Cover } from './Cover';
import { Text } from './Text';

/**
 * Carrel has opened where Continue isn't in sight: one line keeps the book one is in a tap away, as it is on the
 * front page.
 */
export function ContinueLine({ book, onDismiss }: { book: BookSummary; onDismiss: () => void }) {
  const { colors } = useTheme();
  const cover = useListCover(book);
  return (
    <View className="flex-row items-center border-t border-border bg-surface pr-1">
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Continue ${book.title}`}
        onPress={() => router.push({ pathname: '/book/[id]', params: { id: book.id } })}
        android_ripple={{ color: colors['surface-2'] }}
        className="min-h-16 min-w-0 flex-1 flex-row items-center gap-3 px-4 py-2"
      >
        <Cover
          title={book.title}
          color={book.coverColor}
          ink={book.coverInk}
          {...cover}
          aspect={book.coverAspect}
          width={32}
          fit="center"
          variant="thumb"
        />
        <View className="min-w-0 flex-1">
          <Text variant="caption" muted>
            Continue
          </Text>
          <Text variant="body-strong" numberOfLines={1}>
            {book.title}
          </Text>
        </View>
      </Pressable>
      <IconButton icon="close" size={20} label="Dismiss Continue" onPress={onDismiss} />
    </View>
  );
}
