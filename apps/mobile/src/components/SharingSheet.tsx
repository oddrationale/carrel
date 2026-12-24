import {
  ApiError,
  booksAnswer,
  isGone,
  shareMany,
  sharingWords,
  type BookSummary,
  type ManyShared,
} from '@carrel/client';
import { useEffect, useRef, useState } from 'react';
import { View } from 'react-native';

import { useInvalidateLibrary } from '@/api/queries';
import { plural } from '@/lib/format';
import { useSession } from '@/session/SessionProvider';
import { useSnackbar } from '@/ui/Snackbar';

import { Button } from './Button';
import { ProgressBar } from './ProgressBar';
import { Sheet } from './Sheet';
import { Text } from './Text';

export interface AskSharing {
  books: Pick<BookSummary, 'id' | 'title'>[];
  share: boolean;
  note?: string;
}

/** Without an answer from the server, what the phone says about it (“fetch failed: …”) helps nobody. */
const message = (e: unknown) =>
  e instanceof ApiError
    ? e.message
    : 'Your server didn’t answer. Check the connection, then try again.';

/**
 * Says what sharing one's books means, or stopping, before it happens. Then it does that, however many they are, and
 * says how it went. Closed while `ask` is null.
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
  const [now, setNow] = useState(0);
  const [result, setResult] = useState<ManyShared | null>(null);
  const stop = useRef(false);
  useEffect(() => () => void (stop.current = true), []);
  if (ask && ask !== kept) {
    setKept(ask);
    setDone([]);
    setResult(null);
  }
  if (!kept) return null;
  const { books, share } = kept;
  const total = books.length;
  const words = sharingWords(books, share);

  const run = async (ids: string[]) => {
    stop.current = false;
    setStopping(false);
    setRunning(true);
    setNow(done.length);
    const r = await shareMany(ids, {
      send: (some) =>
        phone.howSure.change(some, async () =>
          booksAnswer(await client.shareBooks(some, share), some),
        ),
      isGone,
      onProgress: (n) => setNow(done.length + n),
      stopped: () => stop.current,
    });
    const every = [...done, ...r.done];
    setRunning(false);
    setDone(every);
    setResult(r);
    if (r.done.length) onChanged?.(r.done);
    void invalidate();
    if (r.left.length) return;
    const did = books.filter((b) => every.includes(b.id));
    onClose();
    snack.show(
      did.length
        ? sharingWords(did, share).done
        : total === 1
          ? 'That book isn’t in your library any more.'
          : 'Those books are gone.',
    );
    onDone?.();
  };

  const many = total > 1;
  const left = many && !running ? (result?.left ?? []) : [];
  const leftBooks = books.filter((b) => left.includes(b.id));
  const error =
    !running && result?.error !== undefined ? (
      <Text tone="danger" accessibilityRole="alert">
        {message(result.error)}
      </Text>
    ) : null;

  return (
    <Sheet
      visible={!!ask}
      onClose={() => {
        if (!running) onClose();
      }}
      closeButton={false}
      title={
        running && many
          ? `${words.doing}…`
          : left.length
            ? `${done.length} of ${plural(total, 'book')} ${done.length === 1 ? 'is' : 'are'} ${share ? 'shared' : 'private again'}`
            : words.title
      }
      footer={
        <View className="flex-1 flex-row flex-wrap justify-end gap-3">
          {running && many ? (
            <Button
              label="Stop here"
              disabled={stopping}
              onPress={() => {
                stop.current = true;
                setStopping(true);
              }}
            />
          ) : (
            <>
              <Button
                label={left.length ? 'Close' : 'Cancel'}
                disabled={running}
                onPress={onClose}
              />
              <Button
                label={
                  !left.length ? words.button : share ? 'Share the rest' : 'Go on with the rest'
                }
                variant="primary"
                loading={running}
                onPress={() => void run(left.length ? left : books.map((b) => b.id))}
              />
            </>
          )}
        </View>
      }
    >
      <View className="gap-3 px-6">
        {running && many ? (
          <>
            <Text accessibilityLiveRegion="polite">{`${now} of ${plural(total, 'book')}`}</Text>
            <ProgressBar value={now / total} />
          </>
        ) : left.length ? (
          <>
            {error}
            <Text>{left.length === 1 ? 'This one is as it was:' : 'These are as they were:'}</Text>
            <View>
              {leftBooks.slice(0, 5).map((b) => (
                <Text key={b.id} muted numberOfLines={1}>
                  {b.title}
                </Text>
              ))}
              {leftBooks.length > 5 ? (
                <Text muted>{`and ${leftBooks.length - 5} more`}</Text>
              ) : null}
            </View>
          </>
        ) : (
          <>
            {kept.note ? <Text>{kept.note}</Text> : null}
            {words.text.map((t) => (
              <Text key={t}>{t}</Text>
            ))}
            {error}
          </>
        )}
      </View>
    </Sheet>
  );
}
