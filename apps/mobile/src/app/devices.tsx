import type { Device } from '@carrel/client';
import { ApiError } from '@carrel/client';
import { useQueryClient } from '@tanstack/react-query';
import { router } from 'expo-router';
import { useRef, useState, type ComponentRef } from 'react';
import { ActivityIndicator, Alert, ScrollView, View, type TextInput } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useDevices, useQueryKey } from '@/api/queries';
import { Button } from '@/components/Button';
import { GroupLabel, ListRow } from '@/components/ListRow';
import { TopBar } from '@/components/Screen';
import { Sheet } from '@/components/Sheet';
import { Text } from '@/components/Text';
import { TextField } from '@/components/TextField';
import { ago } from '@/lib/format';
import { useSession } from '@/session/SessionProvider';
import { useSnackbar } from '@/ui/Snackbar';

/** Settings → Devices and password: where you're signed in, signing out there, and a new password. */
export default function DevicesScreen() {
  const insets = useSafeAreaInsets();
  const { client } = useSession();
  const snack = useSnackbar();
  const qc = useQueryClient();
  const key = useQueryKey();
  const devices = useDevices();
  const [changing, setChanging] = useState(false);
  const items = devices.data?.items ?? [];
  const refresh = () => void qc.invalidateQueries({ queryKey: [key, 'devices'] });

  const signOut = (title: string, message: string, keep: string, act: () => Promise<string>) =>
    Alert.alert(title, message, [
      { text: keep, style: 'cancel' },
      {
        text: 'Sign out',
        style: 'destructive',
        onPress: () =>
          void act()
            .then(
              (done) => snack.show(done),
              (e) =>
                snack.show(e instanceof Error ? e.message : 'Something went wrong. Try again.'),
            )
            .then(refresh),
      },
    ]);
  const signOutOne = (d: Device) =>
    signOut(`Sign out ${d.name}?`, 'You’ll have to sign in there again.', 'Keep it', async () => {
      await client.signOutDevice(d.id);
      return `Signed out ${d.name}.`;
    });
  const signOutOthers = () =>
    signOut(
      'Sign out your other devices?',
      'You’ll have to sign in on them again. AI agents you connected stay connected.',
      'Keep them',
      async () => {
        await client.signOutOthers();
        return 'Signed out your other devices.';
      },
    );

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
                  <Button label="Sign out the others" size="sm" onPress={signOutOthers} />
                </View>
              </>
            ) : null}

            <GroupLabel>Password</GroupLabel>
            <Text variant="caption" muted className="px-4">
              A new password signs out your other devices.
            </Text>
            <View className="flex-row px-4 pt-3">
              <Button label="Change password" size="sm" onPress={() => setChanging(true)} />
            </View>
          </>
        )}
      </ScrollView>
      <PasswordSheet
        visible={changing}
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

function PasswordSheet({
  visible,
  onClose,
  onChanged,
}: {
  visible: boolean;
  onClose: () => void;
  onChanged: () => void;
}) {
  const { client } = useSession();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [err, setErr] = useState<{ current?: string; next?: string }>({});
  const [busy, setBusy] = useState(false);
  const nextRef = useRef<ComponentRef<typeof TextInput>>(null);

  const clear = () => {
    setCurrent('');
    setNext('');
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
      await client.changePassword({ currentPassword: current, newPassword: next });
      clear();
      onChanged();
    } catch (e) {
      const about = e instanceof ApiError && e.code === 'wrong_password' ? 'current' : 'next';
      setErr({ [about]: e instanceof Error ? e.message : 'Something went wrong. Try again.' });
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
    </Sheet>
  );
}
