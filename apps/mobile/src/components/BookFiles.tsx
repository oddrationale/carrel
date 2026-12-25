import {
  ApiError,
  canChangeEdition,
  CHOOSE_FILE,
  EDITION_SHARING,
  editionSeenBy,
  editionSharing,
  effectWords,
  fileDetails,
  fileGroups,
  fileLabel,
  fileLine,
  fileMoves,
  isLastShared,
  LAST_SHARED_LEAVES,
  olderAudio,
  openable,
  separateWords,
  type BookDetail,
  type Edition,
  type EditionSharing,
  type FileMove,
  type PreviewResponse,
} from '@carrel/client';
import { router } from 'expo-router';
import { Alert, Pressable, View } from 'react-native';

import { useAway } from '@/api/library';
import { useInvalidateLibrary } from '@/api/queries';
import { usePlayerState } from '@/audio';
import { playBook, stopPlayback, useNowPlaying } from '@/audio/nowPlaying';
import { useHowSure } from '@/offline/hooks';
import { useSession } from '@/session/SessionProvider';
import { useTheme } from '@/theme/ThemeProvider';
import { useSnackbar } from '@/ui/Snackbar';

import { IconButton } from './Button';
import { NEEDS_CONNECTION } from './LibraryNote';
import { Sheet } from './Sheet';
import { SheetAction } from './SheetAction';
import { Text } from './Text';
import { WhoSees } from './WhoSees';

/** All of a book's files, one file's actions, or where to move it. */
export type FilesAt = { id?: string; moving?: boolean };

const message = (e: unknown) =>
  e instanceof Error ? e.message : 'Something went wrong. Try again.';

/** A yes or no about one of the files. */
const askAbout = (title: string, text: string, yes: string, danger: boolean, onPress: () => void) =>
  Alert.alert(title, text, [
    { text: 'Cancel', style: 'cancel' },
    { text: yes, ...(danger ? { style: 'destructive' as const } : {}), onPress },
  ]);

/**
 * All of a book's files: which one Read and Listen open, and behind each file's ⋯ all that can be done with it.
 * Whatever is done closes the sheet.
 */
