import { earlierPlaces, editionName, readEdition, type Bookmark } from '@carrel/client';
import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { Pressable, ScrollView, View, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { player, usePlayButton, usePlayerState } from '@/audio';
import { WAITING_FOR_CONNECTION } from '@/audio/expoAudio';
import {
  chapterAt,
  msOf,
  placeAt,
  setRate,
  setSleep,
  stopPlayback,
  useNowPlaying,
  type SleepTimer,
} from '@/audio/nowPlaying';
import { useBook, useCoverSource } from '@/api/queries';
import { BookmarkSheet, ContentsTabs, useAddBookmark, useBookmarks } from '@/components/Bookmarks';
import { Button, IconButton } from '@/components/Button';
import { Cover } from '@/components/Cover';
import { Icon, type IconName } from '@/components/Icon';
import { PlayIcon } from '@/components/PlayIcon';
import { SeekSlider } from '@/components/SeekSlider';
import { ChoiceSheet, Sheet } from '@/components/Sheet';
import { Text } from '@/components/Text';
import { TranscriptSheet } from '@/components/TranscriptSheet';
import { clock, timeLeft } from '@/lib/format';
import { openReader } from '@/lib/navigation';
import { isSynced } from '@/lib/read-along';
import { useTheme } from '@/theme/ThemeProvider';
import { useSnackbarInset } from '@/ui/Snackbar';

const SPEEDS = [0.8, 1, 1.2, 1.5, 2];
const SLEEP_OPTIONS = ['off', '15', '30', '45', '60', 'chapter'] as const;
type SleepChoice = (typeof SLEEP_OPTIONS)[number];

/** What a snackbar needs with large text. */
const SNACK = 112;

let dismissedJump: string | null = null;

function Tool({
  icon,
  top,
  label,
  onPress,
  a11y,
}: {
  icon?: IconName;
  top?: string;
  label: string;
  onPress: () => void;
  /** For screen readers, when the label isn't enough */
  a11y?: string;
}) {
  const { colors } = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={a11y ?? label}
      onPress={onPress}
      className="min-h-16 flex-1 items-center justify-center gap-1"
    >
      <View className="h-6 items-center justify-center">
        {icon ? (
          <Icon name={icon} size={22} color={colors.text} />
        ) : (
          <Text variant="body-strong" style={{ lineHeight: 22 }}>
            {top}
          </Text>
        )}
      </View>
      <Text variant="label" muted style={{ fontWeight: '400' }}>
        {label}
      </Text>
    </Pressable>
  );
}

