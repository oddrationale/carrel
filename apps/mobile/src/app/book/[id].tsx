import {
  askAbout,
  canChangeBook,
  derivedKindLabel,
  derivedSeenBy,
  editionSeenBy,
  editionName,
  fileLabel,
  inWords,
  isAiMade,
  isReadableDerived,
  ONLY_YOU,
  openable,
  readEdition,
  SHARED_IN_TRASH,
  sharedLine,
  splitEditions,
  studyLine,
  type BookDetail,
  type DerivedItem,
  type Edition,
  REPORT_WORDS,
  type SeenBy,
  type SharedDerivedItem,
} from '@carrel/client';
import { router, useLocalSearchParams } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Alert, Pressable, ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useAway } from '@/api/library';
import { usePlayerState } from '@/audio';
import {
  chapterAt,
  listenEdition,
  playBook,
  stopPlayback,
  useNowPlaying,
} from '@/audio/nowPlaying';
import {
  isActiveJob,
  useBook,
  useCoverSource,
  useDecks,
  useInvalidateLibrary,
  useTakesReports,
} from '@/api/queries';
import { AddFileSheet } from '@/components/AddFileSheet';
import { AskButton } from '@/components/AskButton';
import { BookFiles, type FilesAt } from '@/components/BookFiles';
import { Button, IconButton } from '@/components/Button';
import { Chip } from '@/components/Chip';
import { Cover } from '@/components/Cover';
import { Icon, type IconName } from '@/components/Icon';
import { NEEDS_CONNECTION } from '@/components/LibraryNote';
import { ListRow } from '@/components/ListRow';
import { copyLine, OnPhoneSheet } from '@/components/OnPhoneSheet';
import { ProgressBar } from '@/components/ProgressBar';
import { TopBar } from '@/components/Screen';
import { MINI_PLAYER_SPACE, MiniPlayer } from '@/components/MiniPlayer';
import { Sheet } from '@/components/Sheet';
import { SheetAction } from '@/components/SheetAction';
import { SharingSheet, type AskSharing } from '@/components/SharingSheet';
import { BookShelvesSheet } from '@/components/ShelfSheets';
import { Text } from '@/components/Text';
import { TextField } from '@/components/TextField';
import { useSaysWhoSees, useSeenLine, WhoSees } from '@/components/WhoSees';
import { useWhoSees } from '@/components/WhoSeesSheet';
import { authorLine, bytes, hoursMinutes, timeLeft, percent } from '@/lib/format';
import { openReader } from '@/lib/navigation';
import { downloadable, onPhone } from '@/offline';
import { useHowSure, useOffline, usePlacesHere } from '@/offline/hooks';
import { whyItFailed } from '@/offline/why';
import { useSession } from '@/session/SessionProvider';
import { useTheme } from '@/theme/ThemeProvider';
import { useSnackbar, useSnackbarInset } from '@/ui/Snackbar';

/** Jump prompts the user closed, for this app session. */
const dismissedJumps = new Set<string>();

function Meta({ icon, label }: { icon: IconName; label: string }) {
  const { colors } = useTheme();
  return (
    <View className="flex-row items-center gap-1.5">
      <Icon name={icon} size={16} color={colors['text-muted']} />
      <Text variant="caption" muted>
        {label}
      </Text>
    </View>
  );
}

