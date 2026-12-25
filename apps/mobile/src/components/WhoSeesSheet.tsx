import {
  askedWords,
  createWhoSees,
  EDITION_SHARING,
  STAYS_WITH_THEM,
  type WhoSeesOptions,
} from '@carrel/client';
import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import { ActivityIndicator, View } from 'react-native';
import { usePathname } from 'expo-router';

import { useInvalidateLibrary } from '@/api/queries';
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
    'Everyone who sees the book will be able to read, listen to and download this file.',
    `You can stop sharing at any time. ${STAYS_WITH_THEM}`,
  ],
};

type Change = ReturnType<typeof createWhoSees>['change'];
const Ctx = createContext<Change>(async () => {});

/** Asks on any screen, before others get to see something (`createWhoSees`). */
export function WhoSeesProvider({ children }: { children: ReactNode }) {
  const { client, phone } = useSession();
  const invalidate = useInvalidateLibrary();
  const snack = useSnackbar();
  const latest = useRef<WhoSeesOptions>(null!);
  useEffect(() => {
    latest.current = {
      client,
      change: phone.howSure.change,
      say: snack.show,
      onSettled: () => void invalidate(),
    };
  });
  const [who] = useState(() => createWhoSees(() => latest.current));
  // (A link can open another page under the question.)
  const path = usePathname();
  useEffect(() => who.leave, [who, path]);
  const asked = useSyncExternalStore(who.subscribe, () => who.asked);

  const label = asked && EDITION_SHARING[asked.what].label;
  const known = asked && askedWords(asked);
  const words = known === null && asked ? ownWords : known;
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
            <Text muted>Loading…</Text>
          </View>
        ) : null}
      </View>
    </Sheet>
  );
  return (
    <Ctx.Provider value={who.change}>
      {children}
      {sheet}
    </Ctx.Provider>
  );
}

/** Changes who sees files of a book, or one summary or notes. */
export const useWhoSees = () => useContext(Ctx);
