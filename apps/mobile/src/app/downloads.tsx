import { router } from 'expo-router';
import { useState } from 'react';
import { Alert, ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { IconButton } from '@/components/Button';
import { ListRow } from '@/components/ListRow';
import { comingNote } from '@/components/OnPhoneSheet';
import { PhoneBooks } from '@/components/PhoneBooks';
import { TopBar } from '@/components/Screen';
import { SwitchVisual } from '@/components/Switch';
import { Text } from '@/components/Text';
import { bytes, plural } from '@/lib/format';
import { onPhone } from '@/offline';
import { useOffline } from '@/offline/hooks';
import { useSession } from '@/session/SessionProvider';

/** The notification of a download opens this page, and then there can be nothing behind it. */
const back = () => (router.canGoBack() ? router.back() : router.replace('/library'));

/** What is on this phone, and how much room it takes. */
export default function DownloadsScreen() {
  const insets = useSafeAreaInsets();
  const offline = useOffline();
  const { session } = useSession();
  const books = offline.books();
  const size = books.reduce((n, b) => n + onPhone(offline, b).bytes, 0);
  const coming = !session?.ended && books.some((b) => onPhone(offline, b).coming);
  return (
    <View className="flex-1 bg-bg">
      <TopBar title="Downloads" onBack={back} />
      <ScrollView contentContainerStyle={{ paddingBottom: insets.bottom + 24 }}>
        {books.length ? (
          <>
            <Text variant="caption" muted className="px-4 pb-3 pt-2">
              {[`${plural(books.length, 'book')} · ${bytes(size)}`, coming && comingNote(offline)]
                .filter(Boolean)
                .join('. ')}
            </Text>
            <PhoneBooks removable />
          </>
        ) : (
          <View className="gap-1 px-4 pt-6">
            <Text variant="heading">No downloads</Text>
            <Text muted>To read or listen offline, open a book and tap Download.</Text>
          </View>
        )}
        {offline.inBackground ? (
          <View className="pt-4">
            <ListRow
              title="Only on Wi-Fi"
              caption="Don’t download on mobile data."
              trailing={<SwitchVisual on={offline.wifiOnly} />}
              accessibilityRole="switch"
              accessibilityState={{ checked: offline.wifiOnly }}
              onPress={() => (offline.wifiOnly = !offline.wifiOnly)}
            />
          </View>
        ) : null}
        <OthersThings />
      </ScrollView>
    </View>
  );
}

/** What someone else left here waits until they sign in again. Nothing of it is shown but the room it takes. */
function OthersThings() {
  const { phone } = useSession();
  const [, again] = useState(0);
  const size = phone.leftByOthers();
  if (size === null) return null;
  const room = size ? ` (${bytes(size)})` : '';
  const ask = () =>
    Alert.alert(
      'Remove another person’s downloads?',
      `Their books${room} will be removed from this phone. Places that are not saved on the server yet are lost. Their library on the server stays.`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Remove',
          style: 'destructive',
          onPress: () => {
            if (!phone.removeOthers() && !phone.closed)
              Alert.alert('Some downloads were not removed', 'Try again.');
            again((n) => n + 1);
          },
        },
      ],
    );
  return (
    <View className="flex-row items-center pr-1 pt-6">
      <Text variant="caption" muted className="flex-1 pl-4">
        {`Another person’s downloads${room} are kept until they sign in again.`}
      </Text>
      <IconButton icon="trash" size={20} label="Remove another person’s downloads" onPress={ask} />
    </View>
  );
}
