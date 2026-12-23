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

function signInError(e: unknown, host: string, withCode: boolean): string {
  if (e instanceof ApiError) {
    if (!withCode && (e.status === 401 || e.status === 400))
      return 'That email and password don’t match.';
    if (e.status === 429) return e.message || 'Too many tries. Wait a minute, then try again.';
    if (e.status === 0) return `Can’t reach ${host}. Check your connection and try again.`;
    return e.message || 'Couldn’t sign in. Try again.';
  }
  return 'Couldn’t sign in. Try again.';
}

export default function SignInScreen() {
  const insets = useSafeAreaInsets();
  // Only the address from the connect screen: a link from outside can open this screen too.
  const { serverUrl, serverName, signIn, signInWithCode } = useSession();
  const url = serverUrl ?? '';
  const host = displayHost(url);
  const [withCode, setWithCode] = useState(false);
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  /** The password, or the new one to choose along with a code. */
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [fieldErr, setFieldErr] = useState<{ first?: string; password?: string }>({});
  const [busy, setBusy] = useState(false);
  const pwRef = useRef<ComponentRef<typeof TextInput>>(null);

  async function submit() {
    const errs: typeof fieldErr = {};
    if (withCode) {
      if (!code.trim()) errs.first = 'Enter the code.';
      if (password && password.length < 10) errs.password = 'Use at least 10 characters.';
    } else {
      if (!email.trim()) errs.first = 'Enter your email.';
      if (!password) errs.password = 'Enter your password.';
    }
    setFieldErr(errs);
    if (errs.first || errs.password) return;
    setError(null);
    setBusy(true);
    try {
      if (withCode) await signInWithCode(url, code, password || undefined);
      else await signIn(url, email, password);
      // Drop connect + sign-in from the stack so Back on Library leaves the app.
      if (router.canDismiss()) router.dismissAll();
      router.replace('/library');
    } catch (e) {
      setError(signInError(e, host, withCode));
    } finally {
      setBusy(false);
    }
  }

  function switchTo(code: boolean) {
    setWithCode(code);
    setPassword('');
    setFieldErr({});
    setError(null);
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
          {withCode ? 'Use a one-time code' : 'Sign in'}
        </Text>
        <Text muted className="mt-2">
          {serverName && serverName !== host ? `${serverName} · ${host}` : host}
        </Text>

        {withCode ? (
          <Text muted className="mt-4">
            For when you can’t sign in with your password. Whoever runs this server can make one for
            you.
          </Text>
        ) : null}

        <View className="mt-8 gap-5">
          <TextField
            key={withCode ? 'code' : 'email'}
            label={withCode ? 'Code' : 'Email'}
            value={withCode ? code : email}
            onChangeText={(t) => {
              if (withCode) setCode(t);
              else setEmail(t);
              setFieldErr((f) => ({ ...f, first: undefined }));
            }}
            // For a code: letters and digits, and no suggestions, which would change what was typed.
            keyboardType={withCode ? 'visible-password' : 'email-address'}
            autoCapitalize={withCode ? 'characters' : 'none'}
            autoCorrect={false}
            autoComplete={withCode ? 'one-time-code' : 'email'}
            textContentType={withCode ? 'oneTimeCode' : 'username'}
            returnKeyType="next"
            onSubmitEditing={() => pwRef.current?.focus()}
            submitBehavior="submit"
            error={fieldErr.first}
            editable={!busy}
          />
          <TextField
            key={withCode ? 'new-password' : 'password'}
            ref={pwRef}
            label={withCode ? 'New password, if you want one' : 'Password'}
            hint={withCode ? 'At least 10 characters. It signs out your other devices.' : undefined}
            value={password}
            onChangeText={(t) => {
              setPassword(t);
              setFieldErr((f) => ({ ...f, password: undefined }));
            }}
            secureTextEntry
            revealable
            autoCapitalize="none"
            autoCorrect={false}
            autoComplete={withCode ? 'new-password' : 'current-password'}
            textContentType={withCode ? 'newPassword' : 'password'}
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
          <Button
            label={withCode ? 'Use your password' : 'Use a one-time code'}
            variant="text"
            block
            disabled={busy}
            onPress={() => switchTo(!withCode)}
          />
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}
