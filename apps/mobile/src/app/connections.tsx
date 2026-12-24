import {
  connectedBy,
  connectHint,
  detailsLabel,
  scopeDetail,
  scopeLabel,
  type AccessToken,
  type CreateAccessTokenResponse,
  type TokenActivityItem,
  type TokenScope,
} from '@carrel/client';
import { useQueryClient } from '@tanstack/react-query';
import { router } from 'expo-router';
import { useState } from 'react';
import { ActivityIndicator, Alert, ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import {
  useAccessTokens,
  useConnections,
  useMe,
  useQueryKey,
  useTokenActivity,
} from '@/api/queries';
import { Button } from '@/components/Button';
import { Code } from '@/components/Code';
import { Icon } from '@/components/Icon';
import { GroupLabel, ListRow } from '@/components/ListRow';
import { TopBar } from '@/components/Screen';
import { Sheet } from '@/components/Sheet';
import { Text } from '@/components/Text';
import { TextField } from '@/components/TextField';
import { ago } from '@/lib/format';
import { useSession } from '@/session/SessionProvider';
import { useTheme } from '@/theme/ThemeProvider';
import { useSnackbar } from '@/ui/Snackbar';

const SCOPES: TokenScope[] = ['write', 'read'];

function usedLine(t: AccessToken): string {
  if (!t.lastUsedAt) return 'not used yet';
  const by = t.kind !== 'app' && t.lastClient ? ` by ${t.lastClient}` : '';
  return `used ${ago(t.lastUsedAt)}${by}`;
}

/** Settings → Connections: the MCP address, signed-in apps, access tokens, and what agents changed. */
export default function ConnectionsScreen() {
  const insets = useSafeAreaInsets();
  const { colors } = useTheme();
  const { client } = useSession();
  const snack = useSnackbar();
  const qc = useQueryClient();
  const key = useQueryKey();
  const info = useConnections();
  const tokens = useAccessTokens();
  const activity = useTokenActivity();
  // (While it isn't known, say it: too much is better than too little here.)
  const runsServer = (useMe().data?.user.role ?? 'owner') === 'owner';
  /** A change whose lines after the first say what it takes to undo it: the books of a deleted shelf, or which went to the trash. */
  const [details, setDetails] = useState<TokenActivityItem | null>(null);
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [scope, setScope] = useState<TokenScope>('write');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [made, setMade] = useState<CreateAccessTokenResponse | null>(null);

  const mcpUrl = info.data?.mcpUrl ?? '';
  const apps = tokens.data?.items.filter((t) => t.kind === 'app') ?? [];
  const items = tokens.data?.items.filter((t) => t.kind !== 'app') ?? [];
  const refresh = () => qc.invalidateQueries({ queryKey: [key, 'connections'] });
  const failed = (e: unknown) =>
    snack.show(e instanceof Error ? e.message : 'Something went wrong. Try again.');

  const openNew = () => {
    setName('');
    setScope('write');
    setErr(null);
    setMade(null);
    setOpen(true);
  };
  const close = () => {
    setOpen(false);
    setMade(null);
  };
  const create = async () => {
    if (!name.trim()) return setErr('Give the token a name.');
    setBusy(true);
    try {
      setMade(await client.createAccessToken({ name: name.trim(), scope }));
      void refresh();
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Couldn’t make the token. Try again.');
    } finally {
      setBusy(false);
    }
  };
  const revoke = (t: AccessToken) => {
    const app = t.kind === 'app';
    Alert.alert(
      app ? `Disconnect ${t.name}?` : `Revoke “${t.name}”?`,
      `${app ? 'It loses' : 'Agents using it lose'} access right away. The cards and notes they made stay.`,
      [
        { text: 'Keep it', style: 'cancel' },
        {
          text: app ? 'Disconnect' : 'Revoke',
          style: 'destructive',
          onPress: () =>
            void client
              .revokeAccessToken(t.id)
              .then(refresh)
              .then(() => snack.show(app ? `Disconnected ${t.name}.` : `Revoked “${t.name}”.`))
              .catch(failed),
        },
      ],
    );
  };
  const loadError = info.error ?? tokens.error;
  const signIn = !!info.data?.signIn;
  const changes = activity.data?.items ?? [];
  return (
    <View className="flex-1 bg-bg">
      <TopBar title="Connections" onBack={() => router.back()} />
      <ScrollView contentContainerStyle={{ paddingBottom: insets.bottom + 32 }}>
        <Text muted className="px-4 pt-2">
          Let an AI agent you already use look things up in your library, make flashcards, write
          notes and look after your books.
        </Text>

        {loadError ? (
          <View className="gap-3 px-4 pt-6">
            <Text tone="danger">
              {'status' in loadError && loadError.status === 404
                ? 'Your server needs an update before agents can connect.'
                : loadError.message}
            </Text>
          </View>
        ) : !info.data || !tokens.data ? (
          <ActivityIndicator className="pt-10" />
        ) : (
          <>
            <GroupLabel>MCP address</GroupLabel>
            <View className="gap-3 px-4">
              <Code label="the MCP address">{mcpUrl}</Code>
              <Text variant="caption" muted>
                {connectHint(signIn)}
              </Text>
            </View>

            {apps.length ? <GroupLabel>Connected</GroupLabel> : null}
            {apps.map((t) => (
              <ListRow
                key={t.id}
                title={t.name}
                caption={`${connectedBy(t.kind)} · ${scopeLabel(t.scope)} · ${usedLine(t)}`}
                trailing={
                  <Text variant="caption" tone="danger">
                    Disconnect
                  </Text>
                }
                onPress={() => revoke(t)}
              />
            ))}

            <GroupLabel>Access tokens</GroupLabel>
            <Text variant="caption" muted className="px-4 pb-1">
              For scripts, and for agents that can’t sign in.
            </Text>
            {items.map((t) => (
              <ListRow
                key={t.id}
                title={t.name}
                caption={`${connectedBy(t.kind)} · ${scopeLabel(t.scope)} · ${usedLine(t)}`}
                trailing={
                  <Text variant="caption" tone="danger">
                    Revoke
                  </Text>
                }
                onPress={() => revoke(t)}
              />
            ))}
            <View className="flex-row px-4 pt-2">
              <Button label="New token" icon="plus" size="sm" onPress={openNew} />
            </View>

            {changes.length ? <GroupLabel>Recent changes</GroupLabel> : null}
            {changes.slice(0, 30).map((a) => (
              <ListRow
                key={a.id}
                title={a.summary.split('\n')[0]!}
                caption={[a.bookTitle, a.client ?? a.tokenName, ago(a.createdAt)]
                  .filter(Boolean)
                  .join(' · ')}
                onPress={
                  a.bookId && a.bookTitle
                    ? () => router.push({ pathname: '/book/[id]', params: { id: a.bookId! } })
                    : a.summary.includes('\n')
                      ? () => setDetails(a)
                      : undefined
                }
              />
            ))}
          </>
        )}
      </ScrollView>

      <Sheet
        visible={details !== null}
        onClose={() => setDetails(null)}
        title={details ? detailsLabel(details.tool) : ''}
        note={details?.summary.split('\n')[0]}
      >
        <ScrollView style={{ maxHeight: 420 }} contentContainerClassName="gap-3 px-6">
          {details?.summary
            .split('\n')
            .slice(1)
            .map((b, i) => (
              <Text key={i}>{b}</Text>
            ))}
        </ScrollView>
      </Sheet>

      <Sheet
        visible={open}
        onClose={close}
        title={made ? `“${made.item.name}” is ready` : 'New access token'}
        note={
          made
            ? 'Save the token now. Carrel can’t show it again. Use it as a bearer token with the MCP address.'
            : undefined
        }
        closeButton={false}
        footer={
          made ? (
            <>
              <View className="flex-1" />
              <Button label="Done" variant="primary" onPress={close} />
            </>
          ) : (
            <>
              <View className="flex-1" />
              <Button label="Cancel" onPress={close} />
              <Button
                label="Make token"
                variant="primary"
                loading={busy}
                onPress={() => void create()}
              />
            </>
          )
        }
      >
        {made ? (
          <ScrollView style={{ maxHeight: 420 }} contentContainerClassName="gap-4 px-6">
            <Code label="the token">{made.token}</Code>
          </ScrollView>
        ) : (
          <ScrollView
            style={{ maxHeight: 420 }}
            contentContainerClassName="gap-3"
            keyboardShouldPersistTaps="handled"
          >
            <View className="px-6">
              <TextField
                label="Name"
                value={name}
                placeholder="Script on my laptop"
                onChangeText={(t) => {
                  setName(t);
                  setErr(null);
                }}
                autoFocus
                maxLength={100}
                returnKeyType="done"
                onSubmitEditing={() => void create()}
                error={err}
              />
            </View>
            <View accessibilityRole="radiogroup">
              {SCOPES.map((s) => (
                <ListRow
                  key={s}
                  inset={24}
                  title={scopeLabel(s)}
                  caption={
                    <Text variant="caption" muted>
                      {scopeDetail(s, runsServer)}
                    </Text>
                  }
                  trailing={
                    scope === s ? <Icon name="check" size={22} color={colors.primary} /> : undefined
                  }
                  accessibilityRole="radio"
                  accessibilityState={{ checked: scope === s }}
                  onPress={() => setScope(s)}
                />
              ))}
            </View>
          </ScrollView>
        )}
      </Sheet>
    </View>
  );
}
