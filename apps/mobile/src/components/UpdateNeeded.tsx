import { appIsTooOld } from '@carrel/client';
import * as Linking from 'expo-linking';
import * as Updates from 'expo-updates';
import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { setAppTooOld } from '@/session/appVersion';
import { clientFor, useSession } from '@/session/SessionProvider';
import { useTheme } from '@/theme/ThemeProvider';

import { Button } from './Button';
import { Logo } from './Logo';
import { Text } from './Text';

const RELEASES = 'https://github.com/oddrationale/carrel/releases/latest';

/** looking: for an update over the air; ready: one is here; install: only a new app will do. */
type Phase = 'looking' | 'ready' | 'install' | 'offline';

const TEXT: Record<Phase, string> = {
  looking: 'Your server has been updated and needs a newer app. Getting it now…',
  ready: 'The new version is ready. Restart Carrel to start using it.',
  install:
    'Your server has been updated and needs a newer app, and this one can’t update itself. Install the new version over it: ask whoever looks after your server, or look on Carrel’s download page, where new versions appear when they are ready. You stay signed in.',
  offline:
    'Your server has been updated and needs a newer app. It couldn’t be downloaded just now. Check the connection and try again.',
};

/** Full screen, instead of the app, while the server refuses this version of it. */
export function UpdateNeeded() {
  const insets = useSafeAreaInsets();
  const { colors } = useTheme();
  const { serverUrl, signOut, status } = useSession();
  const [phase, setPhase] = useState<Phase>('looking');

  const look = useCallback(async () => {
    setPhase('looking');
    // The server may have gone back to a version this app works with.
    const server = serverUrl
      ? await clientFor(serverUrl)
          .status()
          .catch(() => null)
      : null;
    if (server && !appIsTooOld(server)) return setAppTooOld(false);
    if (!Updates.isEnabled) return setPhase('install');
    try {
      const found = await Updates.checkForUpdateAsync();
      if (!found.isAvailable) return setPhase('install');
      await Updates.fetchUpdateAsync();
      setPhase('ready');
    } catch {
      setPhase('offline');
    }
  }, [serverUrl]);

  useEffect(() => void look(), [look]);

  return (
    <ScrollView
      className="flex-1 bg-bg"
      contentContainerStyle={{
        paddingTop: insets.top + 48,
        paddingBottom: insets.bottom + 24,
        paddingHorizontal: 24,
        flexGrow: 1,
      }}
    >
      <Logo size={56} />
      <Text variant="display" accessibilityRole="header" className="mt-8">
        Please update Carrel
      </Text>
      <Text muted className="mt-2" accessibilityLiveRegion="polite">
        {TEXT[phase]}
      </Text>
      <View className="mt-8 gap-3">
        {phase === 'looking' ? <ActivityIndicator color={colors.primary} /> : null}
        {phase === 'ready' ? (
          <Button
            label="Restart Carrel"
            variant="primary"
            block
            onPress={() => void Updates.reloadAsync().catch(() => setPhase('install'))}
          />
        ) : null}
        {phase === 'install' ? (
          <Button
            label="Get the new version"
            variant="primary"
            block
            onPress={() => void Linking.openURL(RELEASES)}
          />
        ) : null}
        {phase === 'install' || phase === 'offline' ? (
          <Button
            label="Try again"
            variant={phase === 'offline' ? 'primary' : 'outlined'}
            block
            onPress={() => void look()}
          />
        ) : null}
      </View>
      <View className="flex-1" />
      <Button
        label="Use another server"
        variant="text"
        onPress={() =>
          void (status === 'signedIn' ? signOut() : Promise.resolve()).then(() =>
            setAppTooOld(false),
          )
        }
      />
    </ScrollView>
  );
}
