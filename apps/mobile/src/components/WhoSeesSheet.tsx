import {
  EDITION_SHARING,
  effectWords,
  STAYS_WITH_THEM,
  type BookDetail,
  type EditionSharing,
  type OneShared,
} from '@carrel/client';
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { ActivityIndicator, View } from 'react-native';

import { useInvalidateLibrary } from '@/api/queries';
import { createWhoSees, type WhoSeesOptions } from '@/lib/who-sees';
import { useSession } from '@/session/SessionProvider';
import { useSnackbar } from '@/ui/Snackbar';

import { Button } from './Button';
import { Sheet } from './Sheet';
import { Text } from './Text';

/** For a server that can't say what others will see. True of every file, on a book that is shared or not. */
const ownWords = {
  title: undefined,
  yes: undefined,
  paragraphs: [
    'Everyone who sees the book will see this file too, and can read, listen to and download it.',
    `You can stop at any time. ${STAYS_WITH_THEM}`,
  ],
};

/** Changes who sees one thing of a book (lib/who-sees.ts). `sheet` asks first, and belongs at the end of the screen. */
export function useWhoSees({
  book,
  onLastShared,
}: {
  book: BookDetail | undefined;
  /** It is the only file others can open in the book, and `note` says what can be done instead. */
  onLastShared?: (note: string) => void;
}): { change: (one: OneShared, what: EditionSharing) => void; sheet: ReactNode } {
  const { client, phone } = useSession();
  const invalidate = useInvalidateLibrary();
  const snack = useSnackbar();
  const here = useRef(true);
  useEffect(() => {
    here.current = true;
    return () => void (here.current = false);
  }, []);
  const latest = useRef<WhoSeesOptions>(null!);
  const lastShared = useRef(onLastShared);
  useEffect(() => {
    lastShared.current = onLastShared;
    latest.current = {
      client,
      change: phone.howSure.change,
      say: snack.show,
      onLastShared: (note) =>
        here.current && lastShared.current ? lastShared.current(note) : snack.show(note),
      onSettled: () => void invalidate(),
    };
  });
  const [who] = useState(() => createWhoSees(() => latest.current));
  const asked = useSyncExternalStore(who.subscribe, () => who.asked);

  const label = asked && EDITION_SHARING[asked.what].label;
  const words =
    !asked || asked.answer === undefined
      ? undefined
      : asked.answer
        ? effectWords(asked.answer.effects)
        : ownWords;
  const waiting = !!asked && !words && !asked.problem;
  const sheet = (
    <Sheet
      visible={!!asked}
      onClose={who.close}
      closeButton={false}
      scroll
      title={words?.title ?? `${label}?`}
      footer={
        <View className="flex-1 flex-row flex-wrap justify-end gap-3">
          <Button label="Cancel" disabled={!!asked?.busy} onPress={who.close} />
          {words || waiting ? (
            <Button
              label={words?.yes ?? label ?? ''}
              variant="primary"
              disabled={!words}
              loading={!!asked?.busy}
              onPress={() => void who.yes()}
            />
          ) : (
            <Button label="Try again" variant="primary" onPress={() => void who.again()} />
          )}
        </View>
      }
    >
      <View className="gap-3 px-6">
        {asked?.problem ? (
          <Text tone="danger" accessibilityRole="alert">
            {asked.problem}
          </Text>
        ) : null}
        {words?.paragraphs.map((p) => (
          <Text key={p}>{p}</Text>
        ))}
        {waiting ? (
          <View className="flex-row items-center gap-3" accessibilityLiveRegion="polite">
            <ActivityIndicator />
            <Text muted>Checking who will see it…</Text>
          </View>
        ) : null}
      </View>
    </Sheet>
  );
  return { change: (one, what) => void (book && who.change(book, one, what)), sheet };
}
