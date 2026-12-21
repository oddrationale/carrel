import { useQueryClient } from '@tanstack/react-query';
import Constants from 'expo-constants';
import { router } from 'expo-router';
import { useState } from 'react';
import { Alert, View } from 'react-native';

import {
  useLibraryHome,
  useServerStatus,
  useSettings,
  useSources,
  useSpending,
  useUpdateSettings,
} from '@/api/queries';
import { Button } from '@/components/Button';
import { LargeTitleScreen } from '@/components/Screen';
import { ChoiceSheet, Sheet } from '@/components/Sheet';
import { GroupLabel, ListRow, Tag } from '@/components/ListRow';
import { SwitchVisual } from '@/components/Switch';
import { Text } from '@/components/Text';
import { TextField } from '@/components/TextField';
import { useSession } from '@/session/SessionProvider';
import { useTheme, type ThemePreference } from '@/theme/ThemeProvider';
import { usd, usdLimit } from '@/lib/format';
import { displayHost, normalizeServerUrl } from '@/lib/url';
import { connectError } from '@/lib/connectError';
import { AI_ON_CAPTION } from '@/narration/copy';
import { useSnackbar } from '@/ui/Snackbar';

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
  const { session, signOut, moveServer, setServerUrl } = useSession();
  const { preference, setPreference } = useTheme();
  const qc = useQueryClient();
  const status = useServerStatus();
  const settings = useSettings();
  const update = useUpdateSettings();
  const sources = useSources();
  const home = useLibraryHome();
  const snack = useSnackbar();
  const [sheet, setSheet] = useState<null | 'appearance' | 'newCards' | 'librarian' | 'server'>(
    null,
  );
  const [address, setAddress] = useState('');
  const [addressErr, setAddressErr] = useState<string | null>(null);
  const [moving, setMoving] = useState(false);
  const [name, setName] = useState('');
  const [nameErr, setNameErr] = useState<string | null>(null);

  const host = session ? displayHost(session.serverUrl) : '';
  const connected = status.isSuccess;
  const needs = home.data?.needsLookCount ?? 0;
  const folderCount = sources.data?.length;
  const s = settings.data;
  const version = Constants.expoConfig?.version ?? '0.3.0';
  const keySet = !!s?.openrouterKeySet;
  const aiOn = !!s?.aiEnabled;
  const spending = useSpending(keySet);
  const jobRunning = (spending.data?.running.length ?? 0) > 0;
  const aiCaption = !s
    ? ' '
    : aiOn
      ? AI_ON_CAPTION
      : !keySet
        ? 'Add an OpenRouter key in Providers and spending to turn this on.'
        : jobRunning
          ? 'Nothing new is sent to an AI service. The audiobook already being made carries on; you can stop it from the book.'
          : 'Nothing is sent to an AI service.';
  const spendCaption = !s
    ? ' '
    : !keySet
      ? 'Add an OpenRouter key'
      : spending.data
        ? `${usd(spending.data.monthUsd)} of your ${usdLimit(spending.data.limitUsd)} monthly limit`
        : `Your ${usdLimit(s.monthlyLimitUsd)} monthly limit`;

  function toggleAi() {
    if (!s || !keySet) return;
    update.mutate(
      { aiEnabled: !aiOn },
      {
        onError: (e) =>
          snack.show(e instanceof Error ? e.message : 'Couldn’t change AI features. Try again.'),
      },
    );
  }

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

  function openServer() {
    setAddress(host);
    setAddressErr(null);
    setSheet('server');
  }

  async function saveServer() {
    const url = normalizeServerUrl(address);
    if (!url) {
      setAddressErr('Enter an address like carrel.example.com.');
      return;
    }
    if (url === session?.serverUrl) {
      setSheet(null);
      void status.refetch();
      return;
    }
    setMoving(true);
    setAddressErr(null);
    try {
      const result = await moveServer(url);
      if (result === 'moved') {
        setSheet(null);
        snack.show(`Now using ${displayHost(url)}`);
        return;
      }
      setSheet(null);
      Alert.alert(
        'Sign in again?',
        `${displayHost(url)} didn’t recognise this phone’s sign-in. Sign out here and sign in there?`,
        [
          { text: 'Cancel', style: 'cancel' },
          {
            text: 'Sign in',
            // Remember the new address first, so the connect screen offers it.
            onPress: () => void setServerUrl(url).then(signOut),
          },
        ],
      );
    } catch (e) {
      setAddressErr(connectError(e, url));
    } finally {
      setMoving(false);
    }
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
              <View
                className={`h-2 w-2 rounded-full ${connected ? 'bg-primary' : status.isError ? 'bg-warning' : 'bg-track'}`}
              />
              <Text variant="caption" muted numberOfLines={1} className="flex-shrink">
                {connected ? 'Connected' : status.isError ? 'Can’t reach' : 'Checking'} · {host}
              </Text>
            </View>
          }
          chevron
          onPress={openServer}
        />

        <GroupLabel>Library</GroupLabel>
        <ListRow
          title="Sources"
          caption={
            folderCount === undefined
              ? ' '
              : folderCount === 0
                ? 'No folders yet'
                : `${plural(folderCount, 'watched folder')}`
          }
          trailing={
            needs > 0 ? (
              <Tag kind="warn" label={`${needs} need${needs === 1 ? 's' : ''} a look`} />
            ) : undefined
          }
          chevron
          onPress={() => router.push('/sources')}
        />
        {home.data?.trashCount !== undefined ? (
          <ListRow
            title="Trash"
            caption={home.data.trashCount ? plural(home.data.trashCount, 'book') : 'Empty'}
            chevron
            onPress={() => router.push('/trash')}
          />
        ) : null}

        <GroupLabel>Study</GroupLabel>
        <ListRow
          title="New cards a day"
          value={s ? String(s.newCardsPerDay) : ''}
          chevron
          disabled={!s}
          onPress={() => setSheet('newCards')}
        />
        <ListRow title="Export to Anki" caption="Coming soon" disabled />

        <GroupLabel>Librarian</GroupLabel>
        <ListRow
          title="AI features"
          caption={aiCaption}
          trailing={<SwitchVisual on={aiOn} />}
          accessibilityRole="switch"
          accessibilityState={{ checked: aiOn, disabled: !keySet }}
          disabled={!keySet}
          onPress={toggleAi}
        />
        <ListRow
          title="Librarian’s name"
          value={s?.librarianName ?? ''}
          chevron
          disabled={!s}
          onPress={openLibrarian}
        />
        <ListRow
          title="Providers and spending"
          caption={spendCaption}
          chevron
          disabled={!s}
          onPress={() => router.push('/ai')}
        />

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
        note="Reviews of cards you’ve already seen are never limited."
        options={NEW_CARDS.map((n) => ({
          value: n,
          label: String(n),
          detail: `About ${n / 2} minutes a day`,
        }))}
        value={s?.newCardsPerDay ?? 20}
        onChange={(n) => update.mutate({ newCardsPerDay: n })}
      />
      <Sheet
        visible={sheet === 'server'}
        onClose={() => setSheet(null)}
        title="Home server"
        closeButton={false}
        footer={
          <>
            <View className="flex-1" />
            <Button label="Cancel" onPress={() => setSheet(null)} />
            <Button
              label="Save"
              variant="primary"
              loading={moving}
              onPress={() => void saveServer()}
            />
          </>
        }
      >
        <View className="gap-3 px-6">
          <TextField
            label="Address"
            value={address}
            onChangeText={(t) => {
              setAddress(t);
              setAddressErr(null);
            }}
            autoFocus
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="url"
            returnKeyType="done"
            onSubmitEditing={() => void saveServer()}
            hint="If it’s the same server at a new address, you stay signed in."
            error={addressErr}
          />
        </View>
      </Sheet>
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
            <Button
              label={`Use “${DEFAULT_LIBRARIAN}”`}
              variant="text"
              size="sm"
              className="-ml-3"
              onPress={() => setName(DEFAULT_LIBRARIAN)}
            />
          ) : null}
        </View>
      </Sheet>
    </>
  );
}
