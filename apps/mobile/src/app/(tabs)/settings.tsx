import {
  aboutLine,
  ApiError,
  askNote,
  otherTimeZone,
  REPORT_WORDS,
  PRIVACY_URL,
  scopeLabel,
  timeZoneLabel,
  type PeopleResponse,
  SKIP_CHOICES,
} from '@carrel/client';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import Constants from 'expo-constants';
import * as Linking from 'expo-linking';
import { router, type Href } from 'expo-router';
import { useMemo, useState } from 'react';
import { Alert, View } from 'react-native';

import {
  useAccessTokens,
  useDevices,
  useLibraryHome,
  useOwnAgent,
  usePeople,
  useRunsServer,
  useUpdateServer,
  useServerStatus,
  useSettings,
  useTakesReports,
  useSources,
  useUpdateSettings,
} from '@/api/queries';
import { setSkip, useNowPlaying } from '@/audio/nowPlaying';
import { Button } from '@/components/Button';
import { LargeTitleScreen } from '@/components/Screen';
import { ChoiceSheet, Sheet } from '@/components/Sheet';
import { AttentionRow } from '@/components/AttentionRow';
import { GroupLabel, ListRow } from '@/components/ListRow';
import { Text } from '@/components/Text';
import { TextField } from '@/components/TextField';
import { queryKeyOf } from '@/lib/query-key';
import { onPhone } from '@/offline';
import { useOffline } from '@/offline/hooks';
import { useSession } from '@/session/SessionProvider';
import { useTheme, type ThemePreference } from '@/theme/ThemeProvider';
import { ago, bytes, plural } from '@/lib/format';
import { displayHost, normalizeServerUrl } from '@/lib/url';
import { connectError } from '@/lib/connectError';
import { useSnackbar } from '@/ui/Snackbar';

