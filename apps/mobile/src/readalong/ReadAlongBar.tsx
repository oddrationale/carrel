import { ActivityIndicator, Pressable, View } from 'react-native';

import { player, usePlayButton, usePlayerState } from '@/audio';
import { chapterAt, useNowPlaying } from '@/audio/nowPlaying';
import { IconButton } from '@/components/Button';
import { PlayIcon } from '@/components/PlayIcon';
import { Text } from '@/components/Text';
import { timeLeft } from '@/lib/format';
import type { Palette } from '@carrel/ui-tokens';

/**
 * Read-along bar (prototype `.ra`): replay 30 · play/pause · "Reading along"/"Paused" + time left ·
 * speed chip · close, with a thin chapter progress line. Tapping the words opens the player. Colours come from the reader's page palette
 * (light, sepia or dark), not the app theme.
 */
export function ReadAlongBar({
  pal,
  synced,
  starting,
  onOpen,
  onSpeed,
  onClose,
}: {
  pal: Palette;
  synced: boolean;
  starting: boolean;
  /** The words in the middle open the player. */
  onOpen: () => void;
  onSpeed: () => void;
  onClose: () => void;
}) {
  const st = usePlayerState();
  const button = usePlayButton();
  const { book, skipBack } = useNowPlaying();
  const chapters = book?.chapters ?? [];
  const { chapter } = chapterAt(chapters, st.positionMs);
  const chStart = chapter?.startMs ?? 0;
  const chEnd = chapter?.endMs ?? (st.durationMs || book?.durationMs || 0);
  const len = Math.max(1, chEnd - chStart);
  const into = Math.max(0, st.positionMs - chStart);
  const title = starting
    ? 'Starting…'
    : button.loading
      ? 'Loading…'
      : button.on
        ? 'Reading along'
        : 'Paused';
  const caption =
    !synced && !starting
      ? 'No read-along here'
      : `${timeLeft((chEnd - st.positionMs) / (st.rate || 1))} in chapter`;
  const rate = `${st.rate}×`;
  return (
    <View
      accessibilityLabel="Read-along"
      className="mx-2 mb-2 h-16 flex-row items-center gap-1 overflow-hidden rounded-lg pl-2 pr-1"
      style={{
        backgroundColor: pal.surface,
        borderWidth: 1,
        borderColor: pal.border,
        boxShadow: '0 4px 24px rgba(0,0,0,0.12)',
      }}
    >
      <IconButton
        icon="replay30"
        size={26}
        color={pal.text}
        seconds={skipBack}
        label={`Back ${skipBack} seconds`}
        onPress={() => void player.skipBack()}
      />
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={button.on ? 'Pause' : 'Play'}
        accessibilityState={{ busy: starting || button.loading }}
        onPress={() => player.toggle()}
        className="h-12 w-12 items-center justify-center rounded-full"
        style={{ backgroundColor: pal['primary-fill'] }}
      >
        {starting ? (
          <ActivityIndicator size="small" color={pal['on-primary-fill']} />
        ) : (
          <PlayIcon
            size={24}
            color={pal['on-primary-fill']}
            strokeWidth={{ play: 1.5, pause: 2 }}
          />
        )}
      </Pressable>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${title}, ${caption}. Open player`}
        accessibilityLiveRegion="polite"
        onPress={onOpen}
        className="h-full min-w-0 flex-1 justify-center pl-3"
      >
        <Text variant="body-strong" tone="none" numberOfLines={1} style={{ color: pal.text }}>
          {title}
        </Text>
        <Text variant="caption" tone="none" numberOfLines={1} style={{ color: pal['text-muted'] }}>
          {caption}
        </Text>
      </Pressable>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Playback speed ${rate}`}
        onPress={onSpeed}
        hitSlop={{ top: 6, bottom: 6 }}
        className="h-9 min-w-[52px] items-center justify-center rounded-full px-3"
        style={{ borderWidth: 1, borderColor: pal.outline }}
      >
        <Text
          variant="caption"
          tone="none"
          style={{ color: pal.text, fontWeight: '600', fontVariant: ['tabular-nums'] }}
        >
          {rate}
        </Text>
      </Pressable>
      <IconButton
        icon="close"
        size={22}
        color={pal.text}
        label="Stop read-along"
        onPress={onClose}
      />
      <View
        pointerEvents="none"
        style={{
          position: 'absolute',
          left: 0,
          right: 0,
          bottom: 0,
          height: 3,
          backgroundColor: pal.track,
        }}
      >
        <View
          style={{
            width: `${Math.min(100, (into / len) * 100)}%`,
            height: 3,
            backgroundColor: pal.progress,
          }}
        />
      </View>
    </View>
  );
}
