import type { Invitation, OneTimeCode, PersonOnServer } from '@carrel/client';
import { ApiError, onlyTheirsLine } from '@carrel/client';
import { useQueryClient } from '@tanstack/react-query';
import { router } from 'expo-router';
import { useState } from 'react';
import { ActivityIndicator, Alert, RefreshControl, ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { usePeople, useQueryKey } from '@/api/queries';
import { Button } from '@/components/Button';
import { Code } from '@/components/Code';
import { Icon } from '@/components/Icon';
import { GroupLabel, ListRow } from '@/components/ListRow';
import { TopBar } from '@/components/Screen';
import { Sheet } from '@/components/Sheet';
import { SwitchVisual } from '@/components/Switch';
import { SheetAction } from '@/components/SheetAction';
import { Text } from '@/components/Text';
import { TextField } from '@/components/TextField';
import { ago, bytes, day } from '@/lib/format';
import { useSession } from '@/session/SessionProvider';
import { useTheme } from '@/theme/ThemeProvider';
import { useSnackbar } from '@/ui/Snackbar';

const messageOf = (e: unknown) =>
  e instanceof Error ? e.message : 'Something went wrong. Try again.';

/** Settings → People, for whoever runs the server: who has a library here, inviting them and removing them. */
export default function PeopleScreen() {
  const insets = useSafeAreaInsets();
  const { colors } = useTheme();
  const { client } = useSession();
  const snack = useSnackbar();
  const qc = useQueryClient();
  const key = useQueryKey();
  const data = usePeople();
  const [picked, setPicked] = useState<PersonOnServer | null>(null);
  const [helping, setHelping] = useState<PersonOnServer | null>(null);
  const [inviting, setInviting] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const refresh = () =>
    Promise.all(['people', 'sources'].map((k) => qc.invalidateQueries({ queryKey: [key, k] })));

  const { people = [], invitations = [], canSend = false } = data.data ?? {};
  const here = people.filter((p) => !p.removedAt);
  const gone = people.filter((p) => p.removedAt);

  const run = (act: () => Promise<unknown>, done: string) =>
    act()
      .then(() => snack.show(done))
      .catch((e: unknown) => snack.show(messageOf(e)))
      .then(refresh);

  const remove = (p: PersonOnServer) => {
    setPicked(null);
    const until = day(new Date(Date.now() + 30 * 86_400_000).toISOString());
    Alert.alert(
      `Remove ${p.name}?`,
      `They lose access now. On ${until}, their account and private books, places, notes and cards are permanently deleted. Their shared books become yours.${p.onlyTheirs ? `\n\n${onlyTheirsLine(p.name, p.onlyTheirs)}` : ''}`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Remove',
          style: 'destructive',
          onPress: () => void run(() => client.removePerson(p.id), `Removed ${p.name}.`),
        },
      ],
    );
  };
  const takeBack = (i: Invitation) =>
    Alert.alert(`Permanently delete invitation for ${i.name}?`, undefined, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: () =>
          void run(() => client.takeBackInvitation(i.id), `Deleted the invitation for ${i.name}.`),
      },
    ]);

  return (
    <View className="flex-1 bg-bg">
      <TopBar title="People" onBack={() => router.back()} />
      <ScrollView
        contentContainerStyle={{ paddingBottom: insets.bottom + 32 }}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => {
              setRefreshing(true);
              void refresh().finally(() => setRefreshing(false));
            }}
          />
        }
      >
        {data.error ? (
          <Text tone="danger" className="px-4 pt-6">
            {data.error.message}
          </Text>
        ) : !data.data ? (
          <ActivityIndicator className="pt-10" />
        ) : (
          <>
            {here.map((p) => {
              const you = p.role === 'owner';
              return (
                <ListRow
                  key={p.id}
                  tall
                  title={you ? `${p.name} (you, admin)` : p.name}
                  caption={
                    <View>
                      <Text variant="caption" muted numberOfLines={1}>
                        {p.email}
                      </Text>
                      <Text variant="caption" muted>
                        {p.lastSeenAt ? `Last active ${ago(p.lastSeenAt)}` : 'Not signed in'} ·{' '}
                        {bytes(p.sizeBytes)}
                      </Text>
                      {!you && canSend && !p.emailConfirmed ? (
                        <Text variant="caption" tone="warning">
                          Email not confirmed
                        </Text>
                      ) : null}
                    </View>
                  }
                  leading={<Icon name="person" size={22} color={colors['text-muted']} />}
                  trailing={
                    you ? undefined : <Icon name="more" size={22} color={colors['text-muted']} />
                  }
                  onPress={you ? undefined : () => setPicked(p)}
                />
              );
            })}
            <View className="flex-row px-4 pt-3">
              <Button label="Invite someone" size="sm" onPress={() => setInviting(true)} />
            </View>

            {invitations.length ? <GroupLabel>Invited</GroupLabel> : null}
            {invitations.map((i) => (
              <ListRow
                key={i.id}
                tall
                title={i.name}
                caption={[i.mailed ? `Sent to ${i.email}` : i.email, `Expires ${day(i.expiresAt)}`]
                  .filter(Boolean)
                  .join(' · ')}
                leading={<Icon name="mail" size={22} color={colors['text-muted']} />}
                trailing={
                  <Text variant="caption" tone="danger">
                    Delete
                  </Text>
                }
                onPress={() => takeBack(i)}
              />
            ))}

            {gone.length ? <GroupLabel>Removed</GroupLabel> : null}
            {gone.map((p) => {
              const kept = new Date(p.keptUntil!) > new Date();
              return (
                <ListRow
                  key={p.id}
                  tall
                  title={p.name}
                  caption={
                    kept
                      ? `Permanently deleted on ${day(p.keptUntil!)}`
                      : 'Pending permanent deletion'
                  }
                  leading={<Icon name="person" size={22} color={colors['text-muted']} />}
                  trailing={
                    kept ? (
                      <Button
                        label="Restore"
                        size="sm"
                        accessibilityLabel={`Restore ${p.name}`}
                        onPress={() =>
                          void run(() => client.bringBack(p.id), `Restored ${p.name}.`)
                        }
                      />
                    ) : undefined
                  }
                />
              );
            })}
          </>
        )}
      </ScrollView>

      <Sheet visible={!!picked} onClose={() => setPicked(null)} title={picked?.name ?? ''}>
        {picked ? (
          <View>
            {picked.askCarrelAllowed !== undefined && (
              <ListRow
                title="Ask Carrel"
                trailing={<SwitchVisual on={picked.askCarrelAllowed} />}
                accessibilityRole="switch"
                accessibilityState={{ checked: picked.askCarrelAllowed }}
                onPress={() => {
                  setPicked(null);
                  void client
                    .setAskCarrelAccess(picked.id, !picked.askCarrelAllowed)
                    .catch((e: unknown) => snack.show(messageOf(e)))
                    .then(refresh);
                }}
              />
            )}
            <SheetAction
              icon="key"
              label="Create sign-in link"
              onPress={() => {
                setHelping(picked);
                setPicked(null);
              }}
            />
            <SheetAction icon="trash" label="Remove" danger onPress={() => remove(picked)} />
          </View>
        ) : null}
      </Sheet>
      {inviting ? (
        <InviteSheet
          canSend={canSend}
          onClose={() => setInviting(false)}
          onInvited={() => void refresh()}
        />
      ) : null}
      {helping ? <HelpSheet person={helping} onClose={() => setHelping(null)} /> : null}
    </View>
  );
}

