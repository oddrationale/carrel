import { useQueryClient } from '@tanstack/react-query';
import Constants from 'expo-constants';
import { useState } from 'react';
import { Alert, View } from 'react-native';

import { useLibraryHome, useServerStatus, useSettings, useSources, useUpdateSettings } from '@/api/queries';
import { Button } from '@/components/Button';
import { LargeTitleScreen } from '@/components/Screen';
import { ChoiceSheet, Sheet } from '@/components/Sheet';
import { GroupLabel, ListRow, Tag } from '@/components/ListRow';
import { SwitchVisual } from '@/components/Switch';
import { Text } from '@/components/Text';
import { TextField } from '@/components/TextField';
import { useSession } from '@/session/SessionProvider';
import { useTheme, type ThemePreference } from '@/theme/ThemeProvider';
import { displayHost } from '@/lib/url';

const APPEARANCE: { value: ThemePreference; label: string; detail?: string }[] = [
  { value: 'system', label: 'System', detail: 'Match your phone' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
];
const NEW_CARDS = [10, 20, 30] as const;
const DEFAULT_LIBRARIAN = 'Carrel';

function plural(n: number, one: string, many = `${one}s`) {
  return `${n} ${n === 1 ? one : many}`;
}

export default function SettingsScreen() {
  const { session, signOut } = useSession();
  const { preference, setPreference } = useTheme();
  const qc = useQueryClient();
  const status = useServerStatus();
  const settings = useSettings();
  const update = useUpdateSettings();
  const sources = useSources();
  const home = useLibraryHome();
  const [sheet, setSheet] = useState<null | 'appearance' | 'newCards' | 'librarian'>(null);
  const [name, setName] = useState('');
  const [nameErr, setNameErr] = useState<string | null>(null);

  const host = session ? displayHost(session.serverUrl) : '';
  const connected = status.isSuccess;
  const needs = home.data?.needsLookCount ?? 0;
  const folderCount = sources.data?.length;
  const s = settings.data;
  const version = Constants.expoConfig?.version ?? '0.1.0';

  function pickAppearance(p: ThemePreference) {
    setPreference(p);
    // Also remember it on the server, so the web app can offer the same default.
    if (s && s.theme !== p) update.mutate({ theme: p });
  }

  function openLibrarian() {
    setName(s?.librarianName ?? DEFAULT_LIBRARIAN);
    setNameErr(null);
    setSheet('librarian');
  }

  function saveLibrarian() {
    const v = name.trim();
    if (!v) {
      setNameErr('Give your librarian a name.');
      return;
    }
    if (v.length > 40) {
      setNameErr('Keep it under 40 characters.');
      return;
    }
    update.mutate({ librarianName: v });
    setSheet(null);
  }

  function confirmSignOut() {
    Alert.alert('Sign out?', `This phone will forget ${host}. Your library stays on the server.`, [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Sign out', style: 'destructive', onPress: () => void signOut() },
    ]);
  }

  return (
    <>
      <LargeTitleScreen
        title="Settings"
        refreshing={settings.isRefetching}
        onRefresh={() => qc.invalidateQueries({ queryKey: [session?.serverUrl] })}
      >
        <ListRow
          tall
          title="Home server"
          caption={
            <View className="flex-row items-center gap-1.5">
              <View className={`h-2 w-2 rounded-full ${connected ? 'bg-primary' : status.isError ? 'bg-warning' : 'bg-track'}`} />
              <Text variant="caption" muted numberOfLines={1} className="flex-shrink">
                {connected ? 'Connected' : status.isError ? 'Can’t reach' : 'Checking'} · {host}
              </Text>
            </View>
          }
          onPress={() => status.refetch()}
        />

        <GroupLabel>Library</GroupLabel>
        <ListRow
          title="Sources"
          caption={folderCount === undefined ? ' ' : folderCount === 0 ? 'No folders yet' : `${plural(folderCount, 'watched folder')}`}
          trailing={needs > 0 ? <Tag kind="warn" label={`${needs} need${needs === 1 ? 's' : ''} a look`} /> : undefined}
          chevron
          onPress={() => Alert.alert('Sources', 'Managing sources on the phone is coming in the next update. Use the web app for now.')}
        />

        <GroupLabel>Study</GroupLabel>
        <ListRow title="New cards a day" value={s ? String(s.newCardsPerDay) : ''} chevron disabled={!s} onPress={() => setSheet('newCards')} />
        <ListRow title="Export to Anki" caption="Coming soon" disabled />

        <GroupLabel>Librarian</GroupLabel>
        <ListRow
          title="AI features"
          caption="Add an AI provider key to turn this on."
          trailing={<SwitchVisual on={false} />}
          accessibilityRole="switch"
          accessibilityState={{ checked: false, disabled: true }}
          disabled
        />
        <ListRow title="Librarian’s name" value={s?.librarianName ?? ''} chevron disabled={!s} onPress={openLibrarian} />

        <GroupLabel>App</GroupLabel>
        <ListRow
          title="Appearance"
          value={APPEARANCE.find((a) => a.value === preference)?.label}
          chevron
          onPress={() => setSheet('appearance')}
        />
        <ListRow title="Sign out" tone="danger" onPress={confirmSignOut} />

        {settings.isError ? (
          <Text variant="caption" tone="danger" className="px-4 pt-4">
            Couldn’t load settings from the server. Pull down to try again.
          </Text>
        ) : null}
        <Text variant="caption" muted className="px-4 pt-6">
          Carrel {version.replace(/\.0$/, '')} · open source, MIT licence
        </Text>
      </LargeTitleScreen>

      <ChoiceSheet
        visible={sheet === 'appearance'}
        onClose={() => setSheet(null)}
        title="Appearance"
        options={APPEARANCE}
        value={preference}
        onChange={pickAppearance}
      />
      <ChoiceSheet
        visible={sheet === 'newCards'}
        onClose={() => setSheet(null)}
        title="New cards a day"
        note="How many new cards Study adds each day. Cards that are due are always shown."
        options={NEW_CARDS.map((n) => ({ value: n, label: String(n) }))}
        value={s?.newCardsPerDay ?? 20}
        onChange={(n) => update.mutate({ newCardsPerDay: n })}
      />
      <Sheet
        visible={sheet === 'librarian'}
        onClose={() => setSheet(null)}
        title="Librarian’s name"
        closeButton={false}
        footer={
          <>
            <View className="flex-1" />
            <Button label="Cancel" onPress={() => setSheet(null)} />
            <Button label="Save" variant="primary" onPress={saveLibrarian} />
          </>
        }
      >
        <View className="gap-3 px-6">
          <TextField
            label="Name"
            value={name}
            onChangeText={(t) => {
              setName(t);
              setNameErr(null);
            }}
            autoFocus
            maxLength={60}
            returnKeyType="done"
            onSubmitEditing={saveLibrarian}
            error={nameErr}
          />
          {name.trim() !== DEFAULT_LIBRARIAN ? (
            <Button label={`Use “${DEFAULT_LIBRARIAN}”`} variant="text" size="sm" className="-ml-3" onPress={() => setName(DEFAULT_LIBRARIAN)} />
          ) : null}
        </View>
      </Sheet>
    </>
  );
}
