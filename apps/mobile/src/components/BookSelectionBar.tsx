import {
  booksOnShelf,
  sharingSelection,
  shelve as shelving,
  type BookSummary,
  type Shelf,
} from '@carrel/client';
import { useRef, useState } from 'react';
import { Pressable, View } from 'react-native';
import {
  useAllBooks,
  useInvalidateLibrary,
  useLibraryHome,
  usePeople,
  useRunsServer,
} from '@/api/queries';
import { newestInLists } from '@/lib/in-lists';
import { useSession } from '@/session/SessionProvider';
import { useTheme } from '@/theme/ThemeProvider';
import { useSnackbar } from '@/ui/Snackbar';
import { useBookSelection } from './BookSelection';
import { Button, IconButton } from './Button';
import { Icon } from './Icon';
import { SelectedBooks } from './SelectedBooks';
import { message, SharingSheet, type AskSharing } from './SharingSheet';
import { useAway, useLibraryLists } from '@/api/library';
import { NEEDS_CONNECTION } from './LibraryNote';
import { PickShelfSheet, TakeOffShelfSheet } from './ShelfSelectionSheet';
import { Text } from './Text';

export function BookSelectionBar({
  total = 0,
  all,
  shelf,
  bottom = 0,
}: {
  total?: number;
  all?: (current: () => boolean) => Promise<readonly BookSummary[]>;
  shelf?: Shelf;
  bottom?: number;
}) {
  const selection = useBookSelection();
  return selection?.state.active ? (
    <ActiveBar total={total} all={all} shelf={shelf} bottom={bottom} selection={selection} />
  ) : null;
}

