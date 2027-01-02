import { router } from 'expo-router';
import { Pressable, View } from 'react-native';

import { player, usePlayButton, usePlayerState } from '@/audio';
import { WAITING_FOR_CONNECTION } from '@/audio/expoAudio';
import { chapterAt, useNowPlaying } from '@/audio/nowPlaying';
import { useCoverSource } from '@/api/queries';
import { timeLeft } from '@/lib/format';
import { useTheme } from '@/theme/ThemeProvider';

import { IconButton } from './Button';
import { Cover } from './Cover';
import { PlayIcon } from './PlayIcon';
import { Text } from './Text';

/** Height including its 8dp outer margin, for snackbar/scroll insets. */
export const MINI_PLAYER_SPACE = 72;

/**
 * Mini player (prototype `.mini`): floating surface card above the nav bar with cover, title,
 * "1. Loomings · 9 min left", back 30 and play/pause, and a thin chapter progress line.
 */
export function MiniPlayer() {
  const { book, skipBack } = useNowPlaying();
  const st = usePlayerState();
  const button = usePlayButton();
  const { colors } = useTheme();
  const cover = useCoverSource();
  if (!book || st.idle) return null;
  const { chapter, index } = chapterAt(book.chapters, st.positionMs);
  const chStart = chapter?.startMs ?? 0;
  const chEnd = chapter?.endMs ?? (st.durationMs || book.durationMs);
  const into = Math.max(0, st.positionMs - chStart);
  const len = Math.max(1, chEnd - chStart);
  // "1. Loomings" when chapters have names; plain "Chapter 3" when that is all the title says.
  const named = chapter ? chapter.title.replace(/^Chapter\s+\w+\s*[:.·-]?\s*/i, '') : '';
  const where = chapter ? (named ? `${index + 1}. ${named}` : chapter.title) : book.author;
  const place = `${where} · ${timeLeft((chEnd - st.positionMs) / (st.rate || 1))}`;
  const caption =
    st.error ?? (st.reconnecting ? WAITING_FOR_CONNECTION : button.loading ? 'Loading…' : place);
  return (
    // zIndex: expo-router's TabSlot gives the focused screen zIndex 1, which would swallow touches.
    <View className="px-3 pb-2" style={{ zIndex: 2 }}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${book.title}, ${caption}. Open player`}
        onPress={() => router.push('/player')}
        className="h-16 flex-row items-center gap-3 overflow-hidden rounded-md bg-surface pl-3"
        style={{
          boxShadow: '0 1px 3px rgba(0,0,0,0.12), 0 4px 12px rgba(0,0,0,0.08)',
          borderWidth: 1,
          borderColor: colors.border,
        }}
      >
        <Cover
          title={book.title}
          color={book.coverColor}
          ink={book.coverInk}
          source={cover(book.coverUrl ? `${book.coverUrl}&size=sm` : null)}
          aspect={book.coverAspect}
          width={32}
          fit="center"
          variant="thumb"
        />
        <View className="min-w-0 flex-1">
          <Text variant="body-strong" numberOfLines={1}>
            {book.title}
          </Text>
          <Text variant="caption" muted numberOfLines={1}>
            {caption}
          </Text>
        </View>
        <IconButton
          icon="replay30"
          seconds={skipBack}
          label={`Back ${skipBack} seconds`}
          onPress={() => void player.skipBack()}
        />
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={button.on ? 'Pause' : 'Play'}
          accessibilityState={{ busy: button.loading }}
          onPress={() => player.toggle()}
          className="mr-1 h-12 w-12 items-center justify-center"
        >
          <PlayIcon size={26} color={colors.text} />
        </Pressable>
        <View
          pointerEvents="none"
          style={{
            position: 'absolute',
            left: 0,
            right: 0,
            bottom: 0,
            height: 2,
            backgroundColor: 'transparent',
          }}
        >
          <View
            style={{ width: `${(into / len) * 100}%`, height: 2, backgroundColor: colors.progress }}
          />
        </View>
      </Pressable>
    </View>
  );
}
