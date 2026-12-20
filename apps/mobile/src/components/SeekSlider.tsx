import { useRef, useState } from 'react';
import { PanResponder, View, type LayoutChangeEvent } from 'react-native';

import { useTheme } from '@/theme/ThemeProvider';

/**
 * Seek slider (prototype `.seek`): 4dp strong track, progress fill, 20dp thumb, 48dp touch height.
 * Reports scrubbing so the labels can follow the finger; seeks once on release.
 */
export function SeekSlider({
  value,
  onScrub,
  onSeek,
  label,
  step = 0.02,
}: {
  value: number;
  onScrub?: (v: number | null) => void;
  onSeek: (v: number) => void;
  label: string;
  step?: number;
}) {
  const { colors } = useTheme();
  const [width, setWidth] = useState(1);
  const [drag, setDrag] = useState<number | null>(null);
  const w = useRef(1);
  const x0 = useRef(0);
  const clamp = (v: number) => Math.max(0, Math.min(1, v));
  const pan = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderTerminationRequest: () => false,
      onPanResponderGrant: (e) => {
        x0.current = e.nativeEvent.locationX;
        const v = clamp(x0.current / w.current);
        setDrag(v);
        onScrubRef.current?.(v);
      },
      onPanResponderMove: (_e, g) => {
        const v = clamp((x0.current + g.dx) / w.current);
        setDrag(v);
        onScrubRef.current?.(v);
      },
      onPanResponderRelease: (_e, g) => {
        const v = clamp((x0.current + g.dx) / w.current);
        setDrag(null);
        onScrubRef.current?.(null);
        onSeekRef.current(v);
      },
      onPanResponderTerminate: () => {
        setDrag(null);
        onScrubRef.current?.(null);
      },
    }),
  ).current;
  const onScrubRef = useRef(onScrub);
  const onSeekRef = useRef(onSeek);
  onScrubRef.current = onScrub;
  onSeekRef.current = onSeek;
  const v = drag ?? clamp(value);
  return (
    <View
      accessible
      accessibilityRole="adjustable"
      accessibilityLabel={label}
      accessibilityValue={{ min: 0, max: 100, now: Math.round(v * 100) }}
      accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
      onAccessibilityAction={(e) =>
        onSeek(clamp(v + (e.nativeEvent.actionName === 'increment' ? step : -step)))
      }
      onLayout={(e: LayoutChangeEvent) => {
        w.current = Math.max(1, e.nativeEvent.layout.width);
        setWidth(w.current);
      }}
      className="h-12 justify-center"
      {...pan.panHandlers}
    >
      <View
        pointerEvents="none"
        style={{
          height: 4,
          borderRadius: 2,
          backgroundColor: colors['track-strong'],
          overflow: 'hidden',
        }}
      >
        <View style={{ width: `${v * 100}%`, height: 4, backgroundColor: colors.primary }} />
      </View>
      <View
        pointerEvents="none"
        style={{
          position: 'absolute',
          left: v * width - 10,
          width: 20,
          height: 20,
          borderRadius: 10,
          backgroundColor: colors.primary,
          transform: [{ scale: drag !== null ? 1.2 : 1 }],
        }}
      />
    </View>
  );
}
