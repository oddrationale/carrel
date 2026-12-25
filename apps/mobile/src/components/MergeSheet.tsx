import { editionName, mergeWords, type BookDetail } from '@carrel/client';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { ActivityIndicator, View } from 'react-native';

import { useCoverSource, useInvalidateLibrary } from '@/api/queries';
import { authorLine, bytes } from '@/lib/format';
import { queryKeyOf } from '@/lib/query-key';
import { useSession } from '@/session/SessionProvider';
import { useSnackbar } from '@/ui/Snackbar';

import { Button } from './Button';
import { Cover } from './Cover';
import { Sheet } from './Sheet';
import { Text } from './Text';

/** Asks before two books become one: which one stays, and what changes for who sees them. */
export function MergeSheet({
  itemId,
  fromId,
  intoId,
  onClose,
}: {
  itemId: string;
  fromId: string;
  intoId: string;
  onClose: () => void;
}) {
  const { client, phone, session } = useSession();
  const invalidate = useInvalidateLibrary();
  const snack = useSnackbar();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  // (As they are now, not as this phone last saw them, and again when the library changes.)
  const both = useQuery({
    queryKey: [queryKeyOf(session), 'book', 'merge', fromId, intoId],
    queryFn: async () => {
      const [from, into] = await Promise.all([client.book(fromId), client.book(intoId)]);
      // (What moves into a shared book stays private, but not on a server below level 22.)
      return { from, into, words: mergeWords(from, into, (client.serverLevel() ?? 22) < 22) };
    },
    // (Once they are merged, one of them is gone.)
    enabled: !busy,
    retry: false,
    gcTime: 0,
  });
  const { from, into, words } = both.data ?? {};

  const merge = async (title: string) => {
    setBusy(true);
    setProblem(undefined);
    try {
      await phone.howSure.change([fromId, intoId], () => client.resolveNeedsALook(itemId, 'merge'));
      onClose();
      snack.show(`Merged into ${title}.`);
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
      footer={
        <View className="flex-1 flex-row justify-end gap-3">
          <Button label="Cancel" disabled={busy} onPress={onClose} />
          <Button
            label="Merge"
            variant="primary"
            loading={busy}
            disabled={!into || both.isFetching || both.isError}
            onPress={() => into && void merge(into.title)}
          />
        </View>
      }
    >
      {both.isError ? (
        <Text className="px-6" accessibilityRole="alert">
          Can’t load the books. Check your connection and try again.
        </Text>
      ) : from && into && words ? (
        <View className="gap-4 px-6">
          <Side book={into} what={words.into} />
          <Side book={from} what={words.from} />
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
    </Sheet>
  );
}

function Side({ book, what }: { book: BookDetail; what: string }) {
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
        {book.editions.map((e) => (
          <Text key={e.id} variant="caption" muted>
            {`${e.kind === 'audiobook' ? 'Audiobook · ' : ''}${editionName(e)} · ${bytes(e.sizeBytes)}`}
          </Text>
        ))}
        <Text className="pt-1">{what}</Text>
      </View>
    </View>
  );
}
