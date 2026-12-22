import {
  modelPrice,
  type LibrarianModel,
  type PatchSettingsRequest,
  type Settings,
} from '@carrel/client';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import {
  ActivityIndicator,
  Linking,
  Pressable,
  ScrollView,
  useWindowDimensions,
  View,
} from 'react-native';

import {
  useLibrarianMemory,
  useLibrarianModels,
  useQueryKey,
  useUpdateSettings,
} from '@/api/queries';
import { Button } from '@/components/Button';
import { Icon } from '@/components/Icon';
import { GroupLabel, ListRow } from '@/components/ListRow';
import { Markdown } from '@/components/Markdown';
import { SearchField } from '@/components/SearchField';
import { Sheet } from '@/components/Sheet';
import { SwitchVisual } from '@/components/Switch';
import { Text } from '@/components/Text';
import { TextField } from '@/components/TextField';
import { useSession } from '@/session/SessionProvider';
import { useTheme } from '@/theme/ThemeProvider';
import { useSnackbar } from '@/ui/Snackbar';

const usd = (n: number) => (n > 0 && n < 0.01 ? 'less than $0.01' : `$${n.toFixed(2)}`);
const messageOf = (e: unknown) =>
  e instanceof Error ? e.message : 'Something went wrong. Try again.';

/** Settings, Librarian: off until the owner adds a key and turns it on. */
export function LibrarianSettings({ settings }: { settings: Settings }) {
  const lib = settings.librarian;
  const [open, setOpen] = useState<null | 'key' | 'model' | 'name' | 'memory'>(null);
  const snack = useSnackbar();
  const update = useUpdateSettings();
  const models = useLibrarianModels(!!lib?.keySet);
  if (!lib?.available) return null;
  const patch = (p: PatchSettingsRequest) =>
    update.mutate(p, { onError: (e) => snack.show(messageOf(e)) });
  const close = () => setOpen(null);
  return (
    <>
      <GroupLabel>Librarian</GroupLabel>
      <ListRow
        tall
        title="Librarian"
        caption="Ask about your books, make flashcards and notes. Uses a model from OpenRouter with your own key: passages it reads are sent there, and you pay them for what it uses."
        trailing={<SwitchVisual on={lib.on} />}
        accessibilityRole="switch"
        accessibilityState={{ checked: lib.on }}
        disabled={update.isPending}
        onPress={() => (!lib.on && !lib.keySet ? setOpen('key') : patch({ librarianOn: !lib.on }))}
      />
      {lib.on || lib.keySet ? (
        <>
          <ListRow
            title="OpenRouter key"
            caption={`${lib.keyHint ?? ''}${lib.keyFromEnv ? ' · set on the server' : ''} · ${usd(lib.monthUsd)} this month`}
            {...(lib.keyFromEnv ? {} : { chevron: true, onPress: () => setOpen('key') })}
          />
          <ListRow
            title="Model"
            caption={models.data?.items.find((m) => m.id === lib.model)?.name ?? lib.model}
            chevron
            onPress={() => setOpen('model')}
          />
        </>
      ) : null}
      {lib.on ? (
        <>
          <ListRow
            title="Librarian’s name"
            value={settings.librarianName}
            chevron
            onPress={() => setOpen('name')}
          />
          <ListRow
            title="Memory"
            caption="What it keeps about you between chats"
            chevron
            onPress={() => setOpen('memory')}
          />
        </>
      ) : null}

      <KeySheet visible={open === 'key'} onClose={close} settings={settings} />
      <ModelSheet
        visible={open === 'model'}
        onClose={close}
        current={lib.model}
        models={models.data?.items}
        error={models.error}
        onPick={(librarianModel) => {
          close();
          patch({ librarianModel });
        }}
      />
      <NameSheet
        key={settings.librarianName}
        visible={open === 'name'}
        onClose={close}
        current={settings.librarianName}
        onSave={(librarianName) => {
          close();
          patch({ librarianName });
        }}
      />
      <MemorySheet visible={open === 'memory'} onClose={close} />
    </>
  );
}

function KeySheet({
  visible,
  onClose,
  settings,
}: {
  visible: boolean;
  onClose: () => void;
  settings: Settings;
}) {
  const lib = settings.librarian!;
  const { client } = useSession();
  const qc = useQueryClient();
  const queryKey = [useQueryKey(), 'settings'];
  const snack = useSnackbar();
  const [key, setKey] = useState('');
  const close = () => {
    setKey('');
    save.reset();
    onClose();
  };
  const save = useMutation({
    mutationFn: async () => {
      await client.saveLibrarianKey(key.trim());
      // The first key turns it on; that is why they are adding one.
      return client.updateSettings(lib.keySet ? {} : { librarianOn: true });
    },
    onSuccess: (s) => {
      qc.setQueryData(queryKey, s);
      close();
      snack.show(lib.keySet ? 'Key saved.' : `${s.librarianName} is on.`);
    },
  });
  const remove = useMutation({
    mutationFn: () => client.deleteLibrarianKey(),
    onSuccess: async () => {
      close();
      await qc.invalidateQueries({ queryKey });
      snack.show('Key removed. The librarian is off.');
    },
    onError: (e) => {
      close();
      snack.show(messageOf(e));
    },
  });
  return (
    <Sheet
      visible={visible}
      onClose={close}
      title="OpenRouter key"
      closeButton={false}
      footer={
        <>
          {lib.keySet ? (
            <Button
              label="Remove"
              variant="danger"
              loading={remove.isPending}
              onPress={() => remove.mutate()}
            />
          ) : null}
          <View className="flex-1" />
          <Button label="Cancel" onPress={close} />
          <Button
            label={lib.keySet ? 'Save' : 'Turn on'}
            variant="primary"
            loading={save.isPending}
            disabled={key.trim().length < 8}
            onPress={() => save.mutate()}
          />
        </>
      }
    >
      <View className="gap-4 px-6">
        <Text muted>
          Make a key at{' '}
          <Text
            tone="primary"
            accessibilityRole="link"
            style={{ textDecorationLine: 'underline' }}
            onPress={() =>
              void Linking.openURL('https://openrouter.ai/settings/keys').catch(() => {})
            }
          >
            openrouter.ai
          </Text>
          , and give it a credit limit there to cap what it can spend. Your server keeps it
          encrypted.
        </Text>
        <TextField
          label="Key"
          value={key}
          onChangeText={setKey}
          placeholder="sk-or-…"
          secureTextEntry
          autoCapitalize="none"
          autoCorrect={false}
          autoComplete="off"
          error={save.isError ? messageOf(save.error) : null}
        />
      </View>
    </Sheet>
  );
}

