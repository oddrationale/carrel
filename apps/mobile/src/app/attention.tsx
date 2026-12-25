import { copyWords, type NeedsLook } from '@carrel/client';
import { router } from 'expo-router';
import { useState } from 'react';
import { ActivityIndicator, RefreshControl, ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useInvalidateLibrary, useNeedsALook } from '@/api/queries';
import { Button } from '@/components/Button';
import { Icon } from '@/components/Icon';
import { MergeSheet } from '@/components/MergeSheet';
import { TopBar } from '@/components/Screen';
import { Text } from '@/components/Text';
import { useRemoveFile } from '@/lib/remove-file';
import { useSession } from '@/session/SessionProvider';
import { useTheme } from '@/theme/ThemeProvider';
import { useSnackbar } from '@/ui/Snackbar';

/** Books Carrel is unsure about, each with what can be done. */
export default function AttentionScreen() {
  const insets = useSafeAreaInsets();
  const { colors } = useTheme();
  const { client } = useSession();
  const snack = useSnackbar();
  const invalidate = useInvalidateLibrary();
  const needs = useNeedsALook();
  const [merging, setMerging] = useState<NeedsLook | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const dismiss = async (item: NeedsLook) => {
    setBusy(item.id);
    try {
      await client.resolveNeedsALook(item.id, 'dismiss');
      await invalidate();
      snack.show('Dismissed.');
    } catch (e) {
      snack.show(e instanceof Error ? e.message : 'Something went wrong. Try again.');
    } finally {
      setBusy(null);
    }
  };

  const removeFile = useRemoveFile();
  const removeCopy = async ({ id, bookId, editionId }: NeedsLook) => {
    if (!bookId || !editionId) return;
    setBusy(id);
    await removeFile(editionId, {
      title: 'Delete this copy?',
      done: 'Deleted the copy.',
      more: async () => {
        const copies = copyWords(await client.book(bookId), editionId);
        if ('unavailable' in copies) throw new Error(copies.unavailable);
        return copies.lines;
      },
    });
    setBusy(null);
  };

  return (
    <View className="flex-1 bg-bg">
      <TopBar title="Needs attention" onBack={() => router.back()} />
      <ScrollView
        contentContainerStyle={{ paddingBottom: insets.bottom + 24 }}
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
        {needs.data?.items.length ? (
          needs.data.items.map((it) => (
            <View key={it.id} className="flex-row gap-4 px-4 py-2">
              <View className="h-12 w-10 items-center justify-center rounded-cover bg-surface-2">
                <Icon name="file" size={20} color={colors['text-muted']} />
              </View>
              <View className="min-w-0 flex-1">
                <Text variant="body-strong">{it.title}</Text>
                <View className="flex-row items-center gap-1">
                  <Icon name="alert" size={14} color={colors.warning} />
                  <Text variant="caption" tone="warning" className="flex-shrink">
                    {it.reason}
                  </Text>
                </View>
                <Text variant="caption" muted>
                  {it.caption ?? `From ${it.sourceLabel}`}
                </Text>
                <View className="-ml-3 flex-row">
                  {it.kind === 'uncertain_match' && it.bookId && it.candidateBookId ? (
                    <Button
                      variant="text"
                      size="sm"
                      label="Merge…"
                      disabled={busy === it.id}
                      onPress={() => setMerging(it)}
                    />
                  ) : it.kind === 'duplicate' && it.bookId ? (
                    // (Without knowing which copy would go, the book is the place to choose.)
                    <Button
                      variant="text"
                      size="sm"
                      label={it.editionId ? 'Delete this copy…' : 'Open book'}
                      disabled={busy === it.id}
                      onPress={() =>
                        it.editionId
                          ? void removeCopy(it)
                          : router.push({ pathname: '/book/[id]', params: { id: it.bookId! } })
                      }
                    />
                  ) : null}
                  <Button
                    variant="text"
                    size="sm"
                    label="Dismiss"
                    loading={busy === it.id}
                    onPress={() => void dismiss(it)}
                  />
                </View>
              </View>
            </View>
          ))
        ) : needs.isLoading ? (
          <ActivityIndicator className="py-6" />
        ) : (
          <Text className="px-4 pt-4">
            {needs.isError
              ? 'Can’t load this. Check your connection and try again.'
              : 'Nothing needs attention.'}
          </Text>
        )}
      </ScrollView>

      {merging?.bookId && merging.candidateBookId ? (
        <MergeSheet
          fromId={merging.bookId}
          intoId={merging.candidateBookId}
          as="full"
          onClose={() => setMerging(null)}
        />
      ) : null}
    </View>
  );
}
