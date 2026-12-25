import {
  ApiError,
  askWhatOthersWillSee,
  BOOKS_NOT_KNOWN,
  CHANGED_SINCE,
  changedSince,
  forShelf,
  newlyShared,
  notAdded,
  shareBooks,
  sharingWords,
  type BooksShared,
  type BookSummary,
  type SharingBook,
} from '@carrel/client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, View } from 'react-native';

import { useInvalidateLibrary } from '@/api/queries';
import { plural } from '@/lib/format';
import { useSession } from '@/session/SessionProvider';
import { useSnackbar } from '@/ui/Snackbar';

import { Button } from './Button';
import { ProgressBar } from './ProgressBar';
import { EveryoneWillSee } from './SharingPreview';
import { Sheet } from './Sheet';
import { Text } from './Text';

export interface AskSharing {
  books: Pick<BookSummary, 'id' | 'title'>[];
  share: boolean;
  note?: string;
  /** They are shared to go on this shelf. `ready`: how many others go with them, which are shared already. */
  shelf?: { name: string; ready: number; add: (ids: string[], shared: number) => void };
}

/** Without an answer from the server, what the phone says about it (“fetch failed: …”) helps nobody. */
export const message = (e: unknown) =>
  e instanceof ApiError
    ? e.message
    : 'Can’t reach the server. Check your connection and try again.';

/**
 * Says what sharing one's books means, or stopping, before it happens; before sharing, it lists what everyone will see.
 * Then it does that, however many they are, and says how it went. Closed while `ask` is null.
 */
