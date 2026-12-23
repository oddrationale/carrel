import type { NeedsLook } from '@carrel/client';
import * as Linking from 'expo-linking';
import { router } from 'expo-router';
import { useState } from 'react';
import { ActivityIndicator, Pressable, RefreshControl, ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { usePlayerState } from '@/audio';
import { useNowPlaying } from '@/audio/nowPlaying';
import {
  useBooks,
  useInvalidateLibrary,
  useNeedsALook,
  usePeople,
  useRunsServer,
  useSources,
} from '@/api/queries';
import { BookRow } from '@/components/BookRow';
import { Button } from '@/components/Button';
import { Icon } from '@/components/Icon';
import { GroupLabel } from '@/components/ListRow';
import { MINI_PLAYER_SPACE, MiniPlayer } from '@/components/MiniPlayer';
import { TopBar } from '@/components/Screen';
import { Sheet } from '@/components/Sheet';
import { Text } from '@/components/Text';
import { plural } from '@/lib/format';
import { displayHost } from '@/lib/url';
import { useSession } from '@/session/SessionProvider';
import { useTheme } from '@/theme/ThemeProvider';
import { useSnackbar, useSnackbarInset } from '@/ui/Snackbar';

function ago(iso?: string) {
  if (!iso) return 'not yet';
  const min = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  if (min < 1) return 'just now';
  if (min < 60) return `${plural(min, 'minute')} ago`;
  const h = Math.round(min / 60);
  if (h < 24) return `${plural(h, 'hour')} ago`;
  return `${plural(Math.round(h / 24), 'day')} ago`;
}

function kindLabel(b: { hasEbook: boolean; hasAudiobook: boolean }) {
  return b.hasEbook && b.hasAudiobook
    ? 'Ebook and audiobook'
    : b.hasAudiobook
      ? 'Audiobook'
      : 'Ebook';
}

export default function SourcesScreen() {
  const insets = useSafeAreaInsets();
  const { colors } = useTheme();
  const { client, session } = useSession();
  const runsServer = useRunsServer();
  const others = (usePeople().data?.people.length ?? 1) > 1;
  const snack = useSnackbar();
  const invalidate = useInvalidateLibrary();
  const sources = useSources();
  const needs = useNeedsALook();
  const recent = useBooks({ sort: 'added', limit: 30 });
  const np = useNowPlaying();
  const { idle } = usePlayerState();
  const hasMini = !!np.book && !idle;
  useSnackbarInset(hasMini ? MINI_PLAYER_SPACE : 0);
  const [picked, setPicked] = useState<NeedsLook | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [scanning, setScanning] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  const items = needs.data?.items ?? [];
  const weekAgo = Date.now() - 7 * 86400000;
  const added = (recent.data?.items ?? []).filter((b) => new Date(b.addedAt).getTime() >= weekAgo);
  const lastScan = (sources.data ?? [])
    .map((s) => s.lastScanAt)
    .filter((t): t is string => !!t)
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
    .pop();

  const resolve = async (item: NeedsLook, action: 'merge' | 'dismiss' | 'keep_separate') => {
    setPicked(null);
    setBusy(item.id);
    try {
      await client.resolveNeedsALook(item.id, action);
      await invalidate();
      snack.show(
        action === 'merge'
          ? `Merged into ${item.title}.`
          : action === 'keep_separate'
            ? 'Kept as separate books.'
            : 'Dismissed.',
      );
    } catch (e) {
      snack.show(e instanceof Error ? e.message : 'That didn’t work. Try again.');
    } finally {
      setBusy(null);
    }
  };

  const scan = async () => {
    setScanning(true);
    try {
      await client.scan();
      snack.show('Checking your folders. New books show up on their own.');
      setTimeout(() => void invalidate(), 4000);
      setTimeout(() => void invalidate(), 15000);
    } catch (e) {
      snack.show(e instanceof Error ? e.message : 'Couldn’t start a scan.');
    } finally {
      setScanning(false);
    }
  };

  return (
    <View className="flex-1 bg-bg">
      <TopBar title={runsServer ? 'Sources' : 'Add books'} onBack={() => router.back()} />
      <ScrollView
        contentContainerStyle={{
          paddingBottom: insets.bottom + 24 + (hasMini ? MINI_PLAYER_SPACE : 0),
        }}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={async () => {
              setRefreshing(true);
              await invalidate().finally(() => setRefreshing(false));
            }}
          />
        }
      >
        {!runsServer && session ? (
          <View className="gap-4 px-4 pt-2">
            <Text>
              Books are added in a browser, on this phone or on a computer. Open{' '}
              {displayHost(session.serverUrl)} there, sign in, and choose Add books in Settings.
            </Text>
            <Button
              label="Open in browser"
              variant="primary"
              onPress={() => void Linking.openURL(`${session.serverUrl}/settings/sources`)}
            />
          </View>
        ) : null}
        {items.length ? (
          <>
            <GroupLabel>{`Needs a look · ${items.length}`}</GroupLabel>
            <Text variant="caption" muted className="px-4 pb-2">
              These are already in your library. Fix them when you like.
            </Text>
            {items.map((it) => (
              <Pressable
                key={it.id}
                accessibilityRole="button"
                onPress={() => setPicked(it)}
                android_ripple={{ color: colors['surface-2'] }}
                className="min-h-18 flex-row items-center gap-4 py-2 pl-4 pr-2"
              >
                <View className="h-12 w-10 items-center justify-center rounded-cover bg-surface-2">
                  <Icon name="file" size={20} color={colors['text-muted']} />
                </View>
                <View className="min-w-0 flex-1">
                  <Text variant="body-strong" numberOfLines={1}>
                    {it.title}
                  </Text>
                  <View className="flex-row items-center gap-1">
                    <Icon name="alert" size={14} color={colors.warning} />
                    <Text
                      variant="caption"
                      tone="warning"
                      numberOfLines={1}
                      className="flex-shrink"
                    >
                      {it.reason}
                    </Text>
                  </View>
                  <Text variant="caption" muted numberOfLines={1}>
                    {it.caption ?? `From ${it.sourceLabel}`}
                  </Text>
                </View>
                {busy === it.id ? (
                  <ActivityIndicator className="px-4" />
                ) : (
                  <Button
                    variant="text"
                    size="sm"
                    label={it.action === 'merge' && it.candidateBookId ? 'Merge' : 'Dismiss'}
                    onPress={() =>
                      void resolve(
                        it,
                        it.action === 'merge' && it.candidateBookId ? 'merge' : 'dismiss',
                      )
                    }
                  />
                )}
              </Pressable>
            ))}
          </>
        ) : null}

        {runsServer ? (
          <>
            <GroupLabel>Folders</GroupLabel>
            <Text variant="caption" muted className="px-4 pb-2">
              {`New books in these folders show up on their own. Last checked ${ago(lastScan)}.`}
            </Text>
            {sources.isLoading ? <ActivityIndicator className="py-4" /> : null}
            {(sources.data ?? []).map((s) => (
              <View key={s.id} className="min-h-18 flex-row items-center gap-4 px-4 py-2">
                <View className="w-10 items-center">
                  <Icon name="folder" size={22} color={colors.text} />
                </View>
                <View className="min-w-0 flex-1">
                  <Text variant="body-strong" numberOfLines={1}>
                    {s.label}
                  </Text>
                  <Text variant="caption" muted numberOfLines={1}>
                    {s.status === 'scanning'
                      ? 'Checking now…'
                      : `${s.path === '.' ? 'Sources folder' : s.path} · ${plural(s.bookCount, 'book')}${others && s.person ? ` for ${s.person.name}` : ''}`}
                  </Text>
                  {s.person?.removed ? (
                    <Text variant="caption" muted>
                      Paused, because {s.person.name} was removed.
                    </Text>
                  ) : null}
                  {s.status === 'error' && s.error ? (
                    <Text variant="caption" tone="warning" numberOfLines={2}>
                      {s.error}
                    </Text>
                  ) : null}
                </View>
              </View>
            ))}
            <View className="flex-row gap-2 px-4 pt-2">
              <Button
                variant="outlined"
                size="sm"
                icon="scan"
                label="Scan now"
                loading={scanning}
                onPress={scan}
              />
            </View>
          </>
        ) : null}

        <GroupLabel>Added this week</GroupLabel>
        {added.length ? (
          added.map((b) => (
            <BookRow
              key={b.id}
              book={b}
              caption={`${kindLabel(b)} · added ${relativeAgo(b.addedAt)}`}
            />
          ))
        ) : (
          <Text variant="caption" muted className="px-4">
            Nothing new this week.
          </Text>
        )}
      </ScrollView>
      <View style={{ position: 'absolute', left: 0, right: 0, bottom: insets.bottom }}>
        <MiniPlayer />
      </View>

      <Sheet
        visible={!!picked}
        onClose={() => setPicked(null)}
        title={picked?.title ?? ''}
        note={picked?.reason}
      >
        {picked ? (
          <View>
            {picked.action === 'merge' && picked.candidateBookId ? (
              <SheetAction
                label="Merge"
                detail="Join this file to the book you already have."
                onPress={() => void resolve(picked, 'merge')}
              />
            ) : null}
            {picked.kind === 'uncertain_match' || picked.kind === 'duplicate' ? (
              <SheetAction
                label="Keep separate"
                detail="Leave them as two books."
                onPress={() => void resolve(picked, 'keep_separate')}
              />
            ) : null}
            <SheetAction
              label="Dismiss"
              detail="Hide this from the list."
              onPress={() => void resolve(picked, 'dismiss')}
            />
          </View>
        ) : null}
      </Sheet>
    </View>
  );
}

function relativeAgo(iso: string) {
  const days = Math.floor((Date.now() - new Date(iso).getTime()) / 86400000);
  if (days <= 0) return 'today';
  if (days === 1) return 'yesterday';
  return new Date(iso).toLocaleDateString('en-US', { weekday: 'long' });
}

function SheetAction({
  label,
  detail,
  onPress,
}: {
  label: string;
  detail: string;
  onPress: () => void;
}) {
  const { colors } = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      android_ripple={{ color: colors['surface-2'] }}
      className="min-h-14 justify-center px-6 py-2"
    >
      <Text variant="body-strong">{label}</Text>
      <Text variant="caption" muted>
        {detail}
      </Text>
    </Pressable>
  );
}
