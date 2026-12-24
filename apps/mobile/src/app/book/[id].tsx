import {
  canChangeBook,
  canChangeEdition,
  ApiError,
  derivedKindLabel,
  derivedSeenBy,
  EDITION_SHARING,
  effectWords,
  editionProvenance,
  editionSeenBy,
  editionSharing,
  editionName,
  extentLabel,
  isAiMade,
  isLastShared,
  isReadableDerived,
  LAST_SHARED_LEAVES,
  ONLY_YOU,
  othersKeep,
  separateWords,
  sharedLine,
  splitEditions,
  type BookDetail,
  type DerivedItem,
  type Edition,
  type EditionSharing,
  type PreviewResponse,
  type SeenBy,
  type SharedDerivedItem,
} from '@carrel/client';
import * as Linking from 'expo-linking';
import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Pressable,
  ScrollView,
  View,
  useWindowDimensions,
} from 'react-native';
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
  useInvalidateLibrary,
  useSharing,
} from '@/api/queries';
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
import { addedLine, useSaysWhoSees, WhoSees } from '@/components/WhoSees';
import { useWhoSees } from '@/components/WhoSeesSheet';
import { authorLine, bytes, clock, hoursMinutes, minutesLeft, percent, plural } from '@/lib/format';
import { openReader } from '@/lib/navigation';
import { readEdition } from '@/lib/read-edition';
import { downloadable, onPhone } from '@/offline';
import { inWords, type Sure } from '@/offline/heard';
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

/** Audiobooks, EPUBs and PDFs can be opened here; other files are only stored. */
function openable(e: Edition) {
  return e.kind === 'audiobook' || e.format === 'epub' || e.format === 'pdf';
}

/** Length for audiobooks, size for everything else. */
function sizeLine(e: Edition) {
  return e.kind === 'audiobook' && e.durationMs ? clock(e.durationMs) : bytes(e.sizeBytes);
}

/** The edition's name; the file name is added when another edition of the kind has the same name. */
function editionLabel(e: Edition, all: Edition[]) {
  const name = editionName(e);
  const twin = all.some((o) => o.id !== e.id && o.kind === e.kind && editionName(o) === name);
  return twin && e.files[0] ? `${name} · ${e.files[0].name}` : name;
}

function formatDetail(book: BookDetail, e: Edition, sure: Sure) {
  const files = e.files.length > 1 ? plural(e.files.length, 'file') : '';
  const use = openable(e) ? '' : 'stored, can’t be opened here yet';
  const what = [extentLabel(e), editionProvenance(book, e), sizeLine(e), files, use]
    .filter(Boolean)
    .join(' · ');
  // How it got here has a line of its own. (Who sees it stands under that: `WhoSees`.)
  return [what, addedLine(book, e, sure)].filter(Boolean).join('\n');
}

