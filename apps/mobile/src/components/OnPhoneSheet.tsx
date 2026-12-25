import type { BookDetail, Edition } from '@carrel/client';
import { Alert, View } from 'react-native';

import { Button } from '@/components/Button';
import { ProgressBar } from '@/components/ProgressBar';
import { Sheet } from '@/components/Sheet';
import { Text } from '@/components/Text';
import { askToNotify } from '@/lib/askToNotify';
import { bytes, percent } from '@/lib/format';
import { downloadable } from '@/offline';
import { useOffline } from '@/offline/hooks';
import type { CopyState, Downloads } from '@/offline/downloads';
import { useSession } from '@/session/SessionProvider';

const KEEP_OPEN =
  'Keep Carrel open on the screen while it downloads. If you leave or lock the phone, it stops, and goes on from there when you come back.';

/** While something is on its way. (Before Android 14, and when Android doesn't take it, the app does it itself.) */
export const comingNote = ({ goesOn, vpnInTheWay }: Downloads) =>
  vpnInTheWay
    ? 'Your VPN also uses mobile data, so downloads wait. To go on, turn off “Only on Wi-Fi” in Settings → Downloads, or the VPN.'
    : goesOn
      ? 'You can close Carrel or lock the phone meanwhile. If the connection goes, the download waits for it and goes on from there.'
      : KEEP_OPEN;

/** "Downloading · 42%", "On this phone · 412 MB" */
export function copyLine({ ready, bytes: size, coming }: CopyState, ended?: boolean): string {
  if (!coming) return `On this phone · ${bytes(size)}`;
  const done = coming.total ? ` · ${percent(coming.done / coming.total)}` : '';
  const line =
    coming.step === 'problem'
      ? coming.problem!
      : ended
        ? `Goes on when you sign in again${done}`
        : coming.step === 'waiting'
          ? `Waiting for ${coming.forWifi ? 'Wi-Fi' : 'a connection'}${done}`
          : coming.step === 'queued'
            ? `Next to download${done}`
            : `Downloading${done}`;
  return ready ? `On this phone. Newer version: ${line}` : line;
}

export function confirmRemoval(title: string, remove: () => void) {
  Alert.alert(
    'Remove it from this phone?',
    `“${title}” stays in your library, and so does your place in it. To have it here again you need a connection.`,
    [
      { text: 'Keep it', style: 'cancel' },
      { text: 'Remove', style: 'destructive', onPress: remove },
    ],
  );
}

/** Which of a book's files are on this phone, to put them there and take them away. */
export function OnPhoneSheet({
  book,
  visible,
  onClose,
  nameOf,
}: {
  book: BookDetail;
  visible: boolean;
  onClose: () => void;
  nameOf: (e: Edition) => string;
}) {
  const { session } = useSession();
  const offline = useOffline();
  const can = new Set(downloadable(book));
  const editions = book.editions.filter((e) => can.has(e) || offline.state(e.id));
  const states = editions.map((e) => offline.state(e.id));
  const allReady = states.every((s) => s?.ready && !s.coming);
  const download = (...these: Edition[]) => {
    for (const e of these) offline.download(book, e.id);
    if (offline.inBackground) void askToNotify();
  };
  const missing = editions.filter((_, i) => !states[i]);
  return (
    <Sheet
      visible={visible}
      onClose={onClose}
      title="On this phone"
      note={
        allReady
          ? 'You can open this without a connection.'
          : session?.ended
            ? 'Sign in again to download.'
            : comingNote(offline)
      }
    >
      {editions.map((e, i) => {
        const state = states[i];
        const { coming } = state ?? {};
        const name = nameOf(e);
        const act = !state
          ? { label: 'Download', run: () => download(e) }
          : coming?.step === 'problem'
            ? { label: 'Try again', run: () => download(e) }
            : coming
              ? {
                  label: 'Cancel',
                  run: () => (state.ready ? offline.keepOld(e.id) : offline.remove(e.id)),
                }
              : {
                  label: 'Remove',
                  run: () => confirmRemoval(book.title, () => offline.remove(e.id)),
                };
        return (
          <View key={e.id} className="min-h-14 flex-row items-center gap-4 px-6 py-2">
            <View className="min-w-0 flex-1">
              <Text variant="body-strong" numberOfLines={2}>
                {name}
              </Text>
              {coming && coming.step !== 'problem' ? (
                <ProgressBar
                  value={coming.total ? coming.done / coming.total : 0}
                  className="my-1"
                />
              ) : null}
              <Text variant="caption" muted accessibilityLiveRegion="none">
                {state ? copyLine(state, session?.ended) : bytes(e.sizeBytes)}
              </Text>
            </View>
            <View className="gap-1">
              <Button
                size="sm"
                label={act.label}
                accessibilityLabel={`${act.label}, ${name}`}
                disabled={!state && session?.ended}
                onPress={act.run}
              />
              {coming?.step === 'problem' ? (
                <Button
                  size="sm"
                  variant="text"
                  label="Cancel"
                  onPress={() => (state?.ready ? offline.keepOld(e.id) : offline.remove(e.id))}
                />
              ) : null}
            </View>
          </View>
        );
      })}
      {missing.length > 1 && !session?.ended ? (
        <View className="px-6 pt-2">
          <Button
            block
            variant="tonal"
            icon="download"
            label={`Download ${missing.length === 2 ? 'both' : `all ${missing.length}`} · ${bytes(
              missing.reduce((n, e) => n + e.sizeBytes, 0),
            )}`}
            onPress={() => download(...missing)}
          />
        </View>
      ) : null}
    </Sheet>
  );
}