/** A link and the code in it, for someone else. Both are shown once. */
function CodeToPassOn({ made }: { made: OneTimeCode }) {
  return (
    <>
      <View className="gap-1">
        <Text variant="caption" muted>
          Link
        </Text>
        <Code label="the link">{made.link}</Code>
      </View>
      <View className="gap-1">
        <Text variant="caption" muted>
          Code
        </Text>
        <Code label="the code">{made.code}</Code>
      </View>
    </>
  );
}

/** Who it's for and how it gets there, and then the code and link, once. */
function InviteSheet({
  canSend,
  onClose,
  onInvited,
}: {
  canSend: boolean;
  onClose: () => void;
  onInvited: () => void;
}) {
  const { client } = useSession();
  const { colors } = useTheme();
  const snack = useSnackbar();
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [mail, setMail] = useState(canSend);
  const [errors, setErrors] = useState<{ name?: string; email?: string; form?: string }>({});
  const [busy, setBusy] = useState(false);
  const [made, setMade] = useState<OneTimeCode | null>(null);
  const emailNeeded = mail || !canSend;

  const submit = async () => {
    const address = email.trim();
    const errs: typeof errors = {};
    if (!name.trim()) errs.name = 'Enter a name.';
    if ((emailNeeded || address) && !/^\S+@\S+\.\S+$/.test(address))
      errs.email = 'Enter a valid email address.';
    setErrors(errs);
    if (errs.name || errs.email) return;
    setBusy(true);
    try {
      const { code } = await client.invite({
        name: name.trim(),
        ...(address ? { email: address } : {}),
        ...(mail ? { send: true } : {}),
      });
      onInvited();
      if (code) return setMade(code);
      snack.show(`Invitation sent to ${address}.`);
      onClose();
    } catch (e) {
      const aboutEmail =
        e instanceof ApiError &&
        ['email_taken', 'already_invited', 'email_needed'].includes(e.code);
      setErrors({ [aboutEmail ? 'email' : 'form']: messageOf(e) });
    } finally {
      setBusy(false);
    }
  };

  if (made)
    return (
      <Sheet
        visible
        onClose={onClose}
        title={`Invitation for ${name.trim()}`}
        closeButton={false}
        footer={
          <>
            <View className="flex-1" />
            <Button label="Done" variant="primary" onPress={onClose} />
          </>
        }
      >
        <View className="gap-4 px-6">
          <Text>You can’t see these again. They work once, until {day(made.expiresAt)}.</Text>
          <CodeToPassOn made={made} />
        </View>
      </Sheet>
    );
  return (
    <Sheet
      visible
      onClose={onClose}
      title="Invite someone"
      closeButton={false}
      footer={
        <>
          <View className="flex-1" />
          <Button label="Cancel" onPress={onClose} />
          <Button
            label={mail ? 'Send' : 'Create link'}
            variant="primary"
            loading={busy}
            onPress={() => void submit()}
          />
        </>
      }
    >
      <ScrollView
        style={{ flexShrink: 1 }}
        keyboardShouldPersistTaps="handled"
        contentContainerClassName="gap-4"
      >
        <Text className="px-6">They can open shared books.</Text>
        <View className="px-6">
          <TextField
            label="Name"
            value={name}
            onChangeText={(t) => {
              setName(t);
              setErrors((e) => ({ ...e, name: undefined }));
            }}
            maxLength={200}
            autoComplete="off"
            error={errors.name}
          />
        </View>
        {canSend ? (
          <View accessibilityRole="radiogroup">
            {[true, false].map((by) => (
              <ListRow
                key={String(by)}
                inset={24}
                title={by ? 'Send by email' : 'Create a link'}
                trailing={
                  mail === by ? <Icon name="check" size={22} color={colors.primary} /> : undefined
                }
                accessibilityRole="radio"
                accessibilityState={{ checked: mail === by }}
                onPress={() => setMail(by)}
              />
            ))}
          </View>
        ) : null}
        <View className="px-6">
          <TextField
            label={emailNeeded ? 'Email address' : 'Email address (optional)'}
            value={email}
            onChangeText={(t) => {
              setEmail(t);
              setErrors((e) => ({ ...e, email: undefined }));
            }}
            keyboardType="email-address"
            autoCapitalize="none"
            autoCorrect={false}
            autoComplete="off"
            returnKeyType="done"
            onSubmitEditing={() => void submit()}
            error={errors.email}
          />
        </View>
        {errors.form ? (
          <Text variant="caption" tone="danger" className="px-6" accessibilityLiveRegion="polite">
            {errors.form}
          </Text>
        ) : null}
      </ScrollView>
    </Sheet>
  );
}

