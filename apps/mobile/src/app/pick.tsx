import { matchesBook, movedSharing, type BookSummary } from '@carrel/client';
import { router, useLocalSearchParams } from 'expo-router';
import { useMemo, useState } from 'react';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Pressable,
  SectionList,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { stopPlayback, useNowPlaying } from '@/audio/nowPlaying';
import { useAllBooks, useBook, useCoverSource, useInvalidateLibrary } from '@/api/queries';
import { Button } from '@/components/Button';
import { Cover } from '@/components/Cover';
import { TopBar } from '@/components/Screen';
import { SearchField } from '@/components/SearchField';
import { Sheet } from '@/components/Sheet';
import { SheetAction } from '@/components/SheetAction';
import { Text } from '@/components/Text';
import { authorLine } from '@/lib/format';
import { useSession } from '@/session/SessionProvider';
import { useTheme } from '@/theme/ThemeProvider';
import { useSnackbar } from '@/ui/Snackbar';

/** Pick the book that the book `id` belongs in. */
export default function PickScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const insets = useSafeAreaInsets();
  const { client, phone } = useSession();
  const { colors } = useTheme();
  const cover = useCoverSource();
  const snack = useSnackbar();
  const invalidate = useInvalidateLibrary();
  const np = useNowPlaying();
  const book = useBook(id).data;
  // Nobody can move other people's books.
  const all = useAllBooks({ sort: 'title', whose: 'mine' });
  const [q, setQ] = useState('');
  const [target, setTarget] = useState<BookSummary | null>(null);
  const [busy, setBusy] = useState(false);
  // (What moves into a shared book stays private, but not on a server below level 22.)
  const sharing = book && target && movedSharing([book], target, (client.serverLevel() ?? 22) < 22);

  const sections = useMemo(() => {
    const found = (all.data ?? []).filter((b) => b.id !== id && matchesBook(b, q));
    // A workbook is most often by the same author.
    const by = new Set(book?.authors.map((a) => a.id));
    const same = found.filter((b) => b.authors.some((a) => by.has(a.id)));
    const rest = same.length ? found.filter((b) => !same.includes(b)) : found;
    return [
      ...(same.length ? [{ title: 'By the same author', data: same }] : []),
      ...(rest.length ? [{ title: same.length ? 'Other books' : '', data: rest }] : []),
    ];
  }, [all.data, book, id, q]);

  const moveInto = async (into: BookSummary, as: 'companion' | 'full') => {
    setBusy(true);
    try {
      if (np.book?.bookId === id) await stopPlayback();
      await phone.howSure.change([into.id, id], () =>
        client.moveIntoBook(into.id, { bookIds: [id], as }),
      );
      setTarget(null);
      // The page underneath is of a book that isn't one any more.
      router.dismiss(1);
      router.replace({ pathname: '/book/[id]', params: { id: into.id } });
      snack.show(`Moved into “${into.title}”.`);
      await invalidate();
    } catch (e) {
      setTarget(null);
      snack.show(e instanceof Error ? e.message : 'Something went wrong. Try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <View className="flex-1 bg-bg">
      <TopBar title="Move into another book" onBack={() => router.back()} />
      <KeyboardAvoidingView behavior="padding" style={{ flex: 1 }}>
        <SearchField value={q} onChange={setQ} placeholder="Find a book or author" />
        {all.isError && !all.data ? (
          <View className="flex-1 gap-3 px-4 pt-6">
            <Text variant="heading">Can’t load your books</Text>
            <Button label="Try again" onPress={() => all.refetch()} />
          </View>
        ) : !all.data ? (
          <ActivityIndicator className="flex-1 pt-10" />
        ) : (
          <SectionList
            sections={sections}
            keyExtractor={(b) => b.id}
            keyboardShouldPersistTaps="handled"
            stickySectionHeadersEnabled={false}
            contentContainerStyle={{ paddingTop: 8, paddingBottom: 24 + insets.bottom }}
            renderSectionHeader={({ section }) =>
              section.title ? (
                <Text variant="group-label" muted className="px-4 pb-1 pt-4">
                  {section.title}
                </Text>
              ) : null
            }
            renderItem={({ item: b }) => (
              <Pressable
                accessibilityRole="button"
                onPress={() => setTarget(b)}
                android_ripple={{ color: colors['surface-2'] }}
                className="min-h-18 flex-row items-center gap-4 px-4 py-2"
              >
                <Cover
                  title={b.title}
                  color={b.coverColor}
                  ink={b.coverInk}
                  source={cover(b.coverUrl ? `${b.coverUrl}&size=sm` : null)}
                  aspect={b.coverAspect}
                  width={40}
                  fit="center"
                  variant="thumb"
                />
                <View className="min-w-0 flex-1">
                  <Text variant="body-strong" numberOfLines={2}>
                    {b.title}
                  </Text>
                  <Text variant="caption" muted numberOfLines={1}>
                    {[
                      authorLine(b.authors),
                      b.hasEbook && b.hasAudiobook
                        ? 'Ebook and audiobook'
                        : b.hasAudiobook
                          ? 'Audiobook'
                          : 'Ebook',
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </Text>
                </View>
              </Pressable>
            )}
            ListEmptyComponent={
              <Text muted className="px-4 pt-6">
                {q ? 'No books match.' : 'No other books.'}
              </Text>
            }
          />
        )}
      </KeyboardAvoidingView>

      <Sheet
        visible={!!target}
        onClose={() => setTarget(null)}
        title={target ? `Move into “${target.title}”` : ''}
        note={book ? `Add “${book.title}” as:` : undefined}
      >
        <SheetAction
          icon="study"
          label="A workbook or guide"
          caption="Shown under Study."
          disabled={busy}
          onPress={() => target && void moveInto(target, 'companion')}
        />
        <SheetAction
          icon="book"
          label="The same book in another format"
          caption="Opens with Read or Listen."
          disabled={busy}
          onPress={() => target && void moveInto(target, 'full')}
        />
        {sharing ? (
          <Text variant="caption" className="px-6 pt-3">
            {sharing}
          </Text>
        ) : null}
        {busy ? <ActivityIndicator className="pt-2" /> : null}
      </Sheet>
    </View>
  );
}
