import {
  fileLines,
  keptPrivate,
  MERGE_AS,
  mergeWords,
  type BookDetail,
  type MergeAs,
} from '@carrel/client';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { ActivityIndicator, View } from 'react-native';

import { stopPlayback, useNowPlaying } from '@/audio/nowPlaying';
import { useCoverSource, useInvalidateLibrary } from '@/api/queries';
import { authorLine } from '@/lib/format';
import { queryKeyOf } from '@/lib/query-key';
import { useSession } from '@/session/SessionProvider';
import { useTheme } from '@/theme/ThemeProvider';
import { useSnackbar } from '@/ui/Snackbar';

import { Button } from './Button';
import { Cover } from './Cover';
import { Icon } from './Icon';
import { ListRow } from './ListRow';
import { Sheet } from './Sheet';
import { Text } from './Text';
import { useWhoSees } from './WhoSeesSheet';

/** Asks before two books become one: which one stays, what the other is to it, and what changes for who sees them. */
export function MergeSheet({
  fromId,
  intoId,
  as: first,
  onMerged,
  onClose,
}: {
  fromId: string;
  intoId: string;
  as: MergeAs;
  onMerged?: () => void;
  onClose: () => void;
}) {
  const { client, phone, session } = useSession();
  const invalidate = useInvalidateLibrary();
  const snack = useSnackbar();
  const whoSees = useWhoSees();
  const { colors } = useTheme();
  const np = useNowPlaying();
  const [as, setAs] = useState(first);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  // (As they are now, not as this phone last saw them, and again when the library changes.)
  const both = useQuery({
    queryKey: [queryKeyOf(session), 'book', 'merge', fromId, intoId],
    queryFn: () => Promise.all([client.book(intoId), client.book(fromId)]),
    // (Once they are merged, one of them is gone.)
    enabled: !busy,
    retry: false,
    gcTime: 0,
  });
  const [into, from] = both.data ?? [];
  // (What moves into a shared book stays private, but not on a server below level 22.)
  const words = into && from && mergeWords(from, into, as, (client.serverLevel() ?? 22) < 22);
  const lines = into && from && fileLines([...into.editions, ...from.editions]);

  const merge = async (into: BookDetail, from: BookDetail) => {
    setBusy(true);
    setProblem(undefined);
    try {
      if (np.book?.bookId === fromId) await stopPlayback();
      const now = await phone.howSure.change([intoId, fromId], () =>
        client.moveIntoBook(intoId, { bookIds: [fromId], as }),
      );
      onClose();
      onMerged?.();
      const files = keptPrivate(from, now).map((e) => ({ type: 'file' as const, id: e.id }));
      snack.show(
        `Merged into “${into.title}”.`,
        files.length ? { action: 'Share', onAction: () => void whoSees(now, files, 'show') } : {},
      );
    } catch (e) {
      setProblem(e instanceof Error ? e.message : 'Something went wrong. Try again.');
      setBusy(false);
    } finally {
      void invalidate();
    }
  };

  return (
    <Sheet
      visible
      onClose={() => !busy && onClose()}
      title="Merge these books?"
      closeButton={false}
      scroll
    >
      {both.isError ? (
        <Text className="px-6" accessibilityRole="alert">
          Can’t load the books. Check your connection and try again.
        </Text>
      ) : words && lines ? (
        <View className="gap-4 px-6">
          <Side book={into} files={lines.slice(0, into.editions.length)} what={words.into} />
          <Side book={from} files={lines.slice(into.editions.length)} what={words.from} />
          <View accessibilityRole="radiogroup" className="-mx-6">
            <Text className="px-6">The second book is:</Text>
            {MERGE_AS.map((m) => (
              <ListRow
                key={m.as}
                inset={24}
                title={m.label}
                caption={
                  <Text variant="caption" muted>
                    {m.hint}
                  </Text>
                }
                trailing={
                  as === m.as ? <Icon name="check" size={22} color={colors.primary} /> : undefined
                }
                accessibilityRole="radio"
                accessibilityState={{ checked: as === m.as }}
                onPress={() => !busy && setAs(m.as)}
              />
            ))}
          </View>
          {words.text.map((t) => (
            <Text key={t}>{t}</Text>
          ))}
          {problem ? (
            <Text tone="danger" accessibilityRole="alert">
              {problem}
            </Text>
          ) : null}
        </View>
      ) : (
        <ActivityIndicator className="py-6" />
      )}
      {/* At the end of what it says, so that nobody merges without coming past the choice. */}
      <View className="flex-row justify-end gap-3 px-6 pb-1 pt-4">
        <Button label="Cancel" disabled={busy} onPress={onClose} />
        {both.isError ? (
          <Button
            label="Try again"
            variant="primary"
            loading={both.isFetching}
            onPress={() => void both.refetch()}
          />
        ) : (
          <Button
            label="Merge"
            variant="primary"
            loading={busy}
            disabled={!into || both.isFetching}
            onPress={() => into && from && void merge(into, from)}
          />
        )}
      </View>
    </Sheet>
  );
}

function Side({ book, files, what }: { book: BookDetail; files: string[]; what: string }) {
  const cover = useCoverSource();
  return (
    <View className="flex-row gap-4">
      <Cover
        title={book.title}
        color={book.coverColor}
        ink={book.coverInk}
        source={cover(book.coverUrl ? `${book.coverUrl}&size=sm` : null)}
        aspect={book.coverAspect}
        width={56}
        variant="thumb"
      />
      <View className="min-w-0 flex-1">
        <Text variant="body-strong">{book.title}</Text>
        <Text variant="caption" muted>
          {authorLine(book.authors)}
        </Text>
        {files.map((line, i) => (
          <Text key={book.editions[i]!.id} variant="caption" muted>
            {line}
          </Text>
        ))}
        <Text className="pt-1">{what}</Text>
      </View>
    </View>
  );
}
