import { booksForShelf, sharingSelection, type BookSummary, type Shelf } from '@carrel/client';
import { useRef, useState } from 'react';
import { Pressable, View } from 'react-native';
import { useAllBooks, useLibraryHome, usePeople, useRunsServer } from '@/api/queries';
import { useTheme } from '@/theme/ThemeProvider';
import { useSnackbar } from '@/ui/Snackbar';
import { useBookSelection } from './BookSelection';
import { Button, IconButton } from './Button';
import { Icon } from './Icon';
import { SelectedBooks } from './SelectedBooks';
import { SharingSheet, type AskSharing } from './SharingSheet';
import { useAway } from '@/api/library';
import { NEEDS_CONNECTION } from './LibraryNote';
import { ShelfSelectionSheet } from './ShelfSelectionSheet';
import { Text } from './Text';

export function BookSelectionBar({
  total = 0,
  all,
  allNote,
  shelf,
  bottom = 0,
}: {
  total?: number;
  all?: (current: () => boolean) => Promise<readonly BookSummary[]>;
  allNote?: string;
  shelf?: Shelf;
  bottom?: number;
}) {
  const selection = useBookSelection();
  return selection?.state.active ? (
    <ActiveBar
      total={total}
      all={all}
      allNote={allNote}
      shelf={shelf}
      bottom={bottom}
      selection={selection}
    />
  ) : null;
}

function ActiveBar({
  total,
  all,
  allNote,
  shelf,
  bottom,
  selection,
}: {
  total: number;
  all?: (current: () => boolean) => Promise<readonly BookSummary[]>;
  allNote?: string;
  shelf?: Shelf;
  bottom: number;
  selection: NonNullable<ReturnType<typeof useBookSelection>>;
}) {
  const { state, dispatch, end, version } = selection;
  const picked = [...state.books.values()];
  const [loading, setLoading] = useState(false);
  const loadingRef = useRef(false);
  const [listing, setListing] = useState(false);
  const [ask, setAsk] = useState<AskSharing | null>(null);
  const [shelfAction, setShelfAction] = useState<'add' | 'remove'>();
  const snack = useSnackbar();
  const { colors } = useTheme();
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
  const canRemove = !!shelf && !!booksForShelf(picked, onShelf, false)?.length;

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
      if (current())
        snack.show('Couldn’t select these books. Check the connection, then try again.');
    } finally {
      loadingRef.current = false;
      setLoading(false);
    }
  }

  return (
    <View
      className="gap-1 border-t border-border bg-bg px-3 pt-1"
      style={{ paddingBottom: bottom + 4 }}
    >
      <View className="min-h-12 flex-row flex-wrap items-center gap-x-2">
        <IconButton icon="close" label="Stop selecting" onPress={end} />
        <View className="flex-1 flex-row">
          <Pressable
            accessibilityRole={picked.length ? 'button' : undefined}
            accessibilityHint={picked.length ? 'Shows which books these are' : undefined}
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
            size="sm"
            label={loading ? 'Selecting…' : `Select all ${total}`}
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
      {!!total && allNote && (
        <Text variant="caption" muted className="px-2 pb-1">
          {allNote}
        </Text>
      )}
      {picked.length > 0 && (
        <View className="flex-row flex-wrap gap-1 pb-2">
          {canShare && share.applicable.length ? (
            <Button
              size="sm"
              label="Share with everyone here…"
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
            onPress={() => setShelfAction('add')}
          />
          {canRemove ? (
            <Button
              size="sm"
              label="Take off shelf…"
              disabled={away}
              onPress={() => setShelfAction('remove')}
            />
          ) : null}
        </View>
      )}
      <SelectedBooks
        books={picked}
        visible={listing && picked.length > 0}
        onRemove={(id) => {
          dispatch({ type: 'remove', ids: [id] });
          if (picked.length === 1) setListing(false);
        }}
        onClose={() => setListing(false)}
      />
      <SharingSheet
        ask={ask}
        onClose={() => setAsk(null)}
        onDone={end}
        onChanged={(ids) => dispatch({ type: 'remove', ids })}
      />
      {shelfAction && (
        <ShelfSelectionSheet
          books={picked}
          removeFrom={shelfAction === 'remove' ? shelf : undefined}
          onClose={() => setShelfAction(undefined)}
          onDone={end}
        />
      )}
    </View>
  );
}
