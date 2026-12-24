import {
  canShareOne,
  derivedKindLabel,
  derivedSeenBy,
  derivedSharing,
  EDITION_SHARING,
  othersProvenanceLine,
  provenanceLine,
} from '@carrel/client';
import { router, useLocalSearchParams } from 'expo-router';
import { useMemo, useState } from 'react';
import { ActivityIndicator, Alert, ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useAway } from '@/api/library';
import { useBook, useDerived, useInvalidateLibrary } from '@/api/queries';
import { Button, IconButton } from '@/components/Button';
import { NEEDS_CONNECTION } from '@/components/LibraryNote';
import { Markdown } from '@/components/Markdown';
import { TopBar } from '@/components/Screen';
import { ChoiceSheet, Sheet } from '@/components/Sheet';
import { SheetAction } from '@/components/SheetAction';
import { Text } from '@/components/Text';
import { WhoSees } from '@/components/WhoSees';
import { useWhoSees } from '@/components/WhoSeesSheet';
import { useHowSure } from '@/offline/hooks';
import { useSession } from '@/session/SessionProvider';
import { useSnackbar } from '@/ui/Snackbar';

function day(iso: string): string {
  return new Date(iso).toLocaleDateString(undefined, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
}

/** A summary or notes for a book (#77): one version at a time, kept behind a spoiler gate. */
export default function NotesScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const insets = useSafeAreaInsets();
  const { client } = useSession();
  const snack = useSnackbar();
  const invalidate = useInvalidateLibrary();
  const [version, setVersion] = useState<number | undefined>();
  const [versionsOpen, setVersionsOpen] = useState(false);
  const [showAnyway, setShowAnyway] = useState(false);
  const item = useDerived(id, version);
  const book = useBook(item.data?.bookId);
  const d = item.data;
  const away = useAway();
  const howSure = useHowSure();
  const sure = !!d && !!book.data && howSure(d.bookId, [book.data, d]) === 'now';
  const whoSees = useWhoSees({ book: book.data });
  const [menuOpen, setMenuOpen] = useState(false);
  const sharing =
    d && book.data && canShareOne('item', client.serverLevel())
      ? derivedSharing(book.data, d)
      : undefined;

  const history = useMemo(
    () => [...(d?.history ?? [])].sort((a, b) => a.version - b.version),
    [d?.history],
  );
  const shownAt = history.findIndex((h) => h.version === d?.shown);
  const shownInfo = history[shownAt];
  const furthest = book.data?.furthest ?? 0;
  const pastYou = d?.reaches != null && d.reaches > furthest + 0.01;

  const remove = () => {
    setMenuOpen(false);
    if (!d) return;
    Alert.alert(
      `Remove “${d.title}”?`,
      `${d.versions > 1 ? `All ${d.versions} versions are deleted.` : 'It’s deleted.'}${
        !sure || (d.shared && (book.data?.shared || book.data?.sharedBy))
          ? ' Others here who can read it now lose it too.'
          : ''
      } This can’t be undone.`,
      [
        { text: 'Keep it', style: 'cancel' },
        {
          text: 'Remove',
          style: 'destructive',
          onPress: () =>
            void (async () => {
              try {
                await client.deleteDerived(d.id);
                // Leave first, so the refresh doesn't ask again for what was just removed.
                router.back();
                snack.show('Removed.');
                void invalidate();
              } catch (e) {
                snack.show(e instanceof Error ? e.message : 'Couldn’t remove it.');
              }
            })(),
        },
      ],
    );
  };

  return (
    <View className="flex-1 bg-bg">
      <TopBar
        title={d ? derivedKindLabel(d.kind) : undefined}
        onBack={() => router.back()}
        // (Someone else's can only be hidden, and only by the book's owner.)
        actions={
          d && (sharing || !d.by) ? (
            <IconButton icon="more" label="More options" onPress={() => setMenuOpen(true)} />
          ) : undefined
        }
      />
      {item.isLoading ? (
        <ActivityIndicator className="pt-10" />
      ) : !d ? (
        <View className="gap-1 px-4 pt-6">
          <Text variant="heading">This isn’t here any more</Text>
          <Text muted>It may have been removed.</Text>
        </View>
      ) : (
        <ScrollView contentContainerStyle={{ paddingBottom: insets.bottom + 32 }}>
          <View className="gap-1 px-4 pt-2 pb-4">
            <Text variant="title">{d.title}</Text>
            <Text variant="caption" muted>
              {[
                derivedKindLabel(d.kind),
                d.by && `Shared by ${d.by.name}`,
                (d.by ? othersProvenanceLine : provenanceLine)(
                  shownInfo?.provenance ?? d.provenance,
                ),
              ]
                .filter(Boolean)
                .join(' · ')}
            </Text>
            {book.data ? (
              <WhoSees book={book.data} seen={derivedSeenBy(book.data, d)} by={d} />
            ) : null}
            {history.length > 1 ? (
              <View className="flex-row items-center gap-2 pt-1">
                <Text variant="caption" muted>
                  {`Version ${shownAt + 1} of ${history.length}`}
                  {shownInfo ? ` · ${day(shownInfo.createdAt)}` : ''}
                </Text>
                <Button
                  label="Other versions"
                  variant="text"
                  size="sm"
                  onPress={() => setVersionsOpen(true)}
                />
              </View>
            ) : null}
          </View>

          <View className="px-4">
            {pastYou && !showAnyway ? (
              <View className="gap-3 rounded-md bg-surface-2 px-4 py-4">
                <Text variant="body-strong">This goes past where you are</Text>
                <Text muted>
                  It covers parts of the book you haven’t reached yet, so it may give things away.
                </Text>
                <View className="flex-row">
                  <Button label="Show it anyway" size="sm" onPress={() => setShowAnyway(true)} />
                </View>
              </View>
            ) : d.body != null ? (
              <Markdown source={d.body} />
            ) : (
              <Text muted>This version has no text to show here.</Text>
            )}
          </View>
        </ScrollView>
      )}
      {d ? (
        <Sheet
          visible={menuOpen}
          onClose={() => setMenuOpen(false)}
          title={d.title}
          note={away ? NEEDS_CONNECTION : derivedKindLabel(d.kind)}
        >
          {sharing ? (
            <SheetAction
              icon={sharing === 'hide' ? 'eyeOff' : sharing === 'show' ? 'eye' : 'people'}
              label={EDITION_SHARING[sharing].label}
              disabled={away || !sure}
              onPress={() => {
                setMenuOpen(false);
                whoSees.change({ type: 'item', id: d.id }, sharing);
              }}
            />
          ) : null}
          {d.by ? null : (
            <SheetAction icon="trash" label="Remove…" danger disabled={away} onPress={remove} />
          )}
        </Sheet>
      ) : null}
      {whoSees.sheet}
      {d ? (
        <ChoiceSheet
          visible={versionsOpen}
          onClose={() => setVersionsOpen(false)}
          title="Versions"
          options={[...history].reverse().map((h, i) => ({
            value: h.version,
            label: i === 0 ? `Version ${history.length} · newest` : `Version ${history.length - i}`,
            detail: [day(h.createdAt), provenanceLine(h.provenance)].filter(Boolean).join(' · '),
          }))}
          value={d.shown}
          onChange={(v) => setVersion(v === d.version ? undefined : v)}
        />
      ) : null}
    </View>
  );
}
