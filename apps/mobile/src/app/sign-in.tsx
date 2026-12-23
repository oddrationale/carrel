import { ApiError } from '@carrel/client';
import { Redirect, router } from 'expo-router';
import { useRef, useState, type ComponentRef } from 'react';
import { KeyboardAvoidingView, ScrollView, View, type TextInput } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Button } from '@/components/Button';
import { TopBar } from '@/components/Screen';
import { Text } from '@/components/Text';
import { TextField } from '@/components/TextField';
import { useSession } from '@/session/SessionProvider';
import { displayHost } from '@/lib/url';

function signInError(e: unknown, host: string): string {
  if (e instanceof ApiError) {
    if (e.status === 401 || e.status === 400) return 'That email and password don’t match.';
    if (e.status === 429) return e.message || 'Too many tries. Wait a minute, then try again.';
    if (e.status === 0) return `Can’t reach ${host}. Check your connection and try again.`;
    return e.message || 'Couldn’t sign in. Try again.';
  }
  return 'Couldn’t sign in. Try again.';
}

export default function SignInScreen() {
  const insets = useSafeAreaInsets();
  // Only the address from the connect screen: a link from outside can open this screen too.
  const { serverUrl, serverName, signIn } = useSession();
  const url = serverUrl ?? '';
  const host = displayHost(url);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [fieldErr, setFieldErr] = useState<{ email?: string; password?: string }>({});
  const [busy, setBusy] = useState(false);
  const pwRef = useRef<ComponentRef<typeof TextInput>>(null);

  async function submit() {
    const errs: typeof fieldErr = {};
    if (!email.trim()) errs.email = 'Enter your email.';
    if (!password) errs.password = 'Enter your password.';
    setFieldErr(errs);
    if (errs.email || errs.password) return;
    setError(null);
    setBusy(true);
    try {
      await signIn(url, email, password);
      // Drop connect + sign-in from the stack so Back on Library leaves the app.
      if (router.canDismiss()) router.dismissAll();
      router.replace('/library');
    } catch (e) {
      setError(signInError(e, host));
    } finally {
      setBusy(false);
    }
  }

  if (!url) return <Redirect href="/connect" />;
  return (
    <KeyboardAvoidingView behavior="padding" style={{ flex: 1 }} className="bg-bg">
      <TopBar onBack={() => (router.canGoBack() ? router.back() : router.replace('/connect'))} />
      <ScrollView
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{
          paddingHorizontal: 24,
          paddingTop: 8,
          paddingBottom: insets.bottom + 24,
        }}
      >
        <Text variant="display" accessibilityRole="header">
          Sign in
        </Text>
        <Text muted className="mt-2">
          {serverName && serverName !== host ? `${serverName} · ${host}` : host}
        </Text>

        <View className="mt-8 gap-5">
          <TextField
            label="Email"
            value={email}
            onChangeText={(t) => {
              setEmail(t);
              setFieldErr((f) => ({ ...f, email: undefined }));
            }}
            keyboardType="email-address"
            autoCapitalize="none"
            autoCorrect={false}
            autoComplete="email"
            textContentType="username"
            returnKeyType="next"
            onSubmitEditing={() => pwRef.current?.focus()}
            submitBehavior="submit"
            error={fieldErr.email}
            editable={!busy}
          />
          <TextField
            ref={pwRef}
            label="Password"
            value={password}
            onChangeText={(t) => {
              setPassword(t);
              setFieldErr((f) => ({ ...f, password: undefined }));
            }}
            secureTextEntry
            revealable
            autoCapitalize="none"
            autoCorrect={false}
            autoComplete="current-password"
            textContentType="password"
            returnKeyType="go"
            onSubmitEditing={submit}
            error={fieldErr.password}
            editable={!busy}
          />
          {error ? (
            <View className="rounded-md bg-surface-2 px-4 py-3" accessibilityLiveRegion="polite">
              <Text variant="caption" tone="danger">
                {error}
              </Text>
            </View>
          ) : null}
          <Button label="Sign in" variant="primary" block loading={busy} onPress={submit} />
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}
