import { otherTimeZone, timeZoneLabel, type PeopleResponse } from '@carrel/client';
import { useQueryClient } from '@tanstack/react-query';
import Constants from 'expo-constants';
import { router } from 'expo-router';
import { useMemo, useState } from 'react';
import { Alert, View } from 'react-native';

import {
  useAccessTokens,
  useDevices,
  useLibraryHome,
  usePeople,
  useRunsServer,
  useServerStatus,
  useSettings,
  useSources,
  useUpdateSettings,
} from '@/api/queries';
import { Button } from '@/components/Button';
import { LargeTitleScreen } from '@/components/Screen';
import { ChoiceSheet, Sheet } from '@/components/Sheet';
import { GroupLabel, ListRow, Tag } from '@/components/ListRow';
import { Text } from '@/components/Text';
import { TextField } from '@/components/TextField';
import { queryKeyOf } from '@/lib/query-key';
import { onPhone } from '@/offline';
import { useOffline } from '@/offline/hooks';
import { useSession } from '@/session/SessionProvider';
import { useTheme, type ThemePreference } from '@/theme/ThemeProvider';
import { ago, bytes } from '@/lib/format';
import { displayHost, normalizeServerUrl } from '@/lib/url';
import { connectError } from '@/lib/connectError';
import { useSnackbar } from '@/ui/Snackbar';

