import { View } from 'react-native';

/** 4dp passive progress bar (track + progress tokens, no minimum fill). */
export function ProgressBar({
  value,
  strong,
  className,
}: {
  value: number;
  strong?: boolean;
  className?: string;
}) {
  const pct = Math.max(0, Math.min(1, value)) * 100;
  return (
    <View
      accessibilityRole="progressbar"
      accessibilityValue={{ min: 0, max: 100, now: Math.round(pct) }}
      className={`h-1 overflow-hidden rounded-full ${strong ? 'bg-track-strong' : 'bg-track'} ${className ?? ''}`}
    >
      <View className="h-full rounded-full bg-progress" style={{ width: `${pct}%` }} />
    </View>
  );
}