/** One way into the book, "Ebook · EPUB", and how far along it is. It opens the files, to choose another. */
function FormatRow({
  book,
  kind,
  name,
  caption,
  fraction,
  playing,
  seen,
  onPress,
}: {
  book: BookDetail;
  kind: Edition['kind'];
  name: string;
  caption: string;
  /** Who sees it */
  seen: SeenBy;
  fraction?: number;
  playing?: boolean;
  onPress: () => void;
}) {
  const { colors } = useTheme();
  const what = kind === 'ebook' ? 'Ebook' : 'Audiobook';
  const who = useSeenLine({ book, seen });
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${what}, ${name}. ${caption}${who ? `. Seen by: ${who.label}` : ''}`}
      accessibilityHint="Shows the files"
      onPress={onPress}
      android_ripple={{ color: colors['surface-2'] }}
      className="min-h-18 flex-row items-center gap-4 px-4 py-3"
    >
      <View className="w-10 items-center">
        <Icon
          name={playing ? 'bars' : kind === 'ebook' ? 'openBook' : 'headphones'}
          size={22}
          color={playing ? colors.primary : colors.text}
        />
      </View>
      <View className="min-w-0 flex-1 gap-1">
        <Text variant="body-strong" numberOfLines={1}>
          {name === what ? what : `${what} · ${name}`}
        </Text>
        {fraction !== undefined ? <ProgressBar value={fraction} className="my-1" /> : null}
        <Text variant="caption" muted numberOfLines={1}>
          {caption}
        </Text>
        <WhoSees book={book} seen={seen} />
      </View>
      <Icon name="chevronRight" size={20} color={colors['text-muted']} />
    </Pressable>
  );
}

function EditDetailsSheet({
  book,
  visible,
  onClose,
}: {
  book: BookDetail;
  visible: boolean;
  onClose: () => void;
}) {
  const { client } = useSession();
  const invalidate = useInvalidateLibrary();
  const snack = useSnackbar();
  const [title, setTitle] = useState(book.title);
  const [authors, setAuthors] = useState(authorLine(book.authors));
  const [year, setYear] = useState(book.year ? String(book.year) : '');
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<{ title?: string; year?: string; form?: string }>({});
  const save = async () => {
    const e: typeof errors = {};
    if (!title.trim()) e.title = 'Enter a title.';
    const y = year.trim() ? Number(year.trim()) : undefined;
    if (year.trim() && (!Number.isInteger(y) || y! < 0 || y! > 3000))
      e.year = 'Enter a year, for example 1851.';
    setErrors(e);
    if (Object.keys(e).length) return;
    setBusy(true);
    try {
      await client.updateBook(book.id, {
        title: title.trim(),
        authors: authors
          .split(',')
          .map((a) => a.trim())
          .filter(Boolean),
        ...(y !== undefined ? { year: y } : {}),
      });
      await invalidate();
      onClose();
      snack.show('Saved.');
    } catch (err) {
      setErrors({ form: err instanceof Error ? err.message : 'Can’t save. Try again.' });
    } finally {
      setBusy(false);
    }
  };
  return (
    <Sheet
      visible={visible}
      onClose={onClose}
      title="Edit details"
      closeButton={false}
      footer={
        <View className="flex-1 flex-row justify-end gap-3">
          <Button label="Cancel" onPress={onClose} />
          <Button label="Save" variant="primary" loading={busy} onPress={save} />
        </View>
      }
    >
      <View className="gap-4 px-6">
        <TextField label="Title" value={title} onChangeText={setTitle} error={errors.title} />
        <TextField
          label="Authors"
          hint="Separate authors with commas."
          value={authors}
          onChangeText={setAuthors}
        />
        <TextField
          label="Year"
          value={year}
          onChangeText={setYear}
          keyboardType="number-pad"
          error={errors.year}
        />
        {errors.form ? <Text tone="danger">{errors.form}</Text> : null}
      </View>
    </Sheet>
  );
}

export default function BookScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const insets = useSafeAreaInsets();
  const { colors } = useTheme();
  const { client, session, phone } = useSession();
  const saysWhoSees = useSaysWhoSees();
  const howSure = useHowSure();
  const snack = useSnackbar();
  const cover = useCoverSource();
  const invalidate = useInvalidateLibrary();
  const q = useBook(id);
  const decks = useDecks().data?.items;
  // A book can go while its page is open: its owner deleted it, or stopped sharing it.
  const gone = !!q.error && whyItFailed(q.error) === 'gone';
  const offline = useOffline();
  usePlacesHere();
  const book = gone || !q.data ? undefined : phone.withPlaces(q.data);
  const audioEd = book ? listenEdition(book) : undefined;
  const ebook = book ? readEdition(book) : undefined;
  const np = useNowPlaying();
  const st = usePlayerState();
  const [sheet, setSheet] = useState<null | 'menu' | 'edit' | 'shelves' | 'phone' | 'add'>(null);
  const [files, setFiles] = useState<FilesAt | null>(null);
  const [ask, setAsk] = useState<AskSharing | null>(null);
  const away = useAway();
  const takesReports = useTakesReports();
  const whoSees = useWhoSees();
  // (Not over something else that they have opened since.)
  const lastShared = useRef(snack.show);
  useEffect(() => {
    lastShared.current = (note) =>
      book && !sheet && !files && !ask
        ? setAsk({ books: [book], share: false, note })
        : snack.show(note);
    return () => void (lastShared.current = snack.show);
  });
  const [, force] = useState(0);
  const [starting, setStarting] = useState(false);
  const [edits, setEdits] = useState(0);
  const mini = np.book && !st.idle ? MINI_PLAYER_SPACE + 8 : 0;
  useSnackbarInset(mini);

  if (!book) {
    return (
      <View className="flex-1 bg-bg">
        <TopBar onBack={() => router.back()} />
        {gone ? (
          <View className="gap-2 px-4 pt-6">
            <Text variant="heading">Book not found</Text>
          </View>
        ) : q.isError ? (
          <View className="gap-3 px-4 pt-6">
            <Text variant="heading">Can’t load this book</Text>
            <Button label="Try again" onPress={() => q.refetch()} />
          </View>
        ) : (
          <ActivityIndicator className="pt-10" />
        )}
      </View>
    );
  }

  const isThis = !!audioEd && np.book?.editionId === audioEd.id && !st.idle;
  const playing = isThis && (st.playing || st.waiting);
  const jump =
    book.jump && !dismissedJumps.has(`${book.id}:${book.jump.from}:${book.jump.label}`)
      ? book.jump
      : null;

  /** Listen always plays and opens the player, as Read opens the reader. */
  const listen = async () => {
    setStarting(true);
    try {
      await playBook({ client, phone }, book, { autoplay: true, editionId: audioEd?.id });
      router.push('/player');
    } catch (e) {
      snack.show(e instanceof Error ? e.message : 'Can’t start the audiobook.');
    } finally {
      setStarting(false);
    }
  };

  const doJump = async () => {
    if (!jump) return;
    if (jump.to === 'ebook') {
      const place = jump.place ?? jump.locator;
      openReader(book, { start: JSON.stringify(place), editionId: place.editionId });
    } else {
      await playBook({ client, phone }, book, {
        autoplay: true,
        startAtMs: jump.locator.audioMs ?? 0,
      });
      router.push('/player');
    }
  };

  const confirmDelete = () => {
    setSheet(null);
    Alert.alert(`Move “${book.title}” to trash?`, book.shared ? SHARED_IN_TRASH : undefined, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Move to trash',
        style: 'destructive',
        onPress: async () => {
          try {
            if (isThis) await stopPlayback();
            await client.deleteBook(book.id);
            await invalidate();
            router.back();
            snack.show(`Moved “${book.title}” to trash.`, {
              action: 'Undo',
              onAction: () => {
                void client
                  .restoreBook(book.id)
                  .then(() => invalidate())
                  .then(() => snack.show(`Restored “${book.title}”.`))
                  .catch((e: unknown) =>
                    snack.show(
                      e instanceof Error ? e.message : 'Can’t restore the book. Try again.',
                    ),
                  );
              },
            });
          } catch (e) {
            snack.show(e instanceof Error ? e.message : 'Can’t move the book to trash. Try again.');
          }
        },
      },
    ]);
  };

  // The book itself, and what was made from it (excerpts, condensed versions), which goes under Study.
  const { book: own, companions } = splitEditions(book.editions);
  const ebooks = own.filter((e) => e.kind === 'ebook');
  // One's own, and then what others shared. (Those that are a file open in the browser only.)
  const notes: (DerivedItem | SharedDerivedItem)[] = [
    ...(book.derived ?? []),
    ...(book.sharedDerived ?? []),
  ].filter(isReadableDerived);
  const furthest = book.furthest ?? 0;
  const mine = canChangeBook(book);
  const sure = howSure(book.id, [book]);
  /** Who sees the book: someone else's is theirs to change, and one's own is as sure as the last answer. */
  const seenBy = book.sharedBy
    ? sharedLine(book)
    : !saysWhoSees(book)
      ? undefined
      : inWords(book.shared ? 'Shared by you' : 'Only you', sure);
  const listenTo = async (e: Edition) => {
    try {
      await playBook({ client, phone }, book, { editionId: e.id, autoplay: true });
      router.push('/player');
    } catch (err) {
      snack.show(err instanceof Error ? err.message : 'Can’t start the audiobook.');
    }
  };

  // (What was kept with a downloaded book is as old as that.)
  const deck = decks?.find((d) => d.bookId === book.id) ?? book.deck;
  const deckCaption =
    deck.total === 0 ? 'None yet' : deck.due > 0 ? `${deck.due} due` : `${deck.total} cards`;

  const readCaption = !ebook
    ? 'Can’t be opened in Carrel'
    : ebook.progress
      ? `Read ${percent(ebook.progress.fraction)} · ${ebook.progress.label}`
      : 'Not started';
  const heard = audioEd?.progress;
  const length = audioEd?.durationMs;
  const here = isThis ? chapterAt(np.book!.chapters, st.positionMs).chapter : null;
  const listenFraction = isThis
    ? st.positionMs / (st.durationMs || np.book!.durationMs || 1)
    : heard?.fraction;
  const listenCaption = isThis
    ? [
        st.waiting ? 'Loading…' : st.playing ? 'Now playing' : 'Paused',
        here?.title,
        here ? timeLeft((here.endMs - st.positionMs) / (st.rate || 1)) : null,
      ]
        .filter(Boolean)
        .join(' · ')
    : heard
      ? `Listened ${percent(heard.fraction)} · ${heard.label}`
      : ['Not started', length ? hoursMinutes(length) : null].filter(Boolean).join(' · ');

  /** Reads or plays one of the files. */
  const openFile = (e: Edition) => {
    if (e.kind === 'audiobook') void listenTo(e);
    else openReader(book, { editionId: e.id });
  };

  const copies = onPhone(offline, book);
  const has = (e?: Edition) => !!e && !!offline.state(e.id)?.ready;
  const herePart =
    audioEd && !has(audioEd) && ebook
      ? 'Ebook downloaded'
      : ebook && !has(ebook) && has(audioEd)
        ? 'Audiobook downloaded'
        : 'Downloaded';
  const phoneLabel = copies.coming
    ? copies.coming.step === 'problem'
      ? 'Download stopped'
      : copyLine(
          {
            ready: false,
            bytes: 0,
            coming: { ...copies.coming, done: copies.done, total: copies.total },
          },
          session?.ended,
        )
    : copies.ready
      ? herePart
      : 'Download';

  return (
    <View className="flex-1 bg-bg">
      <TopBar
        onBack={() => router.back()}
        actions={
          <>
            <AskButton about={askAbout(book.title, authorLine(book.authors))} />
            <IconButton icon="more" label="More options" onPress={() => setSheet('menu')} />
          </>
        }
      />
      <ScrollView contentContainerStyle={{ paddingBottom: insets.bottom + 32 + mini }}>
        <View className="flex-row gap-4 px-4 pt-1">
          <Cover
            title={book.title}
            author={authorLine(book.authors)}
            color={book.coverColor}
            ink={book.coverInk}
            source={cover(book.coverUrl)}
            aspect={book.coverAspect}
            width={book.coverAspect && book.coverAspect > 0.85 ? 132 : 108}
            fit="hug"
            variant="shelf"
          />
          <View className="min-w-0 flex-1 gap-1">
            <Text variant="title" accessibilityRole="header">
              {book.title}
            </Text>
            <Text muted>{[authorLine(book.authors), book.year].filter(Boolean).join(' · ')}</Text>
            <View className="mt-1" />
            {book.readAlong ? <Meta icon="sync" label="Read-along ready" /> : null}
            {copies.ready ? (
              <Meta icon="phone" label={`${herePart} · ${bytes(copies.bytes)}`} />
            ) : null}
            {seenBy ? (
              <Meta
                icon={book.sharedBy || book.shared || sure === 'unknown' ? 'people' : 'lock'}
                label={seenBy}
              />
            ) : null}
          </View>
        </View>

        <View className="flex-row gap-3 px-4 pt-6">
          {ebook ? (
            <View className="flex-1">
              <Button
                label="Read"
                icon="openBook"
                variant="primary"
                block
                onPress={() => openReader(book)}
              />
            </View>
          ) : null}
          {audioEd ? (
            <View className="flex-1">
              <Button
                label="Listen"
                icon="headphones"
                variant={ebook ? 'outlined' : 'primary'}
                block
                loading={starting}
                onPress={listen}
              />
            </View>
          ) : null}
        </View>

        {copies.any || downloadable(book).length ? (
          <View className="px-4 pt-2">
            <Button
              label={phoneLabel}
              icon={copies.ready && !copies.coming ? 'phone' : 'download'}
              variant="text"
              size="sm"
              block
              onPress={() => setSheet('phone')}
            />
            {copies.coming && copies.total ? (
              <ProgressBar value={copies.done / copies.total} className="mb-1" />
            ) : null}
          </View>
        ) : null}

        {jump ? (
          <View className="mx-4 mt-3 flex-row items-center rounded-md bg-tonal">
            <Pressable
              accessibilityRole="button"
              onPress={doJump}
              className="min-h-12 flex-1 justify-center py-2 pl-4"
            >
              <Text variant="caption">
                {`You’re further in the ${jump.from} · `}
                <Text variant="caption" tone="primary" style={{ fontWeight: '600' }}>
                  {`Go to ${jump.label}`}
                </Text>
              </Text>
            </Pressable>
            <IconButton
              icon="close"
              size={20}
              label="Dismiss"
              onPress={() => {
                dismissedJumps.add(`${book.id}:${jump.from}:${jump.label}`);
                force((n) => n + 1);
              }}
            />
          </View>
        ) : null}

        <View className="pt-3">
          {ebooks.length ? (
            <FormatRow
              book={book}
              kind="ebook"
              name={editionName(ebook ?? ebooks[0]!)}
              caption={readCaption}
              fraction={ebook?.progress?.fraction}
              seen={editionSeenBy(book, ebook ?? ebooks[0]!)}
              onPress={() => setFiles({})}
            />
          ) : null}
          {audioEd ? (
            <FormatRow
              book={book}
              kind="audiobook"
              name={editionName(audioEd)}
              caption={listenCaption}
              fraction={listenFraction}
              playing={playing}
              seen={editionSeenBy(book, audioEd)}
              onPress={() => setFiles({})}
            />
          ) : null}
        </View>

        {book.jobs.filter(isActiveJob).map((j) => (
          <View key={j.id} className="flex-row items-center gap-3 px-4 pt-3">
            <ActivityIndicator size="small" />
            <Text variant="caption" muted className="flex-1">
              {j.label}
            </Text>
          </View>
        ))}

        {book.description ? (
          <View className="gap-2 px-4 pt-4">
            <Text variant="heading">About</Text>
            <Text muted>{book.description}</Text>
          </View>
        ) : null}

        <View className="mx-4 mt-4 border-t border-border" />
        {/* Everything made from the book, or about it; the book itself is in the rows above. */}
        <Text variant="heading" accessibilityRole="header" className="px-4 pb-1 pt-5">
          Study
        </Text>
        {companions.map((e) => (
          <ListRow
            key={e.id}
            leading={
              <Icon
                name={e.kind === 'audiobook' ? 'headphones' : 'openBook'}
                size={22}
                color={colors.text}
              />
            }
            title={fileLabel(e, book.editions)}
            caption={
              <>
                <Text variant="caption" muted>
                  {studyLine(e)}
                </Text>
                <WhoSees book={book} seen={editionSeenBy(book, e)} />
              </>
            }
            chevron
            onPress={() => (openable(e) ? openFile(e) : setFiles({ id: e.id }))}
          />
        ))}
        {notes.map((d) => {
          const ahead = d.reaches != null && d.reaches > furthest + 0.01;
          return (
            <ListRow
              key={d.id}
              leading={<Icon name="list" size={22} color={colors.text} />}
              title={d.title}
              caption={
                <>
                  <Text variant="caption" muted>
                    {[
                      'by' in d ? `Shared by ${d.by.name}` : null,
                      ...(ahead
                        ? ['Past your place']
                        : [derivedKindLabel(d.kind), isAiMade(d.provenance) ? 'AI-made' : null]),
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </Text>
                  <WhoSees book={book} seen={derivedSeenBy(book, d)} />
                </>
              }
              chevron
              onPress={() => router.push({ pathname: '/notes/[id]', params: { id: d.id } })}
            />
          );
        })}
        <ListRow
          leading={<Icon name="study" size={22} color={colors.text} />}
          title="Flashcards"
          caption={<WhoSees book={book} seen={ONLY_YOU} always />}
          value={deckCaption}
          chevron
          onPress={() => router.push({ pathname: '/deck/[id]', params: { id: deck.id } })}
        />

        {book.shelves.length || book.sharedShelves?.length ? (
          <>
            <Text variant="heading" accessibilityRole="header" className="px-4 pb-3 pt-6">
              On shelves
            </Text>
            <View className="flex-row flex-wrap gap-2 px-4">
              {[
                ...book.shelves.map((s) => ({ ...s, icon: undefined })),
                ...(book.sharedShelves ?? []).map((s) => ({ ...s, icon: 'people' as const })),
              ].map((s) => (
                <Chip
                  key={s.id}
                  label={s.name}
                  icon={s.icon}
                  onPress={() =>
                    router.push({ pathname: '/books', params: { title: s.name, shelf: s.id } })
                  }
                />
              ))}
            </View>
          </>
        ) : null}
      </ScrollView>
      {mini ? (
        <View
          className="absolute bottom-0 left-0 right-0 bg-bg pt-2"
          style={{ paddingBottom: insets.bottom }}
        >
          <MiniPlayer />
        </View>
      ) : null}

      <Sheet
        visible={sheet === 'menu'}
        onClose={() => setSheet(null)}
        title={book.title}
        note={away ? NEEDS_CONNECTION : authorLine(book.authors)}
      >
        <View className="mx-6 border-t border-border" />
        <SheetAction
          icon="library"
          label="Add to shelf"
          disabled={away}
          onPress={() => setSheet('shelves')}
        />
        <SheetAction
          disabled={away}
          icon="plus"
          label="Add file…"
          onPress={() => setSheet('add')}
        />
        {book.sharedBy && takesReports ? (
          <SheetAction
            disabled={away}
            icon="flag"
            label={REPORT_WORDS.title}
            onPress={() => {
              setSheet(null);
              router.push({
                pathname: '/report',
                params: { about: REPORT_WORDS.aboutBook(book.title) },
              });
            }}
          />
        ) : null}
        {mine ? (
          <>
            <SheetAction
              disabled={away}
              icon="people"
              label={book.shared ? 'Stop sharing…' : 'Share with everyone…'}
              onPress={() => {
                setSheet(null);
                setAsk({ books: [book], share: !book.shared });
              }}
            />
            <SheetAction
              disabled={away}
              icon="book"
              label="Merge into another book…"
              onPress={() => {
                setSheet(null);
                router.push({ pathname: '/pick', params: { id: book.id } });
              }}
            />
            <SheetAction
              disabled={away}
              icon="pencil"
              label="Edit details"
              onPress={() => {
                setEdits((n) => n + 1);
                setSheet('edit');
              }}
            />
            <View className="mx-6 border-t border-border" />
            <SheetAction
              icon="trash"
              label="Move to trash"
              danger
              disabled={away}
              onPress={confirmDelete}
            />
          </>
        ) : null}
      </Sheet>

      <OnPhoneSheet
        book={book}
        visible={sheet === 'phone'}
        onClose={() => setSheet(null)}
        nameOf={(e) => fileLabel(e, book.editions)}
      />
      <BookFiles
        book={book}
        at={files}
        onAt={setFiles}
        opens={[ebook?.id, audioEd?.id]}
        onOpen={openFile}
        onSharing={(e, what) =>
          void whoSees(book, [{ type: 'file', id: e.id }], what, (note) => lastShared.current(note))
        }
        onLastShared={(note) => setAsk({ books: [book], share: false, note })}
      />
      <BookShelvesSheet book={book} visible={sheet === 'shelves'} onClose={() => setSheet(null)} />
      {sheet === 'add' ? <AddFileSheet book={book} onClose={() => setSheet(null)} /> : null}

      <SharingSheet ask={ask} onClose={() => setAsk(null)} />

      <EditDetailsSheet
        key={edits}
        book={book}
        visible={sheet === 'edit'}
        onClose={() => setSheet(null)}
      />
    </View>
  );
}
