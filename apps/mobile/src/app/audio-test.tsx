import { router, useLocalSearchParams } from 'expo-router';
import { useEffect } from 'react';
import { ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { player, usePlayerState } from '@/audio';
import { Button, IconButton } from '@/components/Button';
import { ProgressBar } from '@/components/ProgressBar';
import { TopBar } from '@/components/Screen';
import { Text } from '@/components/Text';

/**
 * Diagnostics screen for background playback (not linked from the UI; open with
 * `adb shell am start -a android.intent.action.VIEW -d "carrel://audio-test?autoplay=1"`).
 * Plays two public-domain LibriVox chapters of Moby-Dick from archive.org through the app's player.
 */
const SAMPLE = [
  {
    url: 'https://archive.org/download/moby_dick_librivox/mobydick_001_002_melville.mp3',
    durationMs: 1_436_638,
    title: 'Chapters 1–2',
  },
  {
    url: 'https://archive.org/download/moby_dick_librivox/mobydick_003_melville.mp3',
    durationMs: 2_093_566,
    title: 'Chapter 3',
  },
];

function clock(ms: number) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
}

export default function AudioTestScreen() {
  const insets = useSafeAreaInsets();
  const params = useLocalSearchParams<{ autoplay?: string; at?: string }>();
  const st = usePlayerState();

  const load = (autoplay: boolean) =>
    player.load(
      SAMPLE,
      { title: 'Moby-Dick', artist: 'Herman Melville · LibriVox', album: 'Moby-Dick' },
      {
        autoplay,
        startAtMs: params.at ? Number(params.at) : undefined,
      },
    );

  useEffect(() => {
    if (params.autoplay === '1') void load(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params.autoplay, params.at]);

  return (
    <View className="flex-1 bg-bg">
      <TopBar
        title="Audio check"
        onBack={() => (router.canGoBack() ? router.back() : router.replace('/'))}
      />
      <ScrollView
        contentContainerStyle={{ padding: 16, paddingBottom: insets.bottom + 24, gap: 16 }}
      >
        <Text muted>
          Plays Moby-Dick (LibriVox, public domain) from archive.org. Lock the screen or leave the
          app: playback should continue, with controls on the lock screen and in the notification.
        </Text>
        <Button
          label={st.idle ? 'Load sample' : 'Reload sample'}
          variant="tonal"
          onPress={() => void load(false)}
        />

        <View className="gap-2 rounded-lg border border-border bg-surface p-4">
          <Text variant="heading" testID="audio-state">
            {st.idle
              ? 'Nothing loaded'
              : st.ended
                ? 'Finished'
                : st.playing
                  ? st.buffering
                    ? 'Buffering…'
                    : 'Playing'
                  : 'Paused'}
          </Text>
          <Text variant="time" muted testID="audio-position">
            Track {st.trackIndex + 1} of {st.trackCount} · {clock(st.positionMs)} /{' '}
            {clock(st.durationMs)} · {st.rate}×
          </Text>
          <ProgressBar value={st.durationMs ? st.positionMs / st.durationMs : 0} strong />
          {st.error ? (
            <Text variant="caption" tone="danger">
              {st.error}
            </Text>
          ) : null}
        </View>

        <View className="flex-row items-center justify-center gap-4">
          <IconButton
            icon="replay30"
            label="Back 30 seconds"
            onPress={() => void player.seekBy(-30_000)}
          />
          <Button
            label={st.playing ? 'Pause' : 'Play'}
            variant="primary"
            icon={st.playing ? 'pause' : 'play'}
            disabled={st.idle}
            onPress={() => player.toggle()}
          />
          <IconButton
            icon="forward30"
            label="Forward 30 seconds"
            onPress={() => void player.seekBy(30_000)}
          />
        </View>
        <View className="flex-row flex-wrap justify-center gap-2">
          {[1, 1.25, 1.5, 2].map((r) => (
            <Button
              key={r}
              size="sm"
              label={`${r}×`}
              variant={st.rate === r ? 'tonal' : 'outlined'}
              onPress={() => player.setRate(r)}
            />
          ))}
        </View>
        <Button
          label="Jump to end of track 1"
          size="sm"
          variant="text"
          onPress={() => void player.seekTo(SAMPLE[0]!.durationMs - 10_000)}
        />
        <Button label="Stop and clear" size="sm" variant="danger" onPress={() => player.unload()} />
      </ScrollView>
    </View>
  );
}