export function SharingSheet({
  ask,
  onClose,
  onDone,
  onChanged,
}: {
  ask: AskSharing | null;
  onClose: () => void;
  /** All of them are done. */
  onDone?: () => void;
  onChanged?: (ids: string[]) => void;
}) {
  const { client, phone } = useSession();
  const invalidate = useInvalidateLibrary();
  const snack = useSnackbar();
  // The library behind this is read again while it goes on, and this keeps what was asked.
  const [kept, setKept] = useState<AskSharing | null>(null);
  const [running, setRunning] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [done, setDone] = useState<string[]>([]);
  /** How many of them weren't shared before */
  const [fresh, setFresh] = useState(0);
  const [now, setNow] = useState(0);
  const [result, setResult] = useState<BooksShared | null>(null);
  /** What others would see of each book. `null`: the server is from before it could say. Not there while it's asked. */
  const [shown, setShown] = useState<Map<string, SharingBook> | null | undefined>();
  const [lookError, setLookError] = useState<unknown>();
  const [problem, setProblem] = useState<string>();
  const stop = useRef(false);
  /** Counts what was asked: an answer to an earlier question is for nobody. */
  const turn = useRef(0);
  useEffect(() => () => void (stop.current = true), []);
  if (ask && ask !== kept) {
    setKept(ask);
    setDone([]);
    setFresh(0);
    setResult(null);
    setShown(undefined);
    setLookError(undefined);
    setProblem(undefined);
  }
  const look = useCallback(
    (ids: string[]) => {
      const mine = ++turn.current;
      setShown(undefined);
      setLookError(undefined);
      askWhatOthersWillSee(client, ids).then(
        (found) => mine === turn.current && setShown(found),
        (e: unknown) => mine === turn.current && setLookError(e ?? true),
      );
    },
    [client],
  );
  useEffect(() => {
    if (ask?.share) look(ask.books.map((b) => b.id));
  }, [ask, look]);
  if (!kept) return null;
  const { books, share, shelf } = kept;
  const todo = books.filter((b) => !done.includes(b.id));
  const seen = shown ? todo.flatMap((b) => shown.get(b.id) ?? []) : undefined;
  const { toShare, already } = forShelf(
    todo.map((b) => b.id),
    shown,
  );
  /** Those that will be sent: all of them, but for what the server says can't be shared. */
  const sent = shelf
    ? todo.filter((b) => toShare.includes(b.id))
    : share && seen
      ? todo.filter((b) => shown?.has(b.id) && !shown.get(b.id)!.cannot)
      : todo;
  const nothing = share && shown !== undefined && !sent.length;
  /** On a shelf: how many can go on it as it is now */
  const ready = (shelf?.ready ?? 0) + done.length + already.length;
  /** By the title it has now, which may not be the one it had when this was opened. */
  const titled = (some: AskSharing['books']) =>
    some.map((b) => ({ ...b, title: shown?.get(b.id)?.title ?? b.title }));
  const total =
    running || result ? done.length + (result?.left.length ?? sent.length) : books.length;
  const words = sharingWords(titled(sent.length ? sent : books), share, shelf?.name);

  const run = async (ids: string[]) => {
    stop.current = false;
    setStopping(false);
    setRunning(true);
    setProblem(undefined);
    setNow(done.length);
    const r = await shareBooks(client, ids, share, {
      shown,
      change: phone.howSure.change,
      onLate: () => void invalidate(),
      onProgress: (n) => setNow(done.length + n),
      stopped: () => stop.current,
    });
    const every = [...done, ...r.done];
    const shared = fresh + newlyShared(r);
    // It's something else by now: the list is read again and shown, before anything more.
    const changed = changedSince(r.error);
    setRunning(false);
    setDone(every);
    setFresh(shared);
    setResult(changed ? null : r);
    if (r.done.length) onChanged?.(r.done);
    void invalidate();
    if (changed) {
      setProblem(CHANGED_SINCE);
      return look(books.filter((b) => !every.includes(b.id)).map((b) => b.id));
    }
    if (r.left.length) return;
    const did = titled(books.filter((b) => every.includes(b.id)));
    onClose();
    if (shelf && shelf.ready + every.length + already.length)
      return shelf.add([...every, ...already], shared);
    snack.show(
      did.length
        ? sharingWords(did, share).done
        : total === 1
          ? 'This book is no longer in your library.'
          : 'These books are no longer in your library.',
    );
    onDone?.();
  };

  const cancel = () => {
    if (running) return;
    turn.current += 1;
    onClose();
    if (shelf && fresh) snack.show(notAdded(fresh, shelf.name));
  };

  const many = total > 1;
  const left = many && !running ? (result?.left ?? []) : [];
  const leftBooks = books.filter((b) => left.includes(b.id));
  const error =
    !running && result?.error !== undefined ? (
      <Text tone="danger" accessibilityRole="alert">
        {result.unknown ? BOOKS_NOT_KNOWN : message(result.error)}
      </Text>
    ) : null;

  const said = (
    <>
      {problem ? (
        <Text tone="danger" accessibilityRole="alert">
          {problem}
        </Text>
      ) : null}
      {kept.note ? <Text>{kept.note}</Text> : null}
      {nothing ? null : words.text.map((t) => <Text key={t}>{t}</Text>)}
      {error}
    </>
  );

  return (
    <Sheet
      visible={!!ask}
      onClose={cancel}
      closeButton={false}
      scroll
      title={
        running && many
          ? `${words.doing}…`
          : left.length
            ? result?.unknown
              ? `Some books may not be ${share ? 'shared' : 'private'}`
              : `${done.length} of ${plural(total, 'book')} ${done.length === 1 ? 'is' : 'are'} ${share ? 'shared' : 'no longer shared'}`
            : nothing
              ? 'Nothing to share'
              : words.title
      }
      footer={
        <View className="flex-1 flex-row flex-wrap justify-end gap-3">
          {running && many ? (
            <Button
              label="Stop"
              disabled={stopping}
              onPress={() => {
                stop.current = true;
                setStopping(true);
              }}
            />
          ) : (
            <>
              <Button
                label={left.length || nothing ? 'Close' : 'Cancel'}
                disabled={running}
                onPress={cancel}
              />
              {shelf && ready > 0 && !left.length ? (
                <Button
                  label={`Add ${ready} shared`}
                  disabled={running}
                  onPress={() => {
                    turn.current += 1;
                    onClose();
                    shelf.add([...done, ...already], fresh);
                  }}
                />
              ) : null}
              {nothing ? null : lookError !== undefined ? (
                <Button
                  label="Try again"
                  variant="primary"
                  onPress={() => look(todo.map((b) => b.id))}
                />
              ) : (
                <Button
                  label={!left.length ? words.button : 'Try again'}
                  variant="primary"
                  loading={running}
                  disabled={share && shown === undefined}
                  onPress={() => void run(left.length ? left : sent.map((b) => b.id))}
                />
              )}
            </>
          )}
        </View>
      }
    >
      {running && many ? (
        <View className="gap-3 px-6">
          <Text accessibilityLiveRegion="polite">{`${now} of ${plural(total, 'book')}`}</Text>
          <ProgressBar value={now / total} />
        </View>
      ) : left.length ? (
        <View className="gap-3 px-6">
          {error}
          <Text>{result?.unknown ? 'Check these:' : 'Not changed:'}</Text>
          <View>
            {leftBooks.slice(0, 5).map((b) => (
              <Text key={b.id} muted numberOfLines={1}>
                {b.title}
              </Text>
            ))}
            {leftBooks.length > 5 ? <Text muted>{`and ${leftBooks.length - 5} more`}</Text> : null}
          </View>
        </View>
      ) : seen?.some((b) => !b.already) ? (
        (heading) => (
          <EveryoneWillSee
            books={seen}
            above={
              <>
                {heading}
                <View className="gap-3 px-6">{said}</View>
              </>
            }
          />
        )
      ) : (
        <View className="gap-3 px-6">
          {said}
          {seen ? (
            <Text>
              {seen.length
                ? 'Already shared.'
                : `${total === 1 ? 'This book is' : 'These books are'} no longer in your library.`}
            </Text>
          ) : shelf && shown === null ? (
            <Text>Update your Carrel server to share from here.</Text>
          ) : lookError !== undefined ? (
            <Text tone="danger" accessibilityRole="alert">
              {message(lookError)}
            </Text>
          ) : share && shown === undefined ? (
            <View className="flex-row items-center gap-3" accessibilityLiveRegion="polite">
              <ActivityIndicator />
              <Text muted>Loading…</Text>
            </View>
          ) : null}
        </View>
      )}
    </Sheet>
  );
}
