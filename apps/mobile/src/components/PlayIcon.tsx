import { ActivityIndicator } from 'react-native';

import { usePlayButton } from '@/audio';

import { Icon } from './Icon';

/** The mark on a play button: play, pause, or a spinner while the audiobook loads. */
export function PlayIcon({
  size,
  color,
  strokeWidth,
}: {
  size: number;
  color: string;
  strokeWidth?: { play: number; pause: number };
}) {
  const { on, loading } = usePlayButton();
  if (loading) return <ActivityIndicator size={Math.round(size * 0.9)} color={color} />;
  return (
    <Icon
      name={on ? 'pause' : 'play'}
      size={size}
      color={color}
      strokeWidth={on ? strokeWidth?.pause : strokeWidth?.play}
    />
  );
}