/** A way back in for someone who can't sign in. It says first that they will be told. */
function HelpSheet({ person: p, onClose }: { person: PersonOnServer; onClose: () => void }) {
  const { client } = useSession();
  const [made, setMade] = useState<OneTimeCode | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const make = async () => {
    setBusy(true);
    setError(null);
    try {
      setMade(await client.signInLinkFor(p.id));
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
      title={`Create sign-in link for ${p.name}?`}
      closeButton={false}
      footer={
        <>
          <View className="flex-1" />
          {made ? (
            <Button label="Done" variant="primary" onPress={onClose} />
          ) : (
            <>
              <Button label="Cancel" onPress={onClose} />
              <Button
                label="Create link"
                variant="primary"
                loading={busy}
                onPress={() => void make()}
              />
            </>
          )}
        </>
      }
    >
      {made ? (
        <View className="gap-4 px-6">
          <Text>You can’t see these again. They work once, for 24 hours.</Text>
          <CodeToPassOn made={made} />
        </View>
      ) : (
        <View className="gap-3 px-6">
          <Text>
            Anyone with the link or code can sign in as {p.name} and reset their password.
          </Text>
          {error ? (
            <Text variant="caption" tone="danger" accessibilityLiveRegion="polite">
              {error}
            </Text>
          ) : null}
        </View>
      )}
    </Sheet>
  );
}
