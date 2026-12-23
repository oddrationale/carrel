import { ApiError } from '@carrel/client';
import { useQuery } from '@tanstack/react-query';
import * as Linking from 'expo-linking';
import { Redirect, router } from 'expo-router';
import { useEffect, useRef, useState, type ComponentRef } from 'react';
import { KeyboardAvoidingView, ScrollView, View, type TextInput } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Button } from '@/components/Button';
import { TopBar } from '@/components/Screen';
import { Text } from '@/components/Text';
import { TextField } from '@/components/TextField';
import { useSession } from '@/session/SessionProvider';
import { loadPendingEmail, savePendingEmail, type PendingEmail } from '@/lib/pendingEmail';
import { displayHost } from '@/lib/url';

/** `login`: an address, and a password if the server takes them. `code`: a one-time code. `email`: 6 digits. */
type Mode = 'login' | 'code' | 'email';

function signInError(e: unknown, host: string, withPassword: boolean): string {
  if (e instanceof ApiError) {
    if (withPassword && (e.status === 401 || e.status === 400))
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
  const { serverUrl, serverName, clientFor, signIn, signInWithCode, signInWithEmailCode } =
    useSession();
  const url = serverUrl ?? '';
  const host = displayHost(url);
  const status = useQuery({
    queryKey: ['server-status', url],
    queryFn: () => clientFor(url).status(),
    enabled: !!url,
  });
  // (Servers from before level 4 take passwords only.)
  const { password: byPassword, email: byEmail } = status.data?.signIn ?? {
    password: true,
    email: false,
  };
  const [mode, setMode] = useState<Mode>('login');
  const [pending, setPending] = useState<PendingEmail | null>(null);
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  /** The password, or the new one to choose along with a code. */
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  /** The code typed is an invitation, which is accepted in a browser. */
  const [invitation, setInvitation] = useState<string | null>(null);
  const [fieldErr, setFieldErr] = useState<{ first?: string; password?: string }>({});
  const [busy, setBusy] = useState<'sign-in' | 'email' | null>(null);
  const pwRef = useRef<ComponentRef<typeof TextInput>>(null);
  const passwordShown = mode === 'email' ? false : byPassword;

  useEffect(() => {
    void loadPendingEmail(url).then((p) => {
      if (!p) return;
      setPending(p);
      setEmail(p.email);
      setMode('email');
    });
  }, [url]);

  async function keepPending(p: PendingEmail | null) {
    setPending(p);
    await savePendingEmail(p);
  }

  async function askForEmail() {
    if (!/^\S+@\S+\.\S+$/.test(email.trim())) {
      setFieldErr({ first: 'Enter your email address, like you@example.com.' });
      return;
    }
    setFieldErr({});
    setError(null);
    setNote(null);
    setBusy('email');
    try {
      const { request } = await clientFor(url).askForEmail({
        email: email.trim(),
        request: pending?.email === email.trim() ? pending.request : undefined,
      });
      await keepPending({ url, email: email.trim(), request, at: Date.now() });
      if (mode === 'email') setNote('Another email is on its way.');
      else switchTo('email');
    } catch (e) {
      setError(signInError(e, host, false));
    } finally {
      setBusy(null);
    }
  }

  async function submit() {
    if (mode === 'login' && !byPassword) return askForEmail();
    const errs: typeof fieldErr = {};
    if (mode === 'email') {
      if (code.replace(/\D/g, '').length !== 6) errs.first = 'Enter the 6 digits from the email.';
    } else if (mode === 'code') {
      if (!code.trim()) errs.first = 'Enter the code.';
      if (byPassword && password && password.length < 10)
        errs.password = 'Use at least 10 characters.';
    } else {
      if (!email.trim()) errs.first = 'Enter your email.';
      if (!password) errs.password = 'Enter your password.';
    }
    setFieldErr(errs);
    if (errs.first || errs.password) return;
    setError(null);
    setNote(null);
    setInvitation(null);
    setBusy('sign-in');
    try {
      if (mode === 'email' && pending) await signInWithEmailCode(url, pending.request, code);
      else if (mode === 'code')
        await signInWithCode(url, code, (byPassword && password) || undefined);
      else await signIn(url, email, password);
      await keepPending(null);
      // Drop connect + sign-in from the stack so Back on Library leaves the app.
      if (router.canDismiss()) router.dismissAll();
      router.replace('/library');
    } catch (e) {
      if (e instanceof ApiError && e.code === 'is_invitation')
        setInvitation(code.slice(code.indexOf('#') + 1).trim());
      else setError(signInError(e, host, mode === 'login'));
      // (They may have been turned off since this screen was opened.)
      if (e instanceof ApiError && e.code === 'passwords_off') void status.refetch();
    } finally {
      setBusy(null);
    }
  }

  function switchTo(to: Mode) {
    setMode(to);
    setCode('');
    setPassword('');
    setFieldErr({});
    setError(null);
    setInvitation(null);
    setNote(null);
  }

  if (!url) return <Redirect href="/connect" />;
  const typesCode = mode !== 'login';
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
          {{ login: 'Sign in', code: 'Use a one-time code', email: 'Check your email' }[mode]}
        </Text>
        <Text muted className="mt-2">
          {serverName && serverName !== host ? `${serverName} · ${host}` : host}
        </Text>

        {mode === 'code' ? (
          <Text muted className="mt-4">
            For when you can’t sign in otherwise. Whoever runs this server can make one for you.
            {byEmail ? ' You can also paste the link from an email here.' : ''}
          </Text>
        ) : mode === 'email' ? (
          <Text muted className="mt-4">
            A code is on its way to {pending?.email}, if that’s the address you use here.
          </Text>
        ) : null}

        <View className="mt-8 gap-5">
          <TextField
            key={mode}
            label={{ login: 'Email', code: 'Code', email: '6-digit code' }[mode]}
            value={typesCode ? code : email}
            onChangeText={(t) => {
              if (typesCode) setCode(t);
              else setEmail(t);
              setFieldErr((f) => ({ ...f, first: undefined }));
            }}
            // For a one-time code: letters and digits, and no suggestions, which would change what was typed.
            keyboardType={
              { login: 'email-address', code: 'visible-password', email: 'number-pad' }[
                mode
              ] as 'number-pad'
            }
            inputMode={mode === 'email' ? 'numeric' : undefined}
            autoCapitalize={mode === 'code' ? 'characters' : 'none'}
            autoCorrect={false}
            autoComplete={typesCode ? 'one-time-code' : 'email'}
            textContentType={typesCode ? 'oneTimeCode' : 'username'}
            hint={
              mode === 'email'
                ? (note ?? 'It works for 15 minutes. If nothing arrives, look in your spam folder.')
                : undefined
            }
            returnKeyType={passwordShown ? 'next' : 'go'}
            onSubmitEditing={() => (passwordShown ? pwRef.current?.focus() : void submit())}
            submitBehavior="submit"
            error={fieldErr.first}
            editable={!busy}
          />
          {passwordShown ? (
            <TextField
              key={mode === 'code' ? 'new-password' : 'password'}
              ref={pwRef}
              label={mode === 'code' ? 'New password, if you want one' : 'Password'}
              hint={
                mode === 'code'
                  ? 'At least 10 characters. It signs out your other devices.'
                  : undefined
              }
              value={password}
              onChangeText={(t) => {
                setPassword(t);
                setFieldErr((f) => ({ ...f, password: undefined }));
              }}
              secureTextEntry
              revealable
              autoCapitalize="none"
              autoCorrect={false}
              autoComplete={mode === 'code' ? 'new-password' : 'current-password'}
              textContentType={mode === 'code' ? 'newPassword' : 'password'}
              returnKeyType="go"
              onSubmitEditing={submit}
              error={fieldErr.password}
              editable={!busy}
            />
          ) : null}
          {invitation ? (
            <View className="gap-1 rounded-lg bg-tonal p-4" accessibilityLiveRegion="polite">
              <Text variant="heading">This is an invitation</Text>
              <Text muted>
                Accept it in the browser, where you make your account. Then come back here: the page
                gives you a code to sign in with.
              </Text>
              <View className="mt-3 flex-row">
                <Button
                  label="Open in browser"
                  variant="primary"
                  onPress={() =>
                    void Linking.openURL(`${url}/invite#${encodeURIComponent(invitation)}`)
                  }
                />
              </View>
            </View>
          ) : null}
          {error ? (
            <View className="rounded-md bg-surface-2 px-4 py-3" accessibilityLiveRegion="polite">
              <Text variant="caption" tone="danger">
                {error}
              </Text>
            </View>
          ) : null}
          <Button
            label={mode === 'login' && !byPassword ? 'Email me a code' : 'Sign in'}
            variant="primary"
            block
            loading={busy === 'sign-in' || (busy === 'email' && mode === 'login' && !byPassword)}
            disabled={!!busy}
            onPress={() => void submit()}
          />
          <View>
            {mode === 'login' && byPassword && byEmail ? (
              <Button
                label="Email me a code instead"
                variant="text"
                block
                disabled={!!busy}
                onPress={() => void askForEmail()}
              />
            ) : null}
            {mode === 'email' ? (
              <Button
                label="Send another email"
                variant="text"
                block
                disabled={!!busy}
                onPress={() => void askForEmail()}
              />
            ) : null}
            <Button
              label={
                { login: 'Use a one-time code', code: 'Sign in another way', email: 'Go back' }[
                  mode
                ]
              }
              variant="text"
              block
              disabled={!!busy}
              onPress={() => {
                if (mode === 'email') void keepPending(null);
                switchTo(mode === 'login' ? 'code' : 'login');
              }}
            />
          </View>
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}
