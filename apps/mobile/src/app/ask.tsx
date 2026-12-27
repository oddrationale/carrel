import { router, useLocalSearchParams } from 'expo-router';
import { lazy, Suspense } from 'react';
import { ActivityIndicator, View } from 'react-native';

import { useOwnAgent } from '@/api/queries';
import { Button } from '@/components/Button';
import { TopBar } from '@/components/Screen';
import { Text } from '@/components/Text';
import { useSession } from '@/session/SessionProvider';

// (LangGraph's client is only loaded for this.)
const AskCarrel = lazy(() => import('@/components/AskCarrel'));

/** Ask Carrel, the chat with Carrel's own agent. `about`: what a new chat starts with. */
export default function AskScreen() {
  const { about } = useLocalSearchParams<{ about?: string }>();
  const off = useOwnAgent().data?.on === false;
  // Signed out from elsewhere: the page is about to close.
  if (!useSession().session) return null;
  return (
    <View className="flex-1 bg-bg">
      {off ? (
        <>
          <TopBar onBack={() => router.back()} />
          <View className="gap-3 px-4 pt-6">
            <Text variant="heading">Ask Carrel is off</Text>
            <Button label="Go to Settings" onPress={() => router.navigate('/settings')} />
          </View>
        </>
      ) : (
        <Suspense fallback={<ActivityIndicator className="flex-1" />}>
          <AskCarrel about={about} />
        </Suspense>
      )}
    </View>
  );
}