/**
 * One way into the book: "Ebook · EPUB" or "Audiobook · AI narration · George", how far along it is, and
 * a down arrow, because tapping it picks which file Read or Listen uses.
 */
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
  const says = useSaysWhoSees();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${what}, ${name}. ${caption}${says(book) ? `. Seen by: ${seen.label}` : ''}`}
      accessibilityHint={`Shows this book’s ${what.toLowerCase()} files`}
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
      <Icon name="chevronDown" size={20} color={colors['text-muted']} />
    </Pressable>
  );
}

/** The files of one kind: choose which one opens, or see what else can be done with each. */
function FilesSheet({
  book,
  kind,
  visible,
  onClose,
  editions,
  all,
  current,
  onChoose,
  onActions,
}: {
  book: BookDetail;
  kind: Edition['kind'];
  visible: boolean;
  onClose: () => void;
  editions: Edition[];
  all: Edition[];
  /** The one that opens now. */
  current?: string;
  onChoose: (e: Edition) => void;
  onActions: (e: Edition) => void;
}) {
  const { colors } = useTheme();
  const { height } = useWindowDimensions();
  const open = editions.filter(openable);
  const other = editions.filter((e) => !openable(e));
  const choice = open.length > 1;
  const sure = useHowSure()(book.id, [book]);
  const row = (e: Edition, radio: boolean) => {
    const on = e.id === current;
    const name = editionLabel(e, all);
    const words = (
      <View className="min-w-0 flex-1">
        <Text variant="body-strong">{name}</Text>
        <Text variant="caption" muted>
          {formatDetail(book, e, sure)}
        </Text>
        <WhoSees book={book} seen={editionSeenBy(book, e)} />
      </View>
    );
    return (
      <View key={e.id} className="flex-row items-center pr-3">
        {radio ? (
          <Pressable
            accessibilityRole="radio"
            accessibilityState={{ checked: on }}
            onPress={() => {
              onChoose(e);
              onClose();
            }}
            android_ripple={{ color: colors['surface-2'] }}
            className="min-h-14 min-w-0 flex-1 flex-row items-center gap-4 py-2 pl-6"
          >
            <View
              className="h-5 w-5 items-center justify-center rounded-full"
              style={{ borderWidth: 2, borderColor: on ? colors.primary : colors.outline }}
            >
              {on ? <View className="h-2.5 w-2.5 rounded-full bg-primary" /> : null}
            </View>
            {words}
          </Pressable>
        ) : (
          <View className="min-h-14 min-w-0 flex-1 flex-row items-center py-2 pl-6">{words}</View>
        )}
        <IconButton icon="more" size={20} label={`More for ${name}`} onPress={() => onActions(e)} />
      </View>
    );
  };
  return (
    <Sheet
      visible={visible}
      onClose={onClose}
      title={kind === 'ebook' ? 'Ebook' : 'Audiobook'}
      note={
        choice
          ? kind === 'ebook'
            ? 'Read opens the one you choose.'
            : 'Listen plays the one you choose.'
          : undefined
      }
    >
      <ScrollView style={{ maxHeight: height * 0.6 }}>
        <View accessibilityRole={choice ? 'radiogroup' : undefined}>
          {open.map((e) => row(e, choice))}
        </View>
        {other.length ? (
          <>
            {open.length ? (
              <Text variant="group-label" muted className="px-6 pb-1 pt-4">
                Other files
              </Text>
            ) : null}
            {other.map((e) => row(e, false))}
          </>
        ) : null}
      </ScrollView>
    </Sheet>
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
    if (!title.trim()) e.title = 'Add a title.';
    const y = year.trim() ? Number(year.trim()) : undefined;
    if (year.trim() && (!Number.isInteger(y) || y! < 0 || y! > 3000))
      e.year = 'Use a year like 1851.';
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
      snack.show('Details saved.');
    } catch (err) {
      setErrors({ form: err instanceof Error ? err.message : 'Couldn’t save. Try again.' });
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
          hint="Separate names with commas."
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
  const canShare = !!useSharing();
  const saysWhoSees = useSaysWhoSees();
  const howSure = useHowSure();
  const snack = useSnackbar();
  const cover = useCoverSource();
  const invalidate = useInvalidateLibrary();
  const q = useBook(id);
  // A book can go while its page is open: its owner deleted it, or stopped sharing it.
  const gone = !!q.error && whyItFailed(q.error) === 'gone';
  const offline = useOffline();
  usePlacesHere();
  const book = gone || !q.data ? undefined : phone.withPlaces(q.data);
  const audioEd = book ? listenEdition(book) : undefined;
  const ebook = book ? readEdition(book) : undefined;
  const np = useNowPlaying();
  const st = usePlayerState();
  const [sheet, setSheet] = useState<
    null | 'menu' | 'edition' | 'audiobook' | 'ebook' | 'edit' | 'shelves' | 'phone'
  >(null);
  const [opened, setActing] = useState<Edition | null>(null);
  // (As it is now: its sheet can be open while the book is looked at again.)
  const acting = opened && (book?.editions.find((e) => e.id === opened.id) ?? opened);
  const [ask, setAsk] = useState<AskSharing | null>(null);
  const away = useAway();
  const whoSees = useWhoSees({
    book,
    // (Not over something else that they have opened since.)
    onLastShared: (note) =>
      book && !sheet && !ask ? setAsk({ books: [book], share: false, note }) : snack.show(note),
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
            <Text variant="heading">This book isn’t here</Text>
            <Text muted>
              It may have been deleted, or whoever shared it stopped. Files, notes and cards that
              you added to a shared book stay yours, in a book of your own.
            </Text>
          </View>
        ) : q.isError ? (
          <View className="gap-3 px-4 pt-6">
            <Text variant="heading">Couldn’t open this book</Text>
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
      snack.show(e instanceof Error ? e.message : 'Couldn’t start the audiobook.');
    } finally {
      setStarting(false);
    }
  };

  const doJump = async () => {
    if (!jump) return;
    if (jump.to === 'ebook') {
      openReader(book, { start: JSON.stringify(jump.locator), editionId: jump.locator.editionId });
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
    Alert.alert(
      `Move “${book.title}” to the trash?`,
      'It leaves your library. Its places, flashcards and shelves are kept in the trash, so you can put it back from Settings → Trash.' +
        (book.shared
          ? `\n\nNobody else here sees it while it’s in the trash. Once it’s deleted for good: ${othersKeep(1).replace(/^W/, 'w')}`
          : ''),
      [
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
              snack.show(`Moved “${book.title}” to the trash.`, {
                action: 'Undo',
                onAction: () => {
                  void client
                    .restoreBook(book.id)
                    .then(() => invalidate())
                    .then(() => snack.show(`Put “${book.title}” back.`))
                    .catch((e: unknown) =>
                      snack.show(e instanceof Error ? e.message : 'Couldn’t put it back.'),
                    );
                },
              });
            } catch (e) {
              snack.show(e instanceof Error ? e.message : 'Couldn’t move the book to the trash.');
            }
          },
        },
      ],
    );
  };

  // The book itself, and what was made from it (excerpts, condensed versions), which goes under Study.
  const { book: own, companions } = splitEditions(book.editions);
  const audiobooks = own.filter((e) => e.kind === 'audiobook');
  const ebooks = own.filter((e) => e.kind === 'ebook');
  const loadedHere = np.book?.bookId === book.id && !st.idle;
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
      : sure === 'now'
        ? book.shared
          ? 'You share this with everyone here'
          : 'Only you see this book'
        : sure === 'kept'
          ? inWords(book.shared ? 'Shared with everyone here' : 'Only you', sure)
          : 'Who sees this isn’t known until your server answers';
  /** What came with a shared book, or was shared on one */
  const seenByOthers = (e: Edition) =>
    e.yours ? !!e.shared : !!book.shared && !(e.hidden && !e.addedBy);

  const run = async (fn: () => Promise<unknown>, done: string) => {
    try {
      await fn();
      await invalidate();
      snack.show(done);
    } catch (e) {
      snack.show(e instanceof Error ? e.message : 'Something went wrong. Try again.');
    }
  };

  /** The chooser: make this the edition that opens (and switch the player if this book is loaded). */
  const choose = (e: Edition) => {
    if (e.id === (e.kind === 'audiobook' ? audioEd?.id : ebook?.id)) return;
    void run(
      async () => {
        await client.updateEdition(e.id, { preferred: true });
        if (e.kind === 'audiobook' && loadedHere) {
          await playBook({ client, phone }, book, {
            editionId: e.id,
            autoplay: st.playing || st.waiting,
          });
        }
      },
      e.kind === 'audiobook' ? 'Listen plays this one now.' : 'Read opens this one now.',
    );
  };

  const changeSharing = (e: Edition, what: EditionSharing) => {
    setSheet(null);
    whoSees.change({ type: 'file', id: e.id }, what);
  };

  /** Files are chosen in the browser, as when adding books. */
  const addFile = () => {
    setSheet(null);
    if (session) void Linking.openURL(`${session.serverUrl}/books/${book.id}`);
  };

  const openEdition = (e: Edition) => {
    setActing(e);
    setSheet('edition');
  };

  const listenTo = async (e: Edition) => {
    setSheet(null);
    try {
      await playBook({ client, phone }, book, { editionId: e.id, autoplay: true });
      router.push('/player');
    } catch (err) {
      snack.show(err instanceof Error ? err.message : 'Couldn’t start the audiobook.');
    }
  };

  const setPreferred = (e: Edition, preferred: boolean) => {
    setSheet(null);
    void run(
      () => client.updateEdition(e.id, { preferred }),
      !preferred
        ? 'Carrel will choose which one opens.'
        : e.kind === 'audiobook'
          ? 'Listen plays this one now.'
          : 'Read opens this one now.',
    );
  };

  const removeEdition = async (e: Edition) => {
    setSheet(null);
    const name = editionLabel(e, book.editions);
    const imported = e.provenance?.madeBy === 'import';
    // What goes with it, the notes made for it included, and who loses them, is the server's to say.
    let asked: PreviewResponse | undefined;
    try {
      asked = await client.previewChange({ operation: 'deleteEdition', input: { id: e.id } });
    } catch (err) {
      // (A server from before it could say: asked in the app's own words.)
      if (!(err instanceof ApiError && err.code === 'server_too_old')) {
        snack.show(err instanceof Error ? err.message : 'Something went wrong. Try again.');
        return;
      }
    }
    Alert.alert(
      `Remove “${name}”?`,
      asked
        ? effectWords(asked.effects).paragraphs.join('\n\n')
        : `Its files, your place in it and its read-along are deleted.${
            seenByOthers(e) ? ' Everyone else here loses it too.' : ''
          } This can’t be undone.${imported ? ' The original in your sources isn’t touched.' : ''}`,
      [
        { text: 'Keep it', style: 'cancel' },
        {
          text: 'Remove',
          style: 'destructive',
          onPress: () =>
            void run(async () => {
              const wasPlaying = np.book?.editionId === e.id && !st.idle;
              await client.removeEdition(e.id, asked?.mark).catch((err: unknown) => {
                if (err instanceof ApiError && err.code === 'changed')
                  throw new Error(
                    'It changed while you were looking, so nothing was removed. Look again.',
                  );
                throw err;
              });
              if (wasPlaying) await stopPlayback();
            }, 'Removed.'),
        },
      ],
    );
  };

  const removeOlderAudio = (e: Edition) => {
    setSheet(null);
    const n = e.replacedFiles?.length ?? 0;
    Alert.alert(
      'Remove the older audio?',
      `${plural(n, 'file')} that newer chapter audio replaced ${n === 1 ? 'is' : 'are'} deleted. The audiobook doesn’t change. This can’t be undone.`,
      [
        { text: 'Keep it', style: 'cancel' },
        {
          text: 'Remove',
          style: 'destructive',
          onPress: () =>
            void run(() => client.removeReplacedAudio(e.id), 'Removed the older audio.'),
        },
      ],
    );
  };

  /** Between the book's own files and what goes with it. */
  const setExtent = (e: Edition, extent: 'full' | 'companion') => {
    setSheet(null);
    void run(
      () => client.updateEdition(e.id, { extent, ...(e.preferred ? { preferred: false } : {}) }),
      extent === 'full' ? 'It’s one of the book’s files now.' : 'It’s under Study now.',
    );
  };

  const separate = (e: Edition) => {
    setSheet(null);
    const words = separateWords(book, e);
    Alert.alert(words.title, words.text.join('\n\n'), [
      { text: 'Cancel', style: 'cancel' },
      {
        text: words.button,
        onPress: async () => {
          try {
            if (np.book?.editionId === e.id && !st.idle) await stopPlayback();
            const made = await phone.howSure.change([book.id], () => client.separateEdition(e.id));
            await invalidate();
            snack.show(
              `“${made.title}” is a book of its own now.${seenByOthers(e) ? ' Only you see it.' : ''}`,
              {
                action: 'Open',
                onAction: () => router.push({ pathname: '/book/[id]', params: { id: made.id } }),
              },
            );
          } catch (err) {
            if (isLastShared(err))
              return setAsk({ books: [book], share: false, note: LAST_SHARED_LEAVES });
            snack.show(err instanceof Error ? err.message : 'Couldn’t do that. Try again.');
          }
        },
      },
    ]);
  };

  const deckCaption =
    book.deck.total === 0
      ? 'None yet'
      : book.deck.due > 0
        ? `${book.deck.due} due`
        : `${book.deck.total} cards`;

  const readCaption = !ebook
    ? 'Stored, can’t be opened here yet'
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
        here ? minutesLeft((here.endMs - st.positionMs) / (st.rate || 1)) : null,
      ]
        .filter(Boolean)
        .join(' · ')
    : heard
      ? `Listened ${percent(heard.fraction)} · ${heard.label}`
      : ['Not started', length ? hoursMinutes(length) : null].filter(Boolean).join(' · ');

  /** What may be done with the file whose actions are open, and about who sees it */
  const can = !!acting && canChangeEdition(book, acting);
  const acts = acting ? editionSharing(book, acting) : undefined;

  const openCompanion = (e: Edition) => {
    if (e.kind === 'audiobook') void listenTo(e);
    else if (openable(e)) openReader(book, { editionId: e.id });
    else openEdition(e);
  };

  const copies = onPhone(offline, book);
  const has = (e?: Edition) => !!e && !!offline.state(e.id)?.ready;
  const herePart =
    audioEd && !has(audioEd) && ebook
      ? 'Ebook on this phone'
      : ebook && !has(ebook) && has(audioEd)
        ? 'Audiobook on this phone'
        : 'On this phone';
  const phoneLabel = copies.coming
    ? copies.coming.step === 'problem'
      ? 'The download stopped'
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
        actions={<IconButton icon="more" label="More options" onPress={() => setSheet('menu')} />}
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
            ) : (
              <Meta icon="cloud" label="Streams from your server" />
            )}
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
                {`You ${jump.from === 'audiobook' ? 'listened' : 'read'} further · `}
                <Text variant="caption" tone="primary" style={{ fontWeight: '600' }}>
                  {`Jump to ${jump.label}`}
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
              name={editionLabel(ebook ?? ebooks[0]!, own)}
              caption={readCaption}
              fraction={ebook?.progress?.fraction}
              seen={editionSeenBy(book, ebook ?? ebooks[0]!)}
              onPress={() => setSheet('ebook')}
            />
          ) : null}
          {audioEd ? (
            <FormatRow
              book={book}
              kind="audiobook"
              name={editionLabel(audioEd, own)}
              caption={listenCaption}
              fraction={listenFraction}
              playing={playing}
              seen={editionSeenBy(book, audioEd)}
              onPress={() => setSheet('audiobook')}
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
            title={editionLabel(e, book.editions)}
            caption={
              <>
                <Text variant="caption" muted>
                  {[
                    extentLabel(e),
                    e.kind === 'audiobook' ? 'Audio' : e.format === 'pdf' ? 'PDF' : 'Ebook',
                    isAiMade(e.provenance) ? 'AI-made' : null,
                    e.progress ? percent(e.progress.fraction) : sizeLine(e),
                    addedLine(book, e, sure),
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </Text>
                <WhoSees book={book} seen={editionSeenBy(book, e)} />
              </>
            }
            trailing={
              <View className="-mr-3">
                <IconButton
                  icon="more"
                  size={20}
                  label={`More for ${editionLabel(e, book.editions)}`}
                  onPress={() => openEdition(e)}
                />
              </View>
            }
            onPress={() => openCompanion(e)}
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
                        ? ['Goes past where you are']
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
          onPress={() => router.push({ pathname: '/deck/[id]', params: { id: book.deck.id } })}
        />
        <ListRow
          leading={<Icon name="quote" size={22} color={colors.text} />}
          title="Notes and highlights"
          caption={<WhoSees book={book} seen={ONLY_YOU} always />}
          value="None yet"
          chevron
          onPress={() => snack.show('Notes and highlights come in a later version.')}
        />
        {mine ? (
          <ListRow
            leading={<Icon name="plus" size={22} color={colors.primary} />}
            title="Add from your library"
            tone="primary"
            caption="Workbooks and guides that go with this book"
            onPress={() =>
              router.push({ pathname: '/pick', params: { for: 'study', id: book.id } })
            }
          />
        ) : null}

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
          label="Shelves…"
          disabled={away}
          onPress={() => setSheet('shelves')}
        />
        {canShare ? (
          <SheetAction
            disabled={away}
            icon="plus"
            label="Add a file…"
            caption="Opens this book in your browser, where you can choose one."
            onPress={addFile}
          />
        ) : null}
        {mine ? (
          <>
            {canShare ? (
              <SheetAction
                disabled={away}
                icon="people"
                label={book.shared ? 'Stop sharing…' : 'Share with everyone here…'}
                onPress={() => {
                  setSheet(null);
                  setAsk({ books: [book], share: !book.shared });
                }}
              />
            ) : null}
            <SheetAction
              disabled={away}
              icon="book"
              label="Move into another book…"
              caption="For a workbook, or another format of a book you have."
              onPress={() => {
                setSheet(null);
                router.push({ pathname: '/pick', params: { for: 'move', id: book.id } });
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
        nameOf={(e) => editionLabel(e, book.editions)}
      />
      <FilesSheet
        book={book}
        kind="ebook"
        visible={sheet === 'ebook'}
        onClose={() => setSheet(null)}
        editions={ebooks}
        all={own}
        current={ebook?.id}
        onChoose={choose}
        onActions={openEdition}
      />
      <FilesSheet
        book={book}
        kind="audiobook"
        visible={sheet === 'audiobook'}
        onClose={() => setSheet(null)}
        editions={audiobooks}
        all={own}
        current={audioEd?.id}
        onChoose={choose}
        onActions={openEdition}
      />

      <Sheet
        visible={sheet === 'edition' && !!acting}
        onClose={() => setSheet(null)}
        title={acting ? editionLabel(acting, book.editions) : ''}
        note={away ? NEEDS_CONNECTION : acting ? formatDetail(book, acting, sure) : undefined}
      >
        {acting ? (
          <>
            <View className="px-6 pb-3">
              <WhoSees book={book} seen={editionSeenBy(book, acting)} />
            </View>
            <View className="mx-6 border-t border-border" />
            {acting.kind === 'audiobook' ? (
              <SheetAction
                icon="headphones"
                label="Listen to this one"
                onPress={() => void listenTo(acting)}
              />
            ) : openable(acting) ? (
              <SheetAction
                icon="openBook"
                label="Read this one"
                onPress={() => {
                  setSheet(null);
                  openReader(book, { editionId: acting.id });
                }}
              />
            ) : null}
            {acting.preferred ? (
              <SheetAction
                icon="sync"
                disabled={away}
                label="Let Carrel choose"
                caption={
                  acting.kind === 'audiobook'
                    ? 'Listen plays whichever audiobook Carrel picks.'
                    : 'Read opens whichever ebook Carrel picks.'
                }
                onPress={() => setPreferred(acting, false)}
              />
            ) : null}
            {acts ? (
              <SheetAction
                icon={acts === 'hide' ? 'eyeOff' : acts === 'show' ? 'eye' : 'people'}
                label={EDITION_SHARING[acts].label}
                onPress={() => changeSharing(acting, acts)}
                disabled={away || sure !== 'now'}
              />
            ) : null}
            {can && acting.replacedFiles?.length ? (
              <SheetAction
                icon="trash"
                disabled={away}
                label={`Remove older audio (${plural(acting.replacedFiles.length, 'file')})`}
                caption="Audio that newer chapter audio replaced. It isn’t played."
                onPress={() => removeOlderAudio(acting)}
              />
            ) : null}
            {!can ? null : companions.includes(acting) ? (
              <SheetAction
                icon="file"
                disabled={away}
                label="Show with the book’s files"
                caption="For another format or edition of the same book."
                onPress={() => setExtent(acting, 'full')}
              />
            ) : own.length > 1 ? (
              <SheetAction
                icon="study"
                disabled={away}
                label="Move to Study"
                caption="For a workbook or guide that goes with the book."
                onPress={() => setExtent(acting, 'companion')}
              />
            ) : null}
            {can && book.editions.length > 1 ? (
              <SheetAction
                icon="book"
                disabled={away || sure !== 'now'}
                label="Make it its own book…"
                onPress={() => separate(acting)}
              />
            ) : null}
            {can && book.editions.length > 1 ? (
              <>
                <View className="mx-6 border-t border-border" />
                <SheetAction
                  icon="trash"
                  disabled={away}
                  label="Remove…"
                  danger
                  onPress={() => removeEdition(acting)}
                />
              </>
            ) : null}
          </>
        ) : null}
      </Sheet>

      <BookShelvesSheet book={book} visible={sheet === 'shelves'} onClose={() => setSheet(null)} />

      <SharingSheet ask={ask} onClose={() => setAsk(null)} />
      {whoSees.sheet}

      <EditDetailsSheet
        key={edits}
        book={book}
        visible={sheet === 'edit'}
        onClose={() => setSheet(null)}
      />
    </View>
  );
}
