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
    confirm(`Sign out ${d.name}?`, '', ['Cancel', 'Sign out'], async () => {
      await client.signOutDevice(d.id);
      return `Signed out ${d.name}.`;
    });
  const passwordsOff = async () => {
    // (Someone may have confirmed their address, or been invited, since.)
    const { data, error } = await people.refetch();
    if (error) return snack.show(messageOf(error));
    const without = (data?.people ?? []).filter((p) => !p.removedAt && !p.emailConfirmed);
    confirm(
      'Turn off passwords?',
      'Everyone on this server will sign in with a code by email. Nobody is signed out now.\n\n' +
        (without.length
          ? `${namesOf(without)} can’t sign in: no confirmed email address. Ask them to confirm it first in Settings → Devices and password. You can also create a sign-in link for them in Settings → People.\n\n`
          : '') +
        'Old Android apps need a password to sign in. To update, close and reopen the app.\n\n' +
        'If email stops working, turn passwords on here, or run passwords-on on the server.',
      ['Cancel', without.length ? 'Turn off anyway' : 'Turn off'],
      async () => {
        await client.turnPasswords(
          false,
          without.map((p) => p.id),
        );
        return 'Passwords turned off.';
      },
    );
  };
  const passwordsOn = () =>
    run(async () => {
      await client.turnPasswords(true);
      return 'Passwords turned on.';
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
                caption={`${d.current ? 'This phone' : `Used ${ago(d.lastUsedAt)}`} · Signed in ${ago(d.signedInAt)}`}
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
                  Devices are signed out after 90 days without use.
                </Text>
                <View className="flex-row px-4 pt-3">
                  <Button label="Sign out others" size="sm" onPress={() => setLeaving(true)} />
                </View>
              </>
            ) : null}

            {session ? <AnotherDevice host={displayHost(session.serverUrl)} /> : null}

            {settings && (settings.canSend || settings.problem) ? (
              <EmailGroup settings={settings} onSend={setEmailing} />
            ) : null}

            <GroupLabel>Password</GroupLabel>
            {(settings?.passwords ?? true) ? (
              <Note text="Signs out your other devices.">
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
            return 'Signed out other devices.';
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
          snack.show('Password changed. Signed out other devices.');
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
          On the other device, open {host}, choose “Use a one-time code” and enter the code.
        </Text>
        {code ? (
          <>
            <Code label="the code">{code}</Code>
            <Text variant="caption" muted>
              Works once, for 15 minutes. Don’t share it.
            </Text>
          </>
        ) : null}
        {error ? (
          <Text variant="caption" tone="danger" accessibilityLiveRegion="polite">
            {error}
          </Text>
        ) : null}
        <Button
          label={code ? 'New code' : 'Create code'}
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
                ? 'Confirmed. You can sign in with a code by email.'
                : 'Not confirmed. Send a test email to sign in by email.'
            }
          >
            <Button label="Send test email" size="sm" onPress={() => onSend('test')} />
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
            ? 'Passwords are off, but they work until this server can send email again.'
            : 'Passwords are off. Everyone signs in with a code by email.'
        }
      >
        {s.owner ? <Button label="Turn on" size="sm" onPress={onOn} /> : null}
      </Note>
    );
  if (!s.owner || !s.canSend) return null;
  if (!s.emailConfirmed)
    return (
      <Note text="To turn off passwords for this server, confirm your email address and sign in by email once." />
    );
  if (!s.emailUsed)
    return <Note text="To turn off passwords for this server, sign in by email once." />;
  return (
    <Note text="Everyone can sign in with a code by email instead.">
      <Button label="Turn off passwords" size="sm" onPress={onOff} />
    </Note>
  );
}

/** Agents have their own connection, so a new password or signing out elsewhere leaves them. */
function AgentsToo({ value, onChange }: { value: boolean; onChange: (v: boolean) => void }) {
  return (
    <ListRow
      inset={24}
      title="Also disconnect agents"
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
      title="Sign out other devices?"
      closeButton={false}
      footer={
        <>
          <View className="flex-1" />
          <Button label="Cancel" onPress={close} />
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
    if (!sent && !/^\S+@\S+\.\S+$/.test(to)) return setError('Enter a valid email address.');
    if (sent && code.replace(/\D/g, '').length !== 6) return setError('Enter the 6-digit code.');
    setError(null);
    setBusy(true);
    try {
      if (sent) {
        await client.confirmEmail({ request: sent.request, code });
        onConfirmed(change ? 'Address changed.' : 'Address confirmed.');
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
      title={sent ? 'Check your email' : change ? 'Change address' : 'Send test email'}
      closeButton={false}
      footer={
        <>
          <View className="flex-1" />
          <Button label="Cancel" onPress={onClose} />
          <Button
            label={sent ? 'Confirm' : change ? 'Send code' : 'Send'}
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
            ? `Enter the code sent to ${sent.to}. It works for 15 minutes.`
            : change
              ? 'We’ll send a code to the new address.'
              : `We’ll send a code to ${own}.`}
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
