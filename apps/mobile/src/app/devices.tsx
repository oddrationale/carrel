import type { Device, SignInSettings } from '@carrel/client';
import { ApiError } from '@carrel/client';
import { useQueryClient } from '@tanstack/react-query';
import { router } from 'expo-router';
import { useRef, useState, type ComponentRef, type ReactNode } from 'react';
import { ActivityIndicator, Alert, ScrollView, View, type TextInput } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import {
  useDevices,
  usePeople,
  useQueryKey,
  useServerStatus,
  useSignInSettings,
} from '@/api/queries';
import { Button } from '@/components/Button';
import { Code } from '@/components/Code';
import { GroupLabel, ListRow } from '@/components/ListRow';
import { TopBar } from '@/components/Screen';
import { Sheet } from '@/components/Sheet';
import { SwitchVisual } from '@/components/Switch';
import { Text } from '@/components/Text';
import { TextField } from '@/components/TextField';
import { ago, namesOf } from '@/lib/format';
import { displayHost } from '@/lib/url';
import { useSession } from '@/session/SessionProvider';
import { useSnackbar } from '@/ui/Snackbar';

/** Settings → Devices and password: where you're signed in, signing out there, one's email, and passwords. */
export default function DevicesScreen() {
  const insets = useSafeAreaInsets();
  const { client, session } = useSession();
  const snack = useSnackbar();
  const people = usePeople();
  const qc = useQueryClient();
  const key = useQueryKey();
  const devices = useDevices();
  const signIn = useSignInSettings();
  const [changing, setChanging] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [emailing, setEmailing] = useState<'test' | 'change' | null>(null);
  const items = devices.data?.items ?? [];
  const settings = signIn.data;
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: [key, 'devices'] });
    void qc.invalidateQueries({ queryKey: [key, 'sign-in'] });
    void qc.invalidateQueries({ queryKey: [key, 'connections'] });
  };

  /** Asks first, then does it and says so. */
  const confirm = (
    title: string,
    message: string,
    [keep, go]: [string, string],
    act: () => Promise<string>,
  ) =>
    Alert.alert(title, message, [
      { text: keep, style: 'cancel' },
      { text: go, style: 'destructive', onPress: () => void run(act) },
    ]);
  const run = (act: () => Promise<string>) =>
    act()
      .then((done) => snack.show(done))
      .catch((e: unknown) => snack.show(messageOf(e)))
      .then(refresh);
  const signOutOne = (d: Device) =>
    confirm(
      `Sign out ${d.name}?`,
      'You’ll have to sign in there again.',
      ['Keep it', 'Sign out'],
      async () => {
        await client.signOutDevice(d.id);
        return `Signed out ${d.name}.`;
      },
    );
  const passwordsOff = async () => {
    // (Someone may have confirmed their address, or been invited, since.)
    const { data, error } = await people.refetch();
    if (error) return snack.show(messageOf(error));
    const without = (data?.people ?? []).filter((p) => !p.removedAt && !p.emailConfirmed);
    const one = without.length === 1;
    confirm(
      'Turn passwords off?',
      'Everyone on this server then signs in with a code by email. Devices that are signed in stay signed in.\n\n' +
        (without.length
          ? `${namesOf(without)} ${one ? 'hasn’t' : 'haven’t'} confirmed an address, so ${one ? 'they' : 'these people'} can’t sign in by email. They can confirm it now, in Settings under Devices and password. Afterwards you can still make them a link in Settings, under People.\n\n`
          : '') +
        'An Android app that hasn’t been updated yet only knows passwords. If it has to sign in, close it and open it again until it offers a code by email.\n\n' +
        'If email ever stops working, turn passwords on again here, or on the server with the command passwords-on. The command sign-in-link makes a link that signs you in.',
      ['Keep them', without.length ? 'Turn off anyway' : 'Turn off'],
      async () => {
        await client.turnPasswords(
          false,
          without.map((p) => p.id),
        );
        return 'Passwords are turned off.';
      },
    );
  };
  const passwordsOn = () =>
    run(async () => {
      await client.turnPasswords(true);
      return 'Passwords work again.';
    });

  return (
    <View className="flex-1 bg-bg">
      <TopBar title="Devices and password" onBack={() => router.back()} />
      <ScrollView contentContainerStyle={{ paddingBottom: insets.bottom + 32 }}>
        {devices.error ? (
          <Text tone="danger" className="px-4 pt-6">
            {devices.error.message}
          </Text>
        ) : !devices.data ? (
          <ActivityIndicator className="pt-10" />
        ) : (
          <>
            <GroupLabel>Signed in</GroupLabel>
            {items.map((d) => (
              <ListRow
                key={d.id}
                title={d.name}
                caption={`${d.current ? 'This phone' : `Used ${ago(d.lastUsedAt)}`} · signed in ${ago(d.signedInAt)}`}
                trailing={
                  d.current ? undefined : (
                    <Text variant="caption" tone="danger">
                      Sign out
                    </Text>
                  )
                }
                onPress={d.current ? undefined : () => signOutOne(d)}
              />
            ))}
            {items.length > 1 ? (
              <>
                <Text variant="caption" muted className="px-4 pt-2">
                  A device you don’t use for 90 days is signed out by itself.
                </Text>
                <View className="flex-row px-4 pt-3">
                  <Button label="Sign out the others" size="sm" onPress={() => setLeaving(true)} />
                </View>
              </>
            ) : null}

            {session ? <AnotherDevice host={displayHost(session.serverUrl)} /> : null}

            {settings && (settings.canSend || settings.problem) ? (
              <EmailGroup settings={settings} onSend={setEmailing} />
            ) : null}

            <GroupLabel>Password</GroupLabel>
            {(settings?.passwords ?? true) ? (
              <Note
                text={
                  settings
                    ? 'A new password signs out your other devices. AI agents stay connected, unless you disconnect them too.'
                    : 'A new password signs out your other devices. AI agents stay connected.'
                }
              >
                <Button label="Change password" size="sm" onPress={() => setChanging(true)} />
              </Note>
            ) : null}
            {settings ? (
              <PasswordsNote
                settings={settings}
                onOff={() => void passwordsOff()}
                onOn={passwordsOn}
              />
            ) : null}
          </>
        )}
      </ScrollView>
      <SignOutSheet
        visible={leaving}
        canDisconnect={!!settings}
        onClose={() => setLeaving(false)}
        onSignOut={(disconnectAgents) => {
          setLeaving(false);
          void run(async () => {
            await client.signOutOthers({ disconnectAgents });
            return 'Signed out your other devices.';
          });
        }}
      />
      {settings && emailing ? (
        <EmailSheet
          own={settings.email}
          change={emailing === 'change'}
          onClose={() => {
            setEmailing(null);
            refresh();
          }}
          onConfirmed={(done) => {
            setEmailing(null);
            refresh();
            snack.show(done);
          }}
        />
      ) : null}
      <PasswordSheet
        visible={changing}
        canDisconnect={!!settings}
        onClose={() => setChanging(false)}
        onChanged={() => {
          setChanging(false);
          refresh();
          snack.show('Password changed. Your other devices are signed out.');
        }}
      />
    </View>
  );
}