function ActiveBar({
  total,
  all,
  shelf,
  bottom,
  selection,
}: {
  total: number;
  all?: (current: () => boolean) => Promise<readonly BookSummary[]>;
  shelf?: Shelf;
  bottom: number;
  selection: NonNullable<ReturnType<typeof useBookSelection>>;
}) {
  const { state, dispatch, end, version, destination } = selection;
  const { library } = useLibraryLists().state;
  // (As they are by now, not as they were when they were chosen.)
  const picked = [...state.books.values()].map((b) => newestInLists(library, b.id) ?? b);
  const [loading, setLoading] = useState(false);
  const loadingRef = useRef(false);
  const [saving, setSaving] = useState(false);
  const [listing, setListing] = useState(false);
  const [ask, setAsk] = useState<AskSharing | null>(null);
  const [shelfAction, setShelfAction] = useState<'add' | 'remove'>();
  const snack = useSnackbar();
  const { colors } = useTheme();
  const { client } = useSession();
  const invalidate = useInvalidateLibrary();
  const home = useLibraryHome().data;
  const runsServer = useRunsServer();
  const away = useAway();
  const people = usePeople(home?.ownCount !== undefined && home.hasOtherPeople === undefined).data;
  const canShare =
    home?.hasOtherPeople ??
    (home?.ownCount !== undefined &&
      (!runsServer || (people?.people.filter((person) => !person.removedAt).length ?? 0) > 1));
  const share = sharingSelection(picked, true);
  const stop = sharingSelection(picked, false);
  const onShelf = useAllBooks({ shelf: shelf?.id }, !!shelf && !!picked.length);
  const onIt = (shelf && booksOnShelf(picked, onShelf)) ?? [];

  async function selectAll() {
    if (!all || loadingRef.current) return;
    const started = version.current;
    const current = () => started === version.current;
    loadingRef.current = true;
    setLoading(true);
    try {
      const books = await all(current);
      if (current()) dispatch({ type: 'add', books: [...books] });
    } catch {
      if (current()) snack.show('Can’t select these books. Check your connection and try again.');
    } finally {
      loadingRef.current = false;
      setLoading(false);
    }
  }

  const leaveOut = (ids: string[]) => dispatch({ type: 'remove', ids });
  /** Puts what was chosen on a shelf. A shared one takes only shared books: about one's own it asks first. */
  function shelve(shelf: Shelf) {
    const own = shelf.shared ? picked.filter((b) => !b.shared) : [];
    const ready = picked.filter((b) => !own.includes(b)).map((b) => b.id);
    const add = (ids: string[], shared: number) => void put(shelf, [...ready, ...ids], shared);
    if (own.length)
      setAsk({ share: true, books: own, shelf: { name: shelf.name, ready: ready.length, add } });
    else add([], 0);
  }
  async function put(shelf: Shelf, ids: string[], shared: number) {
    const started = version.current;
    setSaving(true);
    const { done, text, gone } = await shelving(client, shelf, ids, shared, message);
    setSaving(false);
    snack.show(text);
    void invalidate();
    // (Unless they have left meanwhile, and chose something else.)
    if (started !== version.current) return;
    if (done) end();
    else if (gone.length) leaveOut(gone);
  }

  return (
    <View
      className="gap-1 border-t border-border bg-bg px-3 pt-1"
      style={{ paddingBottom: bottom + 4 }}
    >
      <View className="min-h-12 flex-row flex-wrap items-center gap-x-2">
        <IconButton
          icon="close"
          label={destination ? 'Cancel adding' : 'Stop selecting'}
          disabled={saving}
          onPress={end}
        />
        <View className="flex-1 flex-row">
          <Pressable
            accessibilityRole={picked.length ? 'button' : undefined}
            accessibilityHint={picked.length ? 'Shows the selected books' : undefined}
            disabled={!picked.length}
            onPress={() => setListing(true)}
            android_ripple={{ color: colors['surface-2'] }}
            className="min-h-12 flex-row items-center gap-1 rounded-[10px] px-1"
          >
            <Text variant="body-strong" accessibilityLiveRegion="polite">
              {`${picked.length} selected`}
            </Text>
            {picked.length ? (
              <Icon name="chevronUp" size={18} color={colors['text-muted']} />
            ) : null}
          </Pressable>
        </View>
        {!!total && all ? (
          <Button
            variant="text"
            // (Those that can't go on the shelf are left out, so their number isn't the view's.)
            label={loading ? 'Selecting…' : destination ? 'Select all' : `Select all ${total}`}
            loading={loading}
            onPress={() => void selectAll()}
          />
        ) : null}
      </View>
      {away && (
        <Text variant="caption" muted className="px-2 pb-1">
          {NEEDS_CONNECTION}
        </Text>
      )}
      {destination ? (
        <View className="px-1 pb-2">
          <Button
            variant="primary"
            block
            label={`Add to ${destination.shelf.name}`}
            disabled={!picked.length || away}
            loading={saving}
            onPress={() => shelve(destination.shelf)}
          />
        </View>
      ) : null}
      {!destination && picked.length > 0 && (
        <View className="flex-row flex-wrap gap-1 pb-2">
          {canShare && share.applicable.length ? (
            <Button
              size="sm"
              label="Share with everyone…"
              disabled={away}
              onPress={() => setAsk({ share: true, books: share.applicable, note: share.note })}
            />
          ) : null}
          {canShare && stop.applicable.length ? (
            <Button
              size="sm"
              label="Stop sharing…"
              disabled={away}
              onPress={() => setAsk({ share: false, books: stop.applicable, note: stop.note })}
            />
          ) : null}
          <Button
            size="sm"
            label="Add to shelf…"
            disabled={away}
            loading={saving}
            onPress={() => setShelfAction('add')}
          />
          {onIt.length ? (
            <Button
              size="sm"
              label="Remove from shelf…"
              disabled={away}
              onPress={() => setShelfAction('remove')}
            />
          ) : null}
        </View>
      )}
      <SelectedBooks
        books={picked}
        visible={listing && picked.length > 0}
        onlyMine={destination?.shelf.shared}
        onRemove={(id) => {
          leaveOut([id]);
          if (picked.length === 1) setListing(false);
        }}
        onClose={() => setListing(false)}
      />
      <SharingSheet
        ask={ask}
        onClose={() => setAsk(null)}
        onDone={end}
        onChanged={ask?.shelf ? undefined : leaveOut}
      />
      {shelfAction === 'add' && (
        <PickShelfSheet
          onPick={(shelf) => {
            setShelfAction(undefined);
            shelve(shelf);
          }}
          onClose={() => setShelfAction(undefined)}
        />
      )}
      {shelfAction === 'remove' && shelf && (
        <TakeOffShelfSheet
          shelf={shelf}
          books={onIt}
          onClose={() => setShelfAction(undefined)}
          onDone={end}
        />
      )}
    </View>
  );
}
