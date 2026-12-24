import { router } from 'expo-router';
import { ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { KEEP_OPEN } from '@/components/OnPhoneSheet';
import { PhoneBooks } from '@/components/PhoneBooks';
import { TopBar } from '@/components/Screen';
import { Text } from '@/components/Text';
import { bytes, plural } from '@/lib/format';
import { offline, onPhone, useOffline } from '@/offline';

/** What is on this phone, and how much room it takes. */
export default function DownloadsScreen() {
  const insets = useSafeAreaInsets();
  useOffline();
  const books = offline.books();
  const size = books.reduce((n, b) => n + onPhone(b).bytes, 0);
  const coming = books.some((b) => onPhone(b).coming);
  return (
    <View className="flex-1 bg-bg">
      <TopBar title="On this phone" onBack={() => router.back()} />
      <ScrollView contentContainerStyle={{ paddingBottom: insets.bottom + 24 }}>
        {books.length ? (
          <>
            <Text variant="caption" muted className="px-4 pb-3 pt-2">
              {`${plural(books.length, 'book')} · ${bytes(size)}. ${
                coming ? KEEP_OPEN : 'You can open these without a connection.'
              }`}
            </Text>
            <PhoneBooks removable />
          </>
        ) : (
          <View className="gap-1 px-4 pt-6">
            <Text variant="heading">No books on this phone</Text>
            <Text muted>
              Open a book in your library and tap Download. Then you can read it without a
              connection.
            </Text>
          </View>
        )}
      </ScrollView>
    </View>
  );
}