const APPEARANCE: { value: ThemePreference; label: string; detail?: string }[] = [
  { value: 'system', label: 'System', detail: 'Match your phone' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
];
const NEW_CARDS = [10, 20, 30] as const;

function plural(n: number, one: string, many = `${one}s`) {
  return `${n} ${n === 1 ? one : many}`;
}

/** "Just you", "3 people, 1 invited" */
function peopleLine(d: PeopleResponse) {
  const here = d.people.filter((p) => !p.removedAt).length;
  const invited = d.invitations.length ? `, ${d.invitations.length} invited` : '';
  return `${here === 1 ? 'Just you' : `${here} people`}${invited}`;
}

export default function SettingsScreen() {
  const { session, phone, signOut, endSession, moveServer, setServerUrl } = useSession();
  const offline = useOffline();
  const books = offline.books();
  const booksSize = books.reduce((n, b) => n + onPhone(offline, b).bytes, 0);
  const { preference, setPreference } = useTheme();
  const qc = useQueryClient();
  const status = useServerStatus();
  const settings = useSettings();
  const update = useUpdateSettings();
  const runsServer = useRunsServer();
  const sources = useSources();
  const people = usePeople();
  const home = useLibraryHome();
  const tokens = useAccessTokens();
  const devices = useDevices();
  const snack = useSnackbar();
  const [sheet, setSheet] = useState<null | 'appearance' | 'newCards' | 'server'>(null);
  const [address, setAddress] = useState('');
  const [addressErr, setAddressErr] = useState<string | null>(null);
  const [moving, setMoving] = useState(false);

  const host = session ? displayHost(session.serverUrl) : '';
  const connected = status.isSuccess;
  const needs = home.data?.needsLookCount ?? 0;
  const folderCount = sources.data?.length;
  const s = settings.data;
  const zone = s?.timeZone;
  const here = useMemo(() => (zone ? otherTimeZone(zone) : undefined), [zone]);
  const version = Constants.expoConfig?.version ?? '0.3.0';
  const tokenList = tokens.data?.items;
  const lastUsed = tokenList
    ?.map((t) => t.lastUsedAt)
    .filter((t): t is string => !!t)
    .sort()
    .at(-1);
  const connectionsCaption = tokenList?.length
    ? `${plural(tokenList.length, 'connection')} · ${lastUsed ? `used ${ago(lastUsed)}` : 'not used yet'}`
    : 'Use your library from Claude, ChatGPT or Codex';

  function pickAppearance(p: ThemePreference) {
    setPreference(p);
    // Also remember it on the server, so the web app can offer the same default.
    if (s && s.theme !== p) update.mutate({ theme: p });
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
            onPress: () => void setServerUrl(url).then(moveAway),
          },
        ],
      );
    } catch (e) {
      setAddressErr(connectError(e, url));
    } finally {
      setMoving(false);
    }
  }

  /** What is on the phone stays: it can be the same server, at another address. */
  async function moveAway() {
    await endSession();
    setSheet(null);
    if (offline.books().length) router.push('/sign-in');
  }

  async function leave() {
    if (await signOut()) return;
    Alert.alert(
      'Some of it is still on this phone',
      'Your phone wouldn’t remove all of your books and places. Sign in and out again to try once more.',
    );
  }

  function confirmSignOut() {
    const unsent = phone.unsent;
    const message = [
      `This phone will forget ${host}. Your library stays on the server.`,
      books.length
        ? `The ${plural(books.length, 'book')} on this phone (${bytes(booksSize)}) will be removed from it.`
        : null,
      unsent
        ? `Your place in ${plural(unsent, 'book')} hasn’t reached the server yet and will be lost. To keep it, connect first.`
        : null,
    ];
    Alert.alert('Sign out?', message.filter(Boolean).join('\n\n'), [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Sign out', style: 'destructive', onPress: () => void leave() },
    ]);
  }

  return (
    <>
      <LargeTitleScreen
        title="Settings"
        refreshing={settings.isRefetching}
        onRefresh={() => qc.invalidateQueries({ queryKey: [queryKeyOf(session)] })}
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
                {session?.ended
                  ? 'Signed out'
                  : connected
                    ? 'Connected'
                    : status.isError
                      ? 'Can’t reach'
                      : 'Checking'}{' '}
                · {host}
              </Text>
            </View>
          }
          chevron
          onPress={openServer}
        />

        {session?.ended ? (
          <ListRow title="Sign in again" tone="primary" onPress={() => router.push('/sign-in')} />
        ) : null}

        {people.data ? (
          <ListRow
            title="People"
            caption={peopleLine(people.data)}
            chevron
            onPress={() => router.push('/people')}
          />
        ) : null}

        <GroupLabel>Library</GroupLabel>
        <ListRow
          title="Add books"
          caption={
            runsServer && folderCount
              ? `In a browser · ${plural(folderCount, 'watched folder')}`
              : 'In a browser'
          }
          trailing={
            needs > 0 ? (
              <Tag kind="warn" label={`${needs} need${needs === 1 ? 's' : ''} a look`} />
            ) : undefined
          }
          chevron
          onPress={() => router.push('/sources')}
        />
        <ListRow
          title="Downloads"
          caption={
            books.length
              ? `${plural(books.length, 'book')} on this phone · ${bytes(booksSize)}`
              : 'No books on this phone'
          }
          chevron
          onPress={() => router.push('/downloads')}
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
        {zone ? (
          <ListRow
            title="Time zone"
            caption={`Your study day starts at midnight in ${timeZoneLabel(zone)}.${
              here ? ` This phone is set to ${timeZoneLabel(here)}.` : ''
            }`}
          />
        ) : null}
        {here ? (
          <ListRow
            title="Use this phone’s time zone"
            onPress={() => update.mutate({ timeZone: here })}
          />
        ) : null}
        <ListRow title="Export to Anki" caption="Coming soon" disabled />

        <GroupLabel>Agents</GroupLabel>
        <ListRow
          title="Connections"
          caption={connectionsCaption}
          chevron
          onPress={() => router.push('/connections')}
        />

        <GroupLabel>App</GroupLabel>
        <ListRow
          title="Appearance"
          value={APPEARANCE.find((a) => a.value === preference)?.label}
          chevron
          onPress={() => setSheet('appearance')}
        />
        <ListRow
          title="Devices and password"
          caption={
            devices.data ? `Signed in on ${plural(devices.data.items.length, 'device')}` : ' '
          }
          chevron
          onPress={() => router.push('/devices')}
        />
        <ListRow title="Sign out" tone="danger" onPress={confirmSignOut} />

        {settings.isError && !session?.ended ? (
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
    </>
  );
}
