import { matchesBook, type BookSummary } from '@carrel/client';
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
import { CheckBox } from '@/components/CheckBox';
import { Cover } from '@/components/Cover';
import { useMovedSharing } from '@/components/MovedSharing';
import { TopBar } from '@/components/Screen';
import { SearchField } from '@/components/SearchField';
import { Sheet } from '@/components/Sheet';
import { SheetAction } from '@/components/SheetAction';
import { Text } from '@/components/Text';
import { authorLine, plural } from '@/lib/format';
import { useSession } from '@/session/SessionProvider';
import { useTheme } from '@/theme/ThemeProvider';
import { useSnackbar } from '@/ui/Snackbar';

/**
 * Pick books from the library:
 * - `for=study`: books that go with the book `id` (its workbooks), to put under its Study;
 * - `for=move`: the book that `id` belongs in;
 * - `for=shelf`: books to put on the shelf `id`, called `name`; with `whose=shared` only shared ones.
 */
export default function PickScreen() {
  const params = useLocalSearchParams<{
    for: 'study' | 'move' | 'shelf';
    id: string;
    name?: string;
    whose?: 'shared';
  }>();
  const what = params.for;
  const insets = useSafeAreaInsets();
  const { client, phone } = useSession();
  const { colors } = useTheme();
  const cover = useCoverSource();
  const snack = useSnackbar();
  const invalidate = useInvalidateLibrary();
  const np = useNowPlaying();
  const book = useBook(what === 'shelf' ? undefined : params.id).data;
  // Nobody can move other people's books. (A shelf of one's own is for any book, a shared one for shared books.)
  const all = useAllBooks({
    sort: 'title',
    whose: what === 'shelf' ? params.whose : 'mine',
  });
  const onShelf = useAllBooks({ sort: 'title', shelf: params.id }, what === 'shelf');
  const [q, setQ] = useState('');
  const [picked, setPicked] = useState<BookSummary[]>([]);
  const [target, setTarget] = useState<BookSummary | null>(null);
  const [busy, setBusy] = useState(false);
  const moved = useMovedSharing(
    what === 'study' ? picked : what === 'move' && book ? [book] : [],
    what === 'study' ? book : target,
  );

  const sections = useMemo(() => {
    const out = new Set(what === 'shelf' ? onShelf.data?.map((b) => b.id) : [params.id]);
    const found = (all.data ?? []).filter((b) => !out.has(b.id) && matchesBook(b, q));
    // A workbook is most often by the same author.
    const by = new Set(what === 'shelf' ? [] : book?.authors.map((a) => a.id));
    const same = found.filter((b) => b.authors.some((a) => by.has(a.id)));
    const rest = same.length ? found.filter((b) => !same.includes(b)) : found;
    return [
      ...(same.length ? [{ title: 'By the same author', data: same }] : []),
      ...(rest.length ? [{ title: same.length ? 'Other books' : '', data: rest }] : []),
    ];
  }, [all.data, onShelf.data, book, params.id, q, what]);

  const failed = (e: unknown) =>
    snack.show(e instanceof Error ? e.message : 'Something went wrong. Try again.');

  const addToStudy = async () => {
    setBusy(true);
    try {
      if (picked.some((b) => b.id === np.book?.bookId)) await stopPlayback();
      const bookIds = picked.map((b) => b.id);
      await phone.howSure.change([params.id, ...bookIds], () =>
        client.moveIntoBook(params.id, { bookIds, ...(moved.share ? { share: true } : {}) }),
      );
      await invalidate();
      router.back();
      snack.show(
        picked.length === 1
          ? `“${picked[0]!.title}” is under Study now.`
          : `${plural(picked.length, 'book')} are under Study now.`,
      );
    } catch (e) {
      failed(e);
    } finally {
      setBusy(false);
    }
  };

  const addToShelf = async () => {
    setBusy(true);
    try {
      for (const b of picked) await client.addToShelf(params.id, b.id);
      router.back();
      snack.show(`Added ${plural(picked.length, 'book')} to ${params.name ?? 'the shelf'}.`);
    } catch (e) {
      failed(e);
    } finally {
      setBusy(false);
      void invalidate();
    }
  };

  const moveInto = async (into: BookSummary, as: 'companion' | 'full') => {
    setBusy(true);
    try {
      if (np.book?.bookId === params.id) await stopPlayback();
      await phone.howSure.change([into.id, params.id], () =>
        client.moveIntoBook(into.id, {
          bookIds: [params.id],
          as,
          ...(moved.share ? { share: true } : {}),
        }),
      );
      setTarget(null);
      // The page underneath is of a book that isn't one any more.
      router.dismiss(1);
      router.replace({ pathname: '/book/[id]', params: { id: into.id } });
      snack.show(`Moved into “${into.title}”.`);
      await invalidate();
    } catch (e) {
      setTarget(null);
      failed(e);
    } finally {
      setBusy(false);
    }
  };

  const press = (b: BookSummary) => {
    if (what === 'move') return setTarget(b);
    setPicked((p) => (p.some((x) => x.id === b.id) ? p.filter((x) => x.id !== b.id) : [...p, b]));
  };

  const note =
    what === 'study'
      ? 'Workbooks, guides and other books that go with this one. They move here and leave the list of books. You can make each a book of its own again.'
      : what === 'move'
        ? 'Choose the book it belongs in.'
        : params.whose === 'shared'
          ? 'A shared shelf takes only shared books.'
          : null;

  return (
    <View className="flex-1 bg-bg">
      <TopBar
        title={
          what === 'study'
            ? 'Add to Study'
            : what === 'move'
              ? 'Move into…'
              : `Add to ${params.name ?? 'the shelf'}`
        }
        onBack={() => router.back()}
      />
      <KeyboardAvoidingView behavior="padding" style={{ flex: 1 }}>
        {note ? (
          <Text variant="caption" muted className="px-4 pb-3">
            {note}
          </Text>
        ) : null}
        <SearchField value={q} onChange={setQ} placeholder="Find a book or author" />
        {all.isError && !all.data ? (
          <View className="flex-1 gap-3 px-4 pt-6">
            <Text variant="heading">Couldn’t load your books</Text>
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
            renderItem={({ item: b }) => {
              const on = picked.some((p) => p.id === b.id);
              return (
                <Pressable
                  accessibilityRole={what === 'move' ? 'button' : 'checkbox'}
                  accessibilityState={what === 'move' ? undefined : { checked: on }}
                  onPress={() => press(b)}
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
                  {what === 'move' ? null : <CheckBox on={on} />}
                </Pressable>
              );
            }}
            ListEmptyComponent={
              <Text muted className="px-4 pt-6">
                {q ? 'No books match.' : 'No other books.'}
              </Text>
            }
          />
        )}
        {picked.length ? (
          <View
            className="gap-3 border-t border-border bg-bg px-4 pt-3"
            style={{ paddingBottom: 12 + insets.bottom }}
          >
            {moved.line}
            <Button
              label={`Add ${plural(picked.length, 'book')}`}
              variant="primary"
              block
              loading={busy}
              onPress={what === 'shelf' ? addToShelf : addToStudy}
            />
          </View>
        ) : null}
      </KeyboardAvoidingView>

      <Sheet
        visible={!!target}
        onClose={() => setTarget(null)}
        title={target ? `Move into “${target.title}”` : ''}
        note={book ? `What is “${book.title}” to it?` : undefined}
      >
        <SheetAction
          icon="study"
          label="Something that goes with it"
          caption="A workbook, a guide, a companion. It shows under Study."
          disabled={busy}
          onPress={() => target && void moveInto(target, 'companion')}
        />
        <SheetAction
          icon="book"
          label="The same book"
          caption="Another format or edition. It becomes one of the book’s files."
          disabled={busy}
          onPress={() => target && void moveInto(target, 'full')}
        />
        {target && moved.line ? <View className="px-6 pt-3">{moved.line}</View> : null}
        {busy ? <ActivityIndicator className="pt-2" /> : null}
      </Sheet>
    </View>
  );
}
