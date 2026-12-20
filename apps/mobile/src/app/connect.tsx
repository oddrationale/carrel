import { ApiError } from '@carrel/client';
import * as Linking from 'expo-linking';
import { router } from 'expo-router';
import { useState } from 'react';
import { KeyboardAvoidingView, ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Button } from '@/components/Button';
import { Logo } from '@/components/Logo';
import { Text } from '@/components/Text';
import { TextField } from '@/components/TextField';
import { clientFor, useSession } from '@/session/SessionProvider';
import { DEFAULT_SERVER_URL, displayHost, normalizeServerUrl } from '@/lib/url';

type Phase = { kind: 'idle' } | { kind: 'checking' } | { kind: 'setupNeeded'; url: string };

/** Why a status check failed, in words the owner can act on. */
export function connectError(e: unknown, url: string): string {
  const host = displayHost(url);
  if (e instanceof ApiError) {
    if (e.status === 0)
      return `Can’t reach ${host}. Check the address and that the server is running.`;
    if (e.status === 404 || typeof e.body === 'string')
      return `${host} doesn’t look like a Carrel server.`;
    return `${host} answered with an error (${e.status}). Try again in a moment.`;
  }
  return `Can’t reach ${host}. Check the address and that the server is running.`;
}

export default function ConnectScreen() {
  const insets = useSafeAreaInsets();
  const { serverUrl, setServerUrl } = useSession();
  const [value, setValue] = useState(serverUrl ?? DEFAULT_SERVER_URL);
  const [error, setError] = useState<string | null>(null);
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' });

  async function check() {
    const url = normalizeServerUrl(value);
    if (!url) {
      setError('Enter an address like carrel.example.com.');
      return;
    }
    setError(null);
    setPhase({ kind: 'checking' });
    try {
      const status = await clientFor(url).status();
      if (status.setupNeeded) {
        setPhase({ kind: 'setupNeeded', url });
        return;
      }
      await setServerUrl(url);
      setPhase({ kind: 'idle' });
      router.push({ pathname: '/sign-in', params: { url, name: status.serverName } });
    } catch (e) {
      setError(connectError(e, url));
      setPhase({ kind: 'idle' });
    }
  }

  return (
    <KeyboardAvoidingView behavior="padding" style={{ flex: 1 }} className="bg-bg">
      <ScrollView
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{
          paddingTop: insets.top + 48,
          paddingBottom: insets.bottom + 24,
          paddingHorizontal: 24,
          flexGrow: 1,
        }}
      >
        <Logo size={56} />
        <Text variant="display" accessibilityRole="header" className="mt-8">
          Connect to your server
        </Text>
        <Text muted className="mt-2">
          Carrel keeps your library on your own server. Enter the address you open in the browser.
        </Text>

        <View className="mt-8 gap-6">
          <TextField
            label="Server address"
            value={value}
            onChangeText={(t) => {
              setValue(t);
              if (error) setError(null);
              if (phase.kind === 'setupNeeded') setPhase({ kind: 'idle' });
            }}
            keyboardType="url"
            autoCapitalize="none"
            autoCorrect={false}
            autoComplete="url"
            textContentType="URL"
            returnKeyType="go"
            onSubmitEditing={check}
            error={error}
            editable={phase.kind !== 'checking'}
          />

          {phase.kind === 'setupNeeded' ? (
            <View className="gap-1 rounded-lg bg-tonal p-4" accessibilityLiveRegion="polite">
              <Text variant="heading">Finish setup on the web</Text>
              <Text muted>
                This server doesn’t have an owner account yet. Open {displayHost(phase.url)} in a
                browser to create one, then come back here.
              </Text>
              <View className="mt-3 flex-row flex-wrap gap-3">
                <Button
                  label="Open in browser"
                  variant="primary"
                  onPress={() => Linking.openURL(phase.url)}
                />
                <Button label="Check again" variant="text" onPress={check} />
              </View>
            </View>
          ) : (
            <Button
              label="Continue"
              variant="primary"
              block
              loading={phase.kind === 'checking'}
              onPress={check}
            />
          )}
        </View>

        <View className="flex-1" />
        <Text variant="caption" muted className="mt-8">
          Don’t have a server yet? Carrel is open source and runs on a home computer or a small VPS.
        </Text>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}