function ModelSheet({
  visible,
  onClose,
  current,
  models,
  error,
  onPick,
}: {
  visible: boolean;
  onClose: () => void;
  current: string;
  models: LibrarianModel[] | undefined;
  error: unknown;
  onPick: (id: string) => void;
}) {
  const { colors } = useTheme();
  const { height } = useWindowDimensions();
  const [q, setQ] = useState('');
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const found = (models ?? []).filter((m) =>
    words.every((w) => `${m.name} ${m.id}`.toLowerCase().includes(w)),
  );
  // Hundreds of models: the suggested ones, the one in use, and the rest by searching.
  const shown = words.length
    ? found.slice(0, 40)
    : found.filter((m) => m.suggested || m.id === current);
  return (
    <Sheet visible={visible} onClose={onClose} title="Model">
      <View className="px-2 pb-2">
        <SearchField value={q} onChange={setQ} placeholder="Search all models" />
      </View>
      {error ? (
        <Text muted className="px-6 py-4">
          {messageOf(error)}
        </Text>
      ) : !models ? (
        <ActivityIndicator className="py-6" />
      ) : (
        <ScrollView style={{ maxHeight: height * 0.45 }} keyboardShouldPersistTaps="handled">
          {shown.map((m) => (
            <Pressable
              key={m.id}
              accessibilityRole="radio"
              accessibilityState={{ checked: m.id === current }}
              onPress={() => onPick(m.id)}
              android_ripple={{ color: colors['surface-2'] }}
              className="min-h-14 flex-row items-center gap-4 px-6 py-2"
            >
              <View className="flex-1">
                <Text variant="body-strong">{m.name}</Text>
                <Text variant="caption" muted>
                  {`${m.suggested ? `${m.suggested}. ` : ''}${modelPrice(m)}`}
                </Text>
              </View>
              {m.id === current ? <Icon name="check" size={20} color={colors.primary} /> : null}
            </Pressable>
          ))}
          {shown.length ? null : (
            <Text muted className="px-6 py-4">
              No models match.
            </Text>
          )}
        </ScrollView>
      )}
    </Sheet>
  );
}

function NameSheet({
  visible,
  onClose,
  current,
  onSave,
}: {
  visible: boolean;
  onClose: () => void;
  current: string;
  onSave: (name: string) => void;
}) {
  const [name, setName] = useState(current);
  const save = () => {
    if (name.trim()) onSave(name.trim());
  };
  return (
    <Sheet
      visible={visible}
      onClose={onClose}
      title="Librarian’s name"
      closeButton={false}
      footer={
        <>
          {current !== 'Carrel' ? (
            <Button label="Use “Carrel”" variant="text" onPress={() => onSave('Carrel')} />
          ) : null}
          <View className="flex-1" />
          <Button label="Cancel" onPress={onClose} />
          <Button label="Save" variant="primary" disabled={!name.trim()} onPress={save} />
        </>
      }
    >
      <View className="px-6">
        <TextField
          label="Name"
          value={name}
          onChangeText={setName}
          maxLength={40}
          returnKeyType="done"
          onSubmitEditing={save}
        />
      </View>
    </Sheet>
  );
}

function MemorySheet({ visible, onClose }: { visible: boolean; onClose: () => void }) {
  const { client } = useSession();
  const { height } = useWindowDimensions();
  const memory = useLibrarianMemory(visible);
  const qc = useQueryClient();
  const queryKey = [useQueryKey(), 'librarian', 'memory'];
  const snack = useSnackbar();
  const clear = useMutation({
    mutationFn: () => client.clearLibrarianMemory(),
    onSuccess: () => qc.setQueryData(queryKey, { text: '' }),
    onError: (e) => {
      onClose();
      snack.show(messageOf(e));
    },
  });
  const text = memory.data?.text.trim();
  return (
    <Sheet
      visible={visible}
      onClose={onClose}
      title="Memory"
      footer={
        text ? (
          <Button
            label="Clear"
            variant="danger-outline"
            loading={clear.isPending}
            onPress={() => clear.mutate()}
          />
        ) : undefined
      }
    >
      <ScrollView style={{ maxHeight: height * 0.5 }} contentContainerClassName="px-6 pb-2">
        {memory.isPending ? (
          <ActivityIndicator />
        ) : memory.isError ? (
          <Text muted>{messageOf(memory.error)}</Text>
        ) : text ? (
          <Markdown source={text} />
        ) : (
          <Text muted>
            Nothing yet. Tell it in a chat what to remember, such as how you like your flashcards.
          </Text>
        )}
      </ScrollView>
    </Sheet>
  );
}
