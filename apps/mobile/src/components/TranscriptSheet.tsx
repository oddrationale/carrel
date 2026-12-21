import { provenanceLine, type TranscriptSegment } from '@carrel/client';
import { useEffect, useRef } from 'react';
import { ActivityIndicator, FlatList, Pressable, View, useWindowDimensions } from 'react-native';

import { player, usePlayerState } from '@/audio';
import { useTranscript } from '@/api/queries';
import { Button } from '@/components/Button';
import { Sheet } from '@/components/Sheet';
import { Text } from '@/components/Text';
import { clock } from '@/lib/format';
import { useTheme } from '@/theme/ThemeProvider';

/** The segment playing at `ms`: the last one that starts at or before it (-1 before the first). */
function segmentAt(segments: TranscriptSegment[], ms: number): number {
  let lo = 0;
  let hi = segments.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (segments[mid]!.startMs <= ms) {
      found = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return found;
}

/** How long after the listener scrolls the list stops following the audio. */
const HOLD_MS = 5000;

/**
 * An audiobook's transcript (#61): the line playing is highlighted and kept in view; tap a line to
 * listen from there.
 */
export function TranscriptSheet({
  editionId,
  visible,
  onClose,
}: {
  editionId: string;
  visible: boolean;
  onClose: () => void;
}) {
  const { height } = useWindowDimensions();
  const { colors } = useTheme();
  const st = usePlayerState();
  const q = useTranscript(editionId, visible);
  const segments = q.data?.segments ?? [];
  const current = segmentAt(segments, st.positionMs);
  const list = useRef<FlatList<TranscriptSegment>>(null);
  const heldUntil = useRef(0);

  useEffect(() => {
    if (!visible || current < 0 || Date.now() < heldUntil.current) return;
    list.current?.scrollToIndex({ index: current, viewPosition: 0.3, animated: true });
  }, [visible, current]);

  const hold = () => {
    heldUntil.current = Date.now() + HOLD_MS;
  };

  return (
    <Sheet
      visible={visible}
      onClose={onClose}
      title="Transcript"
      note={q.data ? provenanceLine(q.data.provenance) || undefined : undefined}
    >
      {q.isLoading ? (
        <ActivityIndicator className="py-8" />
      ) : q.isError ? (
        <View className="gap-3 px-6 py-4">
          <Text muted>Couldn’t load the transcript.</Text>
          <View className="flex-row">
            <Button label="Try again" size="sm" onPress={() => void q.refetch()} />
          </View>
        </View>
      ) : segments.length === 0 ? (
        <Text muted className="px-6 py-4">
          This transcript is empty.
        </Text>
      ) : (
        <FlatList
          ref={list}
          data={segments}
          style={{ maxHeight: height * 0.6 }}
          keyExtractor={(s, i) => `${i}:${s.startMs}`}
          initialNumToRender={30}
          onScrollBeginDrag={hold}
          onScrollEndDrag={hold}
          onScrollToIndexFailed={(info) => {
            // Rows vary in height: jump near it, then try again once those rows are laid out.
            list.current?.scrollToOffset({
              offset: info.averageItemLength * info.index,
              animated: false,
            });
            setTimeout(() => {
              if (info.index < segments.length) {
                list.current?.scrollToIndex({
                  index: info.index,
                  viewPosition: 0.3,
                  animated: false,
                });
              }
            }, 100);
          }}
          renderItem={({ item, index }) => {
            const on = index === current;
            return (
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ selected: on }}
                accessibilityHint="Plays from this line"
                android_ripple={{ color: colors['surface-2'] }}
                onPress={() => {
                  heldUntil.current = 0;
                  void player.seekTo(item.startMs).then(() => player.play());
                }}
                className="flex-row gap-3 px-6 py-2"
              >
                <Text variant="time" muted className="w-14 pt-0.5">
                  {clock(item.startMs)}
                </Text>
                <View className="flex-1">
                  {item.speaker ? (
                    <Text variant="caption" muted>
                      {item.speaker}
                    </Text>
                  ) : null}
                  <Text
                    tone={on ? 'primary' : 'default'}
                    style={on ? { fontWeight: '600' } : undefined}
                  >
                    {item.text}
                  </Text>
                </View>
              </Pressable>
            );
          }}
        />
      )}
    </Sheet>
  );
}