export function BookFiles({
  book,
  at,
  onAt,
  opens,
  onOpen,
  onSharing,
  onLastShared,
}: {
  book: BookDetail;
  /** `null` while it is closed */
  at: FilesAt | null;
  onAt: (at: FilesAt | null) => void;
  /** What Read and Listen open now */
  opens: (string | undefined)[];
  onOpen: (e: Edition) => void;
  onSharing: (e: Edition, what: EditionSharing) => void;
  /** It is the only file others can open in the book, and `note` says what can be done instead. */
  onLastShared: (note: string) => void;
}) {
  const { client, phone } = useSession();
  const { colors } = useTheme();
  const snack = useSnackbar();
  const invalidate = useInvalidateLibrary();
  const np = useNowPlaying();
  const st = usePlayerState();
  const away = useAway();
  const sure = useHowSure()(book.id, [book]);
  const close = () => onAt(null);
  const nameOf = (e: Edition) => fileLabel(e, book.editions);
  const playing = (e: Edition) => np.book?.editionId === e.id && !st.idle;
  /** What came with a shared book, or was shared on one */
  const seenByOthers = (e: Edition) =>
    e.yours ? !!e.shared : !!book.shared && !(e.hidden && !e.addedBy);

  const run = async (fn: () => Promise<unknown>, done: string) => {
    close();
    try {
      await fn();
      await invalidate();
      snack.show(done);
    } catch (e) {
      snack.show(message(e));
    }
  };

  /** Makes this the file that opens, and switches the player if this book is in it. */
  const choose = (e: Edition) => {
    if (opens.includes(e.id)) return close();
    void run(
      async () => {
        await client.updateEdition(e.id, { preferred: true });
        if (e.kind === 'audiobook' && np.book?.bookId === book.id && !st.idle)
          await playBook({ client, phone }, book, {
            editionId: e.id,
            autoplay: st.playing || st.waiting,
          });
      },
      `${e.kind === 'ebook' ? 'Read' : 'Listen'} now opens ${nameOf(e)}.`,
    );
  };

  /** Deletes a file, or only the older audio of one. */
  const remove = async (e: Edition, older?: ReturnType<typeof olderAudio>) => {
    close();
    // What goes with it, the notes made for it included, and who loses them, is the server's to say.
    let asked: PreviewResponse | undefined;
    try {
      asked = await client.previewChange({
        operation: older ? 'deleteReplacedAudio' : 'deleteEdition',
        input: { id: e.id },
      });
    } catch (err) {
      // (A server from before it could say: asked in the app's own words.)
      if (!(err instanceof ApiError && err.code === 'server_too_old'))
        return snack.show(message(err));
    }
    askAbout(
      older?.title ?? `Delete this ${e.kind}?`,
      asked
        ? effectWords(asked.effects).paragraphs.join('\n\n')
        : (older?.text ??
            `“${nameOf(e)}”, your place in it and its read-along are deleted.${
              seenByOthers(e) ? ' Everyone else loses it too.' : ''
            } This can’t be undone.`),
      'Delete',
      true,
      () =>
        void run(
          async () => {
            await (older ? client.removeReplacedAudio : client.removeEdition)(
              e.id,
              asked?.mark,
            ).catch((err: unknown) => {
              if (err instanceof ApiError && err.code === 'changed')
                throw new Error(
                  'This changed while it was open. Nothing was deleted. Check it again.',
                );
              throw err;
            });
            if (!older && playing(e)) await stopPlayback();
          },
          older?.done ?? `Deleted ${nameOf(e)}.`,
        ),
    );
  };

  const move = (e: Edition, { to, label }: FileMove) => {
    if (to !== 'new')
      return void run(
        () =>
          client.updateEdition(e.id, {
            extent: to === 'book' ? 'full' : 'companion',
            ...(e.preferred ? { preferred: false } : {}),
          }),
        `Moved ${nameOf(e)} to ${label}.`,
      );
    close();
    const words = separateWords(book, e);
    askAbout(words.title, words.text.join('\n\n'), words.button, false, async () => {
      try {
        if (playing(e)) await stopPlayback();
        const { id, title } = await phone.howSure.change([book.id], () =>
          client.separateEdition(e.id),
        );
        await invalidate();
        snack.show(
          `Moved to the new book “${title}”.${seenByOthers(e) ? ' Only you can see it.' : ''}`,
          {
            action: 'Open',
            onAction: () => router.push({ pathname: '/book/[id]', params: { id } }),
          },
        );
      } catch (err) {
        if (isLastShared(err)) onLastShared(LAST_SHARED_LEAVES);
        else snack.show(message(err));
      }
    });
  };

  const e = at?.id ? book.editions.find((x) => x.id === at.id) : undefined;
  if (e) {
    const moves = fileMoves(book, e);
    if (at?.moving)
      return (
        <Sheet visible onClose={close} title={`Move “${nameOf(e)}”`} scroll>
          {moves.map((m) => (
            <SheetAction
              key={m.to}
              icon={({ study: 'study', book: 'openBook', new: 'plus' } as const)[m.to]}
              label={m.label}
              caption={m.hint}
              disabled={away || (m.to === 'new' && sure !== 'now')}
              onPress={() => move(e, m)}
            />
          ))}
        </Sheet>
      );
    const sharing = editionSharing(book, e);
    const older = olderAudio(e);
    return (
      <Sheet
        visible
        onClose={close}
        title={nameOf(e)}
        note={away ? NEEDS_CONNECTION : fileDetails(book, e, sure === 'now')}
        scroll
      >
        <View className="px-6 pb-3">
          <WhoSees book={book} seen={editionSeenBy(book, e)} />
        </View>
        {openable(e) && !opens.includes(e.id) ? (
          <SheetAction
            icon={e.kind === 'ebook' ? 'openBook' : 'headphones'}
            label={e.kind === 'ebook' ? 'Read' : 'Listen'}
            onPress={() => {
              close();
              onOpen(e);
            }}
          />
        ) : null}
        {sharing ? (
          <SheetAction
            icon={sharing === 'hide' ? 'eyeOff' : sharing === 'show' ? 'eye' : 'people'}
            label={EDITION_SHARING[sharing].label}
            onPress={() => {
              close();
              onSharing(e, sharing);
            }}
            disabled={away || sure !== 'now'}
          />
        ) : null}
        {moves.length ? (
          <SheetAction
            icon="folder"
            label="Move…"
            disabled={away}
            onPress={() => onAt({ id: e.id, moving: true })}
          />
        ) : null}
        {e.preferred ? (
          <SheetAction
            icon="sync"
            label="Remove default"
            disabled={away}
            onPress={() =>
              void run(() => client.updateEdition(e.id, { preferred: false }), 'Default removed.')
            }
          />
        ) : null}
        {canChangeEdition(book, e) && older ? (
          <SheetAction
            icon="trash"
            label={older.label}
            disabled={away}
            onPress={() => void remove(e, older)}
          />
        ) : null}
        {/* (Whoever may move a file may delete it.) */}
        {moves.length ? (
          <SheetAction
            icon="trash"
            label="Delete…"
            danger
            disabled={away}
            onPress={() => void remove(e)}
          />
        ) : null}
      </Sheet>
    );
  }

  const groups = fileGroups(book.editions);
  return (
    <Sheet
      visible={!!at}
      onClose={close}
      title="Files"
      note={groups.some((g) => g.choice) ? CHOOSE_FILE : undefined}
      scroll
    >
      {groups.map((g) => (
        <View key={g.title} accessibilityRole={g.choice ? 'radiogroup' : undefined}>
          <Text variant="group-label" muted className="px-6 pb-1 pt-3" accessibilityRole="header">
            {g.title}
          </Text>
          {g.files.map((f) => {
            const radio = g.choice && openable(f);
            const on = opens.includes(f.id);
            const Row = radio ? Pressable : View;
            return (
              <View key={f.id} className="flex-row items-center pr-3">
                <Row
                  className="min-h-14 min-w-0 flex-1 flex-row items-center gap-4 py-2 pl-6"
                  {...(radio
                    ? {
                        accessibilityRole: 'radio',
                        accessibilityState: { checked: on },
                        onPress: () => choose(f),
                        android_ripple: { color: colors['surface-2'] },
                      }
                    : {})}
                >
                  {radio ? (
                    <View
                      className="h-5 w-5 items-center justify-center rounded-full"
                      style={{ borderWidth: 2, borderColor: on ? colors.primary : colors.outline }}
                    >
                      {on ? <View className="h-2.5 w-2.5 rounded-full bg-primary" /> : null}
                    </View>
                  ) : null}
                  <View className="min-w-0 flex-1">
                    <Text variant="body-strong">{nameOf(f)}</Text>
                    <Text variant="caption" muted>
                      {fileLine(book, f, sure === 'now')}
                    </Text>
                    <WhoSees book={book} seen={editionSeenBy(book, f)} />
                  </View>
                </Row>
                <IconButton
                  icon="more"
                  size={20}
                  label={`More for ${nameOf(f)}`}
                  onPress={() => onAt({ id: f.id })}
                />
              </View>
            );
          })}
        </View>
      ))}
    </Sheet>
  );
}