const messageOf = (e: unknown) =>
  e instanceof Error ? e.message : 'Something went wrong. Try again.';

/** Something to know, and buttons. */
function Note({ text, children }: { text: string; children?: ReactNode }) {
  return (
    <View className="gap-3 px-4 pb-4">
      <Text variant="caption" muted>
        {text}
      </Text>
      {children ? <View className="flex-row flex-wrap gap-3">{children}</View> : null}
    </View>
  );
}

/** A code for signing in on another device of one's own, made when it's asked for. */
function AnotherDevice({ host }: { host: string }) {
  const { client } = useSession();
  const status = useServerStatus();
  const [code, setCode] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if ((status.data?.apiLevel ?? 1) < 6) return null;
  const make = async () => {
    setBusy(true);
    setError(null);
    try {
      setCode((await client.codeForDevice()).code);
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <GroupLabel>Sign in another device</GroupLabel>
      <View className="gap-3 px-4 pb-4">
        <Text variant="caption" muted>
          Open Carrel there, choose “Use a one-time code”, and enter one that you make here. It’s at{' '}
          {host}.
        </Text>
        {code ? (
          <>
            <Code label="the code">{code}</Code>
            <Text variant="caption" muted>
              It works once, for 15 minutes, while this phone is signed in. Don’t pass it on: it
              opens your library.
            </Text>
          </>
        ) : null}
        {error ? (
          <Text variant="caption" tone="danger" accessibilityLiveRegion="polite">
            {error}
          </Text>
        ) : null}
        <Button
          label={code ? 'Make another' : 'Make a code'}
          size="sm"
          loading={busy}
          onPress={() => void make()}
        />
      </View>
    </>
  );
}

function EmailGroup({
  settings: s,
  onSend,
}: {
  settings: SignInSettings;
  onSend: (what: 'test' | 'change') => void;
}) {
  return (
    <>
      <GroupLabel>Email</GroupLabel>
      {s.problem ? (
        <Text variant="caption" tone="danger" className="px-4 pb-4">
          {s.problem}
        </Text>
      ) : null}
      {s.canSend ? (
        <>
          <Text className="px-4 pb-1">{s.email}</Text>
          <Note
            text={
              s.emailConfirmed
                ? 'You can sign in with a code sent to this address.'
                : 'Send a test email and enter its code. Then you can sign in with a code instead of your password.'
            }
          >
            <Button label="Send a test email" size="sm" onPress={() => onSend('test')} />
            <Button label="Change address" size="sm" onPress={() => onSend('change')} />
          </Note>
        </>
      ) : null}
    </>
  );
}

/** For whoever runs the server: passwords off, once signing in by email is known to work, and on again. */
function PasswordsNote({
  settings: s,
  onOff,
  onOn,
}: {
  settings: SignInSettings;
  onOff: () => void;
  onOn: () => void;
}) {
  if (s.passwordsOff)
    return (
      <Note
        text={
          s.passwords
            ? 'Passwords are turned off, but this server can’t send email now. Until it can, they work.'
            : 'Passwords are turned off. Everyone signs in with a code by email.'
        }
      >
        {s.owner ? <Button label="Turn them on" size="sm" onPress={onOn} /> : null}
      </Note>
    );
  if (!s.owner || !s.canSend) return null;
  if (!s.emailConfirmed)
    return (
      <Note text="You can turn passwords off for this server once a test email has arrived and you’ve signed in by email." />
    );
  if (!s.emailUsed)
    return (
      <Note text="You can turn passwords off for this server once you’ve signed in by email, here or on another device." />
    );
  return (
    <Note text="Signing in by email works, so this server can do without passwords.">
      <Button label="Turn passwords off" size="sm" onPress={onOff} />
    </Note>
  );
}

/** Agents have their own connection, so a new password or signing out elsewhere leaves them. */
function AgentsToo({ value, onChange }: { value: boolean; onChange: (v: boolean) => void }) {
  return (
    <ListRow
      inset={24}
      title="Disconnect agents too"
      caption="Claude and other agents and scripts then have to be connected again."
      trailing={<SwitchVisual on={value} />}
      accessibilityRole="switch"
      accessibilityState={{ checked: value }}
      onPress={() => onChange(!value)}
    />
  );
}

function SignOutSheet({
  visible,
  canDisconnect,
  onClose,
  onSignOut,
}: {
  visible: boolean;
  canDisconnect: boolean;
  onClose: () => void;
  onSignOut: (disconnectAgents: boolean) => void;
}) {
  const [agentsToo, setAgentsToo] = useState(false);
  const close = () => {
    setAgentsToo(false);
    onClose();
  };
  return (
    <Sheet
      visible={visible}
      onClose={close}
      title="Sign out your other devices?"
      closeButton={false}
      footer={
        <>
          <View className="flex-1" />
          <Button label="Keep them" onPress={close} />
          <Button
            label="Sign out"
            variant="primary"
            onPress={() => {
              setAgentsToo(false);
              onSignOut(agentsToo);
            }}
          />
        </>
      }
    >
      <Text className="px-6 pb-2">
        {canDisconnect
          ? 'You’ll have to sign in on them again. AI agents you connected stay connected, unless you choose otherwise.'
          : 'You’ll have to sign in on them again. AI agents you connected stay connected.'}
      </Text>
      {canDisconnect ? <AgentsToo value={agentsToo} onChange={setAgentsToo} /> : null}
    </Sheet>
  );
}

/** Sends a code to one's own address as a test, or to a new one, and takes it. */
function EmailSheet({
  own,
  change,
  onClose,
  onConfirmed,
}: {
  own: string;
  change: boolean;
  onClose: () => void;
  onConfirmed: (done: string) => void;
}) {
  const { client } = useSession();
  const [address, setAddress] = useState('');
  const [sent, setSent] = useState<{ to: string; request: string } | null>(null);
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const go = async () => {
    const to = (change ? address : own).trim();
    if (!sent && !/^\S+@\S+\.\S+$/.test(to))
      return setError('Enter an email address, like you@example.com.');
    if (sent && code.replace(/\D/g, '').length !== 6)
      return setError('Enter the 6 digits from the email.');
    setError(null);
    setBusy(true);
    try {
      if (sent) {
        await client.confirmEmail({ request: sent.request, code });
        onConfirmed(
          change ? 'Your address is changed.' : 'Email arrives. Your address is confirmed.',
        );
      } else {
        const { request } = await client.sendConfirmation({ email: to });
        setSent({ to, request });
      }
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet
      visible
      onClose={onClose}
      title={sent ? 'Check your email' : change ? 'Change your address' : 'Send a test email'}
      closeButton={false}
      footer={
        <>
          <View className="flex-1" />
          <Button label="Cancel" onPress={onClose} />
          <Button
            label={sent ? 'Confirm' : change ? 'Send a code' : 'Send it'}
            variant="primary"
            loading={busy}
            onPress={() => void go()}
          />
        </>
      }
    >
      <View className="gap-5 px-6">
        <Text>
          {sent
            ? `Enter the code that was sent to ${sent.to}. It works for 15 minutes.`
            : change
              ? 'A code goes to the new address. Nothing changes until you enter it here.'
              : `An email with a code goes to ${own}. Enter the code here to show that it arrived.`}
        </Text>
        {sent ? (
          <TextField
            key="code"
            label="6-digit code"
            value={code}
            onChangeText={setCode}
            keyboardType="number-pad"
            inputMode="numeric"
            autoComplete="one-time-code"
            textContentType="oneTimeCode"
            autoCorrect={false}
            autoFocus
            onSubmitEditing={() => void go()}
            submitBehavior="submit"
            error={error}
          />
        ) : change ? (
          <TextField
            key="address"
            label="New address"
            value={address}
            onChangeText={setAddress}
            keyboardType="email-address"
            autoCapitalize="none"
            autoCorrect={false}
            autoComplete="email"
            autoFocus
            onSubmitEditing={() => void go()}
            submitBehavior="submit"
            error={error}
          />
        ) : error ? (
          <Text variant="caption" tone="danger" accessibilityLiveRegion="polite">
            {error}
          </Text>
        ) : null}
      </View>
    </Sheet>
  );
}

function PasswordSheet({
  visible,
  canDisconnect,
  onClose,
  onChanged,
}: {
  visible: boolean;
  /** The server can disconnect agents along with it (level 4). */
  canDisconnect: boolean;
  onClose: () => void;
  onChanged: () => void;
}) {
  const { client } = useSession();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [agentsToo, setAgentsToo] = useState(false);
  const [err, setErr] = useState<{ current?: string; next?: string }>({});
  const [busy, setBusy] = useState(false);
  const nextRef = useRef<ComponentRef<typeof TextInput>>(null);

  const clear = () => {
    setCurrent('');
    setNext('');
    setAgentsToo(false);
    setErr({});
  };
  const save = async () => {
    const errs: typeof err = {};
    if (!current) errs.current = 'Enter your current password.';
    if (next.length < 10) errs.next = 'Use at least 10 characters.';
    setErr(errs);
    if (errs.current || errs.next) return;
    setBusy(true);
    try {
      await client.changePassword({
        currentPassword: current,
        newPassword: next,
        disconnectAgents: agentsToo || undefined,
      });
      clear();
      onChanged();
    } catch (e) {
      const about = e instanceof ApiError && e.code === 'wrong_password' ? 'current' : 'next';
      setErr({ [about]: messageOf(e) });
    } finally {
      setBusy(false);
    }
  };
  const close = () => {
    clear();
    onClose();
  };

  return (
    <Sheet
      visible={visible}
      onClose={close}
      title="Change password"
      closeButton={false}
      footer={
        <>
          <View className="flex-1" />
          <Button label="Cancel" onPress={close} />
          <Button
            label="Change password"
            variant="primary"
            loading={busy}
            onPress={() => void save()}
          />
        </>
      }
    >
      <View className="gap-5 px-6">
        <TextField
          label="Current password"
          value={current}
          onChangeText={(t) => {
            setCurrent(t);
            setErr((e) => ({ ...e, current: undefined }));
          }}
          secureTextEntry
          revealable
          autoCapitalize="none"
          autoCorrect={false}
          autoComplete="current-password"
          textContentType="password"
          autoFocus
          returnKeyType="next"
          onSubmitEditing={() => nextRef.current?.focus()}
          submitBehavior="submit"
          error={err.current}
        />
        <TextField
          ref={nextRef}
          label="New password"
          value={next}
          onChangeText={(t) => {
            setNext(t);
            setErr((e) => ({ ...e, next: undefined }));
          }}
          secureTextEntry
          revealable
          autoCapitalize="none"
          autoCorrect={false}
          autoComplete="new-password"
          textContentType="newPassword"
          returnKeyType="done"
          onSubmitEditing={() => void save()}
          hint="At least 10 characters."
          error={err.next}
        />
      </View>
      {canDisconnect ? <AgentsToo value={agentsToo} onChange={setAgentsToo} /> : null}
    </Sheet>
  );
}
