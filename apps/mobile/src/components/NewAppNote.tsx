import { useQuery } from '@tanstack/react-query';
import Constants from 'expo-constants';
import * as Linking from 'expo-linking';
import { useEffect, useReducer } from 'react';
import { View } from 'react-native';

import { useQueryKey } from '@/api/queries';
import { hasNewApp } from '@/lib/new-app';
import { fetchSignedIn } from '@/lib/url';
import { useSession } from '@/session/SessionProvider';

import { Button } from './Button';
import { Text } from './Text';
import { RELEASES } from './UpdateNeeded';

/**
 * To Android an app with another package name is another app, and this one gets no more updates then. The server
 * says when it is time, and what waits on this phone goes there first.
 */
export function NewAppNote() {
  const { session, phone } = useSession();
  const key = useQueryKey();
  const url = session && !session.ended ? session.serverUrl : null;
  const isOut = useQuery({
    queryKey: [key, 'new-app'],
    enabled: !!url,
    queryFn: async () => {
      // (Else the phone keeps the one from before for an hour.)
      const headers = { 'Cache-Control': 'no-cache' };
      const res = await fetchSignedIn(`${url}/manifest.webmanifest`, { headers });
      return hasNewApp(await res.json(), Constants.expoConfig?.android?.package);
    },
  }).data;
  // (An audiobook can go on playing under this, without a connection.)
  const [, lookAgain] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    if (!isOut) return;
    const timer = setInterval(lookAgain, 2000);
    return () => clearInterval(timer);
  }, [isOut]);
  if (!url || !isOut) return null;
  const { allSent } = phone;
  return (
    <View className="mx-4 mb-4 gap-1 rounded-lg bg-tonal p-4" accessibilityLiveRegion="polite">
      <Text>
        {allSent
          ? 'Install the new Carrel app, sign in and download your books again. Then delete this one.'
          : 'Carrel has a new app. Connect to the internet to save your changes first.'}
      </Text>
      {allSent ? (
        <View className="mt-2 flex-row">
          <Button label="Download page" size="sm" onPress={() => void Linking.openURL(RELEASES)} />
        </View>
      ) : null}
    </View>
  );
}