export default function PlayerScreen() {
  /** Opened from the bar in the reader: reading is a step back, not another reader on top. */
  const fromReader = useLocalSearchParams<{ from?: string }>().from === 'reader';
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const { colors } = useTheme();
  const cover = useCoverSource();
  const { book, sleep, jumps, skipBack, skipForward } = useNowPlaying();
  const st = usePlayerState();
  const button = usePlayButton();
  const detail = useBook(book?.bookId);
  const [sheet, setSheet] = useState<
    null | 'chapters' | 'bookmark' | 'speed' | 'sleep' | 'menu' | 'transcript'
  >(null);
  const [scrub, setScrub] = useState<number | null>(null);
  const [, force] = useState(0);
  const bookmarks = useBookmarks(book?.editionId ?? '');
  /** The bookmark that is named or deleted. */
  const [editing, setEditing] = useState<string | null>(null);
  const editBookmark = (id: string) => {
    setEditing(id);
    setSheet('bookmark');
  };
  // "Bookmark added." never covers the play button: without room below it, it goes over the cover.
  const [room, setRoom] = useState(0);
  const [playBottom, setPlayBottom] = useState(0);
  useSnackbarInset(playBottom > room - SNACK ? Math.max(0, room - SNACK) : 0);
  const addBookmark = useAddBookmark(book?.editionId ?? '', editBookmark);

  if (!book) {
    return (
      <View className="flex-1 bg-bg" style={{ paddingTop: insets.top }}>
        <View className="h-16 flex-row items-center px-1">
          <IconButton icon="chevronDown" label="Close player" onPress={() => router.back()} />
        </View>
        <View className="gap-2 px-6 pt-10">
          <Text variant="heading">Nothing playing</Text>
        </View>
      </View>
    );
  }

  const chapters = book.chapters;
  const { chapter, index } = chapterAt(chapters, st.positionMs);
  const chStart = chapter?.startMs ?? 0;
  const chEnd = chapter?.endMs ?? (st.durationMs || book.durationMs);
  const chLen = Math.max(1, chEnd - chStart);
  const into = scrub !== null ? scrub * chLen : Math.max(0, st.positionMs - chStart);
  // The width of a 2:3 cover; a square one may be wider for the same presence.
  const portrait = Math.min(256, height * 0.3);
  const coverWidth =
    book.coverAspect && book.coverAspect > 0.85 ? Math.min(width - 48, portrait * 1.3) : portrait;
  const total = st.durationMs || book.durationMs;
  // Only for the edition loaded here: after switching editions the hint may still be about another one.
  const jump =
    detail.data?.jump?.from === 'ebook' && detail.data.jump.locator.editionId === book.editionId
      ? detail.data.jump
      : null;
  const jumpKey = jump ? `${book.bookId}:${jump.label}` : null;
  const edition = detail.data?.editions.find((e) => e.id === book.editionId);
  const hasEpub = !!detail.data?.editions.some((e) => e.kind === 'ebook' && e.format === 'epub');
  // The pair synced with the audiobook playing here, else the book's read-along.
  const pair =
    detail.data?.readAlongs?.find((r) => r.audioEditionId === book.editionId) ??
    detail.data?.readAlong;
  const canReadAlong = hasEpub && (!!pair || !!edition?.narration);
  const audiobooks = detail.data?.editions.filter((e) => e.kind === 'audiobook') ?? [];
  const readAlong = () => {
    if (fromReader) return router.back();
    if (!detail.data) return;
    // A synced recording: keep the audio where it is and let the text catch up. Otherwise switch to the
    // book's read-along one, starting from the reading place.
    openReader(detail.data, {
      readAlong: isSynced(detail.data, book.editionId) ? 'audio' : 'reading',
      // The synced ebook, which may not be the one Read opens.
      ...(pair ? { editionId: pair.ebookEditionId } : {}),
    });
  };
  const subtitle = [
    chapters.length > 1 ? `Chapter ${index + 1} of ${chapters.length}` : book.author,
    // Which audiobook, when the book has more than one.
    edition && audiobooks.length > 1
      ? editionName(edition)
      : edition?.narration
        ? edition.title
        : null,
  ]
    .filter(Boolean)
    .join(' · ');

  const whereAt = (ms: number) => {
    const { chapter: c } = chapterAt(chapters, ms);
    return [...(c?.title ? [c.title] : []), clock(ms - (c?.startMs ?? 0))];
  };
  /** By the chapters as they are now: a bookmark moves when a chapter's audio is replaced. */
  const where = (b: Bookmark) => whereAt(msOf(b.locator));
  const bookmarkHere = () => {
    const ms = Math.round(player.getState().positionMs);
    addBookmark({
      locator: placeAt(book.editionId, ms),
      fraction: Math.min(1, ms / (total || 1)),
      chapterLabel: chapterAt(chapters, ms).chapter?.title ?? '',
    });
  };

  const prevChapter = () => {
    if (!chapter) return void player.seekTo(0);
    if (st.positionMs - chStart > 3000 || index === 0) void player.seekTo(chStart);
    else void player.seekTo(chapters[index - 1]!.startMs);
  };
  const nextChapter = () => {
    if (index < chapters.length - 1) void player.seekTo(chapters[index + 1]!.startMs);
  };
  const sleepLabel =
    sleep.mode === 'minutes'
      ? `${Math.max(1, Math.ceil((sleep.endsAt - Date.now()) / 60000))} min`
      : sleep.mode === 'chapter'
        ? 'End of chapter'
        : 'Sleep';
  const sleepValue: SleepChoice =
    sleep.mode === 'off'
      ? 'off'
      : sleep.mode === 'chapter'
        ? 'chapter'
        : (String(sleep.minutes) as SleepChoice);

  return (
    <View className="flex-1 bg-bg" style={{ paddingTop: insets.top, paddingBottom: insets.bottom }}>
      <View className="h-16 flex-row items-center px-1">
        <IconButton icon="chevronDown" label="Close player" onPress={() => router.back()} />
        <Text variant="caption" muted numberOfLines={1} className="flex-1 text-center">
          {book.title}
        </Text>
        <IconButton icon="bookmark" label="Add bookmark" onPress={bookmarkHere} />
        <IconButton icon="more" label="More options" onPress={() => setSheet('menu')} />
      </View>

      <ScrollView
        onLayout={(e) => setRoom(e.nativeEvent.layout.height)}
        contentContainerClassName="px-6 pb-20"
        contentContainerStyle={{ flexGrow: 1, justifyContent: 'center' }}
      >
        <View className="items-center pb-6 pt-2">
          <Cover
            title={book.title}
            author={book.author}
            color={book.coverColor}
            ink={book.coverInk}
            source={cover(book.coverUrl)}
            aspect={book.coverAspect}
            width={coverWidth}
            fit="hug"
            variant="full"
          />
        </View>
        <Text variant="title" numberOfLines={2}>
          {chapter?.title ?? book.title}
        </Text>
        <Text muted>{subtitle}</Text>

        {jump && !fromReader && jumpKey !== dismissedJump ? (
          <View className="mt-3 flex-row items-center rounded-md bg-tonal">
            <Text variant="caption" className="flex-1 py-2 pl-4">
              You’re further in the ebook
            </Text>
            <Button
              variant="text"
              size="sm"
              label="Go there"
              className="self-center"
              onPress={() => void player.seekTo(jump.locator.audioMs ?? 0)}
            />
            <IconButton
              icon="close"
              size={20}
              label="Dismiss"
              onPress={() => {
                dismissedJump = jumpKey;
                force((n) => n + 1);
              }}
            />
          </View>
        ) : null}

        <View className="pt-4">
          <SeekSlider
            label="Position in chapter"
            value={into / chLen}
            onScrub={setScrub}
            onSeek={(v) => void player.seekTo(chStart + v * chLen)}
          />
          <View className="flex-row justify-between">
            <Text variant="time-lg" muted>
              {clock(into)}
            </Text>
            {st.reconnecting || button.loading ? (
              <Text variant="caption" muted accessibilityLiveRegion="polite">
                {st.reconnecting ? WAITING_FOR_CONNECTION : 'Loading…'}
              </Text>
            ) : null}
            <Text variant="time-lg" muted>
              {`-${clock(chLen - into)}`}
            </Text>
          </View>
        </View>

        {st.error ? (
          <Text
            variant="caption"
            tone="danger"
            className="pt-3 text-center"
            accessibilityRole="alert"
          >
            {st.error}
          </Text>
        ) : null}

        <View
          className="flex-row items-center justify-between pt-4"
          onLayout={({ nativeEvent: { layout } }) => setPlayBottom(layout.y + layout.height)}
        >
          <IconButton icon="skipPrev" label="Previous chapter" onPress={prevChapter} />
          <IconButton
            icon="replay30"
            size={28}
            seconds={skipBack}
            label={`Back ${skipBack} seconds`}
            onPress={() => void player.skipBack()}
          />
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={button.on ? 'Pause' : 'Play'}
            accessibilityState={{ busy: button.loading }}
            onPress={() => player.toggle()}
            className="h-[76px] w-[76px] items-center justify-center overflow-hidden rounded-full bg-primary-fill"
          >
            <PlayIcon size={32} color={colors['on-primary-fill']} />
          </Pressable>
          <IconButton
            icon="forward30"
            size={28}
            seconds={skipForward}
            label={`Forward ${skipForward} seconds`}
            onPress={() => void player.skipForward()}
          />
          <IconButton icon="skipNext" label="Next chapter" onPress={nextChapter} />
        </View>

        <View className="flex-row pt-4">
          <Tool
            top={`${st.rate}×`}
            label="Speed"
            a11y={`Speed, ${st.rate} times`}
            onPress={() => setSheet('speed')}
          />
          <Tool
            icon="moon"
            label={sleepLabel}
            a11y={`Sleep timer, ${sleepLabel}`}
            onPress={() => setSheet('sleep')}
          />
          <Tool icon="list" label="Chapters" onPress={() => setSheet('chapters')} />
          {canReadAlong ? (
            <Tool
              icon="openBook"
              label="Read along"

              onPress={readAlong}
            />
          ) : null}
          {edition?.hasTranscript ? (
            <Tool icon="quote" label="Transcript" onPress={() => setSheet('transcript')} />
          ) : null}
        </View>
      </ScrollView>

      <Sheet visible={sheet === 'chapters'} onClose={() => setSheet(null)} title={book.title}>
        <ContentsTabs
          label="Chapters"
          history={earlierPlaces(jumps).map((ms) => ({ ms, parts: whereAt(ms) }))}
          onReturn={(ms) => {
            setSheet(null);
            void player.seekTo(ms).then(() => player.play());
          }}
          bookmarks={bookmarks}
          where={where}
          onPick={(b) => {
            setSheet(null);
            void player.seekTo(msOf(b.locator)).then(() => player.play());
          }}
          onEdit={(b) => editBookmark(b.id)}
        >
          <ScrollView style={{ maxHeight: height * 0.6 }}>
            {chapters.map((c, i) => {
              const on = i === index;
              return (
                <Pressable
                  key={c.index}
                  accessibilityRole="button"
                  accessibilityState={{ selected: on }}
                  onPress={() => {
                    setSheet(null);
                    void player.seekTo(c.startMs).then(() => player.play());
                  }}
                  className="min-h-14 flex-row items-center gap-4 px-6 py-2"
                >
                  <Text variant="caption" muted className="w-6">
                    {String(i + 1)}
                  </Text>
                  <View className="flex-1">
                    <Text variant="body" tone={on ? 'primary' : 'default'} numberOfLines={2}>
                      {c.title}
                    </Text>
                    {on ? (
                      <View className="flex-row items-center gap-1">
                        <Icon name="bars" size={14} color={colors.primary} />
                        <Text variant="caption" tone="primary">
                          {`${st.playing ? 'Playing' : 'Paused'} · ${timeLeft((c.endMs - st.positionMs) / (st.rate || 1))}`}
                        </Text>
                      </View>
                    ) : null}
                  </View>
                  <Text variant="time" muted>
                    {clock(c.endMs - c.startMs)}
                  </Text>
                </Pressable>
              );
            })}
          </ScrollView>
        </ContentsTabs>
      </Sheet>

      <BookmarkSheet
        visible={sheet === 'bookmark'}
        bookmark={bookmarks.find((b) => b.id === editing)}
        where={where}
        onClose={() => setSheet(null)}
      />

      {edition?.hasTranscript ? (
        <TranscriptSheet
          editionId={edition.id}
          visible={sheet === 'transcript'}
          onClose={() => setSheet(null)}
        />
      ) : null}

      <ChoiceSheet
        visible={sheet === 'speed'}
        onClose={() => setSheet(null)}
        title="Playback speed"
        options={SPEEDS.map((s) => ({ value: String(s), label: `${s}×` }))}
        value={String(st.rate)}
        onChange={(v) => setRate(Number(v))}
      />

      <ChoiceSheet<SleepChoice>
        visible={sheet === 'sleep'}
        onClose={() => setSheet(null)}
        title="Sleep timer"
        options={SLEEP_OPTIONS.map((o) => ({
          value: o,
          label: o === 'off' ? 'Off' : o === 'chapter' ? 'End of chapter' : `${o} min`,
        }))}
        value={sleepValue}
        onChange={(v) => {
          const t: SleepTimer =
            v === 'off'
              ? { mode: 'off' }
              : v === 'chapter'
                ? { mode: 'chapter' }
                : { mode: 'minutes', minutes: Number(v), endsAt: Date.now() + Number(v) * 60_000 };
          setSleep(t);
        }}
      />

      <Sheet
        visible={sheet === 'menu'}
        onClose={() => setSheet(null)}
        title={book.title}
        note={book.author}
      >
        <Pressable
          accessibilityRole="button"
          onPress={() => {
            setSheet(null);
            router.push({ pathname: '/book/[id]', params: { id: book.bookId } });
          }}
          className="min-h-14 flex-row items-center gap-4 px-6"
        >
          <Icon name="book" size={22} color={colors.text} />
          <Text variant="body-strong">Go to book</Text>
        </Pressable>
        {detail.data && readEdition(detail.data) ? (
          <Pressable
            accessibilityRole="button"
            onPress={() => {
              setSheet(null);
              if (fromReader) router.back();
              else openReader(detail.data!);
            }}
            className="min-h-14 flex-row items-center gap-4 px-6"
          >
            <Icon name="openBook" size={22} color={colors.text} />
            <Text variant="body-strong">Read the ebook</Text>
          </Pressable>
        ) : null}
        <Pressable
          accessibilityRole="button"
          onPress={() => {
            setSheet(null);
            void stopPlayback();
            router.back();
          }}
          className="min-h-14 flex-row items-center gap-4 px-6"
        >
          <Icon name="close" size={22} color={colors.text} />
          <Text variant="body-strong">Stop and close</Text>
        </Pressable>
      </Sheet>
    </View>
  );
}