const APPEARANCE: { value: ThemePreference; label: string; detail?: string }[] = [
  { value: 'system', label: 'System' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
];
const ASK: { value: 'off' | 'read' | 'write'; label: string }[] = [
  { value: 'off', label: 'Off' },
  { value: 'read', label: scopeLabel('read') },
  { value: 'write', label: scopeLabel('write') },
];
const NEW_CARDS = [10, 20, 30] as const;

/** "Just you", "3 people, 1 invited" */
function peopleLine(d: PeopleResponse) {
  const here = d.people.filter((p) => !p.removedAt).length;
  const invited = d.invitations.length ? `, ${d.invitations.length} invited` : '';
  return `${here === 1 ? 'Just you' : `${here} people`}${invited}`;
}

/** "your place in 2 books, 3 bookmarks and 1 card" */
const listed = (all: string[]) =>
  [all.slice(0, -1).join(', '), ...all.slice(-1)].filter(Boolean).join(' and ');

/** A row that opens another screen. */
function link(title: string, to: Href, caption?: string) {
  return <ListRow title={title} caption={caption} chevron onPress={() => router.push(to)} />;
}

export default function SettingsScreen() {
  const { client, session, phone, signOut, endSession, moveServer, setServerUrl } = useSession();
  const offline = useOffline();
  const books = offline.books();
  const booksSize = books.reduce((n, b) => n + onPhone(offline, b).bytes, 0);
  const { preference, setPreference } = useTheme();
  const qc = useQueryClient();
  const status = useServerStatus();
  const settings = useSettings();
  const update = useUpdateSettings();
  const runsServer = useRunsServer();
  const updateServer = useUpdateServer();
  const sources = useSources();
  const people = usePeople();
  const trashCount = useLibraryHome().data?.trashCount;
  const tokens = useAccessTokens();
  const devices = useDevices();
  const ask = useOwnAgent().data;
  const asks = ask?.on ? (ask.scope ?? 'read') : 'off';
  const setAsk = useMutation({
    mutationFn: client.setOwnAgent,
    onError: (e) => snack.show(e.message),
    // (When it fails, it can be off now.)
    onSettled: () =>
      Promise.all(
        ['own-agent', 'connections'].map((k) =>
          qc.invalidateQueries({ queryKey: [queryKeyOf(session), k] }),
        ),
      ),
  });
  const snack = useSnackbar();
  const [sheet, setSheet] = useState<
    null | 'appearance' | 'ask' | 'newCards' | 'server' | 'skipBack' | 'skipForward'
  >(null);
  const [address, setAddress] = useState('');
  const { skipBack, skipForward } = useNowPlaying();
  const [addressErr, setAddressErr] = useState<string | null>(null);
  const [moving, setMoving] = useState(false);

  const takesReports = useTakesReports();
  const host = session ? displayHost(session.serverUrl) : '';
  const tooOld = status.error instanceof ApiError && status.error.code === 'server_too_old';
  const connection = status.isSuccess
    ? 'Connected'
    : tooOld
      ? updateServer
      : status.isError
        ? 'Can’t reach'
        : 'Connecting';
  const dot = status.isSuccess ? 'bg-primary' : status.isError ? 'bg-warning' : 'bg-track';
  const folderCount = sources.data?.length;
  const s = settings.data;
  const zone = s?.timeZone;
  const here = useMemo(() => (zone ? otherTimeZone(zone) : undefined), [zone]);
  const tokenList = tokens.data?.items;
  const lastUsed = tokenList
    ?.map((t) => t.lastUsedAt)
    .filter((t): t is string => !!t)
    .sort()
    .at(-1);
  const connectionsCaption = tokenList?.length
    ? `${plural(tokenList.length, 'connection')} · ${lastUsed ? `used ${ago(lastUsed)}` : 'never used'}`
    : 'Connect an AI agent';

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
      setAddressErr('Enter a server address, for example carrel.example.com.');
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
      setSheet(null);
      if (result === 'moved') {
        snack.show(`Connected to ${displayHost(url)}`);
        return;
      }
      Alert.alert('Switch servers?', 'You’ll be signed out here.', [
        { text: 'Cancel', style: 'cancel' },
        {
          text: `Switch to ${displayHost(url)}`, // Remember the new address first, so the connect screen offers it.
          onPress: () => void setServerUrl(url).then(moveAway),
        },
      ]);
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
    Alert.alert('Some downloads were not removed', 'Sign in and sign out again to remove them.');
  }

  function confirmSignOut() {
    const unsent = phone.unsentBooks;
    const changes = [
      [phone.bookmarks.unsent, 'bookmark'],
      [phone.highlights.unsent, 'highlight'],
      [phone.study.unsent, 'card'],
    ] as const;
    const lost = [
      ...(unsent ? [`your place in ${plural(unsent, 'book')}`] : []),
      ...changes.flatMap(([n, what]) => (n ? [plural(n, what)] : [])),
    ];
    const unknown = changes.flatMap(([n, what]) => (n === null ? [`${what}s`] : []));
    const message = [
      books.length &&
        `Your downloads (${plural(books.length, 'book')}, ${bytes(booksSize)}) will be removed.`,
      lost.length &&
        `You’ll lose unsaved changes to ${listed(lost)}. Connect to the internet to save them.`,
      unknown.length && `Unsaved changes to ${listed(unknown)} may be lost.`,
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
          title="Server"
          caption={
            <View className="flex-row items-center gap-1.5">
              <View className={`h-2 w-2 rounded-full ${dot}`} />
              <Text variant="caption" muted numberOfLines={1} className="flex-shrink">
                {session?.ended ? 'Signed out' : connection} · {host}
              </Text>
            </View>
          }
          chevron
          onPress={openServer}
        />

        {session?.ended ? (
          <ListRow title="Sign in again" tone="primary" onPress={() => router.push('/sign-in')} />
        ) : null}

        {people.data ? link('People', '/people', peopleLine(people.data)) : null}

        <GroupLabel>Library</GroupLabel>
        <AttentionRow />
        {link(
          'Upload books',
          '/sources',
          runsServer && folderCount ? plural(folderCount, 'watched folder') : undefined,
        )}
        {link(
          'Downloads',
          '/downloads',
          books.length ? `${plural(books.length, 'book')} · ${bytes(booksSize)}` : 'No downloads',
        )}
        {trashCount !== undefined
          ? link('Trash', '/trash', trashCount ? plural(trashCount, 'book') : 'Empty')
          : null}

        <GroupLabel>Study</GroupLabel>
        <ListRow
          title="New cards per day"
          value={s ? String(s.newCardsPerDay) : ''}
          chevron
          disabled={!s}
          onPress={() => setSheet('newCards')}
        />
        {zone ? (
          <ListRow
            title="Time zone"
            caption={`${timeZoneLabel(zone)}${here ? ` · This phone: ${timeZoneLabel(here)}` : ''}`}
          />
        ) : null}
        {here ? (
          <ListRow title="Use phone time zone" onPress={() => update.mutate({ timeZone: here })} />
        ) : null}

        <GroupLabel>Agents</GroupLabel>
        {link('Connections', '/connections', connectionsCaption)}

        {ask?.available ? (
          <>
            <GroupLabel>AI</GroupLabel>
            <ListRow
              title="Ask Carrel"
              value={
                ASK.find((a) => a.value === (setAsk.isPending ? setAsk.variables : asks))?.label
              }
              chevron
              disabled={setAsk.isPending}
              onPress={() => setSheet('ask')}
            />
          </>
        ) : null}

        <GroupLabel>App</GroupLabel>
        <ListRow
          title="Skip back"
          value={`${skipBack} s`}
          chevron
          onPress={() => setSheet('skipBack')}
        />
        <ListRow
          title="Skip forward"
          value={`${skipForward} s`}
          chevron
          onPress={() => setSheet('skipForward')}
        />
        <ListRow
          title="Appearance"
          value={APPEARANCE.find((a) => a.value === preference)?.label}
          chevron
          onPress={() => setSheet('appearance')}
        />
        {link(
          'Devices and password',
          '/devices',
          devices.data ? `Signed in on ${plural(devices.data.items.length, 'device')}` : ' ',
        )}
        {takesReports ? link(REPORT_WORDS.title, '/report') : null}
        <ListRow
          title="Privacy policy"
          chevron
          onPress={() => void Linking.openURL(PRIVACY_URL).catch(() => {})}
        />
        <ListRow title="Sign out" tone="danger" onPress={confirmSignOut} />

        {settings.isError && !session?.ended ? (
          <Text variant="caption" tone="danger" className="px-4 pt-4">
            Can’t load settings. Pull down to try again.
          </Text>
        ) : null}
        <Text variant="caption" muted className="px-4 pt-6">
          {aboutLine(Constants.expoConfig?.version)}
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
      {(['skipBack', 'skipForward'] as const).map((which) => (
        <ChoiceSheet
          key={which}
          visible={sheet === which}
          onClose={() => setSheet(null)}
          title={which === 'skipBack' ? 'Skip back' : 'Skip forward'}
          options={SKIP_CHOICES.map((s) => ({ value: s, label: `${s} seconds` }))}
          value={which === 'skipBack' ? skipBack : skipForward}
          onChange={(s) => setSkip(which, s)}
        />
      ))}
      <ChoiceSheet
        visible={sheet === 'ask'}
        onClose={() => setSheet(null)}
        title="Ask Carrel"
        note={askNote(runsServer)}
        options={ASK}
        value={asks}
        onChange={(to) => to !== asks && setAsk.mutate(to)}
      />
      <ChoiceSheet
        visible={sheet === 'newCards'}
        onClose={() => setSheet(null)}
        title="New cards per day"
        options={NEW_CARDS.map((n) => ({ value: n, label: String(n) }))}
        value={s?.newCardsPerDay ?? 20}
        onChange={(n) => update.mutate({ newCardsPerDay: n })}
      />
      <Sheet
        visible={sheet === 'server'}
        onClose={() => setSheet(null)}
        title="Server"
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
            error={addressErr}
          />
        </View>
      </Sheet>
    </>
  );
}
