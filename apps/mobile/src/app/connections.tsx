import {
  connectedBy,
  connectHint,
  scopeDetail,
  scopeLabel,
  type AccessToken,
  type CreateAccessTokenResponse,
  type TokenScope,
} from '@carrel/client';
import { useQueryClient } from '@tanstack/react-query';
import { router } from 'expo-router';
import { useState } from 'react';
import { ActivityIndicator, Alert, Clipboard, ScrollView, Share, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import {
  useAccessTokens,
  useConnections,
  useQueryKey,
  useSettings,
  useTokenActivity,
} from '@/api/queries';
import { Button, IconButton } from '@/components/Button';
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

/**
 * An address or token, with Copy and Share (the agent is often on another computer). The clipboard is
 * React Native's own: marked for removal, but already in the app, so this needs no new APK.
 */
function Code({ label, children }: { label: string; children: string }) {
  const [copied, setCopied] = useState(false);
  const copy = () => {
    Clipboard.setString(children);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };
  return (
    <View className="flex-row items-center rounded-md bg-surface-2 py-1 pl-4 pr-1">
      <Text
        variant="caption"
        selectable
        className="flex-1 py-2"
        style={{ fontFamily: 'monospace' }}
      >
        {children}
      </Text>
      <IconButton
        icon="share"
        label={`Share ${label}`}
        onPress={() => void Share.share({ message: children }).catch(() => {})}
      />
      <IconButton
        icon={copied ? 'check' : 'copy'}
        label={copied ? 'Copied' : `Copy ${label}`}
        onPress={copy}
      />
    </View>
  );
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
  const settings = useSettings();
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
  const removeOldKey = () =>
    Alert.alert('Remove the saved OpenRouter key?', 'Nothing uses it now.', [
      { text: 'Keep it', style: 'cancel' },
      {
        text: 'Remove',
        style: 'destructive',
        onPress: () =>
          void client
            .deleteAiKey()
            .then(() => qc.invalidateQueries({ queryKey: [key, 'settings'] }))
            .then(() => snack.show('Key removed.'))
            .catch(failed),
      },
    ]);

  const loadError = info.error ?? tokens.error;
  const signIn = !!info.data?.signIn;
  const changes = activity.data?.items ?? [];
  return (
    <View className="flex-1 bg-bg">
      <TopBar title="Connections" onBack={() => router.back()} />
      <ScrollView contentContainerStyle={{ paddingBottom: insets.bottom + 32 }}>
        <Text muted className="px-4 pt-2">
          Let an AI agent you already use look things up in your library, make flashcards and write
          notes.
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
                title={a.summary}
                caption={[a.bookTitle, a.client ?? a.tokenName, ago(a.createdAt)]
                  .filter(Boolean)
                  .join(' · ')}
                onPress={
                  a.bookId && a.bookTitle
                    ? () => router.push({ pathname: '/book/[id]', params: { id: a.bookId! } })
                    : undefined
                }
              />
            ))}

            {settings.data?.openrouterKeySet ? (
              <>
                <GroupLabel>Saved OpenRouter key</GroupLabel>
                <ListRow
                  title={settings.data.openrouterKeyHint ?? 'Saved'}
                  caption="From when Carrel made audiobooks itself. Nothing uses it now."
                  trailing={
                    <Text variant="caption" tone="danger">
                      Remove
                    </Text>
                  }
                  onPress={removeOldKey}
                />
              </>
            ) : null}
          </>
        )}
      </ScrollView>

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
          <View className="gap-3">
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
                      {scopeDetail(s)}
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
          </View>
        )}
      </Sheet>
    </View>
  );
}
