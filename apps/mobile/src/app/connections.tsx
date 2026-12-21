import {
  agentSetups,
  scopeLabel,
  TOKEN_PLACEHOLDER,
  type AccessToken,
  type AgentId,
  type CreateAccessTokenResponse,
  type TokenScope,
} from '@carrel/client';
import { useQueryClient } from '@tanstack/react-query';
import { router } from 'expo-router';
import { useState } from 'react';
import { ActivityIndicator, Alert, Pressable, ScrollView, Share, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import {
  useAccessTokens,
  useConnections,
  useQueryKey,
  useSettings,
  useTokenActivity,
} from '@/api/queries';
import { Button } from '@/components/Button';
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

const SCOPES: { value: TokenScope; detail: string }[] = [
  {
    value: 'write',
    detail:
      'Also add flashcards, notes, shelves and audio. It can’t delete books, change settings or make tokens.',
  },
  { value: 'read', detail: 'Look things up in your books, notes, shelves and cards.' },
];

function usedLine(t: AccessToken): string {
  if (!t.lastUsedAt) return 'not used yet';
  return `used ${ago(t.lastUsedAt)}${t.lastClient ? ` by ${t.lastClient}` : ''}`;
}

/** Selectable text (the agent runs on a computer, so the way out of the phone is Share). */
function Code({ children }: { children: string }) {
  return (
    <View className="rounded-md bg-surface-2 px-4 py-3">
      <Text variant="caption" selectable style={{ fontFamily: 'monospace' }}>
        {children}
      </Text>
    </View>
  );
}

function share(message: string) {
  void Share.share({ message }).catch(() => {});
}

/** The steps for one agent, with a switch between them. */
function Setup({ mcpUrl, token }: { mcpUrl: string; token?: string }) {
  const { colors } = useTheme();
  const [agent, setAgent] = useState<AgentId>('claude');
  const setups = agentSetups(mcpUrl, token);
  const setup = setups.find((s) => s.id === agent)!;
  return (
    <View className="gap-3">
      <View className="flex-row rounded-full bg-surface-2 p-1" accessibilityRole="radiogroup">
        {setups.map((s) => (
          <Pressable
            key={s.id}
            accessibilityRole="radio"
            accessibilityState={{ checked: s.id === agent }}
            onPress={() => setAgent(s.id)}
            className="min-h-11 flex-1 items-center justify-center rounded-full"
            style={s.id === agent ? { backgroundColor: colors.tonal } : undefined}
          >
            <Text variant="caption" tone={s.id === agent ? 'primary' : 'default'}>
              {s.name}
            </Text>
          </Pressable>
        ))}
      </View>
      {setup.steps.map((s) => (
        <View key={s.text} className="gap-2">
          <Text variant="caption" muted>
            {s.text}
          </Text>
          {s.code ? <Code>{s.code}</Code> : null}
        </View>
      ))}
      <View className="flex-row">
        <Button
          label="Send to my computer"
          size="sm"
          onPress={() => share(setup.steps.map((s) => s.code ?? s.text).join('\n\n'))}
        />
      </View>
    </View>
  );
}

/** Settings → Connections: access tokens for agents, how to connect one, and what they changed. */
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
  const items = tokens.data?.items ?? [];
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
  const revoke = (t: AccessToken) =>
    Alert.alert(
      `Revoke “${t.name}”?`,
      'Agents using it lose access right away. The cards and notes they made stay.',
      [
        { text: 'Keep it', style: 'cancel' },
        {
          text: 'Revoke',
          style: 'destructive',
          onPress: () =>
            void client
              .revokeAccessToken(t.id)
              .then(refresh)
              .then(() => snack.show(`Revoked “${t.name}”.`))
              .catch(failed),
        },
      ],
    );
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
  return (
    <View className="flex-1 bg-bg">
      <TopBar title="Connections" onBack={() => router.back()} />
      <ScrollView contentContainerStyle={{ paddingBottom: insets.bottom + 32 }}>
        <Text muted className="px-4 pt-2">
          Connect an AI agent you already use, such as Claude Code or Codex. It can look things up
          in your library, make flashcards and write notes. The agent runs on your own account with
          its maker; Carrel itself never calls an AI service.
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
            <GroupLabel>Access tokens</GroupLabel>
            {items.length === 0 ? (
              <Text variant="caption" muted className="px-4 pb-3">
                An agent signs in with an access token. Make one for each agent, so you can revoke
                it on its own.
              </Text>
            ) : null}
            {items.map((t) => (
              <ListRow
                key={t.id}
                title={t.name}
                caption={`${scopeLabel(t.scope)} · ${usedLine(t)}`}
                trailing={
                  <Text variant="caption" tone="danger">
                    Revoke
                  </Text>
                }
                onPress={() => revoke(t)}
              />
            ))}
            <View className="flex-row px-4 pt-2">
              <Button label="New access token" icon="plus" size="sm" onPress={openNew} />
            </View>

            <GroupLabel>Set up an agent</GroupLabel>
            <View className="gap-4 px-4">
              <Setup mcpUrl={mcpUrl} />
              <Text variant="caption" muted>
                {`Put your token where it says ${TOKEN_PLACEHOLDER}. Any other agent that speaks MCP over HTTP: use this address, with the token as a bearer token.`}
              </Text>
              <Code>{mcpUrl}</Code>
            </View>

            <GroupLabel>Skills</GroupLabel>
            <Text variant="caption" muted className="px-4 pb-1">
              Skills are instructions for doing a job well. Connected agents get them from this
              server. You can also download them on the web, in Settings → Connections.
            </Text>
            {info.data.skills.map((s) => (
              <View key={s.name} className="px-4 py-2">
                <Text>{s.name}</Text>
                <Text variant="caption" muted>
                  {s.description}
                </Text>
              </View>
            ))}

            <GroupLabel>Recent changes</GroupLabel>
            {activity.data?.items.length ? (
              activity.data.items
                .slice(0, 30)
                .map((a) => (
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
                ))
            ) : (
              <Text variant="caption" muted className="px-4">
                What agents add or change shows here for 90 days.
              </Text>
            )}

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
            ? 'Save the token now. Carrel keeps only a fingerprint of it and can’t show it again.'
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
            <Code>{made.token}</Code>
            <Setup mcpUrl={mcpUrl} token={made.token} />
          </ScrollView>
        ) : (
          <View className="gap-3">
            <View className="px-6">
              <TextField
                label="Name"
                value={name}
                placeholder="Claude Code on my laptop"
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
                  key={s.value}
                  inset={24}
                  title={scopeLabel(s.value)}
                  caption={
                    <Text variant="caption" muted>
                      {s.detail}
                    </Text>
                  }
                  trailing={
                    scope === s.value ? (
                      <Icon name="check" size={22} color={colors.primary} />
                    ) : undefined
                  }
                  accessibilityRole="radio"
                  accessibilityState={{ checked: scope === s.value }}
                  onPress={() => setScope(s.value)}
                />
              ))}
            </View>
          </View>
        )}
      </Sheet>
    </View>
  );
}
