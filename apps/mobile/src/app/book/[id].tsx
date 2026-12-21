import {
  derivedKindLabel,
  editionName,
  isAiMade,
  isReadableDerived,
  provenanceLine,
  type BookDetail,
  type Edition,
  type Job,
} from '@carrel/client';
import { useQueryClient } from '@tanstack/react-query';
import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { ActivityIndicator, Alert, Pressable, ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { player, usePlayerState } from '@/audio';
import {
  chapterAt,
  listenEdition,
  playBook,
  stopPlayback,
  useNowPlaying,
} from '@/audio/nowPlaying';
import {
  isActiveJob,
  useAudio,
  useBook,
  useCoverSource,
  useInvalidateLibrary,
  useQueryKey,
  useSettings,
} from '@/api/queries';
import { Button, IconButton } from '@/components/Button';
import { Cover } from '@/components/Cover';
import { Icon, type IconName } from '@/components/Icon';
import { ListRow } from '@/components/ListRow';
import { ProgressBar } from '@/components/ProgressBar';
import { TopBar } from '@/components/Screen';
import { ChoiceSheet, Sheet } from '@/components/Sheet';
import { Text } from '@/components/Text';
import { TextField } from '@/components/TextField';
import {
  authorLine,
  bytes,
  clock,
  minutesLeft,
  percent,
  plural,
  usd,
  usdLimit,
} from '@/lib/format';
import { CeilingSheet, StopJobSheet } from '@/narration/JobSheets';
import { MakeAudiobookSheet } from '@/narration/MakeAudiobookSheet';
import { JobCard } from '@/narration/parts';
import { openReader, readEdition } from '@/lib/navigation';
import { useSession } from '@/session/SessionProvider';
import { useTheme } from '@/theme/ThemeProvider';
import { useSnackbar } from '@/ui/Snackbar';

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

function formatLabel(e: Edition) {
  return e.format === 'other'
    ? (e.files[0]?.name.split('.').pop()?.toUpperCase() ?? 'File')
    : e.format.toUpperCase();
}

/** Audiobooks and EPUBs can be opened here; other files are only stored. */
function openable(e: Edition) {
  return e.kind === 'audiobook' || e.format === 'epub';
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

function formatDetail(e: Edition) {
  const kind = e.kind === 'ebook' ? 'Ebook' : 'Audiobook';
  const files = e.files.length > 1 ? plural(e.files.length, 'file') : '';
  const use = openable(e)
    ? e.preferred
      ? 'opens by default'
      : ''
    : 'stored, can’t be opened here yet';
  return [kind, provenanceLine(e.provenance), sizeLine(e), files, use].filter(Boolean).join(' · ');
}

function SheetAction({
  icon,
  label,
  caption,
  danger,
  onPress,
}: {
  icon: IconName;
  label: string;
  caption?: string;
  danger?: boolean;
  onPress: () => void;
}) {
  const { colors } = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      android_ripple={{ color: colors['surface-2'] }}
      className="min-h-14 flex-row items-center gap-4 px-6 py-2"
    >
      <Icon name={icon} size={22} color={danger ? colors.danger : colors.text} />
      <View className="flex-1">
        <Text variant="body-strong" tone={danger ? 'danger' : undefined}>
          {label}
        </Text>
        {caption ? (
          <Text variant="caption" muted>
            {caption}
          </Text>
        ) : null}
      </View>
    </Pressable>
  );
}

/** "Audiobook · AI narration · Sarah   Change" under Read and Listen, when there's a choice. */
function ChooserRow({ label, onChange }: { label: string; onChange: () => void }) {
  return (
    <View className="flex-row items-center gap-2 pl-4 pr-2">
      <Text variant="caption" muted numberOfLines={1} className="min-w-0 flex-1">
        {label}
      </Text>
      <Button label="Change" variant="text" size="sm" onPress={onChange} />
    </View>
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
  const { client } = useSession();
  const snack = useSnackbar();
  const cover = useCoverSource();
  const invalidate = useInvalidateLibrary();
  const q = useBook(id);
  const book = q.data;
  const audioEd = book ? listenEdition(book) : undefined;
  const ebook = book ? readEdition(book) : undefined;
  const audio = useAudio(audioEd?.id);
  const np = useNowPlaying();
  const st = usePlayerState();
  const [sheet, setSheet] = useState<
    | null
    | 'menu'
    | 'formats'
    | 'edition'
    | 'chooseAudio'
    | 'chooseEbook'
    | 'edit'
    | 'narrate'
    | 'stopJob'
    | 'ceiling'
  >(null);
  const [acting, setActing] = useState<Edition | null>(null);
  const settings = useSettings();
  const qc = useQueryClient();
  const key = useQueryKey();
  const [stopping, setStopping] = useState<string | null>(null);
  const [jobBusy, setJobBusy] = useState(false);
  const [jobErr, setJobErr] = useState<string | null>(null);
  const [, force] = useState(0);
  const [starting, setStarting] = useState(false);

  if (!book) {
    return (
      <View className="flex-1 bg-bg">
        <TopBar onBack={() => router.back()} />
        {q.isError ? (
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
  const playing = isThis && st.playing;
  const chapters = isThis ? np.book!.chapters : (audio.data?.chapters ?? []);
  const listenMs = isThis ? st.positionMs : (book.listening?.locator.audioMs ?? 0);
  const { chapter } = chapterAt(chapters, listenMs);
  const chLen = chapter ? chapter.endMs - chapter.startMs : (audio.data?.durationMs ?? 0);
  const chInto = chapter ? listenMs - chapter.startMs : listenMs;
  const jump =
    book.jump && !dismissedJumps.has(`${book.id}:${book.jump.from}:${book.jump.label}`)
      ? book.jump
      : null;

  const listen = async () => {
    if (isThis) return player.toggle();
    setStarting(true);
    try {
      await playBook(client, book, { autoplay: true });
    } catch (e) {
      snack.show(e instanceof Error ? e.message : 'Couldn’t start the audiobook.');
    } finally {
      setStarting(false);
    }
  };

  const openPlayer = async () => {
    if (!isThis) {
      try {
        await playBook(client, book, { autoplay: false });
      } catch (e) {
        snack.show(e instanceof Error ? e.message : 'Couldn’t load the audiobook.');
        return;
      }
    }
    router.push('/player');
  };

  const doJump = async () => {
    if (!jump) return;
    if (jump.to === 'ebook') {
      openReader(book, { start: JSON.stringify(jump.locator), editionId: jump.locator.editionId });
    } else {
      await playBook(client, book, { autoplay: true, startAtMs: jump.locator.audioMs ?? 0 });
      router.push('/player');
    }
  };

  const confirmDelete = () => {
    setSheet(null);
    Alert.alert(
      `Move “${book.title}” to the trash?`,
      'It leaves your library. Its places, flashcards and shelves are kept in the trash, so you can put it back from Settings → Trash.',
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

  const audiobooks = book.editions.filter((e) => e.kind === 'audiobook');
  const epubs = book.editions.filter((e) => e.kind === 'ebook' && e.format === 'epub');
  const loadedHere = np.book?.bookId === book.id && !st.idle;
  const notes = (book.derived ?? []).filter(isReadableDerived);
  const furthest = book.furthest ?? 0;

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
          await playBook(client, book, { editionId: e.id, autoplay: st.playing });
        }
      },
      e.kind === 'audiobook' ? 'Listen plays this one now.' : 'Read opens this one now.',
    );
  };

  const openEdition = (e: Edition) => {
    setActing(e);
    setSheet('edition');
  };

  const listenTo = async (e: Edition) => {
    setSheet(null);
    try {
      await playBook(client, book, { editionId: e.id, autoplay: true });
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

  const removeEdition = (e: Edition) => {
    setSheet(null);
    const name = editionLabel(e, book.editions);
    const imported = e.provenance?.madeBy === 'import';
    Alert.alert(
      `Remove “${name}”?`,
      `Its files, your place in it and its read-along are deleted. This can’t be undone.${
        imported ? ' The original in your sources isn’t touched.' : ''
      }`,
      [
        { text: 'Keep it', style: 'cancel' },
        {
          text: 'Remove',
          style: 'destructive',
          onPress: () =>
            void run(async () => {
              const wasPlaying = np.book?.editionId === e.id && !st.idle;
              await client.removeEdition(e.id);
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

  const job: Job | null = book.jobs.find((j) => j.kind === 'narration' && isActiveJob(j)) ?? null;
  const aiOn = !!settings.data?.aiEnabled;
  const canNarrate = aiOn && !!ebook && !job;
  const otherAudiobook = book.editions.some((e) => e.kind === 'audiobook');

  const refreshJob = async () => {
    await Promise.all([q.refetch(), qc.invalidateQueries({ queryKey: [key, 'spending'] })]);
  };
  const openJobSheet = (s: 'stopJob' | 'ceiling') => {
    setJobErr(null);
    setSheet(s);
  };
  const stopJob = async () => {
    if (!job) return;
    setJobBusy(true);
    setJobErr(null);
    try {
      const j = await client.cancelJob(job.id);
      setSheet(null);
      if (j.status === 'running') setStopping(j.id);
      snack.show(
        `Stopped. The ${usd(j.spentUsd ?? job.spentUsd ?? 0)} already spent isn’t refunded.`,
      );
      await refreshJob();
    } catch (e) {
      setJobErr(e instanceof Error ? e.message : 'Couldn’t stop it. Try again.');
    } finally {
      setJobBusy(false);
    }
  };
  const approveCeiling = async (ceilingUsd: number) => {
    if (!job) return;
    setJobBusy(true);
    setJobErr(null);
    try {
      const stalled = job.pauseReason === 'credits' || job.pauseReason === 'error';
      await client.approveCeiling(job.id, ceilingUsd);
      setSheet(null);
      snack.show(
        stalled
          ? 'Carrying on. Carrel will tell you when it’s ready.'
          : `Carrying on, up to ${usdLimit(ceilingUsd)}. Carrel will tell you when it’s ready.`,
      );
      await refreshJob();
    } catch (e) {
      setJobErr(e instanceof Error ? e.message : 'Couldn’t approve that. Try again.');
    } finally {
      setJobBusy(false);
    }
  };
  const jobCard = job ? (
    <JobCard
      job={job}
      stopping={stopping === job.id}
      onStop={() => openJobSheet('stopJob')}
      onApproveMore={() => openJobSheet('ceiling')}
      onResume={() => job && void approveCeiling(job.ceilingUsd ?? 0)}
    />
  ) : null;

  const deckCaption =
    book.deck.total === 0
      ? 'None yet'
      : book.deck.due > 0
        ? `${book.deck.due} due`
        : `${book.deck.total} cards`;
  const formats = [...new Set(book.editions.map(formatLabel))].join(', ');

  return (
    <View className="flex-1 bg-bg">
      <TopBar
        onBack={() => router.back()}
        actions={<IconButton icon="more" label="More options" onPress={() => setSheet('menu')} />}
      />
      <ScrollView contentContainerStyle={{ paddingBottom: insets.bottom + 32 }}>
        <View className="flex-row gap-4 px-4 pt-1">
          <Cover
            title={book.title}
            author={authorLine(book.authors)}
            color={book.coverColor}
            ink={book.coverInk}
            source={cover(book.coverUrl)}
            width={108}
            variant="shelf"
          />
          <View className="min-w-0 flex-1 gap-1">
            <Text variant="title" accessibilityRole="header">
              {book.title}
            </Text>
            <Text muted>{[authorLine(book.authors), book.year].filter(Boolean).join(' · ')}</Text>
            <View className="mt-2 flex-row flex-wrap gap-x-3 gap-y-1">
              {book.hasEbook ? <Meta icon="openBook" label="Ebook" /> : null}
              {book.hasAudiobook ? <Meta icon="headphones" label="Audiobook" /> : null}
            </View>
            {book.readAlong ? <Meta icon="sync" label="Read-along ready" /> : null}
            <Meta icon="cloud" label="Streams from your server" />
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
                label={playing ? 'Pause' : 'Listen'}
                icon={playing ? 'pause' : 'headphones'}
                variant={ebook ? 'outlined' : 'primary'}
                block
                loading={starting}
                onPress={listen}
              />
            </View>
          ) : null}
        </View>

        {(ebook && epubs.length > 1) || (audioEd && audiobooks.length > 1) ? (
          <View className="pt-1">
            {ebook && epubs.length > 1 ? (
              <ChooserRow
                label={`Ebook · ${editionLabel(ebook, book.editions)}`}
                onChange={() => setSheet('chooseEbook')}
              />
            ) : null}
            {audioEd && audiobooks.length > 1 ? (
              <ChooserRow
                label={`Audiobook · ${editionLabel(audioEd, book.editions)}`}
                onChange={() => setSheet('chooseAudio')}
              />
            ) : null}
          </View>
        ) : null}

        {ebook ? (
          <View className="gap-2 px-4 pt-4">
            <ProgressBar value={book.reading?.fraction ?? 0} />
            <Text variant="caption" muted>
              {book.reading
                ? `Read ${percent(book.reading.fraction)} · ${book.reading.label}`
                : 'Not started'}
            </Text>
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

        {audioEd ? (
          <View className="pt-2">
            <ListRow
              leading={
                <Icon
                  name={playing ? 'bars' : 'headphones'}
                  size={22}
                  color={playing ? colors.primary : colors.text}
                />
              }
              title={`Audiobook · ${chapter ? chapter.title : 'Not started'}`}
              caption={
                playing
                  ? `Now playing · ${minutesLeft(chLen - chInto)}`
                  : chapter && (listenMs > 0 || isThis)
                    ? `Listened to ${clock(chInto)} of ${clock(chLen)}`
                    : audio.data
                      ? `${clock(audio.data.durationMs)} in all`
                      : ' '
              }
              chevron
              onPress={openPlayer}
            />
          </View>
        ) : null}

        {jobCard ? <View className="px-4 pt-3">{jobCard}</View> : null}

        {book.description ? (
          <View className="gap-2 px-4 pt-4">
            <Text variant="heading">About</Text>
            <Text muted>{book.description}</Text>
          </View>
        ) : null}

        {notes.length > 0 ? (
          <View className="pt-4">
            <Text variant="heading" className="px-4 pb-1">
              Summaries and notes
            </Text>
            {notes.map((d) => {
              const ahead = d.reaches != null && d.reaches > furthest + 0.01;
              return (
                <ListRow
                  key={d.id}
                  leading={<Icon name="list" size={22} color={colors.text} />}
                  title={d.title}
                  caption={
                    ahead
                      ? 'Goes past where you are'
                      : `${derivedKindLabel(d.kind)}${isAiMade(d.provenance) ? ' · AI-made' : ''}`
                  }
                  chevron
                  onPress={() => router.push({ pathname: '/notes/[id]', params: { id: d.id } })}
                />
              );
            })}
          </View>
        ) : null}

        <View className="mx-4 mt-4 border-t border-border" />
        <View className="pt-2">
          <ListRow
            leading={<Icon name="quote" size={22} color={colors.text} />}
            title="Notes and highlights"
            value="None yet"
            chevron
            onPress={() => snack.show('Notes and highlights come in a later version.')}
          />
          <ListRow
            leading={<Icon name="study" size={22} color={colors.text} />}
            title="Flashcards"
            value={deckCaption}
            chevron
            onPress={() => router.push({ pathname: '/deck/[id]', params: { id: book.deck.id } })}
          />
          <ListRow
            leading={<Icon name="file" size={22} color={colors.text} />}
            title="Formats"
            value={formats}
            chevron
            onPress={() => setSheet('formats')}
          />
        </View>
      </ScrollView>

      <Sheet
        visible={sheet === 'menu'}
        onClose={() => setSheet(null)}
        title={book.title}
        note={authorLine(book.authors)}
      >
        <View className="mx-6 border-t border-border" />
        <Pressable
          accessibilityRole="button"
          onPress={() => setSheet('edit')}
          android_ripple={{ color: colors['surface-2'] }}
          className="min-h-14 flex-row items-center gap-4 px-6"
        >
          <Icon name="pencil" size={22} color={colors.text} />
          <Text variant="body-strong">Edit details</Text>
        </Pressable>
        <View className="mx-6 border-t border-border" />
        {jobCard ? (
          <View className="px-4 py-2">
            <JobCard
              job={job!}
              stopping={stopping === job!.id}
              onStop={() => openJobSheet('stopJob')}
              onApproveMore={() => openJobSheet('ceiling')}
              onResume={() => job && void approveCeiling(job.ceilingUsd ?? 0)}
            />
          </View>
        ) : canNarrate ? (
          <Pressable
            accessibilityRole="button"
            onPress={() => setSheet('narrate')}
            android_ripple={{ color: colors['surface-2'] }}
            className="min-h-[72px] flex-row items-center gap-4 px-6 py-2"
          >
            <Icon name="wave" size={22} color={colors.text} />
            <View className="flex-1">
              <Text variant="body-strong">Make a new audiobook</Text>
              <Text variant="caption" muted>
                From the ebook, in another voice. You approve the cost first.
              </Text>
            </View>
          </Pressable>
        ) : null}
        {jobCard || canNarrate ? <View className="mx-6 border-t border-border" /> : null}
        <Pressable
          accessibilityRole="button"
          onPress={confirmDelete}
          android_ripple={{ color: colors['surface-2'] }}
          className="min-h-14 flex-row items-center gap-4 px-6"
        >
          <Icon name="trash" size={22} color={colors.danger} />
          <Text variant="body-strong" tone="danger">
            Move to trash
          </Text>
        </Pressable>
      </Sheet>

      <Sheet
        visible={sheet === 'formats'}
        onClose={() => setSheet(null)}
        title="Formats"
        note="Carrel keeps every file you add."
      >
        {book.editions.map((e) => (
          <Pressable
            key={e.id}
            accessibilityRole="button"
            accessibilityLabel={`${editionLabel(e, book.editions)}, ${formatDetail(e)}`}
            accessibilityHint="Shows what you can do with it"
            android_ripple={{ color: colors['surface-2'] }}
            onPress={() => openEdition(e)}
            className="min-h-14 flex-row items-center gap-3 px-6 py-2"
          >
            <View className="flex-1">
              <Text variant="body-strong">{editionLabel(e, book.editions)}</Text>
              <Text variant="caption" muted>
                {formatDetail(e)}
              </Text>
            </View>
            {np.book?.editionId === e.id && !st.idle ? (
              <Icon name="bars" size={20} color={colors.primary} />
            ) : (
              <Icon name="more" size={20} color={colors['text-muted']} />
            )}
          </Pressable>
        ))}
      </Sheet>

      <Sheet
        visible={sheet === 'edition' && !!acting}
        onClose={() => setSheet(null)}
        title={acting ? editionLabel(acting, book.editions) : ''}
        note={acting ? formatDetail(acting) : undefined}
      >
        {acting ? (
          <>
            <View className="mx-6 border-t border-border" />
            {acting.kind === 'audiobook' ? (
              <SheetAction
                icon="headphones"
                label="Listen to this one"
                onPress={() => void listenTo(acting)}
              />
            ) : acting.format === 'epub' ? (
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
                label="Let Carrel choose"
                caption={
                  acting.kind === 'audiobook'
                    ? 'Listen plays whichever audiobook Carrel picks.'
                    : 'Read opens whichever ebook Carrel picks.'
                }
                onPress={() => setPreferred(acting, false)}
              />
            ) : openable(acting) &&
              (acting.kind === 'audiobook' ? audiobooks : epubs).length > 1 ? (
              <SheetAction
                icon="check"
                label="Open this one by default"
                caption={
                  acting.kind === 'audiobook'
                    ? 'Listen plays this audiobook.'
                    : 'Read opens this ebook.'
                }
                onPress={() => setPreferred(acting, true)}
              />
            ) : null}
            {acting.replacedFiles?.length ? (
              <SheetAction
                icon="trash"
                label={`Remove older audio (${plural(acting.replacedFiles.length, 'file')})`}
                caption="Audio that newer chapter audio replaced. It isn’t played."
                onPress={() => removeOlderAudio(acting)}
              />
            ) : null}
            {book.editions.length > 1 ? (
              <>
                <View className="mx-6 border-t border-border" />
                <SheetAction
                  icon="trash"
                  label="Remove…"
                  danger
                  onPress={() => removeEdition(acting)}
                />
              </>
            ) : null}
          </>
        ) : null}
      </Sheet>

      <ChoiceSheet
        visible={sheet === 'chooseAudio'}
        onClose={() => setSheet(null)}
        title="Which audiobook plays"
        note="Listen plays the one you choose."
        options={audiobooks.map((e) => ({
          value: e.id,
          label: editionLabel(e, book.editions),
          detail: [provenanceLine(e.provenance), sizeLine(e)].filter(Boolean).join(' · '),
        }))}
        value={audioEd?.id ?? ''}
        onChange={(v) => {
          const e = audiobooks.find((x) => x.id === v);
          if (e) choose(e);
        }}
      />
      <ChoiceSheet
        visible={sheet === 'chooseEbook'}
        onClose={() => setSheet(null)}
        title="Which ebook opens"
        note="Read opens the one you choose."
        options={epubs.map((e) => ({
          value: e.id,
          label: editionLabel(e, book.editions),
          detail: [provenanceLine(e.provenance), sizeLine(e)].filter(Boolean).join(' · '),
        }))}
        value={ebook?.id ?? ''}
        onChange={(v) => {
          const e = epubs.find((x) => x.id === v);
          if (e) choose(e);
        }}
      />

      <MakeAudiobookSheet
        book={book}
        visible={sheet === 'narrate'}
        onClose={() => setSheet(null)}
        onStarted={(_job, ceilingUsd) => {
          setSheet(null);
          snack.show(
            `Making the audiobook, up to ${usdLimit(ceilingUsd)}. Carrel will tell you when it’s ready.`,
          );
          void refreshJob();
        }}
      />
      <StopJobSheet
        job={job}
        hasOtherAudiobook={otherAudiobook}
        visible={sheet === 'stopJob'}
        busy={jobBusy}
        error={jobErr}
        onKeepGoing={() => setSheet(null)}
        onStop={stopJob}
      />
      <CeilingSheet
        job={job}
        visible={sheet === 'ceiling'}
        busy={jobBusy}
        error={jobErr}
        onCancel={() => setSheet(null)}
        onApprove={approveCeiling}
      />

      {sheet === 'edit' ? (
        <EditDetailsSheet book={book} visible onClose={() => setSheet(null)} />
      ) : null}
    </View>
  );
}
